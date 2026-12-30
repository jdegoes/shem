// The first slice's test application (ticket 331's two-type app, until #270's sample shop lands): a counter and a
// cart, served by `shem dev` on SQLite (test/fixture/shem-dev.ts). With `$SHEM_CONSOLE_TEST_TOKEN` set, its
// inspection verifier is `Http.bearer` of that token, the gated variant (decision 916).
import { Layer, Schema } from "effect"
import { Actor, Http, ShemProvider } from "shem"
import * as Cli from "shem/cli"

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { add: ({ state, argument: { by }, succeed }) => ({ state: state + by, do: [succeed(state + by)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})

export const Cart = Actor.define("cart", {
  make: { owner: Schema.String },
  methods: { put: { argument: { sku: Schema.String, qty: Schema.Number }, result: Schema.Number } }
})
const Line = Schema.Struct({ sku: Schema.String, qty: Schema.Number })
const cart = Actor.implement(Cart)({
  state: Schema.Struct({ owner: Schema.String, lines: Schema.Array(Line) }),
  methods: {
    put: ({ state, argument: { sku, qty }, succeed }) => {
      const lines = [...state.lines.filter((l) => l.sku !== sku), { sku, qty }]
      return { state: { ...state, lines }, do: [succeed(lines.length)] }
    }
  },
  on: { start: ({ argument: { owner } }) => ({ state: { owner, lines: [] } }) }
})

const token = process.env.SHEM_CONSOLE_TEST_TOKEN

export default Cli.app([Counter, Cart], Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(cart)),
  token === undefined || token === "" ? {} : { inspection: Http.bearer({ token }) })
