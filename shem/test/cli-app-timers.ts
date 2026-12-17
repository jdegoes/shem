// An application module for `shem timers cancel` (test/cli-timers.ts, ticket 71), on ShemProvider.persistent over the
// SQLite store `$SHEM_TIMERS_DB`: a counter whose `add` a timed trigger runs (its state shows whether it ran), and a
// function `remind` that appends its argument's `to` to the file `$SHEM_TIMERS_LOG` (which shows whether it ran).
import { appendFileSync } from "node:fs"
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const db = process.env.SHEM_TIMERS_DB ?? "shem-timers.db"

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { add: { argument: { by: Schema.Number }, result: Schema.Number }, get: { result: Schema.Number } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    get: ({ state, succeed }) => [succeed(state)]
  }
})
export const Remind = Fn.define("remind", { argument: { to: Schema.String }, result: Schema.String })
const remind = Fn.implement(Remind)(({ to }) => Effect.sync(() => {
  appendFileSync(process.env.SHEM_TIMERS_LOG ?? "shem-timers.log", `${to}\n`)
  return `reminded ${to}`
}))

export default Cli.app([Counter, Remind],
  Layer.mergeAll(ShemProvider.host(counter), remind).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db))))
