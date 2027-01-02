/**
 * The liveness gates of the cluster tests that kill runners (`ticket27.ts` and its siblings), derived from what the
 * machine's storage does in the run, and their safety checked whatever their liveness did.
 *
 * Safety (no answer spliced from two runs, each element once and in order, an end only its run's) is checked over
 * everything heard, always: when a liveness gate is missed, or the whole run is cut off, the elements heard so far are
 * checked all the same, and printed as a result of their own. A missed gate never hides a wrong answer.
 *
 * Liveness (a call has its first element, a call ends, the runners share the shards) is gated by a bound derived from
 * a probe of the run's storage: a child process that, once in each 200 ms slot of the run, at a time uniform over the
 * slot (stratified sampling), makes one write transaction
 * on the test's SQLite file (`begin immediate`, one row, `commit`, at `synchronous = FULL` as the runners' connections
 * are), asking for the lock with no busy timeout, and again every 2 ms while it is held, saying it waits as the
 * provider's writes do (shem-cluster.ts, `Turn`); a sample that comes while a probe still waits finds the lock held,
 * up to its last ask that found it held, and a sample whose state at its time is not known is not counted (`probe`).
 * Too few samples leave the bound unknown: the probe is too sparse, says so, and its gates are read at their
 * ceilings (`derive`, `gateOf`, `report`). What it measures:
 *
 * - whether the file's write lock was held at each sample (a probe's first `begin immediate`, with no busy timeout,
 *   met SQLITE_BUSY, or a probe was in flight at that time): the fraction held is the lock's occupancy `ρ` over the
 *   probe's window, its slots, by definition: each slot's sample is uniform over it, so `ρ` is an unbiased estimate
 *   of the occupancy over the slots, however the holders' commits are timed, its variance at most the binomial's,
 *   `ρ(1 − ρ) / n` over `n` samples (test/gates-derive.ts GD2). The occupancy is every holder's, the probe's own
 *   commits included: a runner's commit waits behind them as behind any other. A gate reads ρ over the whole run
 *   so far, not the step it gates: the step's commits wait behind the run's load, and a step of a few seconds has
 *   too few samples (at ρ 0.9, 10 s give σ 0.04, and E, `h / (1 − ρ)`, moves ±40% with it);
 * - the file's commits, by every process, counted from its write-ahead log (`walCommits`): X a second; the lock's
 *   service time, the time it is held per commit, is `h = ρ / X`, and `C = 1 / h` the file's capacity in commits a
 *   second. (The probe's own one-row hold stood for it before: in ticket 27 under load 135 to 208 ms, against the
 *   runners' 412 ms, so E read a third of the wait a commit met);
 * - each probe's latency, from asking to its commit's end: their mean is `M`, the wait a commit met;
 * - each wait of a runner's write for its process's one connection, as each runner says it (`accountLoops`): their
 *   mean is `Q`, the wait a commit meets behind its own process's queue before it can ask for the lock at all. The
 *   probe, a process of its own, never meets it: under load a runner's connection made one write in about 2 s, each
 *   behind the others queued on it (ticket 27, decision 447), and E counted none of that.
 *
 * - each read of the runners' message read loops, as each runner says it (`accountLoops`, in a file beside the
 *   test's: when it began, how long it took, what it found): a message handed to a runner through its read loop waits
 *   for the next read to begin and for that read, which claims it, to end. That is the iteration `I`: the mean wait
 *   from a moment at random to the next read's start (`Σc² / 2Σc`, over the gaps c between one loop's reads), plus the
 *   mean read that found messages (`loopIteration`). Under load a read that found messages took 4.3 s at the median
 *   (ticket 27): it waits for the connection behind the process's other writes, then for the lock, as no single
 *   commit does, so a hop is not a commit.
 *
 * A commit's expected wait is `E = max(h / (1 − ρ), M) + Q`: the wait of one server's queue at occupancy ρ, with
 * service time h, or the wait measured if longer, after its wait behind its own process's queue. The gate for a step is
 *
 *     gate = base + k × min(L, W_MAX) + hops × min(I, W_MAX),   L = max(E, the probe in flight's time so far)
 *
 * - `base`: the bound on a free machine, where L is a few milliseconds (the fixed bound each gate had before);
 * - `k`: how many commits the step waits on one after another, and `hops`, how many messages it waits on, one after
 *   another, each delivered through its receiver's read loop (each gate's `k` and `hops` are counted where they are
 *   defined, below);
 * - `W_MAX`: the slowest storage accepted, the lease (15 s, decision 430): a commit slower than that loses a runner's
 *   shards whatever the code does. So each gate has a ceiling, `base + (k + hops) × W_MAX`. A probe still in flight counts for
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
 *
 * While the probe is too sparse to put the bound a commit within a factor of 2 (`derive`'s `sparse`), no estimate
 * narrows a gate: it is read at its ceiling, `base + (k + hops) × W_MAX`, which no sample is needed for, and the run's
 * liveness is judged by its own progress: every step done within its gate, or a step that was not (ticket 593). A
 * probe's density depends on the machine: under load ρ nears 1, where `h / (1 − ρ)` needs the most samples, and its
 * own holds grow, raising its shortest slot, so a loaded run was too sparse however long it ran, and gave no verdict.
 * The ceiling's cost: early in a run, or under load, a slow step that finishes within it passes (decision 1404).
 */
import { appendFileSync, closeSync, openSync, readSync } from "node:fs"
import { spawn } from "node:child_process"
import { Cause, Effect, Exit, Fiber } from "effect"
import { unavailableIn } from "shem/provider"
import { TURN_SUFFIX } from "../src/shem-cluster.js"

/**
 * The storage stalls this process logged, as its own log says them (ticket 324): each line it writes to stdout or
 * stderr that says the shard lock storage is unhealthy, or a `LockTimeoutError`, kept with when it was written. A
 * liveness failure that missed its gate at no saturation says the first one inside its probe's window (`stallIn`,
 * `report`): the stall it saw, read from the run's own log, never inferred. A line that quotes a stall already said
 * (a failure's own `storage stalled:` clause) is not one.
 */
