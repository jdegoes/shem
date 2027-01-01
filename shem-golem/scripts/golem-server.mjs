// Run a command against a fresh, throwaway Golem server of its own (`npm test`, `npm run properties` and each server of
// `npm run test:parallel` run through this):
// `node scripts/golem-server.mjs [--deploy | --prebuilt] [--ordering | --ordering-from=<dir>] -- <command> [args...]`.
//
// The server is never the developer's (the main local server, ports 9881/9006/9007 and macOS's default data
// directory): it runs with ports the OS picks (`--router-port 0`, `--custom-request-port 0`, `--mcp-port 0`, read back
// from `--ports-file`) and a data directory of its own in a new directory under the harness's root (os.tmpdir(), or
// SHEM_GOLEM_TMP: scripts/temp-root.mjs), made empty (`--clean`).
// Its log goes to `server.log` in that directory, at `-vv` with DEBUG only for the targets the checks read
// (`SERVER_LOG_FILTER`: Golem's own records of each request's steps, which deploy-check and the pause proofs read,
// README, Deploy): Golem 1.6.4 writes its log to stderr unbuffered, under a lock (G49), and a full DEBUG log of every
// host call stalls the server. `GOLEM_SERVER_DEBUG=1` restores the full log, `-vvv` with sqlx at DEBUG, for diagnosis
// runs (envload, g34sig). Its HTTP and MCP ports are written to golem-server-ports.yaml
// (which golem.yaml includes, and which is deleted at the end), so that golem.yaml's `subdomain`s are served at them.
// The command gets, in its environment:
//
//   GOLEM_BUILTIN_LOCAL_URL  the server's API, for every `golem ... -L` (the CLI's built-in local profile)
//   SHEM_GOLEM_API_URL       the same, for the scripts' REST calls
//   SHEM_GOLEM_AGENT_API_URL the same, for the agents' own (golem.yaml's component env is made of it at deploy)
//   SHEM_GOLEM_HTTP          http://shem.localhost:<its HTTP port>, the HTTP API's base
//   SHEM_GOLEM_DATA          the server's data directory (scripts/server-stats.mjs counts agents there, a diagnostic)
//   SHEM_GOLEM_SERVER_LOG    the server's log
//   SHEM_GOLEM_PROGRESS      a file scripts/progress.mjs appends each check's progress to
//
// --deploy first refreshes the Shem copy, builds and deploys this app (scripts/deploy.mjs); --prebuilt deploys it as
// built already (golem-temp/ holding its build: scripts/parallel.mjs builds once and clones the directory per server).
// --ordering makes and deploys the ordering copy in the run's directory (scripts/ordering-copy.mjs) and sets
// SHEM_GOLEM_ORDERING_APP to its golem.yaml; --ordering-from=<dir> clones a copy built already there instead.
//
// At the end, whatever happens (the command's failure, a failed start or deploy, SIGINT, SIGTERM or SIGHUP), the
// command's process group is stopped (SIGTERM, then SIGKILL after STOP_BOUND), then the server's (SIGTERM, then
// SIGKILL after SERVER_STOP_BOUND), and only once the server has exited is its directory deleted. The exit code is the command's, or 1 if the server could not be
// started, the deploy failed, or anything was left behind (the server still listening, its directory still there).
// SHEM_GOLEM_KEEP_LOG=<file> keeps a copy of the server's log there first (an absolute file outside the repository,
// its folder there already: anything else is refused at startup, keep-log.mjs). A run that fails (see `finish`: one that
// said `not ok`, or whose command exited non-zero, or that a signal stopped) keeps its evidence first, whatever
// SHEM_GOLEM_KEEP_LOG says, in a folder of its own, <the root>/shem-golem-failed/<time>-<pid>: the server's log,
// gzipped (`server.log.gz`), the checks' progress records (`progress.log`), the machine's load (`load.log`), the server's
// RSS every 10 s (`rss.log`), and every check's record the run wrote in
// this app's `golem-temp/` (deploy-check's `deploy-check-<probe>.json`, with each request's times and trace), and says
// where (`failed run kept: <dir>`), so a failure in a combined run (code/test-all.mjs), whose directories are then
// deleted, can still be read. The latest five failed runs' are kept.
//
// --restartable lets the command crash the server and start it again on the same data and ports: it writes the file
// SHEM_GOLEM_RESTART names; this SIGKILLs the server's process group, starts it again (no --clean, the ports it had),
// and once it is ready deletes that file and writes `<that file>.done` with the time the kill was sent, in ms since
// the epoch. A server exiting then is not a failure (V2', the research note shem-golem-deletion-safety.md).
//
// SHEM_GOLEM_ARTIFACTS=<dir>: Golem's built-in artifacts (the `.wasm` files a new server downloads into its data
// directory's `builtin-artifacts/` as it starts, from the network) copied from there before the server starts, so that
// it downloads none (the data directory, new, is then not cleaned: `--clean` would delete them); if the directory has
// none yet, this server's are copied there once it is ready. A download that
// failed under load stopped a server's start: "failed while downloading built-in artifact 'typescript_tools'".
//
// A hang fails instead of sitting silent: if the command prints no progress line (`ok`, `not ok` or `#`) and no check it
// runs under scripts/progress.mjs records one for --progress=<minutes> (default `PROGRESS_MINUTES`), this says so,
// names the check running (or that none was, between checks), prints the command's last lines and the server's last
// log lines, and tears down as above with exit code 1. At the end it says the longest silence of the command and of
// each check, the measure the deadlines are set from (a few times the longest normal silence). SIGKILL of this script
// cannot be handled: then the server (its own process group) and its directory are left, and the next run says so
// (`stale`; a directory whose runner, this script, is still running is another run's, not stale). The directory
// records, for a reaper (scripts/parallel.mjs --reap): `runner.pid` (this script), `server.pid`, `step.json` (the step
// running: its pid and command line), and `owner` (SHEM_GOLEM_PARALLEL_RUN, the parallel run that started this, if one
// did).
import { abortLine } from "./server-abort.mjs"
import { spawn, execFileSync } from "node:child_process"
import { captureServer } from "./server-capture.mjs"
import { appendFileSync, closeSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { createReadStream, createWriteStream, statSync } from "node:fs"
/** The last `bytes` of a file as text: read from its end, never the whole file (full run 2's server log was 2.5 GB, past
 *  the longest string Node makes, and reading it whole threw instead of saying why the server had exited). */
const tailOf = (file, bytes) => {
  const fd = openSync(file, "r")
  try {
    const size = statSync(file).size, n = Math.min(size, bytes), buf = Buffer.alloc(n)
    readSync(fd, buf, 0, n, size - n)
    return buf.toString("utf8")
  } finally { closeSync(fd) }
}
import { pipeline } from "node:stream/promises"
import { createGzip } from "node:zlib"
import { fileURLToPath } from "node:url"
import { loadavg } from "node:os"
import { pinnedGolem } from "./golem-version.mjs"
import { START_BOUND } from "./restart-server.mjs"
import { depsAfter } from "./deps-gate.mjs"
import { SCRATCH_ENV } from "./scratch-app.mjs"
import { rssByCheck, rssByCheckLine } from "./rss-curve.mjs"
import { keepLogRefusal } from "./keep-log.mjs"
import { tempRoot, tempRootRefusal } from "./temp-root.mjs"
/** The targets the checks read at DEBUG, the rest at the verbosity's level (`-vv`; G49's workaround). */
const SERVER_LOG_FILTER = ["golem_worker_service::custom_api::request_handler", "golem_worker_executor::worker::invocation_loop",
  "golem_worker_executor::durable_host::recovery", "golem_worker_executor::worker::lifecycle::stop", "golem_worker_executor::services::rpc::direct",
  "golem_worker_executor::metrics::wasm", "golem_worker_executor::worker::outcome", "golem_common::metrics::api"].map((t) => `${t}=debug`).join(",")

const D = resolve(dirname(fileURLToPath(import.meta.url)), "..")
// (the harness's root, os.tmpdir() or SHEM_GOLEM_TMP: temp-root.mjs, ticket 436; a bad override refused before
// anything starts)
const ROOT = (() => {
  const why = tempRootRefusal()
  if (why !== undefined) { console.error(`golem-server.mjs: ${why}`); process.exit(2) }
  return tempRoot()
})()
const PREFIX = "shem-golem-server-"
/** When this run began: a check's record written since is this run's. */
const runStarted = Date.now()
/** How long the server may take to start (measured: 7 s to 9 s on a fresh data directory, building its databases), the
 *  command to stop after SIGTERM before SIGKILL, and the server. Golem 1.6.1 stops its services within milliseconds of
 *  SIGTERM (its log's last line is the executor's `ShardService.clear_assignment`), then spends seconds dropping its
 *  tokio runtime: a blocking thread drops the component cache, and each compiled component's code memory unregisters
 *  its unwind frames one by one through macOS's libunwind (`__deregister_frame`, slower the more code is loaded). After
 *  a full test run that took 25.8 s (2026-12-14, the process sampled 5 s after SIGTERM: README, Test). Golem 1.6.4
 *  still does not stop within 5 s after a full run (seen in every run on it, 2026-12-14; not sampled again).
 *  Nothing is left to save by then, and the data is thrown away, so the server is killed after 5 s instead: a SIGKILL
 *  is said, not a failure; what is a failure is anything left (a process of its group, its port, its directory). */
const STOP_BOUND = 30_000, SERVER_STOP_BOUND = 5_000
/** The command's progress deadline: about three times its longest silence between progress lines in passing runs
 *  (test.sh: 141 s, 2026-12-14; each check under its own deadline, so this one catches what runs between checks, Golem
 *  CLI calls and deploys among them; a properties suite sets its own, --progress). */
const PROGRESS_MINUTES = 8
const say = (s) => console.log(`# golem-server: ${s}`)
/** The server's memory budget unless `--memory=<size>` names another (decisions 574 and 577, coordinator rulings):
 *  Golem admits and evicts agents within it (keeping 20% of it for the host), as a production server does. 160 GiB,
 *  about twice the suite's measured peak (about 80 GB at full run 4's 96 GiB limit), because at the limit Golem fails
 *  an ephemeral invocation that must grow, every HTTP router's, instead of restarting it as it does a durable one
 *  (G60, ticket 109). */
const MEMORY_BUDGET = "160GiB"

const argv = process.argv.slice(2)
const dash = argv.indexOf("--")
const flags = new Set(dash < 0 ? argv : argv.slice(0, dash))
const command = dash < 0 ? [] : argv.slice(dash + 1)
if (command.length === 0) { console.error("usage: golem-server.mjs [--deploy | --prebuilt] [--ordering | --ordering-from=<dir>] -- <command> [args...]"); process.exit(2) }
// (ticket 403, decision 1034: SHEM_GOLEM_KEEP_LOG is an absolute file path outside the repository, judged before
// anything starts; refused, nothing is made or written)
if (process.env.SHEM_GOLEM_KEEP_LOG !== undefined) {
  const refused = keepLogRefusal(process.env.SHEM_GOLEM_KEEP_LOG)
  if (refused !== undefined) { console.error(`golem-server.mjs: ${refused}`); process.exit(2) }
}

// (the Golem the repository declares, and no other: its binary first on PATH as `golem`, for this script's server and
// CLI calls and every command's; decision 515)
{
  const pin = pinnedGolem()
  if (pin.refusal) { say(`not ok - golem-version: ${pin.refusal}; not started`); process.exit(1) }
  process.env.PATH = `${pin.dir}:${process.env.PATH}`
  say(`golem ${pin.version} (${pin.bin})`)
}

// (servers a run killed by SIGKILL left: said, not touched; one this script would never start again is not its own)
for (const name of readdirSync(ROOT)) {
  if (!name.startsWith(PREFIX)) continue
  const pidFile = join(ROOT, name, "server.pid"), runnerFile = join(ROOT, name, "runner.pid")
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : NaN
  const alive = (p) => { try { if (Number.isInteger(p)) { process.kill(p, 0); return true } } catch {} return false }
  // (another run's, going on: a parallel run's other servers)
  if (existsSync(runnerFile) && alive(Number(readFileSync(runnerFile, "utf8")))) continue
  say(`stale: ${join(ROOT, name)} is left from an earlier run${alive(pid) ? `, its server (pid ${pid}) still running` : ""}`)
}

const fragment = join(D, "golem-server-ports.yaml")
if (existsSync(fragment)) { say(`not ok: ${fragment} is there: another run is using this app (or one was killed); not started`); process.exit(1) }
const dir = mkdtempSync(join(ROOT, PREFIX))
writeFileSync(join(dir, "runner.pid"), String(process.pid))
if (process.env.SHEM_GOLEM_PARALLEL_RUN) writeFileSync(join(dir, "owner"), process.env.SHEM_GOLEM_PARALLEL_RUN)
const loadLog = join(dir, "load.log"), rssLog = join(dir, "rss.log")
// (the machine's load, every `LOAD_EVERY`, for the whole run: a time-bound check's failure is read against it. Each
// line the time and the 1, 5 and 15 minute load averages, kept with a failed run's evidence, and summed up at the end)
const LOAD_EVERY = 10_000
const loads = []
// (the server's peak RSS, sampled with the load: each run says it, and fails if it reached Golem's limit for agents,
// where Golem fails ephemeral invocations that must grow, G60; decision 578)
// Each sample is kept in rss.log (time, bytes) for the per-check curve said at the end
// (rss-curve.mjs, decision 579), and kept with a failed run.
// (declared before the first sample below, which reads `server`)
let server, child, signalled, leftBehind = false, restarting = false, startServer
let peakRss = 0, usableBytes
const rssSamples = []
const sampleRss = () => {
  if (!server?.pid || server.exitCode !== null) return
  try {
    const b = Number(execFileSync("ps", ["-o", "rss=", "-p", String(server.pid)], { encoding: "utf8" }).trim()) * 1024 || 0
    if (b > 0) { rssSamples.push([Date.now(), b]); peakRss = Math.max(peakRss, b); appendFileSync(rssLog, `${new Date().toISOString()} ${b}\n`) }
  } catch {}
}
const gib = (b) => `${(b / 2 ** 30).toFixed(1)} GiB`
const sampleLoad = () => {
  sampleRss()
  const [l1, l5, l15] = loadavg()
  loads.push(l1)
  try { appendFileSync(loadLog, `${new Date().toISOString()} ${l1.toFixed(2)} ${l5.toFixed(2)} ${l15.toFixed(2)}\n`) } catch {}
}
sampleLoad()
setInterval(sampleLoad, LOAD_EVERY).unref()
const data = join(dir, "data"), portsFile = join(dir, "ports.json"), log = join(dir, "server.log"), progress = join(dir, "progress.log")
// (the agents a restart's readiness probe made, one id a line: serverReady)
const probeIds = join(dir, "probe-ids.json")
/** Where checks write what they judged, for a failed run (`SHEM_GOLEM_EVIDENCE`, scripts/evidence.mjs): an oplog slice, a
 *  step's times; copied whole into the failed run's kept directory (`keepFailed`, its check scripts/evidence-check.mjs). */
const evidence = join(dir, "evidence")
mkdirSync(evidence, { recursive: true })
/** The command's `not ok` lines: the run's verdict (see `finish`). */
let notOks = 0, oks = 0
/** The `skip - <check>: waits on Golem …` lines (scripts/deletion.mjs), each counted in the summary line. */
const skips = []
/** Where a failed run's evidence is kept: its server's log, compressed, and its checks' progress; the newest runs'
 *  while their total size is within `FAILED_BUDGET` bytes (`SHEM_GOLEM_FAILED_BUDGET_GB`, 5 GB if unset), the newest
 *  always (an earlier one's deleted, and named, as a later one is kept). */
const FAILED = join(ROOT, "shem-golem-failed")
const FAILED_BUDGET = (() => {
  const gb = Number(process.env.SHEM_GOLEM_FAILED_BUDGET_GB ?? 5)
  if (!Number.isFinite(gb) || gb < 0) throw new Error(`SHEM_GOLEM_FAILED_BUDGET_GB: ${process.env.SHEM_GOLEM_FAILED_BUDGET_GB} is not a size in GB`)
  return gb * 1024 ** 3
})()
/** A file's or a directory's size in bytes, its files' summed. */
const sizeOf = (path) => { const st = statSync(path); return st.isDirectory() ? readdirSync(path).reduce((n, e) => n + sizeOf(join(path, e)), 0) : st.size }
const exited = (p) => new Promise((done) => { if (p.exitCode !== null || p.signalCode !== null) done(); else p.once("exit", () => done()) })
/** Stops a process group: SIGCONT, SIGTERM, then SIGKILL after `bound`; resolves once its leader has exited. (SIGCONT
 *  first: a server a restart's hold has stopped, scripts/restart-check.mjs, hears no SIGTERM until continued, and a
 *  SIGKILL can leave Golem's data half-written for a kept evidence copy.) */
const stop = async (p, what, bound) => {
  if (p === undefined) return
  if (p.exitCode === null && p.signalCode === null) {
    try { process.kill(-p.pid, "SIGCONT") } catch {}
    try { process.kill(-p.pid, "SIGTERM") } catch {}
    const timer = new Promise((done) => setTimeout(() => done("bound"), bound).unref())
    if (await Promise.race([exited(p), timer]) === "bound") {
      say(`${what} had not stopped ${bound} ms after SIGTERM: SIGKILL`)
      try { process.kill(-p.pid, "SIGKILL") } catch {}
      await exited(p)
    }
  }
  // (and nothing of its process group left: its leader gone, any other member is killed, and said)
  let rest = ""
  try { rest = execFileSync("pgrep", ["-g", String(p.pid)], { encoding: "utf8" }).trim() } catch {}
  if (rest !== "") {
    try { process.kill(-p.pid, "SIGKILL") } catch {}
    say(`not ok: ${what}'s process group still had ${rest.split("\n").join(", ")} after its leader exited: killed`)
    leftBehind = true
  }
}
/** Removes this script's directory with its records last (`owner`, `runner.pid`, `server.pid`, `step.json`): a
 *  teardown stopped part-way (a parallel run's SIGKILL of a runner past its stop bound) leaves a directory its reaper
 *  still knows for its run's. Seen without it: two server directories of a run stopped by SIGTERM, 2026-12-14, left with
 *  only part of `data/`, their `owner` deleted first. */
const RECORDS = ["owner", "runner.pid", "server.pid", "step.json"]
const removeOwnedLast = (d) => {
  for (const n of readdirSync(d)) if (!RECORDS.includes(n)) rmSync(join(d, n), { recursive: true, force: true })
  for (const n of [...RECORDS].reverse()) rmSync(join(d, n), { force: true })
  rmSync(d, { recursive: true, force: true })
}
/** The last lines of a text, each marked as quoted. */
const lastLines = (text, n) => text.split("\n").filter((l) => l.trim() !== "").slice(-n).map((l) => `# | ${l.slice(0, 400)}`).join("\n")
/** The server log's last events, without colours or the span lines under each. */
const serverEvents = (text, n) => lastLines(text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => /^\s*\d{4}-\d\d-\d\dT/.test(l)).map((l) => l.trim()).join("\n"), n)
const records = () => existsSync(progress) ? readFileSync(progress, "utf8").split("\n").filter((l) => l !== "").map((l) => {
  const [at, name, what, ...rest] = l.split(" ")
  return { at: Number(at), name, what, rest: rest.join(" ") }
}) : []
let longestSilence = 0
/** Each check's longest silence (its `end` records) and the command's, said at the end. */
const silences = () => {
  const ends = records().filter((r) => r.what === "end")
  if (longestSilence === 0 && ends.length === 0) return
  const by = new Map()
  for (const r of ends) { const ms = Number(/longest (\d+)/.exec(r.rest)?.[1]); if (ms > (by.get(r.name) ?? 0)) by.set(r.name, ms) }
  say(`longest silences: the command ${Math.round(longestSilence / 1000)} s${[...by].map(([n, ms]) => `, ${n} ${Math.round(ms / 1000)} s`).join("")}`)
}
/** A failed run's evidence, kept before its directory is deleted (above): the server's log, gzipped, the checks'
 *  progress records, and the records its checks wrote since it began, in `FAILED/<time>-<pid>/`; the newest runs' are
 *  kept within `FAILED_BUDGET`, the others deleted and named. */
