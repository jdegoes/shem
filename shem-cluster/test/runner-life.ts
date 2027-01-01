/**
 * On one node a shard's lease is its runner's life (ticket 123): a runner holds what it took until it releases it or
 * its process ends, judged by its process (`lifeOf`), never by its renewals' times, unless some runner of the file
 * cannot be so judged. Each check runs the lease keeping (`leasedForTesting`, judging by process) on a file of its
 * own, with lock rows and heartbeats aged past the lease by hand, as a file too busy for any renewal leaves them:
 *
 * - RL1 two runners in one process: one judges the other alive exactly while the other's lease keeping lives (no
 *   operating-system lock tells two runners of one process apart): its shard, its lock 60 s past the lease, is not
 *   taken while it lives, and is taken by the next acquire once its scope closes;
 * - RL2 a runner in another process is alive while its process lives: its shard is not taken, its lock fresh or past
 *   the lease, and is taken once the process is killed; judging it with its lock fresh reads no start time (no `ps`:
 *   the hot path, a live holder refreshing in time), and with its lock past the lease reads one (the rare path);
 * - RL3 a row whose process id another process now uses (the start time differs) is judged dead once its lock is past
 *   the lease (with it fresh, it is the limit: judged alive, no start time read);
 * - RL4 while a registered runner of the file cannot be judged by process (no identity, as a runner of an earlier
 *   version), every runner keeps the time rule for itself (`timed`), and drops it once that runner is gone;
 * - RL5 the runners present (`getRunners`): a live runner whose heartbeat is past the lease is present, a dead one
 *   with a fresh heartbeat is not, and one that cannot be judged is present by its heartbeat's time.
 *
 * That a wrong judgement costs no safety (the holder's write refused by fencing) is `fencing.ts`; that a live runner
 * whose lock operations stall keeps its shards across processes, and a killed one's are taken within a bound of its
 * death, is `lease-lapse.ts`. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { Runner, RunnerAddress, RunnerStorage, ShardId, ShardingConfig, SqlRunnerStorage } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"
import { written } from "./writes.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-runner-life-"))
const LEASE = 6000, INTERVAL = 1000
const sharding = { ...ShemCluster.shardingDefaults, shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second" } as never
const me = ShemCluster.identityForTesting()
// (start times read of other processes, by the test hook: the rare path)
let reads = 0
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { started: () => { reads++ } }

/** A runner's lease keeping on `file`, judging by process, open until `scope` closes; ready once its identity is in. */
const storage = (file: string, runner: string, scope: Scope.Scope) => Effect.gen(function* () {
  const layer = ShemCluster.leasedForTesting(runner, LEASE, INTERVAL, true).pipe(
    Layer.provideMerge(Layer.orDie(SqlRunnerStorage.layer)),
    Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(sharding))),
    Layer.provideMerge(ShemCluster.sqliteClient(file)))
  const ctx = yield* Layer.buildWithScope(layer as never, scope) as Effect.Effect<Context.Context<RunnerStorage.RunnerStorage>>
  for (let i = 0; i < 50 && ShemCluster.leaseModeForTesting(runner)?.life !== true; i++) yield* Effect.sleep("100 millis")
  assert.equal(ShemCluster.leaseModeForTesting(runner)?.life, true, `the control: ${runner} never recorded its identity`)
  return Context.get(ctx, RunnerStorage.RunnerStorage)
})
const read = <A>(file: string, f: (db: DatabaseSync) => A): A => { const db = new DatabaseSync(file); try { db.exec("pragma busy_timeout = 5000"); return f(db) } finally { db.close() } }
const lockOf = (file: string, shard: string) => read(file, (db) => (db.prepare("select address from cluster_locks where shard_id = ?").get(shard) as { address?: string } | undefined)?.address)
/** A lock row of `address` on `shard`, `age` seconds old. */
const lockAs = (file: string, shard: string, address: string, age: number) => written(file, (db) => {
  db.prepare("insert into cluster_locks (shard_id, address, acquired_at) values (?, ?, datetime('now', ?)) on conflict(shard_id) do update set address = excluded.address, acquired_at = excluded.acquired_at").run(shard, address, `-${age} seconds`)
})
const identityAs = (file: string, address: string, pid: number, started: string) => written(file, (db) => {
  db.prepare("insert into shem_runner (address, pid, started, ns) values (?, ?, ?, ?) on conflict(address) do update set pid = excluded.pid, started = excluded.started, ns = excluded.ns").run(address, pid, started, me!.ns)
})
const shard = (n: number) => ShardId.make("default", n)
/** `runner`'s storage `s` asked for shard `n` until `runner` holds it: an answer that took it, or its lock row. Each
 *  acquire waits on its own commit up to half an interval, no sleep between. Not taken by a commit begun after the ask
 *  did: failed, in `refused`'s words. Acquires are made one at a time, and the first commit seen may be of one begun
 *  before (answered early, committed late), so it is the second commit of `runner`'s seen without the shard, its lock
 *  row not `runner`'s, that fails (the provider's `acquired` hook, as each take commits). Under `registry-ignored`
 *  the loop otherwise asked until the check's 60 s limit, a timeout, not its words (ticket 457). */
