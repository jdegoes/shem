/**
 * The group commit (shem-cluster.ts, `connectionOf`): a process's SQL-client writes waiting for its one connection are
 * made in one transaction once one of them has taken the file's write lock, each in a savepoint of its own. One by
 * one, each waited its own turn of the lock and its own commit: under load a runner's connection made one write in
 * about 2 s, half of them its lease's (ticket 27).
 *
 * Here another process holds the file's write lock 500 ms while this one queues its writes behind it (GC1 to GC3):
 * - GC1 eight transactions queued land in one commit (counted from the write-ahead log: eight before), each answered,
 *   each later one seeing what those before it wrote;
 * - GC2 one of eight fails (its transaction's effect fails after its write): it alone is rolled back and answered
 *   with its failure, the other seven commit together; another, failing on a constraint, likewise;
 * - GC3 a write made outside a transaction joins the group as a member of its own, and one that fails is answered
 *   alone; a `Store` write made inside a member that rolls back is made again, and lands;
 * - GC4 a plain read never runs inside an open group: queued behind a transaction and before a write, it ends the
 *   group (a commit each for the two writes), and sees only what was committed before it.
 *
 * `test/properties-group-commit.ts` checks the outcome of generated sequences against making them one by one.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { walCommits } from "./gates.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-group-commit-"))
let failed = false
const check = async (name: string, body: Effect.Effect<string, unknown, Scope.Scope>) => {
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(body, "60 seconds"))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
}
/** The file's SQL client and store, as a runner has them. */
const open = (file: string, scope: Scope.Scope) => Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(Layer.merge(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file)), scope) as Effect.Effect<Context.Context<SqlClient.SqlClient | ShemProvider.Store>>
  return { sql: Context.get(ctx, SqlClient.SqlClient), store: Context.get(ctx, ShemProvider.Store) }
})
/** Another process holding `file`'s write lock for `ms`, from once it said so; answers its end. */
export const holder = (file: string, ms: number) => Effect.gen(function* () {
  const other = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 5000")
    db.exec("begin immediate"); db.exec("create table if not exists held (x)"); console.log("held")
    setTimeout(() => { db.exec("commit"); db.close(); process.exit(0) }, ${ms})`], { stdio: ["ignore", "pipe", "inherit"] })),
  (p) => Effect.callback<void>((resume) => {
    if (p.exitCode !== null || p.signalCode !== null) return resume(Effect.void)
    p.once("exit", () => resume(Effect.void)); p.kill("SIGKILL")
  }))
  yield* Effect.callback<void>((resume) => { other.stdout!.once("data", () => resume(Effect.void)) })
  return Effect.callback<void>((resume) => { if (other.exitCode !== null) return resume(Effect.void); other.once("exit", () => resume(Effect.void)) })
})
const fresh = (name: string) => {
  const file = join(dir, name)
  const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table t (k integer primary key, seen integer not null)"); db.close()
  return file
}
const rows = (file: string) => { const db = new DatabaseSync(file); try { return db.prepare("select k, seen from t order by k").all().map((r) => `${r.k}:${r.seen}`) } finally { db.close() } }
/** A transaction writing row `k` with the count of rows it saw, as the effect `then` ends it. */
const put = (sql: SqlClient.SqlClient, k: number, then: Effect.Effect<void, string> = Effect.void) => sql.withTransaction(Effect.gen(function* () {
  const n = (yield* sql.unsafe<{ n: number }>("select count(*) as n from t"))[0]!.n
  yield* sql.unsafe("insert into t (k, seen) values (?, ?)", [k, Number(n)])
  yield* then
  return Number(n)
}))

await check("GC1 eight transactions queued behind another process's lock land in one commit, each answered, each seeing those before it", Effect.gen(function* () {
  const file = fresh("gc1.db")
  const { sql } = yield* open(file, yield* Effect.scope)
  const commits = walCommits(`${file}-wal`)
  commits()
  const freed = yield* holder(file, 500)
  const fibers: Array<Fiber.Fiber<number, unknown>> = []
  for (let k = 1; k <= 8; k++) fibers.push(yield* Effect.forkScoped(put(sql, k)))
  const answers: Array<number> = []
  for (const f of fibers) answers.push(yield* Fiber.join(f))
  yield* freed
  const n = commits()
  assert.deepEqual(answers, [0, 1, 2, 3, 4, 5, 6, 7], `the transactions saw ${answers.join(",")}, not each those before it`)
  assert.deepEqual(rows(file), ["1:0", "2:1", "3:2", "4:3", "5:4", "6:5", "7:6", "8:7"], "the control: not every transaction landed")
  // (the holder's own commit, and one for the eight)
  assert.equal(n, 2, `the eight queued transactions took ${n - 1} commits, not one`)
  return `eight transactions in ${n - 1} commit`
}))

await check("GC2 one failing transaction among eight is rolled back alone and answered with its failure; the others commit together", Effect.gen(function* () {
  const file = fresh("gc2.db")
  const { sql } = yield* open(file, yield* Effect.scope)
  const commits = walCommits(`${file}-wal`)
  commits()
  const freed = yield* holder(file, 500)
  // (the 4th fails after its write; the 6th writes a row already written, the 2nd's: a constraint)
  const fibers: Array<Fiber.Fiber<number, unknown>> = []
  for (let k = 1; k <= 8; k++) fibers.push(yield* Effect.forkScoped(k === 4 ? put(sql, k, Effect.fail("refused")) : put(sql, k === 6 ? 2 : k)))
  const exits: Array<Exit.Exit<number, unknown>> = []
  for (const f of fibers) exits.push(yield* Fiber.await(f))
  yield* freed
  const n = commits()
  const told = exits.map((x) => Exit.isSuccess(x) ? `${x.value}` : String(x.cause).includes("refused") ? "refused" : String(x.cause).includes("UNIQUE") || String(x.cause).includes("constraint") ? "constraint" : `failed ${String(x.cause).split("\n")[0]}`)
  assert.deepEqual(told, ["0", "1", "2", "refused", "3", "constraint", "4", "5"], `the transactions were answered ${told.join(",")}`)
  assert.deepEqual(rows(file), ["1:0", "2:1", "3:2", "5:3", "7:4", "8:5"], "the rows written are not those of the transactions that succeeded, only theirs")
  assert.equal(n, 2, `the eight took ${n - 1} commits, not one`)
  return `answered ${told.join(",")} in ${n - 1} commit`
}))

await check("GC3 a write outside a transaction joins the group, one failing is answered alone; a Store write made in a member that rolls back is made again", Effect.gen(function* () {
  const file = fresh("gc3.db")
  const { sql, store } = yield* open(file, yield* Effect.scope)
  yield* store.save("gc3/warm", "x")
  const commits = walCommits(`${file}-wal`)
  commits()
  const freed = yield* holder(file, 500)
  const a = yield* Effect.forkScoped(put(sql, 1))
  const b = yield* Effect.forkScoped(sql.unsafe("insert into t (k, seen) values (2, 100)"))
  const c = yield* Effect.forkScoped(sql.unsafe("insert into t (k, seen) values (1, 101)"))
  // (a member that saves to the store, then fails: its savepoint rolls the store's write back, which is made again)
  const d = yield* Effect.forkScoped(sql.withTransaction(Effect.gen(function* () {
    yield* sql.unsafe("insert into t (k, seen) values (3, 102)")
    yield* store.save("gc3/kept", "made")
    return yield* Effect.fail("refused")
  })))
  const e = yield* Effect.forkScoped(put(sql, 4))
  const xs: Array<Exit.Exit<unknown, unknown>> = [yield* Fiber.await(a), yield* Fiber.await(b), yield* Fiber.await(c), yield* Fiber.await(d), yield* Fiber.await(e)]
  yield* freed
  yield* Effect.sleep("200 millis")
  const n = commits()
  assert.deepEqual(xs.map(Exit.isSuccess), [true, true, false, false, true], `the writes were answered ${xs.map((x) => Exit.isSuccess(x) ? "ok" : "failed").join(",")}`)
  assert.deepEqual(rows(file), ["1:0", "2:100", "4:2"], "the rows written are not those of the writes that succeeded")
  const db = new DatabaseSync(file)
  const kept = db.prepare("select count(*) as n from shem_actors where id = 'gc3/kept'").get() as { n: number }
  db.close()
  assert.equal(Number(kept.n), 1, "the store's write, rolled back with its member, was not made again")
  assert.equal(store.load("gc3/kept"), "made", "the store reads no write it made")
  return `answered ${xs.map((x) => Exit.isSuccess(x) ? "ok" : "failed").join(",")}; ${n} commits, the store's write kept`
}))

