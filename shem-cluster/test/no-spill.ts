/**
 * Ticket 473: a statement on a SQLite file's writing connection makes no write IO. Each statement is a synchronous
 * call to the file's worker, the event loop waiting for its answer (decision 1054), and only a `COMMIT` is made off the
 * loop. A statement larger than SQLite's page cache (2 MB by default), inside an open transaction, spilled the
 * transaction's dirty pages to the WAL during the statement. Beside 16 processes committing with `F_FULLFSYNC`, a
 * 40 MB actor save (held-bound-http's) kept the loop waiting the full 60 s a synchronous call may wait. So:
 * - SP-1 a store write of 8 MB leaves the WAL's size as it was until its `COMMIT`, and its commit writes it (the
 *   control: the WAL grows by the write);
 * - SP-2 the same for an 8 MB insert in the SQL client's own transaction, the file's size read inside it;
 * - SP-3 while the worker holds a commit (`holdCommit`, as a busy disk would), the SQL client's statements wait for
 *   it with the loop running (no gap over `GAP` ms), and are answered once the commit is: a statement never waits on
 *   another transaction's flush on the loop. Its control: they complete only after the hold.
 * Its mutant (test/no-spill-mutants.mjs): `spill-on` leaves SQLite's cache spill on (SP-1, SP-2).
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { existsSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

/** The write's size (characters), four times SQLite's default cache of about 2 MB: enough to spill, small enough that its
 *  commit is quick on a busy disk (40 MB, held-bound-http's, took 37 s of wall time there on 1.6 s of CPU). */
const SIZE = 8_000_000
/** What the WAL must grow by at the commit, the control that the write was made (bytes). */
const GROWN = 6_000_000
/** How long the worker holds the commit in SP-3 (ms), and the most the loop may stop meanwhile (ms). */
const HOLD = 3000
const GAP = 1000

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(body, "120 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-nospill-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const walOf = (file: string) => { const w = `${file}-wal`; return existsSync(w) ? statSync(w).size : 0 }

/** The file whose big statements are measured, and each one's WAL size before it was asked and once answered. */
let measured: string | undefined
const big: Array<{ readonly before: number; readonly after: number }> = []
type Conn = { readonly holdCommit: (ms: number) => void }
const conns = new Map<string, Conn>()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  opened: (path: string, db: Conn) => { conns.set(path, db) },
  statement: (c: { readonly kind: string; readonly params: ReadonlyArray<unknown> }) => {
    const file = measured
    if (file === undefined || c.kind === "exec" || !c.params.some((p) => typeof p === "string" && p.length >= SIZE)) return
    const before = walOf(file)
    return () => { big.push({ before, after: walOf(file) }) }
  }
}
const value = "x".repeat(SIZE)

const sp1 = check("SP-1 a store write larger than the page cache writes nothing to the WAL until its commit, which writes it", Effect.gen(function* () {
  const file = join(dir, "sp1.db")
  const store = yield* Effect.map(Layer.build(ShemCluster.sqliteStore(file)), (ctx) => Context.get(ctx, ShemProvider.Store))
  yield* store.save("sp1/a", "1")
  const start = walOf(file)
  big.length = 0
  measured = file
  yield* store.save("sp1/big", value)
  measured = undefined
  assert.equal(big.length, 1, `the control: ${big.length} statements of the write were seen, not 1`)
  assert.equal(big[0]!.after, big[0]!.before, `the WAL grew from ${big[0]!.before} to ${big[0]!.after} bytes during the statement, before its commit`)
  assert.ok(walOf(file) - start >= GROWN, `the control: the commit grew the WAL by ${walOf(file) - start} bytes, not the write's`)
  assert.equal(store.load("sp1/big")?.length, SIZE)
}))

const sp2 = check("SP-2 a write larger than the page cache in the SQL client's transaction writes nothing to the WAL until its commit", Effect.gen(function* () {
  const file = join(dir, "sp2.db")
  const sql = yield* Effect.map(Layer.build(ShemCluster.sqliteClient(file)), (ctx) => Context.get(ctx, SqlClient.SqlClient))
  yield* sql`create table if not exists big (id text primary key, v text)`
  const start = walOf(file)
  const inside = yield* sql.withTransaction(Effect.gen(function* () {
    yield* sql`insert into big (id, v) values (${"a"}, ${value})`
    return walOf(file)
  }))
  assert.equal(inside, start, `the WAL grew from ${start} to ${inside} bytes inside the transaction, before its commit`)
  assert.ok(walOf(file) - start >= GROWN, `the control: the commit grew the WAL by ${walOf(file) - start} bytes, not the write's`)
}))

const sp3 = check("SP-3 while a commit is held in the worker, the SQL client's statements wait for it with the loop running, and are answered once it is", Effect.gen(function* () {
  const file = join(dir, "sp3.db")
  const ctx = yield* Layer.build(Layer.merge(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)))
  const sql = Context.get(ctx as Context.Context<SqlClient.SqlClient>, SqlClient.SqlClient)
  const store = Context.get(ctx as Context.Context<ShemProvider.Store>, ShemProvider.Store)
  yield* sql`create table if not exists t (id integer primary key, v text)`
  yield* store.save("sp3/a", "1")
  const conn = conns.get(file)
  assert.ok(conn !== undefined, "no connection was opened on the file")
  conn.holdCommit(HOLD)
  let last = performance.now(), gap = 0
  const tick = setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last); last = n }, 20)
  const t = performance.now()
  const held = yield* Effect.forkChild(store.save("sp3/b", "2"))
  // (the held commit asked first: the statements below are asked while it is being made)
  yield* Effect.sleep(200)
  const read = yield* Effect.forkChild(Effect.map(sql`select count(*) as n from t`, () => performance.now() - t))
  const write = yield* Effect.forkChild(Effect.map(sql`insert into t (v) values (${"w"})`, () => performance.now() - t))
  const heldExit = yield* Fiber.await(held)
  const readExit = yield* Fiber.await(read)
  const writeExit = yield* Fiber.await(write)
  clearInterval(tick)
  gap = Math.max(gap, performance.now() - last)
  assert.ok(Exit.isSuccess(heldExit), `the held write failed: ${String(heldExit)}`)
  assert.ok(Exit.isSuccess(readExit), `the read failed: ${String(readExit)}`)
  assert.ok(Exit.isSuccess(writeExit), `the write failed: ${String(writeExit)}`)
  const r = readExit.value, w = writeExit.value
  assert.ok(gap < GAP, `the event loop stopped for ${Math.round(gap)} ms while the commit was held`)
  assert.ok(r >= HOLD * 0.8 && w >= HOLD * 0.8, `the control: the read answered after ${Math.round(r)} ms and the write after ${Math.round(w)} ms, before the commit's hold (${HOLD} ms) was over`)
}))

await Effect.runPromise(Effect.gen(function* () { yield* sp1; yield* sp2; yield* sp3 }))
process.exit(failed ? 1 : 0)
