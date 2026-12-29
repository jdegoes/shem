// CU's bounds (test/output-gate.ts, ticket 143), term by term from the code that runs, none measured: each retry's
// delay of a turn the store refused, on memory and SQLite (core's retryBlocked) and on Cluster (Effect Cluster's entity
// restart), read from the built files that run; the hang guard for steps with no wait in any source; and CU's limit,
// the waits it can wait out plus the guard. Imported by test/output-gate.ts and test/output-gate-mutants.mjs.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

/** A provider CU runs on. */
export type Where = "memory" | "SQLite" | "Cluster"
/** The hang guard, in milliseconds: the deadline for silence (no store operation of any key) in a step with no wait in
 *  any source (a call's own work, a provider's start), which no derivation bounds. It judges nothing: when it fires the
 *  step has hung. Its value is Golem's test.sh `HANG_GUARD` (4 minutes, ticket 181); core and Cluster have no test.sh. */
export const HANG_GUARD_MS = 4 * 60_000
/** A pattern in a file of the code that runs, its groups as numbers; not found, CU's bounds cannot be derived. */
const fromSource = (url: URL, what: string, pattern: RegExp): ReadonlyArray<number> => {
  const m = readFileSync(url, "utf8").match(pattern)
  if (m === null) throw new Error(`CU's bounds: ${what} not found in ${fileURLToPath(url)} (the code changed: derive it again)`)
  return m.slice(1).map(Number)
}
/** The delays before each retry of a turn the store refused, in order, on `where`, for a `RefusedTurnWait` of `wait`:
 *  memory and SQLite, core's `retryBlocked` (its first pause, then doubled up to max(200, RefusedTurnWait), reset once a
 *  run is saved); Cluster, Effect Cluster's restart of an entity whose handler died (`defaultRetryPolicy`, which
 *  shem-cluster does not replace: min(exponential(base, factor), spaced), reset on success). */
export const retryDelays = (where: Where, wait: number, n: number): ReadonlyArray<number> => {
  if (where === "Cluster") {
    const [base, factor, cap] = fromSource(new URL("./cluster/internal/entityManager.js", import.meta.resolve("effect")), "Effect Cluster's defaultRetryPolicy",
      /const defaultRetryPolicy = .*Schedule\.exponential\((\d+), ([\d.]+)\).*Schedule\.spaced\("(\d+) seconds"\)/)
    return Array.from({ length: n }, (_, i) => Math.min(base! * factor! ** i, cap! * 1000))
  }
  const [first] = fromSource(new URL("./internal/local.js", import.meta.resolve("shem")), "core's retryBlocked first pause", /const pause = this\.blockedPause\.get\(k\) \?\? (\d+);/)
  const [factor, floor] = fromSource(new URL("./internal/local.js", import.meta.resolve("shem")), "core's retryBlocked next pause",
    /this\.blockedPause\.set\(k, Math\.min\(pause \* (\d+), Math\.max\((\d+), this\.refusedTurnWait\)\)\);/)
  const out: Array<number> = []
  for (let d = first!; out.length < n; d = Math.min(d * factor!, Math.max(floor!, wait))) out.push(d)
  return out
}
/** The event loop's own clock (ms), the one Node starts a timer on and fires it by (a timer's `_idleStart`: the loop's
 *  cached time, taken at the start of the loop's turn). A refusal read on it is no later than the retry timer its
 *  refusal starts, and a retry read on it no earlier than that timer's end, so the gap between them is at least the
 *  timer's delay. On `performance.now()` a refusal is read later than its timer's start, by the turn's work before it,
 *  and a retry looked early. */
export const loopNow = (): number => {
  // (`_idleStart` is Node's internal field, not API: read on Node v26.0.0. A Node without it fails CU by name, never
  // reading undefined as a time)
  const t = setTimeout(() => {}, 0) as unknown as { _idleStart?: unknown }
  clearTimeout(t as never)
  if (typeof t._idleStart !== "number") throw new Error(`CU's clock: this Node (${process.version}) has no timer _idleStart (read on v26.0.0): the event loop's clock cannot be read`)
  return t._idleStart
}
/** CU's `RefusedTurnWait`. */
export const CU_WAIT = 300
/** How many refusals CU waits for on each provider, at most: those within `RefusedTurnWait` (each retry at least its
 *  delay after the one before), one after its caller heard, and two while the later message waits; then one retry
 *  applied, the store recovered. */
export const cuTries = (where: Where): number => {
  const d = retryDelays(where, CU_WAIT, 64)
  let within = 1, sum = 0
  while (sum + d[within - 1]! < CU_WAIT) { sum += d[within - 1]!; within++ }
  return within + 1 + 2 + 1
}
/** CU's child limit: on each provider every delay it can wait out, and `RefusedTurnWait`, then the hang guard once.
 *  (250 893.75 ms with CU_WAIT 300: memory and SQLite 300 + 200 + 5 × 300, Cluster 300 + 500 + 750 + 1125 + 1687.5 +
 *  2531.25, and 240 000.) The manifest's `deadline` for output-gate (seconds a file may print nothing) is derived from it:
 *  the file's parent prints each check's lines when its child ends, so its longest silence is its longest child, CU's,
 *  killed at this limit plus the parent's 2 s kill grace (output-gate.ts, `limit + 2_000`); the other checks' children
 *  print before CU's starts, so they add no silence to it. 250 893.75 + 2000 ms, rounded up: 253 s. */
export const cuLimit = (): number => (["memory", "SQLite", "Cluster"] as const).reduce((t, w) => t + CU_WAIT + retryDelays(w, CU_WAIT, cuTries(w)).reduce((a, b) => a + b, 0), 0) + HANG_GUARD_MS
