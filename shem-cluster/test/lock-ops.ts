/**
 * The lease keeping's lock operations (`leased`, through `leasedForTesting`), each made in the background, in order,
 * with no deadline, and answered within a bound, on a file another process holds the write lock of:
 *
 * - LO1 an acquire that ends after its answer (nothing, within half the interval) is answered by the next, and the
 *   shard's fencing generation moves on at the activation that follows it exactly as after one answered in time;
 * - LO2 a shard released while its acquire is still in flight ends released (no lock row), whether or not a release
 *   made before the acquire was still waiting, and no acquire answers it after;
 * - LO3 a release whose delete fails (the file held past the busy timeout) is still answered, and its lock row, renewed
 *   by no refresh even one that asks for it, lets another runner take the shard within the lease;
 * - LO4 the liveness probe (a refresh of no shard) succeeds once a heartbeat has ended within the lease less 3 s,
 *   answered within half the interval; its first, before any answer was due, succeeds too (ticket 423, where it fails
 *   only once the bound has passed since the first ask: `ticket423.ts`);
 * - LO5 on a free file, where a statement ends as it is made, each operation is made again each time: refreshes keep a
 *   shard held past its lease, and releases delete their rows (one made once and then answered from, as a refresh
 *   finished before its fiber was kept was, let every shard lapse 12 s after it was taken);
 * - LO6 releases asked while an acquire is in flight, behind a release batch made before that acquire, join that batch:
 *   one delete for all of them (each acquire in flight once split them, so on a busy file, with acquires asked each
 *   second, releases went one delete per acquire, each a commit, behind the others);
 * - LO7 a refresh (and the liveness probe's heartbeat) never waits behind the work queued for the file's one
 *   connection, only behind what holds it: with 8 s of other transactions queued, each holding it 1 s, a shard
 *   refreshed each second stays held and the probe answers (each refresh queued behind them, a refresh behind the
 *   message storage's statements on a busy file kept no heartbeat for 22 s, ticket 27 under load);
 * - LO8 the connection is lent to urgent work while a transaction's BEGIN waits between tries for another process's
 *   lock, and never once the transaction is open, though it is held open across yields;
 * - LO9 urgent work never starves other work: beside urgent transactions queued without end, each holding the
 *   connection 100 ms, every other statement takes it after at most one of them (bound 1 s, ten of them; urgent work
 *   always first starved them for as long as it was queued);
 * - LO10 a statement interrupted between its tries (a timeout) lends the connection no more, and lets it go only once
 *   it has it back: no urgent work runs inside a transaction opened after it, and no other work takes the connection
 *   while urgent work lent it still uses it (interrupted in its pause, it left the connection lendable, and urgent work
 *   ran inside the next holder's transaction);
 * - LO11 a refresh, and the liveness probe, is answered at once from what this runner has confirmed: with the file held
 *   and the event loop stalled 1.5 s during it, it overruns no deadline that Effect Cluster's Sharding gives it (the
 *   refresh interval), whose overrun marks lock storage unhealthy and releases every shard (waited for half the
 *   interval, its own timer lost the race to Sharding's when the loop woke);
 * - LO12 and that answer is never late: after a refresh whose transaction stays open 1.5 s past its lock row's write
 *   (a slow commit), with the file then held so that no refresh can confirm the shard, refreshes made as Sharding makes
 *   them, stalls between, answer it held only before that write plus the lease less the 3 s margin (confirmed from
 *   its transaction's end, it was answered held up to 1.5 s late);
 * - LO13 an acquire that waited its turn behind a delete waiting for the file, past the lease less the margin, is
 *   answered with what it took (confirmed from when it was asked, it took the lock and was answered nothing: after a
 *   forced release under load, no runner held the shards for up to 55 s);
 * - LO14 a refresh that waited for the file past the lease less the margin since the last confirmation keeps the shard
 *   it renewed (confirmed from when it was asked, the shard was answered lost, though its lock was renewed);
 * - LO15 an activation on a shard its runner still holds, its generation not dead, takes the generation with no write:
 *   ten takes answer at once with the file held (each was a write transaction, made in Effect Cluster's message read
 *   loop as it built the entity, and on a busy file the loop polled once in 5 to 15 s);
 * - LO16 decision 428 still holds: a shard that moved to another runner and back (the old holder stalled past its
 *   lease, the other took it, then released it) is taken under a new generation, after the other's, not the one the
 *   old holder took before, and a write under that old one is refused;
 * - LO17 no take answers from the cache once the shard was released (the generation moves on) or once its lease lapsed
 *   here (the take writes again);
 * - LO18 a statement that lends the connection waits for another process's lock no longer than its own deadline
 *   (`BUSY_TIMEOUT` from its start): urgent work lent it late in its wait gives it back between its own tries (it kept
 *   the connection to its own deadline, and the lender waited 7.5 s; under load releases held it 31 and 40 s);
 * - LO19 an empty message read answers while a write waits for another process's lock: Effect Cluster's read, a write
 *   transaction, is made only once a plain read finds a message, and the plain read (a `SELECT` outside a transaction)
 *   is lent the connection while the write pauses between its tries; it reads only what is committed, never running
 *   inside a transaction open on the connection, and the store still reads its own waiting writes (the read waited
 *   behind the write, as Effect Cluster's message read loop waited behind the writes queued on a busy file);
 * - LO20 an acquire takes the fencing generation of each shard it takes in its own transaction, which commits anyway:
 *   the first activation's take then answers with no write (it was a commit of its own, 290 ms holding the file's
 *   write lock under load), the generation moved on after another runner's, and again after a release;
 * - LO21 a message read of the read loop that finds a message claims it ahead of the writes queued on the connection,
 *   each waiting for another process's lock: its claim commits after the write holding the connection, before the
 *   others (it waited behind all of them, and under load a read that found messages waited 12.3 s at the 90th
 *   percentile for the connection before its claim began);
 * - LO22 urgent work waiting for another process's lock lends the connection to plain reads between its tries, and
 *   to nothing else: an empty message read answers at once, and a write waits for the urgent work's end (the read
 *   waited for the whole lease transaction, and under load the read loop's plain read waited 1.1 s at the median).
 * - LO23 a runner's lease keeping has at most one refresh, one heartbeat and one acquire in flight (`single`, decision
 *   436): asked again and again while another process holds the file, a refresh and a heartbeat each make one
 *   statement for them all, and at most one more as the file is let go, and no two acquires overlap (ticket 113's law
 *   list: none checked it).
 * - LO24 a fenced write is judged against its own shard's lapse: with two shards taken together and one of them
 *   refreshed alone 1.5 s later, then no refresh, a write on the refreshed shard lands after the other has lapsed, and
 *   is refused once its own confirmation is past the lease less the margin, as is one on the other (ticket 123's LP1;
 *   lease-lapse's LL1 and LL2 read the runner-wide lapse line instead, and fail on main under load).
 * - LO25 a write waiting for the connection is overtaken by at most one read of each runner's read loop, then by none
 *   (ticket 179): urgent work and a runner's read loop each hold the connection 150 ms (past a group commit's span, `GROUP_SPAN`, so none joins another's) and ask again as they let it go,
 *   no other process on the file, and a write asks during one of the loop's reads. Counted in grants, not time: the
 *   loop's reads given the connection before the write, at most one (a read went ahead of every other waiter each time
 *   it asked, so the two took turns for ever, as Sharding's unregister waited behind them at a runner's close).
 *
 * The leases here: 6 s, at a 1 s interval. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Schedule, Scope } from "effect"
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { RunnerStorage, ShardId, ShardingConfig, SqlMessageStorage, SqlRunnerStorage } from "effect/cluster"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"
import { childWrites, written } from "./writes.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-lock-ops-"))
const LEASE = 6000, INTERVAL = 1000
const R = "localhost:1", R2 = "localhost:2"
const sharding = { ...ShemCluster.shardingDefaults, shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second" } as never

/** A runner's storage on `file` (as `runner()` builds it), and the file's store. */
const storage = (file: string, runner: string, scope: Scope.Scope, statement?: (sql: string) => void, beforeCommit?: () => void) => Effect.gen(function* () {
  // (the lease keeping's statements, each told to `statement`; `beforeCommit` run as each of its transactions ends,
  // before its commit)
  const told = Layer.effect(SqlClient.SqlClient, Effect.map(SqlClient.SqlClient, (client) => new Proxy(client, {
    get: (target, key) => {
      if (key === "unsafe") return (sql: string, params?: ReadonlyArray<unknown>) => { statement?.(sql); return target.unsafe(sql, params as never) }
      if (key === "withTransaction" && beforeCommit !== undefined) return <A, E, R>(effect: Effect.Effect<A, E, R>) => target.withTransaction(Effect.tap(effect, Effect.sync(beforeCommit)))
      const v = Reflect.get(target, key, target)
      return typeof v === "function" ? v.bind(target) : v
    }
  })))
  const layer = ShemCluster.leasedForTesting(runner, LEASE, INTERVAL).pipe(
    Layer.provide(told),
    Layer.provideMerge(Layer.orDie(SqlRunnerStorage.layer)),
    Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(sharding))),
    Layer.provideMerge(ShemCluster.sqliteClient(file)),
    Layer.provideMerge(ShemCluster.sqliteStore(file)))
  const ctx = yield* Layer.buildWithScope(layer as never, scope) as Effect.Effect<Context.Context<RunnerStorage.RunnerStorage | ShemProvider.Store>>
  const rs = Context.get(ctx, RunnerStorage.RunnerStorage)
  const store = Context.get(ctx, ShemProvider.Store) as unknown as { readonly [k: symbol]: { take: (shard: string, runner: string, dead: boolean) => Effect.Effect<number | undefined> } }
  const sql = Context.get(ctx as unknown as Context.Context<SqlClient.SqlClient>, SqlClient.SqlClient)
  return { rs, fence: store[Symbol.for("shem/cluster/fence")]!, sql, store: Context.get(ctx, ShemProvider.Store) }
})
/** Another process holding `file`'s write lock for `ms`, from once it said so. */
const holder = (file: string, ms: number) => Effect.gen(function* () {
  // (its lock taken once free, as the store's own writers wait for it, `childWrites`)
  const other = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, [...childWrites(`
    const db = writer(${JSON.stringify(file)})
    await whenFree(db, () => db.exec("begin immediate")); db.exec("create table if not exists held (x)"); console.log("held")
    setTimeout(() => { db.exec("commit"); db.close(); process.exit(0) }, ${ms})`)], { stdio: ["ignore", "pipe", "inherit"] })),
  (p) => Effect.callback<void>((resume) => {
    if (p.exitCode !== null || p.signalCode !== null) return resume(Effect.void)
    p.once("exit", () => resume(Effect.void)); p.kill("SIGKILL")
  }))
  yield* Effect.callback<void>((resume) => { other.stdout!.once("data", () => resume(Effect.void)) })
  return Effect.callback<void>((resume) => { if (other.exitCode !== null) return resume(Effect.void); other.once("exit", () => resume(Effect.void)) })
})
const read = <A>(file: string, f: (db: DatabaseSync) => A): A => { const db = new DatabaseSync(file); try { db.exec("pragma busy_timeout = 5000"); return f(db) } finally { db.close() } }
const lockOf = (file: string, shard: string) => read(file, (db) => (db.prepare("select address from cluster_locks where shard_id = ?").get(shard) as { address?: string } | undefined)?.address)
/** `shard`'s lock row: its holder and when it was taken or last renewed (`acquired_at`, SQLite's whole seconds, UTC,
 *  in ms); none if no row. */
