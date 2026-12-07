/**
 * Adversarial regressions, pass 67: each check is a bug an adversarial read
 * found (it failed before its fix; decision 250). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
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

// ---------------------------------------------------------------- ADV67-1
// Decision 249 reads a part typed never by an EMPTY union as `Schema.Never` (function.ts `neverOf`), but other
// Schemas whose type is never too are still read as streaming by every runtime (their AST is not `Never`): a union
// of never (`Schema.Union([Schema.Never])`, `Schema.Union([Schema.Union([])])`) and a suspended never
// (`Schema.suspend(() => Schema.Never)`). The types make the client an Effect; the runtime hands back a Channel.
const E67 = Fn.define("e67u", { result: Schema.Number, yields: Schema.Union([Schema.Never]) })
const S67 = Fn.define("s67s", { result: Schema.Number, yields: Schema.suspend(() => Schema.Never) })
const N67 = Fn.define("n67e", { result: Schema.Number, yields: Schema.Enum({}) })
const R67 = Fn.define("r67n", { result: Schema.Number, receives: Schema.Union([Schema.Union([])]) })
const D67 = Actor.define("d67u", { methods: { go: { result: Schema.Number, yields: Schema.Union([Schema.Never]) } } })
const d67 = Actor.implement(D67)({ methods: { go: ({ succeed }) => [succeed(3)] } })
const adv1 = check("ADV67-1 a part typed never by a union of never, or a suspended never, is no stream: its call answers one value", Effect.gen(function* () {
  const e67 = Fn.implement(E67)(() => Effect.succeed(1))
  const s67 = Fn.implement(S67)(() => Effect.succeed(4))
  const r67 = Fn.implement(R67)(() => Effect.succeed(2))
  const n67 = Fn.implement(N67)(() => Effect.succeed(5))
  const got = yield* Effect.gen(function* () {
    const e = yield* Fn.client(E67)
    const s = yield* Fn.client(S67)
    const r = yield* Fn.client(R67)
    const d = yield* Actor.client(D67)()
    const n = yield* Fn.client(N67)
    // (a Channel where the types promise an Effect: `yield*` of it would be a defect)
    const one = (x: unknown) => Effect.isEffect(x) ? (x as Effect.Effect<number>) : Effect.succeed("a Channel")
    return [yield* one(e()), yield* one(s()), yield* one(r()), yield* one(d.go()), yield* one(n())]
  }).pipe(Effect.provide(ShemProvider.host(d67).pipe(Layer.provideMerge(Layer.mergeAll(e67, s67, r67, n67)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual(got, [1, 4, 2, 3, 5])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
