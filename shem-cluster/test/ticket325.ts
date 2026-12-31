/**
 * Ticket 325: a child runner that does not start says why, and the control that waits for the shards names it.
 *
 * In the kill tests one child runner of three held none of its shards for 90 s: it had never started. Its host's
 * Layer, building the runner storage, runs Effect Cluster's migrations in a write transaction; with the shared file's
 * write lock held by another process for longer than a statement waits for it (BUSY_TIMEOUT, 5 s), the build failed,
 * and the child, started with `Effect.runFork`, ended exit 0 with no word. A host's start follows the same busy rule
 * as every statement (decision 1035), so the fix is in the tests: `child-runner.ts` reports the failure, and
 * `shards.ts` names each runner holding nothing.
 *
 * - CR325-1: another process holds the file's write lock (`BEGIN IMMEDIATE`) for 8 s while a child runner
 *   (`ticket27-runner.ts`) starts. The child exits 70 before the lock is released, its stderr saying `runner r1
 *   failed: ` with the lock's cause ("database is locked"), and the control's account of it (`runnerState`) reads
 *   `failed: ... <- Error: database is locked` from beside the file; it never logged `Listening on`.
 * - CR325-2: with no lock held, a child runner starts; the control waiting for it and a runner that never started to
 *   share the shards fails naming the one holding none `not registered`, and the child is `registered`, its
 *   heartbeat seconds old.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit } from "effect"
import { failedFile } from "./child-runner.js"
import { portBlock } from "./ports.js"
import { runnerState, shardsShared } from "./shards.js"
import { tempDir } from "./temp.js"
import * as ShemCluster from "../src/shem-cluster.js"

const here = dirname(fileURLToPath(import.meta.url))
const dir = tempDir(join(here, "..", ".ticket325-"))
const base = await portBlock(3)
let failed = false
const report = (name: string, f: () => Promise<void>) => f().then(() => console.log(`ok - ${name}`),
  (e: unknown) => { failed = true; console.log(`not ok - ${name}\n  ${(e instanceof Error ? e.message : String(e)).split("\n").slice(0, 12).join("\n  ")}`) })

/** A child runner on `file` and `port`: its output, and its exit (`code/signal`) once it ends. */
const child = (file: string, port: number) => {
  const proc: ChildProcess = spawn(process.execPath, [join(here, "ticket27-runner.js"), file, String(port)], { env: { ...process.env, T27_NAME: "r1" } })
  const out = { text: "", exit: undefined as string | undefined }
  proc.stdout!.on("data", (d) => { out.text += d })
  proc.stderr!.on("data", (d) => { out.text += d })
  // (its end once its output is read to the end, `close`: at `exit` a last line could still be in the pipe, ticket 303)
  const ended = new Promise<string>((resolve) => proc.on("close", (code, signal) => { out.exit = `${code}/${signal}`; resolve(out.exit) }))
  return { proc, out, ended }
}
const within = <A>(p: Promise<A>, ms: number, what: string) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what}: not within ${ms} ms`)), ms))])

await report("CR325-1 a child runner whose start finds the file's write lock held past its bound exits 70 naming the lock, and the control reads why", async () => {
  const file = join(dir, "held.sqlite")
  // (its writes made by the rule every writer to the file keeps, `whenFreeForTesting`)
  const db = ShemCluster.writerForTesting(file)
  await ShemCluster.whenFreeForTesting(db, () => db.exec("PRAGMA journal_mode=WAL; CREATE TABLE hold(x)"))
  await ShemCluster.whenFreeForTesting(db, () => db.exec("BEGIN IMMEDIATE")); db.exec("INSERT INTO hold VALUES (1)")
  const c = child(file, base)
  try {
    const exit = await within(c.ended, 60_000, "the child's exit while the lock is held")
    assert.equal(exit, "70/null", `the child's exit: ${exit}; its output: ${c.out.text.slice(0, 600)}`)
    assert.ok(c.out.text.includes("runner r1 failed: "), `no failure said: ${c.out.text.slice(0, 600)}`)
    assert.ok(c.out.text.includes("database is locked"), `the lock is not named: ${c.out.text.slice(0, 600)}`)
    assert.ok(!c.out.text.includes("Listening on"), "the child listened")
    assert.ok(existsSync(failedFile(file, base)), "no failure written beside the file")
    const state = runnerState(file, `localhost:${base}`)
    assert.match(state, /^failed: .* <- Error: database is locked$/, `the control's account: ${state}`)
  } finally { db.exec("COMMIT"); db.close(); c.proc.kill("SIGKILL") }
})

await report("CR325-2 the control that waits for the shards names a runner holding none: not registered, beside a registered one", async () => {
  const file = join(dir, "free.sqlite")
  const c = child(file, base + 1)
  try {
    // (the child, alone, holds every shard once it has started; so the two-runner assignment is never reached)
    const until = Date.now() + 60_000
    while (!/^registered, heartbeat \d+ s ago$/.test(runnerState(file, `localhost:${base + 1}`))) {
      assert.ok(c.out.exit === undefined, `the child ended (${c.out.exit}): ${c.out.text.slice(0, 600)}`)
      assert.ok(Date.now() < until, `the child never registered: ${runnerState(file, `localhost:${base + 1}`)}`)
      await new Promise((r) => setTimeout(r, 200))
    }
    const exit = await Effect.runPromise(Effect.exit(shardsShared(file, [`localhost:${base + 1}`, `localhost:${base + 2}`], 1_000)))
    assert.ok(Exit.isFailure(exit), "the control passed with a runner that never started")
    const said = String(exit.cause)
    assert.ok(said.includes(`localhost:${base + 2} 0 (not registered)`), `the runner never started is not named: ${said.slice(0, 600)}`)
  } finally { c.proc.kill("SIGKILL") }
})

process.exit(failed ? 1 : 0)