export interface Stall { readonly at: number; readonly wall: string; readonly line: string }
const stalls: Array<Stall> = []
export const STALL = /Shard lock storage is (still )?unhealthy|LockTimeoutError/
// eslint-disable-next-line no-control-regex
const ansi = /\u001b\[[0-9;]*m/g
/** Notes the stalls in `text`, written at `at` (performance.now()). Every write of this process passes here. */
export const noteStalls = (text: string, at = performance.now()) => {
  for (const raw of text.split("\n")) {
    const line = raw.replace(ansi, "").trim()
    if (line === "" || line.includes("storage stalled:") || !STALL.test(line)) continue
    stalls.push({ at, wall: new Date(performance.timeOrigin + at).toISOString(), line: line.slice(0, 200) })
  }
}
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream) as (...a: Array<unknown>) => boolean
  stream.write = ((chunk: unknown, ...rest: Array<unknown>) => {
    try { noteStalls(typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString() : "") } catch { /* a note never fails a write */ }
    return write(chunk, ...rest)
  }) as typeof stream.write
}
/** The first stall noted from `from` to `to` (performance.now()), or undefined. */
export const stallIn = (from: number, to: number): Stall | undefined => stalls.find((x) => x.at >= from && x.at <= to)
/** `why`, a liveness failure's reason, with the stall seen in the probe's window from `from` to now added when it is a
 *  plain miss (not hung, sparse or saturated, which say their condition already). */
export const withStall = (why: string, from: number, to = performance.now()): string => {
  const x = stallIn(from, to)
  return x !== undefined && why.startsWith("liveness: missed") ? `${why}; storage stalled: ${x.line}, at ${x.wall} (${Math.round(x.at - from)} ms into the window)` : why
}

/** What a step waits on, one after another: `commits`, and `hops`, messages each delivered through a read loop. */
export interface Step { readonly commits: number; readonly hops: number }
const claim = /^the claim of /
/** The step that waits on `path`'s entries: each a commit, but a claim, which is a hop (`loopIteration`). */
export const stepOf = (path: ReadonlyArray<string>): Step => ({ commits: path.filter((s) => !claim.test(s)).length, hops: path.filter((s) => claim.test(s)).length })
/**
 * The commits a first element waits on, one after another, on the longest path (an actor's method forwarding a
 * function's elements, ticket 27's `Fwd.relay`), as traced statement by statement (each message saved by its sender
 * and claimed by its receiver's read loop; each turn's store write behind the output gate). The fencing takes are no
 * commits of their own (decision 444). 5 were counted before the trace, which missed every claim and two store writes.
 */
export const FIRST_PATH = [
  "the caller's save of its call's Open",
  "the claim of the Open, by the call's runner",
  "the call's record (~call)",
  "the call's save of its Deliver to the actor",
  "the claim of the Deliver, by the actor's runner",
  "the actor's turn (its snapshot)",
  "the actor's save of its Run of the function",
  "the claim of the Run, by the function's runner",
  "the run's record (~fnrun)",
  "the run's save of its first element's Deliver to the actor",
  "the claim of that Deliver, by the actor's runner",
  "the actor's turn that emits the element"
] as const
/** A first element of a call: `FIRST_PATH`'s 8 commits and its 4 claims, each a hop. */
export const K_FIRST = stepOf(FIRST_PATH)
const plus = (...steps: ReadonlyArray<Step>): Step => ({ commits: steps.reduce((a, x) => a + x.commits, 0), hops: steps.reduce((a, x) => a + x.hops, 0) })
/** A call's end through a runner's death: its first element (`K_FIRST`), the handover once the dead runner's locks
 *  expire (the acquire, its fencing take in it: 1 commit; and the claim of the call again: 1 hop), the run again to its
 *  first element (`K_FIRST`), its end and its reply (2 commits). The lease's expiry itself is time, not commits: it is
 *  in the base. */
export const K_CALL = plus(K_FIRST, { commits: 1, hops: 1 }, K_FIRST, { commits: 2, hops: 0 })
/** The runners sharing the shards as assigned: each child's registration (1), the releases of what it is due (one
 *  batch, 1), its acquire (1), the fencing of nothing (no call yet), each made again within an interval if missed
 *  behind a busy file (×2): 6 commits. */
export const K_SHARE: Step = { commits: 6, hops: 0 }
/** Runs stopping, and their keys leaving the store, after their calls ended: the stop's save (1), the turn's saves
 *  (2), the reply (1): 4 commits. */
export const K_SETTLE: Step = { commits: 4, hops: 0 }
/** A whole run: the sharing, a call, the settling, one after another. */
export const K_ALL = plus(K_SHARE, K_CALL, K_SETTLE)
/** The slowest storage accepted (one commit): the lease, `shardingDefaults`' 15 s. */
export const W_MAX = 15_000

/** One sample of the lock: whether it was held (1) or not (0), and for a probe made then, its latency (asking to its
 *  commit's end) and its hold (taking the lock to its commit's end); a sample taken while a probe still waits has
 *  neither. */
/** A sample of the lock: held (`busy`), its probe commit's latency and hold if it made one, and its weight `w`, the
 *  length of the slot it was taken in (none: 1, equal slots), so that slots of unequal length (`probe`, densified
 *  while too sparse) still give an unbiased occupancy. */
export interface Sample { readonly latency?: number; readonly hold?: number; readonly busy: number; readonly w?: number; readonly r?: number }
/** One of the probe's commits, as it asked for the lock: when it began asking and when it took it (epoch ms), the most
 *  its retry timers fired past the delay each asked for (the scheduler's lag), and its longest refused ask (ms). */
export interface Flight { readonly asked: number; readonly took: number; readonly began: number; readonly lateBy: number; readonly refused: number }
/** How often the probe asks again for a lock it found held (ms): its asks are this far apart, plus its timers' lateness
 *  and an ask's own time. */
export const ASK_EVERY = 2
/** GD3's judgement of the probe's asking (test/gates-derive.ts), from its flights and the gaps a holder of the lock
 *  left (each `[free, next ask]`, epoch ms). A commit's asks begin at most `r` apart, from what was measured of that
 *  commit alone: ASK_EVERY, its timers' latest lateness and its longest refused ask. So a gap still open `r` after the
 *  commit began asking, and after the gap began, has one of its asks begin in it, which finds the lock free and takes
 *  it. The commit is judged against the first such gap, and is late if the ask that took the lock began after that
 *  gap's end (its start, not its return: a winning ask descheduled returns late but took the lock in the gap). How many
 *  were judged, the longest wait among them, the late ones said, and the longest ask of any commit. (Before, the
 *  run's longest refused ask was added to every commit's bound: one ask descheduled 15 ms anywhere left no 10 ms gap
 *  long enough, and GD3 judged none: ticket 476.) */
