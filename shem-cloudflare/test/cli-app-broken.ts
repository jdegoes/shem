// An application module without its provider whose `functions` Layer fails as the Worker starts: `shem deploy
// cloudflare` (test/cli-deploy.mjs) refuses it before any upload, exit 3, with the Layer's error.
import { Effect, Layer, Schema } from "effect"
import { Fn } from "shem"
import * as Cli from "shem/cli"

export const G = Fn.define("g", { result: Schema.String })
export default Cli.app([G], Fn.implement(G)(() => Effect.succeed("g")).pipe(Layer.provide(Layer.effectDiscard(Effect.fail(new Error("Broken75: no credentials"))))))
