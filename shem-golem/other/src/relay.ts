/** A relay: calls the counter served by the main component (actors across
 *  components, by id). */
import { Schema } from "effect"
import { Actor, Child } from "shem"
import { Counter } from "../../src/app.js"

export const Relay = Actor.define("relay", {
  // one relay per run: an agent keeps the revision it was created at
  make: { run: Schema.Number },
  methods: { bump: { argument: { start: Schema.Number }, result: Schema.Number } } })
export const relay = Actor.implement(Relay)({
  methods: {
    bump: Child.invocation(Relay.methods.bump, {
      children: { next: Child.one(Counter.methods.next) },
      on: {
        start: ({ state, client }) => [client(Actor.upsert(Counter)({ start: state.start })).next()],
        done: { next: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)] }
      }
    })
  }
})
