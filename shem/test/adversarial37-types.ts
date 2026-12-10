// Adversarial compile-time checks, pass 37: type-safety holes an adversarial
// read found (decision 219). Each `@ts-expect-error` names a wrong program that compiles.
// Type-only: every check is inside a function never called.
import { Layer, Schema, Exit } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const Price37 = Fn.define("price37", { argument: Schema.Number, result: Schema.String })
const Host37 = Actor.define("host37", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
/** A Layer hosting Host37 that needs only the provider (no function). */
type Hosted37 = Layer.Layer<Actor.AvailableOf<typeof Host37>, never, ShemProvider.ShemProvider>
/** `wait` handled by an invocation child that calls price37. */
const waitByPrice37 = Method.implement(Host37.methods.wait)({ calls: { p: Call.many(Price37) }, on: {
  start: ({ argument: state, request }) => [request.p(state)],
  response: { p: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] } } })

// 1. `ActorImpl<D, ST, S, MI = unknown>`: what an actor requests is computed from its children `S` and
//    from its methods' implementations `MI` (`_methods?: MI`, covariant). `Actor.Implementation<D, ST, S>`,
//    the annotation users write (as pass 36's checks do), leaves `MI` at `unknown`, and an implementation
//    whose methods are handled by invocation children is assignable to it: the invocation children's
//    requests are erased, so `ShemProvider.host` (and every `host`) no longer requires
//    `Fn.Available<price37>`, and the program compiles without providing the function its actor calls.
// (decision 219: the annotation itself is refused, as it would erase the methods' requests; name `MI`, or drop
// the annotation)
export const annotatedVariable = () => {
  // @ts-expect-error the annotation leaves out what the methods' invocation children request (price37)
  const impl: Actor.Implementation<typeof Host37, undefined, {}> = Actor.implement(Host37)({ methods: { go: () => [], wait: waitByPrice37 } })
  const layer: Hosted37 = ShemProvider.host(impl)
  return layer
}
// (the same through a helper's declared return type)
// @ts-expect-error the declared return type leaves out what the methods' invocation children request
const makeHost37 = (): Actor.Implementation<typeof Host37, undefined, {}> => Actor.implement(Host37)({ methods: { go: () => [], wait: waitByPrice37 } })
export const helperReturnType = () => {
  const layer: Hosted37 = ShemProvider.host(makeHost37())
  return layer
}
// (already refused, for contrast: unannotated, `MI` keeps the invocation child, and its request)
export const unannotated = () => {
  const impl = Actor.implement(Host37)({ methods: { go: () => [], wait: waitByPrice37 } })
  // @ts-expect-error (already refused) the actor calls price37
  const layer: Hosted37 = ShemProvider.host(impl)
  return layer
}
