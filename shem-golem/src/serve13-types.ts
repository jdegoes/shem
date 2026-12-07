// Adversarial compile-time checks, pass 13 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 195). Each line marked
// "rejects a correct program" once failed to compile.
import { Schema } from "effect"
import { Actor, Child } from "shem"
import { serve } from "./shem-golem.js"

// G-13a. `ServeOptions` tests `[FunctionsNeeded<As>] extends [never]`, and
//        `FunctionsNeeded` filters all of `NeedsOf` for function evidence
//        (`OnlyFnEvidence`): with the `Actor.Available` of an actor type a
//        helper defines among them, the test does not reduce, and neither
//        form of `functions` fits, though the actors call no function (on
//        Golem the created type may be served by another component).
const makerOf = <const N extends string>(name: N) => {
  const Svc = Actor.define(name, { methods: { get: { result: Schema.Number } } })
  const svc = Actor.implement(Svc)({ methods: { get: ({ succeed }) => [succeed(1)] } })
  const Maker = Actor.define("maker13", { methods: { run: { result: Schema.Number } } })
  const maker = Actor.implement(Maker)({
    methods: {
      run: Child.invocation(Maker.methods.run, {
        children: { make: Child.one(Actor.create(Svc)) },
        on: {
          start: ({ call }) => [call("make")],
          done: { make: ({ input, succeed }) => input.ok ? [succeed(1)] : [] }
        }
      })
    }
  })
  return { svc, maker }
}
export const serveMakerOfHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const { maker } = makerOf(name)
  // rejects a correct program: an actor creating the helper's actor type, no function called
  return serve({ actors: [maker] })
}
export const serveMakerAndHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const { svc, maker } = makerOf(name)
  // rejects a correct program: the same, beside the created type
  return serve({ actors: [maker, svc] })
}
