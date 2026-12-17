// An application module for `shem calls` (test/cli-calls.ts, ticket 67), on ShemProvider.persistent over the SQLite
// store `$SHEM_CALLS_DB`: a counter whose methods answer (next), fail (fail), never end (hold) or answer nothing
// (add, for triggers) or wait on a function that never ends (ask), a function to trigger at a time (remind), and that
// function (stall).
import { Effect, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const db = process.env.SHEM_CALLS_DB ?? "shem-calls.db"

export const Stall = Fn.define("stall", { result: Schema.Number })
const stall = Fn.implement(Stall)(() => Effect.never)
export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    fail: { result: Schema.Number, error: Schema.String },
    hold: { result: Schema.Number },
    add: { argument: { by: Schema.Number } },
    ask: { result: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    fail: ({ fail }) => [fail("no")],
    hold: Method.implement(Counter.methods.hold)({}),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    ask: Method.implement(Counter.methods.ask)({
      calls: { s: Call.one(Stall) },
      on: { start: ({ request }) => [request.s()], response: { s: ({ succeed }) => [succeed(0)] } }
    })
  }
})
export const Remind = Fn.define("remind", { argument: { note: Schema.String }, result: Schema.String })
const remind = Fn.implement(Remind)(({ note }) => Effect.succeed(`reminded: ${note}`))

export default Cli.app([Counter, Remind],
  Layer.mergeAll(ShemProvider.host(counter).pipe(Layer.provide(stall)), remind).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db))))
