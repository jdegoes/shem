// Run a command against a fresh, throwaway Golem server of its own (`npm test` and `npm run properties` run through
// this): `node scripts/golem-server.mjs [--deploy] [--ordering] -- <command> [args...]`.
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
//
// --deploy first refreshes the Shem copy, builds and deploys this app (scripts/deploy.mjs); --ordering makes and deploys
// the ordering copy in the run's directory (scripts/ordering-copy.mjs) and sets SHEM_GOLEM_ORDERING_APP to its golem.yaml.
//
// At the end, whatever happens (the command's failure, a failed start or deploy, SIGINT, SIGTERM or SIGHUP), the
// command's process group is stopped (SIGTERM, then SIGKILL after STOP_BOUND), then the server's (SIGTERM, then
// SIGKILL after SERVER_STOP_BOUND), and only once the server has exited is its directory deleted. The exit code is the command's, or 1 if the server could not be
// started, the deploy failed, or anything was left behind (the server still listening, its directory still there).
// SHEM_GOLEM_KEEP_LOG=<file> keeps a copy of the server's log there first. SIGKILL of this script cannot be handled:
// then the server (its own process group) and its directory are left, and the next run says so (`stale`).
import { spawn, execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const D = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const ROOT = "/private/tmp"
const PREFIX = "shem-golem-server-"
/** How long the server may take to start (measured: 7 s to 9 s on a fresh data directory, building its databases), the
 *  command to stop after SIGTERM before SIGKILL, and the server: after a test run Golem stops each running agent
 *  first, and took over 30 s (2026-12-13); its data is thrown away, so nothing is lost when it is killed instead. */
const START_BOUND = 120_000, STOP_BOUND = 30_000, SERVER_STOP_BOUND = 5_000
const say = (s) => console.log(`# golem-server: ${s}`)

const argv = process.argv.slice(2)
const dash = argv.indexOf("--")
const flags = new Set(dash < 0 ? argv : argv.slice(0, dash))
const command = dash < 0 ? [] : argv.slice(dash + 1)
if (command.length === 0) { console.error("usage: golem-server.mjs [--deploy] [--ordering] -- <command> [args...]"); process.exit(2) }

// (servers a run killed by SIGKILL left: said, not touched; one this script would never start again is not its own)
for (const name of readdirSync(ROOT)) {
  if (!name.startsWith(PREFIX)) continue
  const pidFile = join(ROOT, name, "server.pid")
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : NaN
  let alive = false
  try { if (Number.isInteger(pid)) { process.kill(pid, 0); alive = true } } catch {}
  say(`stale: ${join(ROOT, name)} is left from an earlier run${alive ? `, its server (pid ${pid}) still running` : ""}`)
}

const fragment = join(D, "golem-server-ports.yaml")
if (existsSync(fragment)) { say(`not ok: ${fragment} is there: another run is using this app (or one was killed); not started`); process.exit(1) }
const dir = mkdtempSync(join(ROOT, PREFIX))
const data = join(dir, "data"), portsFile = join(dir, "ports.json"), log = join(dir, "server.log")
let server, child, signalled, leftBehind = false
const exited = (p) => new Promise((done) => { if (p.exitCode !== null || p.signalCode !== null) done(); else p.once("exit", () => done()) })
/** Stops a process group: SIGTERM, then SIGKILL after `bound`; resolves once its leader has exited. */
const stop = async (p, what, bound) => {
  if (p === undefined || p.exitCode !== null || p.signalCode !== null) return
  try { process.kill(-p.pid, "SIGTERM") } catch {}
  const timer = new Promise((done) => setTimeout(() => done("bound"), bound).unref())
  if (await Promise.race([exited(p), timer]) === "bound") {
    say(`${what} had not stopped ${bound} ms after SIGTERM: SIGKILL`)
    try { process.kill(-p.pid, "SIGKILL") } catch {}
    await exited(p)
  }
}
const teardown = async () => {
  await stop(child, "the command", STOP_BOUND)
  await stop(server, "the server", SERVER_STOP_BOUND)
  if (server !== undefined) {
    const port = existsSync(portsFile) ? JSON.parse(readFileSync(portsFile, "utf8")).routerPort : undefined
    let listening = ""
    if (port !== undefined) try { listening = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim() } catch {}
    if (listening !== "") { say(`not ok: port ${port} still listened on by ${listening} after the server stopped`); leftBehind = true }
  }
  rmSync(fragment, { force: true })
  const keep = process.env.SHEM_GOLEM_KEEP_LOG
  if (keep !== undefined && existsSync(log)) { copyFileSync(log, keep); say(`server log kept: ${keep}`) }
  // (absolute: dir is ROOT/PREFIX<random>, made above)
  if (dir.startsWith(`${ROOT}/${PREFIX}`)) rmSync(dir, { recursive: true, force: true })
  if (existsSync(dir)) { say(`not ok: ${dir} still there`); leftBehind = true }
}
let tearing
const finish = async (code) => {
  tearing ??= teardown()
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
  child = spawn(cmd, args, { cwd: D, env, stdio: opts.quiet ? ["ignore", "ignore", "inherit"] : "inherit", detached: true })
  child.once("error", (e) => { say(`${cmd}: ${e.message}`); done(1) })
  child.once("exit", (code, sig) => done(code ?? (sig === null ? 1 : 128)))
})