const lockRowOf = (file: string, shard: string): { readonly address: string; readonly at: number } | undefined => read(file, (db) => {
  const r = db.prepare("select address, acquired_at from cluster_locks where shard_id = ?").get(shard) as { address: string; acquired_at: string } | undefined
  return r === undefined ? undefined : { address: r.address, at: Date.parse(`${r.acquired_at.replace(" ", "T")}Z`) }
})
const shard = (n: number) => ShardId.make("default", n)
const R_ADDRESS = { host: "localhost", port: 1 } as never
/** `rs` asked for `shards` (as `runner`, at `address`; R by default) until the runner holds each: an answer that took
 *  it, or its lock row. An acquire answers what its commit took within half an interval, the rest at the next acquire,
 *  as Effect Cluster asks each interval; one answer alone missed a commit a loaded process stretched past it (LO20's
 *  control, then LO3's, ticket 457). Each acquire waits on its own commit, no sleep between; the check's limit ends a
 *  wait that never succeeds. Answers the shards held. */
const heldByR = (rs: { readonly acquire: (address: never, shards: ReadonlyArray<ShardId.ShardId>) => Effect.Effect<ReadonlyArray<ShardId.ShardId>, unknown> }, file: string, shards: ReadonlyArray<ShardId.ShardId>, address: never = R_ADDRESS, runner: string = R) => Effect.gen(function* () {
  const got = new Set<string>()
  for (;;) {
    for (const s of yield* rs.acquire(address, shards)) got.add(String(s))
    for (const s of shards) if (lockOf(file, String(s)) === runner) got.add(String(s))
    if (shards.every((s) => got.has(String(s)))) return [...got].sort()
  }
})
const ms = <A, E>(e: Effect.Effect<A, E>) => Effect.gen(function* () { const t = performance.now(); const a = yield* e; return [performance.now() - t, a] as const })

let failed = false
// (`SHEM_LOCK_OPS_ONLY=<id>`: only the check of that id, as a mutant's run of one check asks, store-law-mutants.mjs)
const only = process.env.SHEM_LOCK_OPS_ONLY
const check = async (name: string, body: Effect.Effect<string | void, unknown, Scope.Scope>) => {
  if (only !== undefined && only !== "" && name.split(" ")[0] !== only) return
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(body, "90 seconds"))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}${exit.value ? ` (${exit.value})` : ""}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`) }
}

await check("LO1 an acquire that ends after its answer is answered by the next, and moves the shard's fencing generation on as one in time does", Effect.gen(function* () {
  const file = join(dir, "lo1.db")
  const { rs, fence } = yield* storage(file, R, yield* Effect.scope)
  // (both shards last taken by another runner, generation 4)
  yield* written(file, (db) => { db.exec("create table if not exists shem_fence (shard text primary key, taker text not null, gen integer not null)"); db.exec("insert or replace into shem_fence values ('default:1', 'other', 4), ('default:2', 'other', 4)") })
  // in time: the file free
  const [t1, a1] = yield* ms(rs.acquire({ host: "localhost", port: 1 } as never, [shard(1)]))
  assert.deepEqual(a1.map(String), ["default:1"], `the control: an acquire in time took ${a1.map(String)}`)
  assert.ok(t1 < INTERVAL / 2 + 300, `the control: answered in ${t1} ms`)
  const g1 = yield* fence.take("default:1", R, false)
  // late: the file held 1.5 s
  const freed = yield* holder(file, 1500)
  const [t2, a2] = yield* ms(rs.acquire({ host: "localhost", port: 1 } as never, [shard(2)]))
  assert.deepEqual(a2.map(String), [], "an acquire on a held file was answered with what it took, in time")
  assert.ok(t2 < INTERVAL / 2 + 300, `an acquire on a held file was answered in ${t2} ms, not within half the interval`)
  yield* freed
  yield* Effect.promise(async () => { const end = Date.now() + 10_000; while (lockOf(file, "default:2") !== R) { if (Date.now() > end) throw new Error("the late acquire never took the shard"); await new Promise((r) => setTimeout(r, 50)) } })
  const a3 = yield* rs.acquire({ host: "localhost", port: 1 } as never, [shard(2)])
  assert.ok(a3.map(String).includes("default:2"), `the next acquire did not answer what the late one took: ${a3.map(String)}`)
  const g2 = yield* fence.take("default:2", R, false)
  assert.deepEqual({ g1, g2 }, { g1: 5, g2: 5 }, "the generations taken after an acquire in time and a late one differ")
  return `in time ${Math.round(t1)} ms, late answered nothing in ${Math.round(t2)} ms; both generations 4 -> 5`
}))

await check("LO2 a shard released while its acquire is in flight ends released, and no acquire answers it after", Effect.gen(function* () {
  const file = join(dir, "lo2.db")
  const { rs } = yield* storage(file, R, yield* Effect.scope)
  const address = { host: "localhost", port: 1 } as never
  // (shard 9 taken in time, then released while the file is held: its delete waits, made before the acquire)
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(9)], address), ["default:9"], "the control: shard 9 not taken")
  const freed = yield* holder(file, 1500)
  yield* rs.release(address, shard(9))
  // the acquire of 3 and 4, in flight while the file is held, then 3 released
  assert.deepEqual((yield* rs.acquire(address, [shard(3), shard(4)])).map(String), [], "an acquire on a held file answered what it took in time")
  const [tr] = yield* ms(rs.release(address, shard(3)))
  assert.ok(tr < INTERVAL / 2 + 300, `a release on a held file was answered in ${tr} ms`)
  yield* freed
  yield* Effect.promise(async () => { const end = Date.now() + 10_000; while (lockOf(file, "default:4") !== R) { if (Date.now() > end) throw new Error("the acquire never took shard 4"); await new Promise((r) => setTimeout(r, 50)) } })
  yield* Effect.sleep("1 second")
  assert.equal(lockOf(file, "default:3"), undefined, "shard 3, released while its acquire was in flight, is still held")
  assert.equal(lockOf(file, "default:9"), undefined, "shard 9, released before the acquire, is still held")
  const next = (yield* rs.acquire(address, [])).map(String)
  assert.deepEqual(next, ["default:4"], `the next acquire answered ${next}, not shard 4 alone`)
}))

await check("LO3 a release whose delete fails is answered, and its row, renewed by no refresh, lets another runner take the shard within the lease", Effect.gen(function* () {
  const file = join(dir, "lo3.db")
  const scope = yield* Effect.scope
  const { rs } = yield* storage(file, R, scope)
  const address = { host: "localhost", port: 1 } as never
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(5)], address), ["default:5"], "the control: shard 5 not taken")
  // (its last renewal, as the lock row says: the lease runs from it, on the file's clock)
  const renewed = lockRowOf(file, "default:5")!.at
  // the file held past the busy timeout (5 s): the delete fails
  const freed = yield* holder(file, 6500)
  const [tr] = yield* ms(rs.release(address, shard(5)))
  assert.ok(tr < INTERVAL / 2 + 300, `a release on a held file was answered in ${tr} ms`)
  yield* freed
  assert.equal(lockOf(file, "default:5"), R, "the control: the delete did not fail (the row is gone)")
  // a refresh that asks for it anyway renews it not
  yield* rs.refresh(address, [shard(5)])
  // another runner takes it once its lease has lapsed, judged by the lock row and by each of its acquires' commits, not
  // by the wall clock between the check's reads (ticket 457: the lease plus a fixed 2 s missed at 8.2 s under a suite's
  // load, the file held 6.5 s and the other runner's commits late): every acquire of the other runner asked once the
  // lease had lapsed takes it as it commits (the provider's `acquired` hook, commits in the order the acquires were
  // asked), and no refresh renews its row meanwhile (a take before the lapse is not judged here: the file, held past
  // the busy timeout, is held past the lease too)
  const { rs: rs2 } = yield* storage(file, R2, scope)
  const address2 = { host: "localhost", port: 2 } as never
  // (SQLite's times are whole seconds: the row's time is at most 1 s before the renewal it records)
  const lapsed = renewed + LEASE + 1000
  const asks: Array<number> = []
  const commits: Array<{ readonly ask: number; readonly took: boolean; readonly at: number }> = []
  const hooks = globalThis as { [k: symbol]: unknown }
  const before = hooks[Symbol.for("shem/cluster/testing")]
  hooks[Symbol.for("shem/cluster/testing")] = { ...(before as object | undefined), acquired: (runner: string, took: ReadonlyArray<string>) => {
    if (runner === R2) commits.push({ ask: asks[commits.length] ?? Number.NaN, took: took.includes("default:5"), at: Date.now() })
  } }
  yield* Effect.addFinalizer(() => Effect.sync(() => { hooks[Symbol.for("shem/cluster/testing")] = before }))
  const missed = () => commits.find((c) => c.ask >= lapsed && !c.took)
  for (;;) {
    const row = lockRowOf(file, "default:5")
    if (row?.address === R && row.at !== renewed) assert.fail(`shard 5's lock, released, was renewed by a refresh: its row says ${new Date(row.at).toISOString()}, not ${new Date(renewed).toISOString()}`)
    const miss = missed()
    if (miss !== undefined) assert.fail(`another runner's acquire asked ${miss.ask - renewed} ms after shard 5's last renewal, past the lease, did not take it (held by ${row?.address ?? "nobody"})`)
    if (row?.address === R2) break
    asks.push(Date.now())
    yield* rs2.acquire(address2, [shard(5)])
  }
  const take = commits.find((c) => c.took)
  assert.ok(take !== undefined, `the control: shard 5's row is another runner's, but no acquire of its committed the take (${commits.length} commit(s))`)
  return `taken by another runner's acquire asked ${Math.round(take.ask - renewed)} ms after its last renewal, committed ${Math.round(take.at - renewed)} ms after; ${asks.filter((a) => a >= lapsed).length} acquire(s) asked past the lease`
}))

