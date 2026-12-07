// Adversarial compile-time checks, pass 5 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 187). Each expected
// error below names a wrong program that once compiled.
import { Actor, Child } from "shem"
import { Schema } from "effect"
import { serve } from "./shem-cloudflare.js"

// CF-E. Decision 186 compares called methods by signature "as
//       `Actor.Available` compares definitions", but `ActorTypesCalled`
//       uses `Exclude`, i.e. assignability, which is covariant where
//       `Actor.Available` is invariant: a served method whose signature is
//       wider than the called one (a result of string for "x", an error
//       where the caller expects none) counts as served. The caller then
//       decodes "y", or an error it has no Schema for, as B1's m: a defect.
const B1 = Actor.define("b5", { methods: { m: { result: Schema.Literal("x") } } })
const B2 = Actor.define("b5", { methods: { m: { result: Schema.String } } })
const b2 = Actor.implement(B2)({ methods: { m: ({ succeed }) => [succeed("y")] } })
const B3 = Actor.define("b5", { methods: { m: { result: Schema.Literal("x"), error: Schema.String } } })
const b3 = Actor.implement(B3)({ methods: { m: ({ fail }) => [fail("boom")] } })
const Caller = Actor.define("caller5", { methods: { go: { result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: {
    go: Child.invocation(Caller.methods.go, {
      children: { m: Child.one(B1.methods.m) },
      on: {
        start: ({ client }) => [client(Actor.upsert(B1)()).m()],
        done: { m: ({ input, succeed }) => [succeed(input.ok ? input.result : "z")] }
      }
    })
  }
})

export const typeOnly = () => {
  // @ts-expect-error CF-E the "b5" served here answers any string, where caller expects "x"
  serve({ actors: [caller, b2] })
  // @ts-expect-error CF-E ... or fails, where caller's b5.m cannot
  serve({ actors: [caller, b3] })
}
