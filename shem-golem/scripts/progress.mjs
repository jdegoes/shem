// A check script run under a progress deadline, so that a hang fails instead of sitting silent:
//   node scripts/progress.mjs <name> <minutes> -- <command> [args...]
//
// The command runs in a process group of its own, its output passed through as it comes. A progress line is one that
// starts `ok`, `not ok` or `#`. If the command prints none for <minutes> (a few times its longest normal silence,
// test.sh), this prints `not ok - <name>: no progress for <minutes> min`, the command's last lines, and the last lines
// of the server's log (SHEM_GOLEM_SERVER_LOG), stops the command's group (SIGTERM, then SIGKILL after 5 s), and exits
// 124. Otherwise it exits with the command's code.
//
// Under scripts/golem-server.mjs (SHEM_GOLEM_PROGRESS set) each progress line, and the start and end of each command
// with its longest silence, is also appended to that file: golem-server.mjs counts them as progress of its own
// command (which captures a check's output until it ends), names the check running when it finds none, and says each
// check's longest silence at the end, the measure the deadlines are set from.
import { spawn } from "node:child_process"
import { appendFileSync, existsSync, readFileSync } from "node:fs"

const argv = process.argv.slice(2)
const dash = argv.indexOf("--")
const [name, minutes] = argv
const command = argv.slice(dash + 1)
if (dash !== 2 || !(Number(minutes) > 0) || command.length === 0) {
  console.error("usage: progress.mjs <name> <minutes> -- <command> [args...]")
  process.exit(2)
}
const DEADLINE = Number(minutes) * 60_000, KILL_AFTER = 5_000
const file = process.env.SHEM_GOLEM_PROGRESS
const record = (what) => { if (file) try { appendFileSync(file, `${Date.now()} ${name} ${what}\n`) } catch {} }
/** The last lines of a text, each marked as quoted. */
const lastLines = (text, n) => text.split("\n").filter((l) => l.trim() !== "").slice(-n).map((l) => `# | ${l.slice(0, 400)}`).join("\n")
/** The server log's last events, without colours or the span lines under each. */
const serverEvents = (text, n) => lastLines(text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => /^\s*\d{4}-\d\d-\d\dT/.test(l)).map((l) => l.trim()).join("\n"), n)
const serverTail = () => {
  const log = process.env.SHEM_GOLEM_SERVER_LOG
  if (!log || !existsSync(log)) return "# | (no server log)"
  const text = readFileSync(log, "utf8")
  return serverEvents(text.slice(-400_000), 30) || "# | (none)"
}

const started = Date.now()
let last = started, longest = 0, recent = "", hung = false
record("start")
const child = spawn(command[0], command.slice(1), { stdio: ["inherit", "pipe", "pipe"], detached: true })
const seen = (chunk, to) => {
  to.write(chunk)
  const text = chunk.toString("utf8")
  recent = (recent + text).slice(-20_000)
  for (const line of text.split("\n")) if (/^\s*(ok\b|not ok\b|#)/.test(line)) {
    const now = Date.now()
    longest = Math.max(longest, now - last)
    last = now
    record(`line ${line.slice(0, 200)}`)
  }
}
child.stdout.on("data", (c) => seen(c, process.stdout))
child.stderr.on("data", (c) => seen(c, process.stderr))
const stopGroup = () => {
  try { process.kill(-child.pid, "SIGTERM") } catch {}
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} }, KILL_AFTER).unref()
}
const watch = setInterval(() => {
  if (hung || Date.now() - last < DEADLINE) return
  hung = true
  console.log(`not ok - ${name}: no progress for ${minutes} min (no ok, not ok or # line since ${new Date(last).toISOString()}): stopped as hung`)
  console.log(`# ${name}'s last lines:\n${lastLines(recent, 20) || "# | (none)"}`)
  console.log(`# the server's last log lines:\n${serverTail()}`)
  record(`hung ${minutes} min`)
  stopGroup()
}, 1_000)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { stopGroup(); process.exitCode = 130 })
child.once("error", (e) => { console.log(`not ok - ${name}: ${e.message}`); process.exit(1) })
child.once("exit", (code, sig) => {
  clearInterval(watch)
  longest = Math.max(longest, Date.now() - last)
  record(`end ${hung ? "hung" : code ?? sig} longest ${longest} ms in ${Date.now() - started} ms`)
  process.exit(hung ? 124 : process.exitCode ?? code ?? 1)
})
