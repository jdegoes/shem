/**
 * The liveness gates of the cluster tests that kill runners (`ticket27.ts` and its siblings), derived from what the
 * machine's storage does in the run, and their safety checked whatever their liveness did.
 *
 * Safety (no answer spliced from two runs, each element once and in order, an end only its run's) is checked over
 * everything heard, always: when a liveness gate is missed, or the whole run is cut off, the elements heard so far are
 * checked all the same, and printed as a result of their own. A missed gate never hides a wrong answer.
 *
 * Liveness (a call has its first element, a call ends, the runners share the shards) is gated by a bound derived from
 * a probe of the run's storage: a child process that, at random times 100 to 300 ms apart, makes one write transaction
 * on the test's SQLite file (`begin immediate`, one row, `commit`, at `synchronous = FULL` as the runners' connections
 * are), asking for the lock as the provider's writes do: with no busy timeout, again after a pause of 2 ms doubling to
 * 50. Each probe records:
 *
 * - whether the file's write lock was held when it asked (its first `begin immediate`, with no busy timeout, met
 *   SQLITE_BUSY): the fraction held over the run is the lock's occupancy `ρ` (probes at random times see the time
 *   average);
 * - its hold, from taking the lock to its commit's end: the lock's service time for one commit; their mean is `h`, and
 *   `C = 1 / h` the file's capacity in commits a second;
 * - its latency, from asking to its commit's end: their mean is `M`, the wait a commit met.
 *
 * A commit's expected wait is `E = max(h / (1 − ρ), M)`: the wait of one server's queue at occupancy ρ, with service
 * time h, or the wait measured if longer (the runners' commits hold the lock longer than the probe's one row: in ticket
 * 27 under load 200 to 600 ms against its 70). The gate for a step is
 *
 *     gate = base + k × min(L, W_MAX),   L = max(E, the probe in flight's time so far)
 *
 * - `base`: the bound on a free machine, where L is a few milliseconds (the fixed bound each gate had before);
 * - `k`: how many commits the step waits on one after another (each gate's `k` is counted where it is defined, below);
 * - `W_MAX`: the slowest storage accepted, the lease (15 s, decision 430): a commit slower than that loses a runner's
 *   shards whatever the code does. So each gate has a ceiling, `base + k × W_MAX`. A probe still in flight counts for
 *   as long as it has taken, so a storage, or a probe, that stops altogether reaches the ceiling and fails there as a
 *   hang (`test/gates-hang.ts`).
 *
 * A step that misses its gate is a liveness failure, said with ρ and C. Once E reaches the lease the storage is
 * saturated: more is asked of the file than it commits, a runner's lease cannot be kept, and a gate missed then fails
 * saying so ("storage saturated", with ρ, h, C and E); a run that ends saturated fails its liveness so, though every
 * step met its gate. Before, the per-commit bound was the worst probe latency seen:
 * SQLite's busy handler is not fair, and on a file whose lock was held 98% of the time it left one probe waiting 85 s,
 * so every gate stood at its ceiling and the run read as a hang (ticket 27 under load; `test/gates-derive.ts`).
 *
 * A gate is read when it is checked, so a storage slowing mid-run widens the gates still to come, up to its ceiling.
 */
import { spawn } from "node:child_process"
import { Effect, Exit, Fiber } from "effect"

/** A first element of a call: the caller's save of the request, the shard's fencing take, the actor's or the run's
 *  first saves (two), the element's reply: 5 commits. */
export const K_FIRST = 5
/** A call's end through a runner's death: its first element (5), the handover once the dead runner's locks expire
 *  (the acquire and the fencing take, 2), the run again to its first element (5), its end and its reply (2): 14. The
 *  lease's expiry itself is time, not commits: it is in the base. */
export const K_CALL = 14
/** The runners sharing the shards as assigned: each child's registration (1), the releases of what it is due (one
 *  batch, 1), its acquire (1), the fencing of nothing (no call yet), each made again within an interval if missed
 *  behind a busy file (×2): 6. */
