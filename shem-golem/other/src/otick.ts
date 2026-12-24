/** A streaming actor hosted by the other component (decision 201: the main
 *  component's router answers its stream as NDJSON). */
import { Schema } from "effect"
import { Actor, Method } from "shem"
import { APP_BUILD } from "../../src/app-build.js"
export const OTick = Actor.define("otick", { description: `Counts, streaming (this app's ${APP_BUILD} build)`, make: { run: Schema.String }, methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
export const otick = Actor.implement(OTick)({
  methods: { count: Method.implement(OTick.methods.count)({ on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] } }) }
})
