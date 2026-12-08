/** A relay: calls the counter hosted by the main component (actors across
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
    bump: Child.callee(Relay.methods.bump, {
      children: { next: Child.one(Counter.methods.next) },
      on: {
        start: ({ state, request }) => [request(Actor.idFor(Counter)({ start: state.start })).next()],
        done: { next: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)] }
      }
    })
  }
})
