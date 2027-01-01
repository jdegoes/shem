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
import { existsSync, readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { Effect, HashRing } from "effect"
import { RunnerAddress } from "effect/cluster"
import { failedFile } from "./child-runner.js"

/** How many shards each runner holds now (by its address, `host:port`). */
export const shardsHeld = (sqlite: string): Map<string, number> => {
  const db = new DatabaseSync(sqlite)
  try {
    db.exec("pragma busy_timeout = 5000")
    const rows = db.prepare("select address, count(*) as n from cluster_locks group by address").all() as Array<{ address: string; n: number }>
    return new Map(rows.map((r) => [r.address, Number(r.n)]))
  } catch { return new Map() } finally { db.close() }
}

/** Why a runner (`host:port`) on the file may hold no shards (ticket 325): `failed: <its cause's first line>` when
 *  its process wrote its failure beside the file (`child-runner.ts`; with each `[cause]:` under it), else whether it is registered (`cluster_runners`),
 *  with its last heartbeat's age. */
export const runnerState = (sqlite: string, runner: string): string => {
  const failed = failedFile(sqlite, runner.slice(runner.lastIndexOf(":") + 1))
  if (existsSync(failed)) {
    // (its first line and each `[cause]:` under it: `effect/sql/SqlError: ... <- .../LockTimeoutError: ... <- Error: database is locked`)
    const lines = readFileSync(failed, "utf8").split("\n").map((l) => l.trim())
    const named = [lines.find((l) => l !== "") ?? "", ...lines.filter((l) => l.startsWith("[cause]: ")).map((l) => l.slice(9))]
    return `failed: ${named.join(" <- ").slice(0, 400)}`
  }
  const db = new DatabaseSync(sqlite)
  try {
    db.exec("pragma busy_timeout = 5000")
    const row = db.prepare("select strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', last_heartbeat) as age from cluster_runners where address = ?").get(runner) as { age: number } | undefined
    return row === undefined ? "not registered" : `registered, heartbeat ${Number(row.age)} s ago`
  } catch (e) { return `not read: ${e instanceof Error ? e.message : String(e)}` } finally { db.close() }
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

/** The shards (`default:<n>`) that move between runners that stay when `gone` leaves `runners`: each held by one of
 *  them before and given to another after, by the assignment each runner computes (Effect Cluster's hash ring, whose
 *  cap on each runner's share rises as a runner leaves, so a few shards move between the rest, ticket 499), with where
 *  each moves from and to. */
export const movedAmong = (runners: ReadonlyArray<string>, gone: string, shards = 300): Map<string, { readonly from: string; readonly to: string }> => {
  const before = assignment(runners, shards)
  const after = assignment(runners.filter((r) => r !== gone), shards)
  const moved = new Map<string, { readonly from: string; readonly to: string }>()
  for (const [s, from] of before) { const to = after.get(s)!; if (from !== gone && to !== from) moved.set(s, { from, to }) }
  return moved
}

/** Once every one of the `shards` (300, Effect Cluster's default) is held by the runner among `runners` the
 *  assignment gives it; fails, naming what each holds and, for each holding none, why (`runnerState`), after `ms` (a number, or read as time goes on: the tests derive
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
      throw new Error(`the control: the runners never held the shards as assigned in ${Math.round(gate())} ms (${wrong} not yet): ${runners.map((r) => `${r} ${held.get(r) ?? 0}${(held.get(r) ?? 0) === 0 ? ` (${runnerState(sqlite, r)})` : ""}`).join(", ")}`)
    }
    await new Promise((r) => setTimeout(r, 100))
  }
})

/** What the file says of the runners and their shards, sampled every `every` ms until `stop()`, kept only where it
 *  changed: each runner's `healthy` flag (`cluster_runners`) and the shards it holds (`cluster_locks`), ms after the
 *  start, with the heartbeats' ages. A check prints it when its placement was not what it waited for, so its failure
 *  says whether a runner left (marked unhealthy, or its row gone) and when its shards moved (ticket 465). */
export const placementTimeline = (sqlite: string, every = 250): { readonly stop: () => ReadonlyArray<string> } => {
  const start = Date.now()
  const lines: Array<string> = []
  let last = ""
  const sample = () => {
    let now: string
    let ages = ""
    const db = new DatabaseSync(sqlite)
    try {
      db.exec("pragma busy_timeout = 1000")
      const runners = db.prepare("select address, healthy, strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', last_heartbeat) as age from cluster_runners order by address").all() as Array<{ address: string; healthy: number; age: number }>
      const locks = db.prepare("select address, count(*) as n from cluster_locks group by address order by address").all() as Array<{ address: string; n: number }>
      now = `runners ${runners.map((r) => `${r.address} ${Number(r.healthy) ? "healthy" : "UNHEALTHY"}`).join(", ") || "none"}; shards ${locks.map((l) => `${l.address} ${Number(l.n)}`).join(", ") || "none"}`
      ages = ` (heartbeat ages ${runners.map((r) => `${Number(r.age)} s`).join(", ")})`
    } catch (e) { now = `not read: ${e instanceof Error ? e.message : String(e)}` } finally { db.close() }
    if (now !== last) { lines.push(`+${Date.now() - start} ms: ${now}${ages}`); last = now }
  }
  const timer = setInterval(sample, every)
  timer.unref()
  return { stop: () => { clearInterval(timer); sample(); return lines } }
}
