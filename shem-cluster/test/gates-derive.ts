/**
 * The liveness gates' per-commit bound (`gates.ts`), derived from the file's write lock: its occupancy ρ (the
 * fraction of samples that found it held), its service time h (the time it is held per commit, `ρ / X`, X the file's
 * commits a second by every process, from its write-ahead log), and the wait measured, M: a commit's expected wait
 * `E = max(h / (1 − ρ), M)`, the gate `base + k × min(max(E, in flight), W_MAX)`.
 *
 * - GD1 from probes given: one probe that waited 85 s among a hundred of 10 ms widens no gate to its ceiling (the
 *   bound was the worst latency seen, and on a saturated file, whose busy handler is not fair, one probe's 85 s wait
 *   put every gate at its ceiling); a lock held half the time doubles the service time; an expected wait of the lease
 *   or more is the storage saturated, and a gate missed then says so, with ρ, h, C and E; the service time is the
 *   file's (ρ over its commit rate), not the probe's own one-row hold;
 * - GD2 on a file another process holds 40% of the time (60 ms in every 150): the probe's ρ is the fraction of the
 *   window the lock was held (the other times its holds, the probe its own), within 4 binomial standard deviations,
 *   `|ρ − held| ≤ 4 √(held (1 − held) / n)` over the probe's n samples (slots of 50 ms for 12 s, about 240): its
 *   samples are stratified, one uniform over each slot, so ρ is unbiased and its variance at most the binomial's, and
 *   4 σ fails a correct probe at most about once in 16,000 runs (6.3e-5, the normal's two-sided tail; less, as the
 *   stratified variance is lower). A probe reading ρ halved or doubled fails. Not saturated, the service time
 *   about 18 ms (the other's 60 ms holds among the probe's own), and the gate's bound is its expected wait, not the worst probe's latency. The
 *   probe's own hold, under a millisecond here, stood for the service time before, and under load was a third of the
 *   runners' (135 to 208 ms against 412). With a fixed band, 0.25 < ρ < 0.55, and samples uniformly 100 to 300 ms
 *   apart, it failed 2 runs of 5 (ρ 0.55 and 0.62, the file held 41%);
 * - GD3 on a file another process holds 100 ms in every 110, the probe is not starved: asking every 2 ms, each commit
 *   takes the lock in the first of the holder's gaps long enough that its asks, as late as its timers fired, cannot
 *   miss it. The bound is measured beside each commit (the holder's gaps as they ran, that commit's timers' lateness
 *   and its asks' time, `judgeGaps`), not a fixed time: "no probe waits half a second" failed a correct probe under
 *   test-all's load, a wait of 519 ms. Asking in SQLite's busy handler (sleeps growing to 100 ms, as the probe once did) or after a pause
 *   doubling to 50 ms, its tries seldom fall in a gap: it waited seconds here, and up to 93 s in ticket 27 under load;
 * - GD4 a step's hops, each a message delivered through its receiver's read loop, add the loops' iteration as the
 *   runners account for it (`accountLoops`): from reads 1 s apart, each 200 ms and finding a message, a hop waits
 *   700 ms (500 to the next read's start, 200 for it), and a first element's four claims count as hops, not commits.
 *   Before, a gate counted commits only, and under load a read that found messages took 4.3 s at the median;
 * - GD5 a commit's expected wait counts its wait behind its own process's queue, `Q`, as the runners account for their
 *   writes' waits for the connection (`accountLoops`): waits of 400 and 800 ms add 600 ms to E, reads' and lent
 *   holders' waits add nothing. Before, E was the file's queue alone, and under load a runner's connection made one
 *   write in about 2 s;
 * - GD6 on a file another process holds for the middle half of each of the probe's slots, timed from the probe's own
 *   slot clock (so half the time, in phase with the samples' slots), ρ is the occupancy measured, within the same
 *   4 σ: each sample's time is uniform over its slot, so no holder's rhythm can bias it. A sampler at a fixed time in
 *   each slot, its middle, reads the lock held at nearly every sample and fails (aliasing); GD2's holder, whose cycle
 *   drifts against the slots, cannot show that;
 * - GD7 a probe whose samples are too few for its σ says so, and its run is judged by its own progress: the bound
 *   taken at both ends of ρ's 2σ band differs by more than a factor of 2 (20 s at ρ 0.93: 1.6 to 10 s a commit), each
 *   gate is its ceiling, and `report` passes a run whose gates were met "by its own progress" and fails one cut off at
 *   a gate, both with the band, never a gate silently too wide or too narrow (ticket 593). 1,200 samples at ρ 0.93 (4 minutes of a loaded run like the A/B round's), a free
 *   machine's few, every sample of 1,000 held (saturated), and a probe in flight for the lease (hung) still give one;
 * - GD10 GD3's judgement on given flights (ticket 476): each commit is judged by its own asks, and by when the ask
 *   that took the lock began. One commit's ask descheduled 15 ms and another's winning ask returning 20 ms past its
 *   gap fail no probe that took the lock in each 13 ms gap; asks that skip the gap they could not miss are each late.
 *   Before, the run's longest ask was added to every commit's bound, and under load (0 of 47 judged, ρ 0.85) GD3
 *   judged no commit and failed its control.
 * - GD11 GD2's file with the probe's own commits held 60 ms each, as disk load holds them, by order (tickets 596 and
 *   603): ρ is the fraction of the window the lock was held, by the other and by the probe itself, within 4 binomial
 *   σ. The probe's own holds contend with a runner's commits as any writer's do, so ρ means them too, and its samples,
 *   pure asks in a process of their own, find them where they are. Made on the samples, as before ticket 603, the
 *   commits' holds after a sample, in the rest of its slot, were where none of the slot's samples fell: ρ read 0.04 to
 *   0.09 low (z −1.6 to −4.3); counting them (`r`, ticket 596) read 0.013 high. Its 20 s at 25 ms slots put the first
 *   at about 6σ. GD6 also checks that the probe's commits are not placed by its samples. GD8's setup (its holder's holds and duty) is said as a harness error when unmet,
 *   no verdict, never as GD8 failing.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit } from "effect"
import { accountLoops, behindQueue, derive, extendWhileSparse, Gated, gateOf, judgeGaps, until, untilDense, K_FIRST, loopIteration, probe, PROBE_SHARE, report, samplesNeeded, W_MAX } from "./gates.js"
import type { Probe } from "./gates.js"
import { tempDir } from "./temp.js"

let failed = false
// (`SHEM_GATES_DERIVE_ONLY=GD10`: only that check runs, for a mutant batch whose mutant acts on it alone; GD3 on a
// loaded machine is no part of a mutant of GD10's judgement, test/gates-derive-mutants.mjs)
const only = process.env.SHEM_GATES_DERIVE_ONLY
const check = async (name: string, body: Effect.Effect<string, unknown>) => {
  if (only !== undefined && only !== "" && !name.startsWith(`${only} `)) return
  const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "60 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else {
    failed = true
    const text = String(exit.cause), unmet = /harness error: setup not met: [^\n]*/.exec(text)
    if (unmet !== null) console.log(`not ok - ${name}: HARNESS ERROR, no verdict: ${unmet[0].slice("harness error: ".length)}`)
    else console.log(`not ok - ${name}\n  ${text.split("\n").slice(0, 12).join("\n  ")}`)
  }
}
/** A check's setup, not what it judges: unmet, the check gives no verdict and says so by name (ticket 596). */
const setup = (met: boolean, why: string) => { if (!met) throw new Error(`harness error: setup not met: ${why}`) }
/** The held fraction of holds said, over their own span (epoch ms pairs): the holder's duty as it reports it. */
const duty = (holds: ReadonlyArray<readonly [number, number]>) => holds.length < 2 ? 0 : holds.reduce((a, [x, y]) => a + (y - x), 0) / (holds[holds.length - 1]![1] - holds[0]![0])

