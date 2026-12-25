/**
 * The `Store` behind an output gate (shem-cluster.ts, `storeWrite`): a write to a file whose write lock another process
 * holds waits without blocking the event loop, and nothing that depends on it goes before it is made. `node:sqlite`
 * waits for a busy file synchronously: with the store's busy timeout (5 s) a write behind another runner's lock
 * stopped the whole runner for as long, and one that waited it out threw "database is locked", which a function call's
 * caller heard as its answer (`Die`, ticket 27 under load). Each check holds the file's write lock from another
 * process for `HOLD` ms while it writes, and counts the event loop's longest gap meanwhile:
 * - SB-1: store writes wait behind the lock, in order, with the event loop ticking; the store reads its own writes
 *   meanwhile; each is made once the lock is let go; and with the lock let go, a write's commit is asked at once, and
 *   the write answered once it lands (decision 768, amending 434: before ticket 113 a write to a free file completed
 *   synchronously, its sync made on the event loop);
 * - SB-2: a fenced write that waited behind the lock is still refused (`Fenced`), its compare-and-set made when it
 *   lands, after the other process moved the shard's generation on;
 * - SB-4: a fenced write waits no longer than its runner's lease of the shard: with the lock held past it, the write
 *   fails `Fenced` within the lease and one back-off, wherever it waits in the queue (here behind a write of no shard,
 *   which waits on), and lands nothing, the event loop ticking meanwhile; and the write of no shard waits a lease, no
 *   longer, then fails `Stalled`, landing nothing (it waited for ever behind a file held for ever);
 * - SB-3: a call to an actor on a runner, made while the lock is held, answers its real result once the lock is let go
 *   (never a defect), with the event loop ticking meanwhile;
 * - SB-5: the message storage's collector, sweeping while the lock is held, never waits for it (its sweeps fail at once
 *   and are made again), the event loop ticking meanwhile; once the lock is let go it collects;
 * - SB-6: writes that waited together behind the lock are made in one commit once it is let go (counted from the file's
 *   write-ahead log), in order, a fenced one refused alone: each was its own commit, and on a loaded disk each commit
 *   held the file's write lock 200 to 600 ms;
 * - SB-7: a write made while another fiber's SQL transaction is open on the file's one connection is made in it, and
 *   answered only once that transaction commits, as another process (or this one after a crash) reads the file; in one
 *   that rolls back, it is made again and answered once that lands. Answered at once (since decision 426), an actor's
 *   reply or element could leave before its write was durable, and a runner killed before the commit lost it.
 * - SB-8: swaps (`Store.swap`) that waited behind the lock beside plain writes are made in the same one commit, in
 *   order, each compared with what the writes before it left (one true, the next on the same entry false, a swap
 *   against an entry a plain write before it made false); while they wait, a read answers each swapped entry as it was
 *   before its swap, never a value its comparison has not chosen yet (it answered the last swap's value).
 * - SB-9: a store built on a file whose tables are not made yet, while another process holds its write lock longer
 *   than the busy timeout, waits for it with the event loop ticking and is built once it is let go, its tables made:
 *   made at once with the busy timeout, it died "database is locked" as it was built (ticket27 under load, 2 copies
 *   of 8, before their first call).
 * - SB-10 (decision 448's laws, before ticket 113 moved commits off the event loop): in the SQL client's
 *   transactions, a fiber's own store write is answered while its transaction is still open (before another process
 *   can read it), and lands with the commit; another fiber's fenced write, made in a transaction that rolls back and
 *   made again outside it, where its generation no longer holds, is answered `Fenced`, landing nothing; and every
 *   write is answered exactly once (the test hook's `stored`), the one made again included.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Cause, Context, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { RunnerStorage, ShardId, ShardingConfig, SqlRunnerStorage } from "effect/cluster"
import { Actor, ShemProvider } from "shem"
import * as SqlClient from "effect/sql/SqlClient"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const HOLD = 3_000
const dir = tempDir(join(tmpdir(), "shem-cluster-storebusy-"))
let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})
/** What another process sees in `file`. */
const seen = (file: string, id: string) => { const db = new DatabaseSync(file); try { return (db.prepare("select snapshot from shem_actors where id = ?").get(id) as { snapshot?: string } | undefined)?.snapshot } finally { db.close() } }
/**
 * Another process holding `file`'s write lock for `ms` (`then`: SQL it runs in its transaction before it commits),
 * ended before the check's folder goes; once it says it holds the lock. Done once it has committed and exited.
 */
