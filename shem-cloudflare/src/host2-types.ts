// Adversarial compile-time checks, pass 2 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 184). Each expected
// error below names a wrong program that once compiled.
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { Counter, counter } from "./app.js"

// CF-A. Every actor type lives in this Worker's one namespace, so an actor
//       type reached by id (an argument key) must be hosted here as much as one
//       that is created.
const Bumper = Actor.define("bumper", { methods: { bump: {} } })
const bumper = Actor.implement(Bumper)({
  methods: {
    bump: Method.implement(Bumper.methods.bump)({
      calls: { next: Call.one(Counter.methods.next) },
      on: {
        start: ({ request }) => [request.next(undefined, Actor.idFor(Counter)({ start: 0 }))],
        response: { next: ({ succeed }) => [succeed()] }
      }
    })
  }
})
export const typeOnly = () => {
  // fine: the counters it calls are hosted here
  host({ actors: [bumper, counter] })
  // @ts-expect-error CF-A bumper calls counters, which this Worker does not host (the call hangs: "no actor type counter")
  host({ actors: [bumper] })
}
