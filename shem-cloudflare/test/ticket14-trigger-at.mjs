// Ticket 14, on Miniflare: a function's `triggerAt` (`Fn.client(F).triggerAt`), made by Effect code running on
// Cloudflare (a function's implementation, in its function object), is kept with that object's durable work (its
// storage and alarm) until the call has ended, as on SQLite: it runs at its time after its object is evicted, or after
// a restart of the whole runtime, once, with its key; one cut off mid-run runs again, with the same key. (It ran in the
// function object's memory, a fiber sleeping until its time, so an eviction or a restart before then lost it.) A call
// with a key is kept and run in the object that keeps its function's table of calls by key (decision 1042, ticket 118
// F3), so the checks evict that object.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Call, Idempotency, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// the triggered function: each run recorded (its argument, its key, whether it finished), in the object's isolate
const Note = Fn.define("note14cf", { argument: { n: Schema.Number, wait: Schema.Number }, result: Schema.Number })
const note = Fn.implement(Note)(({ n, wait }) => Effect.gen(function* () {
  const run = { n, key: yield* Effect.service(Idempotency.IdempotencyKey), done: false }
  ;(globalThis.__runs14 ??= []).push(run)
  // (a call's first run waits its wait; a run of it again, at most 50 ms: T14-CF2's first run outlasts the watchdog)
  const again = (globalThis.__ran14 ??= new Set()).has(n)
  globalThis.__ran14.add(n)
  if (wait > 0) yield* Effect.sleep(again ? Math.min(wait, 50) : wait)
  run.done = true
  return n
}))
// the function that triggers it: Effect code on Cloudflare, in its caller's function object
const Plan = Fn.define("plan14cf", { argument: { n: Schema.Number, after: Schema.Number, wait: Schema.Number }, result: Schema.String })
const plan = Fn.implement(Plan)(({ n, after, wait }) =>
  Effect.as(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(Date.now() + after), { n, wait }), "t14-key-" + n), "planned")).pipe(Layer.provide(note))
const Kick = Actor.define("kick14cf", { make: { k: Schema.String }, methods: { go: { argument: { n: Schema.Number, after: Schema.Number, wait: Schema.Number }, result: Schema.String } } })
const kick = Actor.implement(Kick)({
  methods: { go: Method.implement(Kick.methods.go)({ calls: { plan: Call.one(Plan) }, on: {
    start: ({ argument, request }) => [request.plan(argument)],
    response: { plan: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } } }) }
})
const hosted = host({ actors: [kick], functions: Layer.merge(plan, note) })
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
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runs14 ?? []))
    if (url.pathname.startsWith("/evict/")) {
      try { await env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/evict/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-t14-"))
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
const post = async (mf, path, body = "", ms = 10000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const runs = async (mf) => JSON.parse((await post(mf, "/runs")).slice(4))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** The function object that keeps the table of calls by key of function `name`, and runs its calls with a key
 *  (decision 1042: `fnKeyedObjectName`, its calls' scope "", a key its caller gave). */
const keyedObject = (name) => `shem.fn/${createHash("sha256").update(`key:${JSON.stringify([name, ""])}`).digest("hex")}`
const go = (mf, key, argument) => post(mf, `/kick14cf/${encodeURIComponent(key)}/go`, JSON.stringify(argument))
const saved = console.error
try {
  console.error = () => {}
  {
    const mf = make()
    try {
      await check("T14-CF1 a function's triggerAt made on Cloudflare runs at its time after its object is evicted, once, with its key", async () => {
        const key = 'arg:{"k":"a"}'
        const at = Date.now() + 600
        assert.equal(await go(mf, key, { n: 1, after: 600, wait: 0 }), '200 "planned"')
        // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
        const early = await runs(mf)
        if (Date.now() < at) assert.deepEqual(early, [], "the control: it is not due yet")
        assert.equal(await post(mf, `/evict/${encodeURIComponent(keyedObject("note14cf"))}`), "200 evicted")
        await sleep(1400)
        assert.deepEqual(await runs(mf), [{ n: 1, key: "t14-key-1", done: true }], "a triggerAt whose object was evicted before its time was lost")
        await sleep(600)
        assert.equal((await runs(mf)).length, 1, "it ran again")
      })
      await check("T14-CF2 a function's triggerAt cut off mid-run by an eviction runs again, with the same key, then no more", async () => {
        const key = 'arg:{"k":"b"}'
        const before = (await runs(mf)).length
        // (a call with a key runs in the object that keeps its function's table, decision 1042: that object is evicted.
        // Miniflare's eviction cuts off the object, not the run in its isolate: a run that finished there records its
        // end in the table, and its call hears that end, never running twice. So the first run waits past the
        // watchdog, 20 s, as a run cut off would never end; the run of it again ends at once)
        assert.equal(await go(mf, key, { n: 2, after: 50, wait: 20000 }), '200 "planned"')
        await sleep(300)
        const started = (await runs(mf)).slice(before)
        assert.deepEqual(started, [{ n: 2, key: "t14-key-2", done: false }], "the control: it started and had not finished")
        assert.equal(await post(mf, `/evict/${encodeURIComponent(keyedObject("note14cf"))}`), "200 evicted")
        // the watchdog alarm (ten seconds) runs it again; within fifteen
        let again = []
        const t0 = Date.now()
        while (Date.now() - t0 < 15000) {
          await sleep(200)
          again = (await runs(mf)).slice(before)
          if (again.length >= 2 && again[1].done) break
        }
        assert.equal(again.length, 2, `a triggerAt cut off mid-run was not run again: ${JSON.stringify(again)}`)
        assert.deepEqual(again[1], { n: 2, key: "t14-key-2", done: true })
        await sleep(1000)
        assert.equal((await runs(mf)).slice(before).length, 2, "a finished triggerAt ran again")
      })
    } finally { await mf.dispose() }
  }
  await check("T14-CF3 a function's triggerAt due after a restart of the runtime runs once, with its key", async () => {
    const persist = join(dir, "state")
    const key = 'arg:{"k":"c"}'
    const first = make(persist)
    try {
      assert.equal(await go(first, key, { n: 3, after: 1500, wait: 0 }), '200 "planned"')
      assert.deepEqual(await runs(first), [], "the control: it is not due before the restart")
    } finally { await first.dispose() }
    const second = make(persist)
    try {
      // (nothing touches the function object: its alarm wakes it)
      let seen = []
      const t0 = Date.now()
      while (Date.now() - t0 < 6000 && seen.length === 0) { await sleep(200); seen = await runs(second) }
      assert.deepEqual(seen, [{ n: 3, key: "t14-key-3", done: true }], "a triggerAt due after a restart was lost")
      await sleep(800)
      assert.equal((await runs(second)).length, 1, "it ran again")
    } finally { await second.dispose() }
  })
} finally { console.error = saved; rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
