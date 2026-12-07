/**
 * Adversarial regressions, pass 69: each check is a bug an adversarial read
 * found (it failed before its fix; decision 252). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Model, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV69-1
// (Decisions 249-251, incomplete.) function.ts `emptyAst` reads Never, Union, Enum and Suspend, and takes every
// other AST as having values. A template literal with a part typed never (`Schema.TemplateLiteral(["a",
// Schema.Union([])])`, whose Type is `a${never}`, i.e. never) has no values either, but is read as having them: a
// part typed never by it is no `Schema.Never`, so a function whose `yields` it is hands back a Channel where its
// types promise an Effect, and a method whose `receives` it is is refused over HTTP ("receives elements") where
// its types say it receives nothing.
const NeverText = Schema.TemplateLiteral(["a", Schema.Union([])])
const TlYields = Fn.define("adv691y", { result: Schema.Number, yields: NeverText })
const tlYields = Fn.implement(TlYields)(() => Effect.succeed(1))
const TlBox = Actor.define("adv691box", { methods: { get: { result: Schema.Number, receives: NeverText } } })
const tlBox = Actor.implement(TlBox)({ methods: { get: ({ succeed }) => [succeed(7)] } })
const adv1 = check("ADV69-1 a part typed never by a template literal with a never part is no stream: its call answers one value, and HTTP serves it", Effect.gen(function* () {
  const got = yield* (Effect.gen(function* () {
    const c: any = yield* Fn.client(TlYields)
    const x = c()
    const called = Effect.isEffect(x) ? yield* (x as Effect.Effect<number>) : "a Channel"
    const handle = yield* Http.handler(TlBox)
    const status = yield* Effect.promise(() => handle(new Request("http://shem/adv691box/upsert%3A/get", { method: "POST" })).then((r) => r.status))
    return { called, status }
  }).pipe(Effect.provide(Layer.merge(tlYields, ShemProvider.host(tlBox)).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  assert.deepEqual(got, { called: 1, status: 200 })
}) as never)

// ---------------------------------------------------------------- ADV69-2
// (Decision 243, incomplete.) actor.ts `nothingAst` ("takes nothing": void or undefined, or a union of them) needs
// every member of a union to be void or undefined, so a union of void and a part typed never
// (`Schema.Union([Schema.Void, Schema.Never])`, whose Type `void | never` is void) is read as taking an argument:
// `Http.handler` answers 400 to a call with no body (a `Schema.Void` function answers 200), and a native harness
// offers its tool with a required `value` (a `Schema.Void` tool takes nothing), where its types say it takes
// nothing, as for `void | undefined` (ADV62-1).
const VoidOrNever = Schema.Union([Schema.Void, Schema.Never])
const VnFn = Fn.define("adv692vn", { argument: VoidOrNever, result: Schema.String })
const VFn = Fn.define("adv692v", { result: Schema.String })
const vnFn = Fn.implement(VnFn)(() => Effect.succeed("vn"))
const vFn = Fn.implement(VFn)(() => Effect.succeed("v"))
const adv2 = check("ADV69-2 an argument of void | never takes nothing, as a void one: HTTP serves a call with no body, and the tool takes no value", Effect.gen(function* () {
  let seen: ReadonlyArray<Model.ToolSpec> | undefined
  const model = Model.scripted((a) => { seen ??= a.tools; return { text: "done" } })
  const env = Layer.mergeAll(
    ShemProvider.host(Harness.native({ tools: [VnFn, VFn], workspaceTools: false })).pipe(Layer.provide(Layer.mergeAll(model, vnFn, vFn))),
    vnFn, vFn
  ).pipe(Layer.provideMerge(ShemProvider.memory))
  const statuses = yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "", workspace: null })
    yield* Ch.runDrain(h.prompt({ text: "go" }))
    const handle = yield* Http.handler(VnFn, VFn)
    const status = (name: string) => Effect.promise(() => handle(new Request(`http://shem/fn/${name}`, { method: "POST" })).then((r) => r.status))
    return { voidOrNever: yield* status("adv692vn"), void: yield* status("adv692v") }
  }).pipe(Effect.provide(env)) as Effect.Effect<{ voidOrNever: number; void: number }>)
  const params = (name: string) => JSON.stringify(seen?.find((t) => t.name === name)?.parameters)
  assert.deepEqual({ statuses, valueOffered: params("adv692vn").includes(`"value"`) }, { statuses: { voidOrNever: 200, void: 200 }, valueOffered: false })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
