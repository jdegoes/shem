// `shem --provider golem-local` (ticket 57): the launcher the `shem` command finds as `shem-golem/local` (its
// `LocalProvider`, `shem/cli`). It runs the application module on a local Golem server:
//
//   1. checks: the `golem` CLI runs; with `--golem-server <url>`, that server answers (else exit 3, saying which);
//   2. the server: the one `--golem-server` names (its HTTP API on Golem's default port, 9006, or the port of
//      `$SHEM_GOLEM_HTTP`, the HTTP API's base as shem-golem's scripts name it; state kept there), or a
//      throwaway one started for the command (`golem server run` on free ports in a temporary folder, as
//      scripts/golem-server.mjs starts one), which keeps nothing past it: said in a note;
//   3. the component: generated from the module by ticket 76's generator (`generate`, ./generate.mjs) into the
//      project's .shem/local/golem/, standalone (its own golem.yaml, apart from `shem deploy golem`'s: the app
//      `<name>-local`, its permission cards from the module's actors, the server's ports);
//   4. the deploy: through `deployLocal`, the one seam to Shem's Golem deploy (shem-golem's deploy library,
//      ./deploy.mjs, in process: it holds traffic until the new revision has loaded and moves Shem's agents), made
//      only when the server does not already run this build (ticket 558): the generated application's hash
//      (`revisionOf`) is its deployment's version label (`version:` in its golem.yaml), and the label of the
//      server's current deployment, read from Golem (`deployedLocal`: its REST API's `deploymentVersion`), is
//      compared with it. The same label: no deploy, said in a note. Another, none, a throwaway server, or a label that
//      cannot be read: deployed, the note saying which;
//   5. requests: each sent to the router (`ShemHttp`, at /shem) on the server's HTTP API, at the app's domain.
//
// `restartActor` (`shem restart <actor> <key>` behind `serve`, ticket 72) restarts one actor's agent on that server:
// `golem agent interrupt` then `resume`, or `simulate-crash`; `cut` is whether the agent's oplog records an
// interruption after the command (decision 708: Golem drops an interrupt of an idle agent and records nothing), null for
// a simulated crash, which Golem records nowhere on the agent (G70).
// `stop` stops a throwaway server and removes its folder. `check` (for `shem doctor` and `shem check --providers all`)
// does step 1 only.
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { currentVersion, deploy as golemDeploy } from "./deploy.mjs"
import { appNameOf, BUNDLE, componentOf, golemYaml, LOCAL, generate } from "./generate.mjs"
import { interruptedAfter, lastOplogIndex, oplogDocuments } from "shem/internal/history"

/** How long a throwaway server has to write its ports (Golem's start, its first time on a machine included). */
const SERVER_BOUND = 180_000
/** Where a server given with --golem-server serves its HTTP API: the port of `$SHEM_GOLEM_HTTP` when set, else Golem's
 *  default, 9006. */
const httpPortOf = (env) => { try { return Number(new URL(env.SHEM_GOLEM_HTTP).port) || 9006 } catch { return 9006 } }

/** The last lines of a text, for an error. */
const tail = (text, n = 12) => String(text ?? "").split("\n").filter((l) => l.trim() !== "").slice(-n).join("\n")

