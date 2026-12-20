// `shem deploy golem` of a generated component against a throwaway Golem server (ticket 76, criteria 1 and 2): an
// application written by `shem init agents --provider golem` (no golem.yaml, the module without its provider) deployed
// with `shem deploy golem -L --yes --json`, which writes golem.yaml once and generates .shem/deploy/golem/, then called
// with `shem call --url`; a method changed, deployed again, golem.yaml byte for byte the same and the actor made by the
// first deploy answering with the new code. The command's own part is code/shem/test/cli-deploy-golem.ts (GD10);
// the generation without a server is scripts/cli-init.mjs (CLI-INIT-GL2, GL3).
//
//   CLI-DG1  the first deploy exits 0, writes golem.yaml, prints one object (provider golem, environment local, the
//            router's URL), and `shem call --url` answers for the actor and the function (criterion 1).
//   CLI-DG2  a second deploy after a method change leaves golem.yaml unchanged, moves the actor (agents.moved at least
//            1, none failed), and the actor answers with the new code, its state kept (criterion 2).
//   CLI-DG3  `shem deployments golem -L` lists both deployments, newest first, the newest current; `--json` is valid
//            against its schema, each with its components' revisions (ticket 77, criterion 1).
//   CLI-DG4  a third deploy, its implementations' Layer failing as the component initializes, exits 3 saying the
//            application did not start and why, without waiting for a load that cannot come; the deployment before it
//            still serves (criterion 9).
//   CLI-DG5  `shem rollback golem` (ticket 77, criteria 2 to 4; ticket 76, criterion 13). Code A (a counter counting by 1
//            and a ticker, a user timer every 1500 ms) is deployed, an actor X made and a ticker started; code B (the
//            counter counting by 100, its state Schema a struct, so A cannot read a state B writes) is deployed, and an
//            actor Y made on it. `--dry-run` changes nothing; `rollback golem -L --yes --json` makes A's deployment
//            current, moves the agents back, names Y in agents.undecodable and on stderr and exits 1; X answers with
//            A's code, Y answers Unavailable, and the ticker's timer still rings.
//
// The router's URL is the one golem.yaml gives (`agents.localhost:9006/shem`, Golem's domain for it); the throwaway
// server listens on a port of its own (SHEM_GOLEM_HTTP's), which the written golem.yaml does not name, so the calls go
// through a proxy of this script's own that stands in for port 9006: it forwards to that port with the printed URL's
// Host.
// Run by test.sh's deploy part, after cli-deploy. Needs the core built (`npm run build` in ../shem) and the environment
// scripts/golem-server.mjs sets:
//   node scripts/golem-server.mjs -- node scripts/cli-deploy-generated.mjs
// Prints `ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runWithChildren } from "../../shem/dist/test/children.js"
import { outputSchema } from "../../shem/dist/src/shem/cli/outputs.js"
import { assertOutput } from "../../shem/dist/test/properties/output-check.js"
import { need } from "./env.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const core = join(root, "..", "shem", "bin", "shem.mjs")
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const tmp = mkdtempSync(join(tmpdir(), "shem-golem-deploy-generated-"))
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }))
const app = join(tmp, "agents")
const its = join(app, "node_modules", "shem", "bin", "shem.mjs")
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")