const holder = (file: string, ms: number, then = "") => Effect.gen(function* () {
  const other = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 5000")
    db.exec("begin immediate"); console.log("held")
    setTimeout(() => { ${then ? `db.exec(${JSON.stringify(then)}); ` : ""}db.exec("commit"); db.close(); process.exit(0) }, ${ms})`], { stdio: ["ignore", "pipe", "inherit"] })),
  (p) => Effect.callback<void>((resume) => {
    if (p.exitCode !== null || p.signalCode !== null) return resume(Effect.void)
    p.once("exit", () => resume(Effect.void)); p.kill("SIGKILL")
  }))
  yield* Effect.callback<void>((resume) => { other.stdout!.once("data", () => resume(Effect.void)) })
  return Effect.callback<void>((resume) => { if (other.exitCode !== null) return resume(Effect.void); other.once("exit", () => resume(Effect.void)) })
})
/** The event loop's longest gap between ticks of a 10 ms interval, from now until `stop`. */
const ticking = () => {
  let last = performance.now(), gap = 0
  const t = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 10)
  return { stop: () => { clearInterval(t); return Math.max(gap, performance.now() - last) } }
}
const storeOn = (file: string) => Effect.map(Layer.build(ShemCluster.sqliteStore(file)), (ctx) => Context.get(ctx, ShemProvider.Store))

const sb1 = check("SB-1 store writes behind another process's lock wait in order, the event loop ticking, and land once it is let go", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb1.db")
  // (the file's connection, as the provider opens it: its `opened` hook)
  const hooks = globalThis as { [k: symbol]: unknown }
  let db: { readonly pending: boolean } | undefined
  hooks[Symbol.for("shem/cluster/testing")] = { opened: (_: string, c: { readonly pending: boolean }) => { db = c } }
  yield* Effect.addFinalizer(() => Effect.sync(() => { delete hooks[Symbol.for("shem/cluster/testing")] }))
  const store = yield* storeOn(file)
  yield* store.save("sb1/b", "gone")
  const released = yield* holder(file, HOLD)
  const loop = ticking()
  const t = performance.now()
  const writes = [store.save("sb1/a", "1"), store.save("sb1/a", "2"), store.remove!("sb1/b"), store.save("sb1/c", "3")].map((w) => Effect.runFork(w))
  assert.ok(writes.every((f) => f.pollUnsafe() === undefined), "a write behind another process's lock completed at once")
  // (the store reads its own writes meanwhile)
  assert.equal(store.load("sb1/a"), "2")
  assert.equal(store.load("sb1/b"), undefined)
  assert.deepEqual([...store.ids!()].filter((k) => k.startsWith("sb1/")).sort(), ["sb1/a", "sb1/c"])
  assert.equal(seen(file, "sb1/a"), undefined, "the control: nothing landed while the lock was held")
  const exits = yield* Fiber.awaitAll(writes)
  const waited = performance.now() - t
  const gap = loop.stop()
  yield* released
  assert.ok(exits.every(Exit.isSuccess), `a write failed: ${exits.map(String).join("; ")}`)
  assert.ok(waited >= HOLD / 2, `the control: the writes waited only ${Math.round(waited)} ms for the lock`)
  assert.ok(gap < HOLD / 2, `the event loop stopped for ${Math.round(gap)} ms while the writes waited`)
  assert.deepEqual([seen(file, "sb1/a"), seen(file, "sb1/b"), seen(file, "sb1/c")], ["2", undefined, "3"])
  // (and with the lock let go, a write's commit is asked at once, on the connection's thread, and the write answered
  // once it lands)
  const d = Effect.runFork(store.save("sb1/d", "4"))
  assert.ok(db?.pending === true, "with the lock let go, a write's commit was not asked at once")
  assert.equal(d.pollUnsafe(), undefined, "a write was answered before its commit landed")
  assert.ok(Exit.isSuccess(yield* Fiber.await(d)))
  assert.equal(seen(file, "sb1/d"), "4", "a write was answered, and is not on the file")
})))

const sb2 = check("SB-2 a fenced write that waited behind another process's lock is refused if the shard's generation moved on meanwhile", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb2.db")
  const store = yield* storeOn(file)
  const fencing = (store as unknown as { readonly [k: symbol]: { readonly store: (entity: string, shard: string, token: number, runner: string) => ShemProvider.Store["Service"] } })[Symbol.for("shem/cluster/fence")]!
  { const db = new DatabaseSync(file); db.exec("insert into shem_fence (shard, taker, gen) values ('s1', 'r', 1)"); db.close() }
  const fenced = fencing.store("sb2/e", "s1", 1, "sb2:0")
  // (the control: with the generation its own, the write lands, answered once its commit has, decision 768)
  assert.ok(Exit.isSuccess(yield* Effect.exit(fenced.save("sb2/x", "1"))))
  // (the other process moves the generation on before it lets the lock go: the write waiting behind it is refused)
  const released = yield* holder(file, HOLD, "update shem_fence set gen = 2 where shard = 's1'")
  const loop = ticking()
  const w = Effect.runFork(fenced.save("sb2/x", "2"))
  assert.equal(w.pollUnsafe(), undefined, "the control: the write waits behind the lock")
  const exit = yield* Fiber.await(w)
  const gap = loop.stop()
  yield* released
  assert.ok(Exit.isFailure(exit) && Cause.squash(exit.cause) instanceof ShemCluster.Fenced, `the write ended ${String(exit)}, not refused as fenced`)
  assert.equal(seen(file, "sb2/x"), "1", "a fenced write landed")
  assert.equal(store.load("sb2/x"), "1", "the store reads a refused write")
  assert.ok(gap < HOLD / 2, `the event loop stopped for ${Math.round(gap)} ms while the write waited`)
})))

const LEASE = 6_000
type FencingOf = { readonly take: (shard: string, runner: string, dead: boolean) => Effect.Effect<number | undefined>; readonly store: (entity: string, shard: string, token: number, runner: string) => ShemProvider.Store["Service"] }
const sb4 = check("SB-4 a fenced write behind another process's lock held past the lease fails Fenced within the lease, and a write of no shard Stalled at the lease, landing nothing", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb4.db")
  const R = "localhost:1"
  const sharding = { ...ShemCluster.shardingDefaults, shardLockExpiration: `${LEASE / 1000} seconds`, shardLockRefreshInterval: "1 second" } as never
  // (a runner's lease keeping on the file, as `runner()` builds it, and the file's store)
  const ctx = yield* Layer.build(ShemCluster.leasedForTesting(R, LEASE, 1000).pipe(
    Layer.provideMerge(Layer.orDie(SqlRunnerStorage.layer)),
    Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(sharding))),
    Layer.provideMerge(ShemCluster.sqliteClient(file)),
    Layer.provideMerge(ShemCluster.sqliteStore(file))) as unknown as Layer.Layer<RunnerStorage.RunnerStorage | ShemProvider.Store>)
  const rs = Context.get(ctx, RunnerStorage.RunnerStorage)
  const store = Context.get(ctx, ShemProvider.Store)
  const fencing = (store as unknown as { readonly [k: symbol]: FencingOf })[Symbol.for("shem/cluster/fence")]!
  assert.deepEqual((yield* rs.acquire({ host: "localhost", port: 1 } as never, [ShardId.make("default", 1)])).map(String), ["default:1"])
  const gen = yield* fencing.take("default:1", R, false)
  assert.ok(typeof gen === "number" && gen > 0)
  const fenced = fencing.store("sb4/e", "default:1", gen, R)
  // (the control: with the shard held, the write lands, answered once its commit has, decision 768)
  assert.ok(Exit.isSuccess(yield* Effect.exit(fenced.save("sb4/x", "1"))))
  const released = yield* holder(file, LEASE + 3_000)
  const held = performance.now()
  const loop = ticking()
  // (a write of no shard first, so the fenced writes wait behind it, never tried while the lock is held)
  const plain = Effect.runFork(store.save("sb4/plain", "p"))
  const writes = [fenced.save("sb4/x", "2"), fenced.remove!("sb4/x"), fenced.save("sb4/y", "3")].map((w) => Effect.runFork(w))
  assert.equal(store.load("sb4/x"), undefined, "the control: the store reads its waiting writes")
  const exits = yield* Fiber.awaitAll(writes)
  const refusedAt = performance.now() - held
  assert.equal(plain.pollUnsafe(), undefined, "the control: the lock was still held when the fenced writes were refused")
  for (const exit of exits) assert.ok(Exit.isFailure(exit) && Cause.squash(exit.cause) instanceof ShemCluster.Fenced, `a write waiting past the lease ended ${String(exit)}, not refused as fenced`)
  assert.ok(refusedAt <= LEASE + 50, `the fenced writes were refused ${Math.round(refusedAt)} ms after the lock was taken, past the lease and one back-off`)
  // (the store reads what it holds again: the refused writes are gone from what it will hold)
  assert.equal(store.load("sb4/x"), "1")
  assert.equal(store.load("sb4/y"), undefined)
  assert.equal(store.load("sb4/plain"), "p", "the control: the write of no shard still waits")
  // (the write of no shard, the lock still held, waits a lease and no longer: refused, typed)
  const stalled = yield* Fiber.await(plain)
  const stalledAt = performance.now() - held
  assert.ok(Exit.isFailure(stalled) && Cause.squash(stalled.cause) instanceof ShemCluster.Stalled, `a write of no shard waiting past the lease ended ${String(stalled)}, not refused as stalled`)
  assert.ok(stalledAt >= LEASE - 50 && stalledAt <= LEASE + 100, `the write of no shard was refused ${Math.round(stalledAt)} ms after the lock was taken, not at the lease (${LEASE} ms)`)
  assert.equal(store.load("sb4/plain"), undefined, "the store reads a refused write")
  const gap = loop.stop()
  yield* released
  assert.deepEqual([seen(file, "sb4/x"), seen(file, "sb4/y"), seen(file, "sb4/plain")], ["1", undefined, undefined], "a refused write landed")
  assert.ok(gap < 1_000, `the event loop stopped for ${Math.round(gap)} ms while the writes waited`)
})))

const Echo = Actor.define("sbecho", { make: { k: Schema.String }, methods: { add: { argument: { n: Schema.Number }, result: Schema.Number } } })
const echo = Actor.implement(Echo)({
  state: Schema.Number, methods: { add: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }) },
  on: { start: () => ({ state: 0 }) }
})
const base = await portBlock(4)
const sb3 = check("SB-3 a call made while another process holds the file's lock answers its real result, the event loop ticking meanwhile", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb3.db")
  const ctx = yield* Layer.build(ShemCluster.host({ actors: [echo], sqlite: file, runner: { port: base } }) as unknown as Layer.Layer<never>)
  const run = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<A, unknown>
  const c = Actor.client(Echo)({ k: "one" })
  assert.equal(yield* run(c.add({ n: 1 })), 1)
  const released = yield* holder(file, HOLD)
  const loop = ticking()
  const t = performance.now()
  const exit = yield* Effect.exit(run(c.add({ n: 2 })))
  const waited = performance.now() - t
  const gap = loop.stop()
  yield* released
  assert.ok(Exit.isSuccess(exit), `the call ended ${String(exit)}`)
  assert.equal(exit.value, 3)
  assert.ok(waited >= HOLD / 2, `the control: the call did not wait for the lock (${Math.round(waited)} ms)`)
  assert.ok(gap < HOLD / 2, `the event loop stopped for ${Math.round(gap)} ms while the call waited`)
  assert.equal(yield* run(c.add({ n: 4 })), 7)
})))

const sb5 = check("SB-5 the message storage's collector never waits for another process's lock, the event loop ticking, and collects once it is let go", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb5.db")
  // (the two tables it sweeps, as Effect Cluster's message storage makes them, with one message processed long ago)
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table cluster_messages (id integer primary key, processed integer not null)"); db.exec("create table cluster_replies (id integer primary key, request_id integer not null)"); db.exec("insert into cluster_messages (id, processed) values (1, 1), (2, 0)"); db.exec("insert into cluster_replies (id, request_id) values (10, 1)"); db.close() }
  const count = () => { const db = new DatabaseSync(file); try { return (db.prepare("select count(*) as n from cluster_messages").get() as { n: number }).n } finally { db.close() } }
  const released = yield* holder(file, HOLD)
  const loop = ticking()
  // (a retention of 400 ms: a sweep every 100 ms, each behind the lock)
  yield* Layer.build(ShemCluster.collectorForTesting(file, 400))
  yield* Effect.sleep(HOLD / 2)
  const gap = loop.stop()
  assert.ok(gap < HOLD / 2, `the event loop stopped for ${Math.round(gap)} ms while the collector's sweeps met the lock`)
  assert.equal(count(), 2, "the control: nothing was collected while the lock was held")
  yield* released
  // (once the lock is let go, a sweep collects the message processed long ago, and keeps the one not processed)
  let n = count()
  for (let i = 0; i < 50 && n !== 1; i++) { yield* Effect.sleep(100); n = count() }
  assert.equal(n, 1, "the collector did not collect once the lock was let go")
})))

