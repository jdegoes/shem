// Run a command against a fresh, throwaway Golem server of its own (`npm test`, `npm run properties` and each server of
// `npm run test:parallel` run through this):
// `node scripts/golem-server.mjs [--deploy | --prebuilt] [--ordering | --ordering-from=<dir>] -- <command> [args...]`.
//
// The server is never the developer's (the main local server, ports 9881/9006/9007 and macOS's default data
// directory): it runs with ports the OS picks (`--router-port 0`, `--custom-request-port 0`, `--mcp-port 0`, read back
// from `--ports-file`) and a data directory of its own in a new directory under /private/tmp, made empty (`--clean`).
// Its log, at DEBUG (`-vvv`: Golem's own records of each request's steps, which deploy-check and the pause proofs read,
// README, Deploy), goes to `server.log` in that directory. Its HTTP and MCP ports are written to golem-server-ports.yaml
// (which golem.yaml includes, and which is deleted at the end), so that golem.yaml's `subdomain`s are served at them.
// The command gets, in its environment:
//
//   GOLEM_BUILTIN_LOCAL_URL  the server's API, for every `golem ... -L` (the CLI's built-in local profile)
//   SHEM_GOLEM_API_URL       the same, for the scripts' REST calls
//   SHEM_GOLEM_AGENT_API_URL the same, for the agents' own (golem.yaml's component env is made of it at deploy)
//   SHEM_GOLEM_HTTP          http://shem.localhost:<its HTTP port>, the HTTP API's base
//   SHEM_GOLEM_DATA          the server's data directory (scripts/run-agents.mjs reads agents' names there)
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
// SHEM_GOLEM_KEEP_LOG=<file> keeps a copy of the server's log there first. A run that fails (the command's exit code
// not 0, nor 130 for a signal) keeps its evidence first, whatever SHEM_GOLEM_KEEP_LOG says, in a folder of its own,
// FAILED/<time>-<pid>: the server's log, gzipped (`server.log.gz`), and every check's record the run wrote in this
// app's `golem-temp/` (deploy-check's `deploy-check-<probe>.json`, with each request's times and trace), and says where
// (`failed run kept: <dir>`), so a failure in a combined run (code/test-all.mjs), whose directories are then deleted,
// can still be read.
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
import { spawn, execFileSync } from "node:child_process"
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { createReadStream, createWriteStream, statSync } from "node:fs"
import { pipeline } from "node:stream/promises"
import { createGzip } from "node:zlib"
import { fileURLToPath } from "node:url"
import { pinnedGolem } from "./golem-version.mjs"

const D = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const ROOT = "/private/tmp"
const PREFIX = "shem-golem-server-"
/** Where a failed run's evidence is kept (above). */
const FAILED = "/private/tmp/shem-golem-failed"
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
const START_BOUND = 120_000, STOP_BOUND = 30_000, SERVER_STOP_BOUND = 5_000
/** The command's progress deadline: about three times its longest silence between progress lines in passing runs
 *  (test.sh: 141 s, 2026-12-14; each check under its own deadline, so this one catches what runs between checks, Golem
 *  CLI calls and deploys among them; a properties suite sets its own, --progress). */
const PROGRESS_MINUTES = 8
const say = (s) => console.log(`# golem-server: ${s}`)

const argv = process.argv.slice(2)
const dash = argv.indexOf("--")
const flags = new Set(dash < 0 ? argv : argv.slice(0, dash))
const command = dash < 0 ? [] : argv.slice(dash + 1)
if (command.length === 0) { console.error("usage: golem-server.mjs [--deploy | --prebuilt] [--ordering | --ordering-from=<dir>] -- <command> [args...]"); process.exit(2) }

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
const data = join(dir, "data"), portsFile = join(dir, "ports.json"), log = join(dir, "server.log"), progress = join(dir, "progress.log")
let server, child, signalled, leftBehind = false
const exited = (p) => new Promise((done) => { if (p.exitCode !== null || p.signalCode !== null) done(); else p.once("exit", () => done()) })
/** Stops a process group: SIGTERM, then SIGKILL after `bound`; resolves once its leader has exited. */
const stop = async (p, what, bound) => {
  if (p === undefined) return
  if (p.exitCode === null && p.signalCode === null) {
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
/** A failed run's evidence, kept (above): the server's log, gzipped, and the records its checks wrote since it began. */
const keepFailed = async () => {
  const to = join(FAILED, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`)
  try {
    mkdirSync(to, { recursive: true })
    if (existsSync(log)) await pipeline(createReadStream(log), createGzip(), createWriteStream(join(to, "server.log.gz")))
    const temp = join(D, "golem-temp")
    if (existsSync(temp)) for (const n of readdirSync(temp)) if (/^deploy-check-.*\.json$/.test(n) && statSync(join(temp, n)).mtimeMs >= runStarted) copyFileSync(join(temp, n), join(to, n))
    say(`failed run kept: ${to}`)
  } catch (e) { say(`not ok: the failed run's evidence not kept in ${to}: ${String(e?.message ?? e).split("\n")[0]}`) }
}
const teardown = async (code) => {
  silences()
  await stop(child, "the command", STOP_BOUND)
  await stop(server, "the server", SERVER_STOP_BOUND)
  if (code !== 0 && code !== 130) await keepFailed()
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
const finish = async (code) => {
  tearing ??= teardown(code)
  await tearing
  process.exit(leftBehind && code === 0 ? 1 : code)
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
  let last = Date.now(), recent = "", size = 0, hung = false
  const seen = (chunk, to) => {
    to.write(chunk)
    const text = chunk.toString("utf8")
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
      say(`not ok: the server stopped answering requests during check ${stopped.name} (said there): the command stopped`)
      say(`the command's last lines:\n${lastLines(recent, 20) || "# | (none)"}`)
      return done(1)
    }
    if (hung || Date.now() - last < minutes * 60_000) return
    hung = true
    clearInterval(watch)
    longestSilence = Math.max(longestSilence, Date.now() - last)
    const rs = records()
    const open = rs.filter((r) => r.what === "start" && !rs.some((e) => e.what === "end" && e.name === r.name && e.at >= r.at)).at(-1)
    say(`not ok: no progress for ${minutes} min (since ${new Date(last).toISOString()}), ${open ? `in check ${open.name} (started ${new Date(open.at).toISOString()})` : "between checks"}: stopped as hung`)
    say(`the command's last lines:\n${lastLines(recent, 20) || "# | (none)"}`)
    if (rs.length > 0) say(`the checks' last progress records:\n${lastLines(rs.slice(-10).map((r) => `${new Date(r.at).toISOString()} ${r.name} ${r.what} ${r.rest}`).join("\n"), 10)}`)
    say(`the server's last log lines:\n${existsSync(log) ? (serverEvents(readFileSync(log, "utf8").slice(-400_000), 30) || "# | (none)") : "# | (none)"}`)
    done(1)
  }, 1_000)
  child.once("exit", (code, sig) => { clearInterval(watch); if (!hung) { longestSilence = Math.max(longestSilence, Date.now() - last); done(code ?? (sig === null ? 1 : 128)) } })
})

/** The built-in artifacts in a directory (`SHEM_GOLEM_ARTIFACTS`'s, or a data directory's). */
const wasmIn = (d) => existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".wasm")) : []
const ARTIFACTS = process.env.SHEM_GOLEM_ARTIFACTS

