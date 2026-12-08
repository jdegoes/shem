// Adversarial compile-time checks, pass 110 (type-only; never run, and not bundled). Each expected error names a
// wrong program that compiles while its hole is open.
// (a literal key that a pattern beside it covers, `c0` beside `` `c${string}` ``, holding another child than the
// pattern's, requested nothing: `ChildDefs` (shem's internal/requirements.ts) indexed the children by `keyof S`, in which the
// pattern absorbs the literals it matches. So `host` asked no `functions` for the function c0 calls, and the call was
// a defect, "no implementation of f110cluster". Decision 301 refused such children where they are given; decision 313
// since refuses every key that is not a string literal there, so the program is refused, and its `host` asks for
// what its other children request.)
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn } from "shem"
import { host } from "./shem-cluster.js"

const F110 = Fn.define("f110cluster", { argument: Schema.Number, result: Schema.Number })
const G110 = Fn.define("g110cluster", { argument: Schema.Number, result: Schema.Number })
const A110 = Actor.define("a110cluster", { methods: { go: { result: Schema.Number } } })
const pat110 = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })
const lit110 = <A, B>(a: A, b: B): { c0: A } & Record<`c${string}`, B> => Object.assign({ c0: a }, pat110(b)) as never
// @ts-expect-error children: the key `c${string}` is not a string literal (decision 313)
const a110 = Actor.implement(A110)({
  children: lit110(Child.one(F110), Child.one(G110)),
  on: { start: (cx) => [cx.call("c0", 1)] }, methods: { go: ({ succeed }) => [succeed(1)] }
})
const fL110 = Fn.implement(F110)((n) => Effect.succeed(n))
const gL110 = Fn.implement(G110)((n) => Effect.succeed(n))

export const literalBesidePattern110 = () =>
  host({ actors: [a110], functions: gL110, sqlite: "shem110.db", runner: { port: 34110 } })
export const literalBesidePatternServed110 = () => host({ actors: [a110], functions: Layer.mergeAll(fL110, gL110), sqlite: "shem110.db", runner: { port: 34110 } })
