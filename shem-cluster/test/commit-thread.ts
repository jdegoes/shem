/**
 * Ticket 113: the Cluster provider's commits, and their syncs to stable storage, run on the connection's thread, the
 * event loop free meanwhile, with durability as it was (`synchronous = FULL`, `fullfsync`; decisions 464, 479): a write
 * is answered only once its commit has landed, and the file's write lock is let go only then. A test hook makes each
 * commit slow on purpose (`slowCommits`, on the connection the `opened` hook hands over): `SLOW` ms on the thread
 * before the commit runs.
 * - CT1 the event loop runs while a commit is in flight, for each kind of commit the provider makes: the store's
 *   writes (`batch`), the SQL client's transaction, its write made outside a transaction, and a group commit of two
 *   transactions (asked while another process holds the file's lock `HOLD` ms, so they share one commit: the control,
 *   answered in under two pauses); each answered only after its commit's pause (the control). Made on the event loop,
 *   each commit stopped it for the whole pause (mutant `sync-on-main`, `test/commit-thread-mutants.mjs`).
 * - CT2 a crash between the steps loses nothing answered: a process making a store write, and one making a SQL
 *   transaction, each killed while the commit is in flight before it has run, and again once it has run but before its
 *   answer: nothing it was told is lost, and what it was not told may be there or not; and once answered, it is there.
 * - CT3 while a commit is in flight, the store reads its own writes (the overlay), as the file will hold them, and a SQL
 *   statement of the same process waits for the commit, then sees it; another process does not see the write before
 *   it is answered.
 *
 * Bounds. `SLOW` is 1,000 ms; made on the event loop, a commit stops it for all of that. The event loop's worst gap
 * with no commit on it was 18 to 57 ms under load (ticket 113's measurement: idle, and beside a process holding the
 * file's lock 87% of the time), so the bound, half the pause (500 ms), is nine times that and half what a commit on
 * the loop takes. CT2's processes each wait on one slow commit (1,000 ms) and their start (under 2 s alone, measured
 * 0.6 s): each is ended at the test runner's rule for a silence, three times 3 s by 1.7, stretched by the load per
 * core. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { availableParallelism, loadavg, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import type * as SqliteThread from "../src/sqlite-thread.js"
import { tempDir } from "./temp.js"

const SLOW = 1_000
const GAP = SLOW / 2
const HOLD = 300
const childDeadline = () => Math.round(3 * 3_000 * 1.7 * Math.max(1, loadavg()[0]! / availableParallelism()))

/** Each connection the provider opens, by file, once its pragmas are set. */
const opened = new Map<string, SqliteThread.Connection>()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { opened: (path: string, db: SqliteThread.Connection) => { opened.set(path, db) } }
const storage = (file: string, scope: Scope.Scope) => Layer.buildWithScope(Layer.mergeAll(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)), scope)
  .pipe(Effect.map((ctx) => ({ sql: Context.get(ctx, SqlClient.SqlClient), store: Context.get(ctx, ShemProvider.Store), db: opened.get(file)! })),
    // (the build's own commits landed, so a test's hook asked of the connection next finds nothing in flight)
    Effect.tap(({ db }) => Effect.promise(() => db.idle())))
