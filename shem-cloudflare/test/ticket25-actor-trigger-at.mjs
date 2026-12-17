// Ticket 25, on Miniflare: the Worker keeps an actor method's call triggered at a time over HTTP. It answers
// `POST /<actor>/<key>/<method>` with `Prefer: respond-async` and `Trigger-At` (an RFC 3339 time) by running
// `Http.handler` over its own provider, whose `trigger` with a time is a timer in the actor's object (decision 403): 202
// once kept; 400 for a time that is none, a method that streams, or an argument that does not decode. Sent by hand (a
// curl-style fetch; nothing is left waiting on the caller's side), the call runs exactly once, at or after its time,
// with the key from `Idempotency-Key`, after an eviction of the actor's object and after a restart of the runtime
// before its time. The method's key is seen through the key its request to a function derives from it (the same key
// derives the same one on any actor: `shem/test/idempotency.ts`), compared with a control call's. Through
// `Http.provider` too (`Actor.client(A).m.triggerAt`, its caller gone once it returns: T25-CF4).
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Effect, Layer, Schema } from "effect"
import { Actor, Http, Idempotency, ShemProvider } from "shem"
import { tempDir } from "./temp.mjs"

// (the client's view of the Worker's actor type, for Http.provider: T25-CF4)
const Clerk = Actor.define("clerk25cf", { make: { id: Schema.String }, methods: { note: { argument: { n: Schema.Number }, result: Schema.Number }, ticks: { emits: Schema.Number } } })