const main = async () => {
  writeFileSync(log, "")
  const out = openSync(log, "a")
  // (run from the server's own directory, so that no golem.yaml's `localServer` is read)
  // (--memory=<size>: the executor's memory for admitting agents, `--system-memory-override`, made small to make agents
  // wait for room to run, as on a loaded server)
  const memory = [...flags].find((f) => f.startsWith("--memory="))?.slice(9)
  server = spawn("golem", ["-vvv", "server", "run", "--data-dir", data, "--router-port", "0", "--custom-request-port", "0",
    "--mcp-port", "0", "--ports-file", portsFile, "--clean", "-Y", ...(memory ? ["--system-memory-override", memory] : [])],
    { cwd: dir, stdio: ["ignore", out, out], detached: true })
  writeFileSync(join(dir, "server.pid"), String(server.pid))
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
  const env = {
    ...process.env,
    GOLEM_BUILTIN_LOCAL_URL: `http://127.0.0.1:${ports.routerPort}`,
    SHEM_GOLEM_API_URL: `http://localhost:${ports.routerPort}`,
    SHEM_GOLEM_AGENT_API_URL: `http://localhost:${ports.routerPort}`,
    SHEM_GOLEM_HTTP: `http://shem.localhost:${ports.customRequestPort}`,
    SHEM_GOLEM_DATA: data,
    SHEM_GOLEM_SERVER_LOG: log
  }
  if (flags.has("--deploy")) {
    const steps = [
      ["npm", ["install", "--silent", "--no-audit", "--no-fund"], { refresh: true }],
      ["golem", ["build", "--force-build", "-Y"], { quiet: true }],
      ["node", ["scripts/deploy.mjs", "-L"], {}]
    ]
    for (const [cmd, args, opts] of steps) {
      // (Shem is copied at install time: the copy refreshed first, as test.sh does)
      if (opts.refresh) rmSync(join(D, "node_modules", "shem"), { recursive: true, force: true })
      const code = await run(cmd, args, env, opts)
      if (code !== 0) { say(`not ok: ${cmd} ${args.join(" ")} exited ${code}`); return finish(code === 130 ? 130 : 1) }
    }
    say("deployed")
  }
  if (flags.has("--ordering")) {
    const copy = join(dir, "ordering")
    const code = await run("node", ["scripts/ordering-copy.mjs", copy], env)
    if (code !== 0) { say(`not ok: the ordering copy's deploy exited ${code}`); return finish(code === 130 ? 130 : 1) }
    env.SHEM_GOLEM_ORDERING_APP = join(copy, "golem.yaml")
  }
  const code = await run(command[0], command.slice(1), env)
  return finish(code)
}
main().catch((e) => { say(`not ok: ${e?.stack ?? e}`); void finish(1) })
