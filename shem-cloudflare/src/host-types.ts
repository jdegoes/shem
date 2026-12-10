// Compile-time checks for the Cloudflare provider's API (type-only; never
// run, and not bundled: the Worker is built from worker.ts). Each expected
// error below must fail to compile for the reason given; `npm run typecheck`
// checks them.
import { Layer } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { Counter, counter, desk, price } from "./app.js"

export const typeOnly = () => {
  // fine: desk's function (price) and the actor type it calls (counter) are given
  host({ actors: [desk, counter], functions: price })
  // @ts-expect-error CF1 desk requests price, which no Layer here implements
  host({ actors: [desk] })
  // @ts-expect-error CF1 ... nor here (an empty Layer)
  host({ actors: [desk], functions: Layer.empty })
  // a maker creates counters: fine when counters are hosted too ...
  host({ actors: [maker, counter] })
  // @ts-expect-error CF2 ... not when they are not (every actor type lives in this Worker)
  host({ actors: [maker] })
}

const Maker = Actor.define("maker", { methods: { make: {} } })
const maker = Actor.implement(Maker)({
  methods: {
    make: Method.implement(Maker.methods.make)({
      calls: { counter: Call.one(Actor.create(Counter)) },
      on: { start: ({ request }) => [request.counter({ start: 0 })], response: { counter: ({ succeed }) => [succeed()] } }
    })
  }
})
