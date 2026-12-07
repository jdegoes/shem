// Adversarial compile-time checks, pass 3 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 185). Each expected
// error below names a wrong program that once compiled.
import { Actor, Harness, Model } from "shem"
import { Schema } from "effect"
import { serve } from "./shem-cloudflare.js"
import { Counter, counter } from "./app.js"

// CF-B. A harness's method tool calls another actor type by id, and on
//       Cloudflare every actor type must be served by this Worker. (A
//       forgotten request, `.forget()` with no child, leaves no trace in
//       the actor's types, so it is not checked: the README says so.)
const Poker = Actor.define("poker", { methods: { poke: {} } })
const poker = Actor.implement(Poker)({
  methods: { poke: ({ client }) => [client(Actor.upsert(Counter)({ start: 0 })).next().forget()] }
})
const Approver = Actor.define("approver", { methods: { approve: { result: Schema.Boolean } } })
const model = Model.scripted(() => ({ text: "done" }))
export const typeOnly = () => {
  // fine: the counters it pokes are served here
  serve({ actors: [poker, counter] })
  // not checked: poker's forgotten call to counters (see above)
  serve({ actors: [poker] })
  // @ts-expect-error CF-B the harness's tool calls approvers, which this Worker does not serve
  serve({ actors: [Harness.native({ tools: [Actor.tool(Approver.methods.approve, { to: Actor.upsert(Approver)() })] })], functions: model })
}
