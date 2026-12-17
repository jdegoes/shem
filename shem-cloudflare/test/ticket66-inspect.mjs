// Ticket 66, on Miniflare: the Worker's `GET /<actor>/<key>` shows one actor, read-only, from its object's storage
// (its snapshot, its alarm's timers, its stored sends), behind the inspection gate (decision 496): the state the calls
// predict, as its Schema encodes it, a call triggered at a time in `timers`, 404 for a key never created (which stays
// 404), 403 without a verifier and 401 for a refused token; inspecting changes nothing (the document twice the same,
// the timer still there and the counter's state as it was).
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Http } from "shem"
import { host } from "./shem-cloudflare.js"
import { counter, desk, price } from "./app.js"
const hosted = host({ actors: [counter, desk], functions: price,
  inspection: (env) => env.SHEM_INSPECT_TOKEN === undefined ? undefined : Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t66-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const persist = tempDir(join(dir, "objects-"))
const options = (bindings) => ({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, bindings
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const saved = console.error
console.error = () => {}
let mf = new Miniflare(options({ SHEM_INSPECT_TOKEN: "inspect-token" }))
const post = (path, body, headers = {}) => mf.dispatchFetch(`http://shem${path}`, { method: "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) })
/** A GET with this token; one with no credentials is `getAnon` (no default: a token never sent by omission). */
const get = (path, token) => { assert.equal(typeof token, "string", `get(${path}): no token: use getAnon`); return mf.dispatchFetch(`http://shem${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) }) }
/** A GET with no credentials, by construction: no header at all, checked before it is sent. */
const getAnon = (path) => {
  const headers = new Headers()
  assert.equal(headers.has("authorization"), false, `getAnon(${path}) carries an Authorization header`)
  return mf.dispatchFetch(`http://shem${path}`, { headers, signal: AbortSignal.timeout(20000) })
}
const key = (o) => encodeURIComponent(`arg:${JSON.stringify(o)}`)
try {
  await check("T66-CF1 GET /counter/<key> shows the counter's state as the calls left it (start 1, next twice: 3), no mode, no open calls, its turn; a call triggered at a time in timers; the desk after its quote ended serves nothing; inspecting twice shows the same, and the counter is still at 3", async () => {
    for (let i = 0; i < 2; i++) assert.equal((await post(`/counter/${key({ start: 1 })}/next`)).status, 200)
    const at = "2099-01-01T00:00:00.000Z"
    const triggered = await post(`/counter/${key({ start: 1 })}/next`, undefined, { prefer: "respond-async", "trigger-at": at })
    assert.equal(triggered.status, 202)
    // (with its timer's id, ticket 71)
    const timer = triggered.headers.get("shem-timer")
    const r = await get(`/counter/${key({ start: 1 })}`, "inspect-token")
    assert.equal(r.status, 200, await r.clone().text())
    assert.equal(r.headers.get("cache-control"), "no-store")
    const doc = await r.json()
    assert.deepEqual({ ...doc, turn: typeof doc.turn }, { actor: "counter", key: 'arg:{"start":1}', turn: "number", readable: true, state: 3, mode: null, calls: [], serving: [], timers: [{ at, wire: "invoke", method: "next", timer }], outbox: [] })
    assert.deepEqual(await (await get(`/counter/${key({ start: 1 })}`, "inspect-token")).json(), doc, "the same document again")
    assert.equal((await post(`/desk/${encodeURIComponent("arg:")}/quote`, { item: "tea", wait: 5000 })).status, 200)
    const d = await (await get(`/desk/${encodeURIComponent("arg:")}`, "inspect-token")).json()
    assert.deepEqual([d.readable, d.serving, d.calls, d.mode], [true, [], [], null])
    // (the desk's quote called the counter {"start":0}: 1)
    assert.equal((await (await get(`/counter/${key({ start: 0 })}`, "inspect-token")).json()).state, 1)
    assert.equal(await (await post(`/counter/${key({ start: 1 })}/next`)).text(), "4", "inspecting changed nothing the counter holds")
  })
  await check("T66-CF2 a key never created (an arg: key never called, an unknown create: key) is 404 no actor with key, twice; a key the constructor refuses 400; an unknown type 404; a refused or missing token 401", async () => {
    for (let i = 0; i < 2; i++) {
      const r = await get(`/counter/${key({ start: 9 })}`, "inspect-token")
      assert.equal(r.status, 404)
      assert.deepEqual(await r.json(), { error: `no actor "counter" with key ${JSON.stringify('arg:{"start":9}')}` })
    }
    assert.equal((await get(`/counter/${encodeURIComponent("create:nope")}`, "inspect-token")).status, 404)
    assert.equal((await get(`/counter/${encodeURIComponent('arg:"x"')}`, "inspect-token")).status, 400)
    assert.equal((await get(`/nosuch/${encodeURIComponent("arg:")}`, "inspect-token")).status, 404)
    assert.equal((await get(`/counter/${key({ start: 1 })}`, "wrong")).status, 401)
    assert.equal((await getAnon(`/counter/${key({ start: 1 })}`)).status, 401)
  })
  await mf.dispose()
  mf = new Miniflare(options({}))
  await check("T66-CF3 without a verifier, GET /counter/<key> is 403 (inspection is not enabled)", async () => {
    const r = await get(`/counter/${key({ start: 1 })}`, "inspect-token")
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: "inspection is not enabled on this server" })
  })
} finally {
  console.error = saved
  await mf.dispose()
}
if (failed) process.exit(1)
