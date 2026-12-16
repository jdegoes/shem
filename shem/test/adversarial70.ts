/**
 * Adversarial regressions, pass 70: each check is a bug an adversarial read
 * found (it failed before its fix; decision 253). Prints `ok - <name>` or `not ok - <name>` per check; any failure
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

// ---------------------------------------------------------------- ADV70-1
// (Decisions 243, 252, incomplete.) actor.ts `nothingAst` ("takes nothing": void or undefined, or a union of them
// beside members with no values) reads only the AST's root and a union's members, while function.ts `emptyAst`
// sees through a suspension (decision 250). An argument of `Schema.suspend(() => Schema.Void)` (typed void: `Fn.client`
// calls it with none) is read as taking an argument: `Http.handler` answers 400 to a call with no body ("the
// argument does not match the method's Schema", as `fromJson` of the suspension wants null), and a loop harness
// offers the tool with a required `value`, where a `Schema.Void` argument is served with no body and offered as a
// tool taking nothing. Cloudflare's and Golem's routers, `shem call` and `Model.languageModel` read the same check.
const SuspendedVoid = Schema.suspend(() => Schema.Void)
const SvFn = Fn.define("adv701sv", { argument: SuspendedVoid, result: Schema.String })
const VFn = Fn.define("adv701v", { result: Schema.String })
const svFn = Fn.implement(SvFn)(() => Effect.succeed("sv"))
const vFn = Fn.implement(VFn)(() => Effect.succeed("v"))
const adv1 = check("ADV70-1 an argument of a suspended void takes nothing, as a void one: HTTP serves a call with no body, and the tool takes no value", Effect.gen(function* () {
  let seen: ReadonlyArray<Model.ToolSpec> | undefined
  const model = Model.scripted((a) => { seen ??= a.tools; return { text: "done" } })
  const env = Layer.mergeAll(
    ShemProvider.host(Harness.loop({ tools: [SvFn, VFn], workspaceTools: false })).pipe(Layer.provide(Layer.mergeAll(model, svFn, vFn))),
    svFn, vFn
  ).pipe(Layer.provideMerge(ShemProvider.memory))
  const got = yield* (Effect.gen(function* () {
    // the client calls it with no argument, as its type (void) says
    const called = yield* Fn.client(SvFn)()
    // a loop harness offering both as tools (the model sees their parameters)
    const hc = yield* Actor.create(Harness.Harness)({ instructions: "", workspace: null })
    yield* Ch.runDrain(hc.prompt({ text: "go" }))
    const handle = yield* Http.handler(SvFn, VFn)
    const status = (name: string) => Effect.promise(() => handle(new Request(`http://shem/fn/${name}`, { method: "POST" })).then((r) => r.status))
    return { called, statuses: { suspendedVoid: yield* status("adv701sv"), void: yield* status("adv701v") } }
  }).pipe(Effect.provide(env)) as Effect.Effect<{ called: string; statuses: { suspendedVoid: number; void: number } }>)
  const params = (name: string) => JSON.stringify(seen?.find((t) => t.name === name)?.parameters)
  assert.deepEqual({ ...got, valueOffered: params("adv701sv").includes(`"value"`) },
    { called: "sv", statuses: { suspendedVoid: 200, void: 200 }, valueOffered: false })
}) as never)

// ---------------------------------------------------------------- ADV70-2
// (Found by the type pass.) A one-turn method whose result is void as the types read it ends by itself only if its
// result was exactly `Schema.Void` (engine.ts): a union of void beside never, `Schema.Union([Schema.Void])` or a
// suspended void, typed void as the guide's `add`, ended as a defect, its caller interrupted.
const V70 = Actor.define("v70r", { methods: {
  a: { argument: { n: Schema.Number } },
  b: { argument: { n: Schema.Number }, result: Schema.Union([Schema.Void, Schema.Never]) },
  c: { argument: { n: Schema.Number }, result: Schema.Union([Schema.Void]) },
  d: { argument: { n: Schema.Number }, result: Schema.suspend(() => Schema.Void) },
  total: { result: Schema.Number } } })
const v70 = Actor.implement(V70)({
  state: Schema.Number, methods: {
    a: ({ state, argument }) => ({ state: state + argument.n }),
    b: ({ state, argument }) => ({ state: state + argument.n }),
    c: ({ state, argument }) => ({ state: state + argument.n }),
    d: ({ state, argument }) => ({ state: state + argument.n }),
    total: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const adv2 = check("ADV70-2 a method whose result is void as the types read it ends by itself, as a Schema.Void one", Effect.gen(function* () {
  const total = yield* Effect.gen(function* () {
    const c = Actor.client(V70)()
    yield* c.a({ n: 1 })
    yield* c.b({ n: 2 })
    yield* c.c({ n: 4 })
    yield* c.d({ n: 8 })
    return yield* c.total()
  }).pipe(Effect.provide(ShemProvider.host(v70).pipe(Layer.provideMerge(ShemProvider.memory))))
  assert.equal(total, 15)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
