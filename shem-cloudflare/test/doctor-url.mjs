// `shem doctor --url` (ticket 63) against the Worker on Miniflare, over a real port (`mf.ready`): it answers a GET as
// Shem (405 in Shem's words), and serves each definition the module lists (a create or call whose body is not JSON:
// 400 where served, 404 where not), running nothing (a counter's state is unchanged). The command is the core's
// bin/shem.mjs; its module lists the Worker's definitions by name (with --url only their names and kinds are read; its
// Layer is never built), in a folder of its own outside any package. Each check prints `ok - <name>`.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const shem = new URL("../../shem/", import.meta.url).pathname
const dir = tempDir(join(tmpdir(), "shem-cf-doctor-"))
/** A module listing the Worker's actor types and functions by name, and `extra` functions it does not serve. */
const moduleOf = (name, extra) => {
  const file = join(dir, name)
  writeFileSync(file, [
    `import { Actor, Fn, ShemProvider } from ${JSON.stringify(pathToFileURL(join(shem, "dist/src/shem/index.js")).href)}`,
    `import * as Cli from ${JSON.stringify(pathToFileURL(join(shem, "dist/src/shem/Cli.js")).href)}`,
    `const actors = ["counter", "desk", "alarm", "ticker", "job"].map((n) => Actor.define(n, { methods: {} }))`,
    `const functions = ${JSON.stringify(["price", "work", ...extra])}.map((n) => Fn.define(n, {}))`,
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

const mf = new Miniflare({
  modules: true,
  scriptPath: new URL("../dist/worker.mjs", import.meta.url).pathname,
  compatibilityDate: "2026-08-01",
  compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e).split("\n").join("\n  ")}`) }
}
try {
  const base = (await mf.ready).origin
  const next = async () => (await (await fetch(`${base}/counter/${encodeURIComponent('arg:{"start":40}')}/next`, { method: "POST" })).json())
  await check("CF-DOC1 shem doctor --url against the Worker: url and url.auth ok, url.definitions ok for every definition it serves, exit 0, and nothing ran", async () => {
    assert.equal(await next(), 41)
    const { code, doc, of } = await doctor(["--url", base, "--app", moduleOf("all.mjs", [])])
    assert.equal(code, 0, JSON.stringify(doc))
    assert.equal(of("url").status, "ok", JSON.stringify(of("url")))
    assert.match(of("url").message, /answers as Shem \(405 to a GET\)$/)
    assert.equal(of("url.auth").status, "ok")
    assert.deepEqual([of("url.definitions").status, of("url.definitions").message], ["ok", "serves 5 actor types and 2 functions"])
    assert.equal(await next(), 42, "the counter's state is unchanged by doctor")
  })
  await check("CF-DOC2 shem doctor --url against the Worker names each definition it does not serve", async () => {
    const { code, of } = await doctor(["--url", base, "--app", moduleOf("more.mjs", ["absent"])])
    assert.equal(code, 1)
    assert.deepEqual([of("url.definitions").status, of("url.definitions").message], ["fail", "the deployment does not serve: fn/absent"])
  })
} finally {
  await mf.dispose()
}
process.exit(failed ? 1 : 0)