await check("LO4 the liveness probe succeeds once a heartbeat has ended, and its first, before any answer was due", Effect.gen(function* () {
  const file = join(dir, "lo4.db")
  const { rs } = yield* storage(file, R, yield* Effect.scope)
  const address = { host: "localhost", port: 1 } as never
  const freed = yield* holder(file, 1500)
  const [t1, e1] = yield* ms(Effect.exit(rs.refresh(address, [])))
  assert.ok(Exit.isSuccess(e1), `the first probe, before any answer was due, failed (ticket 423): ${Exit.isFailure(e1) ? String(e1.cause).split("\n")[0] : ""}`)
  assert.ok(t1 < INTERVAL / 2 + 300, `the probe was answered in ${t1} ms`)
  yield* freed
  yield* Effect.sleep("500 millis")
  const [t2, e2] = yield* ms(Effect.exit(rs.refresh(address, [])))
  assert.ok(Exit.isSuccess(e2), `the probe failed after a heartbeat ended: ${Exit.isFailure(e2) ? String(e2.cause).split("\n")[0] : ""}`)
  assert.ok(t2 < INTERVAL / 2 + 300, `the probe was answered in ${t2} ms`)
}))

await check("LO5 on a free file, where a statement ends as it is made, refreshes go on renewing: a shard refreshed each second stays held past its lease", Effect.gen(function* () {
  const file = join(dir, "lo5.db")
  const { rs } = yield* storage(file, R, yield* Effect.scope)
  const address = { host: "localhost", port: 1 } as never
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(7)], address), ["default:7"], "the control: shard 7 not taken")
  // (each second for twice the lease: a refresh that never ran again would let it lapse at the lease less 3 s, 3 s)
  for (let i = 0; i < (2 * LEASE) / INTERVAL; i++) {
    const held = (yield* rs.refresh(address, [shard(7)])).map(String)
    assert.deepEqual(held, ["default:7"], `shard 7 answered gone ${i + 1} s after it was taken, refreshed each second`)
    yield* Effect.sleep(INTERVAL)
  }
  // and the probe, and releases, the same: each made again, not answered from the first
  for (let i = 0; i < 3; i++) assert.ok(Exit.isSuccess(yield* Effect.exit(rs.refresh(address, []))), "a probe on a free file failed")
  yield* rs.release(address, shard(7))
  assert.equal(lockOf(file, "default:7"), undefined, "a release on a free file left its row")
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(7)], address), ["default:7"], "shard 7 not taken again")
  yield* rs.release(address, shard(7))
  assert.equal(lockOf(file, "default:7"), undefined, "a second release on a free file left its row")
}))

await check("LO6 releases asked while an acquire is in flight join the batch made before it: one delete for them all", Effect.gen(function* () {
  const file = join(dir, "lo6.db")
  // (the deletes of shards 1 to 5: shard 6's, the one in flight first, apart)
  let deletes = 0
  const { rs } = yield* storage(file, R, yield* Effect.scope, (sql) => { if (sql.startsWith("delete from cluster_locks") && sql.includes("'default:1'")) deletes++ })
  const address = { host: "localhost", port: 1 } as never
  const shards = [1, 2, 3, 4, 5, 6].map(shard)
  assert.deepEqual(yield* heldByR(rs as never, file, shards, address), shards.map(String).sort(), "the control: shards 1 to 6 not taken")
  // the file held: a release in flight (shard 6's), a release behind it (its batch made), an acquire behind that, then
  // four more (a release, not a refresh, in flight first: a refresh runs ahead of the lock operations, LO7)
  const freed = yield* holder(file, 4000)
  yield* rs.release(address, shard(6))
  yield* rs.release(address, shard(1))
  yield* rs.acquire(address, [shard(9)])
  for (const n of [2, 3, 4, 5]) yield* rs.release(address, shard(n))
  yield* freed
  yield* Effect.promise(async () => { const end = Date.now() + 10_000; while (lockOf(file, "default:9") !== R || [1, 2, 3, 4, 5].some((n) => lockOf(file, `default:${n}`) !== undefined)) { if (Date.now() > end) throw new Error("the releases or the acquire never ended"); await new Promise((r) => setTimeout(r, 50)) } })
  yield* Effect.sleep("500 millis")
  assert.equal(deletes, 1, `five releases behind one acquire made ${deletes} deletes, not one`)
  for (const n of [1, 2, 3, 4, 5]) assert.equal(lockOf(file, `default:${n}`), undefined, `shard ${n}, released, is still held`)
  return "five releases, one delete"
}))

await check("LO7 a refresh never waits behind the work queued for the file's connection: a shard stays held, and the probe answers, while 8 s of other transactions wait", Effect.gen(function* () {
  const file = join(dir, "lo7.db")
  const { rs, sql } = yield* storage(file, R, yield* Effect.scope)
  const address = { host: "localhost", port: 1 } as never
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(8)], address), ["default:8"], "the control: shard 8 not taken")
  // (a heartbeat on the free file first, as a runner's registration writes one: the probe is answered at once, from
  // the heartbeats that have ended)
  assert.ok(Exit.isSuccess(yield* Effect.exit(rs.refresh(address, []))), "the control: the probe failed on the free file")
  // (eight transactions of the runner's other work, each holding the connection 1 s, queued at once: 8 s of it, as
  // the message storage's statements queue on a busy file)
  const WORK = 8
  let ended = 0
  for (let i = 0; i < WORK; i++) yield* Effect.forkScoped(Effect.ensuring(sql.withTransaction(Effect.andThen(sql.unsafe("select 1"), Effect.sleep("1 second"))), Effect.sync(() => { ended++ })))
  yield* Effect.yieldNow
  // (each second meanwhile, a refresh, as Effect Cluster makes one: the confirmation of the acquire lapses after 3 s,
  // the lease less its margin, so a refresh that waits behind the queue answers the shard gone; one waiting behind the
  // transaction holding the connection only, at most 1 s, keeps it)
  const t = performance.now()
  const heard: Array<string> = []
  while (ended < WORK - 1) {
    const held = (yield* rs.refresh(address, [shard(8)])).map(String)
    const probe = yield* Effect.exit(rs.refresh(address, []))
    const at = Math.round(performance.now() - t)
    heard.push(`${at} ms: ${held.length > 0 ? "held" : "gone"}${Exit.isSuccess(probe) ? "" : ", probe failed"}`)
    assert.deepEqual(held, ["default:8"], `shard 8 answered gone ${at} ms into the queued work, its refreshes waiting behind it (${heard.join("; ")})`)
    assert.ok(Exit.isSuccess(probe), `the liveness probe failed ${at} ms into the queued work (${heard.join("; ")})`)
    yield* Effect.sleep(INTERVAL)
  }
  assert.ok(performance.now() - t >= 5000, `the control: the queued work ended within ${Math.round(performance.now() - t)} ms`)
  return `${heard.length} refreshes over ${Math.round(performance.now() - t)} ms of queued work, each held`
}))

