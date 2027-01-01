/**
 * One SQLite file, one connection per process. `node:sqlite` waits for a busy database synchronously, blocking the
 * event loop, and an Effect SQL transaction (`BEGIN IMMEDIATE`) holds the write lock across fiber yields: so a second
 * connection to the same file in the same process that wrote while a transaction was suspended stopped the thread,
 * the transaction holding the lock among it, until its 5 s busy timeout, then failed "database is locked". Two
 * runners in one process (each with its Sharding client), or one runner's Shem `Store` or collector beside its
 * Sharding client, so stalled 5 s and failed (adversarial66's ADV66-2 timed out so: a `ShemCall` entity's `save`
 * failed, the entity restarted, its caller never heard). Each check forces the contention: a transaction suspended
 * mid-way while another writer of this process writes. And runners started at once on a new file: one switching it to
 * WAL holds its write lock, and another's switch, which SQLite does not let wait out the busy timeout, failed "database
 * is locked" at once (Cluster's e2e.mjs, under the parallel runner); SQ5 holds that lock from another process. And
 * the SQL client's statements wait for another process's lock asynchronously (SQ6): a lock refresh that waited
 * synchronously stopped the runner, timers and all, and on a busy file every refresh that overran dropped the runner's
 * shards; their order is kept, a transaction's statements together. And the law itself (SQ7, decision 426): two
 * runners' SQL clients and Stores and the collector on one file open one connection to it in the process. Prints
 * `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { probe, within } from "./gates.js"
import { tempDir } from "./temp.js"
import { childWrites } from "./writes.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-onewriter-"))
let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})
/** A runner's storage on `file`, as `runner` builds it: its SQL client (Sharding's) and Shem's `Store`. */
const storage = (file: string, scope: Scope.Scope) => Layer.buildWithScope(Layer.mergeAll(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)), scope)
  .pipe(Effect.map((ctx) => ({ sql: Context.get(ctx, SqlClient.SqlClient), store: Context.get(ctx, ShemProvider.Store) })))
/** What another process sees in `file` (a connection of its own, opened after). */
const seen = (file: string, id: string) => { const db = new DatabaseSync(file); try { return (db.prepare("select snapshot from shem_actors where id = ?").get(id) as { snapshot?: string } | undefined)?.snapshot } finally { db.close() } }
const timed = <A>(f: () => A) => { const t = Date.now(); const a = f(); return { a, ms: Date.now() - t } }

const sq1 = check("SQ1 a Store write while this process's SQL transaction is suspended: made in it, the store reading it at once, and answered once it commits", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sq1.db")
  const { sql, store } = yield* storage(file, yield* Effect.scope)
  yield* sql`create table t (n integer)`
  const tx = yield* Effect.forkChild(sql.withTransaction(Effect.andThen(sql`insert into t values (1)`, Effect.sleep("300 millis"))))
  yield* Effect.sleep("50 millis")
  // (answered once the transaction commits, not at once: answered at once, it could be lost with the transaction)
  const saved = yield* Effect.forkChild(store.save("sq1", "v"), { startImmediately: true })
  assert.equal(store.load("sq1"), "v", "the store did not read its write made in the transaction")
  const t = Date.now()
  yield* Fiber.join(saved)
  const ms = Date.now() - t
  assert.equal(seen(file, "sq1"), "v", "the write was answered before its transaction committed")
  assert.ok(ms < 1000, `the write waited ${ms} ms`)
  assert.ok(Exit.isSuccess(yield* Fiber.await(tx)))
})))

// (the second runner's transaction and Store write wait for the first's transaction, on the one connection, then
// complete: within a second, the event loop ticking meanwhile; a second connection stopped the thread 5 s)
const sq2 = check("SQ2 two runners in one process on one file: one's transaction and Store write complete after the other's suspended transaction, the event loop ticking", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sq2.db")
  const a = yield* storage(file, yield* Effect.scope)
  const b = yield* storage(file, yield* Effect.scope)
  yield* a.sql`create table t (n integer)`
  const tx = yield* Effect.forkChild(a.sql.withTransaction(Effect.andThen(a.sql`insert into t values (1)`, Effect.sleep("300 millis"))))
  yield* Effect.sleep("50 millis")
  const t = Date.now()
  let last = performance.now(), gap = 0
  const tick = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 10)
  yield* b.sql.withTransaction(b.sql`insert into t values (2)`)
  yield* b.store.save("sq2", "w")
  clearInterval(tick)
  gap = Math.max(gap, performance.now() - last)
  assert.ok(Date.now() - t < 1000, `the second runner waited ${Date.now() - t} ms`)
  assert.ok(gap < 1000, `the event loop stopped for ${Math.round(gap)} ms while the second runner waited`)
  assert.ok(Exit.isSuccess(yield* Fiber.await(tx)))
  assert.deepEqual((yield* a.sql<{ n: number }>`select n from t order by n`).map((r) => r.n), [1, 2])
  assert.equal(seen(file, "sq2"), "w")
})))

