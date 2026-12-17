// Ticket 69, on Miniflare: a Durable Object keeps its actor's latest snapshot, not a history of its turns, so the
// Worker's `GET /<actor>/<key>/history` answers 501 (Cache-Control: no-store, `unsupported` history, `instead` shem
// inspect, the reason in `error`) behind the inspection gate (401 without the token, 403 with no verifier), after 404
// an unknown actor and 400 a key its constructor refuses; reading it changes nothing (the actor answers as it would
// have); and `shem history --url` exits 5 with the reason.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Http } from "shem"
import { host } from "./shem-cloudflare.js"
import { counter } from "./app.js"
const hosted = host({ actors: [counter],
  inspection: (env) => env.SHEM_INSPECT_TOKEN === undefined ? undefined : Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t69-"))
const out = join(dir, "worker.mjs")
const resolveDir = new URL("../src", import.meta.url).pathname
await build({ stdin: { contents: source, resolveDir, loader: "js" }, bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error" })
const shemBin = new URL("../node_modules/shem/bin/shem.mjs", import.meta.url).pathname
const options = (bindings) => ({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: tempDir(join(dir, "objects-")), bindings,
  // (the objects' event log lines, ticket 68's, kept off this file's output)
  handleRuntimeStdio: (stdout, stderr) => { stdout.resume(); stderr.resume() }
})
const shem = (args) => new Promise((done) => {
  const child = spawn(process.execPath, [shemBin, ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "" } })
  let o = "", e = ""
  child.stdout.on("data", (b) => { o += b })
  child.stderr.on("data", (b) => { e += b })
  child.on("close", (code) => done({ code, out: o.split("\n").filter((l) => l !== ""), err: e }))
})

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const saved = console.error
console.error = () => {}
let mf = new Miniflare(options({ SHEM_INSPECT_TOKEN: "inspect-token" }))
const c0 = `/counter/${encodeURIComponent(`arg:${JSON.stringify({ start: 0 })}`)}`
const auth = { headers: { authorization: "Bearer inspect-token" } }
/** A GET with no credentials, by construction: no header at all, checked before it is sent. */
const getAnon = (path) => {
  const headers = new Headers()
  assert.equal(headers.has("authorization"), false, `getAnon(${path}) carries an Authorization header`)
  return mf.dispatchFetch(`http://shem${path}`, { headers, signal: AbortSignal.timeout(20000) })
}
try {
  await check("T69-CF1 the Worker's GET /<actor>/<key>/history is 501 (no-store; unsupported history; instead shem inspect; an object keeps its latest snapshot only) behind its verifier (401 without the token), after 404 and 400; reading changes nothing; shem history --url exits 5 with the reason", async () => {
    assert.equal(await (await mf.dispatchFetch(`http://shem${c0}/next`, { method: "POST" })).text(), "1")
    const r = await mf.dispatchFetch(`http://shem${c0}/history?limit=5`, auth)
    assert.equal(r.status, 501)
    assert.equal(r.headers.get("cache-control"), "no-store")
    assert.deepEqual(await r.json(), { error: "a Cloudflare Durable Object keeps no history of an actor's turns, only its latest snapshot", unsupported: "history", instead: "shem inspect" })
    assert.equal((await getAnon(`${c0}/history`)).status, 401)
    assert.equal((await mf.dispatchFetch(`http://shem/nope/${encodeURIComponent("arg:1")}/history`, auth)).status, 404)
    assert.equal((await mf.dispatchFetch(`http://shem/counter/${encodeURIComponent('arg:"x"')}/history`, auth)).status, 400)
    assert.equal(await (await mf.dispatchFetch(`http://shem${c0}/next`, { method: "POST" })).text(), "2", "the actor, as before")
    const url = String(await mf.ready).replace(/\/$/, "")
    const cli = await shem(["history", "counter", '{"start":0}', "--url", url, "-H", "Authorization: Bearer inspect-token"])
    assert.equal(cli.code, 5, cli.err)
    assert.match(cli.err, /"unsupported":"history"[\s\S]*shem: a Cloudflare Durable Object keeps no history of an actor's turns, only its latest snapshot; see shem inspect/)
  })
  await mf.dispose()
  mf = new Miniflare(options({}))
  await check("T69-CF2 without a verifier, the Worker's GET /<actor>/<key>/history is 403 (inspection is not enabled), and shem history --url exits 4", async () => {
    const r = await getAnon(`${c0}/history`)
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: "inspection is not enabled on this server" })
    const cli = await shem(["history", "counter", '{"start":0}', "--url", String(await mf.ready).replace(/\/$/, "")])
    assert.equal(cli.code, 4, cli.err)
  })
} finally {
  console.error = saved
  await mf.dispose()
}
if (failed) process.exit(1)
process.exit(0)
