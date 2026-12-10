// Adversarial compile-time checks, pass 16: type-safety holes an adversarial
// read found (decision 198). Each expected error names a wrong program that
// once compiled.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema, Exit } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

// 1. (Incomplete, decision 196: "an `any` signature stands for `Signature`
//    wherever requirements are computed".) `Fn.client`, `Fn.implement` and
//    `Fn.intercept` type their evidence as `FnAvailable<Sg["name"], Sg>`, not
//    through `FnAvailableOf`: for a function typed `Fn<any>` (the type
//    `Fn.AnyTool` and `ShemProvider.remote` use) that is `FnAvailable<any, any>`,
//    which any function's Layer discharges, and which, provided, discharges
//    every function's requirement. Both programs below die with "Service not
//    found: shem/fn/…". `Http.handler(G16)` already requires
//    `FnAvailable<string, Signature>` and is rejected with p16's Layer.
const P16 = Fn.define("p16", { result: Schema.Number })
const p16 = Fn.implement(P16)(() => Effect.succeed(1))
const G16: Fn.Fn<any> = Fn.define("g16", { result: Schema.Number })
export const clientOfAnyFunction = () => {
  // @ts-expect-error g16 is not available: p16's Layer does not implement it
  const run: Effect.Effect<unknown> = Effect.provide(Fn.client(G16), p16)
  return run
}
const g16 = Fn.implement(G16)(() => Ch.end(1))
export const anyImplementationForEveryFunction = () => {
  // @ts-expect-error p16 is not available: g16's Layer does not implement it
  const run: Effect.Effect<unknown> = Effect.provide(Fn.client(P16), g16)
  return run
}
const User = Actor.define("user16", { methods: { go: { result: Schema.Number } } })
const user = Actor.implement(User)({
  methods: {
    go: Method.implement(User.methods.go)({
      calls: { p: Call.one(P16) },
      on: { start: ({ request }) => [request.p()], response: { p: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] } }
    })
  }
})
export const hostWithAnyImplementation = () => {
  // @ts-expect-error user16 calls p16, which g16's Layer does not implement
  const env: Layer.Layer<Actor.Available<"user16", typeof User>, never, never> = ShemProvider.host(user).pipe(Layer.provide(g16), Layer.provideMerge(ShemProvider.memory))
  return env
}
