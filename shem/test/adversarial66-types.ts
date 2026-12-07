// Adversarial compile-time checks, pass 66: type-safety holes an adversarial read found (decision 249).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Fn } from "../src/shem/index.js"

// 1. Whether a call streams was decided twice, apart: the types read the part's value type (`Streams<Sg>`), every
//    runtime its AST (`ast._tag !== "Never"`). `Schema.Union([])` (and `Schema.Literals([])`) is typed never, so the
//    types said the call answers one value, but its AST is a `Union` of no members: every runtime read it as
//    streaming (a Channel client, no `trigger`, a policy refused). The fix is at run time, where `define` reads an
//    empty union as `Schema.Never` (function.ts `neverOf`), so the types' reading below is the one that runs
//    (`adversarial66.ts` checks it).
export const emptyUnionPart66 = () => Effect.gen(function* () {
  const E66 = Fn.define("e66", { result: Schema.Number, yields: Schema.Union([]) })
  const R66 = Fn.define("r66", { result: Schema.Number, receives: Schema.Literals([]) })
  const D66 = Actor.define("d66", { methods: { go: { result: Schema.Number, yields: Schema.Union([]) } } })
  const e = yield* Fn.client(E66)
  const n: number = yield* e()
  yield* e.trigger()
  const r = yield* Fn.client(R66)
  const m: number = yield* r()
  const d = yield* Actor.client(D66)()
  const k: number = yield* d.go()
  yield* d.go.schedule(new Date())
  const policied = Fn.implement(E66)(() => Effect.succeed(1), { timeout: "1 second" })
  return [n, m, k, policied]
})
