// Adversarial compile-time checks, pass 31: type-safety holes an adversarial
// read found (decision 213). Each `@ts-expect-error` names a wrong program that compiles;
// each plain line marked "correct" is a correct program rejected.
// Type-only: every check is inside a function never called.
import { Schema, Exit } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"

// 1. A helper generic in its actor's name (as `Harness.named(name)` is)
//    cannot end, fail or yield on the invocations it serves: `serving.<m>`'s
//    handles are `Incoming<Sv[K] extends Signature ? Sv[K] : never>`, a
//    conditional that stays deferred while the owner is a type parameter, so
//    `Known` cannot read the handle's method name and takes `[never]`. The
//    guide's approval pattern then builds only for a literal actor name
//    (`succeedFor(caller, v)` on the invocation's own handle builds).
const approvalSpec31 = { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean, error: Schema.String, yields: Schema.Number },
  decide: { argument: { yes: Schema.Boolean } } } } as const
export const approverNamed = <const N extends `approver31.${string}`>(name: N) => {
  const A = Actor.define(name, approvalSpec31)
  return Actor.implement(A)({
    methods: {
      approve: Method.implement(A.methods.approve)({}),
      decide: ({ serving, argument, succeedFor, emitFor, failFor }) => [
        // correct: ending a waiting approve invocation with its boolean result
        ...Object.values(serving.approve).map((h) => succeedFor(h,
          argument.yes)),
        // correct: yielding one of its elements
        ...Object.values(serving.approve).map((h) => emitFor(h,
          1)),
        // correct: failing it with its declared error
        ...Object.values(serving.approve).map((h) => failFor(h,
          "no"))
      ]
    }
  })
}

// 2. A helper generic in a function's name (a pattern of its own, as the
//    guide advises) cannot send elements to a request of that function:
//    `send`'s `Known` reads `OneMethod<N>`, a conditional on the generic
//    name, so its argument is `[never]` in the helper. Calling, awaiting
//    and ending such a request all build; only sending does not.
export const senderNamed = <const N extends `sum31.${string}`>(name: N) => {
  const Sum = Fn.define(name, { receives: Schema.Number, result: Schema.Number })
  const Go = Actor.define("go31", { methods: { go: { receives: Schema.Number, result: Schema.Number } } })
  const asChild = Call.handled(Sum, { on: { start: ({ callee, send }) => [
    // correct: a request sending its callee a number (Sum receives numbers)
    send(callee,
      1)
  ] } })
  const asParent = Method.implement(Go.methods.go)({
    calls: { s: Call.one(Sum) },
    on: {
      start: ({ request }) => [request.s()],
      received: ({ calls, send, element }) => calls.s === undefined ? [] : [
        // correct: forwarding a received number to the Sum request it made
        send(calls.s,
          element)
      ],
      response: { s: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : 0)] }
    }
  })
  return [asChild, asParent]
}

// 3. A linked request to an actor's method that takes no argument must
//    still spell `argument: undefined` in `startWith`: `StartOf` is
//    `{ to; argument: Sg["argument"] }`, where every other way of starting
//    a request (`call`, `request(id).m()`, `enter`, a function's `startWith`)
//    leaves a void argument out.
const Clock31 = Actor.define("clock31", { methods: { wait: { result: Schema.String } } })
const Waiter31 = Actor.define("waiter31", { methods: { go: {} } })
export const startWithVoidMethod = () => Actor.implement(Waiter31)({
  calls: { w: Call.linked(Clock31.methods.wait) },
  startWith: {
    // correct: the method takes nothing, so only its actor is named
    w: () => ({ to: Actor.idFor(Clock31)() })
  },
  methods: { go: () => [] }
})
