// `shem init --provider cloudflare` (ticket 59): the template written into a temporary folder by the core's `shem`
// (../shem/bin/shem.mjs), installed (shem and this package as its `file:` dependencies, esbuild, Miniflare and Wrangler),
// built and tested; then called with no flags, on cloudflare-local as its package.json says (a key create made is
// called by a later command), and served (`shem serve`) and called over --url. `shem deploy cloudflare --dry-run`
// (ticket 75) is not checked until that command exists. Every process through the core's test/children.ts (built),
// so none outlives the file.
//
// Each check prints `ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runWithChildren } from "../../shem/dist/test/children.js"
import { tempDir } from "./temp.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const core = join(root, "..", "shem", "bin", "shem.mjs")
const tmp = tempDir(join(tmpdir(), "shem-cf-init-"))
const app = join(tmp, "api")
const its = join(app, "node_modules", "shem", "bin", "shem.mjs")
const lines = (text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")
const sleep = (ms) => new Promise((go) => setTimeout(go, ms))

runWithChildren(async (spawn) => {
  const run = (command, args, cwd = app) => new Promise((done) => {
    const child = spawn(command, args, { cwd, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.stdin.end()
    child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
  })
  const expect = (got, want, what) => {
    assert.equal(got.code, want.code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
    if (want.out !== undefined) assert.deepEqual(got.out, want.out, `${what}: stdout`)
  }
  const npm = async (...args) => {
    const r = await run("npm", [...args, "--no-audit", "--no-fund"])
    assert.equal(r.code, 0, `npm ${args.join(" ")}: exit ${r.code}\n${r.out.join("\n")}\n${r.err.join("\n")}`)
    return r
  }

  const wrote = await run(process.execPath, [core, "init", "api", "--provider", "cloudflare", "--json"], tmp)
  expect(wrote, { code: 0 }, "init --provider cloudflare")
  assert.deepEqual(JSON.parse(wrote.out[0]).next.slice(1), ["shem call counter '{\"start\":0}' next", "shem serve", "shem deploy cloudflare"])
  assert.equal(JSON.parse(readFileSync(join(app, "package.json"), "utf8")).dependencies["shem-cloudflare"], `file:${root}`)
  await npm("install", "--prefer-offline")
  await npm("run", "build")
  assert.match((await npm("test")).out.join("\n"), /pass 3\n[^]*fail 0\n/, "its 3 tests pass")
  console.log("ok - CLI-INIT-CF1 init --provider cloudflare writes an application that installs (this package, esbuild, Miniflare, Wrangler), builds and passes its tests")

  expect(await run(process.execPath, [its, "call", "counter", '{"start":0}', "next"]), { code: 0, out: ["1"] }, "call counter next")
  expect(await run(process.execPath, [its, "call", "fn/greet", "name=Ada"]), { code: 0, out: ["\"Hello, Ada!\""] }, "call fn/greet")
  const made = await run(process.execPath, [its, "create", "counter", "start:=5"])
  expect(made, { code: 0 }, "create")
  const key = JSON.parse(made.out[0]).key
  expect(await run(process.execPath, [its, "call", "counter", key, "add", "by:=2"]), { code: 0, out: ["7"] }, "the created key, called by a later command")
  assert.ok(existsSync(join(app, ".shem", "cloudflare")), "its Durable Object storage in .shem/cloudflare/")
  console.log("ok - CLI-INIT-CF2 with no flags it runs on cloudflare-local: call counter '{\"start\":0}' next prints 1, fn/greet the greeting, and create's key is called by a later command")

  const ports = join(tmp, "ports.json")
  const server = spawn(process.execPath, [its, "serve", "--port", "0", "--ports-file", ports], { cwd: app, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } })
  let serverErr = ""
  server.stderr.on("data", (b) => { serverErr += b })
  for (const until = Date.now() + 60_000; !existsSync(ports); await sleep(25))
    if (server.exitCode !== null || Date.now() > until) throw new Error(`serve did not start: ${serverErr}`)
  const url = JSON.parse(readFileSync(ports, "utf8")).url
  expect(await run(process.execPath, [its, "call", "counter", key, "next", "--url", url]), { code: 0, out: ["8"] }, "the key over --url")
  expect(await run(process.execPath, [its, "call", "fn/greet", "name=Bo", "--url", url]), { code: 0, out: ["\"Hello, Bo!\""] }, "fn/greet over --url")
  server.kill("SIGTERM")
  await new Promise((done) => server.exitCode !== null ? done() : server.once("exit", done))
  assert.equal(server.exitCode, 0, `serve stopped: exit 0 (${serverErr})`)
  console.log("ok - CLI-INIT-CF3 its shem serve (cloudflare-local) answers call over --url, the created key's state kept")
})