/** What another process sees in `file`. */
const seen = (file: string, id: string) => { const db = new DatabaseSync(file); try { return (db.prepare("select snapshot from shem_actors where id = ?").get(id) as { snapshot?: string } | undefined)?.snapshot } finally { db.close() } }
const rows = (file: string) => { const db = new DatabaseSync(file); try { return (db.prepare("select count(*) as n from t").get() as { n: number }).n } finally { db.close() } }
/** Another process holding `file`'s write lock `ms`, from once it says so; answered with a wait for its end. */
const holder = (file: string, ms: number) => new Promise<() => Promise<void>>((resolve) => {
  const p = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 5000")
    db.exec("begin immediate"); console.log("held")
    setTimeout(() => { db.exec("rollback"); db.close(); process.exit(0) }, ${ms})`], { stdio: ["ignore", "pipe", "inherit"] })
  p.stdout!.once("data", () => resolve(() => new Promise((r) => { if (p.exitCode !== null) return r(); p.once("exit", () => r()) })))
})
/** The event loop's longest gap between ticks of a 10 ms interval, from now until `stop`. */
const ticking = () => {
  let last = performance.now(), gap = 0
  const t = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 10)
  return { stop: () => { clearInterval(t); return Math.max(gap, performance.now() - last) } }
}

// (a child of CT2: its write made with each commit slow, saying "asked" and then "answered")
const at = process.argv.indexOf("--child")
if (at >= 0) {
  const [kind, file] = [process.argv[at + 1]!, process.argv[at + 2]!]
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const { sql, store, db } = yield* storage(file, yield* Effect.scope)
    if (kind === "sql") yield* sql.unsafe("create table if not exists t (k integer primary key)")
    db.slowCommits(SLOW, SLOW)
    console.log("asked")
    if (kind === "store") yield* store.save("ct2/x", "landed")
    else yield* sql.withTransaction(sql.unsafe("insert into t (k) values (null)"))
    console.log("answered")
  })))
  process.exit(0)
}

let failed = false
const check = (name: string, body: Effect.Effect<string, unknown, Scope.Scope>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(body, "120 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 14).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-commit-thread-"))

const ct1 = check("CT1 the event loop runs while a commit is in flight, for each kind of commit", Effect.gen(function* () {
  const file = join(dir, "ct1.db")
  const { sql, store, db } = yield* storage(file, yield* Effect.scope)
  yield* sql.unsafe("create table t (k integer primary key)")
  db.slowCommits(SLOW, 0)
  const said: Array<string> = []
  const timed = (what: string, effect: Effect.Effect<unknown, unknown>, within?: number) => Effect.gen(function* () {
    const loop = ticking()
    const t = performance.now()
    yield* effect
    const took = performance.now() - t, gap = loop.stop()
    assert.ok(took >= SLOW, `the control: ${what} was answered after ${Math.round(took)} ms, before its commit's ${SLOW} ms pause`)
    if (within !== undefined) assert.ok(took < within, `the control: ${what} took ${Math.round(took)} ms, more than one commit's pause and the hold`)
    assert.ok(gap < GAP, `the event loop stopped for ${Math.round(gap)} ms while ${what}'s commit was in flight`)
    said.push(`${what} ${Math.round(took)} ms, gap ${Math.round(gap)} ms`)
  })
  yield* timed("a store write", store.save("ct1/a", "1"))
  yield* timed("a SQL transaction", sql.withTransaction(sql.unsafe("insert into t (k) values (null)")))
  yield* timed("a SQL write outside a transaction", sql.unsafe("insert into t (k) values (null)"))
  // (a group: two transactions asked while another process holds the file's lock `HOLD` ms, so they wait together and
  // share one commit, answered within that hold and one commit's pause, under two pauses)
  const released = yield* Effect.promise(() => holder(file, HOLD))
  yield* timed("a group commit of two transactions", Effect.all([sql.withTransaction(sql.unsafe("insert into t (k) values (null)")), sql.withTransaction(sql.unsafe("insert into t (k) values (null)"))], { concurrency: 2 }), 2 * SLOW)
  yield* Effect.promise(released)
  db.slowCommits(0, 0)
  assert.equal(seen(file, "ct1/a"), "1", "the store's write did not land")
  assert.equal(rows(file), 4, "the SQL writes did not all land")
  return said.join("; ")
}))

