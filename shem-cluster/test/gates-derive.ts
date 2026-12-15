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
 * - GD2 on a file another process holds 40% of the time (60 ms in every 150): the probe measures ρ about 0.4, not
 *   saturated, the service time about 35 ms (the other's 60 ms holds among the probe's own), and the gate's bound is
 *   its expected wait, not the worst probe's latency. The probe's own hold, under a millisecond here, stood for the
 *   service time before, and under load was a third of the runners' (135 to 208 ms against 412);
 * - GD3 on a file another process holds 100 ms in every 110, the probe is not starved: asking every 2 ms, it takes
 *   the lock within the next 10 ms gap. Asking in SQLite's busy handler (sleeps growing to 100 ms, as the probe once
 *   did) or after a pause doubling to 50 ms, its tries seldom fall in a gap: it waited seconds here, and up to 93 s in
 *   ticket 27 under load;
 * - GD4 a step's hops, each a message delivered through its receiver's read loop, add the loops' iteration as the
 *   runners account for it (`accountLoops`): from reads 1 s apart, each 200 ms and finding a message, a hop waits
 *   700 ms (500 to the next read's start, 200 for it), and a first element's four claims count as hops, not commits.
 *   Before, a gate counted commits only, and under load a read that found messages took 4.3 s at the median.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit } from "effect"
import { accountLoops, derive, K_FIRST, loopIteration, probe, W_MAX } from "./gates.js"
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

await check("GD2 on a file another process holds 40% of the time, the probe measures the occupancy, the storage is not saturated, and the bound is the expected wait", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "duty.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 600000")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    console.log("on")
    for (;;) { db.exec("begin immediate"); db.exec("insert into w values (1)"); wait(60); db.exec("commit"); wait(90) }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
  const gauge = probe(file)
  yield* Effect.sleep("8 seconds")
  const rho = gauge.rho()
  assert.ok(rho > 0.25 && rho < 0.55, `on a file held 40% of the time the probe measured ρ ${rho.toFixed(2)} (${gauge.state()})`)
  assert.ok(!gauge.saturated(), `the storage read as saturated: ${gauge.state()}`)
  assert.ok(gauge.worst() < 1000, `the bound was ${Math.round(gauge.worst())} ms`)
  // (the holds the file serves, the other's 60 ms among the probe's own of under a millisecond: about 35 ms a commit,
  // not the probe's own hold, which stood for the runners' and under load was a third of theirs)
  const h = gauge.h()
  assert.ok(h > 20 && h < 60, `the service time read ${h.toFixed(1)} ms, not the file's holds (${gauge.state()})`)
  return gauge.summary()
}).pipe(Effect.scoped))

await check("GD3 on a file another process holds 100 ms in every 110, the probe takes the lock in the next gap: no probe waits half a second", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "gaps.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  // (the contender: the lock held 100 ms, let go for 10 ms; while the probe holds it, asked again every millisecond)
  const holder = yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 0")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    console.log("on")
    for (;;) {
      try { db.exec("begin immediate") } catch { wait(1); continue }
      db.exec("insert into w values (1)"); wait(100); db.exec("commit"); wait(10)
    }`], { stdio: ["ignore", "pipe", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  yield* Effect.callback<void>((resume) => { holder.stdout!.once("data", () => resume(Effect.void)) })
  const gauge = probe(file)
  yield* Effect.sleep("10 seconds")
  const s = gauge.summary()
  const commits = Number(/(\d+) commits/.exec(s)![1])
  const worst = Number(/worst (\d+) ms/.exec(s)![1])
  assert.ok(gauge.rho() > 0.5, `the control: the lock was not found held (${s})`)
  assert.ok(commits >= 20, `the probe made ${commits} commits in 10 s: starved (${s})`)
  assert.ok(worst < 500, `a probe waited ${worst} ms for a lock let go every 110 ms (${s})`)
  return s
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

process.exit(failed ? 1 : 0)