let last = ""
const commits = new Map<string, Array<ReadonlyArray<string>>>()
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  ...(globalThis as { [k: symbol]: object | undefined })[Symbol.for("shem/cluster/testing")],
  acquired: (runner: string, took: ReadonlyArray<string>) => { commits.get(runner)?.push(took) }
}
const held = (file: string, s: Effect.Success<ReturnType<typeof storage>>, runner: string, n: number, refused: string) => {
  const seen: Array<ReadonlyArray<string>> = []
  // (the commits seen are `runner`'s while it asks, and no longer once it stops, however it stops)
  return Effect.ensuring(Effect.andThen(Effect.sync(() => { commits.set(runner, seen) }), Effect.gen(function* () {
    for (;;) {
      const took = yield* s.acquire(at(runner), [shard(n)])
      const holder = lockOf(file, `default:${n}`)
      last = `${runner} asked for default:${n}; held by ${holder ?? "nobody"}; ${seen.length} commit(s) of ${runner}'s seen: ${seen.map((x) => `[${x.join(",")}]`).join(" ")}`
      if (took.map(String).includes(`default:${n}`) || holder === runner) return
      if (seen.filter((x) => !x.includes(`default:${n}`)).length >= 2) assert.fail(`${refused} (${last})`)
    }
  })), Effect.sync(() => { commits.delete(runner) }))
}
const at = (address: string) => { const [host, port] = address.split(":"); return { host: host!, port: Number(port) } as never }
const runnerOf = (address: string) => new Runner.Runner({ address: new RunnerAddress.RunnerAddress(at(address) as { host: string; port: number }), groups: ["default"], weight: 1 })
/** A process that only sleeps, its pid and start time; killed when `scope` closes. */
const sleeper = Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore" })),
  (p) => Effect.sync(() => { if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL") }))
const startedOf = (pid: number) => Effect.gen(function* () {
  for (let i = 0; i < 50; i++) { const s = ShemCluster.startedForTesting(pid); if (typeof s === "string") return s; yield* Effect.sleep("50 millis") }
  throw new Error(`the control: no start time of process ${pid}`)
})
const died = (p: ReturnType<typeof spawn>) => Effect.callback<void>((resume) => {
  if (p.exitCode !== null || p.signalCode !== null) return resume(Effect.void)
  p.once("exit", () => resume(Effect.void)); p.kill("SIGKILL")
})

let failed = false
const only = process.env.SHEM_RUNNER_LIFE_ONLY
const check = async (name: string, body: Effect.Effect<string | void, unknown, Scope.Scope>) => {
  if (only !== undefined && only !== "" && name.split(" ")[0] !== only) return
  last = ""
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(body, "60 seconds"))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}${exit.value ? ` (${exit.value})` : ""}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}${last ? `\n  (the last acquire: ${last})` : ""}`) }
}

if (me === undefined) {
  // (a platform that cannot say a process's identity judges every runner by time: nothing here applies)
  console.log("ok - RL0 this platform cannot say a process's identity: every runner is judged by time # SKIP no identity here")
  process.exit(0)
}

await check("RL1 two runners in one process: a runner is alive exactly while its lease keeping lives, its lock past the lease or not", Effect.gen(function* () {
  const file = join(dir, "rl1.db")
  const A = "localhost:1", B = "localhost:2"
  const a = yield* storage(file, A, yield* Effect.scope)
  const bScope = yield* Scope.make()
  const b = yield* storage(file, B, bScope)
  // (asked until B holds it: an acquire answers what its commit took within half an interval, the rest at the next
  // acquire, as Effect Cluster asks each interval; one answer alone missed a commit stretched by a busy disk, ticket 457)
  yield* held(file, b, B, 1, "the control: B's acquires committed without its free shard")
  yield* lockAs(file, "default:1", B, 60)
  const first = yield* a.acquire(at(A), [shard(1)])
  yield* Effect.sleep("1 second")
  const second = yield* a.acquire(at(A), [shard(1)])
  assert.deepEqual([...first, ...second].map(String), [], "A took the shard of B, alive in this process, its lock past the lease")
  assert.equal(lockOf(file, "default:1"), B, "B's lock was taken while B lives")
  yield* Scope.close(bScope, Exit.void)
  // (B's scope closed: its lease keeping gone, so B is dead here; its lock row is still B's, past the lease)
  yield* lockAs(file, "default:1", B, 1)
  // (asked until A holds it, as B's was: not taken within the check's limit fails it, naming the holder)
  yield* held(file, a, A, 1, "A did not take B's shard once B's scope closed")
  return "B's shard kept from A while B lived (its lock 60 s old), taken once B's scope closed (its lock 1 s old)"
}))

await check("RL2 a runner in another process is alive while its process lives, read with no start time on the hot path, and its shard is taken once the process dies", Effect.gen(function* () {
  const file = join(dir, "rl2.db")
  const A = "localhost:1", X = "localhost:9"
  const a = yield* storage(file, A, yield* Effect.scope)
  const p = yield* sleeper
  yield* identityAs(file, X, p.pid!, yield* startedOf(p.pid!))
  // the hot path: X's lock fresh, X alive
  yield* lockAs(file, "default:1", X, 0)
  reads = 0
  for (let i = 0; i < 5; i++) assert.deepEqual((yield* a.acquire(at(A), [shard(1)])).map(String), [], "A took the shard of a live process's runner, its lock fresh")
  const hot = reads
  assert.equal(hot, 0, `judging a live holder whose lock is fresh read its start time ${hot} time(s): a spawn on the hot path`)
  // the rare path: X's lock past the lease, X alive
  yield* lockAs(file, "default:1", X, 60)
  reads = 0
  for (let i = 0; i < 3; i++) assert.deepEqual((yield* a.acquire(at(A), [shard(1)])).map(String), [], "A took the shard of a live process's runner, its lock past the lease")
  assert.ok(reads >= 1, "the control: judging a live holder whose lock is past the lease read no start time")
  const rare = reads
  assert.equal(lockOf(file, "default:1"), X, "X's lock was taken while its process lives")
  // dead: the process killed, X's lock fresh
  yield* died(p)
  yield* lockAs(file, "default:1", X, 0)
  yield* a.acquire(at(A), [shard(1)])
  yield* Effect.sleep("1 second")
  yield* a.acquire(at(A), [shard(1)])
  assert.equal(lockOf(file, "default:1"), A, `A did not take the shard of a dead process's runner, its lock fresh (held by ${lockOf(file, "default:1")})`)
  return `kept while alive, no start time read with its lock fresh (5 acquires), ${rare} read past the lease (3 acquires); taken at once once dead`
}))