/** The commits in `file`'s write-ahead log (its valid frames that end a transaction: SQLite's WAL format). */
const commits = (file: string) => {
  let wal: Buffer
  try { wal = readFileSync(`${file}-wal`) } catch { return 0 }
  if (wal.length < 32) return 0
  const page = wal.readUInt32BE(8), salt1 = wal.readUInt32BE(16), salt2 = wal.readUInt32BE(20)
  let n = 0
  for (let at = 32; at + 24 + page <= wal.length; at += 24 + page) {
    if (wal.readUInt32BE(at + 8) !== salt1 || wal.readUInt32BE(at + 12) !== salt2) break
    if (wal.readUInt32BE(at + 4) !== 0) n++
  }
  return n
}
const sb6 = check("SB-6 store writes that waited together behind another process's lock are made in one commit once it is let go, in order, a fenced write refused alone", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb6.db")
  const store = yield* storeOn(file)
  const fencing = (store as unknown as { readonly [k: symbol]: { readonly store: (entity: string, shard: string, token: number, runner: string) => ShemProvider.Store["Service"] } })[Symbol.for("shem/cluster/fence")]!
  { const db = new DatabaseSync(file); db.exec("insert into shem_fence (shard, taker, gen) values ('s1', 'r', 2)"); db.close() }
  yield* store.save("sb6/gone", "x")
  const released = yield* holder(file, 1000)
  const before = commits(file)
  // (twenty writes, one key written twice, a remove, and a fenced write under a generation moved on: refused)
  const writes = [
    ...Array.from({ length: 20 }, (_, i) => store.save(`sb6/${i}`, String(i))),
    store.save("sb6/0", "again"), store.remove!("sb6/gone"),
    fencing.store("sb6/e", "s1", 1, "sb6:0").save("sb6/fenced", "no"),
    store.save("sb6/last", "after")
  ].map((w) => Effect.runFork(w))
  assert.ok(writes.every((f) => f.pollUnsafe() === undefined), "the control: a write behind another process's lock completed at once")
  const exits = yield* Fiber.awaitAll(writes)
  yield* released
  const made = commits(file) - before
  const refusedAlone = exits.slice(0, 22).every(Exit.isSuccess) && Exit.isFailure(exits[22]!) && Cause.squash(exits[22]!.cause) instanceof ShemCluster.Fenced && Exit.isSuccess(exits[23]!)
  assert.ok(refusedAlone, `outcomes: ${exits.map((e) => Exit.isSuccess(e) ? "ok" : String(Cause.squash(e.cause))).join(", ")}`)
  assert.deepEqual([seen(file, "sb6/0"), seen(file, "sb6/19"), seen(file, "sb6/gone"), seen(file, "sb6/fenced"), seen(file, "sb6/last")], ["again", "19", undefined, undefined, "after"])
  // (the other process's transaction writes nothing: no frame of its own)
  assert.equal(made, 1, `24 writes that waited together were made in ${made} commit(s), not one`)
})))

