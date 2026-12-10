// Adversarial compile-time checks, pass 39: type-safety holes an adversarial read found.
// Each `@ts-expect-error` names a wrong program that compiles; each plain line marked "(over-tight)" is a
// correct program the types reject (it errors today).
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const Price39 = Fn.define("price39", { argument: Schema.Number, result: Schema.String })
const Tax39 = Fn.define("tax39", { argument: Schema.Number, result: Schema.String })
const Host39 = Actor.define("host39", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
/** A Layer hosting Host39 that needs only the provider (no function). */
type Hosted39 = Layer.Layer<Actor.AvailableOf<typeof Host39>, never, ShemProvider.ShemProvider>
const go39 = () => []
/** `wait` handled by an invocation child that calls price39 (or tax39). */
const waitByPrice39 = Method.implement(Host39.methods.wait)({ calls: { p: Call.many(Price39) }, on: { start: ({ argument: state, request }) => [request.p(state)] } })
const waitByTax39 = Method.implement(Host39.methods.wait)({ calls: { p: Call.many(Tax39) }, on: { start: ({ argument: state, request }) => [request.p(state)] } })

// 1. A generic helper drops the methods' requests. `"~shem/methodRequirements"` is
//    `(requirements: RequestsOf<MethodDefs<MI>>) => RequestsOf<MethodDefs<MI>>`; with `MI` a helper's type
//    parameter, TypeScript relates the deferred `RequestsOf<…>` through its constraint, where
//    `MethodDefs<MI>` (`keyof unknown` is never) is never: so `ActorImpl<D, ST, S, MI>` is assignable to
//    `ActorImpl<D, ST, S>` (MI unknown, requesting nothing) inside the helper, and its caller hosts an actor
//    calling price39 with no Layer for price39.
const keepImpl39 = <MI>(impl: Actor.Implementation<typeof Host39, undefined, {}, MI>): Actor.Implementation<typeof Host39, undefined, {}> =>
  // @ts-expect-error the declared return type leaves out what the methods' invocation children request
  impl
export const genericHelperDropsRequirements = () => {
  const layer: Hosted39 = ShemProvider.host(keepImpl39(Actor.implement(Host39)({ methods: { go: go39, wait: waitByPrice39 } })))
  return layer
}

// 2. (Over-tight.) The marker is invariant, so an annotation naming more than the implementation requests
//    (a union of the methods' types, as a helper choosing between implementations declares) is refused,
//    though it only over-states the requirements: `host` then requires both price39 and tax39, which is sound.
type ByPrice39 = { go: typeof go39; wait: typeof waitByPrice39 }
type ByTax39 = { go: typeof go39; wait: typeof waitByTax39 }
export const chooseImpl39 = (c: boolean): Actor.Implementation<typeof Host39, undefined, {}, ByPrice39 | ByTax39> =>
  c ? Actor.implement(Host39)({ methods: { go: go39, wait: waitByPrice39 } }) : Actor.implement(Host39)({ methods: { go: go39, wait: waitByTax39 } })
export const widerMethods = () => {
  const impl: Actor.Implementation<typeof Host39, undefined, {}, { go: typeof go39; wait: typeof waitByPrice39 | typeof waitByTax39 }> = Actor.implement(Host39)({ methods: { go: go39, wait: waitByPrice39 } })
  return impl
}
