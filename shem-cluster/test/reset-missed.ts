/**
 * Ticket 456: a runner that takes a dead runner's shards reads again what the dead one read and had not processed,
 * even when Effect Cluster's own reset of those reads is lost. Effect Cluster reads only a message whose `last_read`
 * is unset or ten minutes old; on taking a shard, `Sharding` clears them (`resetShards`) under a timeout of the lock
 * interval (1 s here), its failure ignored (effect 4.1.2, Sharding.ts). On a busy file the reset was cut off and the
 * shard taken anyway: ticket28's call whose `Run` and first `Input` its killed runner had read was never run again,
 * its caller hearing nothing. Shem's take of a shard now clears them in its own transaction, with the lock.
 *
 * A real cluster: a child runner (`reset-missed-child.ts`) and one in this process, on one SQLite file in a temporary
 * directory. Calls of a function (`reset-missed-app.ts`) that never ends on the child; once the child has taken one,
 * it is killed (SIGKILL), and this process's runner, whose Effect Cluster reset never ends (`resetMissedForTesting`),
 * takes its shards: every call must be answered, by this process, within its gate. Prints `ok - <name>` or
 * `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import { Actor } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Caller, caller, hold } from "./reset-missed-app.js"
import { portBlock } from "./ports.js"
import { shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import { endOf, extendWhileSparse, K_ALL, K_CALL, K_FIRST, K_SHARE, probe, report, until, within } from "./gates.js"

const CALLS = 12
const dir = tempDir(join(tmpdir(), "shem-cluster-reset-missed-"))
const sqlite = join(dir, "rm.db")
const gauge = probe(sqlite)
const base = await portBlock(20)
const here = dirname(fileURLToPath(import.meta.url))
const log = join(dir, "r1.log")
const child = spawn(process.execPath, [join(here, "reset-missed-child.js"), sqlite, String(base + 1)],
  { env: { ...process.env, RM_CHILD: "1" }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
process.on("exit", () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) })
const died = new Promise<void>((resolve) => child.once("exit", () => resolve()))
// (this process's Effect Cluster reset of a taken shard's reads never ends, so its timeout drops it, as a busy file's)
ShemCluster.resetMissedForTesting(() => true)
/** The calls the child took (read their `Run`, and holds them unprocessed). */
const taken = (): Array<string> => readFileSync(log, "utf8").split("\n").flatMap((l) => { const m = /^rm456 took (\S+)$/.exec(l); return m ? [m[1]!] : [] })

const ends = new Map<string, string>()
let cut: Array<string> = []
const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosted = yield* Layer.buildWithScope(ShemCluster.host({ actors: [caller], functions: hold, sqlite, runner: { port: base } }) as never, scope)
  yield* shardsShared(sqlite, [0, 1].map((i) => `localhost:${base + i}`), () => gauge.gate(90_000, K_SHARE))   // (the two runners share the shards)
  // (the calls, each heard and judged; `issue(tag)` makes CALLS of them, keyed `<tag><i>`)
  const issue = (tag: string): Array<Fiber.Fiber<void>> => Array.from({ length: CALLS }, (_, i) => {
    const k = `${tag}${i}`
    const call = Actor.client(Caller)({ k }).go({ k }) as unknown as Effect.Effect<string>
    return Effect.runFork(Effect.provide(Effect.flatMap(Effect.exit(within(call, () => gauge.gate(90_000, K_CALL))),
      (x) => Effect.sync(() => { ends.set(k, endOf(x)) })), hosted as never) as Effect.Effect<void>)
  })
  const fibers = issue("k")
  // (the control: the child read a call's `Run` and holds it, unprocessed)
  const first = yield* until(() => taken().length > 0, () => gauge.gate(4000, K_FIRST))
  assert.ok(first.done, `the control: the child took no call in ${Math.round(first.ms)} ms`)
  child.kill("SIGKILL")
  yield* Effect.promise(() => died)
  cut = taken()
  console.log(`# killed r1 holding ${cut.join(", ")}, each read there and unprocessed`)
  for (const f of fibers) yield* Fiber.await(f)
  // (too sparse for a verdict: more of the same calls, no kill, while it is and under its cap, ticket 313)
  yield* extendWhileSparse(gauge, (n) => Effect.gen(function* () { for (const f of issue(`x${n}-`)) yield* Fiber.await(f) }))
  yield* Scope.close(scope, Exit.void)
  // (its liveness: every call answered, those the child held by this process once it took their shards)
  const lost = [...ends].filter(([, e]) => !e.startsWith("result ")).map(([k, e]) => `${k}${cut.includes(k) ? " (read by r1)" : ""}: ${e}`)
  assert.deepEqual(lost, [], `calls not answered after r1 died, its reads not read again: ${lost.join("; ")}`)
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(within(body, () => gauge.gate(180_000, K_ALL))))
// (safety, over what was heard: each answer is its own call's, given by this process, the child's never ending)
const safety = [...ends].filter(([k, e]) => e.startsWith("result ") && e !== `result parent ${k}`).map(([k, e]) => `${k} answered ${e}`)
const name = "RM-1 a runner taking a dead runner's shards runs the calls the dead one read and had not processed, though Effect Cluster's reset of its reads was lost"
const failed = report(name, safety, exit, gauge, "every answer its own call's, from the runner that took the shard")
for (const [k, e] of ends) console.log(`# ${k} -> ${e}`)
try { console.log(`# r1's log:\n${readFileSync(log, "utf8").split("\n").filter((l) => l !== "").slice(-12).map((l) => `#   ${l}`).join("\n")}`) } catch { /* none */ }
process.exit(failed ? 1 : 0)
