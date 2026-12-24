/**
 * The fencing test's runner process (`fencing.ts` spawns it):
 *
 *     FENCE_STALL_MS=8000 node dist/test/fencing-runner.js <sqlite> <port>
 *
 * It hosts the ledger (`fencing-app.ts`) with the test's short leases (the defaults with `FENCE_DEFAULTS=1`); its first
 * `slow` turn stalls it. With `FENCE_BLOCK_FILE=<path>` its lock refreshes and acquires never end once that file exists
 * (`lease-lapse.ts`).
 */
import { existsSync } from "node:fs"
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { ledger, sharding } from "./fencing-app.js"

const [sqlite, port] = process.argv.slice(2)
// (each line this process writes stamped with its time, `[<ms>] `, here, outside every handler: the lease test reads
// when a stamp was applied from its line, lease-lapse.ts)
const write = console.log.bind(console)
console.log = (...args: Array<unknown>) => write(`[${Date.now()}]`, ...args)
// (the lease test's: once the file `FENCE_BLOCK_FILE` exists, every lock refresh and acquire this process begins never ends,
// through the provider's test hook, not API)
const block = process.env.FENCE_BLOCK_FILE
if (block !== undefined) (globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { blockLocks: () => existsSync(block) }
// (the lease test runs on the default leases: `FENCE_DEFAULTS=1`)
const leases = process.env.FENCE_DEFAULTS === "1" ? {} : { sharding }
Effect.runFork(Layer.launch(ShemCluster.host({ actors: [ledger], sqlite: sqlite!, runner: { port: Number(port) }, ...leases }) as never) as Effect.Effect<never>)
console.log(`runner on ${port}`)
