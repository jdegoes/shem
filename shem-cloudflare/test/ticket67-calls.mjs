// Ticket 67, on Miniflare: the Worker's `GET /?calls` lists the calls kept for later, behind the inspection gate
// (decision 496). One actor (`actor` and `key`) is read from its own object alone (its receipts, its alarm's timers, its
// stored sends), with no account API; anything wider asks every object Cloudflare's account REST API lists (List
// Namespaces, then List Objects), and without the API answers 501. Miniflare has no account API, so its outbound
// fetches are answered here by a stand-in that lists the objects Miniflare keeps on disk, as ticket65-actors.mjs does.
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
import { counter, desk, price } from "./app.js"
const hosted = host({ actors: [counter, desk], functions: price, api: apiFromEnv,
  inspection: (env) => env.SHEM_INSPECT_TOKEN === undefined ? undefined : Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
export class ShemActor extends hosted.ShemActor {}
export default { fetch: (request, env) => hosted.worker.fetch(request, env) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-t67-"))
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
// (a Worker with the verifier and no API; one with both; one with neither; over the same objects, in turn)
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
const one = `arg:${JSON.stringify({ start: 1 })}`
const counterPath = `/counter/${encodeURIComponent(one)}`
const later = { prefer: "respond-async", "content-type": "application/json" }
const at = "2099-01-01T00:00:00.000Z"
const atFn = "2099-01-02T00:00:00.000Z"
const page = async (query) => {
  const r = await get(`/?calls&${query}`, "inspect-token")
  assert.equal(r.status, 200, await r.clone().text())
  assert.equal(r.headers.get("cache-control"), "no-store")
  return r.json()
}
const shown = (c) => [c.kind, c.status, c.end, c.at, c.idempotencyKey]
try {
  let receipt
  await check("T67-CF1 with a verifier and no account API, GET /?calls for one actor lists, from its object alone, a submitted call ended with its receipt and key and a call at a time pending with its due time and key; listing twice is the same and the counter's state is as it was", async () => {
    const s = await post(`${counterPath}/next/receipts`, undefined, { "idempotency-key": "t67-submit" })
    assert.equal(s.status, 202, await s.clone().text())
    receipt = await s.json()
    assert.equal((await post(`${counterPath}/next/receipts/${encodeURIComponent(receipt.handle)}`)).status, 200)
    assert.equal((await post(`${counterPath}/next`, undefined, { ...later, "trigger-at": at, "idempotency-key": "t67-later" })).status, 202)
    const all = await page(`actor=counter&key=${encodeURIComponent(one)}&state=all`)
    assert.deepEqual(all.calls.map(shown), [["timed", "pending", undefined, at, "t67-later"], ["submitted", "ended", "result", undefined, "t67-submit"]])
    assert.deepEqual(all.calls[0].target, { actor: "counter", key: one, method: "next" })
    assert.deepEqual(all.calls[1].receipt, receipt, "the receipt, as submit answered it")
    assert.equal(all.next, null)
    assert.deepEqual((await page(`actor=counter&key=${encodeURIComponent(one)}`)).calls.map(shown), [all.calls[0]].map(shown), "pending: the call at a time")
    assert.deepEqual(await page(`actor=counter&key=${encodeURIComponent(one)}&state=all`), all, "listing again: the same")
    assert.equal((await (await get(counterPath, "inspect-token")).json()).state, 2, "the counter: start 1, next once")
  })
  await check("T67-CF2 without the account API, the whole application, an actor type and a function are 501 with Cache-Control: no-store, naming the API; a refused or missing token 401; a query it cannot read 400", async () => {
    for (const q of ["", "&actor=counter", "&fn=price"]) {
      const r = await get(`/?calls${q}`, "inspect-token")
      assert.equal(r.status, 501, q)
      assert.equal(r.headers.get("cache-control"), "no-store")
      const body = await r.json()
      assert.equal(body.unsupported, "calls")
      assert.match(body.instead, /CLOUDFLARE_ACCOUNT_ID|apiFromEnv/)
    }
    assert.equal((await get("/?calls", "wrong")).status, 401)
    assert.equal((await getAnon("/?calls")).status, 401)
    assert.equal((await get("/?calls&state=ended&kind=timed", "inspect-token")).status, 400)
    assert.equal((await get("/?calls&kind=open", "inspect-token")).status, 400)
  })
  await mf.dispose()
  mf = new Miniflare(options({ SHEM_INSPECT_TOKEN: "inspect-token", CLOUDFLARE_ACCOUNT_ID: "acc", SHEM_CLOUDFLARE_API_TOKEN: "api-token" }))
  await check("T67-CF3 with the account API, GET /?calls lists the whole application's kept calls from every object it lists (a function call at a time too), an actor's timed calls left out and said to be listed one actor at a time (decision 391), by actor type and function, paged by one each once, timed calls first by due time", async () => {
    assert.equal((await post("/fn/price", { item: "tea" }, { ...later, "trigger-at": atFn, "idempotency-key": "t67-fn" })).status, 202)
    const all = await page("state=all")
    assert.deepEqual(all.calls.map(shown), [["timed", "pending", undefined, atFn, "t67-fn"], ["submitted", "ended", "result", undefined, "t67-submit"]])
    assert.equal(all.actorTimers, "an actor's timed calls are listed one actor at a time: give actor and key")
    assert.deepEqual(all.calls[0].target, { fn: "price" })
    assert.deepEqual((await page("fn=price")).calls.map((c) => c.at), [atFn])
    assert.deepEqual((await page("actor=counter&state=all")).calls.map((c) => c.kind), ["submitted"])
    assert.deepEqual((await page("actor=desk&state=all")).calls, [])
    const paged = []
    let after = null
    for (let i = 0; i < 10; i++) {
      const p = await page(`state=all&limit=1${after === null ? "" : `&after=${encodeURIComponent(after)}`}`)
      paged.push(...p.calls)
      after = p.next
      if (after === null) break
    }
    assert.deepEqual(paged, all.calls)
    assert.ok(apiCalls.some((c) => c.includes("/namespaces/ns-shem/objects")), `List Objects asked: ${apiCalls.join(", ")}`)
  })
  await mf.dispose()
  mf = new Miniflare(options({}))
  await check("T67-CF4 without a verifier, GET /?calls is 403 (inspection is not enabled)", async () => {
    const r = await get("/?calls", "inspect-token")
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: "inspection is not enabled on this server" })
  })
} finally {
  console.error = saved
  await mf.dispose()
}
if (failed) process.exit(1)