const main = async () => {
  writeFileSync(log, "")
  const builtin = join(data, "builtin-artifacts")
  const seeded = ARTIFACTS !== undefined && wasmIn(ARTIFACTS).length > 0
  if (seeded) {
    mkdirSync(builtin, { recursive: true })
    for (const n of wasmIn(ARTIFACTS)) copyFileSync(join(ARTIFACTS, n), join(builtin, n), constants.COPYFILE_FICLONE)
  }
  const out = openSync(log, "a")
  // (run from the server's own directory, so that no golem.yaml's `localServer` is read)
  // (--memory=<size>: the executor's memory for admitting agents, `--system-memory-override`, made small to make agents
  // wait for room to run, as on a loaded server)
  const memory = [...flags].find((f) => f.startsWith("--memory="))?.slice(9)
  server = spawn("golem", ["-vvv", "server", "run", "--data-dir", data, "--router-port", "0", "--custom-request-port", "0",
    "--mcp-port", "0", "--ports-file", portsFile, ...(seeded ? [] : ["--clean"]), "-Y", ...(memory ? ["--system-memory-override", memory] : [])],
    { cwd: dir, stdio: ["ignore", out, out], detached: true })
  writeFileSync(join(dir, "server.pid"), String(server.pid))
  // (a server that exits before the teardown fails the run, said at once: every later REST call fails for want of it)
  // (and the command stopped at once, the server's last log lines said: every later call would only wait for it; seen,
  // 2026-12-14, Golem 1.6.4 shutting itself down when its shard manager could not persist its lease state within 4 s
  // on a slow disk, "persisting the shard lease state timed out after 4s")
  server.once("exit", (code, sig) => {
    if (tearing !== undefined || signalled !== undefined) return
    say(`not ok: the server exited (${code ?? sig}) while the command ran: the command stopped; the server's last log lines:\n${existsSync(log) ? (serverEvents(readFileSync(log, "utf8").slice(-400_000), 30) || "# | (none)") : "# | (none)"}`)
    leftBehind = true
    void finish(1)
  })
  const t0 = Date.now()
  while (!existsSync(portsFile)) {
    if (signalled !== undefined) return
    if (server.exitCode !== null || server.signalCode !== null) { say(`not ok: the server exited (${server.exitCode ?? server.signalCode}) before it was ready; its log:\n${readFileSync(log, "utf8").slice(-4000)}`); return finish(1) }
    if (Date.now() - t0 > START_BOUND) { say(`not ok: the server was not ready within ${START_BOUND} ms; its log:\n${readFileSync(log, "utf8").slice(-4000)}`); return finish(1) }
    await new Promise((r) => setTimeout(r, 100))
  }
  const ports = JSON.parse(readFileSync(portsFile, "utf8"))
  for (const p of ["routerPort", "customRequestPort", "mcpPort"]) if (!(ports[p] > 0) || [9881, 9006, 9007].includes(ports[p])) { say(`not ok: ${p} ${ports[p]}`); return finish(1) }
  writeFileSync(fragment, JSON.stringify({ manifestVersion: "1.6.0", localServer: { customRequestPort: ports.customRequestPort, mcpPort: ports.mcpPort } }) + "\n")
  say(`server ready in ${Date.now() - t0} ms: API port ${ports.routerPort}, HTTP port ${ports.customRequestPort}, ${dir}`)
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
    SHEM_GOLEM_PROGRESS: progress
  }
  if (flags.has("--deploy") || flags.has("--prebuilt")) {
    const steps = [
      ...(flags.has("--deploy") ? [
        // (Shem copied afresh, under code/shem's lock: package.json's reinstall)
        ["npm", ["run", "--silent", "reinstall"], {}],
        ["golem", ["build", "--force-build", "-Y"], { quiet: true }]] : []),
      ["node", ["scripts/deploy.mjs", "-L"], {}]
    ]
    for (const [cmd, args, opts] of steps) {
      const code = await run(cmd, args, env, opts)
      if (code !== 0) { say(`not ok: ${cmd} ${args.join(" ")} exited ${code}`); return finish(code === 130 ? 130 : 1) }
    }
    say("deployed")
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
