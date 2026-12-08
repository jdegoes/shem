// Adversarial compile-time checks, pass 3 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 185). Each expected
// error below names a wrong program that once compiled.
import { Actor, Harness, Model } from "shem"
import { Schema } from "effect"
import { host } from "./shem-cloudflare.js"
import { Counter, counter } from "./app.js"

// CF-B. A harness's method tool calls another actor type by id, and on
//       Cloudflare every actor type must be hosted by this Worker. (A
//       triggered request, `.trigger()` with no child, leaves no trace in
//       the actor's types, so it is not checked: the README says so.)
const Poker = Actor.define("poker", { methods: { poke: {} } })
const poker = Actor.implement(Poker)({
  methods: { poke: ({ request }) => [request(Actor.idFor(Counter)({ start: 0 })).next().trigger()] }
})
const Approver = Actor.define("approver", { methods: { approve: { result: Schema.Boolean } } })
const model = Model.scripted(() => ({ text: "done" }))
export const typeOnly = () => {
  // fine: the counters it pokes are hosted here
  host({ actors: [poker, counter] })
  // not checked: poker's triggered call to counters (see above)
  host({ actors: [poker] })
  // @ts-expect-error CF-B the harness's tool calls approvers, which this Worker does not host
  host({ actors: [Harness.loop({ tools: [Actor.tool(Approver.methods.approve, { to: Actor.idFor(Approver)() })] })], functions: model })
}