const keepFailed = async () => {
  const to = join(FAILED, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`)
  try {
    mkdirSync(to, { recursive: true })
    if (existsSync(log)) await pipeline(createReadStream(log), createGzip({ level: 4 }), createWriteStream(join(to, "server.log.gz")))
    if (existsSync(progress)) copyFileSync(progress, join(to, "progress.log"))
    if (existsSync(loadLog)) copyFileSync(loadLog, join(to, "load.log"))
    if (existsSync(rssLog)) copyFileSync(rssLog, join(to, "rss.log"))
    if (existsSync(evidence) && readdirSync(evidence).length > 0) cpSync(evidence, join(to, "evidence"), { recursive: true })
    const temp = join(D, "golem-temp")
    if (existsSync(temp)) for (const n of readdirSync(temp)) if (/^deploy-check-.*\.json$/.test(n) && statSync(join(temp, n)).mtimeMs >= runStarted) copyFileSync(join(temp, n), join(to, n))
    let total = 0
    const pruned = []
    for (const run of readdirSync(FAILED).sort().reverse()) {
      const at = join(FAILED, run)
      total += sizeOf(at)
      if (at !== to && total > FAILED_BUDGET) { rmSync(at, { recursive: true, force: true }); pruned.push(run) }
    }
    const gb = (n) => `${(n / 1024 ** 3).toFixed(2)} GB`
    say(`failed run kept: ${to} (the newest failed runs' are kept within ${gb(FAILED_BUDGET)}, SHEM_GOLEM_FAILED_BUDGET_GB)`)
    if (pruned.length > 0) say(`failed runs deleted, past the budget: ${pruned.join(", ")}`)
  } catch (e) { say(`not ok: the failed run's evidence not kept in ${to}: ${String(e?.message ?? e).split("\n")[0]}`) }
}
const teardown = async (failing) => {
  silences()
  await stop(child, "the command", STOP_BOUND)
  await stop(server, "the server", SERVER_STOP_BOUND)
  if (failing) await keepFailed()
  if (server !== undefined) {
    const port = existsSync(portsFile) ? JSON.parse(readFileSync(portsFile, "utf8")).routerPort : undefined
    let listening = ""
    if (port !== undefined) try { listening = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim() } catch {}
    if (listening !== "") { say(`not ok: port ${port} still listened on by ${listening} after the server stopped`); leftBehind = true }
  }
  rmSync(fragment, { force: true })
  const keep = process.env.SHEM_GOLEM_KEEP_LOG
  // (a clone where the file system makes one, APFS: a log of hundreds of MB kept at once)
  if (keep !== undefined && existsSync(log)) { copyFileSync(log, keep, constants.COPYFILE_FICLONE); say(`server log kept: ${keep}`) }
  // (absolute: dir is ROOT/PREFIX<random>, made above)
  // (a failure to remove it is said, not thrown: thrown, it ended this script before its report, as a process left
  // writing there did on a busy run of 2026-12-14, ENOTEMPTY)
  let why = ""
  if (dir.startsWith(`${ROOT}/${PREFIX}`)) try { removeOwnedLast(dir) } catch (e) { why = `: ${String(e?.message ?? e).split("\n")[0]}` }
  if (existsSync(dir)) { say(`not ok: ${dir} still there${why}`); leftBehind = true }
}
let tearing
/** The deployed component's HTTP base (`SHEM_GOLEM_HTTP`), once deployed here: where the slowest router poll is read. */
let deployedHttp
/** The slowest router polls the run kept (decision 614, `POLL_SLOW` in src/shem-golem.ts): each poll at least 1 s slow
 *  is in ShemLog `poll-slow-<k>s`, `k` its power of two of whole seconds; said for the measure of `POLL_BOUND`. A log
 *  that cannot be read is said, never a failure. */
/** The logs a router's slow polls are kept in, made once its deploy is done (ticket 139, decision 774): a router hands
 *  each slow poll to its sender as it answers, which writes it (`keepSlow`, ticket 163), and making an agent then would
 *  hold the sender until Golem has made it (20 s on a slow server, ticket 139's run r2). Read once through the router's
 *  log route, which makes each; one that cannot be made is said. */
const makePollLogs = async () => {
  for (let k = 1; k <= 512; k *= 2) {
    try {
      const r = await fetch(`${deployedHttp}/shem/~log/poll-slow-${k}s`, { method: "POST", signal: AbortSignal.timeout(60_000) })
      if (r.status !== 200) say(`router polls: ShemLog poll-slow-${k}s not made: answered ${r.status}`)
      await r.text()
    } catch (e) { say(`router polls: ShemLog poll-slow-${k}s not made: ${String(e?.message ?? e).split("\n")[0]}`) }
  }
}
const slowestPolls = async () => {
  const kept = []
  for (let k = 1; k <= 512; k *= 2) {
    try {
      const r = await fetch(`${deployedHttp}/shem/~log/poll-slow-${k}s`, { method: "POST", signal: AbortSignal.timeout(10_000) })
      if (r.status !== 200) { say(`router polls: ShemLog poll-slow-${k}s answered ${r.status}`); return }
      for (const e of JSON.parse(await r.text()).entries ?? []) kept.push({ ms: Number(e.text), agent: e.agent })
    } catch (e) { say(`router polls: ShemLog poll-slow-${k}s not read: ${String(e?.message ?? e).split("\n")[0]}`); return }
  }
  kept.sort((a, b) => b.ms - a.ms)
  say(kept.length === 0 ? "router polls: none took 1 s or more" : `router polls: the slowest ${kept[0].ms} ms (${kept[0].agent}); ${kept.length} kept of 1 s or more, the next ${kept.slice(1, 5).map((x) => x.ms).join(", ") || "none"} ms`)
}
// The verdict: the run fails if, and only if, a check failed. A check's failure is a `not ok` line, said by the command
// or by this script. A command that exits 0 after any `not ok` fails the run; one that exits non-zero having said none
// is a failure it did not name, said here as one; and a failure of this script (no server, a failed deploy, a hang,
// something left behind) is one too. A forced stop of the server (SIGKILL after SERVER_STOP_BOUND) is not: its data is
// thrown away. A signal's stop exits 130, and keeps its evidence as a failure does: a run stopped by hand is most often
// one that hung, and its server's log is what says where (a stopped run's deleted with its directory once lost one).
const finish = async (code) => {
  // (the server's peak RSS; at Golem's limit for agents (95% of it or more) the run fails: decision 578)
  sampleRss()
  if (peakRss > 0) {
    say(`peak RSS: ${gib(peakRss)}${usableBytes ? ` (${gib(usableBytes)} usable for agents)` : ""}, ${rssSamples.length} samples every ${LOAD_EVERY / 1000} s (rss.log)`)
    const byCheck = rssByCheckLine(rssByCheck(rssSamples, existsSync(progress) ? readFileSync(progress, "utf8") : ""), LOAD_EVERY)
    if (byCheck) say(byCheck)
    if (usableBytes && peakRss >= 0.95 * usableBytes) { console.log(`not ok - golem-server-peak-rss: the server reached Golem's limit for agents (peak ${gib(peakRss)} of ${gib(usableBytes)}), where Golem fails ephemeral invocations that must grow (G60): a part that does so on its own is a finding`); notOks++ }
  }
  // (the slowest router poll, for the measure of POLL_BOUND: decision 614)
  if (deployedHttp !== undefined && code !== 130) await slowestPolls()
  // (nothing in the run, a build included, changed the dependencies: decision 575)
  {
    const after = depsAfter(D, "end")
    if (after.note) say(after.note)
    if (after.notOk) { console.log(after.notOk); notOks++ }
  }
  let verdict = code === 130 ? 130 : code !== 0 || notOks > 0 ? 1 : 0
  if (code === 0 && notOks > 0) say(`the command exited 0 after ${notOks} not ok: the run fails`)
  // (the summary line: every skip counted, and what each waits on)
  const waits = [...new Set(skips.map((l) => l.replace(/^skip - [^:]*: /, "")))]
  say(`summary: ${oks} ok, ${notOks} not ok, ${skips.length} skipped${waits.length ? ` (${waits.join("; ")})` : ""}`)
  sampleLoad()
  say(`load: ${loads.length} samples every ${LOAD_EVERY / 1000} s, 1-minute average ${Math.min(...loads).toFixed(1)} to ${Math.max(...loads).toFixed(1)}, mean ${(loads.reduce((a, b) => a + b, 0) / loads.length).toFixed(1)}`)
  if (code !== 0 && code !== 130 && notOks === 0) console.log(`not ok - golem-server: the command or this script exited ${code}, no check having said why (said above)`)
  tearing ??= teardown(verdict !== 0)
  await tearing
  if (leftBehind && verdict === 0) { console.log("not ok - golem-server: something was left behind (said above)"); verdict = 1 }
  process.exit(verdict)
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
  if (signalled !== undefined) return
  signalled = signal
  say(`${signal}: stopping`)
  void finish(130)
})

