// Runs a suite's test files one after another, as `npm test` (`node test/run.mjs test`) and `npm run properties`
// (`node test/run.mjs properties`) do, and fails it on the first file that fails or hangs: a hang must fail, not sit
// silent. A file that prints nothing for longer than its deadline (a few times the longest it was measured silent;
// `SILENT`) is hung: the runner names it, shows the last lines it printed and what keeps it alive (test/hang-report.mjs,
// preloaded into each file, answers SIGUSR2), kills it and every process it started (its own process group: Miniflare's
// workerd too), and exits 1.
//
// A file's output goes to a file the runner reads as it grows (a file, not a pipe: a pipe's last lines can be lost when
// a test ends with process.exit, which macOS does not wait for), and is printed as it comes.
//
//   node test/run.mjs <test|properties> [file ...]   the suite, or only its steps that run the files named
//   SHEM_RUN_TIMES=1                                 also print each file's time and its longest silence
//   SHEM_RUN_SILENT_MS=<ms>                          one deadline for every file, in place of `SILENT`
import { spawn } from "node:child_process"
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

// A step: `ENV=value` words, then node's own arguments, then the file under test/.
const suites = {
  test: [
    "miniflare.mjs", "park-intercept.mjs", "adversarial.mjs", "adversarial3.mjs", "adversarial4.mjs",
    "adversarial5.mjs", "adversarial8.mjs", "adversarial9.mjs", "adversarial10.mjs", "adversarial16.mjs",
    "adversarial17.mjs", "adversarial18.mjs", "adversarial20.mjs", "adversarial24.mjs", "adversarial26.mjs",
    "adversarial27.mjs", "adversarial30.mjs", "adversarial36.mjs", "adversarial45.mjs", "adversarial46.mjs",
    "adversarial51.mjs", "adversarial52.mjs", "adversarial53.mjs", "adversarial61.mjs", "adversarial64.mjs",
    "adversarial78.mjs", "adversarial79.mjs", "adversarial80.mjs", "adversarial83.mjs", "adversarial84.mjs",
    "adversarial85.mjs", "adversarial86.mjs", "adversarial89.mjs", "adversarial92.mjs", "adversarial94.mjs",
    "adversarial95.mjs", "adversarial102.mjs", "adversarial103.mjs", "adversarial104.mjs", "adversarial108.mjs",
    "adversarial109.mjs", "adversarial110.mjs", "adversarial112.mjs", "adversarial113.mjs", "adversarial118.mjs",
    "adversarial121.mjs", "adversarial129.mjs", "adversarial-drop307.mjs", "ticket4-abort.mjs", "ticket8-outbox.mjs",
    "ticket9-functions.mjs", "ticket14-trigger-at.mjs", "ticket15-http.mjs", "ticket17-implementation.mjs",
    "ticket22-startup.mjs", "ticket23-functions.mjs", "evicted-mid-call.mjs", "reconnect-bounds.mjs",
    "reconnect-streams.mjs", "trigger-at-first.mjs", "abort-during-begin.mjs", "element-count-refused.mjs",
    "stream-bounds.mjs", "actor-stream-bounds.mjs", "actor-backpressure.mjs", "held-bound.mjs", "leases.mjs",
    "torn-stop.mjs", "room-waits.mjs", "held-answer.mjs", "stream-runs.mjs", "ends-scan.mjs", "alarm-refused.mjs",
    "trigger-refused.mjs", "ticket25-actor-trigger-at.mjs", "properties-addresses.mjs", "properties-timers.mjs",
    "properties-limits.mjs", "SHEM_PROPERTY_FAST=1 properties-consistency.mjs",
    "SHEM_PROPERTY_FAST=1 properties-values.mjs",
  ],
  properties: [
    "properties-addresses.mjs", "properties-timers.mjs", "properties-crashes.mjs", "properties-limits.mjs",
    "properties-delivery.mjs", "properties-refusals.mjs", "properties-consistency.mjs", "properties-faults.mjs",
    "properties-values.mjs",
    "SHEM_CF_LIMITS=kv --import ./test/limits-register.mjs properties-addresses.mjs",
    "SHEM_CF_LIMITS=kv --import ./test/limits-register.mjs properties-timers.mjs",
    "SHEM_CF_LIMITS=sqlite --import ./test/limits-register.mjs properties-addresses.mjs",
    "SHEM_CF_LIMITS=sqlite --import ./test/limits-register.mjs properties-timers.mjs",
  ],
}

// How long a file may print nothing before it is hung, in seconds: `DEFAULT_SILENT`, or a few times the longest silence
// measured for it (SHEM_RUN_TIMES=1), where that is longer.
const DEFAULT_SILENT = 120
// (measured on 2026-12-14, one file at a time: its longest silence, then the deadline about three times that)
const SILENT = {
  // (RB-CF3 waits out a caller's 40 tries, about three minutes, printing nothing: silent 188 s)
  "reconnect-bounds.mjs": 600,
  // (each prints once its runs are all done: silent 455 s, 150 s (45 s with SHEM_PROPERTY_FAST), 49 s)
  "properties-faults.mjs": 1500,
  "properties-consistency.mjs": 480,
  "properties-values.mjs": 180,
  // (silent 45 s)
  "properties-delivery.mjs": 180,
}

