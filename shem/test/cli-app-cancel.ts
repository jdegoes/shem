// An application module for `shem cancel` (test/cli-cancel.ts, ticket 70), on ShemProvider.persistent over the SQLite
// store `$SHEM_CANCEL_DB`: a counter whose methods answer (next), fail (fail), never end (hold), and stream two
// elements and then never end (drip); and a function (greet), which has no receipts.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Method, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const db = process.env.SHEM_CANCEL_DB ?? "shem-cancel.db"

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    fail: { result: Schema.Number, error: Schema.String },
    hold: { result: Schema.Number },
    drip: { emits: Schema.Number, result: Schema.String }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    fail: ({ fail }) => [fail("no")],
    hold: Method.implement(Counter.methods.hold)({}),
    drip: Method.implement(Counter.methods.drip)({ on: { start: ({ emit }) => [emit(1), emit(2)] } })
  }
})
export const Greet = Fn.define("greet", { argument: { name: Schema.String }, result: Schema.String })
const greet = Fn.implement(Greet)(({ name }) => Effect.succeed(`Hello, ${name}!`))

export default Cli.app([Counter, Greet],
  Layer.mergeAll(ShemProvider.host(counter), greet).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db))))
