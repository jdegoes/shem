// A caller over the Worker is taken as gone by one rule with one number, as on Effect Cluster
// (shem/internal/bounds.ts): each Worker request with calls open renews a lease every second, each call records its
// lease, and an object whose caller is cut off reads it. Once it has gone unrenewed for 10 s the call is fenced: a
// running invocation is interrupted and its record collected, what was kept for its caller deleted (so its producer
// goes on), and a caller that resumes hears interruption. A caller cut off while its lease is renewed keeps its call
// however long it is cut off, and hears every element once.
//
// Before, an object let a caller cut off go only after 15 minutes away, whatever its liveness: LS-1 fails on that code
// (nothing is fenced within the 30 s it waits) and so does LS-2 (the resumed caller heard the stream go on).
//
// Handshakes, not times: the actor's object answers what it keeps (`/keys`, each answer a request that wakes it, as any
// does); a lease's renewal is seen in its object (`/lease`); a time is measured only to show the fence came between
// the lease's 10 s and a bound far below 15 minutes.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { dispatch, newPoll, pollWith } from "./long-poll.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { withLongPoll } from "../test/long-poll-worker.mjs"
// (\`pour\`: \`first\` elements of \`size\` characters at its start, then \`count\` more of \`size\` for each it receives)
const Tap = Actor.define("lstap", { make: { name: Schema.String }, methods: {
  pour: { argument: { first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number } } })
const tap = Actor.implement(Tap)({
  methods: {
    pour: Method.implement(Tap.methods.pour)({
      on: {
        start: ({ argument, emit }) => Array.from({ length: argument.first }, () => emit("x".repeat(argument.size))),
        received: ({ element, emit }) => Array.from({ length: element.count }, () => emit("x".repeat(element.size)))
      }
    })
  }
})
const hosted = host({ actors: [tap] })
const flags = (globalThis.__lsFlags ??= { refuseUntil: 0, blockRenew: false })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    // (what the object keeps, after a request that wakes it: \`/exists\`, as any request does)
    if (url.pathname === "/keys") {
      const { name } = await request.clone().json()
      await super.fetch(new Request("https://shem/exists", { method: "POST", body: JSON.stringify({ name }) }))
      return Response.json(Object.fromEntries(await this.cut.storage.list()))
    }
    // (a caller that cannot renew its lease: its renewals refused)
    if (url.pathname === "/renew" && flags.blockRenew) return new Response("refused", { status: 503 })
    // (a caller cut off: its reconnects refused, as a request cut off is)
    if (url.pathname === "/reattach" && Date.now() < flags.refuseUntil) return new Response(new ReadableStream({ start: (c) => c.error(new Error("cut off")) }))
    return super.fetch(request)
  }
}
const objectOf = (name) => { const id = Actor.idFor(Tap)({ name }); return { name: id.actor + "/" + id.key, key: id.key } }
const to = (env, name, path, body = "{}") => env.SHEM.get(env.SHEM.idFromName(name)).fetch("https://shem" + path, { method: "POST", body })
// (its looks at an object answered as they change: \`/__poll\`, test/long-poll.mjs)
export default withLongPoll({
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const [, route, arg] = url.pathname.split("/").map(decodeURIComponent)
    if (route === "key") return new Response(objectOf(arg).key)
    if (route === "keys") { const o = objectOf(arg).name; return to(env, o, "/keys", JSON.stringify({ name: o })) }
    if (route === "evict") { try { await to(env, objectOf(arg).name, "/evict") } catch {} return new Response("evicted") }
    if (route === "lease") return to(env, "shem.lease/" + arg, "/leaseAt")
    if (route === "refuse") { flags.refuseUntil = Date.now() + Number(arg); return new Response("ok") }
    if (route === "blockrenew") { flags.blockRenew = arg === "1"; return new Response("ok") }
    return hosted.worker.fetch(request, env, ctx)
  }
})
`
const dir = tempDir(join(tmpdir(), "shem-cf-ls-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
/** What each check opened that is still open, closed as the check ends, passed or failed: each request aborted, its
 *  body ended, its answer cancelled. (Miniflare's dispose closes its dispatcher, which waits for every request still in
 *  flight: a check that failed with a stream open, its runtime gone, left the test waiting for ever.) */
const opened = new Set()
const closeOpened = () => { for (const close of opened) { try { close() } catch {} } opened.clear() }
/** `p`, failing with `what` once `ms` have passed: every wait here ends, and a hang reads as a failure. */
const within = (ms, what, p) => {
  let timer
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: not within ${ms / 1000} s`)), ms) })]).finally(() => clearTimeout(timer))
}
/** Miniflare disposed, within 60 s (a failure, not a hang, should it never finish). */
const teardown = async () => {
  closeOpened()
  try { await within(60_000, "Miniflare's dispose", mf.dispose()) } catch (e) { failed = true; console.log(`not ok - teardown\n  ${e?.message ?? e}`) }
}
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 30).join("\n  ")}`) }
  finally { closeOpened() }
}
const get = async (path) => (await dispatch(mf, `http://shem${path}`, { method: "POST", body: "{}", signal: AbortSignal.timeout(60_000) })).text()
const keys = async (name) => JSON.parse(await get(`/keys/${encodeURIComponent(name)}`))
const under = (kept, prefix) => Object.keys(kept).filter((k) => k.startsWith(prefix))
/** Wait until `ok` holds of what the object keeps (each look a long poll, answered as that changes; within `ms`). */
const until = async (name, ok, what, ms = 30_000) => {
  const deadline = Date.now() + ms
  const heard = newPoll()
  for (;;) {
    const kept = await pollWith(heard, () => keys(name))
    if (ok(kept)) return kept
    if (Date.now() > deadline) throw new Error(`${what}: never (keeps ${JSON.stringify(Object.keys(kept))})`)
  }
}
/** A pour over the Worker's HTTP route: its body sends elements as told, its answer read a line at a time. */
const open = async (name, first, size) => {
  const key = await get(`/key/${encodeURIComponent(name)}`)
  const encoder = new TextEncoder()
  let feed
  const body = new ReadableStream({ start: (c) => { feed = c } })
  feed.enqueue(encoder.encode(JSON.stringify({ argument: { first, size } }) + "\n"))
  const gone = new AbortController()
  const response = await mf.dispatchFetch(`http://shem/lstap/${encodeURIComponent(key)}/pour`, { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.any([AbortSignal.timeout(120_000), gone.signal]) })
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  opened.add(() => { try { feed.close() } catch {} void reader.cancel().catch(() => {}); gone.abort() })
  const decoder = new TextDecoder()
  let buffer = ""
  return {
    line: async () => {
      for (;;) {
        const i = buffer.indexOf("\n")
        if (i >= 0) { const l = buffer.slice(0, i); buffer = buffer.slice(i + 1); return JSON.parse(l) }
        const { value, done } = await reader.read()
        if (done) throw new Error(`the answer ended: ${buffer}`)
        buffer += decoder.decode(value, { stream: true })
      }
    },
    send: (count, size) => feed.enqueue(encoder.encode(JSON.stringify({ element: { count, size } }) + "\n")),
    close: async () => { try { feed.close() } catch {} await reader.cancel().catch(() => {}) }
  }
}
/** The lease the object keeps for its one call, once its caller has renewed it. */
const renewed = async (name) => {
  const kept = await until(name, (k) => under(k, "clease:").length === 1, "the call's lease kept")
  const lease = JSON.parse(JSON.stringify(kept[under(kept, "clease:")[0]]))
  const deadline = Date.now() + 30_000
  const heard = newPoll()
  for (;;) {
    if (typeof JSON.parse(await pollWith(heard, () => get(`/lease/${encodeURIComponent(lease)}`))) === "number") return lease
    if (Date.now() > deadline) throw new Error("the lease was never renewed")
  }
}

