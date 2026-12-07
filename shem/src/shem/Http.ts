/**
 * HTTP ingress: a platform-neutral fetch handler (`Request => Promise<Response>`,
 * for Node, Bun, Deno or Workers) exposing actors' methods, derived from
 * their definitions:
 *
 *     POST /<actor>/<key>/<method>   body: the argument, encoded (JSON)
 *
 * The key is URL-encoded (an upsert key holds the constructor argument).
 * The response is the encoded result (200), the encoded error (422),
 * interruption (409), or a defect (500); a body that is not JSON or does
 * not decode is 400. A streaming method answers NDJSON, one line per
 * element (`{"element": ...}`) and a last line with the end. An
 * `Idempotency-Key` header becomes the invocation's idempotency key. A
 * request with `Prefer: respond-async` to a method that does not stream is
 * fire and forget: answered 202 once its invocation is sent to its actor
 * (`trigger`), not when it ends.
 *
 *     const handle = yield* Http.handler(Counter, Desk)
 *     Bun.serve({ fetch: handle })
 *
 * It requires each listed actor type to be available, so an HTTP surface
 * over an actor that is neither hosted nor resolved does not compile.
 */
import { Cause, Effect, Exit, Fiber, Layer, Option, Scope } from "effect"
import * as Ch from "effect/Channel"
import type { ActorDefinitionBase, ActorId } from "./internal/actor.js"
import { canonicalId } from "./internal/actor.js"
import type { Definition, Fn, Signature } from "./internal/function.js"
import { refuseUnknownKeys } from "./internal/function.js"
import { isFunction, isStringRecord, refuseNonObject, refuseValue, shown } from "./internal/options.js"

/** An HMAC helper's options checked (pass 109, a security fix): an object; a secret that is a non-empty string (one
 *  left out, as from an unset environment variable, signed and verified with an empty key, so anyone could sign; a
 *  number signed with its digits); a header that is a non-empty string; a prefix, if given, a string. */
const hmacOptions = (where: string, options: unknown): { readonly header: string; readonly secret: string; readonly prefix?: string } => {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`${where}: the options ${shown(options)} are not an object`)
  refuseUnknownKeys(where, options, ["header", "secret", "prefix"])
  const o = options as { header?: unknown; secret?: unknown; prefix?: unknown }
  if (typeof o.secret !== "string") throw new Error(`${where}: secret ${shown(o.secret)} is not a string (a missing secret would let anyone sign)`)
  if (o.secret === "") throw new Error(`${where}: the secret is empty`)
  if (typeof o.header !== "string" || o.header === "") throw new Error(`${where}: header ${shown(o.header)} is not a header name (a non-empty string)`)
  if (o.prefix !== undefined && typeof o.prefix !== "string") throw new Error(`${where}: prefix ${shown(o.prefix)} is not a string`)
  return o as never
}
import type { ActorAvailableOf, FnAvailableOf, FunctionService, Provider } from "./internal/launch.js"
import { fnKey, sameFunction, ShemProvider, Unavailable } from "./internal/launch.js"
import { methodOf } from "./internal/host.js"
import { keyOfSegment, keySegment } from "./internal/path.js"
import { fresh, IdempotencyKey } from "./Idempotency.js"

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const encode = toJson
import { fromJson, toJson } from "./internal/json.js"
import { mayBeLeftOut, takesNothingOf } from "./internal/tools.js"
const streams = (m: Definition<Signature>) => m.schemas.yields.ast._tag !== "Never"
// (void or undefined, or a union of them, as a tool's reads it: one check, `takesNothingOf`)
const takesNothing = (m: Definition<Signature>) => takesNothingOf(m.schemas.argument)