await check("GD1 the gate's per-commit bound is the lock's expected wait, from its occupancy, service time and the wait measured, not the worst probe's; at the lease it says the storage saturated", Effect.sync(() => {
  // (one probe waited 85 s, a hundred others 10 ms each, the lock free when they asked)
  const outlier = derive([...Array.from({ length: 100 }, () => ({ latency: 10, hold: 10, busy: 0 })), { latency: 85_000, hold: 10, busy: 1 }], 0)
  assert.ok(outlier.l < W_MAX / 10, `one probe's 85 s wait made the bound ${Math.round(outlier.l)} ms`)
  assert.ok(!outlier.saturated, "the control: one slow probe saturated the storage")
  // (the lock held half the time, its service time 10 ms: a commit expects 20 ms)
  const half = derive(Array.from({ length: 100 }, (_, i) => ({ latency: 12, hold: 10, busy: i % 2 })), 0)
  assert.equal(half.expected, 20, `at ρ 0.5 and h 10 ms the expected wait was ${half.expected} ms, not 20`)
  assert.ok(half.state.includes("ρ 0.50") && half.state.includes("C 100.0 commits/s"), half.state)
  // (the wait measured longer than the queue's: the runners' commits hold the lock longer than the probe's)
  const longer = derive(Array.from({ length: 10 }, (_, i) => ({ latency: 500, hold: 10, busy: i % 2 })), 0)
  assert.equal(longer.expected, 500, `the measured 500 ms wait was not the bound: ${longer.expected}`)
  // (an expected wait of the lease: saturated, said so)
  const full = derive(Array.from({ length: 10 }, () => ({ latency: W_MAX + 1000, hold: 300, busy: 1 })), 0)
  assert.ok(full.saturated && full.why.startsWith("storage saturated: ρ 1.00"), full.why)
  // (a probe in flight past the lease: hung, whatever was measured before)
  const hung = derive([{ latency: 5, hold: 5, busy: 0 }], W_MAX + 1)
  assert.ok(hung.why.startsWith("the storage hung"), hung.why)
  // (the service time from the file's commits: held 95% of 10 s over 25 commits, 380 ms each, however short the
  // probe's own one-row holds; E = 380 / 0.05 = 7.6 s)
  const busy = derive(Array.from({ length: 100 }, (_, i) => ({ latency: 100, hold: 1, busy: i < 95 ? 1 : 0 })), 0, { commits: 25, ms: 10_000 })
  assert.equal(Math.round(busy.h), 380, `the service time read ${busy.h} ms, not the file's 380`)
  assert.equal(Math.round(busy.expected), 7600, `the expected wait read ${busy.expected} ms, not 7600`)
  return `bounds ${Math.round(outlier.l)}, ${half.expected}, ${longer.expected}, ${Math.round(busy.expected)} ms; ${full.why}`
}))

await check("GD2 on a file another process holds 40% of the time, the probe measures the occupancy it held, within 4 binomial σ, the storage is not saturated, and the bound is the expected wait", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "duty.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 600000")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    console.log("on")
    // (each hold, from its begin immediate's return to its commit's, in epoch ms)
    const at = () => performance.timeOrigin + performance.now()
    for (;;) { db.exec("begin immediate"); const a = at(); db.exec("insert into w values (1)"); wait(60); db.exec("commit"); console.log(a + " " + at()); wait(90) }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  const holds: Array<readonly [number, number]> = []
  let pending = ""
  yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
  holder.stdout!.on("data", (d: Buffer) => {
    const lines = (pending + d.toString()).split("\n"); pending = lines.pop()!
    for (const l of lines) { const [a, b] = l.split(" ").map(Number); if (Number.isFinite(a) && Number.isFinite(b)) holds.push([a!, b!]) }
  })
  const from = performance.timeOrigin + performance.now()
  // (slots of 50 ms, for 12 s: about 240 samples, so 4 σ is 0.13 at 40%, and a probe reading ρ halved (0.2 off) or
  // doubled fails; at the gates' 200 ms, 8 s gave about 40 samples, 4 σ 0.31, and a halved ρ passed 5 runs of 5)
  const gauge = probe(file, 50, 3, false)   // (fixed slots: the estimator checked as such, ticket 313)
  yield* Effect.sleep("12 seconds")
  const rho = gauge.rho(), n = gauge.n()
  const to = performance.timeOrigin + performance.now()
  // (the fraction of the probe's window the lock was held: by the other, whose hold still open at the window's end is
  // not yet printed and counts for nothing, at most 60 ms of 12 s; and by the probe itself, whose commits ρ counts as
  // any holder's. Without the probe's own, ρ − held was +0.019 on average over 20 runs, 4 standard errors, the probe's
  // own holds' share)
  const other = holds.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0)
  const held = (other + gauge.ownHeld()) / (to - from)
  const sigma = Math.sqrt(held * (1 - held) / n)
  assert.ok(n >= 120, `the probe took ${n} samples in 12 s`)
  assert.ok(held > 0.1 && held < 0.9, `the other held the file ${held.toFixed(3)} of the time`)
  assert.ok(Math.abs(rho - held) <= 4 * sigma, `on a file held ${held.toFixed(3)} of the time the probe measured ρ ${rho.toFixed(2)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ off (${gauge.state()})`)
  assert.ok(!gauge.saturated(), `the storage read as saturated: ${gauge.state()}`)
  // (the bound, E = h / (1 − ρ) with h = ρ × the time per commit, against what the holder's account implies: the same
  // E at the held fraction's 4σ band, so a ρ within its σ gives a bound within it. A fixed 1 s failed a correct probe
  // under disk load, E 1.3 to 1.9 s at ρ 0.86, once ρ counted the probe's own holds, ticket 596; the probe's measured
  // wait, which `derive` also takes the bound from, is under the band's top on this file. The estimate, E, not
  // `worst()`, which is also the commit in flight as it is read: an estimate is checked against an estimate, and one
  // read with a commit 72 ms in flight, E 38 ms, went over a top of 61 ms)
  const perCommitNow = gauge.perCommit()
  const bound = (r: number) => r >= 1 ? Infinity : r * perCommitNow / (1 - r)
  const top = Math.min(W_MAX, bound(Math.min(0.999, held + 4 * sigma)))
  assert.ok(gauge.expected() <= top, `the bound, E, was ${Math.round(gauge.expected())} ms, over the ${Math.round(top)} ms the holder's account gives at the top of the held fraction's 4σ band (held ${held.toFixed(3)}, ${perCommitNow.toFixed(1)} ms a commit; ${gauge.state()})`)
  // (the holds the file serves, the other's 60 ms among the probe's own of under a millisecond: about 18 ms a commit,
  // not the probe's own hold, which stood for the runners' and under load was a third of theirs. h is ρ times the
  // time per commit, so it is checked as ρ is: against the held fraction times the time per commit, within the same
  // 4 σ; a fixed band, 20 to 60 ms, failed a correct probe whose ρ was 2.9 σ low, h 18.2 ms)
  const h = gauge.h(), perCommit = gauge.perCommit()
  assert.ok(Math.abs(h - held * perCommit) <= 4 * sigma * perCommit + 0.5, `the service time read ${h.toFixed(1)} ms, not the file's holds, ${(held * perCommit).toFixed(1)} ms a commit (${gauge.state()})`)
  // (the probe's summary first: what comes before its first ": " is the check's name, test-all.mjs)
  return `${gauge.summary()}; held ${held.toFixed(3)}, ρ ${rho.toFixed(2)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ, ${gauge.late()} not counted (state not known)`
}).pipe(Effect.scoped))