export const judgeGaps = (flights: ReadonlyArray<Flight>, gaps: ReadonlyArray<readonly [number, number]>) => {
  const ask = Math.max(0, ...flights.map((f) => f.refused))
  let judged = 0, longest = 0
  const late: Array<string> = []
  for (const f of flights) {
    const r = ASK_EVERY + f.lateBy + f.refused
    const gap = gaps.find(([a, b]) => b - Math.max(a, f.asked) >= r)
    if (gap === undefined || gap[0] > f.began) continue
    judged++
    longest = Math.max(longest, f.took - f.asked)
    if (f.began > gap[1]) late.push(`asked at +${Math.round(f.asked - gaps[0]![0])} ms, its ask that took the lock began ${Math.round(f.began - gap[1])} ms after the end of a gap of ${Math.round(gap[1] - gap[0])} ms that its asks, ${r.toFixed(1)} ms apart at most, could not miss`)
  }
  return { judged, longest, late, ask }
}
/** The file's commits, by every process, counted from its write-ahead log: how many, over how long (ms). */
export interface Rate { readonly commits: number; readonly ms: number }
/** The widest band of the per-commit bound that still gives a verdict whatever its low end: no wider than a free
 *  machine's own scatter, where the worst commit, the probe's own, took 70 ms (GD2). */
export const BAND_FREE = 100
/** What the probes so far say of the file's write lock (see above), a probe in flight `inFlight` ms so far, and the
 *  file's commits meanwhile (`rate`): its service time is the time the lock is held per commit, `ρ / X` (X the commits
 *  a second), or, with no commits counted, the probe's own hold.
 *
 *  Whether the samples are too few for a verdict (`sparse`): `ρ` is a fraction of `n` samples, and E, through
 *  `h / (1 − ρ)`, moves with it, the more the nearer ρ is to 1 (at ρ 0.9, σ 0.04 moves E ±40%). The bound a gate reads,
 *  `min(E, W_MAX)`, is taken at both ends of ρ's 2σ band, `ρ' ± 2√(ρ'(1 − ρ')/n)`, `ρ'` with half a sample added to
 *  each side (`(held + ½) / (n + 1)`, so that no sample held, or every one, still has a band). Wider than its low end
 *  and than `BAND_FREE`, the bound is not known to a factor of 2, and no gate is read from it: the probe is too
 *  sparse, says so, and each gate is its ceiling (`gateOf`, `report`), never a silently wide gate. A band whose low end is the lease is saturated
 *  whatever ρ is in it; a probe in flight for the lease is a hang, whatever the samples. */
export const derive = (samples: ReadonlyArray<Sample>, inFlight: number, rate?: Rate, behind = 0) => {
  const n = samples.length
  const made = samples.filter((s) => s.latency !== undefined && s.hold !== undefined)
  // (each sample weighs its slot's length: the slots stratify the window, so the weighted fraction held is unbiased
  // however long each slot was; its variance is the binomial's over the effective number of samples, (Σw)² / Σw², which
  // is n itself when every slot is as long, ticket 313)
  const weight = samples.reduce((a, s) => a + (s.w ?? 1), 0)
  // (and the probe's own holds are the lock held, as any writer's: a runner's commit waits on them as on the others'.
  // A sample the probe commits on makes its own hold after it, in the rest of its slot, where no sample of that slot
  // can fall: that time is the lock held and known exactly, so it is counted as it was held, `r` ms a commit,
  // ticket 596. Uncounted, ρ read low by about the flights begun on a free sample times half a slot each: at GD2's
  // 40% and the probe's own commits held 60 ms by disk load, z −3 by order, GD11)
  const held = samples.reduce((a, s) => a + s.busy * (s.w ?? 1) + (s.r ?? 0), 0)
  const effective = n === 0 ? 0 : weight * weight / samples.reduce((a, s) => a + (s.w ?? 1) ** 2, 0)
  const rho = n === 0 ? 0 : held / weight
  const own = made.length === 0 ? 0 : made.reduce((a, s) => a + s.hold!, 0) / made.length
  const m = made.length === 0 ? 0 : made.reduce((a, s) => a + s.latency!, 0) / made.length
  const service = (r: number) => rate !== undefined && rate.commits > 0 && r > 0 ? r * rate.ms / rate.commits : own
  const at = (r: number) => Math.max(r >= 1 ? Infinity : service(r) / (1 - r), m) + behind
  const h = service(rho)
  const expected = at(rho)
  const saturated = n > 0 && expected >= W_MAX
  const l = Math.max(expected, inFlight)
  const hung = inFlight >= W_MAX
  const half = n === 0 ? 1 : weight / n
  const mid = (held + 0.5 * half) / (weight + half), spread = n === 0 ? 1 : 2 * Math.sqrt(mid * (1 - mid) / effective)
  const low = Math.min(at(Math.max(0, mid - spread)), W_MAX), high = Math.min(at(Math.min(1, mid + spread)), W_MAX)
  const sparse = !hung && (n === 0 || high - low > Math.max(low, BAND_FREE))
  const fmt = (ms: number) => Number.isFinite(ms) ? `${Math.round(ms)} ms` : "unbounded"
  const state = `ρ ${rho.toFixed(2)}, h ${h.toFixed(1)} ms, C ${h > 0 ? (1000 / h).toFixed(1) : "unbounded"} commits/s, Q ${Math.round(behind)} ms, E ${fmt(expected)} a commit`
  return {
    rho, h, expected, saturated, l, state, sparse,
    /** Why a gate missed now was missed, or gives no verdict: the storage hung, or the probe is too sparse, or the
     *  storage saturated, or none of these (a liveness failure). */
    why: hung ? `the storage hung: a probe in flight ${Math.round(inFlight)} ms (${state})`
      : sparse ? `probe too sparse: ${n} samples put the bound a commit between ${fmt(low)} and ${fmt(high)} (ρ's 2σ band), not known to a factor of 2 (${state})`
      : saturated ? `storage saturated: ${state}, at least the lease (${W_MAX} ms)` : `liveness: missed at ${state}`
  }
}

/**
 * The commits made to a file in WAL mode from now on, by every process, counted from its write-ahead log: each frame
 * that ends a transaction has a nonzero commit size (bytes 4 to 8 of its 24-byte header), and the frames of the log's
 * present generation carry its header's salts (bytes 16 to 24 of the 32-byte header; a checkpoint's restart writes new
 * salts, and frames are written again from the start). Read as far as it was written each time it is asked.
 */
export const walCommits = (path: string): (() => number) => {
  const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs")
  let salts = "", offset = 32, counted = 0, fd: number | undefined
  const head = Buffer.alloc(32), frame = Buffer.alloc(24)
  return () => {
    try {
      fd ??= fs.openSync(path, "r")
      if (fs.readSync(fd, head, 0, 32, 0) < 32) return counted
      const page = head.readUInt32BE(8), now = head.toString("hex", 16, 24)
      // (the log at the start of a generation the probe has not read: from its first frame; frames before the probe
      // began, in the generation it began in, are not counted)
      const first = salts === ""
      if (now !== salts) { salts = now; offset = 32 }
      for (;;) {
        if (fs.readSync(fd, frame, 0, 24, offset) < 24 || frame.toString("hex", 8, 16) !== salts) break
        if (!first && frame.readUInt32BE(4) !== 0) counted++
        offset += 24 + page
      }
    } catch { /* (no log yet: none counted) */ }
    return counted
  }
}