/** Runs a step to its end (its own process group, so a signal stops all of it); resolves to its exit code. */
const run = (cmd, args, env, opts = {}) => new Promise((done) => {
  if (signalled !== undefined) return done(130)
  child = spawn(cmd, args, { cwd: D, env, stdio: opts.quiet ? ["ignore", "ignore", "inherit"] : opts.watch ? ["inherit", "pipe", "pipe"] : "inherit", detached: true })
  // (for a reaper: the step's process group and its command line, as ps shows it)
  if (child.pid !== undefined) try {
    writeFileSync(join(dir, "step.json"), JSON.stringify({ pid: child.pid, command: execFileSync("ps", ["-o", "command=", "-p", String(child.pid)], { encoding: "utf8" }).trim() }))
  } catch {}
  child.once("error", (e) => { say(`${cmd}: ${e.message}`); done(1) })
  if (!opts.watch) return void child.once("exit", (code, sig) => done(code ?? (sig === null ? 1 : 128)))
  // (the progress deadline: the command's own progress lines, and the records its checks append to `progress`)
  const minutes = Number([...flags].find((f) => f.startsWith("--progress="))?.slice(11) ?? PROGRESS_MINUTES)
  let last = Date.now(), recent = "", size = 0, hung = false, partial = ""
  const seen = (chunk, to) => {
    to.write(chunk)
    const text = chunk.toString("utf8")
    // (each whole line that says `not ok`, counted for the verdict: a chunk may end mid-line)
    const lines = (partial + text).split("\n")
    partial = lines.pop() ?? ""
    notOks += lines.filter((l) => /^not ok\b/.test(l)).length
    oks += lines.filter((l) => /^ok\b/.test(l)).length
    skips.push(...lines.filter((l) => /^skip - /.test(l)))
    recent = (recent + text).slice(-20_000)
    if (text.split("\n").some((l) => /^\s*(ok\b|not ok\b|#)/.test(l))) { longestSilence = Math.max(longestSilence, Date.now() - last); last = Date.now() }
  }
  child.stdout.on("data", (c) => seen(c, process.stdout))
  child.stderr.on("data", (c) => seen(c, process.stderr))
  const watch = setInterval(() => {
    const now = existsSync(progress) ? readFileSync(progress).length : 0
    if (now !== size) { size = now; longestSilence = Math.max(longestSilence, Date.now() - last); last = Date.now() }
    // (a check that found the server answering no new request (scripts/progress.mjs) stops the command at once: what
    // runs between checks, CLI calls without a bound of their own, would otherwise wait out the deadline below)
    const stopped = now === 0 || hung ? undefined : records().find((r) => r.what === "unanswering")
    if (stopped !== undefined) {
      hung = true
      clearInterval(watch)
      // (counted, as a hang is, decision 703: the checks cut off have no verdict)
      console.log(`not ok - golem-server-unanswering: the server stopped answering requests during check ${stopped.name} (said there): the command stopped, the checks it cut off have no verdict`)
      notOks++
      // (what the server is doing, captured before the teardown kills it: alive or not, CPU, RSS, connections, a sample of
      // its threads, scripts/server-capture.mjs, ticket 327; kept with the failed run's evidence)
      if (server?.pid !== undefined) say(`the server, as it stopped answering: ${captureServer(server.pid, evidence)}`)
      say(`the command's last lines:\n${lastLines(recent, 20) || "# | (none)"}`)
      return done(1)
    }
    if (hung || Date.now() - last < minutes * 60_000) return
    hung = true
    clearInterval(watch)
    longestSilence = Math.max(longestSilence, Date.now() - last)
    const rs = records()
    const open = rs.filter((r) => r.what === "start" && !rs.some((e) => e.what === "end" && e.name === r.name && e.at >= r.at)).at(-1)
    // (counted and named, decision 703: before, said as a "#" line, so the run ended "no check having said why")
    console.log(`not ok - golem-server-hung: no progress for ${minutes} min (since ${new Date(last).toISOString()}), ${open ? `in check ${open.name} (started ${new Date(open.at).toISOString()})` : "between checks"}: stopped as hung`)
    notOks++
    say(`the command's last lines:\n${lastLines(recent, 20) || "# | (none)"}`)
    if (rs.length > 0) say(`the checks' last progress records:\n${lastLines(rs.slice(-10).map((r) => `${new Date(r.at).toISOString()} ${r.name} ${r.what} ${r.rest}`).join("\n"), 10)}`)
    say(`the server's last log lines:\n${existsSync(log) ? (serverEvents(tailOf(log, 400_000), 30) || "# | (none)") : "# | (none)"}`)
    done(1)
  }, 1_000)
  // (on "close", once its output is read to its end: at "exit" its last lines may still be in the pipe, ticket 303)
  child.once("close", (code, sig) => { clearInterval(watch); if (!hung) { longestSilence = Math.max(longestSilence, Date.now() - last); done(code ?? (sig === null ? 1 : 128)) } })
})

/** The built-in artifacts in a directory (`SHEM_GOLEM_ARTIFACTS`'s, or a data directory's). */
const wasmIn = (d) => existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".wasm")) : []
const ARTIFACTS = process.env.SHEM_GOLEM_ARTIFACTS

/** The main component's DeployProbe agents, by Golem's `workers/find` listing (the harness's, never a runtime path):
 *  their ids. The component's id read once, by the CLI, on the server's API. */
let mainComponentId
const probeAgents = async () => {
  const { routerPort } = JSON.parse(readFileSync(portsFile, "utf8"))
  const api = `http://localhost:${routerPort}`, auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
  mainComponentId ??= (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { cwd: D, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GOLEM_BUILTIN_LOCAL_URL: `http://127.0.0.1:${routerPort}` } }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
  const out = []
  for (let cursor, n = 0; n < 100; n++) {
    const r = await fetch(`${api}/v1/components/${mainComponentId}/workers/find`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ count: 100, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(30_000) })
    if (r.status !== 200) throw new Error(`the DeployProbe listing's page ${n}: ${r.status} ${(await r.text()).slice(0, 300)}`)
    const page = await r.json()
    for (const w of page.workers ?? []) if (String(w.agentId?.agentId).startsWith("DeployProbe(")) out.push(w.agentId.agentId)
    if (!page.cursor) return out
    cursor = page.cursor
  }
  throw new Error("the DeployProbe listing did not end within 100 pages")
}
/** The bytes of `file` from `from` on, as text. */
const sinceIn = (file, from) => {
  const fd = openSync(file, "r")
  try {
    const n = Math.max(statSync(file).size - from, 0), buf = Buffer.alloc(n)
    readSync(fd, buf, 0, n, from)
    return buf.toString("utf8")
  } finally { closeSync(fd) }
}
/**
 * One readiness for the server's first start and every restart (ticket 32: window8's worker-pool was told a restart was
 * done while the server was still starting, its log ending at "inspecting built-in tools"): the server started at `t0`,
 * its log from byte `logFrom` on its own. Ready when, within START_BOUND of `t0`:
 *   1. its ports file is written;
 *   2. its log, since `logFrom`, its color codes stripped, has Golem's startup phase "starting services". That line
 *      marks the phase's start, not that anything is done (Golem logs each phase as it begins, its count at 0, never
 *      "n/n ready"): it is an ordering step, never the ready signal;
 *   3. its API answers `GET /healthcheck` 200: the first start's readiness evidence (it has nothing deployed to
 *      invoke; its deploy, scripts/deploy.mjs, then waits on its own for each component's ShemReaper to answer
 *      `revision` with the deployed revision, deploy.mjs's step 4, before any check runs);
 *   4. on a restart (`probe`, the deployed app's HTTP origin), an invocation answers: `DeployProbe.ping`, "pong"
 *      (src/deploy-probe.ts: an ephemeral agent, its method no Shem code), at most what remains of START_BOUND: a
 *      restart's readiness evidence. The probe's agents, each a DeployProbe, are listed before and after it and those
 *      it made appended to `probe-ids.json` (SHEM_GOLEM_PROBE_IDS), which scripts/inbox-pool.mjs asserts it counts
 *      none of.
 * Undefined when ready; else why not. Mutant `ready-on-ports` (SHEM_GOLEM_RESTART_MUTANT): ready at step 1, as before,
 * which scripts/restart-check.mjs's held restart fails (a SIGSTOP hold of HOLD past the ports file, its first call
 * bounded under HOLD).
 */
