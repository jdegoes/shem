// Adversarial compile-time checks, pass 41 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 223). Each `@ts-expect-error` names a
// wrong program that compiles.
import { Schema } from "effect"
import { Actor, Fn, Call } from "shem"
import { host, cleanupFromEnv } from "./shem-golem.js"

const Price41 = Fn.define("price41golem", { argument: Schema.Number, result: Schema.String })
const Front41 = Actor.define("front41golem", { methods: { wait: { argument: Schema.Number, result: Schema.String } } })
/** An implementation whose own child calls price41golem. */
const callsPrice41 = Actor.implement(Front41)({
  calls: { p: Call.many(Price41) },
  methods: { wait: ({ argument, request }) => [request.p(argument)] }
})

// G-41. (The same as CF-41.) `Actor.AnyImplementation<D>` erases the requests `host` reads: `functions` may be
//       left out though the actor calls price41golem.
export const anyFunctions = () => {
  const front: Actor.AnyImplementation<typeof Front41> = callsPrice41
  // @ts-expect-error front41golem calls price41golem, so `functions` is required
  return host({ cleanup: cleanupFromEnv, actors: [front] })
}
// (already refused, for contrast: unannotated)
export const unannotated = () => {
  // @ts-expect-error (already refused) `functions` is required
  return host({ cleanup: cleanupFromEnv, actors: [callsPrice41] })
}