/** The actor definitions among `Ds`, and the functions'. */
type ActorDefs<Ds extends ReadonlyArray<unknown>> = Extract<Ds[number], ActorDefinitionBase<any, any, any>>
type FnSigs<Ds extends ReadonlyArray<unknown>> = Ds[number] extends infer F ? F extends Definition<infer Sg> ? (F extends ActorDefinitionBase<any, any, any> ? never : Sg) : never : never
export const handler = <const Ds extends ReadonlyArray<ActorDefinitionBase<any, any, any> | Fn<any>>>(...definitions: Ds):
  Effect.Effect<(request: Request) => Promise<Response>, never, ShemProvider | ActorAvailableOf<ActorDefs<Ds>> | FnAvailableOf<FnSigs<Ds>>> =>
  Effect.gen(function* () {
    const provider: Provider = yield* Effect.service(ShemProvider)
    const actorDefs = definitions.filter((d): d is ActorDefinitionBase<any, any, any> => (d as { kind: string }).kind === "actor")
    const byName = new Map(actorDefs.map((d) => [d.name as string, d]))
    // functions, served at POST /fn/<name>
    const fns = new Map<string, FunctionService>()
    for (const d of definitions) if ((d as { kind: string }).kind !== "actor") {
      const f = d as Definition<Signature>
      const svc = yield* Effect.service(fnKey(f.name))
      sameFunction(svc, f)   // (another definition's implementation of the name is not served as this one, as Fn.client)
      fns.set(f.name, svc)
    }
    return async (request: Request): Promise<Response> => {
      if (request.method !== "POST") return json(405, { error: "use POST /<actor>/<key>/<method> or POST /fn/<name>" })
      let parts: Array<string>
      try { parts = new URL(request.url).pathname.split("/").filter(Boolean).map(decodeURIComponent); if (parts.length === 3) parts[1] = keyOfSegment(parts[1]!) } catch { return json(400, { error: "the path is not URI-encoded" }) }
      /** What a request calls: its definition's Schemas, and the call, given its decoded argument. */
      let m: Definition<Signature>
      let open: (argument: unknown) => Promise<unknown | Response>
      /** An actor method's call sent without awaiting it (`Prefer: respond-async`): 202 once sent. */
      let fire: ((argument: unknown, key: string) => Promise<Response>) | undefined
      let name: string
      if (parts.length === 2 && parts[0] === "fn") {
        const svc = Object.hasOwn(Object.fromEntries(fns), parts[1]!) ? fns.get(parts[1]!) : undefined
        if (!svc) return json(404, { error: "no such function" })
        m = svc.definition
        name = parts[1]!
        // (suspended: an implementation that throws when called is a defect of the call, a 500, not a rejected handler)
        open = async (argument) => (streams(svc.definition) ? Ch.suspend(() => svc.call(argument) as never) : Effect.suspend(() => svc.call(argument) as never))
      } else {
        const [actor, key, method] = parts
        const d = actor ? byName.get(actor) : undefined
        // a method is one the definition declares (not one of Object's: "constructor", "__proto__")
        if (parts.length !== 3 || !d || key === undefined || !method || !Object.hasOwn(d.methods, method)) return json(404, { error: "no such actor method" })
        m = methodOf(d, method)
        name = method
        open = async (argument) => {
          // the same constructor argument names the same actor however its JSON was spelled
          let id: ActorId<string>
          try { id = canonicalId(d, { actor, key } as ActorId<string>) } catch { return json(400, { error: "the key does not match the actor's constructor" }) }
          const started = await Effect.runPromiseExit(provider.start(actor!, { id }))
          if (Exit.isFailure(started)) return json(404, { error: "no such actor" })
          return (provider.client(d, id) as unknown as (msg: unknown) => unknown)({ _tag: method, argument })
        }
        fire = async (argument, key) => {
          let id: ActorId<string>
          try { id = canonicalId(d, { actor, key: parts[1]! } as ActorId<string>) } catch { return json(400, { error: "the key does not match the actor's constructor" }) }
          const started = await Effect.runPromiseExit(provider.start(actor!, { id }))
          if (Exit.isFailure(started)) return json(404, { error: "no such actor" })
          const sent = await Effect.runPromiseExit(provider.trigger(d, id, { _tag: method, argument }, undefined, key))
          return Exit.isSuccess(sent) ? json(202, null) : json(500, { defect: "the call could not be sent" })
        }
      }
      const method = name
      // what a caller sends a running invocation cannot travel over one request
      if (m.schemas.receives.ast._tag !== "Never") return json(400, { error: `${method} receives elements while it runs; call it from Effect code` })
      /** A failed end: the encoded error (422), interruption (409), or a defect (500). */
      const endOf = (exit: Exit.Exit<unknown, unknown>): { error: unknown } | { interrupted: true } | { defect: string } => {
        const error = Exit.findErrorOption(exit)
        if (Option.isSome(error)) return { error: encode(m.schemas.error, error.value) }
        return Exit.hasInterrupts(exit) ? { interrupted: true } : { defect: "the implementation failed unexpectedly" }
      }
      /** The end, encoded: an outcome its Schema refuses is a defect (500, or a defect line), as every executor has it. */
      const finished = (exit: Exit.Exit<unknown, unknown>): { result: unknown } | { error: unknown } | { interrupted: true } | { defect: string } => {
        try { return Exit.isSuccess(exit) ? { result: encode(m.schemas.result, exit.value) } : endOf(exit) }
        catch (e) { console.error(`${method}: an outcome that does not encode: ${String(e)}`); return { defect: "the implementation failed unexpectedly" } }
      }
      const text = await request.text()
      let body: unknown
      try { body = text === "" ? undefined : JSON.parse(text) } catch { return json(400, { error: "the body is not JSON" }) }
      // no argument: no body, or null (JSON's nothing), as every Shem HTTP server reads it
      if (body !== undefined && body !== null && takesNothing(m)) return json(400, { error: `${method} takes no argument` })
      let argument: unknown
      // (no body for an argument with a void member, which a call may leave out: undefined, decision 255)
      try { argument = takesNothing(m) || (body === undefined && mayBeLeftOut(m.schemas.argument)) ? undefined : fromJson(m.schemas.argument, body) } catch { return json(400, { error: "the argument does not match the method's Schema" }) }
      // the caller's idempotency key (spec §12) becomes the invocation's; with none, a fresh one (every invocation has a key)
      const idempotencyKey = request.headers.get("idempotency-key") ?? fresh()
      // fire and forget: answered once sent to its actor, not at the call's end (so a client that goes away
      // meanwhile does not interrupt it, as an aborted request interrupts an awaited call)
      if (fire && !streams(m) && /(^|[\s,;])respond-async($|[\s,;=])/i.test(request.headers.get("prefer") ?? "")) return fire(argument, idempotencyKey)
      const keyed = <A>(e: A): A => (Effect.isEffect(e) ? Effect.provideService(e, IdempotencyKey, idempotencyKey) : Ch.provideService(e as never, IdempotencyKey, idempotencyKey)) as A
      const opened = await open(argument)
      if (opened instanceof Response) return opened
      const call = keyed(opened)
      if (streams(m)) {
        // a client that goes away (cancels the body, or aborts the request) interrupts the invocation
        let fiber: Fiber.Fiber<unknown, unknown> | undefined
        let cancelled = false
        const body = new ReadableStream<Uint8Array>({
          start: async (controller) => {
            const line = (v: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(v) + "\n"))
            fiber = Effect.runFork(Ch.runForEach(call as never, (e: unknown) => Effect.sync(() => line({ element: encode(m.schemas.yields, e) }))) as Effect.Effect<unknown, unknown>)
            request.signal.addEventListener("abort", () => { if (fiber) Effect.runFork(Fiber.interrupt(fiber)) })
            if (request.signal.aborted) Effect.runFork(Fiber.interrupt(fiber))   // gone before it started
            const exit = await Effect.runPromise(Fiber.await(fiber))
            if (request.signal.aborted || cancelled) return
            line(finished(exit))
            controller.close()
          },
          cancel: async () => { cancelled = true; if (fiber) await Effect.runPromise(Fiber.interrupt(fiber)) }
        })
        return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } })
      }
      const fiber = Effect.runFork(call as Effect.Effect<unknown, unknown>)
      request.signal.addEventListener("abort", () => { Effect.runFork(Fiber.interrupt(fiber)) })
      if (request.signal.aborted) Effect.runFork(Fiber.interrupt(fiber))   // gone before it started (the listener came too late)
      const exit = await Effect.runPromise(Fiber.await(fiber))
      const end = finished(exit)
      if ("result" in end) return json(200, end.result ?? null)
      return json("error" in end ? 422 : "interrupted" in end ? 409 : 500, end)
    }
  }) as never as never