export const K_SHARE = 6
/** Runs stopping, and their keys leaving the store, after their calls ended: the stop's save (1), the turn's saves
 *  (2), the reply (1): 4. */
export const K_SETTLE = 4
/** A whole run: the sharing, a call, the settling, one after another: 24. */
export const K_ALL = K_SHARE + K_CALL + K_SETTLE
/** The slowest storage accepted (one commit): the lease, `shardingDefaults`' 15 s. */
export const W_MAX = 15_000

/** One probe: its latency (asking to its commit's end), its hold (taking the lock to its commit's end), and whether the
 *  lock was held when it asked (1) or not (0). */
export interface Sample { readonly latency: number; readonly hold: number; readonly busy: number }
/** What the probes so far say of the file's write lock (see above), a probe in flight `inFlight` ms so far. */
export const derive = (samples: ReadonlyArray<Sample>, inFlight: number) => {
  const n = samples.length
  const rho = n === 0 ? 0 : samples.reduce((a, s) => a + s.busy, 0) / n
  const h = n === 0 ? 0 : samples.reduce((a, s) => a + s.hold, 0) / n
  const m = n === 0 ? 0 : samples.reduce((a, s) => a + s.latency, 0) / n
  const queued = rho >= 1 ? Infinity : h / (1 - rho)
  const expected = Math.max(queued, m)
  const saturated = n > 0 && expected >= W_MAX
  const l = Math.max(expected, inFlight)
  const fmt = (ms: number) => Number.isFinite(ms) ? `${Math.round(ms)} ms` : "unbounded"
  const state = `ρ ${rho.toFixed(2)}, h ${h.toFixed(1)} ms, C ${h > 0 ? (1000 / h).toFixed(1) : "unbounded"} commits/s, E ${fmt(expected)} a commit`
  return {
    rho, h, expected, saturated, l, state,
    /** Why a gate missed now was missed: the storage hung, or saturated, or neither (a liveness failure). */
    why: inFlight >= W_MAX ? `the storage hung: a probe in flight ${Math.round(inFlight)} ms (${state})`
      : saturated ? `storage saturated: ${state}, at least the lease (${W_MAX} ms)` : `liveness: missed at ${state}`
  }
}