const sq3 = check("SQ3 a Store write made while a transaction was open is kept when that transaction rolls back", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sq3.db")
  const { sql, store } = yield* storage(file, yield* Effect.scope)
  yield* sql`create table t (n integer)`
  yield* store.save("sq3", "before")
  const tx = yield* Effect.forkChild(sql.withTransaction(Effect.andThen(sql`insert into t values (1)`, Effect.andThen(Effect.sleep("200 millis"), Effect.fail("rolled back")))))
  yield* Effect.sleep("50 millis")
  yield* store.save("sq3", "after")
  yield* store.save("sq3b", "made")
  if (store.remove) yield* store.remove("sq3gone")
  assert.ok(Exit.isFailure(yield* Fiber.await(tx)))
  assert.deepEqual((yield* sql<{ n: number }>`select n from t`).length, 0, "the transaction's own insert stays rolled back")
  assert.deepEqual([store.load("sq3"), store.load("sq3b"), seen(file, "sq3"), seen(file, "sq3b")], ["after", "made", "after", "made"])
})))

// (SQ4's liveness, ticket 457: by the storage's progress, not a wall. Its file's write lock is sampled through the run
// by the gates' probe (test/gates.ts), so its occupancy ρ over the loop is known, and the time the file was idle while
// the loop still had work to do, (1 − ρ) × T. The loop is the file's only load: its transactions and Store writes
// follow one another on the one connection, so a commit's wait is the ones before it, whatever the machine's load does
// to them. A stall is time the loop spends with the file idle: the thread stopped, as a synchronous wait stopped it, or
// a holder's turn not handed on. It stalled if the idle time passed `SQ4_IDLE`, the fixed 20 s the loop had (ticket
// 457's SQ4 took 23 s at width 28, with the file busy). The verdict reads ρ's 2σ band over the probe's effective
// samples: idle under the bound at the band's low end passes, over it at the high end fails, else the loop runs again,
// up to `SQ4_ROUNDS`, then no verdict, which fails, saying so)
const SQ4_IDLE = 20_000
const SQ4_ROUNDS = 5
const sq4Name = "SQ4 two runners in one process, each in a tight loop of transactions (yielding mid-way) and Store writes, at once: none fails or stalls"
const sq4 = Effect.gen(function* () {
  const file = join(dir, "sq4.db")
  const gauge = probe(file)
  let rounds = 0, idle = "", verdict = "unknown" as "stalled" | "none" | "unknown"
  const exit = yield* Effect.exit(Effect.scoped(Effect.gen(function* () {
    const scope = yield* Effect.scope
    const runners = [yield* storage(file, scope), yield* storage(file, scope)]
    yield* runners[0]!.sql`create table t (q integer, r integer, i integer)`
    const loop = (q: number) => Effect.forEach(runners, ({ sql, store }, r) => Effect.forEach(Array.from({ length: 200 }, (_, i) => i), (i) => Effect.gen(function* () {
      yield* sql.withTransaction(Effect.andThen(sql`insert into t values (${q}, ${r}, ${i})`, Effect.andThen(Effect.yieldNow, sql`insert into t values (${q}, ${r}, ${-i - 1})`)))
      yield* store.save(`sq4/${q}/${r}/${i}`, String(i))
      yield* Effect.yieldNow
    }), { concurrency: 4, discard: true }), { concurrency: "unbounded", discard: true })
    const t = performance.now()
    // (the file's idle time so far, and its 2σ band, from ρ over the probe's samples since the loop began)
    const idleNow = () => {
      const T = performance.now() - t, rho = gauge.rho(), w = gauge.weights()
      const effective = w.sq > 0 ? w.sum * w.sum / w.sq : 0
      const spread = effective > 0 ? 2 * Math.sqrt(rho * (1 - rho) / effective) : 1
      return { T, rho, n: effective, low: Math.max(0, 1 - rho - spread) * T, mid: (1 - rho) * T, high: Math.min(1, 1 - rho + spread) * T }
    }
    // (cut off once the file's idle time is past the bound at the band's low end: stalled, for sure)
    const gated = (q: number) => within(loop(q), () => { const i = idleNow(); return i.low > SQ4_IDLE ? 0 : Number.POSITIVE_INFINITY })
    for (;;) {
      yield* gated(rounds++)
      const i = idleNow()
      idle = `the file idle ${Math.round(i.mid)} ms (2σ ${Math.round(i.low)} to ${Math.round(i.high)}) of the loop's ${Math.round(i.T)} ms, ${rounds} round(s) of 800 commits, ρ ${i.rho.toFixed(2)} over ${Math.round(i.n)} samples`
      if (i.high < SQ4_IDLE) { verdict = "none"; break }
      if (i.low > SQ4_IDLE) { verdict = "stalled"; break }
      if (rounds >= SQ4_ROUNDS) break
    }
    for (let q = 0; q < rounds; q++) {
      assert.equal((yield* runners[1]!.sql<{ c: number }>`select count(*) as c from t where q = ${q}`)[0]!.c, 800, `round ${q}'s rows`)
      assert.equal(runners[1]!.store.load(`sq4/${q}/0/199`), "199")
      assert.equal(seen(file, `sq4/${q}/1/199`), "199")
    }
  })))
  console.log(`# ${gauge.summary()}; ${gauge.own()}`)
  if (Exit.isFailure(exit)) {
    const cut = String(exit.cause).includes("not done within its gate")
    failed = true
    if (cut) console.log(`not ok - ${sq4Name}\n  stalled: the loop cut off with the file idle past ${SQ4_IDLE} ms, at the 2σ band's low end`)
    else console.log(`not ok - ${sq4Name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`)
  } else if (verdict === "none") console.log(`ok - ${sq4Name} (${idle}, under ${SQ4_IDLE} ms)`)
  else { failed = true; console.log(`not ok - ${sq4Name}\n  ${verdict === "stalled" ? `stalled: ${idle}, past ${SQ4_IDLE} ms` : `no verdict: ${idle}, its band across ${SQ4_IDLE} ms`}`) }
})