await check("LO8 the connection is lent to urgent work only between a statement's tries, never inside a transaction open on it", Effect.gen(function* () {
  const file = join(dir, "lo8.db")
  const { sql } = yield* storage(file, R, yield* Effect.scope)
  // (another process holds the lock 1.5 s: a transaction's BEGIN IMMEDIATE waits, trying again, holding the connection)
  const freed = yield* holder(file, 1500)
  let phase: "waiting" | "inside" | "done" = "waiting"
  const tx = yield* Effect.forkScoped(sql.withTransaction(Effect.gen(function* () {
    phase = "inside"
    yield* sql.unsafe("select 1")
    // (held open across yields, as Effect Cluster's transactions are)
    yield* Effect.sleep("1 second")
    yield* sql.unsafe("select 1")
    phase = "done"
  })))
  yield* Effect.yieldNow
  // (urgent statements every 50 ms meanwhile, each noting the transaction's phase once its statement ran)
  const seen: Array<string> = []
  const end = performance.now() + 3500
  while (performance.now() < end) {
    yield* Effect.forkScoped(ShemCluster.urgentForTesting(Effect.andThen(sql.unsafe("select 1"), Effect.sync(() => { seen.push(phase) }))))
    yield* Effect.sleep("50 millis")
  }
  yield* freed
  yield* Fiber.join(tx)
  const count = (p: string) => seen.filter((s) => s === p).length
  assert.equal(count("inside"), 0, `${count("inside")} urgent statement(s) ran inside the open transaction (${seen.join(" ")})`)
  assert.ok(count("waiting") > 0, `the control: no urgent statement ran while the transaction's BEGIN waited between tries (the connection never lent): ${seen.join(" ")}`)
  assert.ok(count("done") > 0, `the control: no urgent statement ran after the transaction (${seen.join(" ")})`)
  return `${count("waiting")} lent while its BEGIN waited, none inside it, ${count("done")} after`
}))

await check("LO9 urgent work never starves other work: with urgent transactions queued without end, other statements still each take the connection after at most one", Effect.gen(function* () {
  const file = join(dir, "lo9.db")
  const { sql } = yield* storage(file, R, yield* Effect.scope)
  // (eight urgent loops, each a transaction holding the connection 100 ms, again and again: always one waiting)
  let stop = false
  let urgents = 0
  const loop: Effect.Effect<void, unknown> = Effect.suspend(() => stop ? Effect.void : Effect.andThen(ShemCluster.urgentForTesting(sql.withTransaction(Effect.andThen(sql.unsafe("select 1"), Effect.sleep("100 millis")))), Effect.sync(() => { urgents++ })).pipe(Effect.andThen(loop)))
  for (let i = 0; i < 8; i++) yield* Effect.forkScoped(loop)
  yield* Effect.sleep("300 millis")
  // (five other statements, one after another: each waits for the urgent transaction holding the connection, at most)
  const t = performance.now()
  const took: Array<number> = []
  for (let i = 0; i < 5; i++) {
    const s = performance.now()
    yield* sql.unsafe("select 1")
    took.push(Math.round(performance.now() - s))
  }
  const all = Math.round(performance.now() - t)
  stop = true
  assert.ok(urgents > 0, "the control: no urgent transaction ran")
  for (const ms of took) assert.ok(ms < 1000, `a statement waited ${ms} ms behind urgent work queued without end (${took.join(", ")} ms)`)
  return `five statements in ${all} ms (${took.join(", ")} ms each) beside urgent transactions queued without end`
}))

await check("LO10 a statement interrupted between its tries lends the connection no more: urgent work runs inside no transaction opened after it", Effect.gen(function* () {
  const file = join(dir, "lo10.db")
  const { sql } = yield* storage(file, R, yield* Effect.scope)
  yield* written(file, (db) => db.exec("create table if not exists lo10 (x)"))
  // (another process holds the lock 600 ms: a write waits, trying again, and is interrupted in a pause, as a timeout does)
  const freed = yield* holder(file, 600)
  const write = yield* Effect.forkScoped(sql.unsafe("insert into lo10 values (1)"))
  yield* Effect.sleep("300 millis")
  yield* Fiber.interrupt(write)
  yield* freed
  // (a transaction then, on the free file: its BEGIN takes the lock at once, no pause; held open across a yield)
  let phase: "before" | "inside" | "done" = "before"
  const tx = yield* Effect.forkScoped(sql.withTransaction(Effect.gen(function* () {
    phase = "inside"
    yield* sql.unsafe("insert into lo10 values (2)")
    yield* Effect.sleep("500 millis")
    phase = "done"
  })))
  yield* Effect.sleep("100 millis")
  const seen: Array<string> = []
  for (let i = 0; i < 5; i++) {
    yield* Effect.forkScoped(ShemCluster.urgentForTesting(Effect.andThen(sql.unsafe("select 1"), Effect.sync(() => { seen.push(phase) }))))
    yield* Effect.sleep("50 millis")
  }
  yield* Fiber.join(tx)
  yield* Effect.sleep("100 millis")
  const inside = seen.filter((s) => s === "inside").length
  assert.ok(seen.length > 0, "the control: no urgent statement ran")
  assert.equal(inside, 0, `${inside} urgent statement(s) ran inside the transaction opened after the interrupted statement (${seen.join(" ")})`)
  // (interrupted while the connection is lent: an urgent transaction, lent it, waits between its BEGIN's tries; the
  // statement that lent it is interrupted then; other work waiting takes the connection only once it is given back)
  const freed2 = yield* holder(file, 700)
  let urgent: "waiting" | "inside" | "done" = "waiting"
  const write2 = yield* Effect.forkScoped(sql.unsafe("insert into lo10 values (3)"))
  yield* Effect.sleep("50 millis")
  const borrower = yield* Effect.forkScoped(ShemCluster.urgentForTesting(sql.withTransaction(Effect.gen(function* () {
    urgent = "inside"
    yield* sql.unsafe("insert into lo10 values (4)")
    yield* Effect.sleep("300 millis")
    urgent = "done"
  }))))
  yield* Effect.sleep("50 millis")
  let other: string | undefined
  // (a write: a plain read may be lent the connection by the urgent transaction itself, pausing between its tries)
  const next = yield* Effect.forkScoped(Effect.andThen(sql.unsafe("insert into lo10 values (5)"), Effect.sync(() => { other = urgent })))
  yield* Effect.sleep("100 millis")
  const interrupted = yield* Effect.forkScoped(Fiber.interrupt(write2))
  yield* freed2
  yield* Fiber.join(borrower)
  yield* Fiber.join(next)
  yield* Fiber.join(interrupted)
  assert.equal(other, "done", `other work took the connection while the urgent transaction lent it was ${other} (the statement that lent it interrupted then)`)
  return `${seen.length} urgent statements, all after the transaction; other work waited for the lent connection's return`
}))

/** The event loop stalled for `ms`, `after` ms from now, as a synchronous fsync stalls it; answers how long it stalled. */
const stall = (after: number, ms: number) => Effect.callback<number>((resume) => {
  setTimeout(() => { const t = performance.now(); while (performance.now() < t + ms) { /* stalled */ } resume(Effect.succeed(performance.now() - t)) }, after)
})
/** A lock refresh as Effect Cluster's Sharding makes one (effect 4.1.2 `cluster/Sharding.ts`, `refreshShardLocks`):
 *  retried 5 times 50 ms apart, within the refresh interval; an overrun there marks lock storage unhealthy, which
 *  releases every shard the runner holds. */
const asSharding = <A, E>(refresh: Effect.Effect<A, E>) => refresh.pipe(Effect.retry({ times: 5, schedule: Schedule.spaced(50) }), Effect.timeout(INTERVAL))

await check("LO11 a refresh is answered at once: an event loop stalled 1.5 s while the file is held overruns no deadline of Effect Cluster's, for a refresh or the probe", Effect.gen(function* () {
  const file = join(dir, "lo11.db")
  const { rs } = yield* storage(file, R, yield* Effect.scope)
  const took = yield* heldByR(rs as never, file, [shard(1)])
  assert.deepEqual(took, ["default:1"], `the control: the acquire took ${took}`)
  yield* asSharding(rs.refresh(R_ADDRESS, [shard(1)]))
  // (the file held 4 s by another process: no refresh's statement can end; the loop stalled 1.5 s, 100 ms into each)
  const freed = yield* holder(file, 4000)
  const stalled = yield* Effect.forkScoped(stall(100, 1500))
  const refreshed = yield* Effect.exit(asSharding(rs.refresh(R_ADDRESS, [shard(1)])))
  const s1 = yield* Fiber.join(stalled)
  const stalled2 = yield* Effect.forkScoped(stall(100, 1500))
  const probed = yield* Effect.exit(asSharding(rs.refresh(R_ADDRESS, [])))
  const s2 = yield* Fiber.join(stalled2)
  yield* freed
  assert.ok(s1 >= 1500 && s2 >= 1500, `the control: the loop stalled ${Math.round(s1)} and ${Math.round(s2)} ms`)
  assert.ok(Exit.isSuccess(refreshed), `a refresh overran Effect Cluster's deadline during a 1.5 s stall (lock storage then unhealthy, every shard released): ${Exit.isFailure(refreshed) ? String(refreshed.cause).split("\n")[0] : ""}`)
  assert.deepEqual(refreshed.value.map(String), ["default:1"], `a refresh during a stall answered ${refreshed.value.map(String)}, not the shard held`)
  assert.ok(Exit.isSuccess(probed), `the probe overran Effect Cluster's deadline during a 1.5 s stall: ${Exit.isFailure(probed) ? String(probed.cause).split("\n")[0] : ""}`)
  return `stalls of ${Math.round(s1)} and ${Math.round(s2)} ms: the refresh kept the shard, the probe answered`
}))