const ct2 = check("CT2 a crash between the steps loses nothing answered", Effect.gen(function* () {
  const said: Array<string> = []
  for (const kind of ["store", "sql"] as const) {
    for (const when of ["before the commit", "after the commit, before its answer", "after its answer"] as const) {
      const file = join(dir, `ct2-${kind}-${when.split(" ")[0]}-${when.length}.db`)
      const present = () => kind === "store" ? seen(file, "ct2/x") === "landed" : (() => { try { return rows(file) === 1 } catch { return false } })()
      const outcome = yield* Effect.promise(() => new Promise<{ answered: boolean; killed: boolean; durable: boolean }>((resolve, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", kind, file], { stdio: ["ignore", "pipe", "inherit"] })
        let out = "", answered = false, killed = false, poll: ReturnType<typeof setInterval> | undefined
        const deadline = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`the ${kind} child (${when}) did not end within its deadline`)) }, childDeadline())
        child.stdout!.on("data", (d) => {
          out += String(d)
          if (out.includes("answered")) answered = true
          if (!out.includes("asked") || poll !== undefined) return
          // (killed in the commit's first pause, before it runs; or once it has landed, in its second pause, before
          // the answer; or not at all)
          if (when === "before the commit") { poll = setInterval(() => {}, 1_000); setTimeout(() => { killed = !answered; child.kill("SIGKILL") }, SLOW / 4) }
          else if (when === "after the commit, before its answer") poll = setInterval(() => { if (present()) { clearInterval(poll); killed = !answered; child.kill("SIGKILL") } }, 5)
          else poll = setInterval(() => {}, 1_000)
        })
        child.on("exit", () => { clearTimeout(deadline); if (poll !== undefined) clearInterval(poll); resolve({ answered: answered || out.includes("answered"), killed, durable: present() }) })
      }))
      // (the law: told it was written, it is there)
      assert.ok(!outcome.answered || outcome.durable, `the ${kind} write (${when}) was answered and then lost`)
      // (the controls: each step was reached)
      if (when === "before the commit") assert.ok(outcome.killed && !outcome.answered && !outcome.durable, `the control: the ${kind} child killed before its commit ran was ${JSON.stringify(outcome)}`)
      if (when === "after the commit, before its answer") assert.ok(outcome.killed && !outcome.answered && outcome.durable, `the control: the ${kind} child killed after its commit landed, before its answer, was ${JSON.stringify(outcome)}`)
      if (when === "after its answer") assert.ok(outcome.answered && outcome.durable, `the ${kind} write, answered, was ${JSON.stringify(outcome)}`)
      said.push(`${kind} ${when}: ${outcome.answered ? "answered" : "unanswered"}, ${outcome.durable ? "on disk" : "absent"}`)
    }
  }
  return said.join("; ")
}))

const ct3 = check("CT3 while a commit is in flight, the store reads its own writes and a SQL statement waits for the commit", Effect.gen(function* () {
  const file = join(dir, "ct3.db")
  const { sql, store, db } = yield* storage(file, yield* Effect.scope)
  yield* store.save("ct3/a", "old")
  db.slowCommits(SLOW, 0)
  const w = yield* Effect.forkScoped(store.save("ct3/a", "new"))
  yield* Effect.sleep("100 millis")
  assert.ok(db.pending, "the control: the store's commit was not in flight")
  assert.equal(store.load("ct3/a"), "new", "the store read its write in flight as it was before")
  assert.ok([...store.ids!()].includes("ct3/a"))
  assert.equal(seen(file, "ct3/a"), "old", "another process saw the write before it was answered")
  const t = performance.now()
  const read = yield* sql.unsafe<{ snapshot: string }>("select snapshot from shem_actors where id = 'ct3/a'")
  const waited = performance.now() - t
  assert.equal(read[0]?.snapshot, "new", "the SQL statement made after the commit did not see it")
  yield* Fiber.join(w)
  db.slowCommits(0, 0)
  assert.equal(seen(file, "ct3/a"), "new")
  return `the SQL read waited ${Math.round(waited)} ms for the commit`
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* ct1
  yield* ct2
  yield* ct3
}))
process.exit(failed ? 1 : 0)
