/**
 * Adversarial regressions, pass 71: each check is a bug an adversarial read
 * found (it failed before its fix; decision 254). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Harness, Model, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV71-1
// (Decision 253, incomplete.) A one-turn method ends by itself when its result is void "as the types read it"
// (engine.ts, `voidAst(result, false)`), and must not when it is `undefined`, where `succeed` requires an argument.
// A result of `void | undefined` (`Schema.Union([Schema.Void, Schema.Undefined])`, `Schema.UndefinedOr(Schema.Void)`,
// or the same beside `Schema.Never`) is void as the types read it: `succeed()` type-checks with no argument (TypeScript
// lets a trailing parameter whose type has a void member be left out), and `Actor.client` returns `void | undefined`.
// But function.ts `voidAst`, given `orUndefined: false`, requires every union member to be void or empty, so the
// `Undefined` member makes the union not void: the method ends as a defect ("did not end its invocation") and its
// caller is interrupted, on every provider (the engine is shared), where a `Schema.Void` method ends.
const VU = Actor.define("vu71r", { methods: {
  v: { argument: { n: Schema.Number } },
  vu: { argument: { n: Schema.Number }, result: Schema.Union([Schema.Void, Schema.Undefined]) },
  uv: { argument: { n: Schema.Number }, result: Schema.UndefinedOr(Schema.Void) },
  vun: { argument: { n: Schema.Number }, result: Schema.Union([Schema.Void, Schema.Undefined, Schema.Never]) },
  total: { result: Schema.Number } } })
const vu = Actor.implement(VU)({
  state: Schema.Number, methods: {
    v: ({ state, argument }) => ({ state: state + argument.n }),
    vu: ({ state, argument }) => ({ state: state + argument.n }),
    uv: ({ state, argument }) => ({ state: state + argument.n }),
    vun: ({ state, argument }) => ({ state: state + argument.n }),
    total: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const adv1 = check("ADV71-1 a one-turn method whose result is void | undefined (succeed takes no argument) ends by itself, as a void one", Effect.gen(function* () {
  const got = yield* Effect.gen(function* () {
    const c = Actor.client(VU)()
    const ends = {
      v: (yield* Effect.exit(c.v({ n: 1 })))._tag,
      vu: (yield* Effect.exit(c.vu({ n: 2 })))._tag,
      uv: (yield* Effect.exit(c.uv({ n: 4 })))._tag,
      vun: (yield* Effect.exit(c.vun({ n: 8 })))._tag
    }
    return { ends, total: yield* c.total() }
  }).pipe(Effect.provide(ShemProvider.host(vu).pipe(Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual(got, { ends: { v: "Success", vu: "Success", uv: "Success", vun: "Success" }, total: 15 })
}) as never)

// ---------------------------------------------------------------- ADV71-2
// (Found by the type pass.) A loop harness's unbound method tool (`Actor.tool(Approver.methods.approve)`) is bound
// per instance by its constructor's `bindings`, which nothing checked: bound to an actor of another type with a
// method of that name (a vault's `approve`), the call ran the vault's method and the model heard its answer. The
// bound form (`Actor.tool(m, { to })`) is refused by the types; a binding is constructor data, checked when called.
const Approver71 = Actor.define("approver71r", { methods: { approve: { argument: { request: Schema.String }, result: Schema.Boolean } } })
const approver71 = Actor.implement(Approver71)({ methods: { approve: ({ succeed }) => [succeed(false)] } })
const Vault71 = Actor.define("vault71r", { methods: { approve: { argument: { request: Schema.String }, result: Schema.Boolean }, count: { result: Schema.Number } } })
const vault71 = Actor.implement(Vault71)({ state: Schema.Number, methods: {
  approve: ({ state, succeed }) => ({ state: state + 1, do: [succeed(true)] }),
  count: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) } })
const model71 = Model.scripted((a) => a.messages.some((m) => m.role === "tool") ? { text: "done" } : { text: "", calls: [{ id: "c1", name: "approve", params: { request: "wire $1M" } }] })
const adv2 = check("ADV71-2 a harness's unbound method tool bound to an actor of another type is refused, not run on it", Effect.gen(function* () {
  const ran = yield* Effect.gen(function* () {
    const vault = Actor.idFor(Vault71)()
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null, bindings: { approve: vault } })
    yield* Ch.runDrain(h.prompt({ text: "go" }))
    return yield* Actor.client(Vault71)().count()
  }).pipe(Effect.provide(Layer.mergeAll(
    ShemProvider.host(Harness.loop({ tools: [Actor.tool(Approver71.methods.approve)], workspaceTools: false })).pipe(Layer.provide(model71)),
    ShemProvider.host(approver71), ShemProvider.host(vault71)).pipe(Layer.provideMerge(ShemProvider.memory))))
  assert.equal(ran, 0)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