const sb8 = check("SB-8 swaps that waited behind another process's lock are made in the same commit as the writes beside them, in order, each compared after those before it; a read meanwhile never sees a swap's value before it is chosen", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb8.db")
  const store = yield* storeOn(file)
  const swap = store.swap!
  yield* store.save("sb8/a", "1")
  const released = yield* holder(file, 1000)
  const before = commits(file)
  const writes = [
    store.save("sb8/b", "x"),
    swap("sb8/a", "1", "2"), swap("sb8/a", "1", "3"), swap("sb8/n", undefined, "new"), swap("sb8/b", undefined, "y"),
    store.save("sb8/last", "z")
  ].map((w) => Effect.runFork(w as Effect.Effect<unknown, unknown>))
  assert.ok(writes.every((f) => f.pollUnsafe() === undefined), "the control: a write behind another process's lock completed at once")
  // (meanwhile: a swapped entry as it was; a plain write's value, as the store reads its own writes)
  assert.deepEqual([store.load("sb8/a"), store.load("sb8/n"), store.load("sb8/b")], ["1", undefined, "x"])
  const exits = yield* Fiber.awaitAll(writes)
  yield* released
  const made = commits(file) - before
  assert.deepEqual(exits.map((e) => Exit.isSuccess(e) ? e.value ?? "ok" : String(Cause.squash(e.cause))), ["ok", true, false, true, false, "ok"])
  assert.deepEqual([seen(file, "sb8/a"), seen(file, "sb8/n"), seen(file, "sb8/b"), seen(file, "sb8/last")], ["2", "new", "x", "z"])
  assert.deepEqual([store.load("sb8/a"), store.load("sb8/n")], ["2", "new"])
  assert.equal(made, 1, `6 writes that waited together were made in ${made} commit(s), not one`)
})))