// (GD15: the committer keeps to its slot as it is now, by order, ticket 621. The holder holds the file for the probe's
// first 1.5 s, so ρ reads near 1 from its first few samples and the committer's slot, the probe's own hold over its
// share over 1 − ρ taken at least 0.05, is 20 holds over the share: 9 to 95 s, read 0.2 to 0.65 s in, in GD11's runs.
// A slot kept for its whole length from its start then gave 2 commits in 20 s. A slot of the committer's holds one commit
// begun in it, unless one is still in flight, so over the last 10 s, at its longest slot then, F, it began at least
// ⌊10 s / F⌋ − 1: a slot cut by the window's each end, and one in flight. And at most ⌈10 s / f⌉ + 1, at its shortest
// slot then, f: a slot cut short is ended, never begun again, so no slot holds two. Begun again from the moment its
// slot fell, a slot whose commit had come gave a second at once: 16 and 17 in 10 s at slots of 1.4 s, ticket 621's
// own runs. The slot read each 25 ms, as the steering sets it)
await check("GD15 a committer whose slot was set long by an early reading keeps to its slot as it is now", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "early.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  // (GD2's holder, 60 ms held in every 150, its first hold 1,500 ms, said as it begins it)
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 600000")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    db.exec("begin immediate"); db.exec("insert into w values (1)"); console.log("on"); wait(1500); db.exec("commit")
    for (;;) { wait(90); db.exec("begin immediate"); db.exec("insert into w values (1)"); wait(60); db.exec("commit") }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
  const gauge = probe(file, 25, 3, false, "full", 60)
  const t0 = performance.now()
  let early = 0, late = 0, shortest = Infinity
  while (performance.now() - t0 < 20_000) {
    yield* Effect.sleep("25 millis")
    const f = gauge.flightSlot(), t = performance.now() - t0
    if (t < 2_000) early = Math.max(early, f)
    if (t >= 10_000) { late = Math.max(late, f); shortest = Math.min(shortest, f) }
  }
  const from = performance.timeOrigin + t0 + 10_000
  const begun = gauge.flights().filter((x) => x.asked >= from).length
  const least = Math.floor(10_000 / late) - 1, most = Math.ceil(10_000 / shortest) + 1
  setup(early > 2_000, `the early hold set the committer's slot to ${Math.round(early)} ms in its first 2 s, not past them`)
  assert.ok(begun >= least, `the committer began ${begun} commits in the last 10 s, where its slots, at most ${Math.round(late)} ms then, begin at least ${least}; its slot read ${Math.round(early)} ms early on`)
  assert.ok(begun <= most, `the committer began ${begun} commits in the last 10 s, where its slots, at least ${Math.round(shortest)} ms then, begin at most ${most}: more than one a slot`)
  return `${begun} commits begun in the last 10 s, ${least} to ${most} at its slots of ${Math.round(shortest)} to ${Math.round(late)} ms then; its slot read ${Math.round(early)} ms early on`
}).pipe(Effect.scoped))

await check("GD11 on GD2's file with the probe's own commits held 60 ms each, as disk load holds them, the probe's ρ is the fraction of the time the lock was held, the probe's own holds with the other's, within 4 binomial σ", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "own.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  // (GD2's holder: 60 ms held in every 150, each hold said, epoch ms)
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 600000")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    console.log("on")
    const at = () => performance.timeOrigin + performance.now()
    for (;;) { db.exec("begin immediate"); const a = at(); db.exec("insert into w values (1)"); wait(60); db.exec("commit"); console.log(a + " " + at()); wait(90) }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  const holds: Array<readonly [number, number]> = []
  let pending = ""
  yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
  holder.stdout!.on("data", (d: Buffer) => {
    const lines = (pending + d.toString()).split("\n"); pending = lines.pop()!
    for (const l of lines) { const [a, b] = l.split(" ").map(Number); if (Number.isFinite(a) && Number.isFinite(b)) holds.push([a!, b!]) }
  })
  const from = performance.timeOrigin + performance.now()
  // (fixed slots of 25 ms, for 20 s: about 800 samples, σ about 0.012, and the probe's own commits held 60 ms each, by
  // order, longer than a slot. Before ticket 603 each was made on the sample that found the lock free, and its hold
  // after that sample, in the rest of the slot, was where no sample of the slot fell: ρ read 0.04 to 0.09 low, and
  // counted (`r`, ticket 596) 0.013 high. Made apart from the samples, the sampler finds them held where they are)
  const gauge = probe(file, 25, 3, false, "full", 60)
  const t0 = performance.now()
  let longest = 0, longestAt = 0
  while (performance.now() - t0 < 20_000) {
    yield* Effect.sleep("100 millis")
    if (gauge.flightSlot() > longest) { longest = gauge.flightSlot(); longestAt = performance.now() - t0 }
  }
  const rho = gauge.rho(), n = gauge.n()
  const to = performance.timeOrigin + performance.now()
  // (the fraction of the window the lock was held, as GD2 reads it: the other's holds said, and the probe's own)
  const other = holds.reduce((a, [x, y]) => a + Math.max(0, Math.min(y, to) - Math.max(x, from)), 0)
  const held = (other + gauge.ownHeld()) / (to - from)
  const sigma = Math.sqrt(held * (1 - held) / n)
  assert.ok(n >= 400, `the probe took ${n} samples in 20 s`)
  // (the other holds it 0.4 of the time; the probe's own holds, kept within its share, add a few hundredths, enough
  // for ρ to be checked with them: their share is said, and at least 0.02, a commit a second)
  const mine = gauge.ownHeld() / (to - from)
  // (the committer as it ran: its commits, the lock time per commit and their mean ask to the lock, its slot at the end, ticket 621)
  const fl = gauge.flights(), meanOf = (xs: ReadonlyArray<number>) => xs.length === 0 ? 0 : xs.reduce((a, x) => a + x, 0) / xs.length
  const committer = `${gauge.commits()} commits, holding ${(gauge.ownHeld() / Math.max(1, gauge.commits())).toFixed(1)} ms (with its free asks) and asking ${meanOf(fl.map((x) => x.took - x.asked)).toFixed(1)} ms each on average, its slot ${Math.round(gauge.flightSlot())} ms, at most ${Math.round(longest)} ms at ${Math.round(longestAt)} ms, ρ ${rho.toFixed(3)}`
  assert.ok(held > 0.3 && held < 0.97, `the file was held ${held.toFixed(3)} of the time`)
  assert.ok(mine >= 0.02, `the probe's own commits held the file ${mine.toFixed(3)} of the time (${committer})`)
  assert.ok(Math.abs(rho - held) <= 4 * sigma, `on a file held ${held.toFixed(3)} of the time, the probe's own commits held 60 ms each, the probe measured ρ ${rho.toFixed(3)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ off (${gauge.state()})`)
  return `held ${held.toFixed(3)}, the probe's own ${mine.toFixed(3)} (${committer}), ρ ${rho.toFixed(3)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ; ${gauge.late()} not counted`
}).pipe(Effect.scoped))

