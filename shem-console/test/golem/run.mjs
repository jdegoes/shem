// `npm run golem` (ticket 198, decision 1021): Overview on a throwaway Golem server of code/shem-golem's harness past
// 10 000 agents. It is expected to fail until tickets 106 and 109 are fixed: run 1798694237 took the server to 127.9 of
// Golem's 128 GiB for agents after 500 to 1000 counters, where Golem traps ephemeral routers "Out of memory" (G58, G60).
// So it has two guards:
//
// - it refuses to start (exit 3) unless SHEM_CONSOLE_GOLEM_OK=1 is set, saying why;
// - while it runs, it samples the RSS of every process under it (the harness, its Golem server and the test) every
//   SAMPLE_MS, and once their sum passes SHEM_CONSOLE_GOLEM_RSS_GB (default 32 GiB) it stops them: SIGTERM to the
//   harness, which tears its server down, then SIGKILL to every process of the tree still there after STOP_MS, by
//   PID; it exits 4.
//
// Otherwise it exits with the harness's code. `--planted-guard` runs test/golem/hog.mjs (a child that holds memory)
// in place of the harness, so test/integration/golem-guard.test.ts proves the guard with a low threshold, no Golem.
import { spawn, spawnSync } from "node:child_process"
import { join } from "node:path"

export const REFUSED = 3, GUARDED = 4
const SAMPLE_MS = 2_000, STOP_MS = 30_000
const PACKAGE = join(import.meta.dirname, "..", "..")
const say = (line) => console.log(`[golem] ${line}`)

if (process.env.SHEM_CONSOLE_GOLEM_OK !== "1") {
  console.error("[golem] refused: set SHEM_CONSOLE_GOLEM_OK=1 to run it. This check is expected to fail until tickets 106 and 109 "
    + "are fixed: making 10 000 agents takes a Golem server to its memory limit (run 1798694237 reached 127.9 of 128 GiB "
    + "after 500 to 1000 counters, decision 1021). It stops its server once their RSS passes SHEM_CONSOLE_GOLEM_RSS_GB (32).")
  process.exit(REFUSED)
}
const limitGb = Number(process.env.SHEM_CONSOLE_GOLEM_RSS_GB ?? "32")
if (!(limitGb > 0)) { console.error(`[golem] SHEM_CONSOLE_GOLEM_RSS_GB is not a positive number: ${process.env.SHEM_CONSOLE_GOLEM_RSS_GB}`); process.exit(2) }
const limit = limitGb * 1024 ** 3
const planted = process.argv.includes("--planted-guard")

/** pid → [ppid, rss in bytes], from the process table. */
const table = () => {
  const r = spawnSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" })
  const out = new Map()
  for (const line of r.stdout.split("\n")) {
    const [p, pp, kb] = line.trim().split(/\s+/).map(Number)
    if (Number.isInteger(p) && Number.isInteger(pp)) out.set(p, [pp, (kb || 0) * 1024])
  }
  return out
}
/** `pid` and every descendant of it, with their summed RSS. */
const tree = (pid) => {
  const t = table(), children = new Map()
  for (const [p, [pp]] of t) children.set(pp, [...(children.get(pp) ?? []), p])
  const pids = [], walk = (p) => { if (t.has(p)) pids.push(p); for (const c of children.get(p) ?? []) walk(c) }
  walk(pid)
  return { pids, rss: pids.reduce((n, p) => n + t.get(p)[1], 0) }
}

if (!planted) {
  const install = spawnSync("npm", ["--prefix", join(PACKAGE, "..", "shem-golem"), "run", "reinstall"], { stdio: "inherit" })
  if (install.status !== 0) process.exit(install.status ?? 1)
}
const [cmd, args] = planted
  ? [process.execPath, [join(PACKAGE, "test", "golem", "hog.mjs")]]
  // (files named after the flags run alone, `npm run golem -- test/golem/capabilities.test.ts`: ticket 197)
  : [process.execPath, [join(PACKAGE, "..", "shem-golem", "scripts", "golem-server.mjs"), "--deploy", "--", "node", "../shem-console/test/golem/vitest.mjs",
    ...process.argv.slice(2).filter((a) => !a.startsWith("--"))]]
const child = spawn(cmd, args, { cwd: PACKAGE, stdio: "inherit", env: { ...process.env, PATH: `${join(PACKAGE, "node_modules", ".bin")}:${process.env.PATH}` } })
say(`started (pid ${child.pid}); its tree is stopped past ${limitGb} GiB of RSS`)
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { try { child.kill(s) } catch { /* (gone) */ } })

let guarded = false, peak = 0, stopped = []
/** SIGKILL, by PID, each of `pids` still there (never this process). */
const killAll = (pids) => { for (const p of pids) if (p !== process.pid) try { process.kill(p, "SIGKILL") } catch { /* (gone) */ } }
const sampler = setInterval(() => {
  if (guarded) return
  const { pids, rss } = tree(child.pid)
  peak = Math.max(peak, rss)
  if (rss <= limit) return
  guarded = true
  stopped = pids
  say(`not ok - golem-memory-guard: the run's processes reached ${(rss / 1024 ** 3).toFixed(1)} GiB of RSS, past ${limitGb} GiB: stopping them (tickets 106, 109)`)
  try { child.kill("SIGTERM") } catch { /* (gone) */ }
  // (the harness's own teardown first; what is left of the tree after STOP_MS, by PID)
  setTimeout(() => killAll([...new Set([...stopped, ...tree(child.pid).pids])]), STOP_MS).unref()
}, SAMPLE_MS)

child.on("exit", (code, signal) => {
  clearInterval(sampler)
  say(`peak RSS of the run's processes: ${(peak / 1024 ** 3).toFixed(2)} GiB`)
  if (guarded) {
    // (each process the guard saw, still there once the harness is gone: its server leads a group of its own, and an
    // orphan is no longer under the harness)
    killAll(stopped)
    // (until each is gone, at most STOP_MS: a SIGKILL is delivered, not awaited)
    const alive = (p) => { try { process.kill(p, 0); return true } catch { return false } }
    const until = Date.now() + STOP_MS
    const done = () => {
      const left = stopped.filter((p) => p !== process.pid && alive(p))
      if (left.length > 0 && Date.now() < until) return void setTimeout(done, 100)
      say(left.length === 0 ? `stopped by the memory guard: exit ${GUARDED}` : `stopped by the memory guard, but still there: ${left.join(" ")}`)
      process.exit(GUARDED)
    }
    return done()
  }
  process.exit(code ?? 1)
})
