// npm test and the three property suites at once, on about ten throwaway Golem servers side by side (`npm run
// test:parallel`; `npm test` and `npm run properties…` keep running them one by one):
//   node scripts/parallel.mjs [--budget=<cores>] [--logs=<dir> [--server-logs]]
//                                                   the run (--budget: its CPU budget, BUDGET by default; --logs keeps
//                                                   each server's output there, and the server log of each that
//                                                   failed; --server-logs every one's)
//   node scripts/parallel.mjs --reap                only the reaper, below
//   node scripts/parallel.mjs --names-from <log>... the ok names of a sequential run's logs, for scripts/parallel-names.txt
//
// Each app is built once: this one (after test.sh's setup part: the Shem copy refreshed, cards, typecheck, names, the
// lock), the earlier revision (scripts/old-revision/apply.sh, in a copy of its own) and the ordering copy
// (scripts/ordering-copy.mjs --build). Each server gets its own clone of this directory (golem.yaml's port fragment,
// golem-temp/ and the rewrites of src/ and golem.yaml are per directory), `cp -c` with times kept, with ../shem and
// ../shem-cloudflare beside it (links to code/shem and code/shem-cloudflare), its build markers rewritten for its path
// (scripts/build-markers.mjs) so that its deploy builds nothing, and runs through that clone's scripts/golem-server.mjs:
//
//   S2   test.sh's deploy part: deploy-check, then shem deploy golem's (cli-deploy, cli-deploy-generated)
//   S11  test.sh's guard part: watch-moved (a deployment of its own, not deploy-check's)
//   S12  test.sh's deploys part: ticket 13's actors, four versions built and deployed in turn in its own clone
//   S1   test.sh's old part: the earlier revision's agents, deployed from its build, then old-agents-check
//   S3   held-bound           S4   watch-held (it holds its calls' inboxes)
//   S7   test.sh's shared part: the checks that can share a server, then those that read the agents they made
//   S8   properties (timers)  S9   properties:delivery   S10  properties:restarts (each swept: scripts/swept.sh)
//   S6   throughput
//   S5   test.sh's latency part: leases, timer-prompt, interrupt-prompt
//   S13  test.sh's pool part: the inbox pool, the worker pool and the timer agents (--restartable: worker-pool.mjs restarts it)
//   S14  test.sh's pool-deleted part: a pool inbox deleted by hand under its calls
//   S15  test.sh's soak part: 2000 calls, apart from the pool part's 1000 runs on one worker
//   S16  test.sh's poll-bounded part: a router's polls bounded and typed (a pool inbox held)
//   S17  test.sh's long-turn part: an attach during a 5-minute turn, over the request budget
//
// S2 is the long pole (7m11s in a combined run, 2026-12-15, the last 4.5 min alone): it starts first, and the check
// that needs no deployment of deploy-check's (watch-moved) runs beside it on S11. S6's and S5's time
// bounds are for a server running nothing else, and failed with other servers starting and deploying beside them (the
// machine's load 25 to 29 of its 32 cores: throughput 26,148 characters a second of 30,000, 2026-12-14): they start
// once every other server has started and is past its deploys (S1's old phase included), the others' checks going on.
// (S2's did too, then: deploy-check's deploy-existing-unheld 1,560 ms of 1,500, and deploy-disconnect-prompt, beside the
// other servers' deploys. Started first under the budget, it is to show whether that holds now; its bounds are not
// raised.) Golem's
// built-in artifacts, which each new server downloads as it starts, are fetched once, beside the builds, by a server that
// runs nothing, kept for later runs (/private/tmp/shem-golem-artifacts-<golem version>), and copied into each server's
// data directory (golem-server.mjs, SHEM_GOLEM_ARTIFACTS): a download failed twice, and that server never started. Each test.sh share ends with its own sweep of the
// agents it made (scripts/run-agents.mjs). Servers are started in the order above under a CPU budget (BUDGET, less
// what the machine's other processes keep busy, `budget`): a server
// weighs HEAVY while it starts and deploys (until golem-server.mjs or ordering-copy.mjs says it deployed, or its first
// check ends; S1, S2 and S11, which deploy throughout, always), then its own weight; the next server starts once it fits.
// Beside the other packages' suites (code/test-all.mjs, which gives the path of its budget in SHEM_TEST_BROKER), the
// budget is that one, shared (shem/test/budget.mjs): each server asks it for HEAVY ahead of every suite's files (the run
// is the long pole), up to --budget at once, and gives back what it no longer weighs once past its deploy, and all of
// it when it ends; the cores busy elsewhere are then the suites', already counted, and not measured.
// Each server's output is printed whole when it ends, with its wall time and the load average then; every not ok line,
// every server that failed without one, and every server whose deploy built again, is reported at the end; and the ok
// names, with how many times each is said, must equal a sequential run's (scripts/parallel-names.txt, made with
// --names-from from the logs of npm test and the three property suites; run-agents-deleted is said once per swept
// server, so only its presence is compared). SHEM_GOLEM_SERVERS=<ids> (S10,S11, say) runs only those servers, for a
// check of them on their own: the ok names are then not compared.
//
// Clean-up: the run's directory (/private/tmp/shem-golem-parallel-<random>: the builds, the clones, the logs) is deleted
// at its end. SIGINT, SIGTERM or SIGHUP stops every server's runner (SIGTERM to its process group: it stops its command
// and its server and deletes its directory, scripts/golem-server.mjs), then deletes the run's directory. A run killed so
// that it cannot do that (SIGKILL) is reaped by the next run, or by --reap: a run directory whose run.json names a
// process that is gone (pid and command line) has its servers' runners stopped (SIGTERM), then any step or server of
// theirs left killed (each by the pid its directory records, and only if that process's command line is the one recorded,
// or, for a server, names that directory's data), then their directories and its own deleted. Never the main local
// server (the process listening on 9881), nor any server not started by a parallel run.
import { execFileSync, spawn } from "node:child_process"
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from "node:fs"
import { availableParallelism, cpus, loadavg, setPriority } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { rewrite } from "./build-markers.mjs"
import { connectBudget } from "../../shem/test/budget.mjs"
import { pinnedGolem } from "./golem-version.mjs"

