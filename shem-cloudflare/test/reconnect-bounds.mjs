// A caller over HTTP whose function object is evicted mid-call reconnects, on Miniflare: every way that can end is
// bounded and correct. The call's end, answered while no caller is connected (the call run again by the object's
// watchdog alarm while every reconnect is refused), is kept in the object's storage with the end itself, so a caller
// reconnecting more than a minute later, or after a second eviction between the end and the reconnect, hears the real
// end. A caller that cannot reach its object for its mid-call bound (set here on `host` to 100 s, past RB-CF1's 75 s of
// refusals; 60 s by default, mid-call-bound.mjs) hears Unavailable (Unconfirmed, ran:
// 500 with its body), as a caller whose callee never starts does on every provider, and does not wait for ever (it
// heard interruption, 409, before the first-call bound, test/start-bound.mjs); the caller then has no call open, its
// lease is no longer renewed, and 10 s on the call is fenced, as on Effect Cluster once a caller's lease lapses
// (shem/internal/bounds.ts). (The end was held a minute in the object's memory only: a reconnect after the minute, or
// after a second eviction, heard interruption although the call had succeeded. Then the call went on to its end once
// its caller gave up, its caller taken as gone only 15 minutes on.)
//
// The three checks run at once (the last takes about four and a half minutes). Each prints `ok - <name>` or `not ok - <name>`;
// any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Schema } from "effect"
import { Fn, Idempotency } from "shem"
import { host } from "./shem-cloudflare.js"
const Slow = Fn.define("slowrb", { argument: { id: Schema.String, millis: Schema.Number }, result: Schema.String })
const slow = Fn.implement(Slow)(({ id, millis }) => Effect.suspend(() => {
  const run = { id, done: false }
  ;(globalThis.__runsRb ??= []).push(run)
  return Effect.as(Effect.sleep(millis), "slept").pipe(Effect.tap(() => Effect.sync(() => { run.done = true })))
}))
const hosted = host({ actors: [], functions: slow, midCallBound: "100 seconds" })
// (by the id a call's argument names: its function object, so this test can evict it, and until when a reconnect to
// it is refused: answered with a body that fails at once, as a request cut off is)
const objects = (globalThis.__objectsRb ??= new Map())
const handles = (globalThis.__handlesRb ??= new Map())
const refused = (globalThis.__refusedRb ??= new Map())
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/fncall") { const w = (await request.clone().json()).wire; objects.set(w.argument.id, this.cut.id.toString()); handles.set(w.handle, w.argument.id) }
    if (url.pathname === "/fnattach") {
      const id = handles.get((await request.clone().json()).handle)
      if (Date.now() < (refused.get(id) ?? 0)) return new Response(new ReadableStream({ start: (c) => c.error(new Error("cut off")) }))
    }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runsRb ?? []))
    if (url.pathname.startsWith("/refuse/")) { const [id, ms] = url.pathname.slice("/refuse/".length).split("/"); refused.set(id, Date.now() + Number(ms)); return new Response("refused") }
    if (url.pathname.startsWith("/evictfn/")) { try { await env.SHEM.get(env.SHEM.idFromString(objects.get(url.pathname.slice("/evictfn/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {} return new Response("evicted") }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-rb-"))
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
const report = (name, e) => {
  if (e === undefined) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (path, body = "", ms = 10000) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
  return { status: r.status, text: await r.text() }
}
const runs = async (id) => JSON.parse((await post("/runs")).text).filter((r) => r.id === id)
/** A call of `id` whose function object is evicted 300 ms in, every reconnect refused for `refuse` ms; `between` runs
 *  while it waits. Its answer, and how long it took. */
const cutOff = async (id, refuse, between = async () => {}, millis = 800) => {
  const t0 = Date.now()
  const answer = post("/fn/slowrb", JSON.stringify({ id, millis }), 400000)
  await sleep(300)
  assert.equal((await post(`/refuse/${id}/${refuse}`)).text, "refused")
  assert.equal((await post(`/evictfn/${id}`)).text, "evicted")
  await between()
  const got = await answer
  return { got, took: Date.now() - t0 }
}
/** Until the call of `id` has run again to its end (the watchdog alarm, ten seconds after the eviction). */
const ranAgain = async (id) => {
  const t0 = Date.now()
  while (Date.now() - t0 < 20000) { const r = await runs(id); if (r.length >= 2 && r[1].done) return; await sleep(250) }
  throw new Error(`not run again: ${JSON.stringify(await runs(id))}`)
}
const saved = console.error
try {
  console.error = () => {}
  const checks = [
    ["RB-CF1 a caller reconnecting more than a minute after its call ended hears the call's real end, kept in storage", async () => {
      const { got, took } = await cutOff("late", 75000)
      assert.deepEqual(got, { status: 200, text: '"slept"' })
      assert.ok(took >= 70000, `it reconnected after ${took} ms, not past the minute`)
      assert.deepEqual((await runs("late")).map((r) => r.done), [false, true], "the call ran again to its end before the reconnect")
    }],
    ["RB-CF2 an object evicted again between the call's end and the caller's reconnect: the caller hears the real end", async () => {
      const { got, took } = await cutOff("twice", 25000, async () => {
        await ranAgain("twice")
        await sleep(500)
        assert.equal((await post("/evictfn/twice")).text, "evicted")
      })
      assert.deepEqual(got, { status: 200, text: '"slept"' })
      assert.ok(took >= 20000, `it reconnected after ${took} ms, before the second eviction`)
      assert.equal((await runs("twice")).length, 2, "the call ran a third time")
    }],
    ["RB-CF3 a caller that cannot reach its object for its mid-call bound, set on host to 100 s, hears Unavailable, Unconfirmed, ran, and waits no longer; its lease then lapses, and the call is fenced: it never reaches its end, nor runs again", async () => {
      // (the call takes four minutes: run again by the alarm ten seconds in, it is still running when its caller gives up)
      const { got, took } = await cutOff("never", 3_600_000, async () => {}, 240_000)
      assert.equal(got.status, 500, got.text)
      const u = JSON.parse(got.text).unavailable
      assert.deepEqual([u?.kind, u?.name, u?.reason?._tag, u?.ran], ["function", "slowrb", "Unconfirmed", true], got.text)
      // (no sooner than the bound set, counted from the eviction 300 ms in, and before the call's own end)
      assert.ok(took >= 100_300 && took < 240000, `it gave up after ${took} ms`)
      assert.deepEqual((await runs("never")).map((r) => r.done), [false, false], "the call run again is not still under way when its caller gives up")
      await sleep(Math.max(0, 265_000 - took))
      assert.deepEqual((await runs("never")).map((r) => r.done), [false, false], "the call was not fenced once its caller's lease lapsed, or ran a third time")
    }]
  ]
  await Promise.all(checks.map(async ([name, f]) => { try { await f(); report(name) } catch (e) { report(name, e) } }))
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