/** The probe of `sqlite`'s write lock, from now until this process exits. */
export const probe = (sqlite: string) => {
  let worst = 0
  let since: number | undefined
  const samples: Array<number> = []
  const probes: Array<Sample> = []
  const child = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(sqlite)})
    // (the lock asked for with no busy timeout, and asked again after a pause of 2 ms doubling to 50, as the provider's
    // writes ask: in SQLite's busy handler, whose sleeps grow to 100 ms, the probe lost the lock to every runner's quicker
    // tries and waited up to 93 s, 2 to 12 commits in a 100 s run, ticket 27 under load)
    db.exec("pragma busy_timeout = 0")
    const isBusy = (e) => /locked|busy/i.test(String(e))
    const retried = (sql) => { for (let pause = 2;; pause = Math.min(pause * 2, 50)) { try { db.exec(sql); return } catch (e) { if (!isBusy(e)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause) } } }
    retried("pragma journal_mode = wal")
    db.exec("pragma synchronous = full")
    retried("create table if not exists t_probe (k integer primary key, at real not null)")
    const put = db.prepare("insert or replace into t_probe (k, at) values (1, ?)")
    const once = () => {
      process.stdout.write("s\\n")
      const t = performance.now()
      let busy = 0, pause = 2
      const attempt = () => {
        try { db.exec("begin immediate") } catch (e) {
          if (!isBusy(e)) throw e
          busy = 1; setTimeout(attempt, pause); pause = Math.min(pause * 2, 50); return
        }
        const took = performance.now()
        put.run(Date.now()); db.exec("commit")
        const end = performance.now()
        process.stdout.write("e " + (end - t) + " " + (end - took) + " " + busy + "\\n")
        setTimeout(once, 100 + Math.random() * 200)
      }
      attempt()
    }
    once()`], { stdio: ["ignore", "pipe", "inherit"] })
  child.unref()
  ;(child.stdout as unknown as { unref?: () => void }).unref?.()
  process.on("exit", () => { if (child.exitCode === null) child.kill("SIGKILL") })
  let buffered = ""
  child.stdout!.on("data", (d: Buffer) => {
    buffered += d.toString()
    const lines = buffered.split("\n")
    buffered = lines.pop()!
    for (const l of lines) {
      if (l === "s") since = performance.now()
      else if (l.startsWith("e ")) {
        const [ms, hold, busy] = l.slice(2).split(" ").map(Number) as [number, number, number]
        samples.push(ms); worst = Math.max(worst, ms); since = undefined
        probes.push({ latency: ms, hold, busy })
      }
    }
  })
  const inFlight = () => since === undefined ? 0 : performance.now() - since
  const now = () => derive(probes, inFlight())
  return {
    /** The per-commit bound so far, `L` (ms). */
    worst: () => now().l,
    /** What the probes say of the lock so far (ρ, h, C, E), and why a gate missed now was missed. */
    state: () => now().state,
    why: () => now().why,
    saturated: () => now().saturated,
    rho: () => now().rho,
    expected: () => now().expected,
    /** Whether the storage stopped (the probe in flight at `W_MAX`): a gate missed now is a hang. */
    hung: () => inFlight() >= W_MAX,
    /** `base + k × min(L, W_MAX)`, in ms. */
    gate: (base: number, k: number) => base + k * Math.min(now().l, W_MAX),
    /** The probe's account: its commits, their median and worst latency, and the lock's occupancy and capacity. */
    summary: () => {
      const s = [...samples].sort((a, b) => a - b)
      const median = s.length === 0 ? 0 : s[Math.floor(s.length / 2)]!
      return `storage probe: ${s.length} commits, median ${Math.round(median)} ms, worst ${Math.round(Math.max(worst, inFlight()))} ms; ${now().state}${now().saturated ? " (saturated)" : ""}`
    }
  }
}
export type Probe = ReturnType<typeof probe>

/** Marks a step cut off at its gate. */
export class Gated extends Error {
  constructor(readonly ms: number) { super(`not done within its gate, ${Math.round(ms)} ms`) }
}
/** `effect`, cut off (failing with `Gated`) once it has taken longer than `gate()`, read as it runs. */
export const within = <A, E, R>(effect: Effect.Effect<A, E, R>, gate: () => number): Effect.Effect<A, E | Gated, R> => Effect.gen(function* () {
  const start = performance.now()
  const fiber = yield* Effect.forkChild(effect)
  for (;;) {
    const done = fiber.pollUnsafe()
    if (done !== undefined) return yield* done
    const g = gate()
    // (interrupted without waiting for it to end: a step stuck in a hang must not hold its gate up too)
    if (performance.now() - start > g) { yield* Effect.forkDetach(Fiber.interrupt(fiber)); return yield* Effect.fail(new Gated(g)) }
    yield* Effect.sleep(50)
  }
})
/** Waits until `done()`, or its gate has passed; answers whether it is done, and the gate. */
export const until = (done: () => boolean, gate: () => number): Effect.Effect<{ readonly done: boolean; readonly ms: number }> => Effect.gen(function* () {
  const start = performance.now()
  for (;;) {
    if (done()) return { done: true, ms: gate() }
    const g = gate()
    if (performance.now() - start > g) return { done: done(), ms: g }
    yield* Effect.sleep(50)
  }
})

/** Prints the two results of a run: its safety (over what was heard, always) and its liveness and controls (the run's
 *  exit); answers whether either failed. */
export const report = (name: string, safety: ReadonlyArray<string>, exit: Exit.Exit<unknown, unknown>, gauge: Probe, kept = "every answer heard one run's, each element once, in order, its end that run's"): boolean => {
  console.log(`# ${gauge.summary()}`)
  if (safety.length === 0) console.log(`ok - ${name}: safety (${kept})`)
  else console.log(`not ok - ${name}: safety\n  ${safety.join("\n  ")}`)
  // (a run on a saturated storage fails its liveness, though every step met its gate: the lease cannot be kept)
  const live = Exit.isSuccess(exit) && !gauge.saturated()
  if (Exit.isSuccess(exit) && !live) console.log(`not ok - ${name}: liveness (${gauge.why()})`)
  else if (live) console.log(`ok - ${name}: liveness, within gates of base + k × ${Math.round(Math.min(gauge.worst(), W_MAX))} ms (${gauge.state()})`)
  else if (!Exit.isSuccess(exit)) console.log(`not ok - ${name}: liveness or a control (gates: base + k × ${Math.round(Math.min(gauge.worst(), W_MAX))} ms; ${gauge.why()})\n  ${String(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
  return safety.length > 0 || !live
}

/** How a call ended, as the tests record it: `result <value>`, `interrupted`, `gated ...` (cut off at its gate:
 *  liveness), or `failed <cause>`. */
export const endOf = (x: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(x)) return `result ${String(x.value)}`
  if (String(x.cause).includes("not done within its gate")) return `gated (${String(x.cause).split("\n")[0]})`
  return Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}`
}
/** A call not yet answered, as far as liveness goes: not ended, or cut off at its gate. */
export const unanswered = (end: string | undefined): boolean => end === undefined || end.startsWith("gated")