const TAIL = 30

const parse = (step) => {
  const words = step.split(" ")
  const env = {}
  while (/^[A-Z_]+=/.test(words[0])) { const [k, v] = words.shift().split("="); env[k] = v }
  const file = words.pop()
  return { env, node: words, file }
}

const run = (step) => new Promise((done) => {
  const { env, node, file } = parse(step)
  const silentMs = Number(process.env.SHEM_RUN_SILENT_MS ?? 0) || (SILENT[file] ?? DEFAULT_SILENT) * 1000
  const dir = mkdtempSync(join(tmpdir(), "shem-cf-run-"))
  const log = join(dir, "out.txt")
  const out = openSync(log, "w")
  const child = spawn(process.execPath, ["--import", "./test/hang-report.mjs", ...node, `test/${file}`], {
    cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", out, out], detached: true,
  })
  closeSync(out)
  current = child.pid
  const into = openSync(log, "r")
  const buffer = Buffer.alloc(1 << 16)
  let offset = 0, partial = "", lines = []
  const started = Date.now()
  let heard = started, longest = 0, exited = null, hung = false
  const read = () => {
    let n, any = false
    while ((n = readSync(into, buffer, 0, buffer.length, offset)) > 0) {
      offset += n; any = true
      const text = buffer.subarray(0, n).toString()
      process.stdout.write(text)
      const parts = (partial + text).split("\n")
      partial = parts.pop()
      lines.push(...parts)
      if (lines.length > TAIL) lines = lines.slice(-TAIL)
    }
    if (any) { const now = Date.now(); longest = Math.max(longest, now - heard); heard = now }
  }
  const finish = (code) => {
    clearInterval(tick)
    read()
    closeSync(into)
    rmSync(dir, { recursive: true, force: true })
    if (process.env.SHEM_RUN_TIMES) process.stdout.write(`[run] ${step}: ${((Date.now() - started) / 1000).toFixed(1)} s, longest silence ${(Math.max(longest, Date.now() - heard) / 1000).toFixed(1)} s\n`)
    done(code)
  }
  child.on("exit", (code, signal) => { exited = { code, signal } })
  const tick = setInterval(() => {
    read()
    if (exited) {
      // (its own exit, or killed: either way the rest of its group goes with it)
      try { process.kill(-child.pid, "SIGKILL") } catch {}
      return finish(hung ? "hung" : exited.code === 0 ? 0 : 1)
    }
    if (hung || Date.now() - heard <= silentMs) return
    hung = true
    const silent = ((Date.now() - heard) / 1000).toFixed(0)
    const report = (handles) => {
      process.stdout.write(`\n[run] HUNG: test/${file} (${step}) printed nothing for ${silent} s (deadline ${silentMs / 1000} s)\n`)
      process.stdout.write(`[run] its last ${lines.length} lines:\n${lines.map((l) => `[run]   ${l}`).join("\n")}\n`)
      process.stdout.write(`[run] ${handles}\n[run] killing it and every process it started\n`)
    }
    // (asked what keeps it alive; its answer is a line it prints, read within 3 s, or none: its loop is blocked)
    try { process.kill(child.pid, "SIGUSR2") } catch {}
    const askedAt = Date.now()
    const wait = setInterval(() => {
      read()
      const answer = lines.find((l) => l.startsWith("[hang-report]"))
      if (!answer && !exited && Date.now() - askedAt < 3000) return
      clearInterval(wait)
      report(answer ? answer.replace("[hang-report] ", "") : "open handles: no answer (its event loop is blocked)")
      try { process.kill(-child.pid, "SIGKILL") } catch {}
    }, 100)
  }, 250)
})

const [suite, ...only] = process.argv.slice(2)
if (!suites[suite]) { console.error(`usage: node test/run.mjs <${Object.keys(suites).join("|")}> [file ...]`); process.exit(2) }
const steps = suites[suite].filter((step) => only.length === 0 || only.includes(parse(step).file))
// (its files run in their own process groups, which a ^C does not reach: the one running is killed with the runner)
let current
process.on("SIGINT", () => { try { process.kill(-current, "SIGKILL") } catch {} process.exit(130) })
for (const step of steps) {
  const result = await run(step)
  if (result === "hung") { console.log(`[run] ${suite}: failed, test/${parse(step).file} hung`); process.exit(1) }
  if (result !== 0) { console.log(`[run] ${suite}: failed in test/${parse(step).file} (${step})`); process.exit(1) }
}
console.log(`[run] ${suite}: ${steps.length} file${steps.length === 1 ? "" : "s"} passed`)