/** A throwaway local Golem server: started in a temporary folder on free ports; its API's URL, HTTP port and stop. */
const startServer = async () => {
  const dir = mkdtempSync(join(tmpdir(), "shem-golem-local-"))
  const ports = join(dir, "ports.json")
  // (run from its own folder, so that no golem.yaml's `localServer` is read; a process group of its own, stopped whole)
  const server = spawn("golem", ["server", "run", "--data-dir", join(dir, "data"), "--router-port", "0", "--custom-request-port", "0",
    "--mcp-port", "0", "--ports-file", ports, "--clean", "-Y"], { cwd: dir, stdio: ["ignore", "ignore", "pipe"], detached: true })
  let said = ""
  server.stderr.on("data", (b) => { said = (said + b).slice(-20_000) })
  // (on "close", once its stderr is read to its end, said with a failure to start, ticket 303: the server leads its
  // group, killed whole at its exit, below, so no process of it is left holding the pipe and its close comes at once)
  const ended = new Promise((done) => server.once("close", (code, signal) => done(code ?? signal)))
  let exited
  void ended.then((e) => { exited = e })
  const kill = (signal) => { try { process.kill(-server.pid, signal) } catch { /* (gone) */ } }
  // (its group killed at its exit: what it left running goes with it, so its close comes; nothing is judged here)
  server.once("exit", () => kill("SIGKILL"))
  // (the command killed: the server with it)
  const onExit = () => kill("SIGKILL")
  process.once("exit", onExit)
  const stop = async () => {
    process.off("exit", onExit)
    if (exited === undefined) {
      kill("SIGTERM")
      const bound = new Promise((done) => setTimeout(() => done("bound"), 5_000).unref())
      if (await Promise.race([ended, bound]) === "bound") { kill("SIGKILL"); await ended }
    }
    rmSync(dir, { recursive: true, force: true })
  }
  for (const t0 = Date.now(); !existsSync(ports); await new Promise((r) => setTimeout(r, 100))) {
    if (exited !== undefined) { await stop(); throw new Error(`the local Golem server did not start (exit ${exited}): ${tail(said, 3) || "no output"}`) }
    if (Date.now() - t0 > SERVER_BOUND) { await stop(); throw new Error(`the local Golem server did not start within ${SERVER_BOUND / 1000} s: ${tail(said, 3) || "no output"}`) }
  }
  const p = JSON.parse(readFileSync(ports, "utf8"))
  return { api: `http://localhost:${p.routerPort}`, httpPort: p.customRequestPort, localServer: { customRequestPort: p.customRequestPort, mcpPort: p.mcpPort }, stop }
}

/** The seam to Shem's Golem deploy: the generated application (`manifest`, in `cwd`) deployed to the server at `api`
 *  by shem-golem's deploy library (./deploy.mjs), its lines kept (the last 40,000 characters) for an error:
 *  `{ code, out }`. */
export const deployLocal = async ({ cwd, manifest, api }) => {
  let out = ""
  const keep = (line) => { out = `${out}${line}\n`.slice(-40_000) }
  try {
    const r = await golemDeploy({ args: ["-A", manifest, "-L"], cwd, out: keep, err: keep, golemOutput: keep,
      env: { ...process.env, GOLEM_BUILTIN_LOCAL_URL: api, SHEM_GOLEM_API_URL: api, SHEM_GOLEM_AGENT_API_URL: api } })
    return { code: r.code, out }
  } catch (e) { return { code: -1, out: `${out}${String(e?.message ?? e)}` } }
}

/** This package's sources, which every generated component's tsconfig includes and its entry imports (generate.mjs). */
const OWN_SRC = join(dirname(fileURLToPath(import.meta.url)), "src")
/** The files of the generated application (in `dir`) that make what Golem builds: what `generate` writes (its
 *  golem.yaml before its version line, the cards, package.json with the SDK's version, tsconfig.json, the entry and
 *  the module's bundle) and this package's sources it includes. Golem's own files there (its agent guides, what its
 *  build writes, node_modules) are not read: they are not the build's input, and Golem writes them after a hash. */
const builtFrom = (dir) => [
  ...["golem.yaml", "cards.yaml", "package.json", "tsconfig.json", join("src", "main.ts"), join("src", BUNDLE)].map((f) => [f, join(dir, f)]),
  ...readdirSync(OWN_SRC).filter((f) => f.endsWith(".ts")).sort().map((f) => [`shem-golem/src/${f}`, join(OWN_SRC, f)])
]
/** The revision of the generated application in `dir` (ticket 558): a hash of the files it is built from (each
 *  named, a file not there named as absent), as the version label `shem-local-<16 hex digits>`. */