/** What a call heard (`what`, its elements, its end). */
interface HeardRun { readonly what: string; readonly elements: ReadonlyArray<string>; readonly end?: string | undefined }
/** The safety of streaming calls whose elements name their run (`<runner>:<run>:<i>`, `count` of them): every
 *  answer one run's elements, each once, in order, and a result only that run's, after all of them; an end that is
 *  not a result is interruption (or none yet, or cut off: liveness). */
export const runsSafety = (heard: ReadonlyArray<HeardRun>, count: number): Array<string> => {
  const wrong: Array<string> = []
  const runOf = (e: string) => e.split(":").slice(0, 2).join(":")
  for (const h of heard) {
    const runs = [...new Set(h.elements.map(runOf))]
    if (runs.length > 1) { wrong.push(`${h.what} spliced runs ${runs.join(" and ")}: ${h.elements.join(" ")}`); continue }
    const want = h.elements.map((_, i) => `${runs[0]}:${i + 1}`)
    if (h.elements.join(" ") !== want.join(" ")) wrong.push(`${h.what} heard ${h.elements.join(" ")}, not one run's elements in order, each once`)
    if (h.end?.startsWith("result ")) {
      if (h.end !== `result ${runs[0]}` || h.elements.length !== count) wrong.push(`${h.what} ended ${h.end} after ${h.elements.join(" ")}`)
    } else if (h.end !== "interrupted" && !unanswered(h.end)) wrong.push(`${h.what} ended ${h.end}`)
  }
  return wrong
}
/** The safety of calls answered `result <run>|<words taken>`: a result is the whole input, each once, in order; an
 *  end that is no result is no answer (liveness), but for a failure. */
export const wordsSafety = (heard: ReadonlyArray<HeardRun>, words: ReadonlyArray<string>): Array<string> => {
  const wrong: Array<string> = []
  for (const h of heard) {
    const m = /^result (\S+)\|(.*)$/.exec(h.end ?? "")
    if (m === null) { if (h.end?.startsWith("failed") || h.end?.startsWith("result")) wrong.push(`${h.what} ended ${h.end}`); continue }
    if (m[2] !== words.join(",")) wrong.push(`${h.what}'s run ${m[1]} got ${m[2] || "nothing"}, not ${words.join(",")}`)
  }
  return wrong
}
