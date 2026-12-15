/**
 * Waiting for runners to share the shards as they will go on sharing them, read from the file as Sharding's own
 * storage keeps its locks: every shard held by the runner the assignment of those runners gives it. A fixed wait (6 s)
 * was taken for this, and under load (8 copies of a test beside busy loops and disk hogs) the child runners had not
 * started by then: every call ran on the test's own runner, and the runner killed held none (ticket27 failed 24 runs
 * in 24 so, "no call ran on a child runner"). Waiting only until each runner held half an even share was not enough
 * either: the shards still moving to their last owner, a call begun on one ran again on the other (ticket31, in the
 * full suite, saw a later run before any runner was killed).
 *
 * The assignment is Effect Cluster's own: its hash ring of the runners (each of weight 1, the default), as each
 * runner computes it once it sees them all; so once every shard is held by its runner there, none moves while the
 * runners stay.
 */
import { DatabaseSync } from "node:sqlite"
import { Effect, HashRing } from "effect"
import { RunnerAddress } from "effect/cluster"

/** How many shards each runner holds now (by its address, `host:port`). */
export const shardsHeld = (sqlite: string): Map<string, number> => {
  const db = new DatabaseSync(sqlite)
  try {
    db.exec("pragma busy_timeout = 5000")
    const rows = db.prepare("select address, count(*) as n from cluster_locks group by address").all() as Array<{ address: string; n: number }>
    return new Map(rows.map((r) => [r.address, Number(r.n)]))
  } catch { return new Map() } finally { db.close() }
}

/** The runner (`host:port`) each shard of the default group (`default:<n>`) goes to among `runners`. */
const assignment = (runners: ReadonlyArray<string>, shards: number): Map<string, string> => {
  const ring = HashRing.make<RunnerAddress.RunnerAddress>()
  for (const r of runners) {
    const i = r.lastIndexOf(":")
    HashRing.add(ring, RunnerAddress.make(r.slice(0, i), Number(r.slice(i + 1))), { weight: 1 })
  }
  const to = HashRing.getShards(ring, shards)!
  return new Map(to.map((a, i) => [`default:${i + 1}`, `${a.host}:${a.port}`]))
}

/** Once every one of the `shards` (300, Effect Cluster's default) is held by the runner among `runners` the
 *  assignment gives it; fails, naming what each holds, after `ms` (a number, or read as time goes on: the tests derive
 *  it from their storage's latency, `gates.ts`). */
export const shardsShared = (sqlite: string, runners: ReadonlyArray<string>, ms: number | (() => number) = 90_000, shards = 300): Effect.Effect<void> => Effect.promise(async () => {
  const want = assignment(runners, shards)
  const gate = typeof ms === "number" ? () => ms : ms
  const start = Date.now()
  for (;;) {
    let wrong = shards
    const db = new DatabaseSync(sqlite)
    try {
      db.exec("pragma busy_timeout = 5000")
      const rows = db.prepare("select shard_id, address from cluster_locks").all() as Array<{ shard_id: string; address: string }>
      wrong = shards - rows.filter((r) => want.get(r.shard_id) === r.address).length
    } catch { /* (not made yet) */ } finally { db.close() }
    if (wrong === 0) return
    if (Date.now() - start >= gate()) {
      const held = shardsHeld(sqlite)
      throw new Error(`the control: the runners never held the shards as assigned in ${Math.round(gate())} ms (${wrong} not yet): ${runners.map((r) => `${r} ${held.get(r) ?? 0}`).join(", ")}`)
    }
    await new Promise((r) => setTimeout(r, 100))
  }
})
