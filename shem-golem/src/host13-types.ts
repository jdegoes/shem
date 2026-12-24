// Adversarial compile-time checks, pass 13 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 195). Each line marked
// "rejects a correct program" once failed to compile.
import { Schema, Exit } from "effect"
import { Actor, Call, Method } from "shem"
import { host, cleanupFromEnv } from "./shem-golem.js"

// G-13a. `HostOptions` tests `[FunctionsRequired<As>] extends [never]`, and
//        `FunctionsRequired` filters all of `RequirementsOf` for function evidence
//        (`OnlyFnEvidence`): with the `Actor.Available` of an actor type a
//        helper defines among them, the test does not reduce, and neither
//        form of `functions` fits, though the actors call no function (on
//        Golem the created type may be hosted by another component).
const makerOf = <const N extends string>(name: N) => {
  const Svc = Actor.define(name, { methods: { get: { result: Schema.Number } } })
  const svc = Actor.implement(Svc)({ methods: { get: ({ succeed }) => [succeed(1)] } })
  const Maker = Actor.define("maker13", { methods: { run: { result: Schema.Number } } })
  const maker = Actor.implement(Maker)({
    methods: {
      run: Method.implement(Maker.methods.run)({
        calls: { make: Call.one(Actor.create(Svc)) },
        on: {
          start: ({ request }) => [request.make()],
          response: { make: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(1)] : [] }
        }
      })
    }
  })
  return { svc, maker }
}
export const hostMakerOfHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const { maker } = makerOf(name)
  // rejects a correct program: an actor creating the helper's actor type, no function called
  return host({ cleanup: cleanupFromEnv, actors: [maker] })
}
export const hostMakerAndHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const { svc, maker } = makerOf(name)
  // rejects a correct program: the same, beside the created type
  return host({ cleanup: cleanupFromEnv, actors: [maker, svc] })
}
