// Adversarial compile-time checks, pass 13 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 195). Each line marked
// "rejects a correct program" once failed to compile; each expected error
// names a wrong program that once compiled.
import { Schema, Exit } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"

// CF-13a. `ActorTypesCalled` compares called and hosted methods through
//         `Wrapped<Sg>` (`Sg extends Signature`, the narrowing decision 193
//         removed elsewhere) and `Exclude`, which defer for an actor type a
//         helper defines, even under a pattern of its own: a helper hosting a
//         caller beside the very actor type it calls is refused.
export const hostCallerAndHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const Svc = Actor.define(name, { methods: { get: { result: Schema.Number } } })
  const svc = Actor.implement(Svc)({ methods: { get: ({ succeed }) => [succeed(1)] } })
  const Caller = Actor.define("caller13", { methods: { run: { argument: { id: Actor.idSchema(Svc) }, result: Schema.Number } } })
  const caller = Actor.implement(Caller)({
    methods: {
      run: Method.implement(Caller.methods.run)({
        calls: { get: Call.one(Svc.methods.get) },
        on: {
          start: ({ argument: state, request }) => [request.get(undefined, state.id)],
          response: { get: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
        }
      })
    }
  })
  // rejects a correct program: the caller and the actor type it calls, hosted together
  return host({ actors: [caller, svc] })
}

// CF-13b. `HostOptions` tests `[FunctionsRequired<As>] extends [never]`, and
//         `FunctionsRequired` filters all of `RequirementsOf` for function evidence
//         (`OnlyFnEvidence`): with the `Actor.Available` of an actor type a
//         helper defines among them, the test does not reduce, and neither
//         form of `functions` fits, though the actors call no function.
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
export const hostMakerAndHelperActor = <const N extends `svc.${string}`>(name: N) => {
  const { svc, maker } = makerOf(name)
  // rejects a correct program: an actor creating the helper's actor type, both hosted, no function called
  return host({ actors: [maker, svc] })
}

// CF-13c. `CalledMethod` matches `{ readonly kind?: infer K }`, a weak type
//         (only optional properties) that a kindless signature does not
//         match: a hand-written method signature (no `kind`; decision 194
//         classifies it by its owner, "svc13c", so a method) is never a
//         called method, and `host` accepts a Worker that does not host the
//         actor type it calls (the same caller with `Svc.methods.get` is
//         refused).
const Svc13 = Actor.define("svc13c", { methods: { get: { result: Schema.Number } } })
type GetSig = {
  readonly name: "get"; readonly owner: "svc13c"; readonly argument: void; readonly result: number
  readonly error: never; readonly yields: never; readonly receives: never
}
declare const Get: Actor.Method<GetSig>
const Caller13 = Actor.define("caller13c", { methods: { run: { argument: { id: Actor.idSchema(Svc13) }, result: Schema.Number } } })
const callerOfHandWritten = Actor.implement(Caller13)({
  methods: {
    run: Method.implement(Caller13.methods.run)({
      calls: { get: Call.one(Get) },
      on: {
        start: ({ argument: state, request }) => [request.get(undefined, state.id)],
        response: { get: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
      }
    })
  }
})
export const hostCallerOfHandWrittenMethod = () =>
  // @ts-expect-error svc13c, which the caller calls, is not hosted here
  host({ actors: [callerOfHandWritten] })