const D = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const CODE = realpathSync(join(D, ".."))
const ROOT = "/private/tmp", PREFIX = "shem-golem-parallel-", SERVER_PREFIX = "shem-golem-server-"
/** The CPU budget (the machine's 32 cores, less room for the rest), a server's weight while it starts and deploys, and
 *  the builds' (measured alone, at nice 19, 2026-12-15: a server's start, deploy and stop took 81.9 s of CPU over 17.6 s,
 *  4.7 cores; one `golem build --force-build` 51.1 s over 20.8 s, 2.5 cores, and the run makes three side by side). */
const BUDGET = (() => {
  const given = process.argv.find((a) => a.startsWith("--budget="))?.slice(9)
  if (given === undefined) return 28
  const n = Number(given)
  if (!Number.isInteger(n) || n < 5) { console.error(`--budget=${given}: a whole number of cores, at least one server's HEAVY (5)`); process.exit(2) }
  return n
})(), HEAVY = 5, BUILDS = 8
/** The machine's cores, and how many of them the processes outside this run keep busy: the budget is never more than
 *  the cores they leave. Measured as the machine's busy CPU time (every core's ticks, `os.cpus()`) less this run's (its
 *  processes' CPU time, `ps`), each over the last `SAMPLE` or more, and the most of that over the last `PEAK`: what
 *  `ps`'s %CPU says is a decaying average of the processes still there, which misses short ones (compilers, test
 *  processes) and lags a burst. A process of this run that ends between samples takes its time out of the run's, so
 *  that time is counted as elsewhere: the budget errs smaller, never larger. A Golem server runs at nice 19 (README, In
 *  parallel), so a busy loop elsewhere, even at nice 19, takes its core from the run. Seen without it: beside 8 busy
 *  loops at nice 19, the run's load reached 37 on 32 cores, and `throughput` (89,391 characters a second, bound
 *  150,000), three of `deploy-check`'s bounds and `leases` (its LS-4 set-up silent for 2 min) failed, 2026-12-14. */
const CORES = availableParallelism(), SAMPLE = 1_000, PEAK = 20_000
/** Every core's busy and whole time, in ms, since boot. */
const machineTimes = () => cpus().reduce((t, c) => { const { idle, ...rest } = c.times; const busy = Object.values(rest).reduce((a, b) => a + b, 0); return { busy: t.busy + busy, all: t.all + busy + idle } }, { busy: 0, all: 0 })
/** `ps`'s cumulative CPU time ([[h:]m:]s.ss) in ms. */
const cpuMs = (t) => t.split(":").reduce((n, p) => n * 60 + Number(p), 0) * 1000
/** This run's processes (this one and its descendants), each with its CPU time so far. */
const ourTimes = () => {
  const ps = execFileSync("ps", ["-Ao", "pid=,ppid=,time="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/))
  const children = new Map(), time = new Map()
  for (const [pid, ppid, t] of ps) { children.set(Number(ppid), [...children.get(Number(ppid)) ?? [], Number(pid)]); time.set(Number(pid), cpuMs(t)) }
  const ours = new Map([[process.pid, time.get(process.pid) ?? 0]])
  for (const todo = [process.pid]; todo.length > 0;) for (const c of children.get(todo.pop()) ?? []) if (!ours.has(c)) { ours.set(c, time.get(c) ?? 0); todo.push(c) }
  return ours
}
let last, recent = []
/** The cores busy elsewhere: the most over the last `PEAK` of the samples, each over `SAMPLE` or more. */
const elsewhere = () => {
  const now = Date.now()
  if (last === undefined || now - last.at >= SAMPLE) {
    let ours
    try { ours = ourTimes() } catch { ours = undefined }
    const machine = machineTimes()
    if (last !== undefined && ours !== undefined && last.ours !== undefined) {
      // (the cores busy over the sample: busy time over the time all cores had, times the cores)
      const busy = (machine.busy - last.machine.busy) / (machine.all - last.machine.all) * CORES
      // (a process new since the last sample: all its time counted as in the sample, an overcount of the run's that
      // only ever makes elsewhere smaller by what it started with, a few ms)
      let run = 0
      for (const [pid, t] of ours) run += t - (last.ours.get(pid) ?? 0)
      const wall = now - last.at
      recent.push({ at: now, cores: Math.max(0, busy - Math.max(0, run) / wall) })
    }
    last = { at: now, machine, ours }
    recent = recent.filter((r) => now - r.at <= PEAK)
  }
  return recent.reduce((m, r) => Math.max(m, r.cores), 0)
}
/** The budget now: `BUDGET`, or the cores the rest of the machine leaves, if fewer. */
const budget = (busy) => Math.min(BUDGET, Math.floor(CORES - busy))
/** How long a runner may take to stop after SIGTERM (its command's 30 s, then its server's 5 s, then its directory). */
const RUNNER_STOP = 60_000
const say = (s) => console.log(`# parallel: ${s}`)
const args = process.argv.slice(2)
const load = () => loadavg()[0].toFixed(1)
const secs = (ms) => `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`