/** A fetch handler. */
export type Handler = (request: Request) => Promise<Response>
/** Whether a request is genuine, given its body's bytes, as they were sent
 *  (verify a signature, a token, a source address). */
export type Verifier = (request: Request, body: Uint8Array) => Effect.Effect<boolean>

/**
 * A handler that answers only verified requests: others get 401 and reach
 * no actor. Composes with any fetch handler, `Http.handler`'s or another:
 *
 *     const handle = Http.verified(Http.hmacSha256({ header: "x-hub-signature-256",
 *       secret, prefix: "sha256=" }))(yield* Http.handler(Repo))
 */
export const verified = (verify: Verifier) => (handle: Handler): Handler => async (request) => {
  const body = new Uint8Array(await request.clone().arrayBuffer())
  const ok = await Effect.runPromise(Effect.catchCause(verify(request, body), () => Effect.succeed(false)))
  return ok ? handle(request) : json(401, { error: "the request is not verified" })
}

/** The signing side of `hmacSha256`: the header carrying the body's
 *  HMAC-SHA256 signature (for a client of a verified endpoint, such as
 *  `WorkspaceRemote.layer`'s `headers`). */
export const signHmacSha256 = (options: { readonly header: string; readonly secret: string; readonly prefix?: string }) => {
  hmacOptions("Http.signHmacSha256", options)
  return async (body: Uint8Array): Promise<Record<string, string>> => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(options.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body as Uint8Array<ArrayBuffer>))
    return { [options.header]: (options.prefix ?? "") + Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("") }
  }
}

