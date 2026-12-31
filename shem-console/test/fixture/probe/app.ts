// What-if's probe (ticket 191): one actor whose `env` method answers its process's whole environment, so a test of
// the web backend can check that a module it hosts (for What-if, a preview or a connection) holds neither a token
// nor the model's key, and its `bump` a turn's worth of state.
import { Schema } from "effect"
import { Actor, ShemProvider } from "shem"
import * as Cli from "shem/cli"

export const Probe = Actor.define("probe", {
  make: { label: Schema.String },
  methods: {
    env: { argument: {}, result: Schema.String },
    bump: { argument: { by: Schema.Number }, result: Schema.Number }
  }
})
const probe = Actor.implement(Probe)({
  state: Schema.Struct({ label: Schema.String, n: Schema.Number }),
  methods: {
    env: ({ state, succeed }) => ({ state, do: [succeed(JSON.stringify(process.env))] }),
    bump: ({ state, argument: { by }, succeed }) => ({ state: { ...state, n: state.n + by }, do: [succeed(state.n + by)] })
  },
  on: { start: ({ argument: { label } }) => ({ state: { label, n: 0 } }) }
})

export default Cli.app([Probe], ShemProvider.host(probe))
