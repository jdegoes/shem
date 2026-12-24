// `shem init --provider golem` (ticket 59), the part that needs no Golem server: the template written into a
// temporary folder by the core's `shem` (../shem/bin/shem.mjs), installed (shem and this package as its `file:`
// dependencies, the Golem Effect SDK at this package's version), built and tested (its tests call through `shem` on
// memory), and called with --provider memory. Then `shem deploy golem --plan -L` (ticket 76) with a `golem` of the
// test's own and a stand-in for the local server's health check, which writes golem.yaml (once) and generates the
// component into .shem/deploy/golem/ (the cards from the module's actors, the module bundled without the command line),
// and the real `golem build` of it, which needs no server (skipped, said, without the golem CLI). Its package.json
// names golem-local; `shem call` with no flags and a real `shem deploy golem` need a server: test.sh's later parts. Run by test.sh's setup part; needs the core built (`npm run build` in
// ../shem). Every process through the core's test/children.ts (built), so none outlives the file.
//
// Each check prints `ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runWithChildren } from "../../shem/dist/test/children.js"
import { NO_SERVER } from "./env.mjs"
import { componentOf, generate, golemYaml, LOCAL } from "../generate.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const core = join(root, "..", "shem", "bin", "shem.mjs")
const tmp = mkdtempSync(join(tmpdir(), "shem-golem-init-"))
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }))
const app = join(tmp, "agents")
const its = join(app, "node_modules", "shem", "bin", "shem.mjs")
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")