/** The file beside a test's SQLite file where its runners account for their read loops' reads (`accountLoops`). */
export const LOOPS_SUFFIX = "-shem-loops"
/** One read of a runner's message read loop: its process, when it began (epoch ms), how long it took, what it found. */
export interface LoopRead { readonly pid: number; readonly start: number; readonly ms: number; readonly found: number }
/**
 * In a runner process of a test: account for each read of its message read loops, and each wait of its writes for
 * the process's connection (a holder of the normal queue, not lent it: the provider's test hooks, beside any other
 * set), in the file beside `sqlite` (`LOOPS_SUFFIX`), one line each (`c <pid> <wait>` for a wait).
 */
export const accountLoops = (sqlite: string): void => {
  const key = Symbol.for("shem/cluster/testing")
  const g = globalThis as { [k: symbol]: unknown }
  type Hooks = {
    loop?: (start: number, preEnd: number, end: number, shards: number, requests: ReadonlyArray<string>) => void
    conn?: (queue: string, lent: boolean, asked: number, given: number) => void
  }
  const hooks = (g[key] ?? {}) as Hooks
  const other = hooks.loop, otherConn = hooks.conn
  const file = sqlite + LOOPS_SUFFIX
  const put = (line: string) => { try { appendFileSync(file, line) } catch { /* (the test's directory gone: nothing to account to) */ } }
  g[key] = { ...hooks,
    loop: (start: number, preEnd: number, end: number, shards: number, requests: ReadonlyArray<string>) => {
      other?.(start, preEnd, end, shards, requests)
      put(`${process.pid} ${(performance.timeOrigin + start).toFixed(1)} ${(end - start).toFixed(1)} ${requests.filter((r) => !r.startsWith("FAILED")).length}\n`)
    },
    conn: (queue: string, lent: boolean, asked: number, given: number) => {
      otherConn?.(queue, lent, asked, given)
      if (queue === "normal" && !lent) put(`c ${process.pid} ${(given - asked).toFixed(1)}\n`)
    } }
}
/** A commit's mean wait behind its own process's queue (ms): the mean of the runners' writes' waits for their
 *  connection (`accountLoops`); 0 with none yet. */
export const behindQueue = (waits: ReadonlyArray<number>): number => waits.length === 0 ? 0 : waits.reduce((a, w) => a + w, 0) / waits.length
/**
 * A loop's iteration as a hop waits for it (ms): the mean wait from a moment at random to the start of the next read
 * of the loop holding the message (`Σc² / 2Σc` over the gaps c between each loop's reads, start to start), plus the
 * mean read that found messages (all reads, if none did). 0 with no reads yet.
 */
export const loopIteration = (reads: ReadonlyArray<LoopRead>): number => {
  if (reads.length === 0) return 0
  const byPid = new Map<number, Array<LoopRead>>()
  for (const r of reads) { const a = byPid.get(r.pid); if (a === undefined) byPid.set(r.pid, [r]); else a.push(r) }
  let sum = 0, squares = 0
  for (const a of byPid.values()) {
    a.sort((x, y) => x.start - y.start)
    for (let i = 1; i < a.length; i++) { const c = a[i]!.start - a[i - 1]!.start; sum += c; squares += c * c }
  }
  const found = reads.filter((r) => r.found > 0)
  const counted = found.length > 0 ? found : reads
  return (sum > 0 ? squares / (2 * sum) : 0) + counted.reduce((a, r) => a + r.ms, 0) / counted.length
}
/** The reads and the connection waits accounted in `path` (`accountLoops`) from now on, read as far as written each
 *  time it is asked. */
export const loopReads = (path: string): (() => ReadonlyArray<LoopRead>) & { readonly waits: ReadonlyArray<number> } => {
  const reads: Array<LoopRead> = []
  const waits: Array<number> = []
  let offset = 0, rest = "", fd: number | undefined
  const chunk = Buffer.alloc(65536)
  const read = () => {
    try {
      fd ??= openSync(path, "a+")
      for (;;) {
        const n = readSync(fd, chunk, 0, chunk.length, offset)
        if (n <= 0) break
        offset += n
        const lines = (rest + chunk.toString("utf8", 0, n)).split("\n")
        rest = lines.pop()!
        for (const l of lines) {
          if (l.startsWith("c ")) { const w = Number(l.split(" ")[2]); if (Number.isFinite(w)) waits.push(w); continue }
          const [pid, start, ms, found] = l.split(" ").map(Number) as [number, number, number, number]
          if (Number.isFinite(found)) reads.push({ pid, start, ms, found })
        }
      }
    } catch { if (fd !== undefined) { try { closeSync(fd) } catch {} fd = undefined } }
    return reads
  }
  return Object.assign(read, { waits })
}

/** The probe of `sqlite`'s write lock, and of its runners' read loops (`accountLoops`), from now until this process exits. */
/** The most the probe's own cost may move what it measures, as a fraction (ticket 313): a tenth of the precision the
 *  verdict needs, which takes the bound to within a factor of 2 (\`sparse\`). Its own commits add to the occupancy it
 *  measures, and its spin to each sample's time takes a core from the processes it measures. */
export const PROBE_SHARE = 0.1
/**
 * The storage probe of \`sqlite\` (see the top of this file): a sample in each slot, \`slot\` ms at first. With
 * \`densify\` (the default), while its samples are too few for a verdict (\`sparse\`) the test halves the slot, and once
 * they are enough it doubles it back, never past \`slot\`: it samples until its estimate is tight enough to judge the
 * bound, not a fixed count (ticket 313: a run too short for 200 ms slots gave no verdict, and failed its file). Each
 * sample weighs its slot's length (\`derive\`).
 *
 * The shortest slot is the probe's own cost over \`PROBE_SHARE\`, measured as it runs, so the probe never moves what it
 * measures by more than that share:
 * - the lock: a sample that finds the lock free makes a commit, holding it \`H\` (the probe's own hold, measured), and
 *   one finds it free a fraction \`1 − ρ\` of the time, so at slots of \`s\` the probe holds the lock \`(1 − ρ) H / s\` of
 *   the time; through \`h / (1 − ρ)\` that raises a commit's expected wait by the fraction \`H / s\`, whatever ρ is.
 *   So \`s ≥ H / PROBE_SHARE\`;
 * - the CPU: each sample spins its last \`EARLY\` ms to its time (the timers' lateness measured, \`margin\`), a share
 *   \`EARLY / s\` of a core. So \`s ≥ EARLY / PROBE_SHARE\`.
 * The probe's own share of the lock, and what it moved E by, are said with the verdict (\`own\`), so a run where the
 * probe weighed on the file says so.
 *
 * \`synchronous\` is its connection's, \`full\` as the runners' are (decision 479): \`off\` only for a check of its steering
 * on a file no runner writes, whose own commits should not wait on the disk (GD8, ticket 457).
 */
