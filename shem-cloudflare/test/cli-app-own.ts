// An application module that includes its provider (ShemProvider.memory): `--provider cloudflare-local` is refused for
// it (test/cli-local.mjs), as for every provider a command could choose.
import { Effect, Layer, Schema } from "effect"
import { Fn, ShemProvider } from "shem"
import * as Cli from "shem/cli"

export const G = Fn.define("g", { result: Schema.String })
export default Cli.app([G], Fn.implement(G)(() => Effect.succeed("g")).pipe(Layer.provideMerge(ShemProvider.memory)))
