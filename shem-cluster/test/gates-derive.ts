/**
 * The liveness gates' per-commit bound (`gates.ts`), derived from the file's write lock: its occupancy ρ (the
 * fraction of probes that found it held when they asked), its service time h (a probe's hold), and the wait measured,
 * M: a commit's expected wait `E = max(h / (1 − ρ), M)`, the gate `base + k × min(max(E, in flight), W_MAX)`.
 *
 * - GD1 from probes given: one probe that waited 85 s among a hundred of 10 ms widens no gate to its ceiling (the
 *   bound was the worst latency seen, and on a saturated file, whose busy handler is not fair, one probe's 85 s wait
 *   put every gate at its ceiling); a lock held half the time doubles the service time; an expected wait of the lease
 *   or more is the storage saturated, and a gate missed then says so, with ρ, h, C and E;
 * - GD2 on a file another process holds 40% of the time (60 ms in every 150): the probe measures ρ about 0.4, not
 *   saturated, and the gate's bound is its expected wait, not the worst probe's latency;
 * - GD3 on a file three writers keep taking back (asking as the provider's writes ask), the probe is not starved: it
 *   asks for the lock as they do, where in SQLite's busy handler (sleeps growing to 100 ms) it lost to their quicker
 *   tries and, under load, waited up to 93 s.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit } from "effect"
import { derive, probe, W_MAX } from "./gates.js"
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
  return `bounds ${Math.round(outlier.l)}, ${half.expected}, ${longer.expected} ms; ${full.why}`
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
  return gauge.summary()
}).pipe(Effect.scoped))

await check("GD3 on a file whose lock three writers keep taking back, asking as the provider's writes ask, the probe is not starved: it commits through the run, and no probe waits near the lease", Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-cluster-gates-derive-"))
  const file = join(dir, "contended.db")
  { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal"); db.exec("create table w (x)"); db.close() }
  // (each writer: 40 ms holds 10 ms apart, and while busy asked again after 2 ms doubling to 50)
  for (let i = 0; i < 3; i++) yield* Effect.acquireRelease(Effect.sync(() => spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("pragma busy_timeout = 0")
    const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    let pause = 2
    for (;;) {
      try { db.exec("begin immediate") } catch { wait(pause); pause = Math.min(pause * 2, 50); continue }
      pause = 2; db.exec("insert into w values (1)"); wait(40); db.exec("commit"); wait(10)
    }`], { stdio: ["ignore", "ignore", "inherit"] })),
    (p) => Effect.sync(() => { p.kill("SIGKILL") }))
  yield* Effect.sleep("500 millis")
  const gauge = probe(file)
  yield* Effect.sleep("10 seconds")
  const s = gauge.summary()
  const commits = Number(/(\d+) commits/.exec(s)![1])
  const worst = Number(/worst (\d+) ms/.exec(s)![1])
  assert.ok(gauge.rho() > 0.5, `the control: the lock was not kept busy (${s})`)
  assert.ok(commits >= 10, `the probe made ${commits} commits in 10 s on a contended file: starved (${s})`)
  assert.ok(worst < 3000, `a probe waited ${worst} ms (${s})`)
  return s
}).pipe(Effect.scoped))

process.exit(failed ? 1 : 0)