runWithChildren(async (spawn) => {
  const run = (command, args, cwd = app, extra = {}) => new Promise((done) => {
    const child = spawn(command, args, { cwd, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", GOLEM_BUILTIN_LOCAL_URL: NO_SERVER, ...extra } })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.stdin.end()
    child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
  })
  const npm = async (...args) => {
    const r = await run("npm", [...args, "--no-audit", "--no-fund"])
    assert.equal(r.code, 0, `npm ${args.join(" ")}: exit ${r.code}\n${r.out.join("\n")}\n${r.err.join("\n")}`)
    return r
  }

  const wrote = await run(process.execPath, [core, "init", "agents", "--provider", "golem", "--json"], tmp)
  assert.equal(wrote.code, 0, `init --provider golem: ${wrote.err.join("\n")}`)
  assert.deepEqual(JSON.parse(wrote.out[0]).next.at(-1), "shem deploy golem")
  const pkg = JSON.parse(readFileSync(join(app, "package.json"), "utf8"))
  const own = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  assert.deepEqual(pkg.shem, { app: "./dist/app.js", provider: "golem-local" })
  assert.equal(pkg.dependencies["@golemcloud/effect-golem"], own.dependencies["@golemcloud/effect-golem"], "the SDK at this package's version")
  // (the shem-golem beside the shem that ran init, by real path: this package, or, in test:parallel's clone, whose core
  // is a link to the checkout's, the checkout's own one; a stale or other copy fails, as CLI-INIT-GL1-MUTANT shows)
  const ours = realpathSync(join(dirname(realpathSync(join(root, "..", "shem"))), "shem-golem"))
  const isOurs = (dep) => typeof dep === "string" && dep.startsWith("file:") && existsSync(dep.slice(5)) && realpathSync(dep.slice(5)) === ours
  assert.ok(isOurs(pkg.dependencies["shem-golem"]), `shem-golem is file:${ours}: ${pkg.dependencies["shem-golem"]}`)
  // (the mutant: init naming another copy of shem-golem, its package.json the same, is caught)
  const other = join(tmp, "other-shem-golem")
  mkdirSync(other)
  cpSync(join(ours, "package.json"), join(other, "package.json"))
  assert.ok(!isOurs(`file:${other}`), "CLI-INIT-GL1-MUTANT: another copy of shem-golem passed the check")
  console.log("ok - CLI-INIT-GL1-MUTANT init naming another copy of shem-golem is caught")
  await npm("install", "--prefer-offline")
  await npm("run", "build")
  assert.match((await npm("test")).out.join("\n"), /pass 3\n[^]*fail 0\n/, "its 3 tests pass")
  for (const [args, want] of [[["call", "counter", '{"start":0}', "next"], "1"], [["call", "fn/greet", "name=Ada"], "\"Hello, Ada!\""]]) {
    const r = await run(process.execPath, [its, ...args, "--provider", "memory"])
    assert.deepEqual([r.code, r.out], [0, [want]], `${args.join(" ")}: ${r.err.join("\n")}`)
  }
  console.log("ok - CLI-INIT-GL1 init --provider golem writes an application naming golem-local that installs (this package, the Golem Effect SDK), builds, passes its tests and answers on memory")

  // ---- CLI-INIT-GL2 deploy golem generates the component (ticket 76): golem's plan stood in, the health check too
  const bin = join(tmp, "bin")
  mkdirSync(bin)
  writeFileSync(join(bin, "golem"), `#!/bin/sh\necho "$@" >> "${join(tmp, "golem.log")}"\nif [ "$1" = "--version" ]; then echo "golem 1.6.4"; fi\nexit 0\n`)
  chmodSync(join(bin, "golem"), 0o755)
  const health = await new Promise((done) => { const s = createServer((_, res) => res.writeHead(200).end("ok")).listen(0, "127.0.0.1", () => done(s)) })
  const stood = { PATH: `${bin}:${process.env.PATH ?? ""}`, GOLEM_BUILTIN_LOCAL_URL: `http://127.0.0.1:${health.address().port}` }
  const before = readFileSync(join(app, "package.json"), "utf8")
  const planned = await run(process.execPath, [its, "deploy", "golem", "--plan", "-L"], app, stood)
  assert.equal(planned.code, 0, `deploy golem --plan: ${planned.err.join("\n")}`)
  const gen = join(app, ".shem", "deploy", "golem")
  assert.match(readFileSync(join(app, "golem.yaml"), "utf8"), /^ {4}dir: \.shem\/deploy\/golem$/m, "golem.yaml written, its component generated")
  assert.ok(planned.err.some((l) => l.startsWith("shem: wrote ")), "says it wrote golem.yaml")
  assert.deepEqual(readFileSync(join(tmp, "golem.log"), "utf8").trim().split("\n").at(-1), `deploy --plan -A ${join(gen, "golem.yaml")} -L`, "golem's plan of the generated application")
  assert.equal(readFileSync(join(app, "package.json"), "utf8"), before, "the project's package.json untouched")
  const cards = readFileSync(join(gen, "cards.yaml"), "utf8")
  assert.match(cards, /ShemCounter:/, "the module's actor's cards")
  assert.ok(!existsSync(join(gen, "cards.mjs")), "no cards.mjs left")
  const bundle = readFileSync(join(gen, "src", "app.bundle.js"), "utf8")
  assert.ok(!bundle.includes("platform-node"), "the module bundled without the command line (Node's)")
  assert.match(readFileSync(join(gen, "src", "main.ts"), "utf8"), /^hostApp\(application\)$/m, "the entry hosts the module")
  const generatedPkg = JSON.parse(readFileSync(join(gen, "package.json"), "utf8"))
  assert.deepEqual([generatedPkg.dependencies.effect, generatedPkg.dependencies["@golemcloud/effect-golem"]], [own.dependencies.effect, own.dependencies["@golemcloud/effect-golem"]], "effect and the SDK at Golem's versions")
  const again = await run(process.execPath, [its, "deploy", "golem", "--plan", "-L"], app, stood)
  health.close()
  assert.ok(again.code === 0 && !again.err.some((l) => l.startsWith("shem: wrote ")), `golem.yaml not written again: exit ${again.code}: ${again.err.join("\n")}`)
  console.log("ok - CLI-INIT-GL2 deploy golem --plan in the init'd application writes golem.yaml once and generates .shem/deploy/golem (cards from its actors, the module bundled without Node's command line, effect and the SDK at Golem's versions), the project's package.json untouched")

  // ---- CLI-INIT-GL3 the generated component builds with Golem's own build (no server needed)
  if (spawnSync("golem", ["--version"]).status !== 0) console.log("# CLI-INIT-GL3 skipped: no golem CLI")
  else {
    const built = spawnSync("nice", ["-n", "19", "golem", "--yes", "-A", join(gen, "golem.yaml"), "build", "--skip-check"], { cwd: gen, encoding: "utf8", env: { ...process.env, SHEM_GOLEM_AGENT_API_URL: "http://localhost:9881" } })
    assert.equal(built.status, 0, `golem build: ${(built.stdout + built.stderr).split("\n").slice(-30).join("\n")}`)
    assert.ok(existsSync(join(gen, "golem-temp", "agents")), "the component's wasm built")
    assert.ok(!existsSync(join(app, "golem-temp")) && !existsSync(join(app, "AGENTS.md")), "nothing of Golem's written in the project")
    console.log("ok - CLI-INIT-GL3 the generated component builds with golem build, rooted in .shem/deploy/golem")
  }

  // ---- CLI-INIT-GL4 golem-local's component (ticket 57): generated standalone into .shem/local/golem, as local.mjs
  // generates it for a throwaway server's ports, and built with golem build (no server needed)
  const local = join(app, LOCAL)
  const standalone = golemYaml("agents-local", { dir: ".", localServer: { customRequestPort: 41234, mcpPort: 41235 } }).replace(/^(#.*\n)+\n?/, "")
  const deployYaml = readFileSync(join(app, "golem.yaml"), "utf8")
  await generate({ project: app, module: join(app, "dist", "app.js"), actors: [], component: componentOf("agents-local"), into: LOCAL, standalone })
  const localYaml = readFileSync(join(local, "golem.yaml"), "utf8")
  assert.ok(!/includes:/.test(localYaml) && /^app: agents-local$/m.test(localYaml) && /^ {4}dir: \.$/m.test(localYaml) && /^ {2}customRequestPort: 41234$/m.test(localYaml), `standalone: ${localYaml}`)
  assert.equal(readFileSync(join(app, "golem.yaml"), "utf8"), deployYaml, "the deploy's golem.yaml untouched")
  if (spawnSync("golem", ["--version"]).status !== 0) console.log("# CLI-INIT-GL4 skipped: no golem CLI")
  else {
    const built = spawnSync("nice", ["-n", "19", "golem", "--yes", "-A", join(local, "golem.yaml"), "build"], { cwd: local, encoding: "utf8", env: { ...process.env, SHEM_GOLEM_AGENT_API_URL: "http://localhost:9881" } })
    assert.equal(built.status, 0, `golem build: ${(built.stdout + built.stderr).split("\n").slice(-30).join("\n")}`)
    assert.ok(existsSync(join(local, "golem-temp", "agents")), "the component's wasm built")
    console.log("ok - CLI-INIT-GL4 golem-local's component, generated standalone into .shem/local/golem with a server's ports, builds with golem build; the deploy's golem.yaml untouched")
  }
})