export const revisionOf = (dir) => {
  const h = createHash("sha256")
  for (const [name, file] of builtFrom(dir)) {
    h.update(`${name}\0`)
    h.update(existsSync(file) ? readFileSync(file) : "(absent)")
    h.update("\0")
  }
  return `shem-local-${h.digest("hex").slice(0, 16)}`
}

/** The version label of the current deployment of the generated application (`manifest`, in `cwd`) on the server at
 *  `api`, as Golem reports it (deploy.mjs's `currentVersion`): `{ version }`, `version` undefined when the server
 *  has none of the application deployed, or `{ error }` when it cannot be read. */
export const deployedLocal = async ({ cwd, manifest, api }) => {
  try {
    const r = await currentVersion({ args: ["-A", manifest, "-L"], cwd, env: { ...process.env, GOLEM_BUILTIN_LOCAL_URL: api, SHEM_GOLEM_API_URL: api } })
    return { version: r.version }
  } catch (e) {
    // (no component of the application on that server: nothing deployed, not a failure to read)
    if (e?.kind === "none") return { version: undefined }
    return { error: String(e?.message ?? e) }
  }
}

/** A `golem` command run to its end, not blocking the process (the version serves requests meanwhile). */
const golemAsync = (args, options) => new Promise((done) => {
  const child = spawn("golem", args, { ...options, stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 })
  let stdout = "", stderr = ""
  child.stdout.on("data", (d) => { stdout += d })
  child.stderr.on("data", (d) => { stderr += d })
  child.on("error", (e) => done({ status: 1, stdout, stderr: String(e?.message ?? e) }))
  child.on("close", (status) => done({ status: status ?? 1, stdout, stderr }))
})

/** The launcher, with how it runs `golem`, reaches a server, starts one, generates, deploys and sends a request (a
 *  test gives its own). */
