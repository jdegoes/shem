// Adversarial compile-time checks, pass 2 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 184). Each expected
// error below names a wrong program that once compiled.
import { Actor, Child } from "shem"
import { serve } from "./shem-cloudflare.js"
import { Counter, counter } from "./app.js"

// CF-A. Every actor type lives in this Worker's one namespace, so an actor
//       type reached by id (an upsert) must be served here as much as one
//       that is created.
const Bumper = Actor.define("bumper", { methods: { bump: {} } })
const bumper = Actor.implement(Bumper)({
  methods: {
    bump: Child.invocation(Bumper.methods.bump, {
      children: { next: Child.one(Counter.methods.next) },
      on: {
        start: ({ client }) => [client(Actor.upsert(Counter)({ start: 0 })).next()],
        done: { next: ({ succeed }) => [succeed()] }
      }
    })
  }
})
export const typeOnly = () => {
  // fine: the counters it calls are served here
  serve({ actors: [bumper, counter] })
  // @ts-expect-error CF-A bumper calls counters, which this Worker does not serve (the call hangs: "no actor type counter")
  serve({ actors: [bumper] })
}
