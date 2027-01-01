/**
 * Ticket 465: a runner whose process is alive is never dropped from the runners the shards are shared among, on one
 * node, where a runner is judged by its process (ticket 123). Two faults a saturated file can make, each forced here
 * through the test hooks, not waited for:
 *
 * - T465-1 a runner's identity row (`shem_runner`) not yet written when it registers, its heartbeat then past the
 *   lease (as a file too busy for either leaves them): the other runner's `getRunners` must still return it. It cannot
 *   judge by process a runner it has no identity for, so a runner is not registered before its identity is written:
 *   its registration waits on it (decision 1068).
 * - T465-2b the same read failing, the runner's process dead: judged dead at once, by the pid and start time its
 *   identity names, never left alive by the identity alone (its shards would stall).
 * - T465-2 the health check's read of the file about a live runner fails and its ping fails too: `isAlive` must still
 *   say alive, by the identity it last read of that runner, never by the ping alone (decision 1069).
 *
 * Each runs the lease keeping (`leasedForTesting`, judging by process) of two runners in this process on a file of its
 * own. Mutant batch: `ticket465-mutants.mjs`. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect"
import { MessageStorage, Runner, RunnerAddress, RunnerHealth, Runners, RunnerStorage, ShardingConfig, SqlRunnerStorage } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"
import { written } from "./writes.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-ticket465-"))
const LEASE = 6000, INTERVAL = 1000
const sharding = { ...ShemCluster.shardingDefaults, shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second" } as never
const me = ShemCluster.identityForTesting()

// (the faults, by runner address; `waiting` hears a registration that waits on its identity)
const held = new Set<string>(), readFails = new Set<string>(), pingFails = new Set<string>()
let waiting: ((runner: string) => void) | undefined
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  identityHeld: (r: string) => held.has(r),
  healthReadFails: (a: string) => readFails.has(a),
  pingFails: (a: string) => pingFails.has(a),
  registerWaiting: (r: string) => waiting?.(r)
}

const layerOf = (file: string, runner: string) => ShemCluster.leasedForTesting(runner, LEASE, INTERVAL, true).pipe(
  Layer.provideMerge(Layer.orDie(SqlRunnerStorage.layer)),
  Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(sharding))),
  Layer.provideMerge(ShemCluster.sqliteClient(file)))
/** A runner's lease keeping on `file`, open until `scope` closes; with `identified`, once its identity is in. */
const storage = (file: string, runner: string, scope: Scope.Scope, identified = true) => Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(layerOf(file, runner) as never, scope) as Effect.Effect<Context.Context<RunnerStorage.RunnerStorage>>
  if (identified) {
    for (let i = 0; i < 50 && ShemCluster.leaseModeForTesting(runner)?.life !== true; i++) yield* Effect.sleep("100 millis")
    assert.equal(ShemCluster.leaseModeForTesting(runner)?.life, true, `the control: ${runner} never recorded its identity`)
  }
  return Context.get(ctx, RunnerStorage.RunnerStorage)
})
const at = (address: string) => { const [host, port] = address.split(":"); return new RunnerAddress.RunnerAddress({ host: host!, port: Number(port) }) }
const runnerOf = (address: string) => new Runner.Runner({ address: at(address), groups: ["default"], weight: 1 })
const present = (s: RunnerStorage.RunnerStorage["Service"]) => Effect.map(s.getRunners, (rs) => rs.map(([r]) => `${r.address.host}:${r.address.port}`))
const agedPastLease = (file: string, address: string) => written(file, (db) => {
  db.prepare("update cluster_runners set last_heartbeat = datetime('now', '-60 seconds') where address = ?").run(address)
})
const rowOf = (file: string, address: string) => written(file, (db) => db.prepare("select address from cluster_runners where address = ?").get(address) !== undefined)

