// Adversarial compile-time checks, pass 102 (type-only; never run, and not bundled). A plain line that errors is a
// correct program the types reject.
// (an actor that creates, or calls, its own actor type, served from a list typed as an array (`Array<typeof self>`):
// `ActorsNeeded` and `ActorTypesCalled` subtract only what the list surely holds (`Sure`: none of an array), so its
// need of its own type is unmet. But that need exists only where the actor is in the list, so it is always served:
// the program is right.)
import { Schema } from "effect"
import { Actor, Child } from "shem"
import { serve } from "./shem-cloudflare.js"

const Self102 = Actor.define("self102cf", { methods: { go: { result: Schema.Number }, ping: { result: Schema.Number } } })
const self102 = Actor.implement(Self102)({
  methods: {
    ping: ({ succeed }) => [succeed(1)],
    go: Child.invocation(Self102.methods.go, {
      children: { p: Child.one(Self102.methods.ping), c: Child.one(Actor.create(Self102)) },
      on: { start: ({ client }) => [client(Actor.upsert(Self102)()).ping()], done: { p: ({ succeed }) => [succeed(1)] } }
    })
  }
})

export const selfInArray102 = () => {
  const actors = [self102]
  return serve({ actors })
}