await check("LO12 a refresh never answers a shard held past its lease less the margin since its lock row was last written, while the file is held so that no refresh confirms it, stalls between", Effect.gen(function* () {
  const file = join(dir, "lo12.db")
  // (the model: a shard is held until its lock row was last written plus the lease less the margin, 3 s. Its last
  // write here is a refresh's, on the free file, whose transaction then stays open 1.5 s before its commit, as a slow
  // fsync holds it: `written` is taken after the row's update, so no later than its time)
  let arm = false
  let written = -Infinity
  let wrote: () => void = () => {}
  const renewal = new Promise<void>((resolve) => { wrote = resolve })
  const { rs } = yield* storage(file, R, yield* Effect.scope, undefined, () => {
    if (!arm) return
    arm = false
    written = performance.now()
    const end = written + 1500
    while (performance.now() < end) { /* the commit, slow */ }
    wrote()
  })
  const took = yield* heldByR(rs as never, file, [shard(1)])
  assert.deepEqual(took, ["default:1"], `the control: the acquire took ${took}`)
  arm = true
  const renewed = yield* asSharding(rs.refresh(R_ADDRESS, [shard(1)]))
  // (the refresh answered at once, from what was confirmed; the renewal it started is waited for here: its commit is
  // made off the loop, so it ends after the answer even on a free file, ticket 443)
  yield* Effect.timeoutOption(Effect.promise(() => renewal), "5 seconds")
  assert.ok(written > -Infinity, "the control: the refresh's transaction was not held open")
  assert.deepEqual(renewed.map(String), ["default:1"], `the control: the refresh answered ${renewed.map(String)}`)
  const until = written + LEASE - 3000
  const freed = yield* holder(file, 6000)
  // (refreshes as Sharding makes them, about every 150 ms, a stall of up to 400 ms before some, until 2 s past the lapse)
  let seed = 12
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const answers: Array<{ at: number; held: boolean }> = []
  let stalls = 0
  while (performance.now() < until + 2000) {
    if (random() < 0.3) { stalls++; const end = performance.now() + Math.round(random() * 400); while (performance.now() < end) { /* stalled */ } }
    const exit = yield* Effect.exit(asSharding(rs.refresh(R_ADDRESS, [shard(1)])))
    // (measured once it returns: an answer made before; held at `at`, it was held when made, or later than that)
    const at = performance.now()
    if (Exit.isSuccess(exit)) answers.push({ at, held: exit.value.map(String).includes("default:1") })
    yield* Effect.sleep("150 millis")
  }
  yield* freed
  // (an answer made at or after the lapse returns after it: one answered held then is late; `at` may also be after
  // the lapse for an answer made just before it, so a held answer within 20 ms past is not counted)
  const late = answers.filter((a) => a.held && a.at >= until + 20)
  assert.equal(late.length, 0, `${late.length} refresh(es) answered the shard held after its lease lapsed by the model (${late.map((a) => `${Math.round(a.at - until)} ms past`).join(", ")})`)
  const before = answers.filter((a) => a.at < until - 300)
  assert.ok(before.length > 0 && before.every((a) => a.held), `the control: refreshes before the lapse answered ${before.map((a) => a.held).join(" ")}`)
  assert.ok(answers.some((a) => a.at >= until + 20), "the control: no refresh was answered after the lapse")
  assert.ok(stalls > 0, "the control: no stall")
  return `${before.length} held before the lapse, ${answers.filter((a) => a.at >= until + 20).length} after it, none held (${stalls} stalls)`
}))

await check("LO13 an acquire that waited its turn past the lease less the margin, behind a delete waiting for the file, is answered with what it took: it is confirmed from when its transaction began", Effect.gen(function* () {
  const file = join(dir, "lo13.db")
  const { rs } = yield* storage(file, R, yield* Effect.scope)
  const first = yield* heldByR(rs as never, file, [shard(9)])
  assert.deepEqual(first, ["default:9"], `the control: the first acquire took ${first}`)
  // (the file held 4 s: a release's delete waits for it, and an acquire asked after waits its turn behind the delete)
  const freed = yield* holder(file, 4000)
  const asked = performance.now()
  yield* rs.release(R_ADDRESS, shard(9))
  const late = yield* rs.acquire(R_ADDRESS, [shard(1)])
  assert.deepEqual(late.map(String), [], `the control: the acquire behind the delete was answered ${late.map(String)} at once`)
  yield* freed
  yield* Effect.sleep("1 second")
  // (asked of no shard: the answer is only what acquires took and no answer has given yet)
  const answered = yield* rs.acquire(R_ADDRESS, [])
  const waited = Math.round(performance.now() - asked)
  assert.equal(lockOf(file, "default:1"), R, `the control: the acquire did not take the lock (${lockOf(file, "default:1")})`)
  assert.deepEqual(answered.map(String), ["default:1"], `an acquire that waited its turn past the lease less the margin took the lock and was answered ${answered.map(String)} (${waited} ms after it was asked)`)
  return `taken and answered ${waited} ms after it was asked`
}))

await check("LO14 a refresh that waited for the file past the lease less the margin since the last confirmation keeps the shard it renewed: it is confirmed from when its transaction began", Effect.gen(function* () {
  const file = join(dir, "lo14.db")
  const { rs } = yield* storage(file, R, yield* Effect.scope)
  const t0 = performance.now()
  const took = yield* heldByR(rs as never, file, [shard(1)])
  assert.deepEqual(took, ["default:1"], `the control: the acquire took ${took}`)
  // (the file held 4 s: a refresh asked now renews the lock once it is free, past the 3 s the acquire confirmed)
  const freed = yield* holder(file, 4000)
  const first = yield* asSharding(rs.refresh(R_ADDRESS, [shard(1)]))
  assert.deepEqual(first.map(String), ["default:1"], `the control: the refresh asked as the file was held answered ${first.map(String)}`)
  yield* freed
  yield* Effect.sleep("300 millis")
  // (the file held again: the refresh asked next cannot renew it, so its answer is what the one that waited confirmed)
  const freedAgain = yield* holder(file, 1500)
  const at = Math.round(performance.now() - t0)
  assert.ok(at > LEASE - 3000, `the control: asked again ${at} ms after the acquire, within its confirmation`)
  const second = yield* asSharding(rs.refresh(R_ADDRESS, [shard(1)]))
  yield* freedAgain
  assert.deepEqual(second.map(String), ["default:1"], `a refresh that renewed the lock after waiting for the file left the shard answered ${second.map(String)}, ${at} ms after the acquire`)
  return `held ${at} ms after the acquire, renewed by the refresh that waited for the file`
}))

const R2_ADDRESS = { host: "localhost", port: 2 } as never
/** The fenced store of `runner`'s generation `token` of `shard` (the store's fencing handle, as an activation gets it). */
type FenceHandle = { take: (shard: string, runner: string, dead: boolean) => Effect.Effect<number | undefined>; store: (entity: string, shard: string, token: number, runner: string) => ShemProvider.Store["Service"] }
const fenced = (fence: unknown) => fence as FenceHandle

await check("LO15 an activation on a shard its runner still holds, its generation not dead, takes the generation with no write: with the file held by another process, ten takes answer at once", Effect.gen(function* () {
  const file = join(dir, "lo15.db")
  const { rs, fence } = yield* storage(file, R, yield* Effect.scope)
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(1)]), ["default:1"], "the control: shard 1 not taken")
  const g = yield* fence.take("default:1", R, false)
  assert.ok(typeof g === "number" && g > 0, `the control: the first take answered ${g}`)
  // (another process holds the file 2 s: a take that wrote would wait for it)
  const freed = yield* holder(file, 2000)
  const t = performance.now()
  for (let i = 0; i < 10; i++) {
    const token = yield* fence.take("default:1", R, false)
    assert.equal(token, g, `take ${i + 1} answered generation ${token}, not ${g}`)
  }
  const took = Math.round(performance.now() - t)
  yield* freed
  assert.ok(took < 300, `ten takes of a held shard took ${took} ms with the file held: each made a write`)
  return `ten takes in ${took} ms with the file held, each generation ${g}`
}))

await check("LO16 a shard that moved to another runner and back: the old holder takes a new generation, not the one it took before, and a write under that old one is refused", Effect.gen(function* () {
  const file = join(dir, "lo16.db")
  const scope = yield* Effect.scope
  const a = yield* storage(file, R, scope)
  const b = yield* storage(file, R2, scope)
  assert.deepEqual(yield* heldByR(a.rs as never, file, [shard(1)]), ["default:1"], "the control: R did not take shard 1")
  const gA = (yield* a.fence.take("default:1", R, false))!
  // (R stalls past its lease, refreshing nothing; R2 takes the shard over, then releases it, and R takes it back)
  yield* Effect.sleep("8 seconds")
  assert.deepEqual(yield* heldByR(b.rs as never, file, [shard(1)], R2_ADDRESS, R2), ["default:1"], "the control: R2 did not take shard 1 once R's lock expired")
  const gB = (yield* b.fence.take("default:1", R2, false))!
  assert.ok(gB > gA, `the control: R2's take answered ${gB}, after R's ${gA}`)
  yield* b.rs.release(R2_ADDRESS, shard(1))
  assert.deepEqual(yield* heldByR(a.rs as never, file, [shard(1)]), ["default:1"], "the control: R did not take shard 1 back")
  const gA2 = (yield* a.fence.take("default:1", R, false))!
  assert.ok(gA2 > gB, `R took shard 1 back and its take answered generation ${gA2}, not after R2's ${gB} (R's old one was ${gA})`)
  const old = yield* Effect.exit(fenced(a.fence).store("t/lo16", "default:1", gA, R).save("lo16-old", "old"))
  assert.ok(Exit.isFailure(old), `a write under R's old generation ${gA} landed after R2's ${gB}`)
  const now = yield* Effect.exit(fenced(a.fence).store("t/lo16", "default:1", gA2, R).save("lo16-new", "new"))
  assert.ok(Exit.isSuccess(now), `the control: a write under R's new generation ${gA2} was refused`)
  return `generations ${gA} (R), ${gB} (R2), ${gA2} (R again); the write under ${gA} refused`
}))

