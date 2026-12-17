// An application module for `shem actors` (test/cli-actors.ts, ticket 65), on ShemProvider.persistent over the SQLite
// store `$SHEM_ACTORS_DB`: a counter with a constructor, a ticker no call has made, and a function. With
// `$SHEM_ACTORS_TOKEN` set, its inspection verifier is `Http.bearer` of that token (what `shem serve` uses beyond
// loopback); without it, none.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const db = process.env.SHEM_ACTORS_DB ?? "shem-actors.db"
const token = process.env.SHEM_ACTORS_TOKEN

export const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
export const Ticker = Actor.define("ticker", { methods: { tick: { result: Schema.Number } } })
const ticker = Actor.implement(Ticker)({ state: Schema.Number, methods: { tick: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }, on: { start: () => ({ state: 0 }) } })
export const Greet = Fn.define("greet", { argument: { name: Schema.String }, result: Schema.String })
const greet = Fn.implement(Greet)(({ name }) => Effect.succeed(`Hello, ${name}!`))

export default Cli.app([Counter, Ticker, Greet],
  Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker), greet).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db))),
  token === undefined ? {} : { inspection: Http.bearer({ token }) })
