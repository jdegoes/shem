/**
 * Adversarial regressions, pass 94: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Harness, Http, Idempotency, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const root = mkdtempSync(join(tmpdir(), "shem-adv94-"))
const onLocal = (dir: string) => ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer(join(root, dir))), Layer.provideMerge(ShemProvider.memory))

// ---------------------------------------------------------------- ADV94-1
// Decision 274 made WorkspaceLocal's `write` atomic: a temporary file beside the target, given the target's mode, then
// renamed over it (WorkspaceLocal.ts, `write`). A rename needs only the DIRECTORY's write permission, never the file's:
// a read-only file (`chmod a-w f.txt`, the usual way to keep a file from being edited) in a writable directory is now
// replaced, read-only mode and all, by `write` and `edit`. Before 274 the write was in place (`writeFile(target)`),
// which the file's mode refuses (EACCES: the call dies), as the workspace's own shell refuses `printf new > f.txt`;
// decision 275 kept that in-place behaviour for read-only directories, but only for "a writable file". Here the
// shell's write is refused, as expected, and Shem's own write and edit then land.
const adv1 = (env: Layer.Layer<any, never, never>) => Effect.gen(function* () {
  const ws = Actor.client(Workspace.Workspace)({ name: `rofile-${Date.now()}` })
  const shell = yield* ws.exec({ command: "printf old > f.txt && chmod 444 f.txt && (printf shell > f.txt) 2>/dev/null; cat f.txt" })
  assert.equal(shell.stdout, "old", "the control: the workspace's shell may not write the read-only file")
  const wrote = yield* Effect.exit(ws.write({ path: "f.txt", content: "new" }))
  const edited = yield* Effect.exit(ws.edit({ path: "f.txt", old: "old", new: "edited" }))
  const text = yield* ws.read({ path: "f.txt" })
  yield* ws.exec({ command: "chmod 644 f.txt" })   // (so the temporary directory can be removed)
  assert.equal(text, "old", `a read-only file was replaced: it reads ${JSON.stringify(text)} (write ${Exit.isSuccess(wrote) ? "succeeded" : "failed"}, edit ${Exit.isSuccess(edited) ? "succeeded" : "failed"})`)
  assert.ok(Exit.isFailure(wrote), "writing a read-only file succeeded")
}).pipe(Effect.provide(env), Effect.scoped) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV94-2
// Decisions 257, 274, 275 and 276 refuse every Schema whose values cross JSON but cannot cross it exactly
// (`checkJson`: a union of null, undefined and a member whose JSON may be `{"$undefined":true}`). `Harness.structured`
// takes a Schema too, and its values cross JSON (the model's finish params, kept as the reply's `data`, decoded on the
// caller's side through `jsonCodec(schema)`), but it is not checked (Harness.ts `structured`). The harness accepts
// the model's `{"$undefined":true}` (a record, which the Schema's representation allows; the reply's `data` and its
// transcript keep it), and `structured` then answers `data: undefined`, another value than the model gave and the
// reply records. Such a Schema must be refused, as everywhere else.
const Bad = Schema.Union([Schema.Null, Schema.Undefined, Schema.Record(Schema.String, Schema.Unknown)])
const adv2 = Effect.gen(function* () {
  const model = Model.scripted(() => ({ text: "done", calls: [{ id: "f", name: "finish", params: { value: { $undefined: true } } }] }))
  const env = ShemProvider.host(Harness.loop({ workspaceTools: false })).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))
  const outcome = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Answer.", workspace: null })
    let ask: ReturnType<ReturnType<typeof Harness.structured>>
    try { ask = Harness.structured(h, Bad as never)("go") as never } catch (e) { return { refused: String(e) } }
    return { exit: yield* Effect.exit(ask) }
  }).pipe(Effect.provide(env), Effect.scoped)
  if ("refused" in outcome) return   // refused when asked: fixed
  const exit = outcome.exit
  if (Exit.isFailure(exit)) { assert.match(String(exit.cause), /JSON|undefined/, `it failed otherwise: ${String(exit.cause).split("\n")[0]}`); return }
  const { data, reply } = exit.value as { data: unknown; reply: { data?: unknown } }
  assert.deepEqual(data, reply.data, `structured answered ${JSON.stringify(data) ?? "undefined"}, the model gave (and the reply keeps) ${JSON.stringify(reply.data)}`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV94-3
// `Http.provider`'s `headers` were spread after the caller's own `idempotency-key` (Http.ts `post`), so a provider
// built with a fixed `Idempotency-Key` header (a token-like header copied from a curl example, say) sent that one key
// with every call: each call, keyed or not, was the same invocation as far as the endpoint knew, and a caller's own
// key (`Idempotency.withIdempotencyKey`) was lost. A header so named in `headers` is dropped (any case), and the
// call's key wins. Here two calls through such a provider reach `Http.handler` as two invocations: the keyed one
// carrying "a", the other a fresh key, neither the fixed one.
const Echo = Fn.define("adv94echo", { argument: { n: Schema.Number }, result: Schema.String })
const Counted = Actor.define("adv94counted", { methods: { next: { result: Schema.Number } } })
const counted = Actor.implement(Counted)({ state: Schema.Number, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: () => ({ state: 0 }) } })
const adv3 = Effect.gen(function* () {
  const ran: Array<string | undefined> = []
  const echo = Fn.implement(Echo)(({ n }) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => { ran.push(k); return `${n}:${k}` }))
  const handle = yield* Effect.provide(Http.handler(Echo, Counted), yield* Layer.build(Layer.mergeAll(echo, ShemProvider.host(counted)).pipe(Layer.provideMerge(ShemProvider.memory))))
  const seen: Array<string | null> = []
  const fetchIt: typeof fetch = (input, init) => { const r = new Request(input as string, init); seen.push(r.headers.get("idempotency-key")); return handle(r) }
  const client = ShemProvider.remote({ functions: [Echo], actors: [Counted] }).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: fetchIt, headers: { "Idempotency-Key": "fixed", authorization: "Bearer t" } })))
  const [keyed, plain, n1, n2] = yield* Effect.gen(function* () {
    const e = Fn.client(Echo)
    const c = Actor.client(Counted)()
    return [yield* Idempotency.withIdempotencyKey(e({ n: 1 }), "a"), yield* e({ n: 2 }), yield* c.next(), yield* c.next()] as const
  }).pipe(Effect.provide(client))
  assert.equal(keyed, "1:a", `the keyed call ran with ${JSON.stringify(ran[0])}, not its own key "a" (headers sent: ${JSON.stringify(seen)})`)
  assert.ok(ran[1] !== undefined && ran[1] !== "fixed" && ran[1] !== "a", `the call with no key ran with ${JSON.stringify(ran[1])} (headers sent: ${JSON.stringify(seen)})`)
  assert.equal(plain, `2:${ran[1]}`)
  assert.ok(!seen.includes("fixed"), `the provider's fixed Idempotency-Key reached the endpoint: ${JSON.stringify(seen)}`)
  assert.deepEqual([n1, n2], [1, 2], "two method calls with no key were not two invocations")
}).pipe(Effect.scoped) as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV94-1 WorkspaceLocal: a read-only file in a writable directory is not replaced by write or edit (as its shell may not write it)", adv1(onLocal("ws1")))
  yield* check("ADV94-2 Harness.structured refuses a Schema whose values cannot cross JSON (it answered another value than the model gave)", adv2)
  yield* check("ADV94-3 Http.provider: a fixed Idempotency-Key in its headers never replaces a call's own key (two calls, two invocations)", adv3)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
