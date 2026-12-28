// A command run in a process group of its own, which is killed whole (ticket 178): the mutant runners' one way to run a
// control or a mutant (test/mutant-run.mjs). Before, each ran under `spawnSync` with a timeout that killed only the
// process it started: in ticket 118's F2 dev run 3 (2026-12-27) Cluster's mutant `lapse-by-time` timed out at 300 s,
// and 25 minutes later its child runner and its holder (stopped by `SIGSTOP`, holding its SQLite file's write lock)
// were still alive with parent 1.
//   node test/group-run.mjs <timeout ms> <result file> -- <command> [args...]
// - The command is started detached, as the leader of a new process group, its stdio this process's own.
// - At its timeout, and at its end, the whole group is sent `SIGKILL`: what the command started and left running goes
//   with it, a process that ignores `SIGTERM` or is stopped by `SIGSTOP` included (`SIGKILL` is never blocked, ignored
//   or held by a stop). The kill is then waited out, with no time of its own: `SIGKILL` cannot be refused, so a group
//   member still alive is a hang, said every `SAY_EVERY` ms with its pid and command, never taken as gone.
// - A descendant that left the group (its own `setsid`, or `detached`) is out of the group kill's reach. Every
//   `LOOK_EVERY` ms while the command runs, and at its end, this looks at every process (`ps`) and keeps each
//   descendant it finds (by pid and start time, so a reused pid is not taken for it). One still alive at the end
//   outside the group is a survivor: it is killed by pid, and named in the result, which the runner takes as a harness
//   error. One that left the group and was orphaned between two looks is not seen (said in the result as the limit).
// - The result file (JSON): { status, signal, timedOut, killedAtEnd: [...], survivors: [...] }, each process as
//   "<pid> <command>". This process exits 0 once it is written.
import { spawn, execFileSync } from "node:child_process"
import { appendFileSync, writeFileSync } from "node:fs"

const [timeoutArg, resultFile, dash, cmd, ...args] = process.argv.slice(2)
const timeout = Number(timeoutArg)
if (!(timeout > 0) || resultFile === undefined || dash !== "--" || cmd === undefined) {
  console.error("usage: group-run.mjs <timeout ms> <result file> -- <command> [args...]")
  process.exit(2)
}
/** How often the descendants are looked for while the command runs: each look is one `ps`. */
const LOOK_EVERY = 1_000
/** How often a group member still alive after its `SIGKILL` is said, while it is waited out. */
const SAY_EVERY = 5_000

/** Every process now: pid, parent, group, state, start time (`lstart`, five words) and command. */
const processes = () => execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })
  .split("\n").filter((l) => l.trim() !== "").map((l) => {
    const w = l.trim().split(/\s+/)
    return { pid: Number(w[0]), ppid: Number(w[1]), pgid: Number(w[2]), stat: w[3], start: w.slice(4, 9).join(" "), command: w.slice(9).join(" ") }
  })
const alive = (p) => !p.stat.startsWith("Z")
const named = (p) => `${p.pid} ${p.command.slice(0, 200)}`
const keyOf = (p) => `${p.pid} ${p.start}`

const child = spawn(cmd, args, { stdio: "inherit", detached: true })
const group = child.pid
/** Every descendant seen, by pid and start time. */
const seen = new Map()
const look = () => {
  let all
  try { all = processes() } catch { return [] }
  const mine = new Set([process.pid])
  // (a parent is listed before or after its children: grown until no more are found)
  for (let grown = true; grown;) {
    grown = false
    for (const p of all) if (!mine.has(p.pid) && (mine.has(p.ppid) || (group !== undefined && p.pgid === group))) { mine.add(p.pid); grown = true }
  }
  for (const p of all) if (p.pid !== process.pid && mine.has(p.pid)) seen.set(keyOf(p), p)
  // (test only: each look counted in a file, so a check's toy can wait for one, test/group-run-check.mjs)
  if (process.env.GROUP_RUN_LOOKS) appendFileSync(process.env.GROUP_RUN_LOOKS, "look\n")
  return all
}
const looking = setInterval(look, LOOK_EVERY)
let timedOut = false
const timer = setTimeout(() => { timedOut = true; killGroup() }, timeout)
const killGroup = () => { try { if (group !== undefined) process.kill(-group, "SIGKILL") } catch { /* (the group is gone) */ } }

const done = (status, signal) => {
  clearInterval(looking); clearTimeout(timer)
  // (its end: the descendants as they are now, then the group killed, and every member waited out)
  const atEnd = look()
  const left = atEnd.filter((p) => alive(p) && p.pgid === group && p.pid !== process.pid)
  killGroup()
  let said = Date.now()
  for (;;) {
    const still = processes().filter((p) => alive(p) && p.pgid === group && p.pid !== process.pid)
    if (still.length === 0) break
    if (Date.now() - said >= SAY_EVERY) { console.error(`group-run: group ${group} still alive after SIGKILL: ${still.map(named).join("; ")}`); said = Date.now() }
    execFileSync("sleep", ["0.05"])
  }
  // (a descendant outside the group, alive at the end: a survivor, killed by pid)
  const now = new Map(processes().filter(alive).map((p) => [keyOf(p), p]))
  const survivors = [...seen.values()].filter((p) => p.pgid !== group && now.has(keyOf(p)))
  for (const p of survivors) try { process.kill(p.pid, "SIGKILL") } catch { /* (gone meanwhile) */ }
  writeFileSync(resultFile, JSON.stringify({ status, signal, timedOut, killedAtEnd: left.map(named), survivors: survivors.map(named),
    limit: "a descendant that left the group and was orphaned between two looks is not seen" }) + "\n")
  process.exit(0)
}
child.on("error", (e) => { writeFileSync(resultFile, JSON.stringify({ status: null, signal: null, timedOut: false, error: String(e?.message ?? e), killedAtEnd: [], survivors: [] }) + "\n"); process.exit(0) })
child.on("exit", (status, signal) => done(status, signal))
