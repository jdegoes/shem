// Adversarial compile-time checks, pass 58: type-safety holes an adversarial read found (decision 240: a documented limit, these lines
// kept as the limit's examples; the guide says to give each part of a spec surely, one shape per definition).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Fn } from "../src/shem/index.js"

// 1. A spec part that may be absent, written as the guide writes conditional children and tools
//    (`{ ...(c ? { result } : {}) }`), is an optional key: `ArgOf`, `ResultOf`, `Part` (error, yields, receives)
//    and `CtorOf` match only a required key, so the part reads as absent (void, or never for an error) while
//    `schemasOf` uses its Schema whenever it is there.
export const resultOptional58 = (c: boolean) => {
  const F = Fn.define("r58", { argument: Schema.Number, ...(c ? { result: Schema.Number } : {}) })
  // (the limit) the result is a number when c holds: undefined is not one
  return Fn.implement(F)(() => Effect.succeed(undefined))
}
export const argumentOptional58 = (c: boolean) => Effect.gen(function* () {
  const F = Fn.define("a58", { ...(c ? { argument: Schema.Number } : {}), result: Schema.Number })
  const f = yield* Fn.client(F)
  // (the limit) the argument is a number when c holds
  return yield* f()
})
export const errorOptional58 = (c: boolean) => {
  const F = Fn.define("e58", { argument: Schema.Number, ...(c ? { error: Schema.String } : {}) })
  // @ts-expect-error (the limit) the function may fail with a string: give the part surely
  return Fn.implement(F)(() => Effect.fail("bad"))
}
export const makeOptional58 = (c: boolean) => {
  const D = Actor.define("m58", { ...(c ? { make: Schema.Number } : {}), methods: { go: {} } })
  // (the limit) D's actors take a number to construct when c holds
  return Actor.upsert(D)()
}
export const methodResultOptional58 = (c: boolean) => {
  const D = Actor.define("mr58", { methods: { go: { ...(c ? { result: Schema.Number } : {}) } } })
  return Actor.implement(D)({
    // (the limit) go's result is a number when c holds
    methods: { go: ({ succeed }) => [succeed(undefined)] }
  })
}

// 2. A spec typed as a union (`c ? specA : specB`) gives one signature, not a union of signatures, so the
//    guide's rule for a definition typed as a union (arguments fitting every member) never applies: a union of
//    Schemas reads as the union of their types (a string passes where the Schema may be Number), and a union of
//    field records, which TypeScript normalizes with `b?: undefined` keys, is no `Schema.Struct.Fields`, so it
//    reads as void.
export const argumentUnionSchemas58 = (c: boolean) => Effect.gen(function* () {
  const F = Fn.define("us58", c ? { argument: Schema.String } : { argument: Schema.Number })
  const f = yield* Fn.client(F)
  // (the limit) the argument may be a number: a string fits only one member
  return yield* f("x")
})
export const argumentUnionFields58 = (c: boolean) => Effect.gen(function* () {
  const F = Fn.define("uf58", c ? { argument: { a: Schema.String } } : { argument: { b: Schema.Number } })
  const f = yield* Fn.client(F)
  // (the limit) the argument is { a } or { b }, never nothing
  return yield* f()
})
export const argumentFieldsUnion58 = (c: boolean) => Effect.gen(function* () {
  const F = Fn.define("fu58", { argument: c ? { a: Schema.String } : { b: Schema.Number } })
  const f = yield* Fn.client(F)
  // (the limit) the argument is { a } or { b }, never nothing
  return yield* f()
})