await check("GD3 on a file another process holds 100 ms in every 110, the probe takes the lock in the next gap: each commit takes it in the first gap long enough for its asks, as late as its timers fired", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "gaps.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  // (the contender: the lock held 100 ms, let go for 10 ms; while the probe holds it, asked again every millisecond. It
  // says each gap it leaves, from its commit's return to its next ask (epoch ms): the lock free all that time, however
  // late its own waits ran)
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 0")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    const at = () => performance.timeOrigin + performance.now()
    console.log("on")
    for (;;) {
      try { db.exec("begin immediate") } catch { wait(1); continue }
      db.exec("insert into w values (1)"); wait(100); db.exec("commit")
      const free = at(); wait(10); console.log(free + " " + at())
    }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  const gaps: Array<readonly [number, number]> = []
  let pending = ""
  yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
  holder.stdout!.on("data", (d: Buffer) => {
    const lines = (pending + d.toString()).split("\n"); pending = lines.pop()!
    for (const l of lines) { const [a, b] = l.split(" ").map(Number); if (Number.isFinite(a) && Number.isFinite(b)) gaps.push([a!, b!]) }
  })
  // (fixed slots: the estimator checked as such, ticket 313. The probe's commits, on the committer's own schedule, take
  // the lock by their own asks alone; before ticket 603 a sample's ask could take it for a commit in flight, at the
  // sample's time, and GD3 judged that ask as the commit's)
  const gauge = probe(file, 200, 3, false)
  // (until 10 commits are judged and the holder has left 20 gaps, judged by progress, not a window: the committer's
  // slot keeps its holds within its share, about 1 s on this file held 0.9 of the time, longer as its holds grow, so
  // 10 s gave 6 to 46 commits. It gives up once no commit has come for one of its slots and the lease)
  let seen = 0, quiet = performance.now()
  while (judgeGaps(gauge.flights(), gaps).judged < 10 || gaps.length < 20) {
    const made = gauge.flights().length
    if (made > seen) { seen = made; quiet = performance.now() }
    if (performance.now() - quiet > gauge.flightSlot() + W_MAX) break
    yield* Effect.sleep(100)
  }
  const s = gauge.summary()
  // (each commit's bound, from what was measured of that commit rather than a fixed time: its asks begin at most
  // ASK_EVERY apart, plus its retry timers' latest lateness and its longest refused ask, R. A gap of the holder's that
  // is still open R after the commit began asking, and after the gap began, has an ask begin in it, which finds the
  // lock free and takes it; so the ask that takes the lock begins by the end of the first such gap (`judgeGaps`,
  // GD10). The holder's lag shows in its gaps, longer as its waits run late; the probe's in R. A gap too short for
  // the asks as late as they ran holds that commit to nothing. A probe that waits behind the lock, asking in SQLite's busy
  // handler or pausing longer between its asks, misses such gaps and fails; its own timers' lateness is the scheduler's,
  // past the delay each asked for, not its pauses)
  const { judged, longest, late, ask } = judgeGaps(gauge.flights(), gaps)
  // (what is checked first, then the controls: a probe asking in the busy handler finds the lock held at no sample)
  assert.deepEqual(late, [], `${late.length} of ${judged} commits missed a gap they could not miss (${s})`)
  assert.ok(gaps.length >= 20, `the control: the holder left ${gaps.length} gaps`)
  const q = (xs: ReadonlyArray<number>) => { const o = [...xs].sort((a, b) => a - b); return o.length === 0 ? "none" : [0.1, 0.5, 0.9, 1].map((p) => o[Math.min(o.length - 1, Math.floor(p * o.length))]!.toFixed(1)).join("/") }
  const fl = gauge.flights()
  const dist = `p10/p50/p90/max: gaps ${q(gaps.map(([a, b]) => b - a))} ms, lateBy ${q(fl.map((f) => f.lateBy))}, refused ${q(fl.map((f) => f.refused))}, waits ${q(fl.map((f) => f.took - f.asked))}`
  assert.ok(judged >= 10, `the control: ${judged} commits asked through a gap their asks could not miss (${s}); ${dist}; ask ${ask.toFixed(1)}`)
  assert.ok(gauge.rho() > 0.5, `the control: the lock was not found held (${s})`)
  return `${s}; ${judged} commits asked through such a gap, each took the lock in it, the longest wait ${Math.round(longest)} ms; an ask ${ask.toFixed(2)} ms at most; ${dist}`
}).pipe(Effect.scoped))

await check("GD4 a step's hops add the read loops' iteration as the runners account for it: from reads 1 s apart, each 200 ms and finding a message, a hop waits 700 ms; a first element's claims are hops", Effect.gen(function* () {
  // (from reads given: one loop, reads 1 s apart start to start, each 200 ms; a second loop's empty reads count for
  // the gaps, not for the read a hop waits for)
  const one = Array.from({ length: 10 }, (_, i) => ({ pid: 1, start: i * 1000, ms: 200, found: 1 }))
  const empty = Array.from({ length: 10 }, (_, i) => ({ pid: 2, start: i * 1000 + 300, ms: 5, found: 0 }))
  assert.equal(Math.round(loopIteration(one)), 700, `reads 1 s apart, 200 ms each, made a hop ${loopIteration(one)} ms`)
  assert.equal(Math.round(loopIteration([...one, ...empty])), 700, `empty reads changed the read a hop waits for: ${loopIteration([...one, ...empty])} ms`)
  assert.equal(loopIteration([]), 0, "the control: no reads made a hop wait")
  assert.deepEqual(K_FIRST, { commits: 8, hops: 4 }, `a first element counted ${JSON.stringify(K_FIRST)}, not 8 commits and its 4 claims as hops`)
  // (as a runner accounts for them, beside a file, read by the probe)
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "loops.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  const gauge = probe(file, 200, 3, false)   // (fixed slots: the estimator checked as such, ticket 313)
  accountLoops(file)
  const hook = (globalThis as { [k: symbol]: { loop: (start: number, preEnd: number, end: number, shards: number, requests: ReadonlyArray<string>) => void } })[Symbol.for("shem/cluster/testing")]!
  const t0 = performance.now() - 20_000
  for (const r of one) hook.loop(t0 + r.start, t0 + r.start, t0 + r.start + r.ms, 1, ["1"])
  yield* Effect.sleep("1 second")
  const i = gauge.iteration()
  assert.ok(Math.abs(i - 700) < 1, `the probe read a hop of ${i} ms from the runners' account, not 700`)
  // (the gate read once the probe's samples give a verdict on the free file: while too sparse a gate is its ceiling,
  // ticket 593; judged by the samples' arrival, not a window)
  const known = yield* untilDense(gauge)
  assert.ok(known.dense, known.why)
  const free = gauge.gate(0, { commits: 0, hops: 4 })
  assert.ok(Math.abs(free - 2800) < 4, `four hops gated ${free} ms, not 4 × 700`)
  return `a hop ${Math.round(i)} ms; four hops ${Math.round(free)} ms`
}).pipe(Effect.scoped))

await check("GD5 a commit's expected wait counts its wait behind its own process's queue, as the runners account for their writes' waits for the connection", Effect.gen(function* () {
  // (from waits given: the lock held half the time, 10 ms a commit, so 20 ms; and 600 ms behind the process's queue)
  const half = Array.from({ length: 100 }, (_, i) => ({ latency: 12, hold: 10, busy: i % 2 }))
  assert.equal(derive(half, 0, undefined, behindQueue([400, 800])).expected, 620, "waits of 400 and 800 ms behind the queue did not add 600 ms to E")
  assert.equal(behindQueue([]), 0, "the control: no waits added to E")
  // (as a runner accounts for them, beside a file, read by the probe: a read's wait and a lent holder's count for nothing)
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "queue.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  const gauge = probe(file, 200, 3, false)   // (fixed slots: the estimator checked as such, ticket 313)
  accountLoops(file)
  const hook = (globalThis as { [k: symbol]: { conn: (queue: string, lent: boolean, asked: number, given: number) => void } })[Symbol.for("shem/cluster/testing")]!
  hook.conn("normal", false, 0, 400)
  hook.conn("normal", false, 1000, 1800)
  hook.conn("read", false, 0, 5000)
  hook.conn("normal", true, 0, 5000)
  hook.conn("urgent", false, 0, 5000)
  yield* Effect.sleep("1 second")
  const state = gauge.state()
  assert.ok(state.includes("Q 600 ms"), `the probe read ${state}, not 600 ms behind the queue`)
  assert.ok(gauge.expected() >= 600, `E was ${gauge.expected()} ms, without the 600 ms behind the queue`)
  return state
}).pipe(Effect.scoped))

