/**
 * The child runner of ticket 456's test (`reset-missed.ts`), which kills it with SIGKILL while it holds calls it read:
 *
 *     RM_CHILD=1 node dist/test/reset-missed-child.js <sqlite> <port>
 */
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { accountLoops } from "./gates.js"
import { caller, hold } from "./reset-missed-app.js"
import { runChild } from "./child-runner.js"

const [sqlite, port] = process.argv.slice(2)
// (its read loops' reads, accounted beside the file for the gates' probe: gates.ts, accountLoops)
accountLoops(sqlite!)
runChild("r1", { sqlite: sqlite!, port: port! }, Layer.launch(ShemCluster.host({ actors: [caller], functions: hold, sqlite: sqlite!, runner: { port: Number(port) } }) as never) as Effect.Effect<never>)
console.log(`runner r1 on ${port}`)