const sb7 = check("SB-7 a store write made while another fiber's SQL transaction is open is answered only once that commits, or once made again after it rolls back", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb7.db")
  const ctx = yield* Layer.build(Layer.merge(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file))) as Effect.Effect<Context.Context<SqlClient.SqlClient | ShemProvider.Store>>
  const sql = Context.get(ctx, SqlClient.SqlClient), store = Context.get(ctx, ShemProvider.Store)
  yield* sql.unsafe("create table t (k integer primary key)")
  yield* store.save("sb7/warm", "x")
  // (a transaction held open 300 ms, committed or failed; meanwhile another fiber saves to the store)
  const around = (id: string, fails: boolean) => Effect.gen(function* () {
    const t = yield* Effect.forkScoped(Effect.exit(sql.withTransaction(Effect.andThen(sql.unsafe("insert into t (k) values (null)"), Effect.andThen(Effect.sleep("300 millis"), fails ? Effect.fail("refused") : Effect.void)))))
    yield* Effect.sleep("50 millis")
    const asked = performance.now()
    yield* store.save(id, "made")
    const waited = performance.now() - asked
    const landed = seen(file, id)
    yield* Fiber.join(t)
    assert.equal(landed, "made", `the write in a transaction that ${fails ? "rolled back" : "committed"} was answered ${Math.round(waited)} ms after it was asked, before it was durable`)
    assert.ok(waited >= 150, `the write was answered after ${Math.round(waited)} ms, not once the transaction ended`)
  })
  yield* around("sb7/committed", false)
  yield* around("sb7/rolled", true)
  assert.equal(store.load("sb7/rolled"), "made", "the control: the store reads its write")
})))

