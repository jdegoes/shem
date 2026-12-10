// Compile-time checks for the Effect Cluster provider's `host` (type-only;
// never run). Each expected error below must fail to compile for the
// reason given; `npm run typecheck` (and `npm test`, which builds) checks
// them.
import { Layer } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cluster.js"
import { Counter, counter, desk, front, price } from "./app.js"

const at = { sqlite: "cluster.db", runner: { port: 34431 } } as const

export const typeOnly = () => {
  // fine: desk's function (price) is given; front's callee (counter) is hosted
  host({ actors: [desk, front, counter], functions: price, ...at })
  // @ts-expect-error EC1 desk requests price, which no Layer here implements
  host({ actors: [desk], ...at })
  // @ts-expect-error EC1 ... nor here (an empty Layer)
  host({ actors: [desk], functions: Layer.empty, ...at })
  // a maker creates counters: fine when counters are hosted too ...
  host({ actors: [maker, counter], ...at })
  // @ts-expect-error EC2 ... not when they are not (every runner hosts every actor type of the cluster)
  host({ actors: [maker], ...at })
  // @ts-expect-error EC3 front calls counter's next, and counter is not hosted
  host({ actors: [front], ...at })
  // @ts-expect-error EC4 an actor type listed twice: the result is not a Layer
  Layer.launch(host({ actors: [counter, counter], ...at }))
  // @ts-expect-error EC5 a runner needs its SQLite file
  host({ actors: [counter], runner: { port: 34431 } })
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