export const probe = (sqlite: string, slot = 200, early = 3, densify = true, synchronous: "full" | "off" = "full", commitHold = 0) => {
  // (a densifying probe starts at its floor, its spin over its share: its cost is bounded by its share whatever its
  // slot, and samples at \`slot\` before densifying weigh up to \`slot / floor\` floor ones, shrinking the effective
  // number; r313d, load 10 to 13: ticket27 gave no verdict 3 of 3, slots down to 30 ms)
  const first = densify ? Math.min(slot, early / PROBE_SHARE) : slot
  let worst = 0
  let since: number | undefined
  const samples: Array<number> = []
  const probes: Array<Sample> = []
  const flights: Array<Flight> = []
  // (SHEM_CLUSTER_PROBE_STARVE_FOR_TESTING=1: every sample the probe takes is dropped, as if none came, so the probe
  // stays too sparse for a verdict by order, not by load: ticket 593's check of what a sparse run is judged by. Its
  // commits still end its flights, so it is never taken for hung)
  const starved = process.env.SHEM_CLUSTER_PROBE_STARVE_FOR_TESTING === "1"
  const child = spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(sqlite)})
    // (the lock asked for with no busy timeout, and asked again every 2 ms: the probe measures how long a commit asked
    // promptly waits, not its own pacing. In SQLite's busy handler, whose sleeps grow to 100 ms, it missed the gaps
    // between the runners' commits and waited up to 93 s, 2 to 12 commits in a 100 s run, ticket 27 under load; with
    // a pause doubling to 50 ms it misses them as well, test/gates-derive.ts GD3)
    db.exec("pragma busy_timeout = 0")
    const isBusy = (e) => /locked|busy/i.test(String(e))
    const retried = (sql) => { for (;;) { const pause = 2; try { db.exec(sql); return } catch (e) { if (!isBusy(e)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause) } } }
    retried("pragma journal_mode = wal")
    db.exec("pragma synchronous = ${synchronous}")
    retried("create table if not exists t_probe (k integer primary key, at real not null)")
    const put = db.prepare("insert or replace into t_probe (k, at) values (1, ?)")
    // (waiting, it says so beside the file as the provider's writes do, so a process that just let the lock go leaves
    // it its turn: shem-cluster.ts, Turn)
    const fs = require("node:fs")
    let turn; try { turn = fs.openSync(${JSON.stringify(sqlite)} + ${JSON.stringify(TURN_SUFFIX)}, "a+"); fs.closeSync(turn); turn = fs.openSync(${JSON.stringify(sqlite)} + ${JSON.stringify(TURN_SUFFIX)}, "r+") } catch { turn = undefined }
    let said = 0
    const say = (v) => { if (turn !== undefined) try { fs.writeSync(turn, v.padEnd(16), 0) } catch {} }
    // (stratified samples: the window is cut into slots of ${slot} ms from the probe's start, and each slot is sampled
    // once, at a time uniform over it, on a clock of its own. Each sample's time is uniform over its slot, so the
    // fraction found held is, in expectation, exactly the window's occupancy, whatever the holders' rhythm, and its
    // variance at most simple random sampling's. A sample is the lock's state at its slot's time, and one whose state
    // then is not known is not counted (the probe says how many, l):
    // - due while the probe makes its own commit: held. The commit stops its event loop (synchronous, an fsync), so
    //   such a sample fired just after it, as the probe let the lock go: counted as an ask then, a quarter of the asks
    //   in ticket 27 under load came within 5 ms of the probe's own commit and found the lock free 69% of the time,
    //   against 23% for the rest, and ρ read 0.01 to 0.04 under the occupancy;
    // - due while the probe asks: it asks again at the sample's time, and the sample is what that ask found (held,
    //   or free, and the probe takes the lock then). Counted held until the probe took the lock, ρ read high: the
    //   other let it go somewhere between two asks, 2 ms apart and later, as the probe's timers fire late, and the
    //   wait to the sample's time held the next ask back, so a sample in that gap was mostly free (GD2 z +0.7 over 15
    //   runs; not counted there, 76 of 84 such samples were free, z +0.4);
    // - otherwise the probe asks, at the sample's own time: its timer is set EARLY ms early, from the lateness
    //   measured, and it waits out the rest on the clock. A timer set for the time itself fired 1.2 ms late at the
    //   median, and the system lets timers due close together fire together: on a file another process held from
    //   timers of its own, the asks bunched at its wakeups, 110 in the 0.25 ms after a hold's start against 15 to 20
    //   in others, and as many just before its end, so ρ read high, z +0.8 over 20 runs, GD6. A sample whose timer
    //   fired more than LATE ms past its time, early as it was set, is not counted.)
    let flightSlotEnd = -Infinity, inFlight = false, flightStart = -Infinity, flightEnd = -Infinity, lastHeld = -Infinity, took = -Infinity, won = -Infinity
    // (samples whose timer fired late while the probe asked, decided once it has the lock: held up to its last ask
    // that found the lock held, not known after)
    const asking = []
    const held = (due, w) => process.stdout.write(due <= lastHeld || due >= took ? "b " + w + "\\n" : "l\\n")
    const start = performance.now()
    process.stdout.write("t " + (performance.timeOrigin + start) + "\\n")
    // (slots of \`cur\` ms, \`${first}\` at first (its floor, densifying, else \`${slot}\`); the test shortens them while the samples are too few for a verdict, and
    // lengthens them back once they are enough, \`d <ms>\` on the probe's input, ticket 313. \`edge\` is where the slot
    // being sampled began, \`w\` its length: each sample says its slot's length, its weight)
    let cur = ${first}, edge = start, w = ${first}, flightW = ${first}
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (d) => { for (const l of String(d).split("\\n")) { const m = /^d ([0-9.]+)$/.exec(l); if (m) cur = Number(m[1]) } })
    // (the margin from the timers' lateness measured: the latest of the last 100 firings past their set time, and
    // 1 ms more, at least ${early} ms and at most a quarter of a slot. A fixed 3 ms left a sample late whenever its
    // timer was 3 ms late, as under load it is; and the samples left late are not the others' like: GD6 dropping 63%
    // of them read ρ low, z -0.6 over 12 runs)
    const lateness = [], LATE = 0.05
    let EARLY = ${early}
    const margin = (ms) => { lateness.push(ms); if (lateness.length > 100) lateness.shift(); EARLY = Math.min(cur / 4, Math.max(${early}, Math.max(...lateness) + 1)) }
    const until = (due) => { while (performance.now() < due) { /* (to the sample's own time) */ } }
    const at = (due) => {
      const set = Math.max(due - EARLY, performance.now())
      setTimeout(() => { margin(performance.now() - set); until(due); fire(due) }, set - performance.now())
    }
    const next = () => at(edge + Math.random() * w)
    const fire = (due) => {
      for (;;) {
        const onTime = performance.now() - due <= LATE
        // (with fixed slots, each sample counted says where in its slot it fell, a fraction of the slot: GD6 checks
        // them uniform, the aliasing ticket 313 guards against, ticket 457; a densifying probe's child says nothing
        // more than before)
        ${densify ? "" : `if (onTime) process.stdout.write("o " + (due - edge) / w + "\\n")`}
        if (inFlight && due >= flightStart) { if (!onTime) asking.push([due, w]); else process.stdout.write(take(edge + w) ? "k " + w + "\\n" : "b " + w + "\\n") }
        else if (due >= flightStart && due <= flightEnd) held(due, w)
        else if (onTime) { flightW = w; flightSlotEnd = edge + w; once() }
        else process.stdout.write("l\\n")
        edge += w
        w = cur
        const following = edge + Math.random() * w
        if (following - EARLY > performance.now()) { at(following); return }
        until(following)
        due = following
      }
    }
    // (one ask for the lock: taken, the probe's commit made, or held)
    let asked = 0, busy = 0, flight = 0, lateBy = 0, refused = 0
    // (\`slotEnd\`: the end of the slot of the sample this take answers, a sample's own ask or its flight's first: the
    // probe's own hold before it is after that sample, where no sample of its slot falls, said as \`r\`, ticket 596)
    const take = (slotEnd) => {
      const begun = performance.now()
      try { db.exec("begin immediate") } catch (e) {
        if (!isBusy(e)) throw e
        refused = Math.max(refused, performance.now() - begun)
        busy = 1
        lastHeld = performance.now()
        const now = Date.now(); if (now - said >= 5) { said = now; say(String(now)) }
        return false
      }
      took = performance.now(); won = begun
      if (busy) { said = 0; say("0") }
      // (\`commitHold\`: the probe's own commit held that long, by order, as disk load holds it: GD11, ticket 596)
      put.run(Date.now()); ${commitHold > 0 ? `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${commitHold}); ` : ""}db.exec("commit")
      const end = performance.now()
      inFlight = false
      flightEnd = end
      for (const [due, dw] of asking.splice(0)) held(due, dw)
      // (and, for a check of its asking, test/gates-derive.ts GD3: when it asked and took the lock (epoch ms), its retry
      // timers' latest lateness past the delay each asked for, and its longest refused ask)
      process.stdout.write("e " + (end - asked) + " " + (end - took) + " " + busy + " " + (performance.timeOrigin + asked) + " " + (performance.timeOrigin + took) + " " + lateBy + " " + refused + " " + flightW + " " + EARLY + " " + (performance.timeOrigin + won) + " " + Math.max(0, Math.min(end, slotEnd) - took) + "\\n")
      return true
    }
    const once = () => {
      inFlight = true
      flightStart = performance.now()
      lastHeld = -Infinity
      took = Infinity
      process.stdout.write("s\\n")
      asked = performance.now()
      busy = 0
      lateBy = 0
      refused = 0
      const mine = ++flight
      // (asked again every ${ASK_EVERY} ms until taken, by this flight's asks or a sample's; each timer's lateness past
      // the delay it asked for measured)
      const after = (ms, f) => { const set = performance.now(); setTimeout(() => { lateBy = Math.max(lateBy, performance.now() - set - ms); f() }, ms) }
      const attempt = () => { if (mine === flight && inFlight && !take(flightSlotEnd)) after(${ASK_EVERY}, attempt) }
      attempt()
    }
    next()`], { stdio: ["pipe", "pipe", "inherit"] })
  child.unref()
  ;(child.stdout as unknown as { unref?: () => void }).unref?.()
  process.on("exit", () => { if (child.exitCode === null) child.kill("SIGKILL") })
  let buffered = ""
  let slotsFrom: number | undefined, late = 0
  const offsets: Array<number> = []
  child.stdout!.on("data", (d: Buffer) => {
    buffered += d.toString()
    const lines = buffered.split("\n")
    buffered = lines.pop()!
    for (const l of lines) {
      if (l === "s") since = performance.now()
      else if (l.startsWith("t ")) slotsFrom = Number(l.slice(2))
      else if (l === "l") late++
      else if (l.startsWith("o ")) offsets.push(Number(l.slice(2)))
      else if (starved && (l.startsWith("b ") || l.startsWith("k "))) continue
      else if (l.startsWith("b ")) probes.push({ busy: 1, w: Number(l.slice(2)) })
      else if (l.startsWith("k ")) probes.push({ busy: 0, w: Number(l.slice(2)) })
      else if (l.startsWith("e ")) {
        const [ms, hold, busy, asked, took, lateBy, refused, w, early, began, r] = l.slice(2).split(" ").map(Number) as [number, number, number, number, number, number, number, number, number, number, number]
        spin = early
        samples.push(ms); worst = Math.max(worst, ms); since = undefined
        if (!starved) probes.push({ latency: ms, hold, busy, w, r })
        flights.push({ asked, took, began, lateBy, refused })
      }
    }
  })
  const inFlight = () => since === undefined ? 0 : performance.now() - since
  const wal = walCommits(`${sqlite}-wal`)
  // (read every 100 ms as well: a checkpoint's restart writes the log again from its start, over frames not yet read)
  setInterval(wal, 100).unref()
  const began = performance.now()
  // (the slot steered: halved while too sparse, down to the probe's own cost over its share, doubled back once not,
  // up to \`slot\`; checked once a \`slot\`, ticket 313)
  let cur = first, densest = first, spin = early
  let extension: { ms: number; rounds: number } | undefined
  // (the probe's own hold from its last 32 commits, so its floor rises as its holds grow under load: from all of them it
  // lagged, and ticket27's probe moved E 17.8%, over its share, r313d)
  const ownHold = () => { const made = probes.filter((x) => x.hold !== undefined).slice(-32); return made.length === 0 ? 0 : made.reduce((a, x) => a + x.hold!, 0) / made.length }
  const floor = () => Math.min(slot, Math.max(ownHold() / PROBE_SHARE, spin / PROBE_SHARE))
  const steer = setInterval(() => {
    if (!densify || child.exitCode !== null) return
    const next = now().sparse ? Math.max(floor(), cur / 2) : Math.min(slot, cur * 2)
    if (Math.abs(next - cur) < 0.5) return
    cur = next
    densest = Math.min(densest, cur)
    try { child.stdin!.write(`d ${cur.toFixed(1)}\n`) } catch { /* the probe gone */ }
  }, slot)
  steer.unref()
  ;(child.stdin as unknown as { unref?: () => void }).unref?.()
  /** The probe's own weight on what it measures: its share of the lock's time, and how far that moved E (\`H / s\` at
   *  the slots it used, at most \`PROBE_SHARE\` by its floor), and its shortest slot. */
  const own = () => {
    const window = performance.now() - began
    const mine = window > 0 ? probes.reduce((a, x) => a + (x.hold ?? 0), 0) / window : 0
    const rho = now().rho
    const moved = rho < 1 ? mine / (1 - rho) : 0
    return `the probe's own holds ${(100 * mine).toFixed(1)}% of the lock's time, moving E ${(100 * moved).toFixed(1)}% (its share ${100 * PROBE_SHARE}%), its slots down to ${Math.round(densest)} ms${extension === undefined ? "" : `; its span extended ${Math.round(extension.ms)} ms by ${extension.rounds} round(s) of the test's calls while too sparse`}`
  }
  const loops = loopReads(sqlite + LOOPS_SUFFIX)
  const now = () => { loops(); return derive(probes, inFlight(), { commits: wal(), ms: performance.now() - began }, behindQueue(loops.waits)) }
  const iteration = () => loopIteration(loops())
  const stepOfK = (k: number | Step): Step => typeof k === "number" ? { commits: k, hops: 0 } : k
  return {
    own,
    /** The probe's slot now, and its shortest so far (ms). */
    slot: () => cur,
    densest: () => densest,
    /** The shortest slot it may take now: its own hold and its spin, each over \`PROBE_SHARE\`, at most \`slot\`. */
    floor,
    /** The per-commit bound so far, `L` (ms). */
    worst: () => now().l,
    /** What the probes say of the lock so far (ρ, h, C, E), and why a gate missed now was missed. */
    state: () => now().state,
    why: () => now().why,
    saturated: () => now().saturated,
    /** Whether the samples so far are too few for a verdict (`derive`). */
    sparse: () => now().sparse,
    rho: () => now().rho,
    /** Each commit's ask: when it asked and took the lock, its timers' lateness and its longest refused ask. */
    flights: (): ReadonlyArray<Flight> => flights,
    /** How many samples `ρ` is the fraction of. */
    n: () => probes.length,
    /** The samples' weights so far, each its slot's length (ms): their sum and the sum of their squares, so
     *  `derive`'s effective number of samples is \`sum² / sq\` (ticket 313's GD8 derives its window from them). */
    /** The span its test added while it was too sparse (\`extendWhileSparse\`), and in how many rounds. */
    extended: (ms: number, rounds: number) => { extension = { ms, rounds } },
    weights: () => probes.reduce((a, s) => ({ sum: a.sum + (s.w ?? 1), sq: a.sq + (s.w ?? 1) ** 2 }), { sum: 0, sq: 0 }),
    /** When the probe's first slot began (epoch ms), once it has said so: its slots are `slot` ms each from then. */
    slotsFrom: () => slotsFrom,
    /** Where in its slot each counted sample fell so far, a fraction of the slot from 0 to 1, in order: said by a
     *  probe with fixed slots only (`densify` false), empty for a densifying one. */
    offsets: (): ReadonlyArray<number> => offsets,
    /** How many samples were not counted, the lock's state at their time not known: their timer fired too late, or
     *  they fell between the probe's last ask that found the lock held and its taking it. */
    late: () => late,
    /** How long the probe itself held the lock so far, its commits' holds summed (ms). */
    ownHeld: () => probes.reduce((a, s) => a + (s.hold ?? 0), 0),
    /** The time per commit of the file, by every process, since the probe began (ms): `h` is `ρ` times it. */
    // no-calibration: the file's observed time per commit, compared with the lock's service time; it sizes no turn
    perCommit: () => { const c = wal(); return c > 0 ? (performance.now() - began) / c : Infinity },
    /** When the probe began (performance.now()): its window's start. */
    began: () => began,
    /** The lock's service time so far (ms): the time it is held per commit, by every process. */
    h: () => now().h,
    expected: () => now().expected,
    /** Whether the storage stopped (the probe in flight at `W_MAX`): a gate missed now is a hang. */
    hung: () => inFlight() >= W_MAX,
    /** How many commits the probe has completed, and how long the one in flight has taken so far (ms; 0 if none): a
     *  control reads its gate from completed commits, none in flight (gates-hang.ts, ticket 183). */
    commits: () => samples.length,
    inFlight,
    /** A read loop's iteration as a hop waits for it so far, `I` (ms). */
    iteration,
    /** `base + k × min(L, W_MAX) + hops × min(I, W_MAX)`, in ms (`k` a number: commits, no hops). */
    gate: (base: number, k: number | Step) => gateOf(now(), base, stepOfK(k), iteration),
    /** The probe's account: its commits, their median and worst latency, and the lock's occupancy and capacity. */
    summary: () => {
      const s = [...samples].sort((a, b) => a - b)
      const median = s.length === 0 ? 0 : s[Math.floor(s.length / 2)]!
      return `storage probe: ${s.length} commits, median ${Math.round(median)} ms, worst ${Math.round(Math.max(worst, inFlight()))} ms; ${now().state}${now().saturated ? " (saturated)" : ""}; I ${Math.round(iteration())} ms a hop over ${loops().length} loop reads; ${late} of ${late + probes.length} samples not counted, their state not known`
    }
  }
}
export type Probe = ReturnType<typeof probe>

/** A step's gate (ms) from what the probe says now, `d`: `base + k × min(L, W_MAX) + hops × min(I, W_MAX)`; while the
 *  probe is too sparse for the bound to be known (`d.sparse`), its ceiling, `base + (k + hops) × W_MAX`, the step then
 *  judged by its progress alone (ticket 593). */
export const gateOf = (d: { readonly sparse: boolean; readonly l: number }, base: number, st: Step, iteration: () => number) =>
  d.sparse ? base + (st.commits + st.hops) * W_MAX : base + st.commits * Math.min(d.l, W_MAX) + st.hops * Math.min(iteration(), W_MAX)

/** The fewest equal samples, a fraction \`rho\` of them held, whose 2σ band \`derive\` reads narrow enough for a verdict. */
export const samplesNeeded = (rho: number) => {
  const of = (n: number) => Array.from({ length: n }, (_, i) => i < Math.round(rho * n) ? { busy: 1 } : { latency: 5, hold: 1, busy: 0 })
  let n = 10
  while (derive(of(n), 0, { commits: n, ms: n * 100 }).sparse && n < 100_000) n = Math.ceil(n * 1.1)
  return n
}

/**
 * A crash test's span extended while its probe is too sparse for a verdict (ticket 313; the coordinator, 2026-12-29:
 * "no verdict" never passes). Once the test's scenario is done, while \`gauge.sparse()\`, the test runs \`round(n)\`,
 * more of its own calls (no kill), and awaits them. The cap, read again before each round and never lowered: the
 * effective samples still needed, at ρ the top of its 2σ band (the samples needed grow steeply toward ρ 1, and a ρ
 * read low gave a span too short, GD8 in r313c), over the probe's rate now, one sample a slot, twice (so the band at
 * the end is 1/√2 of the widest that gives a verdict, not a coin flip at its edge). The span and its rounds are said on
 * the liveness line (\`own\`). Past the cap the run reports as it is, no verdict.
 */
export const extendWhileSparse = <E, R>(gauge: Probe, round: (n: number) => Effect.Effect<void, E, R>) => Effect.gen(function* () {
  const began = performance.now()
  let cap = 0, rounds = 0
  while (gauge.sparse()) {
    const w = gauge.weights(), effective = w.sq > 0 ? w.sum * w.sum / w.sq : 0, rho = gauge.rho()
    const top = Math.min(0.95, rho + 2 * Math.sqrt(rho * (1 - rho) / Math.max(1, effective)))
    cap = Math.max(cap, 2 * Math.max(0, samplesNeeded(top) - effective) * gauge.slot())
    if (performance.now() - began >= cap) break
    yield* round(rounds++)
  }
  if (rounds > 0) gauge.extended(performance.now() - began, rounds)
})

/** Marks a step cut off at its gate. */
export class Gated extends Error {
  constructor(readonly ms: number) { super(`not done within its gate, ${Math.round(ms)} ms`) }
}
/** `effect`, cut off (failing with `Gated`) once it has taken longer than `gate()`, read as it runs. The step runs
 *  detached, not as a child: a fiber waits for its children to end, so a step stuck where it cannot be interrupted (a
 *  runner's scope closing, which no interrupt cuts short) held the gate's own fiber, and the test never reached its
 *  report (ticket 170: ticket31 ran 37 minutes past its gate). Cut off, it is interrupted without waiting for it to
 *  end, and so it is when the gate is interrupted itself (GC1, `gates-close.ts`). */
export const within = <A, E, R>(effect: Effect.Effect<A, E, R>, gate: () => number): Effect.Effect<A, E | Gated, R> => Effect.gen(function* () {
  const start = performance.now()
  const fiber = yield* Effect.forkDetach(effect)
  return yield* Effect.onInterrupt(Effect.gen(function* () {
    for (;;) {
      const done = fiber.pollUnsafe()
      if (done !== undefined) return yield* done
      const g = gate()
      // (interrupted without waiting for it to end: a step stuck in a hang must not hold its gate up too)
      if (performance.now() - start > g) { yield* Effect.forkDetach(Fiber.interrupt(fiber)); return yield* Effect.fail(new Gated(g)) }
      yield* Effect.sleep(50)
    }
  }), () => Effect.asVoid(Effect.forkDetach(Fiber.interrupt(fiber))))
})
/** Waits until the probe's samples give a verdict (`sparse` false), judged by their progress, not by a window
 *  (ticket 593): it waits while samples keep arriving, and gives up only when none has arrived for one slot and the
 *  lease, `slot + W_MAX` (the next sample's ask one slot on, its commit ending or hung within the lease), with
 *  "no verdict: probe starved" and its count. */
export const untilDense = (gauge: Probe): Effect.Effect<{ readonly dense: boolean; readonly why: string }> => Effect.gen(function* () {
  let seen = gauge.n()
  let at = performance.now()
  for (;;) {
    if (!gauge.sparse()) return { dense: true, why: `${gauge.n()} samples: ${gauge.state()}` }
    if (gauge.n() > seen) { seen = gauge.n(); at = performance.now() }
    const stall = gauge.slot() + W_MAX
    if (performance.now() - at > stall) return { dense: false, why: `no verdict: probe starved, ${seen} samples and none for ${Math.round(performance.now() - at)} ms, past a slot and the lease (${Math.round(stall)} ms; ${gauge.why()})` }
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
  // (a probe too sparse for the bound: each gate was read at its ceiling, and the run is judged by its own progress,
  // every step done within its gate; a step that was not fails, a control that failed is still said as a control,
  // ticket 593. Before, such a run gave no verdict, met or missed, and failed as such)
  const sparse = gauge.sparse()
  if (sparse && Exit.isSuccess(exit)) {
    console.log(`ok - ${name}: liveness by its own progress: every step done within its gate, read at its ceiling of base + (k + hops) × ${W_MAX} ms while the probe was too sparse to narrow it (${gauge.why()}; ${gauge.own()})`)
    return safety.length > 0
  }
  // (a run on a saturated storage fails its liveness, though every step met its gate: the lease cannot be kept)
  const live = Exit.isSuccess(exit) && !gauge.saturated()
  // (a plain miss says the storage stall the run logged inside the probe's window, if any, ticket 324)
  const why = withStall(gauge.why(), gauge.began())
  if (Exit.isSuccess(exit) && !live) console.log(`not ok - ${name}: liveness (${why}; ${gauge.own()})`)
  else if (live) console.log(`ok - ${name}: liveness within gates of base + k × ${Math.round(Math.min(gauge.worst(), W_MAX))} ms + hops × ${Math.round(Math.min(gauge.iteration(), W_MAX))} ms (${gauge.state()}; ${gauge.own()})`)
  else if (!Exit.isSuccess(exit)) console.log(`not ok - ${name}: liveness or a control (gates: base + k × ${Math.round(Math.min(gauge.worst(), W_MAX))} ms + hops × ${Math.round(Math.min(gauge.iteration(), W_MAX))} ms; ${why}; ${gauge.own()})\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 40).join("\n  ")}`)
  return safety.length > 0 || !live
}

/** How a call ended, as the tests record it: `result <value>`, `interrupted`, `gated ...` (cut off at its gate:
 *  liveness), `unavailable <reason> ...` (Shem's honest `Unavailable` at a stated bound: liveness, never safety,
 *  ticket 123), or `failed <cause>`. */
export const endOf = (x: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(x)) return `result ${String(x.value)}`
  if (String(x.cause).includes("not done within its gate")) return `gated (${String(x.cause).split("\n")[0]})`
  const u = unavailableIn(x)
  if (u !== undefined) return `unavailable ${u.reason._tag} (${String(x.cause).split("\n")[0]})`
  return Exit.hasInterrupts(x) ? "interrupted" : `failed ${String(x.cause).split("\n")[0]}`
}
/** A call not yet answered, as far as liveness goes: not ended, cut off at its gate, or answered `Unavailable` at a
 *  stated bound (an honest answer that it could not be served then: liveness, not safety, ticket 123). */
export const unanswered = (end: string | undefined): boolean => end === undefined || end.startsWith("gated") || end.startsWith("unavailable ")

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
