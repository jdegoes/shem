/** An actor of the other component, whose trace is off (as in a default deploy): failed-agent.mjs's
 *  router-failed-agent-untraced sends it the test knob `x-shem-test-fail-invocation;` that fails a traced actor's
 *  invocation for good, and it answers as any call (ticket 489). */
import { Schema } from "effect"
import { Actor } from "shem"

export const OFail = Actor.define("ofail", { make: { run: Schema.String }, methods: { say: { argument: { text: Schema.String }, result: Schema.String } } })
export const ofail = Actor.implement(OFail)({
  methods: { say: ({ argument, succeed }) => [succeed(argument.text)] }
})