/** A process that only sleeps; killed when the scope closes. */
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
const only = process.env.SHEM_T465_ONLY
const check = async (name: string, body: Effect.Effect<string | void, unknown, Scope.Scope>) => {
  if (only !== undefined && only !== "" && !name.startsWith(only)) return
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(body, "60 seconds"))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}${exit.value ? ` (${exit.value})` : ""}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`) }
}

if (me === undefined) {
  console.log("ok - T465-0 this platform cannot say a process's identity: every runner is judged by time # SKIP no identity here")
  process.exit(0)
}

await check("T465-1 a live runner whose identity is not yet written is never registered, so never dropped by its heartbeat's time; once written it is present however old its heartbeat", Effect.gen(function* () {
  const file = join(dir, "t1.db")
  const A = "localhost:1", B = "localhost:2"
  const a = yield* storage(file, A, yield* Effect.scope)
  yield* a.register(runnerOf(A), true)
  held.add(B)
  const b = yield* storage(file, B, yield* Effect.scope, false)
  // (B registers while its identity is held: it is either registered at once, or waits on its identity, said by the
  // hook; whichever comes first is the state the law is checked in, no clock)
  const said = yield* Deferred.make<"waiting">()
  waiting = (r) => { if (r === B) Deferred.doneUnsafe(said, Effect.succeed("waiting" as const)) }
  const registering = yield* Effect.forkChild(b.register(runnerOf(B), true))
  const first = yield* Effect.raceFirst(Effect.as(Fiber.join(registering), "registered" as const), Deferred.await(said))
  if (yield* rowOf(file, B)) {
    // (registered without its identity: the law, a live runner never dropped, checked with its heartbeat past the lease)
    yield* agedPastLease(file, B)
    assert.ok((yield* present(a)).includes(B), `a live runner registered before its identity was written (${first}), its heartbeat past the lease: dropped from the runners present (${JSON.stringify(yield* present(a))})`)
  }
  // (once its identity is in, it registers, and it is present by its process however old its heartbeat)
  held.delete(B)
  yield* Fiber.join(registering)
  assert.equal(ShemCluster.leaseModeForTesting(B)?.life, true, "registered once its identity is written")
  yield* agedPastLease(file, B)
  assert.ok((yield* present(a)).includes(B), `the control: a live runner with its identity, its heartbeat past the lease, is present (${JSON.stringify(yield* present(a))})`)
  waiting = undefined
  return first
}))

await check("T465-2 a live runner whose health read fails and whose ping fails is still alive, by the identity last read of it", Effect.gen(function* () {
  const file = join(dir, "t2.db")
  const A = "localhost:3", B = "localhost:4"
  const a = yield* storage(file, A, yield* Effect.scope)
  const b = yield* storage(file, B, yield* Effect.scope)
  yield* a.register(runnerOf(A), true)
  yield* b.register(runnerOf(B), true)
  const ctx = yield* Layer.buildWithScope(ShemCluster.lifeHealthForTesting(A, LEASE).pipe(
    Layer.provide(Runners.layerNoop), Layer.provide(MessageStorage.layerNoop), Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(sharding))), Layer.provide(ShemCluster.sqliteClient(file))) as never, yield* Effect.scope) as Effect.Effect<Context.Context<RunnerHealth.RunnerHealth>>
  const health = Context.get(ctx, RunnerHealth.RunnerHealth)
  assert.equal(yield* health.isAlive(at(B)), true, "the control: a live runner, read, is alive")
  readFails.add(B); pingFails.add(B)
  const alive = yield* health.isAlive(at(B))
  readFails.delete(B); pingFails.delete(B)
  assert.equal(alive, true, "a live runner whose health read failed, and its ping too, was judged dead: it would be marked unhealthy and its shards handed on")
}))

await check("T465-2b a runner whose process died while the health read fails is judged dead at once, by the pid and start time its identity names", Effect.gen(function* () {
  const file = join(dir, "t2b.db")
  const A = "localhost:5", D = "localhost:6"
  const a = yield* storage(file, A, yield* Effect.scope)
  yield* a.register(runnerOf(A), true)
  // (D: a runner in another process, its identity its pid and start time, as that process would record it)
  const p = yield* sleeper
  const started = yield* startedOf(p.pid!)
  yield* written(file, (db) => {
    db.prepare("insert into shem_runner (address, pid, started, ns) values (?, ?, ?, ?) on conflict(address) do update set pid = excluded.pid, started = excluded.started, ns = excluded.ns").run(D, p.pid!, started, me!.ns)
  })
  yield* a.register(runnerOf(D), true)
  const ctx = yield* Layer.buildWithScope(ShemCluster.lifeHealthForTesting(A, LEASE).pipe(
    Layer.provide(Runners.layerNoop), Layer.provide(MessageStorage.layerNoop), Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(sharding))), Layer.provide(ShemCluster.sqliteClient(file))) as never, yield* Effect.scope) as Effect.Effect<Context.Context<RunnerHealth.RunnerHealth>>
  const health = Context.get(ctx, RunnerHealth.RunnerHealth)
  assert.equal(yield* health.isAlive(at(D)), true, "the control: a live runner in another process, read, is alive")
  readFails.add(D); pingFails.add(D)
  assert.equal(yield* health.isAlive(at(D)), true, "the control: while its process lives, a failed read leaves it alive")
  yield* died(p)
  const dead = yield* health.isAlive(at(D))
  readFails.delete(D); pingFails.delete(D)
  assert.equal(dead, false, "a runner whose process died while the health read failed was still judged alive: it would never be dropped, its shards stalled")
}))

process.exit(failed ? 1 : 0)
