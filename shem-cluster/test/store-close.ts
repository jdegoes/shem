/**
 * Ticket 462: a SQLite store whose scope closes leaves nothing of its file open, with a commit in flight when it
 * closes, so a process that used one ends on its own. Ticket 443 moved the store's writing connection into a worker
 * thread, reached through a MessagePort that is referenced while a commit is unanswered; a close that left the
 * worker's connection open, or the port referenced, would keep every Cluster user's process alive at its end.
 *
 * - SC-1 in this process: a store opened, written, its next commit held `HOLD` ms in the worker (the provider's test
 *   hook, as a busy disk holds it), a write started, and its scope closed. Once the close has ended, the file has no
 *   connection open: its WAL is gone (SQLite removes it when the last connection closes) and another connection can
 *   take it out of WAL mode, which SQLite refuses while any other connection is open.
 * - SC-2 in a child process (`store-close-child.ts`), the same, the child then ending with no `process.exit`: it
 *   exits on its own once its scope has closed, within `HUNG` (a hang bound, not a timing claim: it ends in
 *   milliseconds; a referenced port would keep it running for ever).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Cause, Context, Effect, Exit, Layer } from "effect"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

/** How long the commit in flight at the close is held in the worker (ms). */
const HOLD = 1500
/** How long a child may stay alive after its scope closed before it is hung (ms). */
const HUNG = 30_000
let failed = false
const check = async (name: string, body: () => Promise<void>) => {
  try { await body(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const dir = tempDir(join(tmpdir(), "shem-cluster-store-close-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const here = dirname(fileURLToPath(import.meta.url))

type Conn = { readonly holdCommit: (ms: number) => void }
const conns = new Map<string, Conn>()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { opened: (path: string, db: Conn) => { conns.set(path, db) } }

await check("SC-1 a store whose scope closes with a commit in flight leaves no connection to its file open", async () => {
  const file = join(dir, "sc1.db")
  const t = performance.now()
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.gen(function* () {
    const store = yield* Effect.map(Layer.build(ShemCluster.sqliteStore(file)), (ctx) => Context.get(ctx, ShemProvider.Store))
    yield* store.save("sc/a", "1")
    const conn = conns.get(file)
    assert.ok(conn !== undefined, "the control: no connection was opened on the file")
    conn.holdCommit(HOLD)
    yield* Effect.forkDetach(Effect.ignore(store.save("sc/b", "2")))
    yield* Effect.sleep(50)
  }))))
  const took = performance.now() - t
  assert.ok(Exit.isSuccess(exit), `the scope failed: ${Exit.isFailure(exit) ? Cause.pretty(exit.cause) : ""}`)
  const wal = existsSync(`${file}-wal`)
  const other = new DatabaseSync(file)
  let mode: string
  // (refused while another connection holds the file, as "database is locked" when it holds a write too)
  try { mode = String((other.prepare("pragma journal_mode = delete").get() as { journal_mode: string }).journal_mode) } catch (e) { mode = `refused: ${String(e)}` } finally { other.close() }
  assert.deepEqual({ wal, mode }, { wal: false, mode: "delete" }, "a connection to the file was left open by the store's close")
  // (and the close ended only once the commit held in flight had: it closed the file after it, not under it)
  assert.ok(took >= HOLD * 0.8, `the store's close ended ${Math.round(took)} ms after it began, before the commit in flight (held ${HOLD} ms) had`)
})

await check("SC-2 a process whose store closed with a commit in flight ends on its own", async () => {
  const file = join(dir, "sc2.db")
  const child = spawn(process.execPath, [join(here, "store-close-child.js"), file, String(HOLD)], { stdio: ["ignore", "pipe", "inherit"] })
  let closedAt: number | undefined
  child.stdout.on("data", (d) => { if (String(d).includes("closed")) closedAt ??= performance.now() })
  const ended = await new Promise<{ readonly code: number | null; readonly at: number; readonly hung: boolean }>((resolve) => {
    let done = false
    const finish = (r: { readonly code: number | null; readonly at: number; readonly hung: boolean }) => { if (!done) { done = true; resolve(r) } }
    child.on("close", (code) => finish({ code, at: performance.now(), hung: false }))
    const watch = setInterval(() => {
      if (closedAt !== undefined && performance.now() - closedAt > HUNG) { clearInterval(watch); child.kill("SIGKILL"); finish({ code: null, at: performance.now(), hung: true }) }
    }, 100)
    child.on("close", () => clearInterval(watch))
  })
  assert.ok(closedAt !== undefined, `the control: the child never closed its store (exit ${ended.code})`)
  assert.ok(!ended.hung, `the child was still running ${HUNG} ms after its store's scope closed: something of the store kept it alive`)
  assert.equal(ended.code, 0, `the child exited ${ended.code}`)
  console.log(`# the child ended ${Math.round(ended.at - closedAt)} ms after its store's scope closed`)
})
process.exit(failed ? 1 : 0)
