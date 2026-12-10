// Adversarial compile-time checks, pass 38: type-safety holes an adversarial
// read found (decision 220). Each plain line below is a correct program the types reject (it errors today).
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, ShemProvider, Method } from "../src/shem/index.js"

const Host38 = Actor.define("host38", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
type Hosted38 = Layer.Layer<Actor.AvailableOf<typeof Host38>, never, ShemProvider.ShemProvider>

// 1. (Over-tight.) Pass 37's `"~shem/methodSlots"` marker refuses every `Actor.Implementation<D, ST, S>`
//    annotation, one-turn methods included. `MethodSlots<MI>` keys each method by
//    `Extract<MI[K], Def<any, any>> extends Def<infer Sp, any> ? … : never`; for a one-turn method the
//    `Extract` is `never`, and `never extends …` (not a naked type parameter, so not distributive) is true,
//    so every one-turn method gets a `method:<name>` slot, which `MethodSlots<unknown>` (`{}`) lacks.
export const oneTurnAnnotated = () => {
  const impl: Actor.Implementation<typeof Host38, undefined, {}> = Actor.implement(Host38)({ methods: { go: () => [], wait: ({ succeed, argument }) => [succeed(String(argument))] } })
  const layer: Hosted38 = ShemProvider.host(impl)
  return layer
}
// (the same through a helper's declared return type)
export const makeOneTurn = (): Actor.Implementation<typeof Host38, undefined, {}> => Actor.implement(Host38)({ methods: { go: () => [], wait: ({ succeed }) => [succeed("x")] } })

// 2. (Over-tight.) An invocation child that requests nothing is refused under the annotation too: the
//    marker holds the methods' invocation children as slots, not what they request, so an annotation
//    that erases nothing (the actor needs only the provider) is refused. README and decision 219 refuse
//    the annotation only for invocation children "that request things".
const waitAtOnce38 = Method.implement(Host38.methods.wait)({ on: { start: ({ succeed }) => [succeed("x")] } })
export const requestsNothingAnnotated = () => {
  const impl: Actor.Implementation<typeof Host38, undefined, {}> = Actor.implement(Host38)({ methods: { go: () => [], wait: waitAtOnce38 } })
  const layer: Hosted38 = ShemProvider.host(impl)
  return layer
}