const sq5 = check("SQ5 a new file whose write lock another process holds (as a runner switching it to WAL does): opened once the lock is let go, not failed at once", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sq5.db")
  // (the other process: the file still in rollback-journal mode, its write lock held 1 s)
  // (and ended, killed if need be, before the check's folder goes)
  // (its writes made by the rule every writer to the file keeps, `childWrites`)
  const other = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, [...childWrites(`
    const db = writer(${JSON.stringify(file)}); await whenFree(db, () => db.exec("create table t (n integer)"))
    await whenFree(db, () => db.exec("begin immediate")); db.exec("insert into t values (1)"); console.log("held")
    setTimeout(() => { db.exec("commit"); db.close(); process.exit(0) }, 1000)`)], { stdio: ["ignore", "pipe", "inherit"] })),
  (p) => Effect.callback<void>((resume) => {
    if (p.exitCode !== null || p.signalCode !== null) return resume(Effect.void)
    p.once("exit", () => resume(Effect.void)); p.kill("SIGKILL")
  }))
  yield* Effect.callback<void>((resume) => { other.stdout!.once("data", () => resume(Effect.void)) })
  const t = Date.now()
  const { sql, store } = yield* storage(file, yield* Effect.scope)
  yield* store.save("sq5", "v")
  assert.ok(Date.now() - t >= 500, `opened after ${Date.now() - t} ms, while the lock was held`)
  assert.deepEqual((yield* sql<{ journal_mode: string }>`pragma journal_mode`)[0]!.journal_mode, "wal")
  assert.deepEqual((yield* sql<{ n: number }>`select n from t`).map((r) => r.n), [1])
  assert.equal(seen(file, "sq5"), "v")
})))

/** Another process holding `file`'s write lock for `ms` (with a row of its own, `other`), ended before the check's
 *  folder goes; once it says it holds the lock. */
