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
 *   miss it. The bound is measured beside each commit (the holder's gaps as they ran, the probe's timers' lateness and
 *   its asks' time), not a fixed time: "no probe waits half a second" failed a correct probe under test-all's load, a
 *   wait of 519 ms. Asking in SQLite's busy handler (sleeps growing to 100 ms, as the probe once did) or after a pause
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
 * - GD7 a probe whose samples are too few for its σ gives no verdict: the bound taken at both ends of ρ's 2σ band
 *   differs by more than a factor of 2 (20 s at ρ 0.93: 1.6 to 10 s a commit), and `report` says "liveness: no
 *   verdict, probe too sparse" for a run whose gates were met and for one cut off at a gate, never a gate silently
 *   too wide or too narrow. 1,200 samples at ρ 0.93 (4 minutes of a loaded run like the A/B round's), a free
 *   machine's few, every sample of 1,000 held (saturated), and a probe in flight for the lease (hung) still give one.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit } from "effect"
import { accountLoops, ASK_EVERY, behindQueue, derive, Gated, K_FIRST, loopIteration, probe, report, W_MAX } from "./gates.js"
import type { Probe } from "./gates.js"
import { tempDir } from "./temp.js"

let failed = false
const check = async (name: string, body: Effect.Effect<string, unknown>) => {
  const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "60 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
}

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
  const gauge = probe(file, 50)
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
  assert.ok(gauge.worst() < 1000, `the bound was ${Math.round(gauge.worst())} ms`)
  // (the holds the file serves, the other's 60 ms among the probe's own of under a millisecond: about 18 ms a commit,
  // not the probe's own hold, which stood for the runners' and under load was a third of theirs. h is ρ times the
  // time per commit, so it is checked as ρ is: against the held fraction times the time per commit, within the same
  // 4 σ; a fixed band, 20 to 60 ms, failed a correct probe whose ρ was 2.9 σ low, h 18.2 ms)
  const h = gauge.h(), perCommit = gauge.perCommit()
  assert.ok(Math.abs(h - held * perCommit) <= 4 * sigma * perCommit + 0.5, `the service time read ${h.toFixed(1)} ms, not the file's holds, ${(held * perCommit).toFixed(1)} ms a commit (${gauge.state()})`)
  // (the probe's summary first: what comes before its first ": " is the check's name, test-all.mjs)
  return `${gauge.summary()}; held ${held.toFixed(3)}, ρ ${rho.toFixed(2)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ, ${gauge.late()} not counted (state not known)`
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
  const gauge = probe(file)
  yield* Effect.sleep("10 seconds")
  const s = gauge.summary()
  // (each commit's bound, from what was measured beside it rather than a fixed time: its asks are at most ASK_EVERY
  // apart, plus its retry timers' latest lateness and its longest refused ask, R. A gap of the holder's that is still
  // open R and an ask's time after the commit began asking, and after the gap began, has an ask in it, which finds the
  // lock free and takes it; so the commit takes the lock by the end of the first such gap, an ask's time allowed for
  // its return. The holder's lag shows in its gaps, longer as its waits run late; the probe's in R. A gap too short for
  // the asks as late as they ran holds the probe to nothing. A probe that waits behind the lock, asking in SQLite's busy
  // handler or pausing longer between its asks, misses such gaps and fails; its own timers' lateness is the scheduler's,
  // past the delay each asked for, not its pauses)
  const ask = Math.max(0, ...gauge.flights().map((f) => f.refused))
  let judged = 0, longest = 0
  const late: Array<string> = []
  for (const f of gauge.flights()) {
    const r = ASK_EVERY + f.lateBy + f.refused
    const gap = gaps.find(([a, b]) => b - Math.max(a, f.asked) >= r + ask)
    if (gap === undefined || gap[0] > f.took) continue
    judged++
    longest = Math.max(longest, f.took - f.asked)
    if (f.took > gap[1] + ask) late.push(`asked at +${Math.round(f.asked - gaps[0]![0])} ms, took the lock ${Math.round(f.took - gap[1])} ms after the end of a gap of ${Math.round(gap[1] - gap[0])} ms that its asks, ${r.toFixed(1)} ms apart at most, could not miss`)
  }
  // (what is checked first, then the controls: a probe asking in the busy handler finds the lock held at no sample)
  assert.deepEqual(late, [], `${late.length} of ${judged} commits missed a gap they could not miss (${s})`)
  assert.ok(gaps.length >= 20, `the control: the holder left ${gaps.length} gaps in 10 s`)
  assert.ok(judged >= 10, `the control: ${judged} commits asked through a gap their asks could not miss (${s})`)
  assert.ok(gauge.rho() > 0.5, `the control: the lock was not found held (${s})`)
  return `${s}; ${judged} commits asked through such a gap, each took the lock in it, the longest wait ${Math.round(longest)} ms; an ask ${ask.toFixed(2)} ms at most`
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
  const gauge = probe(file)
  accountLoops(file)
  const hook = (globalThis as { [k: symbol]: { loop: (start: number, preEnd: number, end: number, shards: number, requests: ReadonlyArray<string>) => void } })[Symbol.for("shem/cluster/testing")]!
  const t0 = performance.now() - 20_000
  for (const r of one) hook.loop(t0 + r.start, t0 + r.start, t0 + r.start + r.ms, 1, ["1"])
  yield* Effect.sleep("1 second")
  const i = gauge.iteration()
  assert.ok(Math.abs(i - 700) < 1, `the probe read a hop of ${i} ms from the runners' account, not 700`)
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
  const gauge = probe(file)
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
  const gauge = probe(file, slot)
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
      k = Math.max(k + 1, Math.ceil((at() - E) / S))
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
  const n0 = gauge.n(), busy0 = gauge.rho() * n0, own0 = gauge.ownHeld(), late0 = gauge.late()
  yield* Effect.sleep("12 seconds")
  const to = performance.timeOrigin + performance.now()
  const n = gauge.n() - n0
  const rho = (gauge.rho() * gauge.n() - busy0) / n
  const other = holds.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0)
  const held = (other + gauge.ownHeld() - own0) / (to - from)
  const sigma = Math.sqrt(held * (1 - held) / n)
  assert.ok(n >= 120, `the probe took ${n} samples in 12 s`)
  assert.ok(held > 0.3 && held < 0.7, `the other held the file ${held.toFixed(3)} of the time, not about half`)
  assert.ok(Math.abs(rho - held) <= 4 * sigma, `on a file held ${held.toFixed(3)} of the time, in phase with the slots, the probe measured ρ ${rho.toFixed(2)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ off`)
  return `held ${held.toFixed(3)}, ρ ${rho.toFixed(2)} over ${n} samples, ${((rho - held) / sigma).toFixed(1)} σ, ${gauge.late() - late0} not counted (state not known)`
}).pipe(Effect.scoped))

await check("GD7 a probe whose samples are too few for its σ gives no verdict on liveness, met gates or missed, and says so; enough samples, a free machine, a saturated or hung storage still give one", Effect.sync(() => {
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
  // (the verdict: none, said as such, for a run whose gates were met and for one cut off at its gate; a control that
  // failed is still said as a control)
  const gauge = (d: ReturnType<typeof derive>) => ({ summary: () => "summary", saturated: () => d.saturated, sparse: () => d.sparse, why: () => d.why, worst: () => d.l, iteration: () => 0, state: () => d.state, began: () => performance.now() }) as unknown as Probe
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
  assert.deepEqual(verdicts, [true, true, true, false], `report's failures: ${verdicts.join(", ")}`)
  assert.ok(line("met").startsWith("not ok - met: liveness: no verdict, probe too sparse"), line("met"))
  assert.ok(line("cut").startsWith("not ok - cut: liveness: no verdict, probe too sparse"), line("cut"))
  assert.ok(line("control").startsWith("not ok - control: liveness or a control"), line("control"))
  assert.ok(line("known").startsWith("ok - known: liveness"), line("known"))
  return short.why.split(" (")[0]!
}))

process.exit(failed ? 1 : 0)