const source = `
import { Effect, Exit, Schema } from "effect"
import { Actor, Call, Fn, Idempotency, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// (each run of the function the method requests: its argument, its key, its time, in the isolate every object shares)
const Record = Fn.define("record25cf", { argument: { n: Schema.Number }, result: Schema.Number })
const record = Fn.implement(Record)(({ n }) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (key) => {
  ;(globalThis.__runs25 ??= []).push({ n, key, at: Date.now() })
  return n
}))
const Clerk = Actor.define("clerk25cf", { make: { id: Schema.String }, methods: { note: { argument: { n: Schema.Number }, result: Schema.Number }, ticks: { emits: Schema.Number } } })
const clerk = Actor.implement(Clerk)({
  methods: {
    note: Method.implement(Clerk.methods.note)({
      calls: { rec: Call.one(Record) },
      on: { start: ({ argument, request }) => [request.rec({ n: argument.n })], response: { rec: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : undefined } }
    }),
    ticks: Method.implement(Clerk.methods.ticks)({ on: { start: ({ emit, succeed }) => [emit(1), succeed()] } })
  }
})
const hosted = host({ actors: [clerk], functions: record })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    if (new URL(request.url).pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runs25 ?? []))
    if (url.pathname.startsWith("/evict/")) {
      try { await env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/evict/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-t25-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const make = (persist) => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }, ...(persist ? { durableObjectsPersist: persist } : {})
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (mf, path, body, headers = {}) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", headers, body, signal: AbortSignal.timeout(10000) })
  return { status: r.status, text: await r.text() }
}
/** A 202 answering a call triggered at a time for the actor of `id`: its body the timer's reference (ticket 71). */
const kept = (got, id) => {
  assert.equal(got.status, 202, got.text)
  const ref = JSON.parse(got.text)
  assert.deepEqual(ref, { actor: { actor: "clerk25cf", key: `arg:${JSON.stringify({ id })}` }, method: "note", timer: ref.timer })
  assert.match(ref.timer, /^t-/)
}
const runs = async (mf) => JSON.parse((await post(mf, "/runs", "")).text)
/** The path of `clerk25cf`'s method for the actor of `id`. */
const path = (id, method) => `/clerk25cf/${encodeURIComponent(`arg:${JSON.stringify({ id })}`)}/${method}`
const objectOf = (id) => `clerk25cf/arg:${JSON.stringify({ id })}`
/** The key the method's request derives from `key`: a control call's, on another actor, awaited. */
const derived = async (mf, key) => {
  const before = (await runs(mf)).length
  assert.deepEqual(await post(mf, path(`control-${key}`, "note"), JSON.stringify({ n: -1 }), { "idempotency-key": key }), { status: 200, text: "-1" })
  const got = (await runs(mf)).slice(before)
  assert.equal(got.length, 1, "the control ran once")
  assert.ok(got[0].key !== undefined && got[0].key !== key)
  return got[0].key
}
/** The route sent by hand, as curl sends it: answered, and nothing left waiting on the caller's side. */
const trigger = (mf, id, n, at, key) => post(mf, path(id, "note"), JSON.stringify({ n }), { prefer: "respond-async", "trigger-at": new Date(at).toISOString(), "idempotency-key": key })
/** The runs of `n`, as seen once `ms` has passed after `from`. */
const ranOf = async (mf, n) => (await runs(mf)).filter((r) => r.n === n)

const saved = console.error
try {
  console.error = () => {}
  {
    const mf = make()
    try {
      await check("T25-CF1 the route by hand: 202 once kept; 400 for Trigger-At soon, a streaming method, an argument that does not decode; none of those runs", async () => {
        const at = Date.now() + 400
        kept(await trigger(mf, "a", 1, at, "t25-cf-hand"), "a")
        assert.equal((await post(mf, path("a", "note"), JSON.stringify({ n: 2 }), { prefer: "respond-async", "trigger-at": "soon" })).status, 400)
        // (the protocol's headers, as Http.handler answers: Preference-Applied on every respond-async 202, and the time
        // kept echoed as toISOString prints it; Trigger-At read strictly as RFC 3339, so "1" is no time)
        for (const [headers, echo] of [[{ prefer: "respond-async", "trigger-at": "2099-12-24 10:00:00+01:00" }, "2099-12-24T09:00:00.000Z"], [{ prefer: "respond-async" }, null]]) {
          const r = await mf.dispatchFetch(`http://shem${path("z", "note")}`, { method: "POST", headers, body: JSON.stringify({ n: 99 }), signal: AbortSignal.timeout(10000) })
          await r.text()
          assert.deepEqual([r.status, r.headers.get("preference-applied"), r.headers.get("trigger-at")], [202, "respond-async", echo])
        }
        // (the one triggered now has run before the checks below count runs)
        for (let i = 0; i < 100 && (await ranOf(mf, 99)).length === 0; i++) await sleep(20)
        assert.ok((await ranOf(mf, 99)).length > 0, "the respond-async call without Trigger-At did not run in 2 s")
        assert.equal((await post(mf, path("a", "note"), JSON.stringify({ n: 2 }), { prefer: "respond-async", "trigger-at": "1" })).status, 400)
        assert.equal((await post(mf, path("a", "ticks"), "", { prefer: "respond-async", "trigger-at": new Date(at).toISOString() })).status, 400)
        assert.equal((await post(mf, path("a", "note"), JSON.stringify({ n: "x" }), { prefer: "respond-async", "trigger-at": new Date(at).toISOString() })).status, 400)
        // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
        const early1 = await ranOf(mf, 1)
        if (Date.now() < at) assert.deepEqual(early1, [], "the control: it is not due yet")
        await sleep(1200)
        const want = await derived(mf, "t25-cf-hand")
        const seen = await ranOf(mf, 1)
        assert.deepEqual(seen.map((r) => r.key), [want], `not run once with its key: ${JSON.stringify(seen)}`)
        assert.ok(seen[0].at >= at - 5, `it ran before its time: ${seen[0].at - at} ms`)
        assert.equal((await runs(mf)).filter((r) => r.n === 2).length, 0, "a refused call ran")
      })
      await check("T25-CF2 the caller gone at once and the actor's object evicted before the time: run exactly once, at or after its time, with its key", async () => {
        const want = await derived(mf, "t25-cf-evict")
        const at = Date.now() + 800
        kept(await trigger(mf, "b", 3, at, "t25-cf-evict"), "b")
        assert.equal((await post(mf, `/evict/${encodeURIComponent(objectOf("b"))}`, "")).text, "evicted")
        // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
        const early3 = await ranOf(mf, 3)
        if (Date.now() < at) assert.deepEqual(early3, [], "the control: it is not due yet")
        await sleep(1600)
        const seen = await ranOf(mf, 3)
        assert.deepEqual(seen.map((r) => r.key), [want], `not run once with its key after the eviction: ${JSON.stringify(seen)}`)
        assert.ok(seen[0].at >= at - 5, `it ran before its time: ${seen[0].at - at} ms`)
        await sleep(800)
        assert.equal((await ranOf(mf, 3)).length, 1, "it ran again")
      })
      await check("T25-CF4 through Http.provider, the caller gone once Actor.client(A).m.triggerAt returns: run exactly once, at or after its time, with its key", async () => {
        const want = await derived(mf, "t25-cf-provider")
        let alive = true
        const layer = ShemProvider.remote({ actors: [Clerk] }).pipe(Layer.provideMerge(Http.provider("http://shem", {
          fetch: async (input, init) => { if (!alive) throw new Error("this process has ended"); return mf.dispatchFetch(input, init) }
        })))
        const at = Date.now() + 800
        await Effect.runPromise(Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: "d" }).note.triggerAt(new Date(at), { n: 5 }), "t25-cf-provider"), layer))
        alive = false
        // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
        const early5 = await ranOf(mf, 5)
        if (Date.now() < at) assert.deepEqual(early5, [], "the control: it is not due yet")
        await sleep(1600)
        const seen = await ranOf(mf, 5)
        assert.deepEqual(seen.map((r) => r.key), [want], `not run once with its key: ${JSON.stringify(seen)}`)
        assert.ok(seen[0].at >= at - 5, `it ran before its time: ${seen[0].at - at} ms`)
        await sleep(800)
        assert.equal((await ranOf(mf, 5)).length, 1, "it ran again")
      })
    } finally { await mf.dispose() }
  }
  await check("T25-CF3 the runtime restarted before the time: run exactly once after, at or after its time, with its key", async () => {
    const persist = join(dir, "state")
    const first = make(persist)
    let want, at
    try {
      want = await derived(first, "t25-cf-restart")
      at = Date.now() + 1500
      kept(await trigger(first, "c", 4, at, "t25-cf-restart"), "c")
      assert.deepEqual(await ranOf(first, 4), [], "the control: it is not due before the restart")
    } finally { await first.dispose() }
    const second = make(persist)
    try {
      // (nothing touches the actor's object: its alarm wakes it)
      let seen = []
      const t0 = Date.now()
      while (Date.now() - t0 < 8000 && seen.length === 0) { await sleep(200); seen = await ranOf(second, 4) }
      assert.deepEqual(seen.map((r) => r.key), [want], `a call triggered at a time and due after a restart was lost: ${JSON.stringify(seen)}`)
      assert.ok(seen[0].at >= at - 5, `it ran before its time: ${seen[0].at - at} ms`)
      await sleep(1000)
      assert.equal((await ranOf(second, 4)).length, 1, "it ran again")
    } finally { await second.dispose() }
  })
} finally { console.error = saved; rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