export const make = (io = {}) => {
  const golem = io.golem ?? ((args) => spawnSync("golem", args, { encoding: "utf8", timeout: 30_000 }))
  const reach = io.reach ?? ((url) => fetch(url, { signal: AbortSignal.timeout(5_000) }))
  const server = io.startServer ?? startServer
  const gen = io.generate ?? generate
  const deploy = io.deploy ?? deployLocal
  const deployed = io.deployed ?? deployedLocal
  const send = io.fetch ?? fetch
  const env = io.env ?? process.env
  const golemRun = io.golemAsync ?? golemAsync
  const checked = async ({ golemServer }) => {
    const version = golem(["--version"])
    if (version.error !== undefined || version.status !== 0)
      throw new Error(version.error?.code === "ENOENT" ? "the golem CLI is not installed (golem-local deploys the application to a local Golem server with it: https://learn.golem.cloud)"
        : `the golem CLI does not run: ${String(version.error?.message ?? version.stderr ?? "").split("\n")[0]}`)
    if (golemServer !== undefined) {
      try { await reach(`${golemServer.replace(/\/+$/, "")}/healthcheck`) }
      catch (e) { throw new Error(`--golem-server ${golemServer} does not answer: ${String(e?.cause?.code ?? e?.message ?? e)}`) }
    }
    return String(version.stdout ?? "").trim()
  }
  const start = async ({ module, home, golemServer, note, actors = [] }) => {
    await checked({ golemServer })
    if (golemServer === undefined)
      note("golem-local without --golem-server starts a throwaway Golem server for this command (tens of seconds), which keeps nothing past it: give --golem-server <url> to reuse a running one, and keep its state")
    let name
    try { name = JSON.parse(readFileSync(join(home, "package.json"), "utf8")).name } catch { name = undefined }
    const app = `${appNameOf(name)}-local`
    const running = golemServer !== undefined
      ? { api: golemServer.replace(/\/+$/, ""), httpPort: httpPortOf(env), ...(httpPortOf(env) === 9006 ? {} : { localServer: { customRequestPort: httpPortOf(env) } }), stop: async () => {} }
      : await server()
    let made
    try {
      const standalone = golemYaml(app, { dir: ".", ...(running.localServer === undefined ? {} : { localServer: running.localServer }) }).replace(/^(#.*\n)+\n?/, "")
      made = await gen({ project: home, module, actors, component: componentOf(app), into: LOCAL, standalone })
      // (ticket 558: this build's revision, its deployment's version label, against the label of the server's current
      // deployment as Golem reports it; a throwaway server has none)
      const revision = revisionOf(made.dir)
      appendFileSync(made.manifest, `\n# (this build's revision: shem's golem-local deploys it only when the server's current deployment has another)\nversion: ${JSON.stringify(revision)}\n`)
      const there = golemServer === undefined ? { fresh: true } : await deployed({ cwd: made.dir, manifest: made.manifest, api: running.api })
      if (there.version === revision) note(`golem-local: ${running.api} already runs ${componentOf(app)} at this revision (${revision}), so it is not deployed again`)
      else {
        const why = there.fresh ? "a new server" : there.error !== undefined ? `its revision there could not be read: ${there.error}`
          : there.version === undefined ? "none of it deployed there" : `the server ran ${there.version}`
        const t0 = Date.now()
        const r = await deploy({ cwd: made.dir, manifest: made.manifest, api: running.api })
        if (r.code !== 0) throw new Error(`the application's Golem component was not deployed (exit ${r.code}): ${tail(r.out, 1)}`)
        note(`golem-local deployed ${componentOf(app)} at ${revision} to ${running.api} in ${((Date.now() - t0) / 1000).toFixed(1)} s (${why})`)
      }
    } catch (e) {
      await running.stop()
      throw e
    }
    const base = `http://${app}.localhost:${running.httpPort}/shem`
    return {
      store: golemServer ?? null,
      handle: async (request) => {
        const url = new URL(request.url)
        const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer()
        const r = await send(`${base}${url.pathname}${url.search}`, { method: request.method, headers: [...request.headers], body, signal: request.signal })
        // (fetch has decoded the body: its encoding and length are not this response's)
        const headers = [...r.headers].filter(([k]) => k !== "content-encoding" && k !== "content-length")
        return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
      },
      // (one actor's agent restarted on this server: `cut` from what its oplog records after the command, from the
      // index read before it, never a status read before it; null for a simulated crash, decision 708)
      restartActor: async ({ agent, crash }) => {
        const options = { cwd: made.dir, env: { ...process.env, GOLEM_BUILTIN_LOCAL_URL: running.api } }
        const where = ["-A", made.manifest, "-L"]
        const oplog = async (when) => {
          const r = await golemRun(["agent", "oplog", ...where, agent, "--format", "json"], options)
          if (r.status !== 0) throw new Error(`golem agent oplog ${agent} (${when}) failed: ${tail(`${r.stdout}${r.stderr}`, 1)}`)
          return oplogDocuments(r.stdout)
        }
        const before = crash ? 0 : lastOplogIndex(await oplog("before the restart"))
        const commands = crash ? [["agent", "simulate-crash", ...where, agent]] : [["agent", "interrupt", ...where, agent], ["agent", "resume", ...where, agent]]
        for (const c of commands) {
          const r = await golemRun(c, options)
          const text = `${r.stdout}${r.stderr}`
          // (a resume of an agent Golem already resumed, or never interrupted, as an idle one: nothing to resume)
          if (r.status !== 0 && !(c[1] === "resume" && /is not suspended, interrupted, idle, or retrying/.test(text)))
            throw new Error(`golem ${c.slice(0, 2).join(" ")} ${agent} failed: ${tail(text, 1)}`)
        }
        return { cut: crash ? null : interruptedAfter(await oplog("after the restart"), before) }
      },
      stop: () => running.stop()
    }
  }
  // (shem doctor, shem check --providers all: what a start needs, found without starting anything)
  const check = async ({ golemServer }) => {
    const version = await checked({ golemServer })
    return golemServer !== undefined ? `${version}; ${golemServer} answers` : `${version}; a throwaway local server would be started`
  }
  return { start, check }
}
/** The launcher `shem --provider golem-local` uses. */
export const launcher = make()
