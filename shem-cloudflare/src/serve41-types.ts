// Adversarial compile-time checks, pass 41 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 223). Each `@ts-expect-error` names a
// wrong program that compiles.
import { Schema } from "effect"
import { Actor, Child, Fn } from "shem"
import { serve } from "./shem-cloudflare.js"

const Price41 = Fn.define("price41cf", { argument: Schema.Number, result: Schema.String })
const Other41 = Actor.define("other41cf", { methods: { ask: { argument: Schema.Number, result: Schema.String } } })
const Front41 = Actor.define("front41cf", { methods: { wait: { argument: Schema.Number, result: Schema.String } } })
/** An implementation whose own child calls price41cf. */
const callsPrice41 = Actor.implement(Front41)({
  children: { p: Child.many(Price41) },
  methods: { wait: ({ argument, call }) => [call("p", argument)] }
})
/** An implementation whose own child calls other41cf's `ask`. */
const callsOther41 = Actor.implement(Front41)({
  children: { a: Child.many(Other41.methods.ask) },
  methods: { wait: ({ argument, call }) => [call("a", argument, Actor.upsert(Other41)())] }
})

// CF-41. `Actor.AnyImplementation<D>` (decision 222) erases every request `serve` reads: `functions` may be left
//        out though the actor calls price41cf, and other41cf need not be served though the actor calls it.
export const anyFunctions = () => {
  const front: Actor.AnyImplementation<typeof Front41> = callsPrice41
  // @ts-expect-error front41cf calls price41cf, so `functions` is required
  return serve({ actors: [front] })
}
export const anyCalls = () => {
  const front: Actor.AnyImplementation<typeof Front41> = callsOther41
  // @ts-expect-error front41cf calls other41cf, which is not served here
  return serve({ actors: [front] })
}
// (already refused, for contrast: unannotated)
export const unannotated = () => {
  // @ts-expect-error (already refused) `functions` is required
  return serve({ actors: [callsPrice41] })
}
