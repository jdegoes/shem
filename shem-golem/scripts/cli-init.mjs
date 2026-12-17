// `shem init --provider golem` (ticket 59), the part that needs no Golem server: the template written into a
// temporary folder by the core's `shem` (../shem/bin/shem.mjs), installed (shem and this package as its `file:`
// dependencies, the Golem Effect SDK at this package's version), built and tested (its tests call through `shem` on
// memory), and called with --provider memory. Its package.json names golem-local, which runs it once ticket 76 generates
// the component; then `shem call` with no flags and `shem deploy golem` against a local server join this check (they
// need a server: test.sh's later parts). Run by test.sh's setup part; needs the core built (`npm run build` in
// ../shem). Every process through the core's test/children.ts (built), so none outlives the file.
//
// Each check prints `ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runWithChildren } from "../../shem/dist/test/children.js"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const core = join(root, "..", "shem", "bin", "shem.mjs")
const tmp = mkdtempSync(join(tmpdir(), "shem-golem-init-"))
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }))
const app = join(tmp, "agents")
const its = join(app, "node_modules", "shem", "bin", "shem.mjs")
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")

runWithChildren(async (spawn) => {
  const run = (command, args, cwd = app) => new Promise((done) => {
    const child = spawn(command, args, { cwd, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } })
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
})
