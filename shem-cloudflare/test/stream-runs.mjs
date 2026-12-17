// A function call's runs and their caller over HTTP, on Miniflare: no wait without end, and no run going on unheard.
// - A run holding all it may for its caller waits for acknowledgements. The Worker sends one again, backing off, until
//   its object takes it, and acknowledges what it has had as it reconnects, so a run whose acknowledgements were lost
//   goes on. (They were sent five times, then dropped: a run full of elements its caller already had, waiting with the
//   caller attached, waited for ever, and so did its caller.)
// - A caller that hears interruption because the run it heard from was lost and the call ran again interrupts the
//   call: the later run stops at once, its call is forgotten, and no further run begins after another eviction. (The
//   caller detached and the run went on to its end unheard; and a detach held only for the run under way, so a later
//   one could wait 15 minutes for a caller long gone.)
// - A run that has ended but whose call its object could not yet forget (the storage refused the write keeping its
//   end) is not run again: the forgetting is tried again until it is stored. (The call stayed kept, and the object's
//   watchdog alarm ran it a second time after its caller had its end.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn } from "shem"
import { host } from "./shem-cloudflare.js"
// (\`count\` elements of \`size\` characters, a pause of 2 ms before each, then its end; each run recorded: how many it
// has yielded, and whether it reached its end)
const Many = Fn.define("manysr", { argument: { id: Schema.String, count: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.Number })
const many = Fn.implement(Many)(({ id, count, size }) => Ch.suspend(() => {
  const run = { id, done: false, yielded: 0 }
  ;(globalThis.__runsSr ??= []).push(run)
  return Ch.fromAsyncIterable((async function* () {
    const filler = "x".repeat(Math.max(0, size - 8))
    for (let i = 0; i < count; i++) { await new Promise((r) => setTimeout(r, 2)); run.yielded = i + 1; yield String(i).padStart(8, "0") + filler }
    run.done = true
    return count
  })(), (e) => e)
}))
const hosted = host({ actors: [], functions: many })
const objects = (globalThis.__objectsSr ??= new Map())
const handles = (globalThis.__handlesSr ??= new Map())
// (by a call's id: until when its object refuses acknowledgements (500); after how many lines its first answer is cut
// off (the object's run going on, its caller no longer reading it); how many writes keeping an end the storage refuses)
const plan = (globalThis.__planSr ??= { acksUntil: new Map(), cutAfter: new Map(), refuseEnds: new Map(), refused: 0 })
const endOf = (a) => Object.keys(a).map((x) => x.startsWith("cend:") ? handles.get(x.slice("cend:".length)) : undefined).find((id) => (plan.refuseEnds.get(id) ?? 0) > 0)
const guarded = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    const id = typeof a === "object" && a !== null ? endOf(a) : undefined
    if (id !== undefined) { plan.refuseEnds.set(id, plan.refuseEnds.get(id) - 1); plan.refused++; throw new Error("the storage is busy (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    this.raw = state
  }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.raw.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/keys") return Response.json([...(await this.raw.storage.list()).keys()])
    if (url.pathname === "/ack") {
      const acks = (await request.clone().json()).acks
      if (acks.some((a) => Date.now() < (plan.acksUntil.get(handles.get(a.handle)) ?? 0))) return new Response("busy", { status: 500 })
    }
    if (url.pathname === "/fncall") {
      const w = (await request.clone().json()).wire
      objects.set(w.argument.id, this.raw.id.toString()); handles.set(w.handle, w.argument.id)
      const cut = plan.cutAfter.get(w.argument.id)
      if (cut !== undefined) {
        // (its first \`cut\` lines passed on, then the answer fails, as a connection lost; what the object sends after
        // is not read, nor cancelled: the object's run goes on, and its caller reconnects)
        const r = await super.fetch(request)
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
        let lines = 0, rest = ""
        return new Response(new ReadableStream({
          pull: async (c) => {
            if (lines >= cut) { c.error(new Error("cut off")); return }
            const { done, value } = await reader.read()
            if (done) { c.close(); return }
            const parts = (rest + value).split("\\n")
            rest = parts.pop() ?? ""
            for (const l of parts) { if (lines < cut) { c.enqueue(new TextEncoder().encode(l + "\\n")); lines++ } }
          }
        }), { headers: r.headers })
      }
    }
    return super.fetch(request)
  }
}
const toObject = (env, id, path) => env.SHEM.get(env.SHEM.idFromString(objects.get(id))).fetch("https://shem" + path, { method: "POST", body: "{}" })
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runsSr ?? []))
    if (url.pathname === "/plan") {
      const p = await request.json()
      if (p.acks) plan.acksUntil.set(p.acks.id, Date.now() + p.acks.ms)
      if (p.cut) plan.cutAfter.set(p.cut.id, p.cut.lines)
      if (p.refuseEnds) plan.refuseEnds.set(p.refuseEnds.id, p.refuseEnds.n)
      return new Response(String(plan.refused))
    }
    if (url.pathname.startsWith("/evictfn/")) { try { await toObject(env, url.pathname.slice("/evictfn/".length), "/evict") } catch {} return new Response("evicted") }
    if (url.pathname.startsWith("/fnkeys/")) return toObject(env, url.pathname.slice("/fnkeys/".length), "/keys")
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-sr-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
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
// (the whole answer, body included, within `ms`: a run that never goes on fails the check, rather than hang it)
const post = async (path, body = "", ms = 10000) => {
  let timer
  const late = new Promise((r) => { timer = setTimeout(() => r({ status: 0, text: `no whole answer in ${ms / 1000} s` }), ms) })
  const answer = (async () => {
    try {
      const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
      return { status: r.status, text: await r.text() }
    } catch (e) { return { status: 0, text: `no answer in ${ms / 1000} s: ${e?.message ?? e}` } }
  })()
  try { return await Promise.race([answer, late]) } finally { clearTimeout(timer) }
}
const runs = async (id) => JSON.parse((await post("/runs")).text).filter((r) => r.id === id)
const plan = (p) => post("/plan", JSON.stringify(p))
const fnKeys = async (id) => JSON.parse((await post(`/fnkeys/${id}`)).text)
/** The caller's answer: `count` elements of `size` characters, each once, in order, then the end. */
const whole = (got, count) => {
  assert.equal(got.status, 200, got.text.slice(0, 300))
  const lines = got.text.trim().split("\n")
  assert.equal(lines.length, count + 1, got.text.slice(-300))
  lines.slice(0, count).forEach((l, i) => assert.equal(JSON.parse(l).element.slice(0, 8), String(i).padStart(8, "0"), `element ${i}`))
  assert.equal(lines[count], `{"result":${count}}`)
}
const saved = console.error
try {
  console.error = () => {}
  const checks = [
    ["SR-CF1 a run full of elements its attached caller has had, every acknowledgement refused for 3 s: the Worker sends them again until one is taken, and the run goes on to its end", async () => {
      await plan({ acks: { id: "lostacks", ms: 3000 } })
      // (100 elements of 100,000 characters: 80 fill the 8,000,000 characters a run may hold)
      const got = await post("/fn/manysr", JSON.stringify({ id: "lostacks", count: 100, size: 100000 }), 60000)
      whole(got, 100)
      assert.deepEqual((await runs("lostacks")).map((r) => r.done), [true])
    }],
    ["SR-CF2 a run full of elements its caller has had, its acknowledgements refused, and the caller's answer cut off: the caller reconnects, is given only what it had, acknowledges it, and the run goes on to its end", async () => {
      await plan({ acks: { id: "reack", ms: 3000 }, cut: { id: "reack", lines: 81 } })
      const got = await post("/fn/manysr", JSON.stringify({ id: "reack", count: 100, size: 100000 }), 60000)
      whole(got, 100)
      assert.deepEqual((await runs("reack")).map((r) => r.done), [true])
    }],
    ["SR-CF3 a caller that heard an element of a run lost to an eviction, reconnecting to the call run again: it hears interruption, and the later run stops at once, its call forgotten; evicted again, no further run begins", async () => {
      // (the lag, measured in this run, beside the other checks: a whole call of one element in a function object of its
      // own, its object started, its run begun and its answer read, which is what the call below needs to yield once)
      const probed = Date.now()
      whole(await post("/fn/manysr", JSON.stringify({ id: "tornprobe", count: 1, size: 10 }), 60000), 1)
      const lag = Date.now() - probed
      const answer = post("/fn/manysr", JSON.stringify({ id: "torn", count: 3000, size: 10 }), 60000)
      // (evicted once the run has yielded, not after a fixed 400 ms: on a loaded machine the call had not reached its
      // object by then, the eviction found nothing to cut, and the run went on to its end. Waited for at most 4 times
      // the measured lag, at least 250 ms each, as ticket23-functions' `pastWatchdog` waits: a fixed 10 s was a bound
      // the machine's load, not the code, decided)
      const sent = Date.now(), bound = 4 * Math.max(lag, 250)
      while (!((await runs("torn"))[0]?.yielded >= 1)) {
        if (Date.now() - sent > bound) throw new Error(`the run had not yielded ${Date.now() - sent} ms after its call (the bound: 4 times the ${lag} ms a one-element call took, at least 250 ms each): ${JSON.stringify(await runs("torn"))}`)
        await sleep(10)
      }
      assert.equal((await post("/evictfn/torn")).text, "evicted")
      const got = await answer
      assert.match(got.text, /\{"interrupted":true\}\n$/, `the caller did not hear interruption: ${got.status}, ${got.text.split("\n").length - 1} lines, ending ${JSON.stringify(got.text.slice(-120))}`)
      await sleep(500)
      const seen = await runs("torn")
      assert.equal(seen.length, 2, JSON.stringify(seen))
      await sleep(1000)
      const later = await runs("torn")
      assert.ok(!later[1].done && later[1].yielded === seen[1].yielded, `the later run went on after its caller heard interruption: ${JSON.stringify(seen)} then ${JSON.stringify(later)}`)
      assert.deepEqual((await fnKeys("torn")).filter((k) => k.startsWith("fcall:")), [], "the call is still kept")
      assert.equal((await post("/evictfn/torn")).text, "evicted")
      // (the watchdog alarm would run a call still kept 10 s on)
      await sleep(12000)
      assert.equal((await runs("torn")).length, 2, "a further run began")
    }],
    ["SR-CF4 a run whose call its object could not forget at once (the write keeping its end refused, up to three times) is not run again: the forgetting is tried again until it is done; the caller hears the end once, and nothing is kept after", async () => {
      assert.equal((await plan({ refuseEnds: { id: "forget", n: 3 } })).status, 200)
      const got = await post("/fn/manysr", JSON.stringify({ id: "forget", count: 5, size: 10 }), 30000)
      whole(got, 5)
      // (the watchdog alarm, 10 s on, would run a call still kept)
      await sleep(13000)
      assert.deepEqual((await runs("forget")).map((r) => r.done), [true], "the call ran again after its caller had its end")
      assert.ok(Number((await plan({})).text) >= 1, "the storage refused no write")
      assert.deepEqual((await fnKeys("forget")).filter((k) => /^(fcall|fel|cout|cend|cexp|caway):/.test(k)), [], "kept after its caller took its end")
    }]
  ]
  await Promise.all(checks.map(async ([name, f]) => { try { await f(); report(name) } catch (e) { report(name, e) } }))
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