/** A verifier for an HMAC-SHA256 signature of the body's bytes, hex-encoded in
 *  `header` (after `prefix`, if any), as GitHub, Stripe-style and most
 *  webhook senders sign; compared in constant time. */
export const hmacSha256 = (options: { readonly header: string; readonly secret: string; readonly prefix?: string }): Verifier => {
  hmacOptions("Http.hmacSha256", options)
  return (request, body) => Effect.promise(async () => {
    const given = request.headers.get(options.header)
    const prefix = options.prefix ?? ""
    if (given === null || !given.startsWith(prefix)) return false
    const enc = new TextEncoder()
    const key = await crypto.subtle.importKey("raw", enc.encode(options.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body as Uint8Array<ArrayBuffer>))
    const expected = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")
    const actual = given.slice(prefix.length).toLowerCase()
    if (actual.length !== expected.length) return false
    let diff = 0
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i)
    return diff === 0
  })
}

/**
 * A client-only provider over an `Http.handler` endpoint (a Shem
 * application served on memory, SQLite or Effect Cluster, or on Cloudflare,
 * whose Worker serves the same routes), so Effect code elsewhere calls
 * those actors with the ordinary client API:
 *
 *     const env = ShemProvider.remote({ actors: [Counter] }).pipe(
 *       Layer.provideMerge(Http.provider("https://shem.example.com")))
 *     const c = yield* Actor.client(Counter)({ start: 0 })
 *     yield* c.next()                       // POST /counter/<key>/next
 *
 * Calls and streams (NDJSON) decode through the methods' Schemas; an error
 * is the method's error, a 409 an interruption, anything else a defect.
 * The caller's idempotency key travels as the `Idempotency-Key` header,
 * and interrupting a call aborts its request (which interrupts the
 * invocation). Functions resolved with `ShemProvider.remote({ functions })`
 * are called at `POST /fn/<name>`. It hosts nothing, and it cannot create
 * actors, submit, attach receipts, or send a running invocation elements:
 * those fail with a message saying so. `trigger` sends the request without
 * awaiting it; `schedule` waits in this process, so it is not durable.
 */