const holder = (file: string, ms: number) => Effect.gen(function* () {
  // (its lock taken once free, as the store's own writers wait for it, `childWrites`)
  const other = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, [...childWrites(`
    const db = writer(${JSON.stringify(file)})
    await whenFree(db, () => db.exec("begin immediate")); db.exec("insert into t (tag) values ('other')"); console.log("held")
    setTimeout(() => { db.exec("commit"); db.close(); process.exit(0) }, ${ms})`)], { stdio: ["ignore", "pipe", "inherit"] })),
  (p) => Effect.callback<void>((resume) => {
    if (p.exitCode !== null || p.signalCode !== null) return resume(Effect.void)
    p.once("exit", () => resume(Effect.void)); p.kill("SIGKILL")
  }))
  yield* Effect.callback<void>((resume) => { other.stdout!.once("data", () => resume(Effect.void)) })
})

const sq6 = check("SQ6 the SQL client waits for another process's write lock without blocking the event loop, its statements in the order made and a transaction's together", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sq6.db")
  const { sql, store } = yield* storage(file, yield* Effect.scope)
  yield* sql`create table t (id integer primary key, tag text)`
  yield* holder(file, 1500)
  // (the event loop's ticks while the lock is held: none while a statement waits synchronously, as it did)
  let ticks = 0
  const timer = setInterval(() => { ticks++ }, 20)
  const t = Date.now()
  // a transaction (yielding mid-way), then two statements made after it began, then a Store write meanwhile
  const tx = yield* Effect.forkChild(sql.withTransaction(Effect.andThen(sql`insert into t (tag) values ('a1')`, Effect.andThen(Effect.yieldNow, sql`insert into t (tag) values ('a2')`))))
  yield* Effect.yieldNow
  const after = yield* Effect.forkChild(Effect.andThen(sql`insert into t (tag) values ('b1')`, sql`insert into t (tag) values ('b2')`))
  yield* Fiber.join(tx)
  yield* Fiber.join(after)
  clearInterval(timer)
  const waited = Date.now() - t
  assert.ok(waited >= 1000, `the statements did not wait for the other process's lock (${waited} ms)`)
  // (a tick every 20 ms: half of those due, at least, while the statements waited; a synchronous wait runs none)
  assert.ok(ticks >= waited / 20 / 2, `the event loop ran ${ticks} ticks of 20 ms in the ${waited} ms the statements waited`)
  assert.deepEqual((yield* sql<{ tag: string }>`select tag from t order by id`).map((r) => r.tag), ["other", "a1", "a2", "b1", "b2"])
  yield* store.save("sq6", "v")
  assert.equal(seen(file, "sq6"), "v")
  console.log(`# SQ6 waited ${waited} ms; the event loop ran ${ticks} of ${Math.floor(waited / 20)} ticks meanwhile`)
})))

const sq7 = check("SQ7 two runners' SQL clients and Stores and the message storage's collector on one file open one connection to it in this process", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sq7.db")
  const hooks = globalThis as { [k: symbol]: unknown }
  const before = hooks[Symbol.for("shem/cluster/testing")]
  const opened: Array<string> = []
  hooks[Symbol.for("shem/cluster/testing")] = { opened: (path: string) => { opened.push(path) } }
  yield* Effect.addFinalizer(() => Effect.sync(() => { hooks[Symbol.for("shem/cluster/testing")] = before }))
  const scope = yield* Effect.scope
  const a = yield* storage(file, scope)
  const b = yield* storage(file, scope)
  yield* (Layer.buildWithScope(ShemCluster.collectorForTesting(file, 60_000) as never, scope) as Effect.Effect<unknown>)
  // (each used, so none opens late)
  yield* a.sql`create table t (n integer)`
  yield* b.sql`insert into t values (1)`
  yield* a.store.save("sq7a", "a")
  yield* b.store.save("sq7b", "b")
  assert.equal(seen(file, "sq7b"), "b", "the control: the second Store's write was not made")
  assert.equal(opened.length, 1, `${opened.length} connections opened on the file in one process: ${opened.join(", ")}`)
})))

Effect.runPromise(Effect.gen(function* () {
  yield* sq1
  yield* sq2
  yield* sq3
  yield* sq4
  yield* sq5
  yield* sq6
  yield* sq7
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