// ---- ok names
/** A check's name in an ok or not ok line: what comes before its first ": ", if any. */
const okNames = (text) => {
  const counts = new Map()
  for (const l of text.split("\n")) {
    // (a skip, `skip - <check>: waits on …`, scripts/deletion.mjs, is a name of its own, `skip <check>`)
    const m = /^(ok|skip) - (.*)$/.exec(l)
    if (!m) continue
    const name = `${m[1] === "skip" ? "skip " : ""}${m[2].split(": ")[0].trim()}`
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return counts
}
const NAMES = join(D, "scripts", "parallel-names.txt")
const ONCE_PER_SERVER = new Set(["run-agents-deleted"])
if (args[0] === "--names-from") {
  const all = new Map()
  for (const f of args.slice(1)) for (const [n, c] of okNames(readFileSync(f, "utf8"))) all.set(n, (all.get(n) ?? 0) + c)
  if (all.size === 0) { console.error("no ok lines in those logs"); process.exit(1) }
  console.log("# The ok names of a sequential run (npm test, npm run properties, properties:delivery, properties:restarts), each with")
  console.log("# how many times it is said; scripts/parallel.mjs checks a parallel run against them. Made with")
  console.log("# node scripts/parallel.mjs --names-from <their logs>.")
  for (const [n, c] of [...all].sort((a, b) => (a[0] < b[0] ? -1 : 1))) console.log(`${c}\t${n}`)
  process.exit(0)
}

// ---- processes
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" } }
const commandOf = (pid) => { try { return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim() } catch { return "" } }
const mainServer = (() => { try { return execFileSync("lsof", ["-nP", "-iTCP:9881", "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number) } catch { return [] } })()
const groupOf = (pid) => { try { return Number(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim()) } catch { return NaN } }
/** Signals a process group led by `pid`, never the main server's. */
const signalGroup = (pid, sig) => {
  if (!Number.isInteger(pid) || pid <= 1 || mainServer.includes(pid) || mainServer.some((m) => groupOf(m) === pid)) return
  try { process.kill(-pid, sig) } catch {}
}
const waitGone = async (pid, ms) => { const t0 = Date.now(); while (alive(pid) && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 250)); return !alive(pid) }
const read = (f) => { try { return readFileSync(f, "utf8").trim() } catch { return "" } }
/** Removes a directory made by this script or by golem-server.mjs: absolute, under ROOT with one of their prefixes. */
// (its records last, `run.json` or a server directory's `owner` and pids: one stopped part-way is still known for a
// run's, and the next run or --reap finishes it)
const RECORDS = ["run.json", "owner", "runner.pid", "server.pid", "step.json"]
const removeDir = (dir) => {
  if (!(dir.startsWith(`${ROOT}/${PREFIX}`) || dir.startsWith(`${ROOT}/${SERVER_PREFIX}`)) || dir.includes("..")) throw new Error(`not removing ${dir}`)
  if (!existsSync(dir)) return
  for (const n of readdirSync(dir)) if (!RECORDS.includes(n)) rmSync(join(dir, n), { recursive: true, force: true })
  for (const n of [...RECORDS].reverse()) rmSync(join(dir, n), { force: true })
  rmSync(dir, { recursive: true, force: true })
}

// ---- the reaper
/** Stops what a parallel run left: its servers' runners, then any step or server of theirs, then their directories. */
const reapRun = async (run, why) => {
  const servers = readdirSync(ROOT).filter((n) => n.startsWith(SERVER_PREFIX)).map((n) => join(ROOT, n)).filter((d) => read(join(d, "owner")) === run)
  const said = []
  for (const d of servers) {
    const runner = Number(read(join(d, "runner.pid")))
    if (alive(runner) && commandOf(runner).includes(`${run}/`) && commandOf(runner).includes("scripts/golem-server.mjs")) {
      signalGroup(runner, "SIGTERM")
      if (!(await waitGone(runner, RUNNER_STOP))) { signalGroup(runner, "SIGKILL"); while (!(await waitGone(runner, 30_000))) say(`${d}: runner ${runner} not gone yet after SIGKILL`) }
      said.push(`runner ${runner} stopped`)
    }
    let step = {}
    try { step = JSON.parse(read(join(d, "step.json")) || "{}") } catch {}
    if (Number.isInteger(step.pid) && alive(step.pid) && commandOf(step.pid) === step.command) {
      signalGroup(step.pid, "SIGKILL")
      while (!(await waitGone(step.pid, 30_000))) say(`${d}: step ${step.pid} not gone yet after SIGKILL`)
      said.push(`step ${step.pid} killed`)
    }
    const server = Number(read(join(d, "server.pid")))
    if (alive(server) && commandOf(server).includes(`--data-dir ${d}/data`)) {
      signalGroup(server, "SIGKILL")
      while (!(await waitGone(server, 30_000))) say(`${d}: server ${server} not gone yet after SIGKILL`)
      said.push(`server ${server} killed`)
    }
    if (existsSync(d)) removeDir(d)
  }
  if (existsSync(run)) removeDir(run)
  say(`reaped ${run} (${why}): ${servers.length} server directories${said.length ? `; ${said.join(", ")}` : ""}`)
}
/** Reaps every parallel run whose process is gone (or is another process now). */
const reapDead = async (except) => {
  for (const name of readdirSync(ROOT).filter((n) => n.startsWith(PREFIX))) {
    const run = join(ROOT, name)
    if (run === except) continue
    let info = {}
    try { info = JSON.parse(read(join(run, "run.json")) || "{}") } catch {}
    if (Number.isInteger(info.pid) && alive(info.pid) && commandOf(info.pid) === info.command) { say(`${run}: another run, still going (pid ${info.pid}): not touched`); continue }
    await reapRun(run, Number.isInteger(info.pid) ? `its run, pid ${info.pid}, is gone` : "no run.json")
  }
}
if (args[0] === "--reap") { await reapDead(); process.exit(0) }

// ---- the run
const logsDir = args.find((a) => a.startsWith("--logs="))?.slice(7)
if (logsDir !== undefined) mkdirSync(logsDir, { recursive: true })
await reapDead()
const run = mkdtempSync(join(ROOT, PREFIX))
writeFileSync(join(run, "run.json"), JSON.stringify({ pid: process.pid, command: commandOf(process.pid), started: new Date().toISOString() }))
const t0 = Date.now()
// (the run and all it starts at nice 19, a Golem server's own (README, In parallel): no build or check of its outranks
// the servers it checks. A run beside other packages' tests (the combined run) keeps them at nice 19 too, and gives this
// run its cores with --budget: the budget then holds whatever else runs, and nothing at nice 0 takes the servers' turn)
setPriority(19)
// (sampled every SAMPLE from the start: a process of the run that ends loses at most one sample's time to elsewhere)
setInterval(elsewhere, SAMPLE).unref()
elsewhere()
say(`run ${run}, budget ${BUDGET}, load ${load()}, open files ${execFileSync("sh", ["-c", "ulimit -n"], { encoding: "utf8" }).trim()}, processes per user ${execFileSync("sysctl", ["-n", "kern.maxprocperuid"], { encoding: "utf8" }).trim()}`)

/** A clone of an app directory (`cp -c`, times kept) at <to>/shem-golem, with ../shem and ../shem-cloudflare beside it. */
// (its cp one of the run's tasks, not a synchronous call: a cp held up by a slow disk (2 min, 2026-12-14) kept the run
// from seeing a signal until it ended)
const clone = async (from, to, { temp }) => {
  const app = join(to, "shem-golem")
  mkdirSync(app, { recursive: true })
  for (const n of ["shem", "shem-cloudflare"]) symlinkSync(join(CODE, n), join(to, n))
  const entries = readdirSync(from).filter((n) => n !== "golem-server-ports.yaml" && (temp || n !== "golem-temp")).map((n) => join(from, n))
  const log = join(to, "clone.log")
  const code = await step("cp", ["-cRp", ...entries, app], to, log)
  if (code !== 0) throw new Error(`cp into ${app} exited ${code}: ${read(log)}`)
  rmSync(log, { force: true })
  // (its build made current for its path: Golem's build markers name absolute paths, scripts/build-markers.mjs)
  if (temp) for (const l of rewrite(from, app)) say(`${app}: a build marker left as it was (${l}): its deploy builds that step again`)
  return app
}
// (each step's environment without npm's: npm run test:parallel's npm_config_local_prefix names this directory, which
// a clone's `npm run reinstall` and Shem's lock must not take for theirs)
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("npm_")))
const failures = [], names = new Map(), results = []
const tasks = new Set()
let stopping
/** Runs a command to its end in its own process group, its output to `log`; resolves to its exit code. */
const step = (cmd, argv, cwd, log, env = {}) => new Promise((done) => {
  const fd = openSync(log, "a")
  const p = spawn(cmd, argv, { cwd, env: { ...base, SHEM_GOLEM_PARALLEL_RUN: run, ...env }, stdio: ["ignore", fd, fd], detached: true })
  closeSync(fd)
  tasks.add(p)
  p.once("error", (e) => { writeFileSync(log, `${e.message}\n`, { flag: "a" }); tasks.delete(p); done(1) })
  p.once("exit", (code, sig) => { tasks.delete(p); done(code ?? (sig ? 128 : 1)) })
})
/** What a runner said it left behind as it stopped (golem-server.mjs's teardown): a process, a port or its directory. */
const LEFT = /^# golem-server: not ok: .*(process group still had|still listened on|still there)/
const leftByRunners = []
/** The end of a piece of the run: its output whole, its ok names counted, its failures noted. */
const ended = (id, what, log, code, ms) => {
  const text = read(log)
  // (a piece the run's stop ended: said as stopped, and only what it left counted; its checks, cut off, failed for
  // that, as a deploy cut short left a sweep with agents never made (an earlier provider's pool inboxes), 2026-12-14:
  // no failure of theirs)
  if (stopping !== undefined) {
    const left = text.split("\n").filter((l) => LEFT.test(l))
    for (const l of left) leftByRunners.push(`${id}: ${l}`)
    console.log(`\n## ${id} ${what}: stopped (${stopping}), exit ${code}, ${secs(ms)}${left.length ? `\n${left.join("\n")}` : ""}`)
    if (logsDir !== undefined) copyFileSync(log, join(logsDir, `${id}.log`))
    return
  }
  console.log(`\n## ${id} ${what}: exit ${code}, ${secs(ms)}, load ${load()}\n${text}\n## ${id} end`)
  for (const [n, c] of okNames(text)) names.set(n, (names.get(n) ?? 0) + c)
  const bad = text.split("\n").filter((l) => /^not ok\b/.test(l) || /^# golem-server: not ok\b/.test(l))
  for (const l of bad) failures.push(`${id}: ${l}`)
  // (a server's first deploy builds nothing: each app is built once, its clones made current, scripts/build-markers.mjs)
  const first = text.search(/^(ok|not ok) /m), deploy = first < 0 ? text : text.slice(0, first)
  const built = deploy.split("\n").filter((l) => /^\s*Executing external command/.test(l)).length
  if (/^S/.test(id) && built > 0) failures.push(`${id} (${what}): its deploy built again (${built} external commands run): the one build did not serve it`)
  if (code !== 0 && bad.length === 0) failures.push(`${id} (${what}): exited ${code} with no not ok line`)
  results.push({ id, what, code, ms })
  if (logsDir !== undefined) {
    copyFileSync(log, join(logsDir, `${id}.log`))
    // (its server's log, kept for a server that failed, or for every one with --server-logs)
    const server = join(run, `${id}-server.log`)
    if (existsSync(server) && (code !== 0 || bad.length > 0 || args.includes("--server-logs"))) renameSync(server, join(logsDir, `${id}-server.log`))
    else rmSync(server, { force: true })
  }
}

let code = 0
const stop = async (signal) => {
  if (stopping !== undefined) return
  stopping = signal
  say(`${signal}: stopping every server's runner`)
  for (const p of tasks) signalGroup(p.pid, "SIGTERM")
  const t = Date.now()
  while (tasks.size > 0 && Date.now() - t < RUNNER_STOP) await new Promise((r) => setTimeout(r, 250))
  for (const p of tasks) signalGroup(p.pid, "SIGKILL")
  // (and every one gone before anything is deleted: a process killed in an uninterruptible wait (a slow disk) still
  // writes until it ends, and its directory, deleted under it, was left again, part of it)
  for (let said = Date.now(); tasks.size > 0;) {
    if (Date.now() - said >= 30_000) { said = Date.now(); say(`${signal}: still waiting for ${[...tasks].map((p) => p.pid).join(", ")} to exit after SIGKILL`) }
    await new Promise((r) => setTimeout(r, 250))
  }
  const servers = readdirSync(ROOT).filter((n) => n.startsWith(SERVER_PREFIX)).map((n) => join(ROOT, n)).filter((d) => read(join(d, "owner")) === run)
  await reapRun(run, signal)
  // (and what is left of the run: nothing, or a failure)
  const dirs = [run, ...servers].filter((d) => existsSync(d))
  let procs = []
  try { procs = execFileSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8" }).split("\n").filter((l) => [run, ...servers].some((d) => l.includes(`${d}/`))).map((l) => l.trim().slice(0, 160)) } catch {}
  const left = [...leftByRunners, ...dirs.map((d) => `directory ${d}`), ...procs.map((p) => `process ${p}`)]
  if (left.length === 0) { say(`${signal}: stopped, nothing left`); process.exit(130) }
  say(`${signal}: stopped, but left:`)
  for (const l of left) console.log(`not ok - left: ${l}`)
  process.exit(1)
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => void stop(s))

// (a budget shared with the other packages' suites: code/test-all.mjs's. Not passed on: nothing this run starts asks it)
const BROKER = process.env.SHEM_TEST_BROKER
delete process.env.SHEM_TEST_BROKER
let broker
if (BROKER) {
  try { broker = await connectBudget(BROKER, () => { if (stopping === undefined) { console.log(`not ok - the shared budget (${BROKER}) went away`); code = 1; void stop("SIGTERM") } }, "shem-golem") }
  catch (e) { console.log(`not ok - no shared budget at ${BROKER}: ${e.message}`); process.exit(1) }
}

// (the Golem the repository declares, first on PATH as `golem` for the builds and every server: decision 515)
{
  const pin = pinnedGolem()
  if (pin.refusal) { console.log(`not ok - golem-version: ${pin.refusal}`); process.exit(1) }
  process.env.PATH = `${pin.dir}:${process.env.PATH}`
  console.log(`# golem ${pin.version} (${pin.bin})`)
}
// (kept from run to run, per Golem version, outside the run's directory: Golem downloads them from the network, and a
// download failed twice in a dozen runs, once in the server fetching them: "failed while downloading built-in artifact
// 'typescript_tools'". Named by their hash, so a copy is the file Golem would download)
const ARTIFACTS = join(ROOT, `shem-golem-artifacts-${execFileSync("golem", ["--version"], { encoding: "utf8" }).trim().replace(/[^A-Za-z0-9.]+/g, "-")}`)
const haveArtifacts = () => existsSync(ARTIFACTS) && readdirSync(ARTIFACTS).some((n) => n.endsWith(".wasm"))
try {
  // ---- the builds: this app (after setup), the earlier revision, the ordering copy
  // (a shared budget: the builds, three side by side, weigh BUILDS, asked ahead of the suites' files)
  if (broker !== undefined) {
    const asked = Date.now()
    await new Promise((granted) => broker.ask("builds", BUILDS, 0, granted, true))
    say(`the builds granted by the shared budget after ${secs(Date.now() - asked)}`)
  }
  const A = await clone(D, join(run, "build"), { temp: false })
  const setupLog = join(run, "setup.log")
  let s0 = Date.now(), c = await step("bash", ["test.sh"], A, setupLog, { SHEM_GOLEM_PARTS: "setup" })
  ended("setup", "test.sh's setup part (Shem copy, cards, typecheck, names)", setupLog, c, Date.now() - s0)
  if (c !== 0) throw new Error("setup failed")
  const B = await clone(A, join(run, "old"), { temp: false })
  execFileSync("bash", ["scripts/old-revision/apply.sh"], { cwd: B, stdio: "inherit" })
  // (the skew build: this Shem at the previous protocol, test only, decision 566)
  const K = await clone(A, join(run, "skew"), { temp: false })
  execFileSync("bash", ["scripts/old-revision/apply-skew.sh"], { cwd: K, stdio: "inherit" })
  const C = join(run, "ordering-build", "ordering")
  mkdirSync(dirname(C), { recursive: true })
  // (Golem's built-in artifacts, which each new server downloads as it starts, fetched once by a server that runs
  // nothing, in a copy of its own, unless an earlier run kept them, and copied into each server's data directory:
  // golem-server.mjs, SHEM_GOLEM_ARTIFACTS)
  const F = haveArtifacts() ? undefined : await clone(D, join(run, "fetch"), { temp: false })
  s0 = Date.now()
  const builds = [
    ["build-current", "golem build of this app", "golem", ["build", "--force-build", "--skip-check", "-Y"], A],
    ["build-old", "golem build of the earlier revision", "golem", ["build", "--force-build", "--skip-check", "-Y"], B],
    ["build-skew", "golem build of the skew build (the previous protocol)", "golem", ["build", "--force-build", "--skip-check", "-Y"], K],
    ["build-ordering", "the ordering copy, built", "node", [join(A, "scripts", "ordering-copy.mjs"), C, "--build"], A],
    ...(F === undefined ? [] : [["artifacts", "Golem's built-in artifacts, fetched", "node", [join(F, "scripts", "golem-server.mjs"), "--", "true"], F]])]
  const codes = await Promise.all(builds.map(([id, , cmd, argv, cwd]) => step(cmd, argv, cwd, join(run, `${id}.log`), { SHEM_GOLEM_ARTIFACTS: ARTIFACTS })))
  builds.forEach(([id, what], i) => ended(id, what, join(run, `${id}.log`), codes[i], Date.now() - s0))
  if (codes.some((x) => x !== 0)) throw new Error("a build failed")
  if (!haveArtifacts()) throw new Error(`no built-in artifacts in ${ARTIFACTS}: the server that fetched them kept none`)
  say(`built in ${secs(Date.now() - t0)}`)
  broker?.done("builds")

  // ---- the servers
  const test = (parts, extra = {}) => ({ cmd: ["bash", "test.sh"], env: { SHEM_GOLEM_PARTS: parts, ...extra } })
  const swept = (script, extra = {}) => ({ cmd: ["bash", "scripts/swept.sh", "node", `scripts/${script}`], env: extra })
  // (weights: the load each server's checks were seen to add once deployed, about 3 a server, the delivery suites' 4;
  // with 2 for each, the checks running beside S2 and S5 kept the machine's load at 25 to 30)
  const servers = [
    { id: "S2", what: "deploy-check", flags: ["--prebuilt"], ...test("deploy"), weight: HEAVY },
    { id: "S11", what: "watch-moved", flags: ["--prebuilt"], ...test("guard"), weight: HEAVY },
    // (ticket 13's deploys: it builds and deploys in its own clone throughout)
    { id: "S12", what: "deploys (ticket 13)", flags: ["--prebuilt"], ...test("deploys"), weight: HEAVY },
    { id: "S1", what: "the earlier revision's agents (old part)", flags: [], ...test("old", { SHEM_GOLEM_OLD_APP: B, SHEM_GOLEM_SKEW_APP: K }), weight: HEAVY },
    { id: "S3", what: "held-bound", flags: ["--prebuilt"], ...test("held-bound"), weight: 3 },
    { id: "S7", what: "the shared checks", flags: ["--prebuilt"], ...test("shared"), weight: 3 },
    { id: "S9", what: "properties:delivery", flags: [`--ordering-from=${C}`], ...swept("properties-delivery.mjs"), weight: 4 },
    { id: "S10", what: "properties:restarts", flags: [`--ordering-from=${C}`], ...swept("properties-restarts.mjs"), weight: 4 },
    { id: "S8", what: "properties (timers)", flags: ["--prebuilt"], ...swept("properties-timers.mjs"), weight: 3 },
    { id: "S4", what: "watch-held", flags: ["--prebuilt"], ...test("watch-held"), weight: 3 },
    { id: "S6", what: "throughput", flags: ["--prebuilt"], ...test("throughput"), weight: 3, quiet: true },
    { id: "S5", what: "leases, timer-prompt, interrupt-prompt (latency part)", flags: ["--prebuilt"], ...test("latency"), weight: 2, quiet: true },
    // (the worker pool and the timer agents: every worker held, one deleted by hand, a restart of its own server)
    { id: "S13", what: "the inbox pool, the worker pool and the timer agents (pool part)", flags: ["--prebuilt", "--restartable"], ...test("pool"), weight: 3 },
    // (a pool inbox deleted by hand: it cuts every call in it)
    { id: "S14", what: "a pool inbox deleted by hand (pool-deleted part)", flags: ["--prebuilt"], ...test("pool-deleted"), weight: 2 },
    // (the soak: 2000 calls, its memory apart from the pool part's)
    { id: "S15", what: "a soak of 2000 calls (soak part)", flags: ["--prebuilt"], ...test("soak"), weight: 3 },
    // (a pool inbox held past POLL_BOUND: every call in it stalls, so nothing else beside it)
    { id: "S16", what: "a router's polls bounded and typed (poll-bounded part)", flags: ["--prebuilt"], ...test("poll-bounded"), weight: 1 },
    // (a turn computing for 5 minutes keeps a core busy: nothing else beside it)
    { id: "S17", what: "an attach during a turn over the request budget (long-turn part)", flags: ["--prebuilt"], ...test("long-turn"), weight: 1 }]
  // (only some, SHEM_GOLEM_SERVERS)
  const onlyThese = (process.env.SHEM_GOLEM_SERVERS ?? "").split(",").filter(Boolean)
  for (const id of onlyThese) if (!servers.some((s) => s.id === id)) { console.log(`not ok - SHEM_GOLEM_SERVERS: no server ${id}`); process.exit(2) }
  if (onlyThese.length > 0) servers.splice(0, servers.length, ...servers.filter((s) => onlyThese.includes(s.id)))
  for (const s of servers) { s.state = "waiting"; s.log = join(run, `${s.id}.log`) }
  // (a server is past its deploy once golem-server.mjs or ordering-copy.mjs says it deployed, or its first check ends)
  // (S1's deploys are its old phase's: over once test.sh says so)
  const deploying = (s) => s.state === "running" && !(s.id === "S1" ? /^# the earlier revision's phase done/m
    : /^(ok|not ok) |^# golem-server: deployed$|^# ordering-copy: deployed /m).test(read(s.log))
  const weight = (s) => (deploying(s) ? HEAVY : s.weight)
  await new Promise((done) => {
    const tick = () => {
      if (stopping !== undefined) return
      for (const s of servers) if (s.state === "running" && s.deployedAt === undefined && !deploying(s)) { s.deployedAt = Date.now(); say(`${s.id} past its deploy after ${secs(s.deployedAt - s.at)}, load ${load()}`) }
      // (a shared budget: a server past its deploy gives back what it no longer weighs)
      if (broker !== undefined) for (const s of servers) if (s.state === "running" && s.held === HEAVY && weight(s) < HEAVY) { s.held = weight(s); broker.resize(s.id, s.held) }
      let used = servers.filter((s) => s.state === "running" || s.state === "asked").reduce((n, s) => n + (s.state === "asked" ? HEAVY : weight(s)), 0)
      const busy = broker === undefined ? elsewhere() : 0, b = broker === undefined ? budget(busy) : BUDGET
      for (const s of servers.filter((x) => x.state === "waiting")) {
        // (the checks whose bounds are for a server running nothing else, S6's and S5's, once every other server
        // has started and is past its deploys: S1's old phase included)
        if (s.quiet && servers.some((o) => !o.quiet && (o.state === "waiting" || o.state === "asked" || deploying(o)))) continue
        if (used + HEAVY > b && used > 0) break
        used += HEAVY
        if (broker !== undefined) {
          s.state = "asked"
          const asked = Date.now()
          broker.ask(s.id, HEAVY, 0, () => { if (stopping === undefined) launch(s, `granted by the shared budget after ${secs(Date.now() - asked)}`) }, true)
          continue
        }
        launch(s, `budget ${used}/${b} (${busy.toFixed(1)} cores busy elsewhere)`)
      }
      setTimeout(tick, 500)
    }
    /** Start server `s`: its clone made, its runner run, its end reported. */
    const launch = (s, why) => {
      {
        s.state = "running"; s.at = Date.now(); s.held = HEAVY
        say(`${s.id} started (${s.what}): ${why}, load ${load()}`)
        const env = { ...s.env, SHEM_GOLEM_ARTIFACTS: ARTIFACTS, ...(logsDir ? { SHEM_GOLEM_KEEP_LOG: join(run, `${s.id}-server.log`) } : {}) }
        void clone(A, join(run, s.id), { temp: true }).then((app) => stopping !== undefined ? 130
          : step("node", [join(app, "scripts", "golem-server.mjs"), ...s.flags, "--", ...s.cmd], app, s.log, env),
        // (a clone the run's own stop ended is not a failure of it)
        (e) => { if (stopping !== undefined) return 130; writeFileSync(s.log, `not ok - ${s.id}'s clone: ${e.message}\n`, { flag: "a" }); return 1 }).then((x) => {
          s.state = "ended"
          broker?.done(s.id)
          ended(s.id, s.what, s.log, x, Date.now() - s.at)
          if (servers.every((o) => o.state === "ended")) done()
        })
      }
    }
    tick()
  })
} catch (e) {
  failures.push(`the run: ${e?.message ?? e}`)
}
if (stopping !== undefined) await new Promise(() => {})

// ---- the report
const wall = Date.now() - t0
console.log("")
say(`wall ${secs(wall)}; ${results.filter((r) => /^S/.test(r.id)).map((r) => `${r.id} ${secs(r.ms)}${r.code ? ` (exit ${r.code})` : ""}`).join(", ")}`)
if ((process.env.SHEM_GOLEM_SERVERS ?? "") !== "") say(`ok names: not compared, only ${process.env.SHEM_GOLEM_SERVERS} run`)
else if (!existsSync(NAMES)) failures.push(`no ${NAMES}: the ok names of a sequential run (--names-from) to check this run's against`)
else {
  const want = new Map(read(NAMES).split("\n").filter((l) => l && !l.startsWith("#")).map((l) => { const [c, ...n] = l.split("\t"); return [n.join("\t"), Number(c)] }))
  const diff = []
  for (const [n, c] of want) {
    const got = names.get(n) ?? 0
    if (ONCE_PER_SERVER.has(n) ? got === 0 : got !== c) diff.push(`${n}: ${got} ok, ${c} in a sequential run`)
  }
  for (const [n, c] of names) if (!want.has(n)) diff.push(`${n}: ${c} ok, none in a sequential run`)
  if (diff.length > 0) failures.push(`the ok names differ from a sequential run's (${NAMES}): ${diff.join("; ")}`)
  else say(`ok names: the same as a sequential run's (${want.size} names)`)
}
broker?.end()
try { removeDir(run) } catch (e) { failures.push(`${run} not removed: ${e.message}`) }
if (existsSync(run)) failures.push(`${run} still there`)
const left = readdirSync(ROOT).filter((n) => n.startsWith(SERVER_PREFIX) && read(join(ROOT, n, "owner")) === run)
if (left.length > 0) failures.push(`server directories left: ${left.join(", ")}`)
if (failures.length > 0) { say(`${failures.length} failure(s):`); for (const f of failures) console.log(`not ok - ${f}`); code = 1 }
else say("every check passed")
{
  const skipped = [...names].filter(([n]) => n.startsWith("skip ")), total = skipped.reduce((a, [, c]) => a + c, 0)
  say(`summary: ${[...names].filter(([n]) => !n.startsWith("skip ")).reduce((a, [, c]) => a + c, 0)} ok, ${failures.length} failure(s), ${total} skipped${total ? ` (${skipped.map(([n, c]) => `${n.slice(5)}${c > 1 ? ` ×${c}` : ""}`).join(", ")}: waiting on Golem fixes)` : ""}`)
}
process.exit(code)