export const provider = (url: string, options: {
  readonly fetch?: typeof fetch
  /** Headers for each request: fixed (a token), or computed from its body
   *  (a signature, for an `Http.verified` endpoint: `Http.signHmacSha256`). */
  readonly headers?: Record<string, string> | ((body: Uint8Array) => Promise<Record<string, string>>)
} = {}): Layer.Layer<ShemProvider> => {
  // (a key it does not read is refused: a misspelled `fetch` fell back to the global one, adversarial pass 102)
  refuseNonObject("Http.provider", options)
  refuseUnknownKeys("Http.provider", options, ["fetch", "headers"])
  // (a value of another type, a fetch that is no function or headers that are not strings, is refused when given, not
  // at each call; null reads as not given; pass 109, as WorkspaceRemote.layer)
  if (options.fetch !== null) refuseValue("Http.provider", "fetch", options.fetch, isFunction, "a function (fetch's shape)")
  if (options.headers !== null) refuseValue("Http.provider", "headers", options.headers, (h) => isFunction(h) || isStringRecord(h), "a record of strings, or a function of the body giving one")
  const send = options.fetch ?? fetch
  const base = url.replace(/\/+$/, "")
  const unsupported = (what: string) => Effect.die(new Error(`Http.provider is a client of ${base}: it cannot ${what}`))
  /** POST a JSON body to `path`, with the caller's idempotency key and this provider's headers. */
  const post = async (path: string, body: unknown, key: string | undefined, signal: AbortSignal, async = false) => {
    const bytes = new TextEncoder().encode(body === undefined ? "" : JSON.stringify(body))
    const extra = typeof options.headers === "function" ? await options.headers(bytes) : options.headers
    return send(`${base}${path}`, {
      method: "POST", signal,
      // (a header named idempotency-key is the call's own, never `headers`': a fixed one would make
      // every call one invocation, decision 277)
      headers: { "content-type": "application/json", ...Object.fromEntries(Object.entries(extra ?? {}).filter(([h]) => h.toLowerCase() !== "idempotency-key")), ...(key ? { "idempotency-key": key } : {}), ...(async ? { prefer: "respond-async" } : {}) },
      ...(body === undefined ? {} : { body: bytes })
    })
  }
  /** A response's JSON body; one that is not JSON (a proxy's error page) is a defect naming the status. */
  const jsonOf = (r: Response): Effect.Effect<unknown> => Effect.flatMap(Effect.promise(() => r.text()), (text) => {
    try { return Effect.succeed(text === "" ? null : JSON.parse(text) as unknown) }
    catch { return Effect.die(new Error(`${base} answered ${r.status} with a body that is not JSON: ${text.slice(0, 200)}`)) }
  })
  /** How JSON from the endpoint becomes values: through a definition's Schemas, or left as JSON. */
  interface Decode { readonly result: (j: unknown) => unknown; readonly error: (j: unknown) => unknown; readonly element: (j: unknown) => unknown }
  const decoding = (m: Definition<Signature>): Decode => ({
    result: (j) => fromJson(m.schemas.result, j), error: (j) => fromJson(m.schemas.error, j), element: (j) => fromJson(m.schemas.yields, j)
  })
  const asJson: Decode = { result: (j) => j, error: (j) => j, element: (j) => j }
  /** The end a response describes: a result (200), an error (422), interruption (409), or a defect. */
  const ending = (decode: Decode, status: number, json: unknown): Effect.Effect<unknown, unknown> =>
    status === 200 ? Effect.succeed(decode.result(json))
      // (a fire-and-forget request, sent: `Prefer: respond-async`)
      : status === 202 ? Effect.void
      : status === 422 ? Effect.fail(decode.error((json as { error: unknown }).error))
      : status === 409 ? Effect.interrupt
      : Effect.die(new Error(`${base} answered ${status}: ${JSON.stringify(json)}`))
  /**
   * One call to `path`: an Effect, or, if it streams, a Channel of the NDJSON
   * lines (each an element, the last the end). A stream's request lives as long
   * as the stream's scope: interrupting the caller, or dropping the stream,
   * aborts it, which interrupts the invocation.
   */
  // (`body` made when the call runs, not when it is made: an argument that does not encode is a defect of the call's
  // Effect, as on memory, not an exception out of the client; adversarial pass 99)
  const invoke = (path: string, body: () => unknown, decode: Decode, streaming: boolean, async = false): unknown => {
    const respond = (signal?: AbortSignal) => Effect.flatMap(Effect.service(IdempotencyKey), (key) =>
      Effect.tryPromise({ try: (own) => post(path, body(), key, signal ?? own, async), catch: (e) => e }).pipe(Effect.orDie))
    if (!streaming) return Effect.flatMap(respond(), (r) => Effect.flatMap(jsonOf(r), (json) => ending(decode, r.status, json)))
    return Ch.fromTransform((_upstream: unknown, scope: Scope.Scope) => Effect.gen(function* () {
      const controller = new AbortController()
      yield* Scope.addFinalizer(scope, Effect.sync(() => controller.abort()))
      const r = yield* respond(controller.signal)
      if (r.status !== 200 || !r.body) {
        const json = yield* jsonOf(r)
        return Effect.flatMap(ending(decode, r.status, json), (v) => Cause.done(v))   // the end, without elements
      }
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffered: Array<string> = [], rest = ""
      const next: Effect.Effect<unknown, unknown> = Effect.suspend(() => {
        const line = buffered.shift()
        if (line !== undefined) {
          let o: { element?: unknown; result?: unknown; error?: unknown; interrupted?: true; defect?: string }
          try { o = JSON.parse(line); if (typeof o !== "object" || o === null) throw new Error("not an object") }
          catch { return Effect.die(new Error(`${base} answered 200 with a stream that is not NDJSON: ${line.slice(0, 200)}`)) }
          if ("element" in o) return Effect.succeed(decode.element(o.element))
          if ("result" in o) return Cause.done(decode.result(o.result))
          if ("error" in o) return Effect.fail(decode.error(o.error))
          return o.interrupted ? Effect.interrupt : Effect.die(new Error(o.defect ?? "the stream ended with a defect"))
        }
        return Effect.flatMap(Effect.promise(() => reader.read()), ({ done, value }) => {
          if (done) { if (rest === "") return Effect.die(new Error("the stream ended without an end")); buffered = [rest]; rest = ""; return next }
          const lines = (rest + value).split("\n")
          rest = lines.pop() ?? ""
          buffered = lines.filter((l) => l !== "")
          return next
        })
      })
      return next
    }))
  }
  const streams = (m: Definition<Signature>) => m.schemas.yields.ast._tag !== "Never"
  /** An actor's method: POST /<actor>/<key>/<method>, decoded by the method's Schemas. */
  // (`async`: fire and forget, answered once sent by an endpoint that knows `Prefer: respond-async`, else at its end)
  const call = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, async = false): unknown => {
    const m = methodOf(d, method)
    if (m.schemas.receives.ast._tag !== "Never") return Ch.fromEffect(unsupported(`send ${method} elements while it runs`))
    // (no body for an argument taking nothing, or left out where the types let it be: decision 255)
    const none = takesNothingOf(m.schemas.argument) || (argument === undefined && mayBeLeftOut(m.schemas.argument))
    return invoke(`/${encodeURIComponent(id.actor)}/${keySegment(id.key)}/${encodeURIComponent(method)}`,
      () => none ? undefined : toJson(m.schemas.argument, argument), decoding(m), streams(m), async)
  }
  /** The functions resolved through this provider, by name (their definitions say whether they stream). */
  const functions = new Map<string, Definition<Signature>>()
  /** A function: POST /fn/<name>, JSON in and out (`remote` decodes with the caller's definition). */
  const callFunction = (f: Definition<Signature>, argument: unknown): unknown =>
    f.schemas.receives.ast._tag !== "Never" ? Ch.fromEffect(unsupported(`send ${f.name} elements while it runs`))
      // (no body for an argument taking nothing, as for a method)
      : invoke(`/fn/${encodeURIComponent(f.name)}`, () => takesNothingOf(f.schemas.argument) ? undefined : argument, asJson, streams(f))
  const p: Provider = {
    platform: `http:${base}`,
    host: () => unsupported("host actors (host them where its endpoint runs)"),
    publish: () => unsupported("publish functions"),
    start: (_actor, how) => "create" in how ? unsupported("create actors (use an upsert id, or attach to an id you have)") : Effect.succeed(how.id),
    client: (d, id) => ((message: { readonly _tag: string; readonly argument: unknown }) => call(d, id, message._tag, message.argument)) as never,
    // a function: POST /fn/<name>, JSON in and out (`remote` decodes with the caller's definition)
    call: (name, argument) => {
      const f = functions.get(name)
      if (!f) return unsupported(`call ${name}: resolve it first (ShemProvider.remote({ functions: [...] }))`) as never
      return callFunction(f, argument) as never
    },
    ambient: unsupported("list what the endpoint offers"),
    // an endpoint serves what it serves: a definition it does not have shows up as a 404 on use
    resolve: (r) => Effect.sync(() => { if (r.kind === "function") functions.set(r.definition.name, r.definition) }),
    submit: () => unsupported("submit invocations"),
    attach: () => unsupported("attach to receipts"),
    trigger: (d, id, message, at, key) => Effect.sync(() => {
      // not durable: sent from this process (a scheduled call sleeps here until due), and a failure is logged rather
      // than dropped; sent fire and forget, answered once the endpoint has it, so no order between calls (decision 293)
      const run = Effect.ignore(Effect.tapCause(Effect.provideService(call(d, id, message._tag, message.argument, true) as Effect.Effect<unknown, unknown>, IdempotencyKey, key),
        (cause) => Effect.logWarning(`a triggered call of ${id.actor}.${message._tag} through ${base} failed`, cause)))
      Effect.runFork(at ? Effect.andThen(Effect.sleep(Math.max(0, at.getTime() - Date.now())), run) : run)
    })
  }
  return Layer.succeed(ShemProvider, p)
}

