// Ticket 65, on Miniflare: the Worker's `GET /<actor>` lists an actor type's live actors through Cloudflare's account
// REST API (List Namespaces, then List Objects, paged by cursor), asking each object that has stored data for the actor
// it holds (`/name`), behind the inspection gate (decision 496). Miniflare has no account API, so its outbound fetches
// are answered here by a stand-in that lists the objects Miniflare keeps on disk (`durableObjectsPersist`: one SQLite
// file per object id), two a page, and checks the bearer token; the API's URL is the real one.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Layer } from "effect"
import { Http } from "shem"
import { host, apiFromEnv } from "./shem-cloudflare.js"
import { counter, desk, ticker, price } from "./app.js"
const hosted = host({ actors: [counter, desk, ticker], functions: price, api: apiFromEnv,
  inspection: (env) => env.SHEM_INSPECT_TOKEN === undefined ? undefined : Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t65-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "js" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const API = "https://api.cloudflare.com/client/v4"
const persist = tempDir(join(dir, "objects-"))
/** The object ids Miniflare keeps (one SQLite file each). */
const objectIds = () => readdirSync(persist, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith("ShemActor"))
  .flatMap((d) => readdirSync(join(persist, d.name)).filter((f) => /^[0-9a-f]{64}\.sqlite$/.test(f)).map((f) => f.slice(0, 64)))
const apiCalls = []
/** Cloudflare's account API, as far as the listing reads it. */
const api = async (request) => {
  const url = new URL(request.url)
  apiCalls.push(`${request.method} ${url.pathname}${url.search}`)
  if (!request.url.startsWith(API)) return new Response("not the API", { status: 404 })
  if (request.headers.get("authorization") !== "Bearer api-token") return Response.json({ success: false, errors: [{ message: "Authentication error" }] }, { status: 403 })
  const path = url.pathname.slice(new URL(API).pathname.length)
  if (path === "/accounts/acc/workers/durable_objects/namespaces")
    return Response.json({ success: true, result: [{ id: "ns-other", class: "Other", script: "x" }, { id: "ns-shem", class: "ShemActor", script: "app" }], result_info: { page: 1, total_pages: 1 } })
  if (path === "/accounts/acc/workers/durable_objects/namespaces/ns-shem/objects") {
    const ids = objectIds().sort()
    const from = Number(url.searchParams.get("cursor") ?? "0")
    const page = ids.slice(from, from + 2).map((id) => ({ id, hasStoredData: true }))
    return Response.json({ success: true, result: page, result_info: { count: page.length, cursor: from + 2 < ids.length ? String(from + 2) : "" } })
  }
  return Response.json({ success: false }, { status: 404 })
}
const options = (bindings) => ({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, bindings, outboundService: api
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const saved = console.error
console.error = () => {}
// (one Worker with the token and the API, one without either, over the same objects, in turn)
let mf = new Miniflare(options({ SHEM_INSPECT_TOKEN: "inspect-token", CLOUDFLARE_ACCOUNT_ID: "acc", SHEM_CLOUDFLARE_API_TOKEN: "api-token" }))
const post = (path, body) => mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) })
/** A GET with this token; one with no credentials is `getAnon` (no default: a token never sent by omission). */
const get = (path, token) => { assert.equal(typeof token, "string", `get(${path}): no token: use getAnon`); return mf.dispatchFetch(`http://shem${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) }) }
/** A GET with no credentials, by construction: no header at all, checked before it is sent. */
const getAnon = (path) => {
  const headers = new Headers()
  assert.equal(headers.has("authorization"), false, `getAnon(${path}) carries an Authorization header`)
  return mf.dispatchFetch(`http://shem${path}`, { headers, signal: AbortSignal.timeout(20000) })
}
const arg = (o) => `arg:${JSON.stringify(o)}`
// (a request of every route class the Worker serves, `/call` among them: its GET is the listing of a type named "call",
// so it reaches Http.handler's gate as every other GET does, src/shem-cloudflare.ts's `serve`)
const everyClass = ["/counter", "/nosuch", "/call", `/counter/${encodeURIComponent(arg({ start: 1 }))}`, "/?calls", "/?events", `/counter/${encodeURIComponent(arg({ start: 1 }))}/history`]
try {
  const created = []
  await check("T65-CF1 with an inspection verifier and the account API, GET /counter lists the counters only (no desk, ticker, function, call or lease object), in key order, with created no later than active and the turn; every POST route answers without the token", async () => {
    for (const start of [3, 1, 2]) assert.equal((await post(`/counter/${encodeURIComponent(arg({ start }))}/next`)).status, 200)
    for (const start of [10, 20]) { const r = await post("/counter", { start }); assert.equal(r.status, 200); created.push((await r.json()).key) }
    assert.equal((await post(`/desk/${encodeURIComponent("arg:")}/quote`, { item: "tea", wait: 5000 })).status, 200)
    assert.equal((await post(`/ticker/${encodeURIComponent("arg:")}/count`, { to: 2 })).status, 200)
    apiCalls.length = 0
    const r = await get("/counter", "inspect-token")
    assert.equal(r.status, 200, await r.clone().text())
    const body = await r.json()
    // (the desk's quote calls the counter {"start":0}, which it brings to life)
    const want = [arg({ start: 0 }), arg({ start: 1 }), arg({ start: 2 }), arg({ start: 3 }), ...created].sort()
    assert.deepEqual(body.actors.map((a) => a.key), want)
    assert.equal(body.actor, "counter")
    assert.equal(body.next, null)
    for (const a of body.actors) {
      assert.ok(typeof a.created === "string" && typeof a.active === "string" && a.created <= a.active, `${a.key}: created ${a.created}, active ${a.active}`)
      assert.equal(typeof a.turn, "number")
    }
    assert.ok(objectIds().length > want.length, `the namespace holds other objects too (${objectIds().length})`)
    assert.ok(apiCalls.some((c) => c.includes("/namespaces/ns-shem/objects?limit=10000&cursor=2")), `List Objects paged by its cursor: ${apiCalls.join(", ")}`)
  })
  await check("T65-CF2 following next, two a page, yields every counter exactly once, in key order", async () => {
    const keys = []
    let after = null
    for (let i = 0; i < 20; i++) {
      const r = await get(`/counter?limit=2${after === null ? "" : `&after=${encodeURIComponent(after)}`}`, "inspect-token")
      assert.equal(r.status, 200)
      const body = await r.json()
      keys.push(...body.actors.map((a) => a.key))
      after = body.next
      if (after === null) break
    }
    assert.deepEqual(keys, [arg({ start: 0 }), arg({ start: 1 }), arg({ start: 2 }), arg({ start: 3 }), ...created].sort())
  })
  await check("T65-CF3 a refused token is 401 and a missing one 401; an unknown type 404, a bad limit or cursor 400, all behind the gate", async () => {
    assert.equal((await get("/counter", "wrong")).status, 401)
    assert.equal((await getAnon("/counter")).status, 401)
    for (const path of everyClass) assert.equal((await getAnon(path)).status, 401, `${path} without credentials`)
    assert.equal((await get("/nosuch", "inspect-token")).status, 404)
    assert.equal((await get("/counter?limit=0", "inspect-token")).status, 400)
    assert.equal((await get("/counter?after=x", "inspect-token")).status, 400)
    assert.equal((await get("/counter/arg%3A/next", "inspect-token")).status, 405, "GET of a call route stays 405")
  })
  await mf.dispose()
  mf = new Miniflare(options({}))
  await check("T65-CF4 without a verifier, GET /counter is 403 (inspection is not enabled); calls answer as before", async () => {
    const r = await get("/counter", "inspect-token")
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: "inspection is not enabled on this server" })
    for (const path of everyClass) assert.equal((await getAnon(path)).status, 403, `${path} without a verifier`)
    assert.equal(await (await post(`/counter/${encodeURIComponent(arg({ start: 1 }))}/next`)).text(), "3")
  })
  await mf.dispose()
  mf = new Miniflare(options({ SHEM_INSPECT_TOKEN: "inspect-token" }))
  await check("T65-CF5 with a verifier and no account API, GET /counter is 501 with Cache-Control: no-store, naming the account id and API token", async () => {
    const r = await get("/counter", "inspect-token")
    assert.equal(r.status, 501)
    assert.equal(r.headers.get("cache-control"), "no-store")
    const body = await r.json()
    assert.deepEqual(Object.keys(body).sort(), ["error", "instead", "unsupported"])
    assert.equal(body.unsupported, "actors")
    assert.match(body.error, /account id and an API token/)
    assert.match(body.instead, /CLOUDFLARE_ACCOUNT_ID/)
  })
} finally {
  console.error = saved
  await mf.dispose()
}
if (failed) process.exit(1)
