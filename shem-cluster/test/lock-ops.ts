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
 * - LO4 the liveness probe (a refresh of no shard) fails while no heartbeat has ended within the lease less 3 s, and
 *   succeeds once one has, answered within half the interval either way;
 * - LO5 on a free file, where a statement ends as it is made, each operation is made again each time: refreshes keep a
 *   shard held past its lease, and releases delete their rows (one made once and then answered from, as a refresh
 *   finished before its fiber was kept was, let every shard lapse 12 s after it was taken);
 * - LO6 releases asked while an acquire is in flight, behind a release batch made before that acquire, join that batch:
 *   one delete for all of them (each acquire in flight once split them, so on a busy file, with acquires asked each
 *   second, releases went one delete per acquire, each a commit, behind the others).
 *
 * The leases here: 6 s, at a 1 s interval. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { RunnerStorage, ShardId, ShardingConfig, SqlRunnerStorage } from "effect/cluster"
import * as SqlClient from "effect/sql/SqlClient"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-lock-ops-"))
const LEASE = 6000, INTERVAL = 1000
const R = "localhost:1", R2 = "localhost:2"
const sharding = { ...ShemCluster.shardingDefaults, shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second" } as never

/** A runner's storage on `file` (as `runner()` builds it), and the file's store. */
const storage = (file: string, runner: string, scope: Scope.Scope, statement?: (sql: string) => void) => Effect.gen(function* () {
  // (the lease keeping's statements, each told to `statement`)
  const told = Layer.effect(SqlClient.SqlClient, Effect.map(SqlClient.SqlClient, (client) => new Proxy(client, {
    get: (target, key) => {
      if (key === "unsafe") return (sql: string, params?: ReadonlyArray<unknown>) => { statement?.(sql); return target.unsafe(sql, params as never) }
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
  return { rs, fence: store[Symbol.for("shem/cluster/fence")]! }
})
/** Another process holding `file`'s write lock for `ms`, from once it said so. */
const holder = (file: string, ms: number) => Effect.gen(function* () {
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
const read = <A>(file: string, f: (db: DatabaseSync) => A): A => { const db = new DatabaseSync(file); try { db.exec("pragma busy_timeout = 5000"); return f(db) } finally { db.close() } }
const lockOf = (file: string, shard: string) => read(file, (db) => (db.prepare("select address from cluster_locks where shard_id = ?").get(shard) as { address?: string } | undefined)?.address)
const shard = (n: number) => ShardId.make("default", n)
const ms = <A, E>(e: Effect.Effect<A, E>) => Effect.gen(function* () { const t = performance.now(); const a = yield* e; return [performance.now() - t, a] as const })

let failed = false
const check = async (name: string, body: Effect.Effect<string | void, unknown, Scope.Scope>) => {
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(body, "90 seconds"))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}${exit.value ? ` (${exit.value})` : ""}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`) }
}

await check("LO1 an acquire that ends after its answer is answered by the next, and moves the shard's fencing generation on as one in time does", Effect.gen(function* () {
  const file = join(dir, "lo1.db")
  const { rs, fence } = yield* storage(file, R, yield* Effect.scope)
  // (both shards last taken by another runner, generation 4)
  read(file, (db) => { db.exec("create table if not exists shem_fence (shard text primary key, taker text not null, gen integer not null)"); db.exec("insert or replace into shem_fence values ('default:1', 'other', 4), ('default:2', 'other', 4)") })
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
  assert.deepEqual((yield* rs.acquire(address, [shard(9)])).map(String), ["default:9"], "the control: shard 9 not taken")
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
  assert.deepEqual((yield* rs.acquire(address, [shard(5)])).map(String), ["default:5"], "the control: shard 5 not taken")
  const taken = Date.now()
  // the file held past the busy timeout (5 s): the delete fails
  const freed = yield* holder(file, 6500)
  const [tr] = yield* ms(rs.release(address, shard(5)))
  assert.ok(tr < INTERVAL / 2 + 300, `a release on a held file was answered in ${tr} ms`)
  yield* freed
  assert.equal(lockOf(file, "default:5"), R, "the control: the delete did not fail (the row is gone)")
  // a refresh that asks for it anyway renews it not
  yield* rs.refresh(address, [shard(5)])
  // another runner takes it within the lease of its last renewal
  const { rs: rs2 } = yield* storage(file, R2, scope)
  const address2 = { host: "localhost", port: 2 } as never
  let at = 0
  for (const end = Date.now() + LEASE + 4000; Date.now() < end;) {
    const took = (yield* rs2.acquire(address2, [shard(5)])).map(String)
    if (took.includes("default:5")) { at = Date.now(); break }
    yield* Effect.sleep("200 millis")
  }
  assert.ok(at > 0, `another runner could not take shard 5 within ${LEASE + 4000} ms of its last renewal (held by ${lockOf(file, "default:5")})`)
  // (the lease, and up to two seconds for SQLite's whole-second times)
  assert.ok(at - taken <= LEASE + 2000, `another runner took shard 5 ${at - taken} ms after its last renewal, past the lease`)
  return `taken by another runner ${at - taken} ms after its last renewal`
}))

await check("LO4 the liveness probe fails while no heartbeat has ended within the lease less 3 s, and succeeds once one has", Effect.gen(function* () {
  const file = join(dir, "lo4.db")
  const { rs } = yield* storage(file, R, yield* Effect.scope)
  const address = { host: "localhost", port: 1 } as never
  const freed = yield* holder(file, 1500)
  const [t1, e1] = yield* ms(Effect.exit(rs.refresh(address, [])))
  assert.ok(Exit.isFailure(e1), "the probe succeeded with no heartbeat ended")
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
  assert.deepEqual((yield* rs.acquire(address, [shard(7)])).map(String), ["default:7"], "the control: shard 7 not taken")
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
  assert.deepEqual((yield* rs.acquire(address, [shard(7)])).map(String), ["default:7"], "shard 7 not taken again")
  yield* rs.release(address, shard(7))
  assert.equal(lockOf(file, "default:7"), undefined, "a second release on a free file left its row")
}))

await check("LO6 releases asked while an acquire is in flight join the batch made before it: one delete for them all", Effect.gen(function* () {
  const file = join(dir, "lo6.db")
  let deletes = 0
  const { rs } = yield* storage(file, R, yield* Effect.scope, (sql) => { if (sql.startsWith("delete from cluster_locks")) deletes++ })
  const address = { host: "localhost", port: 1 } as never
  const shards = [1, 2, 3, 4, 5].map(shard)
  assert.deepEqual((yield* rs.acquire(address, shards)).map(String).sort(), shards.map(String).sort(), "the control: shards 1 to 5 not taken")
  // the file held: a refresh in flight, a release behind it (its batch made), an acquire behind that, then four more
  const freed = yield* holder(file, 4000)
  yield* rs.refresh(address, shards)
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

process.exit(failed ? 1 : 0)
