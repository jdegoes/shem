/**
 * One runner process of `deploys-rolling.ts`, hosting one version of ticket 13's actor (`deploys-app.ts`):
 *
 *     DPL_VERSION=v1 node dist/test/deploys-runner.js <sqlite> <port>
 */
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { counter, type Version } from "./deploys-app.js"

const [sqlite, port] = process.argv.slice(2)
const version = (process.env.DPL_VERSION ?? "v1") as Version
Effect.runFork(Layer.launch(ShemCluster.host({ actors: [counter(version)] as never, sqlite: sqlite!, runner: { port: Number(port) } }) as never) as Effect.Effect<never>)
console.log(`runner ${version} on ${port}`)
