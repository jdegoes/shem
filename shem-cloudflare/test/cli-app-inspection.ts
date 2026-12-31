// An application module without its provider whose inspection routes have the module's verifier, `Cli.app`'s
// `inspection` (a bearer token), for `shem serve --provider cloudflare-local` beyond loopback (ticket 413,
// test/ticket413-serve-inspection.mjs). Node loads it (type-stripped); the launcher bundles it as a Worker.
import { Schema } from "effect"
import { Actor, Http, ShemProvider } from "shem"
import * as Cli from "shem/cli"

export const TOKEN = "t-413"
export const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
export default Cli.app([Counter], ShemProvider.host(counter), { inspection: Http.bearer({ token: TOKEN }) })
