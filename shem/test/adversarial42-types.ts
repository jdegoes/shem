// Adversarial compile-time checks, pass 42: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const Price42 = Fn.define("price42", { argument: Schema.Number, result: Schema.String })
const Host42 = Actor.define("host42", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
/** A Layer hosting Host42 that needs only the provider: what a host of an actor calling price42 must not be. */
type HostedAlone42 = Layer.Layer<Actor.AvailableOf<typeof Host42>, never, ShemProvider.ShemProvider>
/** `wait` handled by an invocation child that calls price42. */
const waitByPrice42 = Method.implement(Host42.methods.wait)({ calls: { p: Call.many(Price42) }, on: { start: ({ argument: state, request }) => [request.p(state)] } })
/** An implementation whose method's invocation child calls price42. */
const byMethod42 = Actor.implement(Host42)({ methods: { go: () => [], wait: waitByPrice42 } })
/** An implementation whose own child calls price42. */
const byChild42 = Actor.implement(Host42)({
  calls: { p: Call.many(Price42) },
  methods: { go: ({ request }) => [request.p(1)], wait: ({ succeed }) => [succeed("x")] }
})

// 1. `AllRequests` takes the known-requests branch whenever the type has `children`, and reads `_methods` as
//    optional: a type without `_methods` matches with `MI = unknown`, so the methods' requests are none, not
//    unknown. Pass 41's `UnknownRequests` branch is reached only when `children` is missing too.
export const omitMethods = () => {
  const i: Omit<typeof byMethod42, "_methods"> = byMethod42
  // @ts-expect-error the method's invocation child calls price42, which this Layer does not require
  const layer: HostedAlone42 = ShemProvider.host(i)
  return layer
}
export const anyWithChildren = () => {
  const i: Actor.AnyImplementation<typeof Host42> & { readonly children: {} } = byChild42
  // @ts-expect-error the actor's own child calls price42, which this Layer does not require
  const layer: HostedAlone42 = ShemProvider.host(i)
  return layer
}
