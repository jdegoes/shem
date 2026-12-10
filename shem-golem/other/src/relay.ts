/** A relay: calls the counter hosted by the main component (actors across
 *  components, by id). */
import { Schema, Exit } from "effect"
import { Actor, Call, Method } from "shem"
import { Counter } from "../../src/app.js"

export const Relay = Actor.define("relay", {
  // one relay per run: an agent keeps the revision it was created at
  make: { run: Schema.Number },
  methods: { bump: { argument: { start: Schema.Number }, result: Schema.Number } } })
export const relay = Actor.implement(Relay)({
  methods: {
    bump: Method.implement(Relay.methods.bump)({
      calls: { next: Call.one(Counter.methods.next) },
      on: {
        start: ({ argument: state, request }) => [request.next(undefined, Actor.idFor(Counter)({ start: state.start }))],
        response: { next: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