await check("LO17 no take answers from the cache once the shard was released, or once its lease lapsed here", Effect.gen(function* () {
  const file = join(dir, "lo17.db")
  const { rs, fence } = yield* storage(file, R, yield* Effect.scope)
  // (released and taken back: the generation moves on)
  yield* rs.acquire(R_ADDRESS, [shard(1)])
  const g = (yield* fence.take("default:1", R, false))!
  yield* rs.release(R_ADDRESS, shard(1))
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(1)]), ["default:1"], "the control: shard 1 not taken back")
  const g2 = yield* fence.take("default:1", R, false)
  assert.equal(g2, g + 1, `after a release and a new acquire the take answered generation ${g2}, not ${g + 1}`)
  // (lapsed here, with no refresh: the take makes its write again, waiting for the file another process holds)
  yield* rs.acquire(R_ADDRESS, [shard(2)])
  const h = (yield* fence.take("default:2", R, false))!
  yield* Effect.sleep(`${LEASE - 3000 + 300} millis`)
  const freed = yield* holder(file, 1000)
  const t = performance.now()
  const h2 = yield* fence.take("default:2", R, false)
  const waited = Math.round(performance.now() - t)
  yield* freed
  assert.ok(waited >= 700, `a take after the lease lapsed answered ${h2} in ${waited} ms with the file held: from the cache`)
  return `released: ${g} -> ${g2}; lapsed: the take waited ${waited} ms for the file (generation ${h} -> ${h2})`
}))

await check("LO18 a statement that lends the connection waits for another process's lock no longer than its own deadline: urgent work lent it late in its wait gives it back between its own tries", Effect.gen(function* () {
  const file = join(dir, "lo18.db")
  const { sql } = yield* storage(file, R, yield* Effect.scope)
  yield* written(file, (db) => db.exec("create table if not exists lo18 (x)"))
  const BUSY = ShemCluster.busyTimeoutForTesting
  // (another process holds the lock past both deadlines: a write waits, trying again, from t0)
  const freed = yield* holder(file, BUSY + 4000)
  const t0 = performance.now()
  let wrote: number | undefined
  const write = yield* Effect.forkScoped(Effect.ensuring(Effect.exit(sql.unsafe("insert into lo18 values (1)")), Effect.sync(() => { wrote = performance.now() - t0 })))
  // (urgent work early in its wait, lent the connection: the control)
  yield* Effect.sleep("1 second")
  const [early] = yield* ms(ShemCluster.urgentForTesting(sql.unsafe("select 1")))
  assert.ok(early < 300, `the control: an urgent statement took ${Math.round(early)} ms while the write paused between tries (not lent)`)
  // (an urgent transaction half way through its wait: its BEGIN waits too, lent the connection, to its own deadline)
  yield* Effect.sleep(`${BUSY / 2 - 1000} millis`)
  const borrower = yield* Effect.forkScoped(Effect.exit(ShemCluster.urgentForTesting(sql.withTransaction(sql.unsafe("select 1")))))
  const w = yield* Fiber.join(write)
  const b = yield* Fiber.join(borrower)
  yield* freed
  assert.ok(Exit.isFailure(w), "the control: the write landed with the lock held")
  assert.ok(Exit.isFailure(b), "the control: the urgent transaction began with the lock held")
  // (its own deadline, BUSY_TIMEOUT from its start, and its last pause and the borrower's, 50 ms each, and a turn)
  assert.ok(wrote! < BUSY + 250, `the write waited ${Math.round(wrote!)} ms for the lock, past its ${BUSY} ms deadline, the connection lent`)
  return `the write gave up after ${Math.round(wrote!)} ms (deadline ${BUSY} ms), lending as it waited`
}))

await check("LO19 an empty message read answers while a write waits for another process's lock, its plain read lent the connection: it reads only what is committed, never inside a transaction open on the connection, and the store still reads its own waiting writes", Effect.gen(function* () {
  const file = join(dir, "lo19.db")
  const scope = yield* Effect.scope
  const { sql, store } = yield* storage(file, R, scope)
  // (Effect Cluster's message storage as a runner makes it: its read made after a plain read finds a message)
  const client = Layer.succeed(SqlClient.SqlClient, sql)
  yield* Layer.buildWithScope(SqlMessageStorage.layerMigrations({}).pipe(Layer.provide(client)), scope)
  const messages = ShemCluster.preReadForTesting.preReading(yield* Effect.provide(SqlMessageStorage.makeEncodedStorage(), Layer.merge(client, NodeCrypto.layerDigest)), sql)
  yield* written(file, (db) => db.exec("create table if not exists lo19 (x)"))
  const count = Effect.map(sql.unsafe<{ n: number }>("select count(*) as n from lo19"), (r) => Number(r[0]!.n))
  const now = Date.now()
  // (another process holds the lock 3 s: a write waits, trying again, holding the connection; and a store write waits)
  const freed = yield* holder(file, 3000)
  const write = yield* Effect.forkScoped(ms(sql.unsafe("insert into lo19 values (1)")))
  const saved = yield* Effect.forkScoped(store.save("lo19", "pending"))
  yield* Effect.sleep("300 millis")
  const [took, found] = yield* ms(messages.unprocessedMessages(["default:1", "default:2"], now))
  const [counted, before] = yield* ms(count)
  assert.equal(store.load("lo19"), "pending", "the store read the file, not its own waiting write")
  const [wrote] = yield* Fiber.join(write)
  yield* Fiber.join(saved)
  yield* freed
  assert.ok(took < 300, `an empty message read waited ${Math.round(took)} ms behind a write waiting for another process's lock (the write took ${Math.round(wrote)} ms)`)
  assert.deepEqual(found, [], "the control: the message read found a message in an empty table")
  assert.ok(counted < 300, `a plain read waited ${Math.round(counted)} ms behind the write`)
  assert.equal(before, 0, `the read lent the connection saw ${before} rows of a write not yet made`)
  assert.ok(wrote > 2000, `the control: the write waited only ${Math.round(wrote)} ms`)
  assert.equal(yield* count, 1, "the control: the write did not land")
  // (a transaction open on the connection, its row not yet committed: plain reads meanwhile wait for its end)
  let phase: "inside" | "done" = "inside"
  const tx = yield* Effect.forkScoped(sql.withTransaction(Effect.gen(function* () {
    yield* sql.unsafe("insert into lo19 values (2)")
    yield* Effect.sleep("500 millis")
    phase = "done"
  })))
  yield* Effect.sleep("100 millis")
  const seen: Array<string> = []
  for (let i = 0; i < 4; i++) {
    yield* Effect.forkScoped(Effect.andThen(count, (n) => Effect.sync(() => { seen.push(`${phase}:${n}`) })))
    yield* Effect.sleep("50 millis")
  }
  yield* Fiber.join(tx)
  yield* Effect.sleep("100 millis")
  assert.equal(seen.length, 4, `the control: ${seen.length} of 4 reads ran`)
  assert.deepEqual(seen.filter((x) => x !== "done:2"), [], `a plain read ran inside the open transaction (${seen.join(" ")})`)
  return `an empty message read in ${Math.round(took)} ms while the write waited ${Math.round(wrote)} ms; reads beside a transaction: ${seen.join(" ")}`
}))

await check("LO20 an acquire takes the fencing generation of each shard it takes, in its own transaction: an activation on one then takes it with no write, the generation moved on as an activation's take moves it", Effect.gen(function* () {
  const file = join(dir, "lo20.db")
  const { rs, fence } = yield* storage(file, R, yield* Effect.scope)
  // (shard 1 last taken by another runner, generation 4; shard 2 never taken)
  yield* written(file, (db) => { db.exec("create table if not exists shem_fence (shard text primary key, taker text not null, gen integer not null)"); db.exec("insert or replace into shem_fence values ('default:1', 'other', 4)") })
  // (asked until R holds both: the control, as Effect Cluster asks each interval, ticket 457)
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(1), shard(2)]), ["default:1", "default:2"], "the control: the acquire took both shards")
  // (another process holds the file: a take that wrote would wait for it)
  const freed = yield* holder(file, 2000)
  const t = performance.now()
  const g1 = yield* fence.take("default:1", R, false)
  const g2 = yield* fence.take("default:2", R, false)
  const took = Math.round(performance.now() - t)
  yield* freed
  assert.ok(took < 300, `the first takes after the acquire took ${took} ms with the file held: each made a write`)
  assert.deepEqual([g1, g2], [5, 1], `the takes answered generations ${g1} and ${g2}, not 5 (after the other runner's 4) and 1`)
  assert.deepEqual(read(file, (db) => db.prepare("select shard, taker, gen from shem_fence order by shard").all().map((r) => `${r.shard}=${r.taker}:${r.gen}`)), ["default:1=localhost:1:5", "default:2=localhost:1:1"], "the file holds other generations")
  // (released and taken back: the acquire moves the generation on, as a take after a release does)
  yield* rs.release(R_ADDRESS, shard(1))
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(1)]), ["default:1"], "the control: shard 1 not taken back")
  const g3 = yield* fence.take("default:1", R, false)
  assert.equal(g3, 6, `after a release and a new acquire the take answered generation ${g3}, not 6`)
  return `generations ${g1}, ${g2} in ${took} ms with the file held; ${g3} after a release`
}))

