// `shem doctor --url` (ticket 63) against the ShemHttp router: it answers a GET as Shem (405 in Shem's words), and
// serves each definition the module lists (a create or call whose body is not JSON: 400 where served, 404 where not,
// refused before anything is created or called), running nothing (a counter's state is unchanged). The command is
// the core's bin/shem.mjs; its module lists definitions by name (with --url only names and kinds are read; its Layer is
// never built), in a folder of its own outside any package. Then (ticket 79, output-url) shem's commands with --url
// against the router, every line valid against shem output-schema. Run by test.sh: node scripts/doctor-url.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { need, NO_SERVER } from "./env.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const shem = new URL("../../shem/", import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), "shem-golem-doctor-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
/** A module listing the router's `counter` and `workspace` and its function `price`, and `extra` functions. */
const moduleOf = (name, extra) => {
  const file = join(dir, name)
  writeFileSync(file, [
    `import { Actor, Fn, ShemProvider } from ${JSON.stringify(pathToFileURL(join(shem, "dist/src/shem/index.js")).href)}`,
    `import * as Cli from ${JSON.stringify(pathToFileURL(join(shem, "dist/src/shem/Cli.js")).href)}`,
    `const actors = ["counter", "workspace"].map((n) => Actor.define(n, { methods: {} }))`,
    `const functions = ${JSON.stringify(["price", ...extra])}.map((n) => Fn.define(n, {}))`,
    `export default Cli.app([...actors, ...functions], ShemProvider.memory)`
  ].join("\n"))
  return file
}
/** `shem doctor --json` in a process of its own: its exit code and document. */
const doctor = (args) => new Promise((done) => {
  const child = spawn(process.execPath, [join(shem, "bin/shem.mjs"), "doctor", "--json", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", GOLEM_BUILTIN_LOCAL_URL: NO_SERVER } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.on("close", (code) => {
    assert.equal(err, "", "nothing on stderr")
    const doc = JSON.parse(out)
    done({ code, doc, of: (id) => doc.checks.find((c) => c.id === id) })
  })
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const key = encodeURIComponent(`arg:${JSON.stringify({ start: run })}`)
const next = async () => (await (await fetch(`${base}/counter/${key}/next`, { method: "POST", signal: ownSignal(60_000, routeOwn(`${base}/counter/${key}/next`)) })).json())

await check("doctor-url", async () => {
  const before = await next()
  const { code, doc, of } = await doctor(["--url", base, "--app", moduleOf("all.mjs", [])])
  assert.equal(code, 0, JSON.stringify(doc))
  assert.match(of("url").message, /answers as Shem \(405 to a GET\)$/)
  assert.equal(of("url.auth").status, "ok")
  assert.deepEqual([of("url.definitions").status, of("url.definitions").message], ["ok", "serves 2 actor types and 1 function"])
  assert.equal(await next(), before + 1, "the counter's state is unchanged by doctor")
})
await check("doctor-url-lacking", async () => {
  const { code, of } = await doctor(["--url", base, "--app", moduleOf("more.mjs", [`absent${run}`])])
  assert.equal(code, 1)
  assert.deepEqual([of("url.definitions").status, of("url.definitions").message], ["fail", `the deployment does not serve: fn/absent${run}`])
})
// shem's output against the router (ticket 79): call, create, submit | attach, trigger, a refusal (400, with issues) and
// a 404 with --url, each line valid against shem output-schema (the core's test/properties/output-check.ts), with and
// without --json, so a body the router sends that differs from the other providers' fails here
const outputs = (await import(pathToFileURL(join(shem, "dist/src/shem/Cli.js")).href)).outputSchema()
const { assertOutput } = await import(pathToFileURL(join(shem, "dist/test/properties/output-check.js")).href)
const shemRun = (args, input = "") => new Promise((done) => {
  const child = spawn(process.execPath, [join(shem, "bin/shem.mjs"), ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", GOLEM_BUILTIN_LOCAL_URL: NO_SERVER } })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  child.stdin.end(input)
  const lines = (t) => t === "" ? [] : t.replace(/\n$/, "").split("\n")
  child.on("close", (code) => done({ code: code ?? -1, out: lines(out), err: lines(err) }))
})
await check("output-url", async () => {
  const app = moduleOf("outputs.mjs", [])
  const key = JSON.stringify({ start: run })
  const cases = [
    [["call", "counter", key, "next"], 0], [["call", "counter", key, "add", "by:=2"], 0],
    [["call", "counter", JSON.stringify({ start: "x" }), "next"], 2], [["call", "counter", key, "nosuch"], 2],
    [["create", "counter", "start:=1"], 0], [["trigger", "counter", key, "next"], 0], [["submit", "counter", key, "next"], 0]
  ]
  for (const [args, code] of cases) for (const json of [[], ["--json"]]) {
    const all = [...args, "--url", base, "--app", app, ...json]
    const r = await shemRun(all)
    assert.equal(r.code, code, `${all.join(" ")}: exit ${r.code} (${r.err.join(" | ")})`)
    assertOutput(outputs, all, r)
  }
  const receipt = (await shemRun(["submit", "counter", key, "next", "--url", base, "--app", app])).out[0]
  const attached = await shemRun(["attach", "@-", "--url", base], receipt)
  assert.equal(attached.code, 0, attached.err.join(" | "))
  assertOutput(outputs, ["attach", "@-", "--url", base], attached)
})
process.exit(failed ? 1 : 0)
