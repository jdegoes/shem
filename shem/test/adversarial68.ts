/**
 * Adversarial regressions, pass 68: each check is a bug an adversarial read
 * found (it failed before its fix; decision 251). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Fn, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV68-1
// (Decision 250, incomplete.) function.ts `emptyAst` shares one `seen` set across a union's members, so a member
// met a second time (the same AST: `Schema.Never`'s is one object, as is any Schema reused) is taken as "recursive,
// not empty". A union of never twice (`Schema.Union([Schema.Never, Schema.Never])`, a suspended never beside
// `Schema.Never`, an empty enum used twice) is typed never, but read as streaming: the client hands back a Channel
// where its types promise an Effect.
const E = Schema.Enum({})
const parts = {
  nn: Schema.Union([Schema.Never, Schema.Never]),
  sn: Schema.Union([Schema.suspend(() => Schema.Never), Schema.Never]),
  ee: Schema.Union([E, E])
}
const adv1 = check("ADV68-1 a part typed never by a union naming the same never member twice is no stream: its call answers one value", Effect.gen(function* () {
  const got: Record<string, unknown> = {}
  for (const [k, yields] of Object.entries(parts)) {
    const D: any = Fn.define(`adv681${k}`, { result: Schema.Number, yields: yields as Schema.Codec<unknown> })
    const impl = (Fn.implement as any)(D)(() => Effect.succeed(1)) as Layer.Layer<never>
    got[k] = yield* (Effect.gen(function* () {
      const c: any = yield* (Fn.client(D as any) as unknown as Effect.Effect<unknown>)
      const x = c()
      return Effect.isEffect(x) ? yield* (x as Effect.Effect<number>) : "a Channel"
    }).pipe(Effect.provide(impl.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  }
  assert.deepEqual(got, { nn: 1, sn: 1, ee: 1 })
}) as never)

// ---------------------------------------------------------------- ADV68-2
// (Decision 250, regression.) `emptyAst` forces a top-level `Schema.suspend` when `define` runs (`a.thunk()`), so a
// part suspended over a Schema declared later in the module (what `Schema.suspend` is for: forward and mutual
// references) throws a ReferenceError at definition: the module does not load. Before decision 250 a suspension
// was never forced at definition.
// (defined as the module loads, as an application defines it: the Schemas below are not yet initialized)
const defined = (() => {
  try {
    Fn.define("adv682y", { result: Schema.Number, yields: Schema.suspend((): Schema.Codec<number> => LaterYield) })
    Fn.define("adv682e", { result: Schema.Number, error: Schema.suspend((): Schema.Codec<string> => LaterError) })
    return "defined"
  } catch (e) { return `threw: ${e instanceof Error ? e.message : String(e)}` }
})()
const adv2 = check("ADV68-2 a part suspended over a Schema declared later can be defined (one define cannot force yet is left as it is)", Effect.sync(() => {
  assert.equal(defined, "defined")
}) as never)
const LaterYield = Schema.Number
const LaterError = Schema.String

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
