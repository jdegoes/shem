/**
 * Adversarial regressions, pass 66: each check is a bug an adversarial read
 * found (it failed before its fix; decision 249). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV66-1
// A part typed never that is not `Schema.Never` (`Schema.Union([])`, `Schema.Literals([])`, an empty union): the
// types read it as no elements (an Effect client, `trigger`, a policy), every runtime read its AST (a Union) as
// streaming: `yield*` of the client was a defect, `trigger` missing, a policy refused. `define` now reads it as never.
const E66 = Fn.define("e66r", { result: Schema.Number, yields: Schema.Union([]) })
const R66 = Fn.define("r66r", { result: Schema.Number, receives: Schema.Literals([]) })
const D66 = Actor.define("d66r", { methods: { go: { result: Schema.Number, yields: Schema.Union([]) } } })
const d66 = Actor.implement(D66)({ methods: { go: ({ succeed }) => [succeed(3)] } })
const adv1 = check("ADV66-1 a part typed never by an empty union is no stream: its call answers one value, as its type says", Effect.gen(function* () {
  const e66 = Fn.implement(E66)(() => Effect.succeed(1), { timeout: "1 second" })
  const r66 = Fn.implement(R66)(() => Effect.succeed(2))
  const got = yield* Effect.gen(function* () {
    const e = yield* Fn.client(E66)
    const r = yield* Fn.client(R66)
    const d = yield* Actor.client(D66)()
    yield* e.trigger()
    return [yield* e(), yield* r(), yield* d.go()]
  }).pipe(Effect.provide(ShemProvider.host(d66).pipe(Layer.provideMerge(Layer.mergeAll(e66, r66)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual(got, [1, 2, 3])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
