/**
 * The liveness gates of the cluster tests that kill runners (`ticket27.ts` and its siblings), derived from what the
 * machine's storage does in the run, and their safety checked whatever their liveness did.
 *
 * Safety (no answer spliced from two runs, each element once and in order, an end only its run's) is checked over
 * everything heard, always: when a liveness gate is missed, or the whole run is cut off, the elements heard so far are
 * checked all the same, and printed as a result of their own. A missed gate never hides a wrong answer.
 *
 * Liveness (a call has its first element, a call ends, the runners share the shards) is gated by a bound derived from
 * a probe of the run's storage: a child process that, every 200 ms, makes one write transaction on the test's SQLite
 * file (`begin immediate`, one row, `commit`, at `synchronous = FULL` as the runners' connections are): its latency is
 * the wait for the file's write lock, behind every runner's writes, plus the commit's fsync. The gate for a step is
 *
 *     gate = base + k × min(W, W_MAX)
 *
 * - `base`: the bound on a free machine, where W is a few milliseconds (the fixed bound each gate had before);
 * - `W`: the worst probe latency seen so far in this run (a probe still in flight counts for as long as it has taken);
 * - `k`: how many commits the step waits on one after another, each of which can take as long as the probe's worst
 *   (each gate's `k` is counted where it is defined, below);
 * - `W_MAX`: the slowest storage accepted, the lease (15 s): a commit slower than that loses a runner's shards
 *   whatever the code does. So each gate has a ceiling, `base + k × W_MAX`, past which it fails as a hang however
 *   slow the storage: a storage, or a probe, that stops altogether does not widen the gates without end
 *   (`test/gates-hang.ts`).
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

/** The probe of `sqlite`'s write latency, from now until this process exits. */
export const probe = (sqlite: string) => {
  let worst = 0
  let since: number | undefined
  const samples: Array<number> = []
  const child = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(sqlite)})
    db.exec("pragma busy_timeout = 600000")
    for (;;) { try { db.exec("pragma journal_mode = wal"); break } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10) } }
    db.exec("pragma synchronous = full")
    db.exec("create table if not exists t_probe (k integer primary key, at real not null)")
    const once = () => {
      process.stdout.write("s\\n")
      const t = performance.now()
      db.exec("begin immediate"); db.prepare("insert or replace into t_probe (k, at) values (1, ?)").run(Date.now()); db.exec("commit")
      process.stdout.write("e " + (performance.now() - t) + "\\n")
      setTimeout(once, 200)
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
      else if (l.startsWith("e ")) { const ms = Number(l.slice(2)); samples.push(ms); worst = Math.max(worst, ms); since = undefined }
    }
  })
  /** The worst latency so far, a probe in flight counting for how long it has taken. */
  const w = () => Math.max(worst, since === undefined ? 0 : performance.now() - since)
  return {
    worst: w,
    /** Whether the storage is slower than any accepted (W at `W_MAX`): a gate missed now is a hang. */
    hung: () => w() >= W_MAX,
    /** `base + k × min(W, W_MAX)`, in ms. */
    gate: (base: number, k: number) => base + k * Math.min(w(), W_MAX),
    /** The probe's account: its commits, their median and worst. */
    summary: () => {
      const s = [...samples].sort((a, b) => a - b)
      const median = s.length === 0 ? 0 : s[Math.floor(s.length / 2)]!
      return `storage probe: ${s.length} commits, median ${Math.round(median)} ms, worst ${Math.round(w())} ms${w() >= W_MAX ? ` (at least W_MAX, ${W_MAX} ms: hung)` : ""}`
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
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}: liveness, within gates of base + k × ${Math.round(Math.min(gauge.worst(), W_MAX))} ms`)
  else console.log(`not ok - ${name}: liveness or a control (gates: base + k × ${Math.round(Math.min(gauge.worst(), W_MAX))} ms${gauge.hung() ? ", at their ceiling: the storage hung" : ""})\n  ${String(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
  return safety.length > 0 || !Exit.isSuccess(exit)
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
