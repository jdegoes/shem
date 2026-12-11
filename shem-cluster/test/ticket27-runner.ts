/**
 * One runner process of ticket 27's test (`ticket27.ts` spawns it, and kills it with SIGKILL mid-stream):
 *
 *     T27_NAME=r1 node dist/test/ticket27-runner.js <sqlite> <port>
 */
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { fwd, stream } from "./ticket27-app.js"

const [sqlite, port] = process.argv.slice(2)
Effect.runFork(Layer.launch(ShemCluster.host({ actors: [fwd], functions: stream, sqlite: sqlite!, runner: { port: Number(port) } }) as never) as Effect.Effect<never>)
console.log(`runner ${process.env.T27_NAME} on ${port}`)