await check("GD6 on a file another process holds for the middle half of each of the probe's slots, in phase with them, ρ is the occupancy measured, within 4 binomial σ", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "phase.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  const slot = 50
  const gauge = probe(file, slot, 3, false)   // (fixed slots, in phase with the holder: ticket 313)
  // (the probe's slot clock, once its child has started)
  while (gauge.slotsFrom() === undefined) yield* Effect.sleep("10 millis")
  const from0 = gauge.slotsFrom()!
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 600000")
    const wait = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
    const at = () => performance.timeOrigin + performance.now()
    const E = ${from0}, S = ${slot}
    let k = Math.ceil((at() - E) / S)
    for (;;) {
      // (held from a quarter of slot k to three quarters: its middle half; each hold in epoch ms)
      wait(E + k * S + S / 4 - at()); db.exec("begin immediate"); const a = at(); db.exec("insert into w values (1)")
      wait(E + k * S + 3 * S / 4 - at()); db.exec("commit"); console.log(a + " " + at())
      // (the next slot whose quarter mark is still ahead: a commit woken late, past its slot's end, skipped the next
      // slot when this counted from slot starts, ticket 457)
      k = Math.max(k + 1, Math.ceil((at() - E - S / 4) / S))
    }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  const holds: Array<readonly [number, number]> = []
  let pending = ""
  holder.stdout!.on("data", (d: Buffer) => {
    const lines = (pending + d.toString()).split("\n"); pending = lines.pop()!
    for (const l of lines) { const [a, b] = l.split(" ").map(Number); if (Number.isFinite(a) && Number.isFinite(b)) holds.push([a!, b!]) }
  })
  // (the window from the holder's start: the probe's samples and holds before it are subtracted)
  const from = performance.timeOrigin + performance.now()
  const n0 = gauge.n(), busy0 = gauge.rho() * n0, own0 = gauge.ownHeld(), late0 = gauge.late(), o0 = gauge.offsets().length
  yield* Effect.sleep("12 seconds")
  const to = performance.timeOrigin + performance.now()
  const n = gauge.n() - n0
  const rho = (gauge.rho() * gauge.n() - busy0) / n
  const other = holds.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0)
  const held = (other + gauge.ownHeld() - own0) / (to - from)
  const sigma = Math.sqrt(held * (1 - held) / n)
  // (what the probe is checked for, the aliasing ticket 313 guards against: its counted samples fall uniformly in
  // their slots, whatever the holder does. Kolmogorov-Smirnov's D over their places in their slots, against the
  // critical value at the tail 4 binomial σ leave, 6e-5: 2.28/√m. Before ticket 457 the check asked instead for the
  // holder to hold about half the time, 0.3 to 0.7; its waits, woken late under load, stretched that to 0.76 to 0.89,
  // and at load 15 its holds slipped off the slots' middles however it waited: a control of the holder's timing, when
  // the holds it measured are what ρ is judged against)
  const places = [...gauge.offsets().slice(o0)].sort((a, b) => a - b), m = places.length
  const D = places.reduce((d, x, i) => Math.max(d, (i + 1) / m - x, x - i / m), 0), Dmax = 2.28 / Math.sqrt(Math.max(1, m))
  // (and how strongly this run tests ρ in phase, reported, not judged: the share of the slots' middles the holds
  // covered, what a sampler at each slot's middle would read)
  const middles: Array<number> = []
  for (let k = Math.ceil((from - from0) / slot - 0.5); from0 + (k + 0.5) * slot <= to; k++) middles.push(from0 + (k + 0.5) * slot)
  const mid = middles.filter((t) => holds.some(([a, b]) => a <= t && t <= b)).length / Math.max(1, middles.length)
  assert.ok(n >= 120, `the probe took ${n} samples in 12 s`)
  assert.ok(m >= 120, `the probe said where ${m} of its samples fell in their slots in 12 s`)
  assert.ok(D <= Dmax,`the probe's samples are not uniform in their slots: D ${D.toFixed(3)} over ${m} samples, over ${Dmax.toFixed(3)}`)
  assert.ok(Math.abs(rho - held) <= 4 * sigma, `on a file held ${held.toFixed(3)} of the time, in phase with the slots, the probe measured ρ ${rho.toFixed(2)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ off`)
  // (and the probe's commits are not placed by its samples, ticket 603: the share of commits begun within 1 ms after
  // a sample's time is what a commit timed apart from the samples meets by chance, 1 ms of each ${slot} ms slot, within
  // 4 binomial σ. A commit made on the sample that found the lock free, as before, begins within a millisecond of it
  // every time: the control, those commits' own times checked the same way)
  const dues = [...gauge.dues()].sort((a, b) => a - b)
  const afterSample = (t: number) => { let lo = 0, hi = dues.length - 1, at = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (dues[m]! <= t) { at = m; lo = m + 1 } else hi = m - 1 } return at < 0 ? Infinity : t - dues[at]! }
  const inWindow = gauge.flights().filter((f) => f.asked >= from && f.asked <= to)
  const close = (ts: ReadonlyArray<number>) => ts.filter((t) => afterSample(t) < 1).length
  const p = 1 / slot, nf = inWindow.length, allowed = nf * p + 4 * Math.sqrt(nf * p * (1 - p)) + 1
  const placed = close(inWindow.map((f) => f.asked))
  assert.ok(placed <= allowed, `${placed} of the probe's ${nf} commits began within 1 ms after a sample, over the ${allowed.toFixed(1)} commits timed apart from the samples meet by chance: its commits are placed by its samples`)
  // (the control is what gives the check its power: as many commits, each begun at its sample, are found placed, past
  // what chance allows, so too few commits to tell fails here by name. A fixed 20 in 12 s failed a correct probe under
  // load, load 33: the committer's slot follows its hold, and it made 9, ticket 608)
  assert.ok(close(dues.slice(0, nf).map((d) => d + 0.05)) > allowed, `the control: ${nf} commits begun at their samples were not found placed by them, ${allowed.toFixed(1)} allowed by chance`)
  return `held ${held.toFixed(3)}, ρ ${rho.toFixed(2)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ, D ${D.toFixed(3)} of ${Dmax.toFixed(3)} (a middle sampler would read ${mid.toFixed(3)}), ${gauge.late() - late0} not counted (state not known); ${placed} of ${nf} commits within 1 ms after a sample, ${allowed.toFixed(1)} allowed`
}).pipe(Effect.scoped))