await check("GC4 a plain read queued behind a member never runs inside the open group: it ends the group, and sees only what was committed before it", Effect.gen(function* () {
  const file = fresh("gc4.db")
  const { sql } = yield* open(file, yield* Effect.scope)
  const commits = walCommits(`${file}-wal`)
  commits()
  // (the file free: the first takes the lock at once and holds its transaction 100 ms, while a read and a write queue)
  const a = yield* Effect.forkScoped(put(sql, 1, Effect.sleep("100 millis")))
  yield* Effect.sleep("20 millis")
  const r = yield* Effect.forkScoped(Effect.map(sql.unsafe<{ n: number }>("select count(*) as n from t"), (x) => Number(x[0]!.n)))
  yield* Effect.sleep("10 millis")
  const c = yield* Effect.forkScoped(put(sql, 2))
  const seenA = yield* Fiber.join(a), read = yield* Fiber.join(r), seenC = yield* Fiber.join(c)
  const n = commits()
  assert.deepEqual([seenA, seenC], [0, 1], "the control: a transaction did not see the one before it")
  assert.equal(read, 1, `the read queued behind the first saw ${read} rows, not the one committed before it`)
  assert.equal(n, 2, `the two writes around the read took ${n} commits, not two`)
  return `the read saw ${read}; ${n} commits for the two writes around it`
}))

process.exit(failed ? 1 : 0)