await check("RL3 a row whose process id another process now uses is judged dead once its lock is past the lease", Effect.gen(function* () {
  const file = join(dir, "rl3.db")
  const A = "localhost:1", Y = "localhost:8"
  const a = yield* storage(file, A, yield* Effect.scope)
  const p = yield* sleeper
  const started = yield* startedOf(p.pid!)
  // (Y's row names p's pid, but another start time: p is not Y's process, the pid reused)
  yield* identityAs(file, Y, p.pid!, `${started} (another)`)
  yield* lockAs(file, "default:1", Y, 0)
  reads = 0
  assert.deepEqual((yield* a.acquire(at(A), [shard(1)])).map(String), [], "the limit: A took a shard whose lock is fresh, its pid in use (a fresh row is judged alive, with no read)")
  assert.equal(reads, 0, "the limit: a fresh row's start time was read")
  yield* lockAs(file, "default:1", Y, 60)
  yield* a.acquire(at(A), [shard(1)])
  yield* Effect.sleep("1 second")
  yield* a.acquire(at(A), [shard(1)])
  assert.equal(lockOf(file, "default:1"), A, `A did not take the shard of a runner whose pid another process uses, its lock past the lease (held by ${lockOf(file, "default:1")})`)
  return "fresh: kept, no read; past the lease: its start time read, another process's, and the shard taken"
}))