try {
  await check("LS-1 a caller cut off whose lease lapses is fenced 10 s on, not 15 minutes: its invocation interrupted, its record and what was kept for it deleted; resuming, it hears interruption", async () => {
    const name = "gone"
    const p = await open(name, 2, 1)
    assert.deepEqual([await p.line(), await p.line()], [{ element: "x" }, { element: "x" }])
    await renewed(name)
    // (the caller stalls: its renewals refused, its reconnects too; its object evicted, so it is cut off)
    await get("/refuse/600000")
    await get("/blockrenew/1")
    const stalled = Date.now()
    await get(`/evict/${encodeURIComponent(name)}`)
    p.send(2, 2)
    await until(name, (k) => under(k, "cout:").length > 0, "the elements answered while it was cut off, kept for it")
    await until(name, (k) => under(k, "clease:").length === 0 && under(k, "cout:").length === 0, "the call fenced", 40_000)
    const took = Date.now() - stalled
    assert.ok(took >= 9_000, `fenced ${took} ms after its last renewal, before its lease lapsed`)
    const kept = await keys(name)
    assert.deepEqual([...under(kept, "cel:"), ...under(kept, "caway:")], [], "the fenced invocation's record kept")
    // (it resumes: it hears interruption, not the stream going on)
    await get("/blockrenew/0")
    await get("/refuse/0")
    const last = await p.line()
    assert.deepEqual(last, { interrupted: true })
    await p.close()
  }).finally(() => Promise.all([get("/blockrenew/0"), get("/refuse/0")]))
  await check("LS-2 a caller cut off 12 s while its lease is renewed keeps its call, and hears every element once", async () => {
    const name = "back"
    const p = await open(name, 2, 1)
    assert.deepEqual([await p.line(), await p.line()], [{ element: "x" }, { element: "x" }])
    await renewed(name)
    await get("/refuse/12000")
    const cut = Date.now()
    await get(`/evict/${encodeURIComponent(name)}`)
    p.send(2, 2)
    // (the two answered while it was cut off are its third and fourth, numbered 2 and 3: kept for it, beside the first
    // two until their acknowledgement comes)
    await until(name, (k) => under(k, "cout:").some((c) => c.endsWith(":000000000000003")), "the elements answered while it was cut off, kept for it")
    // (past the lease's 10 s, still cut off: its lease, renewed, keeps its call)
    for (const heard = newPoll(); Date.now() - cut <= 11_000;) await pollWith(heard, () => keys(name))
    assert.equal(under(await keys(name), "clease:").length, 1, "the call kept")
    assert.deepEqual([await p.line(), await p.line()], [{ element: "xx" }, { element: "xx" }])
    p.send(1, 3)
    assert.deepEqual(await p.line(), { element: "xxx" })
    await p.close()
  })
} finally { await teardown(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
