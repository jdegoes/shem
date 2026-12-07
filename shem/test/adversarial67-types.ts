// Adversarial compile-time checks, pass 67: type-safety holes an adversarial read found (decision 250).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Fn } from "../src/shem/index.js"

// 1. Pass 66 (decision 249) read an empty union as never at run time, but other parts typed never are not
//    `Schema.Never` and not an empty union either: a union of never members (`Schema.Union([Schema.Never])`), a
//    suspended never (`Schema.suspend(() => Schema.Never)`), an empty enum (`Schema.Enum({})`). The types read each
//    as no elements (an Effect client, `trigger`, `schedule`, a policy), every runtime its AST (a `Union`, a
//    `Suspend`, an `Enum`) as streaming: the client's `yield*` dies, `trigger` is missing, the policy is refused.
//    Everything below compiles, as it should; the fix is at run time, where `neverOf` (function.ts) reads every
//    schema whose values are none as `Schema.Never` (a runtime check must accompany it, as `adversarial66.ts` does).
export const neverPartsNotEmptyUnion67 = () => Effect.gen(function* () {
  const U = Fn.define("u67", { result: Schema.Number, yields: Schema.Union([Schema.Never]) })
  const S = Fn.define("s67", { result: Schema.Number, yields: Schema.suspend(() => Schema.Never) })
  const N = Fn.define("n67", { result: Schema.Number, yields: Schema.Enum({}) })
  const R = Fn.define("r67", { result: Schema.Number, receives: Schema.Union([Schema.Union([])]) })
  const D = Actor.define("d67", { methods: { go: { result: Schema.Number, yields: Schema.Union([Schema.Never]) } } })
  const u = yield* Fn.client(U)
  const a: number = yield* u()
  yield* u.trigger()
  const b: number = yield* (yield* Fn.client(S))()
  const c: number = yield* (yield* Fn.client(N))()
  const e: number = yield* (yield* Fn.client(R))()
  const d = yield* Actor.client(D)()
  const k: number = yield* d.go()
  yield* d.go.schedule(new Date())
  const policied = Fn.implement(U)(() => Effect.succeed(1), { timeout: "1 second" })
  return [a, b, c, e, k, policied]
})