await check("LO21 a message read that finds a message claims it ahead of the writes queued on the connection, each waiting for another process's lock: its claim commits after the write holding the connection, before the rest", Effect.gen(function* () {
  const file = join(dir, "lo21.db")
  const scope = yield* Effect.scope
  const { sql } = yield* storage(file, R, scope)
  const client = Layer.succeed(SqlClient.SqlClient, sql)
  yield* Layer.buildWithScope(SqlMessageStorage.layerMigrations({}).pipe(Layer.provide(client)), scope)
  const messages = ShemCluster.preReadForTesting.preReading(yield* Effect.provide(SqlMessageStorage.makeEncodedStorage(), Layer.merge(client, NodeCrypto.layerDigest)), sql)
  // (one message due on shard 1; the claim, as it marks it read, records how many of the queued writes had landed)
  yield* written(file, (db) => {
    db.exec("create table if not exists lo21 (x); create table if not exists lo21_seen (n)")
    db.exec("create trigger if not exists lo21_claim after update of last_read on cluster_messages begin insert into lo21_seen select count(*) from lo21; end")
    db.prepare("insert into cluster_messages (id, message_id, shard_id, entity_type, entity_id, kind, tag, payload, headers, processed, request_id, last_read, deliver_at) values (1, 'm1', 'default:1', 'T', 'e', 0, 't', '{}', '{}', 0, 1, NULL, NULL)").run()
  })
  const QUEUED = 6
  // (another process holds the lock 1.5 s; six writes queue on the connection, the first holding it as it tries again)
  const freed = yield* holder(file, 1500)
  const writes: Array<Fiber.Fiber<unknown, unknown>> = []
  for (let i = 0; i < QUEUED; i++) { writes.push(yield* Effect.forkScoped(sql.unsafe(`insert into lo21 values (${i})`))); yield* Effect.sleep("20 millis") }
  yield* Effect.sleep("100 millis")
  const [took, found] = yield* ms(messages.unprocessedMessages(["default:1", "default:2"], Date.now()))
  for (const w of writes) yield* Fiber.join(w)
  yield* freed
  const seen = read(file, (db) => db.prepare("select n from lo21_seen").all().map((r) => Number(r.n)))
  assert.equal(found.length, 1, `the control: the read found ${found.length} messages, not the one due`)
  assert.equal(read(file, (db) => Number((db.prepare("select count(*) as n from lo21").get() as { n: number }).n)), QUEUED, "the control: not every queued write landed")
  assert.deepEqual(seen, [1], `the claim committed with ${seen.join(",")} of the ${QUEUED} queued writes landed, not just the one holding the connection`)
  return `the claim committed after 1 of ${QUEUED} queued writes, ${Math.round(took)} ms after the read began`
}))

await check("LO22 urgent work waiting for another process's lock lends the connection to plain reads between its tries, and to nothing else: an empty message read answers at once, a write waits for the urgent work's end", Effect.gen(function* () {
  const file = join(dir, "lo22.db")
  const scope = yield* Effect.scope
  const { sql } = yield* storage(file, R, scope)
  const client = Layer.succeed(SqlClient.SqlClient, sql)
  yield* Layer.buildWithScope(SqlMessageStorage.layerMigrations({}).pipe(Layer.provide(client)), scope)
  const messages = ShemCluster.preReadForTesting.preReading(yield* Effect.provide(SqlMessageStorage.makeEncodedStorage(), Layer.merge(client, NodeCrypto.layerDigest)), sql)
  yield* written(file, (db) => db.exec("create table if not exists lo22 (x)"))
  // (another process holds the lock 1.5 s; an urgent transaction waits for it, holding the connection as it tries again)
  const freed = yield* holder(file, 1500)
  let urgentEnded = 0
  const u = yield* Effect.forkScoped(Effect.andThen(ShemCluster.urgentForTesting(sql.withTransaction(sql.unsafe("insert into lo22 values ('urgent')"))), Effect.sync(() => { urgentEnded = performance.now() })))
  yield* Effect.sleep("200 millis")
  const [took, found] = yield* ms(messages.unprocessedMessages(["default:1", "default:2"], Date.now()))
  const w = yield* Effect.forkScoped(sql.unsafe("insert into lo22 values ('normal')"))
  yield* Fiber.join(u)
  yield* Fiber.join(w)
  yield* freed
  assert.deepEqual(found, [], "the control: the read found a message in an empty table")
  assert.ok(urgentEnded > 0, "the control: the urgent transaction did not end")
  assert.deepEqual(read(file, (db) => db.prepare("select x from lo22 order by rowid").all().map((r) => String(r.x))), ["urgent", "normal"], "a write was lent the connection by the urgent work: it landed first")
  assert.ok(took < 300, `an empty message read waited ${Math.round(took)} ms behind urgent work waiting for another process's lock`)
  return `an empty message read in ${Math.round(took)} ms while urgent work waited for the lock; the write after it`
}))

await check("LO23 a runner's lease keeping has at most one refresh, one heartbeat and one acquire in flight: asked again and again while another process holds the file, a refresh and a heartbeat each make one statement for them all, and at most one more as the file is let go, and no two acquires overlap", Effect.gen(function* () {
  const file = join(dir, "lo23.db")
  const made: Array<string> = []
  // (each acquire's beginning and end as the lease keeping traces them: how many are in flight at once)
  const traces: Array<string> = []
  let acquiring = 0, mostAcquiring = 0
  const hooks = globalThis as { [k: symbol]: unknown }
  const before = hooks[Symbol.for("shem/cluster/testing")]
  hooks[Symbol.for("shem/cluster/testing")] = { trace: (line: string) => {
    if (traces.length < 40) traces.push(line)
    if (/ acquire began /.test(line)) { acquiring++; mostAcquiring = Math.max(mostAcquiring, acquiring) }
    if (/ acquire (ended|failed) /.test(line)) acquiring--
  } }
  yield* Effect.addFinalizer(() => Effect.sync(() => { hooks[Symbol.for("shem/cluster/testing")] = before }))
  const { rs } = yield* storage(file, R, yield* Effect.scope, (sql) => { made.push(sql) })
  const address = { host: "localhost", port: 1 } as never
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(3)], address), ["default:3"], "the control: shard 3 not taken")
  made.length = 0
  // (another process holds the file 3 s; meanwhile a refresh and the probe each 50 ms, and acquires one after another)
  const freed = yield* holder(file, 3000)
  let free = false
  let acquiresAsked = 0
  const acquirer = yield* Effect.forkScoped(Effect.gen(function* () { while (!free) { acquiresAsked++; yield* rs.acquire(address, [shard(4)]) } }))
  let asked = 0
  const freeing = yield* Effect.forkScoped(Effect.andThen(freed, Effect.sync(() => { free = true })))
  while (!free) {
    yield* rs.refresh(address, [shard(3)])
    yield* Effect.exit(rs.refresh(address, []))
    asked++
    yield* Effect.sleep("50 millis")
  }
  yield* Fiber.join(freeing)
  yield* Fiber.join(acquirer)
  // (what was asked during the hold has ended: each kind's one in flight, then nothing more asked)
  yield* Effect.sleep("1 second")
  const heartbeatText = "update cluster_runners set last_heartbeat"
  const refreshes = made.filter((q) => q.startsWith("update cluster_locks set acquired_at")).length
  const heartbeats = made.filter((q) => q.startsWith(heartbeatText)).length - refreshes
  assert.ok(asked >= 20, `the control: only ${asked} refreshes were asked during the hold`)
  assert.ok(refreshes >= 1 && heartbeats >= 1 && acquiresAsked >= 2, `the control: a kind made no statement (refreshes ${refreshes}, heartbeats ${heartbeats}), or ${acquiresAsked} acquires asked`)
  assert.ok(refreshes <= 2, `${refreshes} refresh transactions for ${asked} refreshes asked during the hold: more than one was in flight`)
  assert.ok(heartbeats <= 2, `${heartbeats} heartbeats for ${asked} probes asked during the hold: more than one was in flight`)
  assert.ok(mostAcquiring <= 1, `${mostAcquiring} acquires in flight at once, of ${acquiresAsked} asked (${traces.slice(0, 12).join("; ")})`)
  return `${asked} refreshes and probes asked during a 3 s hold: ${refreshes} refresh and ${heartbeats} heartbeat statements; ${acquiresAsked} acquires, at most ${mostAcquiring} in flight`
}))