await check("GD7 a probe whose samples are too few for its σ says so, and its run is judged by its own progress: gates met pass, one missed fails; enough samples, a free machine, a saturated or hung storage give their own verdicts", Effect.sync(() => {
  // (n samples, a fraction rho of them held; the others probes made, each `latency` ms, holding `hold`)
  const of = (n: number, rho: number, latency: number, hold: number) =>
    Array.from({ length: n }, (_, i) => i < Math.round(rho * n) ? { busy: 1 } : { latency, hold, busy: 0 })
  // (a loaded run like the A/B round's, ρ 0.93 and Q 4 s, for 4 minutes: 1,200 samples, 4.3 commits a second)
  const loaded = derive(of(1200, 0.93, 400, 150), 0, { commits: 1032, ms: 240_000 }, 4000)
  assert.ok(!loaded.sparse, `1,200 samples at ρ 0.93 gave no verdict: ${loaded.why}`)
  // (the same storage, 20 s of it: 100 samples put E anywhere from 1.6 to 10 s)
  const short = derive(of(100, 0.93, 400, 150), 0, { commits: 86, ms: 20_000 })
  assert.ok(short.sparse && short.why.startsWith("probe too sparse: 100 samples"), short.why)
  // (a free machine, a few seconds: no sample held, the bound a few ms whatever ρ in its band)
  const free = derive(of(20, 0, 3, 2), 0, { commits: 20, ms: 4000 })
  assert.ok(!free.sparse, `a free machine's 20 samples gave no verdict: ${free.why}`)
  // (every sample held: saturated over 1,000, not known over 10)
  const full = derive(of(1000, 1, 0, 0), 0, { commits: 1000, ms: 200_000 })
  assert.ok(!full.sparse && full.saturated, full.why)
  const few = derive(of(10, 1, 0, 0), 0, { commits: 10, ms: 2000 })
  assert.ok(few.sparse, `10 samples, all held, read as known: ${few.why}`)
  assert.ok(derive([], 0).sparse, "no samples read as known")
  // (a probe in flight for the lease is a hang, whatever the samples)
  const hung = derive([], W_MAX + 1)
  assert.ok(!hung.sparse && hung.why.startsWith("the storage hung"), hung.why)
  // (the verdict, by the run's own progress while too sparse (ticket 593): a run whose gates were met passes, one cut
  // off at its gate fails; a control that failed is still said as a control)
  const gauge = (d: ReturnType<typeof derive>) => ({ summary: () => "summary", saturated: () => d.saturated, sparse: () => d.sparse, why: () => d.why, worst: () => d.l, iteration: () => 0, state: () => d.state, began: () => performance.now(), own: () => "own" }) as unknown as Probe
  const said: Array<string> = []
  const log = console.log
  console.log = (...xs: Array<unknown>) => { said.push(xs.join(" ")) }
  const verdicts = (() => {
    try {
      return [
        report("met", [], Exit.succeed(1), gauge(short)),
        report("cut", [], Exit.fail(new Gated(1000)), gauge(short)),
        report("control", [], Exit.fail(new Error("a control failed")), gauge(short)),
        report("known", [], Exit.succeed(1), gauge(loaded))
      ]
    } finally { console.log = log }
  })()
  const line = (name: string) => said.find((l) => l.includes(` - ${name}: liveness`)) ?? ""
  assert.deepEqual(verdicts, [false, true, true, false], `report's failures: ${verdicts.join(", ")}`)
  assert.ok(line("met").startsWith("ok - met: liveness by its own progress") && line("met").includes("probe too sparse"), line("met"))
  assert.ok(line("cut").startsWith("not ok - cut: liveness or a control") && line("cut").includes("probe too sparse"), line("cut"))
  // (and each gate read while too sparse is its ceiling, no estimate narrowing it; known, the estimate)
  const step = { commits: 3, hops: 2 }
  assert.equal(gateOf(short, 1000, step, () => 50), 1000 + 5 * W_MAX, "a gate read while too sparse is not its ceiling")
  assert.equal(gateOf(loaded, 1000, step, () => 50), 1000 + 3 * Math.min(loaded.l, W_MAX) + 2 * 50, "a gate read from enough samples is not its estimate")
  assert.ok(line("control").startsWith("not ok - control: liveness or a control"), line("control"))
  assert.ok(line("known").startsWith("ok - known: liveness"), line("known"))
  return short.why.split(" (")[0]!
}))

