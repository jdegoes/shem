// Adversarial compile-time checks, pass 64: type-safety holes an adversarial read found (decision 246).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, TestRuntime } from "../src/shem/index.js"

declare const runtime: TestRuntime

// 1. Decisions 233 and 245 read a member of a union that "takes nothing" as taking any, as its `Schema.Void` does
//    (`ArgsAll`, `ConstructorArg`: `Voidish<A> extends true ? unknown : A`). But `Voidish` is true of `undefined` too,
//    and a `Schema.Undefined` member takes only `undefined`: given the other member's `{ a: 1 }`, its decode or encode
//    fails ("Expected undefined"), a defect, at creation and at the method call alike.
const DU64 = Actor.define("du64", { make: Schema.Undefined, methods: { go: { argument: Schema.Undefined, result: Schema.Number } } })
const DA64 = Actor.define("da64", { make: { a: Schema.Number }, methods: { go: { argument: { a: Schema.Number }, result: Schema.Number } } })
export const undefinedMemberOfUnion64 = (c: boolean) => Effect.gen(function* () {
  // @ts-expect-error the actor may be du64, whose constructor takes only undefined: { a } fits no member's for sure
  const a = yield* Actor.create(c ? DU64 : DA64)({ a: 1 })
  // @ts-expect-error the actor may be du64, whose constructor takes only undefined: { a } fits no member's for sure
  const r = runtime.create(c ? DU64 : DA64)({ a: 1 })
  // @ts-expect-error the actor may be du64, whose go takes only undefined: { a } fits no member's for sure
  const x = yield* a.go({ a: 1 })
  return [a, r, x]
})
