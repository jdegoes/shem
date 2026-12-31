/**
 * The fencing test's runner process (`fencing.ts` spawns it):
 *
 *     FENCE_GATE=<path> node dist/test/fencing-runner.js <sqlite> <port>
 *
 * It hosts the ledger (`fencing-app.ts`) with the test's short leases (the defaults with `FENCE_DEFAULTS=1`); its first
 * `slow` turn stalls it until the file `FENCE_GATE` names exists. With `FENCE_BLOCK_FILE=<path>` its lock refreshes and acquires never end once that file exists
 * (`lease-lapse.ts`); with `FENCE_TRACE=1` it writes each of its lock operations on its output.
 */
import { existsSync } from "node:fs"
import { Effect, Layer } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { ledger, sharding } from "./fencing-app.js"
import { runChild } from "./child-runner.js"

const [sqlite, port] = process.argv.slice(2)
// (each line this process writes stamped with its time, `[<ms>] `, here, outside every handler: the lease test reads
// when a stamp was applied from its line, lease-lapse.ts)
const write = console.log.bind(console)
console.log = (...args: Array<unknown>) => write(`[${Date.now()}]`, ...args)
// (the lease test's: once the file `FENCE_BLOCK_FILE` exists, every lock refresh and acquire this process begins never ends,
// through the provider's test hook, not API)
const block = process.env.FENCE_BLOCK_FILE
// (and with `FENCE_TRACE=1`, each lock operation of this process on its output, `[<ms>] lock <operation>`: the lease
// test reads from it whether c let a shard go, with no read of the file, lease-lapse.ts)
const trace = process.env.FENCE_TRACE === "1" ? { trace: (line: string) => console.log(`lock ${line}`) } : {}
if (block !== undefined || process.env.FENCE_TRACE === "1") (globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { ...(block === undefined ? {} : { blockLocks: () => existsSync(block) }), ...trace }
// (the lease test runs on the default leases: `FENCE_DEFAULTS=1`)
const leases = process.env.FENCE_DEFAULTS === "1" ? {} : { sharding }
runChild(`on ${port}`, { sqlite: sqlite!, port: port! }, Layer.launch(ShemCluster.host({ actors: [ledger], sqlite: sqlite!, runner: { port: Number(port) }, ...leases }) as never) as Effect.Effect<never>)
console.log(`runner on ${port}`)