await check("RL4 while a registered runner cannot be judged by process, every runner keeps the time rule for itself, and drops it once that runner is gone", Effect.gen(function* () {
  const file = join(dir, "rl4.db")
  const A = "localhost:1", Z = "localhost:7"
  const a = yield* storage(file, A, yield* Effect.scope)
  yield* a.register(runnerOf(A), true)
  const refreshed = Effect.gen(function* () { yield* a.refresh(at(A), []); yield* Effect.sleep("500 millis"); yield* a.refresh(at(A), []); yield* Effect.sleep("300 millis") })
  yield* refreshed
  assert.equal(ShemCluster.leaseModeForTesting(A)?.timed, false, "the control: A kept the time rule with every runner of the file judged by process")
  // Z: registered, no identity (a runner of an earlier version)
  yield* a.register(runnerOf(Z), true)
  yield* refreshed
  assert.equal(ShemCluster.leaseModeForTesting(A)?.timed, true, "A dropped the time rule while a registered runner has no identity")
  yield* written(file, (db) => { db.prepare("delete from cluster_runners where address = ?").run(Z) })
  yield* refreshed
  assert.equal(ShemCluster.leaseModeForTesting(A)?.timed, false, "A kept the time rule once the runner with no identity was gone")
  return "timed only while a runner with no identity was registered"
}))

await check("RL5 the runners present: a live runner is present however old its heartbeat, a dead one is not however fresh, and one that cannot be judged by its heartbeat's time", Effect.gen(function* () {
  const file = join(dir, "rl5.db")
  const A = "localhost:1", B = "localhost:2", D = "localhost:3", U = "localhost:4", V = "localhost:5"
  const a = yield* storage(file, A, yield* Effect.scope)
  yield* storage(file, B, yield* Effect.scope)
  const p = yield* sleeper
  yield* identityAs(file, D, p.pid!, yield* startedOf(p.pid!))
  yield* died(p)
  for (const r of [A, B, D, U, V]) yield* a.register(runnerOf(r), true)
  yield* written(file, (db) => {
    const age = db.prepare("update cluster_runners set last_heartbeat = datetime('now', ?) where address = ?")
    age.run("-60 seconds", B); age.run("-0 seconds", D); age.run("-60 seconds", U); age.run("-0 seconds", V)
  })
  const present = (yield* a.getRunners).map(([r]) => `${r.address.host}:${r.address.port}`).sort()
  assert.deepEqual(present, [A, B, V].sort(), `the runners present: ${present.join(", ")} (B alive, heartbeat 60 s old; D dead, heartbeat fresh; U unjudged, 60 s old; V unjudged, fresh)`)
  return `present: ${present.join(", ")}`
}))

process.exit(failed ? 1 : 0)
