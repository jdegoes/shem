// `shem --provider golem-local` (ticket 57; local.mjs), checked without a Golem server: without the `golem` CLI, exit 3
// saying so; with `--golem-server` not answering, exit 3 saying so; without `--golem-server`, the note that nothing is
// kept, and a throwaway server that does not start (a `golem` of this script's own, whose `server run` fails) exit 3
// saying so. CLI-GL5 starts the launcher in process with stand-ins for the server, the generator and the deploy: what
// it generates (standalone, the server's ports, the module's actors), deploys and how a request reaches the router. The module is the core's test application without its provider (shem/test/cli-app-without-provider.ts,
// built), through scripts/cli-local-app.mjs, so `shem-golem/local` resolves from this package. Run by test.sh; needs
// the core built (`npm run build` in ../shem). CLI-GL4 is `shem check` with golem-local (ticket 74), refused as it cannot start.
// CLI-GL6 (ticket 558): a build is deployed only when the server's current deployment has another version label, as a
// stand-in for Golem reports it; its mutants, always-deploy and never-deploy, are scripts/local-deploy-mutants.mjs's.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { NO_SERVER } from "./env.mjs"
import { make } from "../local.mjs"
import { BUNDLE, LOCAL } from "../generate.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const bin = join(here, "..", "..", "shem", "bin", "shem.mjs")
const app = join(here, "cli-local-app.mjs")
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const shem = (args, path = process.env.PATH ?? "") => new Promise((done) => {
  // (--app before a `--`, after which `shem check`'s command goes)
  const end = args.includes("--") ? args.indexOf("--") : args.length
  const child = spawn(process.execPath, [bin, ...args.slice(0, end), "--app", app, ...args.slice(end)], { cwd: here, env: { PATH: path, GOLEM_BUILTIN_LOCAL_URL: NO_SERVER } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end()
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
// (a `golem` of this script's own: its version, and a `server run` that fails at once)
const tmp = mkdtempSync(join(tmpdir(), "shem-golem-cli-local-"))
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }))
const stubBin = join(tmp, "bin")
mkdirSync(stubBin)
writeFileSync(join(stubBin, "golem"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "golem 1.6.4"; exit 0; fi\necho "stub golem: no server here" >&2\nexit 1\n')
chmodSync(join(stubBin, "golem"), 0o755)
const stubbed = `${stubBin}:/usr/bin:/bin`
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}

await check("CLI-GL1 golem-local without the golem CLI exits 3 saying so", async () => {
  const r = await shem(["call", "fn/greet", "name=G", "--provider", "golem-local", "--golem-server", "http://127.0.0.1:1"], "/usr/bin:/bin")
  assert.deepEqual([r.code, r.out], [3, []])
  assert.match(r.err.join("\n"), /^shem: golem-local did not start: the golem CLI is not installed/)
})
await check("CLI-GL2 golem-local with --golem-server not answering exits 3 saying so", async () => {
  const r = await shem(["call", "fn/greet", "name=G", "--provider", "golem-local", "--golem-server", "http://127.0.0.1:1"])
  assert.deepEqual([r.code, r.out], [3, []])
  assert.match(r.err.join("\n"), /^shem: golem-local did not start: --golem-server http:\/\/127\.0\.0\.1:1 does not answer/)
})
await check("CLI-GL3 golem-local without --golem-server says nothing is kept past the command", async () => {
  const r = await shem(["call", "fn/greet", "name=G", "--provider", "golem-local"], stubbed)
  assert.match(r.err[0] ?? "", /^shem: note: golem-local without --golem-server starts a throwaway Golem server for this command \(tens of seconds\), which keeps nothing past it/)
  // (the stand-in golem's server does not start)
  assert.deepEqual([r.code, r.out], [3, []])
  assert.match(r.err.join("\n"), /^shem: golem-local did not start: the local Golem server did not start \(exit 1\): stub golem: no server here$/m)
})
await check("CLI-GL4 shem check with golem-local that cannot start: exit 3 naming it, the other providers still reported; all leaves it out with a note when its check fails (ticket 74)", async () => {
  const r = await shem(["check", "--providers", "memory,golem-local", "--", "call", "fn/greet", "name=G"], stubbed)
  assert.deepEqual([r.code, r.out], [3, ["agree: memory (exit 0)", '"Hello, G!"']])
  assert.match(r.err.join("\n"), /^shem: golem-local could not start: the local Golem server did not start/m)
  const all = await shem(["check", "--providers", "all", "--", "call", "fn/greet", "name=G"], "/usr/bin:/bin")
  assert.deepEqual([all.code, all.out], [0, ["agree: memory, sqlite (exit 0)", '"Hello, G!"']])
  assert.match(all.err.join("\n"), /^shem: note: --providers all leaves out golem-local: /m)
})
await check("CLI-GL5 golem-local's start (stand-ins for the server, generator and deploy): the component generated standalone with the server's ports and the module's actors, deployed to that server, requests sent to its router at the app's domain, the server stopped with the run, and stopped when the deploy fails; a server given (--golem-server) reused, its HTTP port $SHEM_GOLEM_HTTP's or 9006; one actor's agent restarted on the run's manifest and server (golem agent get, then interrupt and resume or simulate-crash), cut only when it was running (ticket 72, criterion 10)", async () => {
  // (the router: an HTTP server of this script's own, standing in for the Golem server's HTTP API)
  const seen = []
  const router = await new Promise((done) => {
    const s = createServer(async (req, res) => {
      let body = ""
      for await (const c of req) body += c
      seen.push({ method: req.method, url: req.url, host: req.headers.host, body })
      res.writeHead(200, { "content-type": "application/json", "x-from": "router" }).end('"Hello, G!"')
    }).listen(0, "127.0.0.1", () => done(s))
  })
  const port = router.address().port
  const home = join(tmp, "project")
  mkdirSync(home)
  writeFileSync(join(home, "package.json"), JSON.stringify({ name: "@me/My App" }))
  const log = { generated: [], deployed: [], stopped: 0, notes: [], golem: [], agentStatus: "Idle", oplog: [], refuse: undefined }
  const launcher = (deployCode) => make({
    golem: () => ({ status: 0, stdout: "golem 1.6.4\n" }),
    startServer: async () => ({ api: "http://localhost:51234", httpPort: port, localServer: { customRequestPort: port, mcpPort: 51236 }, stop: async () => { log.stopped++ } }),
    generate: async (o) => {
      log.generated.push(o)
      mkdirSync(join(o.project, o.into), { recursive: true })
      writeFileSync(join(o.project, o.into, "golem.yaml"), o.standalone)
      return { dir: join(o.project, o.into), manifest: join(o.project, o.into, "golem.yaml") }
    },
    deploy: async (o) => { log.deployed.push(o); return { code: deployCode, out: deployCode === 0 ? "deployed" : "shem-golem deploy: failed: a reason" } },
    golemAsync: async (args, options) => {
      log.golem.push({ args, cwd: options.cwd, url: options.env.GOLEM_BUILTIN_LOCAL_URL })
      if (log.refuse === args[1]) return { status: 1, stdout: "", stderr: "error: refused\n" }
      // (the agent's oplog as `golem agent oplog --format json` prints it; an interrupt that lands on a running agent
      // records an Interrupted entry, one of an idle agent nothing)
      if (args[1] === "oplog") return { status: 0, stdout: log.oplog.map((entry, i) => JSON.stringify({ $type: "agent.oplog", index: i + 1, entry })).join("\n"), stderr: "" }
      if (args[1] === "interrupt" && log.agentStatus === "Running") log.oplog.push({ type: "Interrupted" })
      if (args[1] === "resume" && log.agentStatus !== "Running") return { status: 1, stdout: "", stderr: "error: agent is not suspended, interrupted, idle, or retrying" }
      return { status: 0, stdout: "", stderr: "" }
    }
  })
  const actors = [{ an: "actor" }]
  const run = await launcher(0).start({ module: join(home, "app.js"), home, note: (l) => log.notes.push(l), actors })
  const g = log.generated[0]
  assert.deepEqual([g.project, g.module, g.into, g.component, g.actors], [home, join(home, "app.js"), LOCAL, "my-app-local:main", actors], "generated into .shem/local/golem for the app <name>-local, with the actors")
  assert.match(g.standalone, /^manifestVersion: 1\.6\.0$/m, "a standalone manifest")
  assert.match(g.standalone, /^app: my-app-local$/m)
  assert.match(g.standalone, /^ {4}dir: \.$/m, "its component in its own folder")
  assert.match(g.standalone, new RegExp(`^localServer:\n {2}customRequestPort: ${port}\n {2}mcpPort: 51236$`, "m"), "the server's ports")
  assert.ok(!/Written once by shem deploy golem/.test(g.standalone), "not the deploy's header")
  assert.deepEqual(log.deployed, [{ cwd: join(home, LOCAL), manifest: join(home, LOCAL, "golem.yaml"), api: "http://localhost:51234" }], "deployed to that server")
  assert.ok(log.notes[0].startsWith("golem-local without --golem-server starts a throwaway Golem server") && /^golem-local deployed my-app-local:main at shem-local-[0-9a-f]{16} to http:\/\/localhost:51234 in \d+\.\d s \(a new server\)$/.test(log.notes[1]), JSON.stringify(log.notes))
  const r = await run.handle(new Request("http://shem/fn/greet?x=1", { method: "POST", body: '{"name":"G"}', headers: { "content-type": "application/json" } }))
  assert.deepEqual([r.status, r.headers.get("x-from"), await r.text()], [200, "router", '"Hello, G!"'])
  assert.deepEqual(seen, [{ method: "POST", url: "/shem/fn/greet?x=1", host: `my-app-local.localhost:${port}`, body: '{"name":"G"}' }], "the router at /shem, at the app's domain")
  // (ticket 72, criterion 10: one actor's agent restarted on the server; `cut` from its oplog after the command, from
  // the index read before it, decision 708: an interrupt of an idle agent records nothing, so nothing was cut)
  const where = ["-A", join(home, LOCAL, "golem.yaml"), "-L"]
  const agent = 'ShemCounter("k")'
  log.oplog = [{ type: "Create" }, { type: "Interrupted" }]
  assert.deepEqual(await run.restartActor({ agent, crash: false }), { cut: false }, "idle: nothing cut (an earlier interruption is not this restart's), a refused resume of it no failure")
  assert.deepEqual(log.golem, [["oplog", "--format", "json"], ["interrupt"], ["resume"], ["oplog", "--format", "json"]].map(([verb, ...rest]) =>
    ({ args: ["agent", verb, ...where, agent, ...rest], cwd: join(home, LOCAL), url: "http://localhost:51234" })), "golem agent oplog, interrupt, resume, oplog on the run's manifest and server")
  log.golem.length = 0
  log.agentStatus = "Running"
  assert.deepEqual(await run.restartActor({ agent, crash: false }), { cut: true }, "running: a turn cut, as its oplog records")
  log.golem.length = 0
  assert.deepEqual(await run.restartActor({ agent, crash: true }), { cut: null }, "--crash: null, Golem records no simulated crash")
  assert.deepEqual(log.golem.map((g) => g.args[1]), ["simulate-crash"], "--crash: a simulated crash only")
  log.refuse = "interrupt"
  await assert.rejects(run.restartActor({ agent, crash: false }), /^Error: golem agent interrupt ShemCounter\("k"\) failed: error: refused$/)
  log.refuse = "oplog"
  await assert.rejects(run.restartActor({ agent, crash: false }), /^Error: golem agent oplog ShemCounter\("k"\) \(before the restart\) failed: error: refused$/)
  assert.equal(run.store, null, "a throwaway server keeps nothing")
  await run.stop()
  assert.equal(log.stopped, 1, "the server stopped with the run")
  await assert.rejects(launcher(1).start({ module: join(home, "app.js"), home, note: () => {}, actors }), /^Error: the application's Golem component was not deployed \(exit 1\): shem-golem deploy: failed: a reason$/)
  assert.equal(log.stopped, 2, "the server stopped when the deploy fails")
  // (a server given: reused, nothing started or stopped, its HTTP API at Golem's default port, its URL the store)
  const givenWith = (env) => make({ golem: () => ({ status: 0, stdout: "golem 1.6.4" }), reach: async () => ({}), startServer: async () => { throw new Error("started one") },
    generate: async (o) => { log.generated.push(o); writeFileSync(join(o.project, "given.yaml"), o.standalone); return { dir: o.project, manifest: join(o.project, "given.yaml") } },
    deployed: async () => ({ version: undefined }), deploy: async () => ({ code: 0, out: "" }), fetch: async (url) => new Response(url), env })
  const given = givenWith({})
  const reused = await given.start({ module: join(home, "app.js"), home, golemServer: "http://localhost:9881/", note: () => {}, actors })
  assert.ok(!/localServer/.test(log.generated.at(-1).standalone), "no ports for a server given")
  assert.deepEqual([reused.store, await (await reused.handle(new Request("http://shem/c/k/m"))).text()], ["http://localhost:9881/", "http://my-app-local.localhost:9006/shem/c/k/m"])
  await reused.stop()
  assert.equal(log.stopped, 2, "a server given is not stopped")
  // (its HTTP API on another port, $SHEM_GOLEM_HTTP's: the component's domain and the requests on that port)
  const ported = await givenWith({ SHEM_GOLEM_HTTP: "http://shem.localhost:41999" }).start({ module: join(home, "app.js"), home, golemServer: "http://localhost:9881", note: () => {}, actors })
  assert.match(log.generated.at(-1).standalone, /^localServer:\n {2}customRequestPort: 41999$/m)
  assert.equal(await (await ported.handle(new Request("http://shem/c/k/m"))).text(), "http://my-app-local.localhost:41999/shem/c/k/m")
  router.close()
})
await check("CLI-GL6 golem-local deploys a build only when the server's current deployment, as Golem reports it, has another version label: none there, another, or one not read deploy it, and so does a throwaway server; the same label deploys nothing (ticket 558)", async () => {
  // (a stand-in Golem: its current deployment's label, `there`, is the one the deployed manifest carries, as Golem's
  // `deploymentVersion` is; the generator writes the files a build is hashed from, the bundle given)
  const home = join(tmp, "project-558")
  const dir = join(home, LOCAL), manifest = join(dir, "golem.yaml")
  mkdirSync(home)
  writeFileSync(join(home, "package.json"), JSON.stringify({ name: "six" }))
  let bundle = "the first build", there, deploys = 0
  const reads = [], notes = []
  const labelIn = (text) => /^version: "([^"]+)"$/m.exec(text)?.[1]
  const launcher = make({
    golem: () => ({ status: 0, stdout: "golem 1.6.4" }), reach: async () => ({}),
    startServer: async () => ({ api: "http://localhost:51240", httpPort: 9006, stop: async () => {} }),
    generate: async (o) => {
      mkdirSync(join(dir, "src"), { recursive: true })
      writeFileSync(manifest, o.standalone)
      writeFileSync(join(dir, "package.json"), "{}\n")
      writeFileSync(join(dir, "src", BUNDLE), bundle)
      return { dir, manifest }
    },
    deployed: async (o) => { reads.push(o); return there },
    deploy: async (o) => { deploys++; there = { version: labelIn(readFileSync(o.manifest, "utf8")) }; return { code: 0, out: "" } },
    fetch: async (url) => new Response(url)
  })
  /** One command's start on the server given (none: a throwaway one): how many deploys it made, and its notes. */
  const start = async (golemServer) => {
    notes.length = 0
    const before = deploys
    const run = await launcher.start({ module: join(home, "app.js"), home, golemServer, note: (l) => notes.push(l), actors: [] })
    await run.stop()
    return deploys - before
  }
  const given = "http://localhost:9881"
  const deployedNote = (why) => new RegExp(`^golem-local deployed six-local:main at shem-local-[0-9a-f]{16} to ${given.replace(/[/.]/g, "\\$&")} in \\d+\\.\\d s \\(${why}\\)$`)
  there = { version: undefined }
  assert.equal(await start(given), 1, "a build the server does not run (none of it deployed there) was not deployed")
  const first = labelIn(readFileSync(manifest, "utf8"))
  assert.match(first ?? "", /^shem-local-[0-9a-f]{16}$/, "the manifest deployed carries the build's revision as its version label")
  assert.match(notes.join("\n"), deployedNote("none of it deployed there"))
  assert.deepEqual(reads, [{ cwd: dir, manifest, api: given }], "the label read from that server, on the application's manifest")
  assert.equal(await start(given), 0, "an unchanged build the server already runs was deployed again")
  assert.deepEqual(notes, [`golem-local: ${given} already runs six-local:main at this revision (${first}), so it is not deployed again`])
  assert.equal(labelIn(readFileSync(manifest, "utf8")), first, "the same build, the same label")
  bundle = "a changed build"
  assert.equal(await start(given), 1, "a changed build was not deployed")
  const second = labelIn(readFileSync(manifest, "utf8"))
  assert.notEqual(second, first, "a changed build, another label")
  assert.match(notes.join("\n"), deployedNote(`the server ran ${first}`))
  assert.equal(await start(given), 0, "the changed build, once deployed, was deployed again")
  there = { error: "GET envs/E: 500 down" }
  assert.equal(await start(given), 1, "a build whose label there could not be read was not deployed")
  assert.match(notes.join("\n"), deployedNote("its revision there could not be read: GET envs/E: 500 down"))
  // (a throwaway server: nothing deployed on it, nothing read)
  reads.length = 0
  assert.equal(await start(undefined), 1, "a build on a throwaway server was not deployed")
  assert.deepEqual(reads, [], "nothing read from a new server")
  assert.match(notes.at(-1), /\(a new server\)$/)
})
process.exit(failed ? 1 : 0)
