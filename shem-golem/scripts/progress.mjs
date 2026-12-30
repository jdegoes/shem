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
//
// After a check that hung or failed, the server is asked one new request (SHEM_GOLEM_HTTP: a Shem actor's method,
// which makes a router, the path every check's requests take). If it is not answered in `PROBE` ms, the server has
// stopped taking calls, which no check can pass: this says so and records it in SHEM_GOLEM_PROGRESS, and each check
// after it fails at once, not run, naming the check during which the server stopped, instead of each waiting out its
// own deadline. (Golem 1.6.4's executor once stopped taking any new call mid-run, idle, its health check passing:
// evidence/executor-stopped/; the checks after it took their deadlines one by one.)
import { spawn } from "node:child_process"
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs"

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
  // (its last 400 KB only: a test run's DEBUG log reaches gigabytes, more than one string holds. Read whole, a log over
  // 512 MB threw here, which ended this script before it had stopped the hung command, left running on to time out the
  // checks after it: a busy run of 2026-12-14)
  const fd = openSync(log, "r")
  try {
    const size = statSync(log).size, n = Math.min(size, 400_000), buffer = Buffer.alloc(n)
    readSync(fd, buffer, 0, n, size - n)
    return serverEvents(buffer.toString("utf8"), 30) || "# | (none)"
  } finally { closeSync(fd) }
}

const PROBE = 60_000
/** Whether the server answers a new request (with any status), or why not. */
const probe = async () => {
  const http = process.env.SHEM_GOLEM_HTTP
  if (!http) return { answered: true }
  const url = `${http.replace(/\/+$/, "")}/shem/hbtally/${encodeURIComponent(`arg:${JSON.stringify({ name: `probe-${Date.now()}` })}`)}/total`
  const t = Date.now()
  try {
    const r = await fetch(url, { method: "POST", body: "", signal: AbortSignal.timeout(PROBE) })
    await r.arrayBuffer()
    return { answered: true }
  } catch (e) { return { answered: false, why: `a request to ${url} unanswered after ${Date.now() - t} ms (${e?.name ?? e})` } }
}
/** The check during which the server stopped answering, if an earlier check found it so. */
const unanswering = () => {
  if (!file || !existsSync(file)) return undefined
  return readFileSync(file, "utf8").split("\n").find((l) => l.split(" ")[2] === "unanswering")?.split(" ")[1]
}
/** After a check that hung or failed: whether the server still answers; said, and recorded, if not. */
const checkServer = async () => {
  if (!file) return
  const p = await probe()
  if (p.answered) return
  console.log(`not ok - ${name}: the server answers no new request: ${p.why}; each check after this one fails, not run`)
  let tail
  try { tail = serverTail() } catch (e) { tail = `# | (the server's log could not be read: ${String(e?.message ?? e).split("\n")[0]})` }
  console.log(`# the server's last log lines:\n${tail}`)
  record("unanswering")
}

const stoppedDuring = unanswering()
if (stoppedDuring !== undefined) {
  console.log(`not ok - ${name}: not run: the server stopped answering requests during ${stoppedDuring} (said there)`)
  record("start")
  record("end not-run longest 0 ms in 0 ms")
  process.exit(1)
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
  // (the command is stopped first, so that nothing said about it can leave it running)
  stopGroup()
  console.log(`not ok - ${name}: no progress for ${minutes} min (no ok, not ok or # line since ${new Date(last).toISOString()}): stopped as hung`)
  console.log(`# ${name}'s last lines:\n${lastLines(recent, 20) || "# | (none)"}`)
  let tail
  try { tail = serverTail() } catch (e) { tail = `# | (the server's log could not be read: ${String(e?.message ?? e).split("\n")[0]})` }
  console.log(`# the server's last log lines:\n${tail}`)
  record(`hung ${minutes} min`)
}, 1_000)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { stopGroup(); process.exitCode = 130 })
child.once("error", (e) => { console.log(`not ok - ${name}: ${e.message}`); process.exit(1) })
// (on "close", once its output is read to its end: at "exit" its last lines may still be in the pipe, ticket 303)
child.once("close", async (code, sig) => {
  clearInterval(watch)
  longest = Math.max(longest, Date.now() - last)
  const exit = hung ? 124 : process.exitCode ?? code ?? 1
  if (exit !== 0 && exit !== 130) await checkServer()
  record(`end ${hung ? "hung" : code ?? sig} longest ${longest} ms in ${Date.now() - started} ms`)
  process.exit(exit)
})
