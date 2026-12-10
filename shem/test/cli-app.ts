// An application module for `shem run` (test/cli.ts runs it).
import { Layer, Schema } from "effect"
import { Actor, ShemProvider, Method } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number }, fail: { error: Schema.Literal("nope") } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number, methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }), fail: ({ fail }) => [fail("nope")] },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({
      on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] }
    })
  }
})
export default Cli.app([Counter, Ticker], Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker)).pipe(Layer.provideMerge(ShemProvider.memory)))

// @ts-expect-error a listed actor type the Layer does not host: Cli.app requires it, as Http.handler does
export const missing = Cli.app([Counter, Ticker], ShemProvider.host(counter).pipe(Layer.provideMerge(ShemProvider.memory)))
