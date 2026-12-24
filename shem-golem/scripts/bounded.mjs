// One command of test.sh under a deadline, so that a hang fails with diagnostics instead of sitting silent:
//   node scripts/bounded.mjs <seconds> <agent id or -> -- <command> [args...]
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

const argv = process.argv.slice(2)
const dash = argv.indexOf("--")
const [seconds, agent] = argv
const command = argv.slice(dash + 1)
if (dash !== 2 || !(Number(seconds) > 0) || command.length === 0) {
  console.error("usage: bounded.mjs <seconds> <agent id or -> -- <command> [args...]")
  process.exit(2)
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
const timer = setTimeout(() => {
  timedOut = true
  try { process.kill(-child.pid, "SIGTERM") } catch {}
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} }, KILL_AFTER).unref()
}, Number(seconds) * 1000)
child.on("close", (code) => {
  clearTimeout(timer)
  if (!timedOut) {
    process.stdout.write(out)
    process.stderr.write(err)
    process.exit(code ?? 1)
  }
  const lines = [`bounded: no answer in ${seconds} s: ${command.join(" ").slice(0, 300)}`]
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