// (GD8's body, and GD12's: the same check with the sampler stalled once, by order, ticket 608; and GD13's, its verdict
// lost as soon as it is given, by order, ticket 612; and GD14's, its sampler stopped, ticket 620)
const denseBody = (stall: number, lose = false, commitHold = 0) => Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "dense.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  // (the contender, as GD3's: the lock held 80 ms, let go for 20 ms, so ρ is about 0.8, where 1 s slots need about
  // 145 s for a verdict: the band on E = h ρ / (1 − ρ) narrows to a factor of 2 at about 145 samples)
  // (each hold said, as GD3's holder says them, epoch ms: the file's held fraction measured, not assumed)
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 0"); db.exec("pragma synchronous = off")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    const at = () => performance.timeOrigin + performance.now()
    for (;;) {
      try { db.exec("begin immediate") } catch { wait(1); continue }
      const a = at(); db.exec("insert into w values (1)"); wait(80); db.exec("commit"); console.log(a + " " + at()); wait(20)
    }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  const holds: Array<readonly [number, number]> = []
  let pending = ""
  holder.stdout!.on("data", (d: Buffer) => {
    const lines = (pending + d.toString()).split("\n"); pending = lines.pop()!
    for (const l of lines) { const [a, b] = l.split(" ").map(Number); if (Number.isFinite(a) && Number.isFinite(b)) holds.push([a!, b!]) }
  })
  // (the holder proves its setup before the probe starts: it has said 10 holds, a second of its cycle, and held the
  // file about 0.8 of their span, so a holder not yet running (GD8 under load, ticket 596: 0 holds said by the
  // verdict at 2 s) or not keeping its duty gives no verdict, said as a harness error, never a probe judged on a file
  // the holder did not hold. The wait is a guard on a process starting, not a window of the check)
  const proved = yield* until(() => holds.length >= 10, () => 30_000)
  setup(proved.done, `GD8's holder said ${holds.length} holds in 30 s, not the 10 it proves its duty by before the probe starts`)
  const d0 = duty(holds)
  setup(d0 > 0.7 && d0 < 0.9, `GD8's holder held the file ${d0.toFixed(3)} of its first ${holds.length} holds' span, not about 0.8, before the probe starts`)
  // (the slots it is kept under, and judged against: 1 s, so its floor, its own cost over its share, stays under half
  // of them under load: 119 ms of 200 ms slots at l313's rows, 2026-12-31, and a floor of 410 ms, h 41 ms, in r313f
  // run 3; at 200 ms the check could not apply there, and failed on its precondition)
  const slot = 1000
  // (the probe's commits and the contender's at \`synchronous = off\`: GD8 checks the steering, not the disk, which GD2
  // and GD3 measure. At \`full\`, under another suite's disk load, the probe's own commits held the lock 67 ms each and
  // its floor, their cost over its share, was 667 ms of its 1 s slots, ticket 457)
  const real = probe(file, slot, 3, true, "off", commitHold, stall)
  // (GD13: once the probe has given a verdict, its gauge says sparse again, as a reading at the band's edge can the
  // next instant: `derive` reads the commits' rate from the log over the time elapsed, and the commit in flight, so a
  // verdict at the edge comes and goes with a frame written or a few ms passed. Ticket 612: at load 250 GD8's loop
  // ended on a verdict at 7274 ms, before any deadline it can set (10 s at the least), and its next read found none)
  let given = false
  const gauge: typeof real = lose ? { ...real, sparse: () => { if (given) return true; const sp = real.sparse(); if (!sp) given = true; return sp } } : real
  const t0 = performance.now(), from = performance.timeOrigin + t0
  // (the samples a verdict needs at the ρ read so far: the fewest n whose 2σ band, as \`derive\` reads it, is narrow
  // enough, n equal samples a fraction ρ of them held)
  const needed = samplesNeeded
  // (a first look, two seconds, for ρ and the probe's floor: its own hold and its spin, each over its share)
  yield* Effect.sleep("2 seconds")
  // (ρ read at the top of its 2σ band so far, the effective samples as \`derive\` counts them: the samples needed grow
  // steeply toward ρ 1, and a ρ read low at the first look gave a window too short for the ρ the probe then read, s313
  // r313c: ρ 0.75 to 0.77)
  const w0 = gauge.weights(), e0 = w0.sq > 0 ? w0.sum * w0.sum / w0.sq : 0
  const rho0 = Math.min(0.95, gauge.rho() + 2 * Math.sqrt(gauge.rho() * (1 - gauge.rho()) / Math.max(1, e0))), n0 = needed(rho0)
  // (the deadline: the time its 1 s slots would take, from the probe's start, to give the n0 samples a verdict needs
  // at ρ's band top, at equal weights, held under the check's 60 s (55 s with its setup). A verdict before it is one its
  // slots could not have given, the claim itself, so the check waits for the verdict, not for a count planned from the
  // floor's rate: that plan fell short under load (r313f run 3: the floor rose with the probe's own holds, h 41 ms, and
  // late samples were dropped, 365 samples in 21.5 s, 196 effective, 336 needed), and for \`densify-never\` the plan
  // itself did not fit, so the mutant failed on the plan, not on the verdict it lacks)
  const deadline = Math.min(n0 * slot, 55_000)
  // (judged whenever the samples suffice, up to the deadline; the probe's floor, its own hold and its spin each over its
  // share, as it steers by it, read each 100 ms. The samples those floors let it take, at equal weights, are 100 / floor
  // each 100 ms, counted as they pass, not forecast)
  // (the verdict read once, each time round, and judged as read: read again after the loop, a verdict given at the
  // band's edge can be gone, and the loop's end on it judged as a deadline reached, ticket 612: "no verdict: by the
  // deadline, 7274 ms" where no deadline is under 10 s. GD13)
  let allowed = e0
  const floors: Array<number> = [gauge.floor()]
  // (a probe that stopped sampling failed, said as such at once, ticket 620: judged at the deadline by the samples
  // its floors allowed, it was a no-verdict whenever its floors were high, `stops-early` uncaught at floors of 81 ms.
  // A sampling probe fires once a slot, counted or late, and its slots are at most `slot`; each sample falls anywhere
  // in its slot, so two are at most two slots apart, and its timer fires at most its margin, under its share of a slot,
  // past its time; read each 100 ms. No firing for longer is a probe that stopped)
  const quietMax = 2 * slot + PROBE_SHARE * slot + 100
  let fired = gauge.n() + gauge.late(), firedAt = performance.now()
  let verdict = !gauge.sparse()
  while (!verdict && performance.now() - t0 < deadline) {
    yield* Effect.sleep("100 millis")
    const f = Math.max(1, gauge.floor()); floors.push(f); allowed += 100 / f
    const firings = gauge.n() + gauge.late()
    if (firings !== fired) { fired = firings; firedAt = performance.now() }
    if (performance.now() - firedAt > quietMax) assert.fail(`the probe stopped sampling: no sample fired in ${Math.round(performance.now() - firedAt)} ms, ${Math.round(performance.now() - t0)} ms in, where its slots, at most ${slot} ms, fire one at least every ${quietMax} ms (${fired} fired; ${gauge.own()})`)
    verdict = !gauge.sparse()
  }
  const took = performance.now() - t0
  const sorted = [...floors].sort((a, b) => a - b)
  const floorsSaid = `median ${Math.round(sorted[Math.floor(sorted.length / 2)]!)} ms, lowest ${Math.round(sorted[0]!)} ms, highest ${Math.round(sorted[sorted.length - 1]!)} ms`
  // (no verdict, never a pass, decision 1170, only at the deadline and only from what was measured, decision 1079: the
  // probe keeps to its share as it must, and under load its floor rises (the timers' lateness it spins, its own
  // commits' holds), so the samples its floors let it take by then fell short of what a verdict needs at ρ's band top
  // now. A probe whose floors let it take enough and that still gave none failed: \`stops-early\`)
  const wNow = gauge.weights(), eNow = wNow.sq > 0 ? wNow.sum * wNow.sum / wNow.sq : 0
  const rhoTop = Math.min(0.95, gauge.rho() + 2 * Math.sqrt(gauge.rho() * (1 - gauge.rho()) / Math.max(1, eNow))), nNow = needed(rhoTop)
  // (and it densified: it starts at its floor and steers down while sparse, below its 1 s. A probe kept at them
  // (\`densify-never\`) can still reach a verdict late, at a lower ρ, so the verdict alone does not show densifying:
  // r313-r1's unlocked batch, a verdict at 35 s on 174 samples. No verdict where its floor never fell below its slots)
  // (densifying is judged first, ticket 503: a probe whose floors let it go below its slots and whose slots never did
  // is `densify-never`, in its own words, whatever the samples; it gives about one sample a second, so the shortfall
  // below would otherwise hide it as a no-verdict once ρ rose after the first look: CB1's suite, 9 effective samples
  // of 798 by the 10 s deadline, floors at 30 ms)
  if (gauge.densest() >= slot && sorted[0]! >= slot) assert.fail(`no verdict: the probe's floor, its own cost over its share, never fell below its ${slot} ms slots (${floorsSaid}; ${gauge.own()})`)
  assert.ok(gauge.densest() < slot, `after the first look the probe's slots never went below its ${slot} ms (${gauge.own()}): nothing densified`)
  if (!verdict && allowed < nNow) assert.fail(`no verdict: by the deadline, ${Math.round(deadline)} ms (${Math.round(took)} ms in), the probe had ${Math.round(eNow)} effective samples of the ${nNow} a verdict needs at ρ ${rhoTop.toFixed(2)}, and its floors, its own cost over its share (${100 * PROBE_SHARE}%: ${floorsSaid}), let it take at most ${Math.round(allowed)} (${gauge.own()})`)
  assert.ok(verdict, `by the deadline, ${Math.round(took)} ms (its ${slot} ms slots' ${Math.round(deadline)} ms for ${n0} samples), the probe gave no verdict: ${gauge.why()}; ${gauge.own()}; ${Math.round(eNow)} effective samples, ${nNow} needed at ρ ${rhoTop.toFixed(2)}, its floors letting it take ${Math.round(allowed)}`)
  // (and the verdict is one its slots could not have given by then: in that time its 1 s slots give at most
  // took / slot + 1 samples (one a slot from its start, after t0), all of equal weight, fewer than the effective
  // number it gave its verdict on)
  { const w = gauge.weights(), e = w.sum * w.sum / w.sq
    assert.ok(e > took / slot + 1, `the verdict came at ${Math.round(took)} ms, where its ${slot} ms slots give up to ${Math.round(took / slot + 1)} samples, not fewer than its ${Math.round(e)} effective: its slots could have given it`) }
  // (the file's held fraction from the probe's start, the other's holds and the probe's own, against the probe's ρ
  // within 4σ of its effective samples, as GD3 judges it: at its verdict, about 7 s in, ρ read 0.69 once where the
  // fixed 0.7 to 0.9 had held while the window ran 20 s and more)
  const to = performance.timeOrigin + performance.now()
  const other = holds.reduce((a, [x, y]) => a + Math.max(0, Math.min(y, to) - Math.max(x, from)), 0)
  const held = (other + gauge.ownHeld()) / (to - from)
  const rho = gauge.rho()
  const w = gauge.weights(), eff = w.sum * w.sum / w.sq
  const sigma = Math.sqrt(held * (1 - held) / eff)
  setup(held > 0.7 && held < 0.9, `GD8's holder held the file ${held.toFixed(3)} of the probe's window, not about 0.8 (${holds.length} holds said, ρ ${rho.toFixed(2)}, ${Math.round(took)} ms)`)
  assert.ok(Math.abs(rho - held) <= 4 * sigma, `on a file held ${held.toFixed(3)} of the time the probe measured ρ ${rho.toFixed(2)} over ${Math.round(eff)} effective samples, ${((rho - held) / sigma).toFixed(1)} σ off`)
  // (its spin within its share of a core, as its floor keeps it: the spin it counts is what it spends, GD12)
  assert.ok(gauge.spinShare() <= PROBE_SHARE, `the probe's spin took ${(100 * gauge.spinShare()).toFixed(1)}% of a core, over its share (${gauge.own()})`)
  return `held ${held.toFixed(3)}, ρ ${rho.toFixed(2)} (${((rho - held) / sigma).toFixed(1)} σ), ${gauge.n()} samples (${Math.round(w.sum * w.sum / w.sq)} effective), ${n0} needed at ρ ${rho0.toFixed(2)}, a verdict in ${Math.round(took)} ms of its slots' ${Math.round(deadline)} ms; ${gauge.own()}`
}).pipe(Effect.scoped)
const dense = (name: string, stall: number, lose = false) => check(name, denseBody(stall, lose))
await dense("GD8 a densifying probe starts at its own cost over its share, and on a file held 80% of the time gives a verdict where its 1 s slots could not", 0)
// (GD12: one stall of the sampler's thread, 400 ms, as a pause under load gives, by order, ticket 608. Its margin, the
// latest of the last 100 firings' lateness, then held its spin at a quarter of its slots for the next 100 firings, its
// floor, that spin over its share, at its slots, and its slots at 1 s: on an idle machine one 373 ms pause held its
// spin at 250 ms a sample, 25% of a core, for the rest of the run, and gave no verdict)
await dense("GD12 GD8's probe with its sampler stalled 400 ms once, as a pause under load stalls it, still densifies and gives a verdict, its spin within its share", 400)
await dense("GD13 GD8's probe whose verdict is lost as soon as it is given, as one at its band's edge can be, is judged on the verdict it gave", 0, true)
// (GD14: a probe that stops sampling, by order, ticket 620: its sampler's thread stopped for good after its 10th firing,
// and its own commits held 8 ms, so its floor, their hold over its share, is about 80 ms, as under load (ticket 620's
// run: 81 ms). Its floors then let it take fewer samples than a verdict needs by the deadline, and GD8 judged it as
// that shortfall, a no-verdict, where the probe had stopped: `stops-early` went uncaught there, "34 effective samples
// of the 798 ... let it take at most 604". GD8 must say it stopped)
await check("GD14 GD8 judges a probe that stops sampling as stopped, whatever its floors allow", Effect.gen(function* () {
  const began = performance.now()
  const exit = yield* Effect.exit(denseBody(1e9, false, 8))
  const took = Math.round(performance.now() - began)
  assert.ok(Exit.isFailure(exit), `a probe whose sampler stopped passed GD8, in ${took} ms`)
  const text = String(exit.cause)
  // (its words classed, not quoted: the batch reads a check's "no verdict" as the check's own, decision 1170)
  const said = text.includes("stopped sampling") ? "stopped" : /no verdict: by the deadline/.test(text) ? "its floors' shortfall by the deadline" : text.includes("gave no verdict") ? "a probe giving none" : "something else"
  assert.ok(said === "stopped", `a probe whose sampler stopped was judged as ${said}, not as stopped, in ${took} ms`)
  return `judged as stopped in ${took} ms`
}))

