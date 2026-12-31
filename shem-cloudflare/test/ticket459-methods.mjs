// Ticket 459, on Miniflare: the Worker's `GET /<actor>?methods` answers an actor type's methods and their JSON
// Schemas as Http.handler on memory does for the same definitions (test/openapi-app.mjs), byte for byte (decision
// 391), behind its inspection verifier (decision 496: 401 without the token, 403 without a verifier); 404 for an
// unknown type. Reading it makes no Durable Object (none stored on disk) and leaves an actor made by a call at its turn
// and state. `shem methods --url` prints the methods, and exits 4 where inspection is off.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Effect, Exit, Layer, Scope } from "effect"
import { Http, ShemProvider } from "shem"
import { Miniflare } from "./miniflare-temp.mjs"
import { boom, counter, countdown, definitions, greet, ticker } from "./openapi-app.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Layer } from "effect"
import { Http } from "shem"
import { host } from "./shem-cloudflare.js"
import { boom, counter, countdown, greet, ticker } from "../test/openapi-app.mjs"
const hosted = host({ actors: [counter, ticker], functions: Layer.mergeAll(greet, boom, countdown),
  inspection: (env) => env.SHEM_INSPECT_TOKEN === undefined ? undefined : Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t459-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const persist = tempDir(join(dir, "objects-"))
/** The Durable Objects Miniflare keeps on disk (one SQLite file each). */
const objects = () => readdirSync(persist, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith("ShemActor"))
  .flatMap((d) => readdirSync(join(persist, d.name)).filter((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)))
const options = (bindings) => ({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, bindings,
  handleRuntimeStdio: (stdout, stderr) => { stdout.resume(); stderr.resume() }
})
const shemBin = new URL("../node_modules/shem/bin/shem.mjs", import.meta.url).pathname
const shem = (args) => new Promise((done) => {
  const child = spawn(process.execPath, [shemBin, ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "" } })
  let o = "", e = ""
  child.stdout.on("data", (b) => { o += b })
  child.stderr.on("data", (b) => { e += b })
  child.on("close", (code) => done({ code, out: o.split("\n").filter((l) => l !== ""), err: e }))
})

// (Http.handler over the same definitions on memory, in this process, behind the same verifier)
const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker), greet, boom, countdown).pipe(Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const handle = await Effect.runPromise(Effect.provideContext(Http.handler(...definitions, { inspection: Http.bearer({ token: "inspect-token" }) }), context))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const auth = { authorization: "Bearer inspect-token" }
const answer = async (r) => ({ status: r.status, cache: r.headers.get("cache-control"), type: r.headers.get("content-type"), text: await r.text() })
const saved = console.error
console.error = () => {}
let mf = new Miniflare(options({ SHEM_INSPECT_TOKEN: "inspect-token" }))
const worker = (path, headers = auth, init = {}) => mf.dispatchFetch(`http://shem${path}`, { headers, signal: AbortSignal.timeout(20000), ...init })
try {
  await check("T459-CF1 the Worker answers GET /<actor>?methods as Http.handler on memory does, byte for byte: each method and its JSON Schemas (an argument, an error, a stream's elements) for counter and ticker, 404 for an unknown type and for fn; 401 without the token or with another", async () => {
    for (const path of ["/counter?methods", "/ticker?methods", "/nosuch?methods", "/fn?methods"]) {
      const there = await answer(await worker(path)), here = await answer(await handle(new Request(`http://shem${path}`, { headers: auth })))
      assert.deepEqual(there, here, path)
    }
    const body = JSON.parse((await answer(await worker("/counter?methods"))).text)
    assert.deepEqual(body.methods.map((m) => m.name), ["next", "add", "fail"])
    assert.ok(body.methods[1].argument !== undefined && body.methods[2].error !== undefined, JSON.stringify(body))
    assert.ok(JSON.parse((await answer(await worker("/ticker?methods"))).text).methods[0].emits !== undefined)
    assert.equal((await worker("/nosuch?methods")).status, 404)
    assert.equal((await worker("/counter?methods", new Headers())).status, 401)
    assert.equal((await worker("/counter?methods", { authorization: "Bearer wrong" })).status, 401)
  })
  await check("T459-CF2 reading the method list makes no Durable Object (none stored) and leaves an actor made by a call at its turn and state", async () => {
    for (let i = 0; i < 3; i++) await (await worker("/counter?methods")).text()
    assert.deepEqual(objects(), [], "no object made by reading")
    const key = encodeURIComponent('arg:{"start":4}')
    assert.equal(await (await worker(`/counter/${key}/next`, {}, { method: "POST" })).text(), "5")
    const made = objects()
    assert.equal(made.length, 1, `one object: ${made}`)
    const seen = await (await worker(`/counter/${key}`)).text()
    for (let i = 0; i < 3; i++) await (await worker("/counter?methods")).text()
    assert.equal(await (await worker(`/counter/${key}`)).text(), seen, "its turn and state unchanged")
    assert.deepEqual(objects(), made, "no other object")
  })
  await check("T459-CF3 shem methods --url prints the counter's methods, exit 0; without a verifier the Worker answers 403 (inspection is not enabled) and the command exits 4", async () => {
    const url = String(await mf.ready).replace(/\/$/, "")
    const cli = await shem(["methods", "counter", "--url", url, "-H", "Authorization: Bearer inspect-token"])
    assert.equal(cli.code, 0, cli.err)
    assert.deepEqual(cli.out.map((l) => l.split(" ")[0]), ["next", "add", "fail"], cli.out.join("\n"))
    await mf.dispose()
    mf = new Miniflare(options({}))
    const off = await worker("/counter?methods", new Headers())
    assert.deepEqual([off.status, await off.json()], [403, { error: "inspection is not enabled on this server" }])
    const refused = await shem(["methods", "counter", "--url", String(await mf.ready).replace(/\/$/, "")])
    assert.equal(refused.code, 4, refused.err)
  })
} finally {
  console.error = saved
  await mf.dispose()
  await Effect.runPromise(Scope.close(scope, Exit.void))
}
if (failed) process.exit(1)
process.exit(0)
