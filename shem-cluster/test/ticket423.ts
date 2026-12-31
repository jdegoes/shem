/**
 * Ticket 423: the liveness probe (a refresh of no shard) before a runner's first heartbeat, or its registration, has
 * ended. The storage owes its first answer within the lease less the margin (3 s at these tests' 6 s lease) from
 * when the runner first asked it for one, its registration or a heartbeat: the probe succeeds until then and fails
 * after, with nothing answered; once one has ended, as before (`lock-ops.ts` LO4). It failed from the first probe, as
 * if a heartbeat had been due since forever (a runner 0.4 s old logged "Shard lock storage is unhealthy", s314o).
 *
 * Every write of the lease keeping is held back by the test hook (`blockLocks`), so nothing ends until the check lets
 * it: the answers depend on no other process's timing, only on the time since the first ask.
 *
 * - T423-1: a runner's first probe, nothing answered yet, succeeds; a probe once the bound has passed since it fails,
 *   naming its first; let go, a heartbeat ends and the probe succeeds.
 * - T423-2: a registration asked and held: a probe made after it succeeds; past the bound since the registration
 *   began (its first ask, not the probe's), it fails; let go, the registration ends and the probe succeeds.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Fiber, Layer, Scope } from "effect"
import { Runner, RunnerAddress, RunnerStorage, ShardingConfig, SqlRunnerStorage } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-ticket423-"))
const LEASE = 6000, INTERVAL = 1000, MARGIN = 3000
const R = "localhost:1"
const address = RunnerAddress.make("localhost", 1)
const sharding = { ...ShemCluster.shardingDefaults, shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second" } as never
let blocked = false
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { blockLocks: () => blocked }

/** A runner's lease keeping on `file` (as `lock-ops.ts` builds it). */
const storage = (file: string, scope: Scope.Scope) => Effect.gen(function* () {
  const layer = ShemCluster.leasedForTesting(R, LEASE, INTERVAL).pipe(
    Layer.provideMerge(Layer.orDie(SqlRunnerStorage.layer)),
    Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(sharding))),
    Layer.provideMerge(ShemCluster.sqliteClient(file)),
    Layer.provideMerge(ShemCluster.sqliteStore(file)))
  const ctx = yield* Layer.buildWithScope(layer as never, scope) as Effect.Effect<Context.Context<RunnerStorage.RunnerStorage>>
  return Context.get(ctx, RunnerStorage.RunnerStorage)
})
const probe = (rs: RunnerStorage.RunnerStorage["Service"]) => Effect.exit(rs.refresh(address, []))
const said = (e: Exit.Exit<unknown, unknown>) => Exit.isFailure(e) ? String(e.cause).split("\n")[0]! : "succeeded"
/** Waits until `ms` have passed since `from` (performance.now()). */
const until = (from: number, ms: number) => Effect.suspend(() => Effect.sleep(`${Math.max(0, from + ms - performance.now())} millis`))
/** The probe, asked each 100 ms until it succeeds (within 30 s: the file is free, only the hook let go). */
const answered = (rs: RunnerStorage.RunnerStorage["Service"]) => Effect.gen(function* () {
  const end = performance.now() + 30_000
  for (;;) {
    const e = yield* probe(rs)
    if (Exit.isSuccess(e)) return
    assert.ok(performance.now() < end, `the probe never succeeded once let go: ${said(e)}`)
    yield* Effect.sleep("100 millis")
  }
})

let failed = false
const check = async (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => {
  const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Effect.timeout(body, "90 seconds"))))
  blocked = false
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 20).join("\n  ")}`) }
}

await check("T423-1 a runner's first probe, nothing answered yet, succeeds, and fails once the bound has passed since it", Effect.gen(function* () {
  const rs = yield* storage(join(dir, "t1.db"), yield* Effect.scope)
  blocked = true
  const first = performance.now()
  const e1 = yield* probe(rs)
  assert.ok(Exit.isSuccess(e1), `the first probe, before any answer was due, failed: ${said(e1)}`)
  yield* until(first, MARGIN - 1500)
  const e2 = yield* probe(rs)
  assert.ok(Exit.isSuccess(e2), `a probe within the bound of the first failed: ${said(e2)}`)
  yield* until(first, LEASE - MARGIN + 100)
  const e3 = yield* probe(rs)
  assert.ok(Exit.isFailure(e3), "a probe past the bound since the first, nothing answered, succeeded")
  assert.match(said(e3), /no heartbeat or registration of localhost:1 ended within 3000 ms of its first/, `its words: ${said(e3)}`)
  blocked = false
  yield* answered(rs)
}))

await check("T423-2 a registration held: the probe succeeds within the bound since it began, and fails past it", Effect.gen(function* () {
  const rs = yield* storage(join(dir, "t2.db"), yield* Effect.scope)
  blocked = true
  const began = performance.now()
  const registering = yield* Effect.forkScoped(rs.register(Runner.make({ address, groups: ["default"], weight: 1 }), true))
  yield* Effect.sleep("200 millis")
  const e1 = yield* probe(rs)
  assert.ok(Exit.isSuccess(e1), `a probe while the registration is held, within its bound, failed: ${said(e1)}`)
  yield* until(began, LEASE - MARGIN + 100)
  const e2 = yield* probe(rs)
  assert.ok(Exit.isFailure(e2), "a probe past the bound since the registration began, nothing answered, succeeded")
  blocked = false
  const reg = yield* Fiber.await(registering)
  assert.ok(Exit.isSuccess(reg), `the registration failed: ${said(reg)}`)
  yield* answered(rs)
}))

process.exit(failed ? 1 : 0)
