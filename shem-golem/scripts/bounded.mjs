// One command of test.sh under a deadline, so that a hang fails with diagnostics instead of sitting silent:
//   node scripts/bounded.mjs <seconds> <agent id or -> -- <command> [args...]
//   node scripts/bounded.mjs --quiet <seconds> <agent id> -- <command> [args...]
//
// With --quiet (ticket 420, the coordinator's direction: the CLI's wait is cut by "no progress for N s" from the actor,
// not by a total wall time), the command is stopped only once the agent has made no progress for <seconds>: its oplog
// (Golem's REST API, the main component, SHEM_GOLEM_MAIN_COMPONENT) gained no entry, read every 5 s (shem/test-clock's
// `untilQuiet`); however long the whole takes while it moves, it runs on, and the run's own part bound stays the cap.
// The line is then `bounded: no progress in <seconds> s: <command>` with the same diagnostics. SHEM_BOUNDED_PROGRESS_FILE
// (for its own test, scripts/bounded-quiet-check.mjs) reads progress from a file's size instead.
//
// The command's output is passed through once it ends (stdout to stdout, stderr to stderr), with its exit code. If it
// has not ended in <seconds>, it is stopped (SIGTERM, then SIGKILL after 5 s), and this prints, on stdout, a line
// `bounded: no answer in <seconds> s: <command>`, then the diagnostics: the agent's metadata (`golem agent get <agent>
// -L --format json`, unless the agent is `-`) and the last lines of the server's log (SHEM_GOLEM_SERVER_LOG, ANSI
// colours stripped), each line marked `# | `; and exits 124. A caller that matches the command's output (test.sh's
// `check`) so reports the hang as its failure, with why.
//
// The deadlines come from the measured silences (test.sh's header: the longest silence of a passing run's checks, the
// shared part's 34 s or less, measured 2026-12-14) and are a few times that: test.sh's INVOKE_SECONDS.
import { spawn, spawnSync } from "node:child_process"
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"
import "./env.mjs"
import { untilQuiet } from "shem/test-clock"

const quietMode = process.argv[2] === "--quiet"
const argv = process.argv.slice(quietMode ? 3 : 2)
const dash = argv.indexOf("--")
const [seconds, agent] = argv
const command = argv.slice(dash + 1)
if (dash !== 2 || !(Number(seconds) > 0) || command.length === 0 || (quietMode && agent === "-" && !process.env.SHEM_BOUNDED_PROGRESS_FILE)) {
  console.error("usage: bounded.mjs [--quiet] <seconds> <agent id or -> -- <command> [args...] (--quiet needs an agent)")
  process.exit(2)
}
/** The agent's progress: its oplog's next index (an entry added moves it), or, for the check's own test, a file's size. */
let next = 1
const progress = async () => {
  const f = process.env.SHEM_BOUNDED_PROGRESS_FILE
  if (f) return existsSync(f) ? statSync(f).size : -1
  const api = process.env.SHEM_GOLEM_API_URL?.replace(/\/+$/, ""), comp = process.env.SHEM_GOLEM_MAIN_COMPONENT
  if (!api || !comp) throw new Error("no SHEM_GOLEM_API_URL or SHEM_GOLEM_MAIN_COMPONENT")
  const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
  for (;;) {
    const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${next}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) throw new Error(`oplog ${r.status}`)
    const j = await r.json(), got = (j.entries ?? []).length
    if (got === 0) return next
    next = j.next?.nextOplogIndex ?? next + got
    if (!j.next) return next
  }
}
const KILL_AFTER = 5_000, LOOK = 30_000
const quoted = (text, n) => text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => l.trim() !== "").slice(-n).map((l) => `# | ${l.slice(0, 400)}`).join("\n")
const serverTail = () => {
  const log = process.env.SHEM_GOLEM_SERVER_LOG
  if (!log || !existsSync(log)) return "# | (no server log)"
  // (its last 200 KB only: a run's log reaches gigabytes)
  const fd = openSync(log, "r")
  try {
    const size = statSync(log).size, n = Math.min(size, 200_000), buffer = Buffer.alloc(n)
    readSync(fd, buffer, 0, n, size - n)
    return quoted(buffer.toString("utf8"), 30) || "# | (none)"
  } finally { closeSync(fd) }
}
const child = spawn(command[0], command.slice(1), { stdio: ["ignore", "pipe", "pipe"], detached: true })
let out = "", err = ""
child.stdout.on("data", (d) => { out += d })
child.stderr.on("data", (d) => { err += d })
let timedOut = false
const stop = () => {
  timedOut = true
  try { process.kill(-child.pid, "SIGTERM") } catch {}
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} }, KILL_AFTER).unref()
}
const closed = new Promise((resolve) => child.on("close", resolve))
const timer = quietMode ? undefined : setTimeout(stop, Number(seconds) * 1000)
if (quietMode) untilQuiet(closed, progress, Number(seconds) * 1000, 5_000).then((x) => { if (!x.done) stop() }, () => {})
child.on("close", (code) => {
  clearTimeout(timer)
  if (!timedOut) {
    process.stdout.write(out)
    process.stderr.write(err)
    process.exit(code ?? 1)
  }
  const lines = [`bounded: ${quietMode ? "no progress" : "no answer"} in ${seconds} s: ${command.join(" ").slice(0, 300)}`]
  if (out.trim() !== "" || err.trim() !== "") lines.push("# its output:", quoted(out + err, 10))
  if (agent !== "-") {
    // (bounded too: a server that hangs the call may hang this read)
    const meta = spawnSync("golem", ["agent", "get", agent, "-L", "--format", "json"], { encoding: "utf8", timeout: LOOK })
    lines.push(`# ${agent}'s metadata:`, quoted(meta.error ? String(meta.error) : (meta.stdout || meta.stderr || "(nothing)"), 40))
  }
  lines.push("# the server's log:", serverTail())
  console.log(lines.join("\n"))
  process.exit(124)
})
