/**
 * A sandbox somewhere else: a container, a VM, a machine of your own. Two
 * halves that compose with the other adapters:
 *
 * - `handler` serves any `Sandbox` adapter over HTTP (`POST /<operation>`,
 *   body: the operation's argument as JSON). Run it inside the container,
 *   over `WorkspaceLocal.layer(...)`, behind `Http.verified(...)`; `layer`'s
 *   `headers` sign each request to match (`Http.signHmacSha256`).
 * - `layer(url)` implements every `Sandbox` function by calling such an
 *   endpoint. It needs only `fetch`, so a workspace on Golem or Cloudflare
 *   gets real files and a real shell this way.
 *
 *     // in the container
 *     const handle = yield* WorkspaceRemote.handler.pipe(Effect.provide(WorkspaceLocal.layer("/work")))
 *     // where the workspace actor runs
 *     ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceRemote.layer("https://box.internal")))
 *
 * Errors keep their meaning (`not found`, `no match`); an endpoint that
 * cannot be reached, or answers otherwise, is a defect. Interrupting a call
 * aborts its request, which interrupts the operation (a command is killed);
 * a change (write, upload, edit) is not aborted: it takes effect, or is put
 * back, before the interruption does.
 */
import { Cause, Effect, Exit, Fiber, Layer, Option } from "effect"
import type { Definition, Fn, Signature, SignatureOf } from "./internal/function.js"
import type { FnAvailableOf } from "./internal/launch.js"
import { refuseUnknownKeys } from "./internal/function.js"
import { isFunction, isStringRecord, refuseNonObject, refuseValue } from "./internal/options.js"
import { fnClient, implement as implementFn } from "./internal/launch.js"
import { fromJson, toJson } from "./internal/json.js"
import { Sandbox } from "./Workspace.js"

type Operation = keyof typeof Sandbox
/** What the Sandbox functions' calls need: each available. */
type SandboxRequirements = { [K in Operation]: FnAvailableOf<SignatureOf<typeof Sandbox[K]>> }[Operation]

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** A fetch handler serving the `Sandbox` functions available to it (an adapter). */
export const handler = Effect.gen(function* () {
  // one client per operation, so what it needs is exactly the Sandbox functions: their calls run in the context
  // the handler was made in, where they are available (decision 340)
  const ctx = yield* Effect.context<SandboxRequirements>()
  const clients = new Map<string, unknown>([
    ["upload", fnClient(Sandbox.upload)], ["read", fnClient(Sandbox.read)], ["write", fnClient(Sandbox.write)],
    ["edit", fnClient(Sandbox.edit)], ["list", fnClient(Sandbox.list)], ["exec", fnClient(Sandbox.exec)]
  ]) as Map<string, (argument: unknown) => Effect.Effect<unknown, unknown, SandboxRequirements>>
  return async (request: Request): Promise<Response> => {
    const op = new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? ""
    const call = clients.get(op)
    if (request.method !== "POST" || !call) return json(404, { error: `no operation ${op}` })
    const definition = Sandbox[op as Operation] as Definition<Signature>
    let argument: unknown
    try { argument = fromJson(definition.schemas.argument, await request.json()) } catch { return json(400, { error: "the argument does not decode" }) }
    const fiber = Effect.runFork(Effect.provide(call(argument), ctx))
    // a caller that goes away interrupts the operation (a command is killed)
    request.signal.addEventListener("abort", () => { Effect.runFork(Fiber.interrupt(fiber)) })
    if (request.signal.aborted) Effect.runFork(Fiber.interrupt(fiber))   // gone before it started
    const exit = await Effect.runPromise(Fiber.await(fiber))
    // (an outcome its Schema refuses never reaches here: the call, run in this process, checks it and ends
    // interrupted, its crash reported, decision 636, so it is answered 409 below, as `Http.handler` answers a crash)
    if (Exit.isSuccess(exit)) return json(200, { result: toJson(definition.schemas.result, exit.value) ?? null })
    const error = Exit.findErrorOption(exit)
    if (Option.isSome(error)) return json(422, { error: toJson(definition.schemas.error, error.value) })
    if (Exit.hasInterrupts(exit)) return json(409, { interrupted: true })
    const defect = Cause.squash(exit.cause)
    return json(500, { error: `the operation failed: ${defect instanceof Error ? defect.message : String(defect)}` })
  }
})

/** Every `Sandbox` function, over the endpoint at `url`. */
export const layer = (url: string, options: {
  readonly fetch?: typeof fetch
  /** Headers for each request: fixed (a bearer token), or computed from its body (a signature, `Http.signHmacSha256`). */
  readonly headers?: Record<string, string> | ((body: Uint8Array) => Promise<Record<string, string>>)
} = {}) => {
  // (a key it does not read is refused, as `Http.provider`'s are: a misspelled `fetch` used the global one, decision 286)
  refuseNonObject("WorkspaceRemote.layer", options)
  refuseUnknownKeys("WorkspaceRemote.layer", options, ["fetch", "headers"])
  // (a value of another type, a fetch that is no function or headers that are not strings, is refused when given, not
  // at each request; null reads as not given; adversarial pass 109)
  if (options.fetch !== null) refuseValue("WorkspaceRemote.layer", "fetch", options.fetch, isFunction, "a function (fetch's shape)")
  if (options.headers !== null) refuseValue("WorkspaceRemote.layer", "headers", options.headers, (h) => isFunction(h) || isStringRecord(h), "a record of strings, or a function of the body giving one")
  const send = options.fetch ?? fetch
  const base = url.replace(/\/+$/, "")
  // (a change, write, upload or edit, is uninterruptible: its request is not aborted, so an interruption takes effect
  // once the sandbox has written or put back its files, as WorkspaceLocal's does, adversarial pass 106; a read, a
  // listing or a command is aborted, which interrupts it there)
  const changes = new Set<Operation>(["write", "upload", "edit"])
  const remote = <Sg extends Signature>(f: Fn<Sg>, op: Operation) =>
    implementFn(f)(((argument: unknown) => (changes.has(op) ? Effect.uninterruptible : <A, E, R>(e: Effect.Effect<A, E, R>) => e)(Effect.flatMap(
      Effect.tryPromise({
        try: async (signal) => {
          const body = new TextEncoder().encode(JSON.stringify(toJson(f.schemas.argument, argument)))
          const extra = typeof options.headers === "function" ? await options.headers(body) : options.headers
          const r = await send(`${base}/${op}`, { method: "POST", signal, headers: { "content-type": "application/json", ...extra }, body })
          const text = await r.text()
          try { return { status: r.status, body: JSON.parse(text) as { result?: unknown; error?: unknown } } }
          catch { return { status: r.status, body: { error: text.slice(0, 200) } } }   // not JSON (a proxy's error page)
        },
        catch: (e) => e
      }).pipe(Effect.orDie),
      ({ status, body }) => status === 200 ? Effect.succeed(fromJson(f.schemas.result, body.result))
        : status === 422 ? Effect.fail(fromJson(f.schemas.error, body.error))
        : Effect.die(new Error(`the sandbox at ${base} answered ${status}: ${JSON.stringify(body)}`))))) as never)
  return Layer.mergeAll(
    remote(Sandbox.upload, "upload"), remote(Sandbox.read, "read"), remote(Sandbox.write, "write"),
    remote(Sandbox.edit, "edit"), remote(Sandbox.list, "list"), remote(Sandbox.exec, "exec"))
}
