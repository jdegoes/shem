/** An actor hosted by the other component that reads a variable of the
 *  application's, `APP_REGION`, which both components set, each to its own
 *  name (golem.yaml): router-checks' router-own-environment calls it from
 *  the main component (its router, an actor, a function's worker, the CLI's
 *  call keeper), which Golem would otherwise have pass it the main
 *  component's value. `regions` streams it, so its element goes to an inbox
 *  of the main component. */
import { Schema } from "effect"
import { Actor, Method } from "shem"

export const Region = Actor.define("region", { make: { run: Schema.String }, methods: { read: { result: Schema.String }, regions: { emits: Schema.String, result: Schema.String } } })
export const region = Actor.implement(Region)({
  methods: {
    read: Method.implement(Region.methods.read)({ on: { start: ({ succeed }) => [succeed(process.env.APP_REGION ?? "unset")] } }),
    regions: ({ emit, succeed }) => [emit(process.env.APP_REGION ?? "unset"), succeed("done")]
  }
})
