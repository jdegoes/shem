// Adversarial compile-time checks, pass 40: type-safety holes an adversarial read found.
// Each plain line marked "(over-tight)" is a correct program the types reject (it errors today).
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const Price40 = Fn.define("price40", { argument: Schema.Number, result: Schema.String })
const Host40 = Actor.define("host40", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
/** A Layer hosting Host40 that needs price40 and the provider. */
type HostedWithPrice40 = Layer.Layer<Actor.AvailableOf<typeof Host40>, never, ShemProvider.ShemProvider | Fn.AvailableOf<Fn.SignatureOf<typeof Price40>>>
/** `wait` handled by an invocation child that calls price40. */
const waitByPrice40 = Method.implement(Host40.methods.wait)({ calls: { p: Call.many(Price40) }, on: { start: ({ argument: state, request }) => [request.p(state)] } })

// 1. (Over-tight.) A helper generic over the whole implementation, constrained by the natural bound
//    `Actor.Implementation<D, ST, S>`, keeps the implementation's own type `I` (nothing is erased: `host`
//    reads the requests from `I`), yet is refused for any implementation whose methods' invocation children
//    request something. `MI` defaults to `unknown`, whose marker is `{ none: true }` (decision 221), so the
//    bound means "requests nothing", and the argument's `{ some: … }` marker does not fit it. The same holds
//    for a non-generic parameter that only reads the implementation (its definition, say). There is no
//    public bound for "any implementation of D" short of an explicit `any`.
//    (Decision 222: `Actor.AnyImplementation<D>` is that bound, exported and documented; an
//    `Actor.Implementation<D, ST, S>` bound still means "requests nothing", a known limit: the same type as an
//    annotation, which must refuse. The lines with it stay, each expected to fail.)
const hostOf40 = <I extends Actor.Implementation<typeof Host40, undefined, {}>>(impl: I) => ShemProvider.host(impl)
export const constrainedHelper = () => {
  // (the limit, checked) an `Actor.Implementation` bound means "requests nothing"
  // @ts-expect-error (the limit) an `Actor.Implementation` bound means "requests nothing"
  const layer: HostedWithPrice40 = hostOf40(Actor.implement(Host40)({ methods: { go: () => [], wait: waitByPrice40 } }))
  return layer
}
const nameOf40 = (impl: Actor.Implementation<typeof Host40, undefined, {}>): string => impl.definition.name
// @ts-expect-error (the limit) as a parameter too
export const readOnlyParameter = () => nameOf40(Actor.implement(Host40)({ methods: { go: () => [], wait: waitByPrice40 } }))
// the bound for any implementation of a definition: it takes this one, and the helper keeps its requests
const hostAny40 = <I extends Actor.AnyImplementation<typeof Host40>>(impl: I) => ShemProvider.host(impl)
export const anyBound = () => {
  const layer: HostedWithPrice40 = hostAny40(Actor.implement(Host40)({ methods: { go: () => [], wait: waitByPrice40 } }))
  return layer
}
const nameAny40 = (impl: Actor.AnyImplementation<typeof Host40>): string => impl.definition.name
export const anyParameter = () => nameAny40(Actor.implement(Host40)({ methods: { go: () => [], wait: waitByPrice40 } }))