const sb9 = check("SB-9 a store built while another process holds the file's lock past the busy timeout waits for it, the event loop ticking, and makes its tables once it is let go", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb9.db")
  // (the file as a first runner leaves it: in WAL mode, the store's tables not made yet)
  const first = new DatabaseSync(file); first.exec("pragma journal_mode = wal"); first.close()
  const hold = ShemCluster.busyTimeoutForTesting + 2_000
  const released = yield* holder(file, hold)
  const loop = ticking()
  const t = performance.now()
  const store = yield* storeOn(file)
  const waited = performance.now() - t
  const gap = loop.stop()
  yield* released
  assert.ok(waited >= hold / 2, `the control: the store was built in ${Math.round(waited)} ms, not waiting for the lock`)
  assert.ok(gap < hold / 2, `the event loop stopped for ${Math.round(gap)} ms while the store waited`)
  yield* store.save("sb9/a", "1")
  assert.equal(seen(file, "sb9/a"), "1")
})))

const sb10 = check("SB-10 in the SQL client's transactions, a fiber's own write is answered before its commit, a write made again after a rollback and refused there is answered Fenced, and each write is answered once", Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "sb10.db")
  const answers = new Map<string, number>()
  const hooks = globalThis as { [k: symbol]: unknown }
  hooks[Symbol.for("shem/cluster/testing")] = { stored: (entry: string) => { answers.set(entry, (answers.get(entry) ?? 0) + 1) } }
  yield* Effect.addFinalizer(() => Effect.sync(() => { delete hooks[Symbol.for("shem/cluster/testing")] }))
  const ctx = yield* Layer.build(Layer.merge(ShemCluster.sqliteClient(file), ShemCluster.sqliteStore(file))) as Effect.Effect<Context.Context<SqlClient.SqlClient | ShemProvider.Store>>
  const sql = Context.get(ctx, SqlClient.SqlClient), store = Context.get(ctx, ShemProvider.Store)
  yield* sql.unsafe("create table t (k integer primary key)")
  // (own: answered inside its transaction, which another process cannot read yet)
  let unseen: string | undefined = "unread"
  yield* sql.withTransaction(Effect.gen(function* () {
    yield* sql.unsafe("insert into t (k) values (null)")
    yield* store.save("sb10/own", "1")
    unseen = seen(file, "sb10/own")
    yield* Effect.sleep("100 millis")
  }))
  assert.equal(unseen, undefined, `the fiber's own write was answered only once another process could read it (${String(unseen)}), not inside its transaction`)
  assert.equal(seen(file, "sb10/own"), "1", "the fiber's own write did not land with its commit")
  // (fenced, made again: the generation 1 committed, moved to 2 only inside a transaction that rolls back; the fenced
  // write holds 2, so it is made inside it and refused once made again outside it)
  yield* sql.unsafe("insert into shem_fence (shard, taker, gen) values ('s1', 'r', 1)")
  const fencing = (store as unknown as { readonly [k: symbol]: { readonly store: (entity: string, shard: string, token: number, runner: string) => ShemProvider.Store["Service"] } })[Symbol.for("shem/cluster/fence")]!
  const fenced = fencing.store("sb10/e", "s1", 2, "sb10:0")
  const t = yield* Effect.forkScoped(Effect.exit(sql.withTransaction(Effect.andThen(sql.unsafe("update shem_fence set gen = 2 where shard = 's1'"), Effect.andThen(Effect.sleep("300 millis"), Effect.fail("refused"))))))
  yield* Effect.sleep("50 millis")
  const plain = yield* Effect.forkScoped(Effect.exit(store.save("sb10/remade", "2")))
  const exit = yield* Effect.exit(fenced.save("sb10/f", "x"))
  const plainExit = yield* Fiber.join(plain)
  yield* Fiber.join(t)
  assert.ok(Exit.isFailure(exit) && Cause.squash(exit.cause) instanceof ShemCluster.Fenced, `the write made again after the rollback ended ${String(exit)}, not refused as fenced`)
  assert.equal(seen(file, "sb10/f"), undefined, "the fenced write landed")
  assert.ok(Exit.isSuccess(plainExit), `the plain write made again ended ${String(plainExit)}`)
  assert.equal(seen(file, "sb10/remade"), "2", "the plain write made again did not land")
  // (once each)
  for (const e of ["sb10/own", "sb10/f", "sb10/remade"]) assert.equal(answers.get(e), 1, `${e} was answered ${answers.get(e) ?? 0} time(s), not once`)
})))

await Effect.runPromise(Effect.gen(function* () {
  yield* sb1
  yield* sb2
  yield* sb4
  yield* sb3
  yield* sb5
  yield* sb6
  yield* sb7
  yield* sb8
  yield* sb9
  yield* sb10
}))
if (failed) process.exit(1)