await check("LO24 a fenced write is judged against its own shard's lapse: one refreshed alone later lands after the other lapsed, and is refused once its own confirmation is past the lease less the margin", Effect.gen(function* () {
  const file = join(dir, "lo24.db")
  const { rs, fence } = yield* storage(file, R, yield* Effect.scope)
  // (no Sharding here: nothing refreshes but what the check asks)
  const t0 = performance.now()
  assert.deepEqual(yield* heldByR(rs as never, file, [shard(1), shard(2)]), ["default:1", "default:2"], "the control: shards 1 and 2 not taken")
  const g1 = (yield* fence.take("default:1", R, false))!
  const g2 = (yield* fence.take("default:2", R, false))!
  const save = (s: number, g: number, id: string) => Effect.exit(fenced(fence).store(`t/lo24-${s}`, `default:${s}`, g, R).save(id, id))
  yield* Effect.sleep("1500 millis")
  // (shard 2 refreshed alone, as Effect Cluster's reply check refreshes one shard; on the free file it ends as it starts)
  const tR = performance.now()
  assert.deepEqual((yield* rs.refresh(R_ADDRESS, [shard(2)])).map(String), ["default:2"], "the control: the refresh of shard 2 did not keep it")
  yield* Effect.sleep("100 millis")
  const tR2 = performance.now()
  // (shard 1's confirmation, from the acquire, is past the lease less the margin; shard 2's, from its refresh, is not)
  yield* Effect.sleep(`${Math.max(0, t0 + 3300 - performance.now())} millis` as never)
  const between = performance.now()
  const late1 = yield* save(1, g1, "lo24-1-late")
  const mid2 = yield* save(2, g2, "lo24-2-mid")
  assert.ok(between - tR < 2700, `the control: the write between the lapses was made ${Math.round(between - tR)} ms after shard 2's refresh began, too near its own lapse to judge`)
  assert.ok(Exit.isFailure(late1), `a write on shard 1 landed ${Math.round(between - t0)} ms after its acquire, past the lease less the margin, its lock renewed by no refresh`)
  assert.ok(Exit.isSuccess(mid2), `a write on shard 2 was refused ${Math.round(between - tR)} ms after its own refresh began, within its lease less the margin: judged by shard 1's lapse`)
  // (past shard 2's own lapse: from when its refresh ended, so past it whenever it began)
  yield* Effect.sleep(`${Math.max(0, tR2 + 3300 - performance.now())} millis` as never)
  const after = performance.now()
  const late2 = yield* save(2, g2, "lo24-2-late")
  assert.ok(Exit.isFailure(late2), `a write on shard 2 landed ${Math.round(after - tR)} ms after its last refresh began, past the lease less the margin`)
  const landed = read(file, (db) => db.prepare("select id from shem_actors where id like 'lo24-%' order by id").all().map((r) => String(r.id)))
  assert.deepEqual(landed, ["lo24-2-mid"], "the file holds other writes than the one made within its shard's lease")
  return `shard 1 refused ${Math.round(between - t0)} ms after its acquire; shard 2 landed ${Math.round(between - tR)} ms and refused ${Math.round(after - tR)} ms after its refresh`
}))

await check("LO25 a write waiting for the connection is overtaken by at most one read of each runner's read loop, then by none, while urgent work and the loop take turns holding it", Effect.gen(function* () {
  const file = join(dir, "lo25.db")
  const { sql } = yield* storage(file, R, yield* Effect.scope)
  yield* written(file, (db) => db.exec("create table if not exists lo25 (x)"))
  // (urgent work and runner A's read loop each hold the connection 150 ms, past a group commit's span (`GROUP_SPAN`), so none joins another's, and ask again as they let it go, so each asks
  // while the other holds it, as a lease refresh and Effect Cluster's read loop do: no other process holds the file)
  const A = {}
  let stop = false, urgents = 0, reads = 0
  // (the write asks while A's read holds the connection; from then, each grant of the connection as the test hook
  // tells it (its kind, lent or given, the order of its waiter's ask, a number the lock gives each ask, and the
  // waiter's fiber): the write's is the one given to its fiber, and a read of A overtook it if given before it and
  // asked after it; the reads given since it asked stop the run at 3, past the law's most (one waiting ahead of it as
  // it asked, one overtaking it))
  let asked = false, done = false, readsAfter = 0
  const grants: Array<{ readonly kind: string; readonly lent: boolean; readonly order: number; readonly mine: boolean }> = []
  let write: Fiber.Fiber<unknown, unknown> | undefined
  const scope = yield* Effect.scope
  const hold = (x: string) => sql.withTransaction(Effect.andThen(sql.unsafe(`insert into lo25 values ('${x}')`), Effect.sleep("150 millis")))
  const urgentLoop: Effect.Effect<void, unknown> = Effect.suspend(() => stop ? Effect.void : Effect.andThen(ShemCluster.urgentForTesting(hold("u")), Effect.sync(() => { urgents++ })).pipe(Effect.andThen(urgentLoop)))
  const readLoop: Effect.Effect<void, unknown> = Effect.suspend(() => stop ? Effect.void : Effect.andThen(ShemCluster.aheadForTesting(sql.withTransaction(Effect.gen(function* () {
    if (write !== undefined && !done) { readsAfter++; if (readsAfter >= 3) stop = true }
    yield* sql.unsafe("insert into lo25 values ('a')")
    // (the write asks during the tenth read's hold, from the check's own fiber: one forked here would be a read of A
    // inside A's transaction)
    if (!asked && reads === 9) { asked = true; Deferred.doneUnsafe(go, Effect.void) }
    yield* Effect.sleep("150 millis")
  })), A), Effect.sync(() => { reads++ })).pipe(Effect.andThen(readLoop)))
  const go = Deferred.makeUnsafe<void>()
  const hooks = globalThis as { [k: symbol]: unknown }
  const before = hooks[Symbol.for("shem/cluster/testing")]
  hooks[Symbol.for("shem/cluster/testing")] = { ...(before as object ?? {}), conn: (kind: string, lent: boolean, _asked: number, _given: number, order: number, fiber: unknown) => { if (write !== undefined && !done) grants.push({ kind, lent, order, mine: fiber === write }) } }
  yield* Effect.addFinalizer(() => Effect.sync(() => { hooks[Symbol.for("shem/cluster/testing")] = before }))
  const u = yield* Effect.forkScoped(urgentLoop)
  const a = yield* Effect.forkScoped(readLoop)
  yield* Deferred.await(go)
  write = yield* Effect.forkIn(Effect.andThen(sql.unsafe("insert into lo25 values ('w')"), Effect.sync(() => { done = true; stop = true })), scope)
  yield* Fiber.join(u)
  yield* Fiber.join(a)
  if (!done) yield* Fiber.interrupt(write)
  // (the write's grant, given to its fiber; the reads given before it that asked after it overtook it)
  const at = grants.findIndex((g) => g.mine && !g.lent)
  const wroteOrder = at < 0 ? Infinity : grants[at]!.order
  const overtook = grants.slice(0, at < 0 ? grants.length : at).filter((g) => !g.lent && g.kind === "normal" && g.order > wroteOrder).length
  const trail = grants.map((g) => `${g.kind}${g.lent ? "(lent)" : ""}${g.order > wroteOrder ? "+" : ""}`).join(" ")
  assert.ok(asked, "the control: the write never asked")
  assert.ok(urgents >= 5, `the control: urgent work held the connection ${urgents} times in the run, not taking turns with the reads`)
  assert.ok(done && at >= 0, `the write still waited after ${readsAfter} reads of one runner's read loop given since it asked, more than the law's two (the grants since it asked: ${trail})`)
  assert.ok(overtook <= 1, `the write was overtaken by ${overtook} reads of one runner's read loop asked after it, more than one (the grants since it asked, + asked after it: ${trail})`)
  return `the write overtaken by ${overtook} read(s) of the loop asked after it, ${readsAfter} given before it; ${urgents} urgent holds, ${reads} reads`
}))

await check("LO26 a lock of another runner judged by time alone, renewed within the lease, is not taken: an acquire takes it only once the lease has lapsed", Effect.gen(function* () {
  const file = join(dir, "lo26.db")
  const scope = yield* Effect.scope
  const { rs: rs2 } = yield* storage(file, R2, scope)
  const address2 = { host: "localhost", port: 2 } as never
  // (the provider hears each of its acquires' commits, and what each took)
  const commits: Array<{ readonly took: boolean; readonly at: number }> = []
  const hooks = globalThis as { [k: symbol]: unknown }
  const before = hooks[Symbol.for("shem/cluster/testing")]
  hooks[Symbol.for("shem/cluster/testing")] = { ...(before as object | undefined), acquired: (runner: string, took: ReadonlyArray<string>) => {
    if (runner === R2) commits.push({ took: took.includes("default:7"), at: Date.now() })
  } }
  yield* Effect.addFinalizer(() => Effect.sync(() => { hooks[Symbol.for("shem/cluster/testing")] = before }))
  // a holder with no identity row (another process's runner, say, as it can only be judged by its lock's time),
  // its lock renewed now
  const holder = "localhost:9"
  const wrote = Date.now()
  read(file, (db) => db.prepare("insert into cluster_locks (shard_id, address, acquired_at) values (?, ?, CURRENT_TIMESTAMP)").run("default:7", holder))
  // (SQLite's times are whole seconds: the row's time is at most 1 s before it was written, so the lease, counted on
  // the file's clock, lapses no sooner than the lease after it was written, less 1 s)
  const lapses = wrote + LEASE - 1000
  // every acquire that commits before the lease can have lapsed takes nothing of it
  for (;;) {
    yield* rs2.acquire(address2, [shard(7)])
    const early = commits.find((c) => c.took && c.at < lapses)
    if (early !== undefined) assert.fail(`another runner took shard 7, held by ${holder}, ${early.at - wrote} ms after its renewal, within its lease`)
    if (commits.length > 0) break
  }
  assert.ok(commits[0]!.at < lapses, `the control: the first acquire committed ${commits[0]!.at - wrote} ms after the renewal, past the lease: no verdict`)
  assert.equal(lockOf(file, "default:7"), holder, "the control: shard 7's row is not its holder's")
  // the control: its holder is judged by time (past the lease the shard is taken)
  read(file, (db) => db.prepare(`update cluster_locks set acquired_at = datetime(CURRENT_TIMESTAMP, '-${LEASE / 1000 + 2} seconds') where shard_id = ?`).run("default:7"))
  assert.deepEqual(yield* heldByR(rs2 as never, file, [shard(7)], address2, R2), ["default:7"], "the control: shard 7 not taken once past its lease")
  return `${commits.filter((c) => c.at < lapses && !c.took).length} acquire commit(s) within the lease took nothing; taken once past it`
}))

process.exit(failed ? 1 : 0)