runWithChildren(async (spawn) => {
  const run = (command, args, cwd = app) => new Promise((done) => {
    const child = spawn(command, args, { cwd, env: process.env })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.stdin.end()
    child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
  })
  const npm = async (...args) => {
    const r = await run("npm", [...args, "--no-audit", "--no-fund"])
    assert.equal(r.code, 0, `npm ${args.join(" ")}: exit ${r.code}\n${r.err.join("\n")}`)
  }
  const shem = (...args) => run(process.execPath, [its, ...args])
  const deploy = async (what) => {
    const r = await shem("deploy", "golem", "-L", "--yes", "--json")
    assert.equal(r.code, 0, `${what}: exit ${r.code}\n${r.err.slice(-30).join("\n")}`)
    assert.equal(r.out.length, 1, `${what}: one line on stdout: ${JSON.stringify(r.out)}`)
    return { ...r, report: JSON.parse(r.out[0]) }
  }

  assert.equal((await run(process.execPath, [core, "init", "agents", "--provider", "golem"], tmp)).code, 0, "init")
  await npm("install", "--prefer-offline")
  await npm("run", "build")

  // ---- CLI-DG1
  const first = await deploy("the first deploy")
  const yaml = readFileSync(join(app, "golem.yaml"), "utf8")
  assert.match(yaml, /^app: agents$/m, "golem.yaml written for the app")
  assert.deepEqual([first.report.provider, first.report.environment, first.report.url], ["golem", "local", "http://agents.localhost:9006/shem"], "the report")
  const printed = new URL(first.report.url), target = new URL(http)
  const proxy = await new Promise((done) => {
    const p = createServer((req, res) => {
      const out = request({ host: "127.0.0.1", port: target.port, method: req.method, path: req.url, headers: { ...req.headers, host: printed.host } }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res) })
      out.on("error", (e) => res.writeHead(502).end(String(e)))
      req.pipe(out)
    }).listen(0, "127.0.0.1", () => done(p))
  })
  process.on("exit", () => proxy.close())
  const url = `http://127.0.0.1:${proxy.address().port}${printed.pathname}`
  const call = async (...args) => {
    const r = await shem("call", ...args, "--url", url)
    assert.equal(r.code, 0, `call ${args.join(" ")}: ${r.err.join("\n")}`)
    return r.out
  }
  assert.deepEqual(await call("counter", '{"start":0}', "next"), ["1"], "the actor answers")
  assert.deepEqual(await call("fn/greet", "name=Ada"), ["\"Hello, Ada!\""], "the function answers")
  console.log("ok - CLI-DG1 deploy golem of an init'd application with no golem.yaml writes it, generates the component, deploys, prints the router's URL, and shem call --url answers (criterion 1)")

  // ---- CLI-DG2
  const impl = join(app, "src", "implementations.ts")
  writeFileSync(impl, readFileSync(impl, "utf8").replace("({ state: state + 1, do: [succeed(state + 1)] })", "({ state: state + 10, do: [succeed(state + 10)] })"))
  await npm("run", "build")
  const second = await deploy("the second deploy")
  assert.equal(readFileSync(join(app, "golem.yaml"), "utf8"), yaml, "golem.yaml byte for byte unchanged")
  assert.ok(second.report.agents.moved >= 1 && second.report.agents.failed.length === 0, `the actor moved: ${JSON.stringify(second.report.agents)}`)
  assert.deepEqual(await call("counter", '{"start":0}', "next"), ["11"], "the actor made by the first deploy answers with the new code, its state kept")
  console.log("ok - CLI-DG2 a second deploy after a method change leaves golem.yaml unchanged, moves the actor, and it answers with the new code (criterion 2)")

  // ---- CLI-DG3
  const listedText = await shem("deployments", "golem", "-L")
  assert.equal(listedText.code, 0, `deployments golem: ${listedText.err.join("\n")}`)
  const listedJson = await shem("deployments", "golem", "-L", "--json")
  assert.equal(listedJson.code, 0, `deployments golem --json: ${listedJson.err.join("\n")}`)
  const history = JSON.parse(listedJson.out.join("\n"))
  assertOutput(outputSchema(), ["deployments", "golem", "-L", "--json"], listedJson)
  assertOutput(outputSchema(), ["deployments", "golem", "-L"], listedText)
  assert.ok(history.length >= 2, `both deployments listed: ${JSON.stringify(history)}`)
  assert.deepEqual(history.map((d) => Number(d.id)), [...history.map((d) => Number(d.id))].sort((a, b) => b - a), "newest first")
  assert.equal(history[0].current, true, "the newest current")
  assert.equal(history.filter((d) => d.current).length, 1, "one current")
  assert.ok(history.every((d) => d.revisions.some((r) => r.name === "agents:main")), "each with its component's revision")
  assert.ok(history[0].revisions[0].revision > history[1].revisions[0].revision, "the newest deployment has the newer revision")
  assert.equal(listedText.out.length, history.length, "one line each")
  assert.match(listedText.out[0], new RegExp(`^\\s*${history[0].id}  .*  current`), "the first line the current one")
  console.log("ok - CLI-DG3 deployments golem -L lists both deployments newest first, the newest current, each with its component's revision; --json valid against its schema (ticket 77, criterion 1)")

  // ---- CLI-DG4
  const working = readFileSync(impl, "utf8")
  writeFileSync(impl, working.replace("export const implementations = Layer.mergeAll(ShemProvider.host(counter), greet)",
    "export const implementations = Layer.mergeAll(ShemProvider.host(counter), greet, Layer.effectDiscard(Effect.die(new Error(\"the Layer failed on purpose\"))))"))
  assert.notEqual(readFileSync(impl, "utf8"), working, "the Layer made to fail")
  await npm("run", "build")
  const t0 = Date.now()
  const broken = await shem("deploy", "golem", "-L", "--yes")
  const said = broken.err.join("\n")
  assert.equal(broken.code, 3, `exit 3: ${broken.err.slice(-30).join("\n")}`)
  assert.match(said, /shem: the application did not start on Golem: .*the Layer failed on purpose/, "says the application did not start, and why")
  assert.ok(Date.now() - t0 < 5 * 60_000, `not held to the load's bound (${Date.now() - t0} ms)`)
  assert.deepEqual(await call("counter", '{"start":0}', "next"), ["21"], "the deployment before it still serves")
  writeFileSync(impl, working)
  console.log("ok - CLI-DG4 a deploy whose implementations' Layer fails as the component initializes exits 3, saying the application did not start and why, at once; the deployment before it still serves (criterion 9)")

  // ---- CLI-DG5
  const defs = join(app, "src", "definitions.ts")
  writeFileSync(defs, readFileSync(defs, "utf8") + `
/** A ticker: counts its timer's rings, one every \`every\` milliseconds. */
export const Ticker = Actor.define("ticker", { make: { every: Schema.Number }, methods: { ticks: { result: Schema.Number } } })
`)
  const code = (counter) => `import { Effect, Layer, Schema } from "effect"
import { Actor, Call, Fn, ShemProvider, Timer } from "shem"
import { Counter, Greet, Ticker } from "./definitions.js"
${counter}
const ticker = Actor.implement(Ticker)({
  state: Schema.Number,
  calls: { wait: Call.one(Timer.Sleep) },
  on: {
    start: ({ argument, request }) => ({ state: 0, do: [request.wait({ millis: argument.every })] }),
    response: { wait: ({ state, argument, request }) => ({ state: state + 1, do: [request.wait({ millis: argument.every })] }) }
  },
  methods: { ticks: ({ state, succeed }) => [succeed(state)] }
})
const greet = Fn.implement(Greet)(({ name }) => Effect.succeed(\`Hello, \${name}!\`))
export const implementations = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker), greet)
`
  const codeA = code(`const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] })
  }
})`)
  const codeB = code(`const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number }),
  on: { start: ({ argument }) => ({ state: { n: argument.start } }) },
  methods: {
    next: ({ state, succeed }) => ({ state: { n: state.n + 100 }, do: [succeed(state.n + 100)] }),
    add: ({ state, argument, succeed }) => ({ state: { n: state.n + argument.by }, do: [succeed(state.n + argument.by)] })
  }
})`)
  writeFileSync(impl, codeA)
  await npm("run", "build")
  await deploy("code A")
  const A = Number(JSON.parse((await shem("deployments", "golem", "-L", "--json")).out.join("\n")).find((d) => d.current).id)
  assert.deepEqual(await call("counter", '{"start":1000}', "next"), ["1001"], "X, made on A")
  await call("ticker", '{"every":1500}', "ticks")
  writeFileSync(impl, codeB)
  await npm("run", "build")
  await deploy("code B")
  assert.deepEqual(await call("counter", '{"start":5000}', "next"), ["5100"], "Y, made on B")
  const ticksBefore = Number((await call("ticker", '{"every":1500}', "ticks"))[0])
  // (--dry-run: nothing changed)
  const dry = await shem("rollback", "golem", "-L", "--dry-run")
  assert.equal(dry.code, 0, `--dry-run: ${dry.err.join("\n")}`)
  assertOutput(outputSchema(), ["rollback", "golem", "-L", "--dry-run"], dry)
  const planned = JSON.parse(dry.out.join("\n"))
  assert.deepEqual([Number(planned.id), planned.dryRun, planned.current], [A, true, false], "--dry-run names A's deployment")
  assert.notEqual(Number(JSON.parse((await shem("deployments", "golem", "-L", "--json")).out.join("\n")).find((d) => d.current).id), A, "--dry-run changed nothing")
  // (the rollback)
  const back = await shem("rollback", "golem", "-L", "--yes", "--json")
  assertOutput(outputSchema(), ["rollback", "golem", "-L", "--yes", "--json"], back)
  const rolled = JSON.parse(back.out.join("\n"))
  assert.equal(back.code, 1, `exit 1, Y named: ${back.err.slice(-20).join("\n")}`)
  assert.deepEqual([Number(rolled.id), rolled.current], [A, true], "A's deployment current")
  assert.ok(rolled.agents.moved >= 3, `X, Y and the ticker moved back: ${JSON.stringify(rolled.agents)}`)
  assert.deepEqual(rolled.agents.failed, [], "none left")
  assert.deepEqual(rolled.agents.undecodable.map((u) => [u.actor, u.key]), [["counter", 'arg:{"start":5000}']], `Y named in agents.undecodable: ${JSON.stringify(rolled.agents.undecodable)}`)
  assert.ok(back.err.some((l) => /not hosted: the rolled-back code cannot read counter .*5000.*'s state, so its calls answer Unavailable/.test(l)), `Y named on stderr: ${back.err.join("\n")}`)
  assert.deepEqual(await call("counter", '{"start":1000}', "next"), ["1002"], "X answers with A's code, its state kept")
  const y = await shem("call", "counter", '{"start":5000}', "next", "--url", url)
  assert.notEqual(y.code, 0, "Y does not answer")
  assert.match(y.err.join("\n"), /Unavailable|unavailable/, `Y answers Unavailable: ${y.err.join("\n")}`)
  assert.match(y.err.join("\n"), /StateUndecodable|does not decode/, `its reason: ${y.err.join("\n")}`)
  await new Promise((done) => setTimeout(done, 4000))
  const ticksAfter = Number((await call("ticker", '{"every":1500}', "ticks"))[0])
  assert.ok(ticksAfter > ticksBefore, `the ticker's timer rings on A's code: ${ticksBefore} then ${ticksAfter}`)
  proxy.close()
  console.log("ok - CLI-DG5 rollback golem makes the earlier deployment current (--dry-run changing nothing), moves the agents back, names the actor whose state the earlier code cannot read (agents.undecodable, stderr, exit 1, its calls Unavailable), and an actor made after the first deploy answers with the earlier code, its user timer ringing (ticket 77, criteria 2 to 4; ticket 76, criterion 13)")
})