await check("GD9 a crash test too sparse for a verdict extends its span with its own calls until the probe gives one, never past its cap: the samples still needed at the top of ρ's band over the probe's rate, twice", Effect.gen(function* () {
  // (a stand-in gauge: sparse while \`left\` rounds remain, its samples \`e\` effective at ρ \`rho\`, its slot \`slot\` ms)
  const stand = (left: number, e: number, rho: number, slot: number) => {
    const g = { left, said: undefined as { ms: number; rounds: number } | undefined,
      sparse: () => g.left > 0, weights: () => ({ sum: e, sq: e }), rho: () => rho, slot: () => slot,
      extended: (ms: number, rounds: number) => { g.said = { ms, rounds } } }
    return g
  }
  const run = (g: ReturnType<typeof stand>, ms: number) => extendWhileSparse(g as unknown as Probe, () => Effect.andThen(Effect.sleep(`${ms} millis`), Effect.sync(() => { g.left-- })))
  // (not sparse: no round, nothing said)
  const none = stand(0, 100, 0.5, 30)
  yield* run(none, 1)
  assert.equal(none.said, undefined, `a probe not sparse was extended: ${JSON.stringify(none.said)}`)
  // (sparse for 3 rounds, its cap far: 3 rounds, said)
  const three = stand(3, 10, 0.8, 30)
  yield* run(three, 5)
  assert.equal(three.said?.rounds, 3, `a probe sparse for 3 rounds was extended ${three.said?.rounds} round(s)`)
  // (never a verdict: stopped at its cap, 2 (needed − e) slots, ρ at the top of its band)
  const e = 20, rho = 0.8, slot = 0.2
  const top = Math.min(0.95, rho + 2 * Math.sqrt(rho * (1 - rho) / e)), cap = 2 * Math.max(0, samplesNeeded(top) - e) * slot
  assert.ok(cap > 20 && cap < 2000, `the stand-in's cap is ${cap} ms`)
  const never = stand(1e9, e, rho, slot)
  const t0 = performance.now()
  // (bounded here: past its cap by a second, the extension is cut off, and the check fails in its words)
  yield* Effect.timeoutOption(run(never, 10), `${Math.round(cap + 1000)} millis`)
  const took = performance.now() - t0
  assert.ok(never.said !== undefined && took >= cap && took < cap + 10 + 200, `a probe never giving a verdict ran ${Math.round(took)} ms, its cap ${Math.round(cap)} ms (${never.said?.rounds} rounds)`)
  return `none when not sparse; 3 rounds for 3; stopped at its cap of ${Math.round(cap)} ms after ${never.said!.rounds} rounds`
}))

await check("GD10 GD3 judges each commit by its own asks: one ask descheduled elsewhere, or a winning ask's late return, fails no probe that took the lock in its gap, and asks that skip a gap still fail", Effect.sync(() => {
  // (a loaded run's shape, ticket 476: the holder's gaps 13 ms in every 113 (its 10 ms waits run late), each commit
  // asking in a hold, its timers 0.6 ms late and its refused asks 0.1 ms, taking the lock by an ask begun 1 ms into the
  // next gap. Under load one commit's refused ask was descheduled 15 ms, and another's winning ask returned 20 ms past
  // its gap's end. Before, one ask's time, the run's longest, was added to every commit's bound: no 13 ms gap was long
  // enough for any, so GD3 judged none and failed its control (0 of 47, load 21 to 30); and a commit was judged by
  // its ask's return, not its start. Each flight here is a commit's own asks, as the committer makes them since ticket
  // 603, no sample's ask among them)
  const T0 = 1.8e12, cycles = 40
  const gap = (i: number) => [T0 + i * 113 + 100, T0 + i * 113 + 113] as const
  const gaps = Array.from({ length: cycles }, (_, i) => gap(i))
  const flight = (i: number, o: { refused?: number; began?: number; took?: number } = {}) => {
    const began = o.began ?? gap(i)[0] + 1
    return { asked: T0 + i * 113 + 50, began, took: o.took ?? began + 0.1, lateBy: 0.6, refused: o.refused ?? 0.1 }
  }
  const fine = Array.from({ length: cycles }, (_, i) => i === 39 ? flight(i, { refused: 15 }) : i === 38 ? flight(i, { began: gap(i)[0] + 2, took: gap(i)[1] + 20 }) : flight(i))
  const j = judgeGaps(fine, gaps)
  assert.deepEqual(j.late, [], `a probe that took the lock in each gap it could not miss was judged late: ${j.late.join("; ")}`)
  assert.ok(j.judged >= 30, `the control: ${j.judged} of ${cycles} commits judged, where each asked through a 13 ms gap its asks, 2.7 ms apart, could not miss`)
  // (a probe that asks 50 ms apart, as SQLite's busy handler sleeps: each commit's first ask in the gap after the one
  // its asks could not miss, had they been as close as it said)
  const skipping = Array.from({ length: cycles - 1 }, (_, i) => flight(i, { began: gap(i + 1)[0] + 1 }))
  const k = judgeGaps(skipping, gaps)
  assert.equal(k.late.length, k.judged, `the control: of ${k.judged} commits that skipped the gap they could not miss, ${k.late.length} were judged late`)
  assert.ok(k.judged >= 30, `the control: ${k.judged} commits that skipped a gap judged`)
  return `${j.judged} of ${cycles} judged, none late; ${k.late.length} of ${k.judged} that skipped a gap late`
}))

process.exit(failed ? 1 : 0)
