// `shem doctor --url` (ticket 63) against the ShemHttp router: it answers a GET as Shem (405 in Shem's words), and
// serves each definition the module lists (a create or call whose body is not JSON: 400 where served, 404 where not,
// refused before anything is created or called), running nothing (a counter's state is unchanged). The command is
// the core's bin/shem.mjs; its module lists definitions by name (with --url only names and kinds are read; its Layer is
// never built), in a folder of its own outside any package. Run by test.sh: node scripts/doctor-url.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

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
  const child = spawn(process.execPath, [join(shem, "bin/shem.mjs"), "doctor", "--json", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "" } })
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
const next = async () => (await (await fetch(`${base}/counter/${key}/next`, { method: "POST", signal: AbortSignal.timeout(60_000) })).json())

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
process.exit(failed ? 1 : 0)
