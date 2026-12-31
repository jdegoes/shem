/**
 * A runner process of the first-call bound's test (`start-bound.ts` spawns it, and kills it with SIGKILL, so its shards
 * wait for its locks to lapse):
 *
 *     node dist/test/start-bound-runner.js <sqlite> <port>
 */
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { run } from "./start-bound-app.js"
import { runChild } from "./child-runner.js"

const [sqlite, port] = process.argv.slice(2)
runChild(`on ${port}`, { sqlite: sqlite!, port: port! }, Layer.launch(ShemCluster.host({ actors: [run], sqlite: sqlite!, runner: { port: Number(port) } }) as never) as Effect.Effect<never>)
console.log(`runner on ${port}`)