/**
 * A handler under a path prefix: requests under `prefix` reach `handle`
 * with the prefix taken off; others get 404. Compose several on one server:
 *
 *     const api = Http.mounted("/api")(yield* Http.handler(Counter))
 *     const hooks = Http.mounted("/hooks/github")(Http.verified(signature)(yield* Http.handler(Repo)))
 *     Bun.serve({ fetch: (r) => new URL(r.url).pathname.startsWith("/api/") ? api(r) : hooks(r) })
 */
export const mounted = (prefix: string) => (handle: Handler): Handler => {
  // compared segment by segment, decoded (a request spells `/my api` as `/my%20api`, `é` as `%C3%A9` or
  // `%c3%a9`; `?` and `#` in the prefix are part of a segment, not a query)
  // (the prefix spelled as a request is: each segment decoded, then dot segments resolved, as a URL resolves `%2e`
  // and `%2e%2e` too; resolved before decoding, such a prefix was never reached, adversarial pass 102)
  const decoded = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
  const want = prefix.split("/").filter(Boolean).map(decoded).reduce<Array<string>>((at, s) => s === "." ? at : s === ".." ? at.slice(0, -1) : [...at, s], [])
  if (want.length === 0) return handle   // mounted at the root: every request is under it
  const shown = "/" + want.join("/")
  return async (request) => {
    const url = new URL(request.url)
    const raw = url.pathname.split("/").slice(1)
    if (raw.length < want.length || want.some((w, i) => decoded(raw[i]!) !== w)) return json(404, { error: `not under ${shown}` })
    url.pathname = "/" + raw.slice(want.length).join("/")
    return handle(new Request(url, request))
  }
}
