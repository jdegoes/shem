// Ticket 68, on Miniflare: a Worker has no process-wide stream of its objects' events, so `GET /?events` answers 501
// (Cache-Control: no-store, `unsupported` and `instead` naming `--wrangler`) behind the inspection gate, and `shem
// events --url` exits 5 naming it; each object writes each event as Shem's event log line instead, which `wrangler tail
// --format json` carries. Here the Worker's log (Miniflare's stdout, which `wrangler tail` would carry from a deployed
// Worker) is read for those lines: for the same calls they are the lines `GET /?events` gives on memory (`shem serve`'s
// provider), and `shem events --wrangler`, over a stand-in `wrangler` that prints them as `wrangler tail --format json`
// prints a Worker's invocations, prints them in the same shape. (Whether `wrangler tail` samples under load is not
// verified here: documented as a limit.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Http } from "shem"
import { host } from "./shem-cloudflare.js"
import { counter, ticker } from "./app.js"
const hosted = host({ actors: [counter, ticker],
  inspection: (env) => env.SHEM_INSPECT_TOKEN === undefined ? undefined : Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
// (the same actors on memory, in this process: what GET /?events gives there)
const onMemory = `
import { Effect, Layer, Scope } from "effect"
import { Http, ShemProvider } from "shem"
import { Counter, counter, Ticker, ticker } from "./app.js"
export const start = () => Effect.runPromise(Effect.gen(function* () {
  const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker)).pipe(Layer.provideMerge(ShemProvider.memory)), yield* Scope.make())
  return yield* Effect.provide(Http.handler(Counter, Ticker, { inspection: () => Effect.succeed(true) }), ctx)
}))
`
const dir = tempDir(join(tmpdir(), "shem-cf-t68-"))
const out = join(dir, "worker.mjs"), memory = join(dir, "memory.mjs")
const resolveDir = new URL("../src", import.meta.url).pathname
await build({ stdin: { contents: source, resolveDir, loader: "js" }, bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error" })
await build({ stdin: { contents: onMemory, resolveDir, loader: "js" }, bundle: true, format: "esm", platform: "node", target: "es2022", outfile: memory, logLevel: "error" })
const shemBin = new URL("../node_modules/shem/bin/shem.mjs", import.meta.url).pathname

// (the Worker's log, as its lines come)
let logged = ""
const options = (bindings) => ({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: tempDir(join(dir, "objects-")), bindings,
  handleRuntimeStdio: (stdout, stderr) => { stdout.on("data", (b) => { logged += b }); stderr.resume() }
})
/** The event lines a log holds (`shem-event {...}`), parsed. */
const eventsIn = (text) => text.split("\n").filter((l) => l.startsWith("shem-event {")).map((l) => JSON.parse(l.slice("shem-event ".length)))
/** An event without what differs between runs (its time, its handle). */
const shape = (e) => [e.actor, e.key, e.wire, e.method ?? null, e.end ?? null]
/** `shem` in a process of its own, to its end. */
const shem = (args, env = {}, cwd = dir) => new Promise((done) => {
  const child = spawn(process.execPath, [shemBin, ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...env } })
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
/** A GET with no credentials, by construction: no header at all, checked before it is sent. */
const getAnon = (path) => {
  const headers = new Headers()
  assert.equal(headers.has("authorization"), false, `getAnon(${path}) carries an Authorization header`)
  return mf.dispatchFetch(`http://shem${path}`, { headers, signal: AbortSignal.timeout(20000) })
}
const c1 = `/counter/${encodeURIComponent(`arg:${JSON.stringify({ start: 1 })}`)}`
/** The calls followed, through a handler (the Worker's, or one on memory). */
const calls = async (fetch) => {
  assert.equal(await (await fetch(`${c1}/next`, { method: "POST" })).text(), "2")
  assert.equal((await (await fetch(`/ticker/${encodeURIComponent("arg:")}/count`, { method: "POST", body: JSON.stringify({ to: 2 }) })).text()).trim().split("\n").length, 3)
}
try {
  let workerLines
  await check("T68-CF1 the Worker's GET /?events is 501 (Cache-Control: no-store; unsupported events, instead naming --wrangler) behind its verifier: 401 without the token; shem events --url exits 5 naming --wrangler", async () => {
    const r = await mf.dispatchFetch("http://shem/?events", { headers: { authorization: "Bearer inspect-token" } })
    assert.equal(r.status, 501)
    assert.equal(r.headers.get("cache-control"), "no-store")
    const body = await r.json()
    assert.equal(body.unsupported, "events")
    assert.match(body.instead, /shem events --wrangler <worker>.*wrangler tail/)
    assert.equal((await getAnon("/?events")).status, 401)
    const url = String(await mf.ready).replace(/\/$/, "")
    const cli = await shem(["events", "--url", url, "-H", "Authorization: Bearer inspect-token"])
    assert.equal(cli.code, 5, cli.err)
    assert.match(cli.err, /"unsupported":"events"[\s\S]*cannot stream its events here: use shem events --wrangler/)
  })
  await check("T68-CF2 each object logs each event as Shem's event log line: for the same calls (a counter's next, a ticker's stream) the lines GET /?events gives on memory, in order per actor", async () => {
    logged = ""
    await calls((path, init) => mf.dispatchFetch(`http://shem${path}`, init))
    for (const until = Date.now() + 10_000; eventsIn(logged).length < 6 && Date.now() < until;) await new Promise((go) => setTimeout(go, 50))
    workerLines = eventsIn(logged)
    const { start } = await import(memory)
    const handle = await start()
    const followed = await handle(new Request("http://shem/?events"))
    const reader = followed.body.pipeThrough(new TextDecoderStream()).getReader()
    await calls((path, init) => handle(new Request(`http://shem${path}`, init)))
    let text = ""
    while (text.split("\n").filter((l) => l !== "").length < 6) text += (await reader.read()).value
    await reader.cancel()
    const memoryLines = text.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l))
    const per = (ls, actor) => ls.filter((e) => e.actor === actor).map(shape)
    for (const actor of ["counter", "ticker"]) assert.deepEqual(per(workerLines, actor), per(memoryLines, actor), actor)
    assert.deepEqual(per(workerLines, "ticker").map((s) => s[2]), ["invoke", "element", "element", "end"])
    for (const e of workerLines) assert.ok(!Number.isNaN(Date.parse(e.at)) && typeof e.handle === "string")
  })
  await check("T68-CF3 shem events --wrangler <worker> (a stand-in wrangler printing those log lines as wrangler tail --format json prints invocations) prints the same lines, scoped", async () => {
    const fake = tempDir(join(dir, "bin-"))
    const tail = (lines) => JSON.stringify({ outcome: "ok", scriptName: "app", logs: lines.map((l) => ({ message: [`shem-event ${JSON.stringify(l)}`], level: "log", timestamp: 1 })), exceptions: [] }, null, 2)
    writeFileSync(join(dir, "tail.txt"), [tail(workerLines.filter((e) => e.actor === "counter")), tail(workerLines.filter((e) => e.actor === "ticker"))].join("\n") + "\n")
    writeFileSync(join(fake, "wrangler"), `#!/bin/sh\ncat ${JSON.stringify(join(dir, "tail.txt"))}\nsleep 30\n`)
    chmodSync(join(fake, "wrangler"), 0o755)
    const PATH = `${fake}:${process.env.PATH ?? ""}`
    const all = await shem(["events", "--wrangler", "app", "--limit", "6"], { PATH })
    assert.equal(all.code, 0, all.err)
    assert.deepEqual(all.out.map((l) => JSON.parse(l)), workerLines)
    const ticker = await shem(["events", "ticker", "--wrangler", "app", "--limit", "4"], { PATH })
    assert.deepEqual(ticker.out.map((l) => JSON.parse(l)), workerLines.filter((e) => e.actor === "ticker"))
  })
  await check("T404-CF1 a create over HTTP (POST /counter) logs one init line for the key it answers, as GET /?events gives one on memory (ticket 404)", async () => {
    const create = async (fetch) => {
      const r = await fetch("/counter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: 7 }) })
      const body = await r.text()
      assert.equal(r.status, 200, body)
      const { key } = JSON.parse(body)
      assert.match(key, /^create:/)
      return key
    }
    logged = ""
    const key = await create((path, init) => mf.dispatchFetch(`http://shem${path}`, init))
    const inits = () => eventsIn(logged).filter((e) => e.wire === "init" && e.actor === "counter" && e.key === key)
    for (const until = Date.now() + 10_000; inits().length === 0 && Date.now() < until;) await new Promise((go) => setTimeout(go, 50))
    assert.equal(inits().length, 1, `the Worker's log: ${logged}`)
    const { start } = await import(memory)
    const handle = await start()
    const followed = await handle(new Request("http://shem/?events"))
    const reader = followed.body.pipeThrough(new TextDecoderStream()).getReader()
    const onMemory = await create((path, init) => handle(new Request(`http://shem${path}`, init)))
    let text = ""
    while (!text.includes("\n")) text += (await reader.read()).value
    await reader.cancel()
    assert.deepEqual(text.split("\n").filter((l) => l !== "").map((l) => shape(JSON.parse(l))), [["counter", onMemory, "init", null, null]])
  })
  await mf.dispose()
  mf = new Miniflare(options({}))
  await check("T68-CF4 without a verifier, the Worker's GET /?events is 403 (inspection is not enabled)", async () => {
    const r = await getAnon("/?events")
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: "inspection is not enabled on this server" })
  })
} finally {
  console.error = saved
  await mf.dispose()
}
if (failed) process.exit(1)
