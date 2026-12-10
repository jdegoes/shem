// Adversarial compile-time checks, pass 3 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 185). Each expected
// error below names a wrong program that once compiled.
import { Actor, Call, Harness, Model } from "shem"
import { Schema } from "effect"
import { host } from "./shem-cloudflare.js"
import { Counter, counter } from "./app.js"

// CF-B. A harness's method tool calls another actor type by id, and on
//       Cloudflare every actor type must be hosted by this Worker. (A
//       triggered request left no trace in the actor's types, so it was not
//       checked; since decision 380 a handler's trigger names a declared
//       call, `trigger.<call>`, so it is checked as a request is.)
const Poker = Actor.define("poker", { methods: { poke: {} } })
const poker = Actor.implement(Poker)({
  calls: { next: Call.one(Counter.methods.next) },
  methods: { poke: ({ request, trigger }) => [trigger.next(undefined, Actor.idFor(Counter)({ start: 0 }))] }
})
const Approver = Actor.define("approver", { methods: { approve: { result: Schema.Boolean } } })
const model = Model.scripted(() => ({ text: "done" }))
export const typeOnly = () => {
  // fine: the counters it pokes are hosted here
  host({ actors: [poker, counter] })
  // @ts-expect-error CF-B poker triggers counters (its call next), which this Worker does not host
  host({ actors: [poker] })
  // @ts-expect-error CF-B the harness's tool calls approvers, which this Worker does not host
  host({ actors: [Harness.loop({ tools: [Actor.tool(Approver.methods.approve, { to: Actor.idFor(Approver)() })] })], functions: model })
}
