// An application module for the `shem` command whose Layer fails to build (test/cli.ts: exit 3, it did not start).
import { Effect, Layer, Schema } from "effect"
import { Fn, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const Ping = Fn.define("ping", { result: Schema.String })
const ping = Fn.implement(Ping)(() => Effect.succeed("pong"))
const database = Layer.effectDiscard(Effect.fail(new Error("the database is not there")))
export default Cli.app([Ping], ping.pipe(Layer.provideMerge(ShemProvider.memory), Layer.provideMerge(database)))
