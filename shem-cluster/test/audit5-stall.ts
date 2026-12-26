/**
 * The fifth audit's finding 8, on a real cluster: a caller from Effect code whose process stalls (here SIGSTOP; a long
 * GC pause, blocking work or a laptop's sleep alike) for longer than its lease's time to live is taken as gone by its
 * call's record, on another runner. The record was marked left, and the caller, resumed, heard interruption (`lost`),
 * while the invocation was not interrupted and ran to its end: a caller retrying would run it twice. Now a record that
 * takes its caller as gone interrupts the invocation first, as a caller going away does (fencing): the caller hears
 * interruption, and the invocation was interrupted.
 *
 * A real cluster on one SQLite file: this process's runner holds every shard (the actor and the call's record), and
 * one caller process (`audit5-caller.ts`), a runner holding none, calls `a5work.go` (answering after 30 s) from Effect
 * code. Once the call's record and the caller's lease are saved, the caller is stopped (SIGSTOP) for 14 s, past the
 * lease's 10 s, then resumed (SIGCONT). The stop is made outside the file's write lock: stopped holding it, the caller
 * would freeze every writer on the file, the test's runner and its heartbeat among them, and its shards would lapse
 * (a limit of one SQLite file, decision 799, checked in `frozen-writer.ts`; ticket 159). So once stopped, the file's
 * write lock is probed from a connection of the test's own (`BEGIN IMMEDIATE`, waiting for no one); held, the caller is
 * resumed and stopped again, until the lock is free with the caller stopped (`stop-outside-lock.ts`). With `A5_FORCE_HOLD=1` the caller holds
 * the lock for a second once its lease is saved, and is stopped while it does: the probe retries (its count printed).
 * Checked: the caller hears interruption (the control: it was taken as gone);
 * the invocation never ran to its end (its sleep was interrupted, `log.finished`), waiting past its 30 s; and the
 * store keeps no record of the call (`~call/`) and no lease (`~owner/`). Prints `ok - <name>` or `not ok - <name>`;
 * any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Layer, Scope } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"
import { log as worked, work } from "./audit5-app.js"
import { portBlock } from "./ports.js"
import { stopOutsideWriteLock } from "./stop-outside-lock.js"
import { tempDir } from "./temp.js"

const MILLIS = 30_000
const STALL = 14_000
const FORCE = process.env.A5_FORCE_HOLD === "1"
let failed = false
const dir = tempDir(join(tmpdir(), "shem-cluster-audit5-stall-"))
const sqlite = join(dir, "a5.db")
const base = await portBlock(20)
const log = join(dir, "caller.log")
const text = () => { try { return readFileSync(log, "utf8") } catch { return "" } }

/** The store's keys that start with `prefix` (call records: their heads only). */
const keys = (prefix: string): Array<string> => {
  const db = new DatabaseSync(sqlite, { readOnly: true })
  try {
    db.exec("pragma busy_timeout = 5000")
    return (db.prepare("select id from shem_actors where id like ?").all(`${prefix}%`) as Array<{ id: string }>).map((r) => r.id)
      .filter((k) => !(k.startsWith("~call/") && k.slice("~call/".length).includes("/")))
  } catch { return [] } finally { db.close() }
}

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  yield* Layer.buildWithScope(ShemCluster.host({ actors: [work], sqlite, runner: { port: base } }) as never, scope)
  const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "audit5-caller.js"), sqlite, String(base + 1)], { env: { ...process.env, A5_MILLIS: String(MILLIS), ...(FORCE ? { A5_HOLD_MS: "1000" } : {}) }, stdio: ["ignore", openSync(log, "a"), openSync(log, "a")] })
  process.on("exit", () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL") })
  // (the call's record, opened, and the caller's lease)
  for (let i = 0; i < 600 && (keys("~call/").length === 0 || keys("~owner/").length === 0); i++) yield* Effect.sleep(50)
  assert.ok(keys("~call/").length === 1 && keys("~owner/").length === 1, `the control: the caller's record and lease were never saved (${keys("~call/").join(", ")}; ${keys("~owner/").join(", ")}): ${text().slice(-400)}`)
  if (FORCE) for (let i = 0; i < 600 && !text().includes("holding"); i++) yield* Effect.sleep(5)
  const called = Date.now()
  // (stopped outside the file's write lock: held, resumed and stopped again until it is not)
  const retries = yield* stopOutsideWriteLock(child, sqlite)
  console.log(`# the file's write lock free with the caller stopped, after ${retries} stop(s) retried`)
  if (FORCE) assert.ok(retries > 0, "the control: the caller held the file's write lock as it was stopped, yet the probe never retried")
  console.log(`# stopped the caller for ${STALL / 1000} s with its call waiting: ${keys("~call/").join(", ")}`)
  yield* Effect.sleep(STALL)
  child.kill("SIGCONT")
  // (resumed, the caller hears how its call ended)
  for (let i = 0; i < 600 && !text().includes("answered"); i++) yield* Effect.sleep(50)
  const answer = /answered (.*)/.exec(text())?.[1]
  assert.equal(answer, "interrupted", `the control: the caller, stalled past its lease, did not hear interruption (${answer ?? "no answer"}): ${text().slice(-400)}`)
  // (past the invocation's own end, had it run on)
  yield* Effect.sleep(Math.max(0, called + MILLIS + 3_000 - Date.now()))
  assert.deepEqual(worked.finished, [], "the caller heard interruption, yet the invocation was not interrupted: it ran to its end")
  for (let i = 0; i < 400 && keys("~call/").length + keys("~owner/").length > 0; i++) yield* Effect.sleep(50)
  const kept = [...keys("~call/"), ...keys("~owner/")]
  assert.deepEqual(kept, [], `the store keeps ${kept.join(", ")}`)
  child.kill("SIGKILL")
  yield* Scope.close(scope, Exit.void)
}) as unknown as Effect.Effect<void, unknown, never>

const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "120 seconds")))
const name = "audit 5 (Cluster): a caller stalled past its lease hears interruption, and its invocation is interrupted too (never run to its end), and nothing of the call is kept"
if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
else {
  failed = true
  console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`)
}
console.log(`# the caller's log:\n${text().split("\n").filter((l) => l !== "").slice(-10).map((l) => `#   ${l}`).join("\n")}`)
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