const serverReady = async (t0, logFrom, probe) => {
  const by = t0 + START_BOUND
  const exited = () => server.exitCode !== null || server.signalCode !== null
  // (a step that throws is not done yet, never a crash of this script: a held or starting server times its reads
  // out, as the stale-done mutant's held restart did, its DeployProbe listing, which went uncaught; its last error is
  // said if the bound passes)
  const until = async (what, ok) => {
    for (let last; ;) {
      if (signalled !== undefined) return "signalled"
      if (exited()) return `the server exited (${server.exitCode ?? server.signalCode}) before ${what}`
      try { if (await ok()) return undefined } catch (e) { last = String(e?.message ?? e).split("\n")[0] }
      if (Date.now() >= by) return `the server was not ready within ${START_BOUND} ms: no ${what}${last === undefined ? "" : ` (last: ${last})`}`
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  const steps = [["ports file", () => existsSync(portsFile)]]
  if (process.env.SHEM_GOLEM_RESTART_MUTANT !== "ready-on-ports" || probe === undefined) steps.push(
    ["\"starting services\" in its log", () => /Server startup progress, phase: starting services/.test(sinceIn(log, logFrom).replace(/\x1b\[[0-9;]*m/g, ""))],
    ["API healthcheck", async () => {
      const { routerPort } = JSON.parse(readFileSync(portsFile, "utf8"))
      return fetch(`http://127.0.0.1:${routerPort}/healthcheck`, { signal: AbortSignal.timeout(Math.max(by - Date.now(), 1)) }).then((r) => r.status === 200, () => false)
    }],
    ...(probe === undefined ? [] : [["DeployProbe.ping answered", async () => {
      const before = await probeAgents()
      const ok = await fetch(`${probe}/deploy-probe/ping`, { method: "POST", body: "{}", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(Math.max(by - Date.now(), 1)) })
        .then(async (r) => r.status === 200 && (await r.text()).includes("pong"), () => false)
      const made = (await probeAgents()).filter((id) => !before.includes(id))
      appendFileSync(probeIds, made.map((id) => `${id}\n`).join(""))
      return ok
    }]]))
  for (const [what, ok] of steps) { const why = await until(what, ok); if (why !== undefined) return why }
  return undefined
}
const main = async () => {
  writeFileSync(log, "")
  const builtin = join(data, "builtin-artifacts")
  const seeded = ARTIFACTS !== undefined && wasmIn(ARTIFACTS).length > 0
  if (seeded) {
    mkdirSync(builtin, { recursive: true })
    for (const n of wasmIn(ARTIFACTS)) copyFileSync(join(ARTIFACTS, n), join(builtin, n), constants.COPYFILE_FICLONE)
  }
  const out = openSync(log, "a")
  const fullLog = process.env.GOLEM_SERVER_DEBUG === "1"
  // (run from the server's own directory, so that no golem.yaml's `localServer` is read)
  // (--memory=<size>: the executor's memory for admitting agents, `--system-memory-override`; made small to make agents
  // wait for room to run, as on a loaded server. By default `MEMORY_BUDGET`, as a production server runs under a
  // budget it evicts idle agents within, decision 574: without it Golem takes 80% of the host's RAM as its own, whatever
  // else the machine uses, and keeps every idle agent, so macOS killed it at about 364 GB (Golem report G58))
  const memory = [...flags].find((f) => f.startsWith("--memory="))?.slice(9) ?? MEMORY_BUDGET
  // (ports: those a restart keeps, else 0, Golem's choice; a restart never cleans the data it restarts on)
  startServer = (ports) => {
    server = spawn("golem", [fullLog ? "-vvv" : "-vv", "server", "run", "--data-dir", data, "--router-port", String(ports?.routerPort ?? 0),
      "--custom-request-port", String(ports?.customRequestPort ?? 0), "--mcp-port", String(ports?.mcpPort ?? 0),
      "--ports-file", portsFile, ...(seeded || ports !== undefined ? [] : ["--clean"]), "-Y", ...(memory ? ["--system-memory-override", memory] : [])],
      { cwd: dir, stdio: ["ignore", out, out], detached: true, env: { ...process.env, GOLEM_LOG_FILTER: fullLog ? "sqlx=debug" : SERVER_LOG_FILTER } })
    writeFileSync(join(dir, "server.pid"), String(server.pid))
    server.once("exit", (code, sig) => {
      if (tearing !== undefined || signalled !== undefined || restarting) return
      const tail = existsSync(log) ? tailOf(log, 400_000) : ""
      say(`the server exited (${code ?? sig}) while the command ran: the command stopped; the server's last log lines:\n${serverEvents(tail, 30) || "# | (none)"}`)
      // (named, and counted: a server abort gives no verdict on the checks it cut off, unlike a failed check; G32's
      // panic said as G32's, scripts/server-abort.mjs)
      console.log(abortLine(tail, code ?? sig))
      notOks++
      leftBehind = true
      void finish(1)
    })
  }
  startServer(undefined)
  // (a server that exits before the teardown fails the run, said at once: every later REST call fails for want of it)
  // (and the command stopped at once, the server's last log lines said: every later call would only wait for it; seen,
  // 2026-12-14, Golem 1.6.4 shutting itself down when its shard manager could not persist its lease state within 4 s
  // on a slow disk, "persisting the shard lease state timed out after 4s")
  const t0 = Date.now()
  {
    const why = await serverReady(t0, 0, undefined)
    if (signalled !== undefined) return
    if (why !== undefined) { say(`not ok: ${why}; its log:\n${tailOf(log, 4000)}`); return finish(1) }
  }
  const ports = JSON.parse(readFileSync(portsFile, "utf8"))
  for (const p of ["routerPort", "customRequestPort", "mcpPort"]) if (!(ports[p] > 0) || [9881, 9006, 9007].includes(ports[p])) { say(`not ok: ${p} ${ports[p]}`); return finish(1) }
  writeFileSync(fragment, JSON.stringify({ manifestVersion: "1.6.0", localServer: { customRequestPort: ports.customRequestPort, mcpPort: ports.mcpPort } }) + "\n")
  say(`server ready in ${Date.now() - t0} ms: API port ${ports.routerPort}, HTTP port ${ports.customRequestPort}, ${dir}`)
  // (the budget the server took, as its executor logged it: none other than the one asked, or the run stops here)
  {
    const taken = /Measured memory limit: ([^,]+), Currently used: [^,]+, Usable for workers: ([^\n\x1b]+)/.exec(tailOf(log, 4_000_000))
    const want = memory.replace(/^(\d+(?:\.\d+)?)\s*([KMGT]i?B)$/i, "$1 $2")
    if (taken === null || taken[1].replace(/\.0+ /, " ").toLowerCase() !== want.toLowerCase()) {
      say(`not ok - golem-server-memory-budget: asked ${memory}, the executor logged ${taken === null ? "no memory limit" : `${taken[1]}`}`)
      leftBehind = true
      return finish(1)
    }
    say(`ok - golem-server-memory-budget: ${taken[1]} (--system-memory-override), ${taken[2].trim()} usable for agents`)
    const u = /^([\d.]+)\s*([KMGT])iB/.exec(taken[2].trim())
    if (u) usableBytes = Number(u[1]) * 1024 ** "KMGT".indexOf(u[2]) * 1024
  }
  // (this server's artifacts kept for the next servers, whole or not at all: copied beside, then renamed in)
  if (ARTIFACTS && wasmIn(ARTIFACTS).length === 0 && wasmIn(builtin).length > 0) {
    const tmp = `${ARTIFACTS}.${process.pid}`
    mkdirSync(tmp, { recursive: true })
    for (const n of wasmIn(builtin)) copyFileSync(join(builtin, n), join(tmp, n), constants.COPYFILE_FICLONE)
    // (a rename onto an empty directory replaces it; onto one another server has filled, it fails, and ours is dropped)
    try { renameSync(tmp, ARTIFACTS) } catch { rmSync(tmp, { recursive: true, force: true }) }
  }
  const env = {
    ...process.env,
    GOLEM_BUILTIN_LOCAL_URL: `http://127.0.0.1:${ports.routerPort}`,
    SHEM_GOLEM_API_URL: `http://localhost:${ports.routerPort}`,
    SHEM_GOLEM_AGENT_API_URL: `http://localhost:${ports.routerPort}`,
    SHEM_GOLEM_HTTP: `http://shem.localhost:${ports.customRequestPort}`,
    SHEM_GOLEM_DATA: data,
    SHEM_GOLEM_SERVER_LOG: log,
    SHEM_GOLEM_PROGRESS: progress,
    // (the server's RSS samples, `<ISO time> <bytes>` every 10 s, for a check that says its own peak: soak.mjs)
    SHEM_GOLEM_RSS_LOG: rssLog,
    // (where a check writes the evidence of what it judged, kept with a failed run: scripts/evidence.mjs)
    SHEM_GOLEM_EVIDENCE: evidence,
    // (the server's pid, its process group's leader, read fresh (a restart starts another): the planted slow machine of
    // ticket 405's mutants stops that group, shem/test-clock's `stall`)
    SHEM_GOLEM_SERVER_PID_FILE: join(dir, "server.pid"),
    // (the test harness: scripts/deploy-server.mjs and test.sh require every server variable above under it)
    SHEM_GOLEM_HARNESS: "1",
    // (every deploy of the run, through scripts/deploy.mjs, goes from a scratch copy of this app in the run's directory,
    // so Golem's check writes its managed files there, never into code/: ticket 318, scripts/scratch-app.mjs)
    [SCRATCH_ENV]: join(dir, "app"),
    ...(flags.has("--restartable") ? { SHEM_GOLEM_RESTART: join(dir, "restart"), SHEM_GOLEM_PROBE_IDS: probeIds } : {})
  }
  if (flags.has("--restartable")) {
    const request = join(dir, "restart")
    const poll = async () => {
      if (tearing !== undefined || signalled !== undefined) return
      if (existsSync(request) && !restarting) {
        restarting = true
        // (the request names its nonce, scripts/restart-server.mjs, and may ask a hold: the server SIGSTOPped for that
        // long once its ports file is written, scripts/restart-check.mjs's held restart)
        let asked
        try { asked = JSON.parse(readFileSync(request, "utf8")) } catch { asked = {} }
        rmSync(request, { force: true })
        const kept = JSON.parse(readFileSync(portsFile, "utf8"))
        const old = server, killedAt = Date.now()
        try { process.kill(-old.pid, "SIGKILL") } catch {}
        if (old.exitCode === null && old.signalCode === null) await new Promise((r) => old.once("exit", r))
        rmSync(portsFile, { force: true })
        say(`restart ${asked.nonce ?? "(no nonce)"}: the server SIGKILLed; started again on its data, API port ${kept.routerPort}`)
        const logFrom = statSync(log).size, t0 = Date.now()
        startServer(kept)
        if (asked.hold > 0) void (async () => {
          while (!existsSync(portsFile) && server.exitCode === null) await new Promise((r) => setTimeout(r, 20))
          try { process.kill(-server.pid, "SIGSTOP") } catch {}
          say(`restart ${asked.nonce}: the server held (SIGSTOP) ${asked.hold} ms past its ports file`)
          await new Promise((r) => setTimeout(r, asked.hold))
          try { process.kill(-server.pid, "SIGCONT") } catch {}
        })()
        const why = await serverReady(t0, logFrom, env.SHEM_GOLEM_HTTP)
        restarting = false
        if (why === "signalled") return
        if (why !== undefined) { say(`not ok: the restarted server was not ready: ${why}`); leftBehind = true; return void finish(1) }
        say(`restart ${asked.nonce}: ready in ${Date.now() - t0} ms`)
        // (the answer, after serverReady only, naming the request's nonce; mutant `stale-done`: the earlier answer left)
        if (process.env.SHEM_GOLEM_RESTART_MUTANT !== "stale-done" || !existsSync(`${request}.done`)) writeFileSync(`${request}.done`, JSON.stringify({ nonce: asked.nonce, killedAt }))
      }
      setTimeout(() => void poll().catch(failRestart), 50)
    }
    // (a restart that throws fails the run through its teardown, which continues a held server, never an uncaught
    // rejection that leaves the server stopped and its ports fragment in the tree)
    const failRestart = (e) => { restarting = false; say(`not ok: the restart failed: ${String(e?.message ?? e).split("\n")[0]}`); leftBehind = true; void finish(1) }
    void poll().catch(failRestart)
  }
  if (flags.has("--deploy") || flags.has("--prebuilt")) {
    const steps = [
      ...(flags.has("--deploy") ? [
        // (Shem copied afresh, under code/shem's lock: package.json's reinstall)
        ["npm", ["run", "--silent", "reinstall"], {}],
        ["golem", ["build", "--force-build", "--skip-check", "-Y"], { quiet: true }]] : []),
      ["node", ["scripts/deploy.mjs", "-L"], {}]
    ]
    for (const [cmd, args, opts] of steps) {
      const code = await run(cmd, args, env, opts)
      if (code !== 0) { say(`not ok: ${cmd} ${args.join(" ")} exited ${code}`); return finish(code === 130 ? 130 : 1) }
    }
    say("deployed")
    deployedHttp = env.SHEM_GOLEM_HTTP
    await makePollLogs()
    // (the deploy's build left the dependencies as committed: decision 575)
    const after = depsAfter(D, "deploy")
    if (after.note) say(after.note)
    if (after.notOk) { console.log(after.notOk); return finish(1) }
  }
  const orderingFrom = [...flags].find((f) => f.startsWith("--ordering-from="))?.slice(16)
  if (flags.has("--ordering") || orderingFrom !== undefined) {
    const copy = join(dir, "ordering")
    const code = await run("node", ["scripts/ordering-copy.mjs", copy, ...(orderingFrom ? [`--from=${orderingFrom}`] : [])], env)
    if (code !== 0) { say(`not ok: the ordering copy's deploy exited ${code}`); return finish(code === 130 ? 130 : 1) }
    env.SHEM_GOLEM_ORDERING_APP = join(copy, "golem.yaml")
  }
  const code = await run(command[0], command.slice(1), env, { watch: true })
  return finish(code)
}
main().catch((e) => { say(`not ok: ${e?.stack ?? e}`); void finish(1) })
