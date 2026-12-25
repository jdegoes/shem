// A turn whose storage write is refused runs again, and its caller hears the run that is stored (decision 481), on
// Cloudflare as on memory, SQLite and Effect Cluster (code/shem-cluster/test/output-gate.ts, CP: the same scenario).
// A relay bumps its own count or passes a number on to a sink; one snapshot write is refused once, at once (the put
// throws) or late (its promise rejects after a while), of the relay's own turn on `pass` (heard by a caller over a
// request, `/call`) or of the sink's turn on the relay's request (heard by an actor, the relay). Each case expects the
// caller to hear 7, the sink's total to be 7 (the request applied once) and the relay's next bump 3 (its state the last
// stored turn's). Before, the refused turn's caller heard interruption and nothing of the call was applied.
// RU-CF: a turn the storage keeps refusing (every snapshot write of the object, until the test stops it): past
// `ShemProvider.RefusedTurnWait` (300 ms, given in the functions Layer; not before) its caller hears `Unavailable`
// (`StoreRefused`, `ran: true`), whether a caller over a request or an actor (the relay answers -1 for a call that did
// not succeed), the turn is still tried after, and once the storage recovers it is applied exactly once, as Cluster's
// CU checks on memory, SQLite and Cluster. RO-CF: a later call, made while the refused one is still refused, lands
// after it once the storage recovers, never first (a refused message holds the actor's later ones, as on memory,
// SQLite and Cluster, where CU checks the same).
// RD-CF: a turn whose commit both puts and deletes (a call's end to a caller over a request: its snapshot and the end
// kept, its caller's count, away mark and lease deleted), only its delete refused, at once or late, is applied once:
// the storage refuses all of the commit or none (one transaction), so the turn, run again, is not applied twice (made
// as two writes, the puts were stored, then the turn ran again: properties-refusals.mjs found it).
// RG-CF: a caller over a request that goes away while the storage refuses its turn has nothing of it applied, once the
// storage recovers: its invoke, kept before its turn (ticket 125), is dropped by its interruption, so no later try (the
// alarm's) applies it with its caller gone.
// It bundles the Worker from `src`, or from SHEM_REFUSED_TURN_SRC (test/evict-cut-mutants.mjs's copies).
// Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema, Exit, Layer } from "effect"
import { Actor, Call, Method, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const Sink = Actor.define("rtsink", { make: { s: Schema.String }, methods: { note: { argument: { n: Schema.Number }, result: Schema.Number }, total: { result: Schema.Number } } })
const sink = Actor.implement(Sink)({
  state: Schema.Number,
  methods: { note: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }), total: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Relay = Actor.define("rtrelay", { make: { r: Schema.String }, methods: { bump: { argument: { n: Schema.Number }, result: Schema.Number }, pass: { argument: { n: Schema.Number }, result: Schema.Number } } })
const relay = Actor.implement(Relay)({
  state: Schema.Number,
  methods: {
    bump: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }),
    pass: Method.implement(Relay.methods.pass)({
      calls: { s: Call.one(Sink.methods.note) },
      on: {
        start: ({ self, argument, request }) => [request.s({ n: argument.n }, Actor.idFor(Sink)({ s: JSON.parse(self.key.slice("arg:".length)).r }))],
        response: { s: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  },
  on: { start: () => ({ state: 0 }) }
})
const hosted = host({ actors: [relay, sink], functions: Layer.succeed(ShemProvider.RefusedTurnWait, "300 millis") })
// (what to refuse: the next snapshot write of the object \`name\`, once, or each, \`keep\`; \`late\`: its promise rejects
// after 20 ms)
// (\`kind: "delete"\`: the next delete of a turn's commit instead, any keys; \`deleted\`: the keys it was to delete)
const plan = { name: null, late: false, hits: 0, keep: false, kind: "put", deleted: [] }
const refusing = (storage, who) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "delete") return (...args) => {
    if (plan.name === who && plan.kind === "delete") {
      if (!plan.keep) plan.name = null
      plan.hits++
      plan.deleted = Array.isArray(args[0]) ? args[0] : [String(args[0])]
      const no = new RangeError("the storage refused the delete (planned)")
      if (plan.late) return new Promise((_, reject) => setTimeout(() => reject(no), 20))
      throw no
    }
    return v.apply(t, args)
  }
  if (k === "put") return (...args) => {
    const keys = typeof args[0] === "object" && args[0] !== null ? Object.keys(args[0]) : [String(args[0])]
    if (plan.name === who && plan.kind !== "delete" && keys.some((x) => x.startsWith("hostParts"))) {
      if (!plan.keep) plan.name = null
      plan.hits++
      const no = new RangeError("the storage refused the write (planned)")
      if (plan.late) return new Promise((_, reject) => setTimeout(() => reject(no), 20))
      throw no
    }
    return v.apply(t, args)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(refusing(txn, who)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? refusing(t.storage, String(state.id.name)) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env); this.raw = state }
  async fetch(request) {
    const path = new URL(request.url).pathname
    // (what it keeps, by key)
    if (path === "/keys") return Response.json([...(await this.raw.storage.list()).keys()])
    // (the object's own /call, as the Worker's port makes it, its signal aborted \`abort\` ms on: Miniflare passes a
    // caller's abort to an object only once the object's answer has begun, as abort-during-begin.mjs says)
    if (path === "/selfcall") {
      const { name, method, argument, handle, abort } = await request.json()
      const controller = new AbortController()
      setTimeout(() => controller.abort(), abort)
      const r = await super.fetch(new Request("https://shem/call", { method: "POST", signal: controller.signal, body: JSON.stringify({ name, method, argument, handle, numbered: true }) }))
      const reader = r.body.getReader()
      for (;;) { const next = await Promise.race([reader.read(), new Promise((res) => setTimeout(() => res({ timeout: true }), abort + 50))]); if (next.timeout || next.done) break }
      return new Response("left")
    }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === "/keys" || path === "/selfcall") { const b = await request.text(); return env.SHEM.get(env.SHEM.idFromName(JSON.parse(b).name)).fetch("https://shem" + path, { method: "POST", body: b }) }
    if (path === "/plan") { const p = await request.json(); Object.assign(plan, p); return new Response(JSON.stringify(plan)) }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-refused-turn-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_REFUSED_TURN_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body, ms = 10000, whole = false) => {
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
    const text = await r.text()
    return `${r.status} ${whole ? text : text.slice(0, 200)}`
  } catch (e) { return `no answer in ${ms / 1000} s` }
}
const plan = async (p) => JSON.parse((await post("/plan", JSON.stringify(p), 10000, true)).slice(4))
const saved = console.error
try {
  console.error = () => {}
  for (const who of ["effect", "actor"]) for (const late of [false, true]) {
    const r = `${who}-${late ? "late" : "now"}`
    const relay = `/rtrelay/${encodeURIComponent(`arg:${JSON.stringify({ r })}`)}`, sink = `/rtsink/${encodeURIComponent(`arg:${JSON.stringify({ s: r })}`)}`
    await check(`RT-CF a turn refused ${late ? "late" : "at once"}, heard by ${who === "effect" ? "a caller over a request" : "an actor"}, runs again and its caller hears the saved run, as on memory, SQLite and Cluster`, async () => {
      assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 2 })), "200 2")
      assert.equal(await post(`${sink}/total`, ""), "200 0")
      await plan({ name: who === "effect" ? `rtrelay/arg:${JSON.stringify({ r })}` : `rtsink/arg:${JSON.stringify({ s: r })}`, late, hits: 0 })
      const heard = await post(`${relay}/pass`, JSON.stringify({ n: 7 }))
      const p = await plan({ name: null })
      assert.equal(p.hits, 1, "the control: the storage refused the turn's snapshot")
      const seen = { heard, total: await post(`${sink}/total`, ""), next: await post(`${relay}/bump`, JSON.stringify({ n: 1 })) }
      assert.deepEqual(seen, { heard: "200 7", total: "200 7", next: "200 3" })
    })
  }
  const WAIT = 300
  for (const who of ["effect", "actor"]) {
    const r = `${who}-keep`
    const relay = `/rtrelay/${encodeURIComponent(`arg:${JSON.stringify({ r })}`)}`, sink = `/rtsink/${encodeURIComponent(`arg:${JSON.stringify({ s: r })}`)}`
    await check(`RU-CF a turn the storage keeps refusing, called by ${who === "effect" ? "a caller over a request" : "an actor"}: its caller hears Unavailable (StoreRefused, ran) at RefusedTurnWait, still tried, applied once the storage recovers`, async () => {
      assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 2 })), "200 2")
      assert.equal(await post(`${sink}/total`, ""), "200 0")
      await plan({ name: who === "effect" ? `rtrelay/arg:${JSON.stringify({ r })}` : `rtsink/arg:${JSON.stringify({ s: r })}`, late: false, hits: 0, keep: true })
      const began = Date.now()
      const heard = await post(who === "effect" ? `${relay}/bump` : `${relay}/pass`, JSON.stringify({ n: who === "effect" ? 5 : 7 }), 10000, true)
      const waited = Date.now() - began
      if (who === "effect") {
        // (over HTTP: a 500 whose body carries the Unavailable's fields)
        assert.match(heard, /^500 /, heard)
        const u = JSON.parse(heard.slice(4)).unavailable
        assert.deepEqual({ reason: u?.reason?._tag, ran: u?.ran, kind: u?.kind, name: u?.name }, { reason: "StoreRefused", ran: true, kind: "actor", name: "rtrelay" }, heard)
      } else assert.equal(heard, "200 -1", "the relay did not hear its call to the refusing sink end")
      assert.ok(waited >= WAIT, `its caller heard after ${waited} ms, before RefusedTurnWait (${WAIT} ms)`)
      // (still tried after its caller heard)
      const told = (await plan({})).hits
      let after = told
      for (const end = Date.now() + 4 * WAIT + 2000; after === told && Date.now() < end; await new Promise((res) => setTimeout(res, 20))) after = (await plan({})).hits
      assert.ok(after > told, "the turn was not tried again after its caller heard Unavailable")
      await plan({ name: null, keep: false })
      if (who === "effect") {
        // (its try goes on by itself: Shem keeps no order between messages, so a later call may land first; read until
        // it is applied, then once more)
        let now = ""
        for (const end = Date.now() + 4 * WAIT + 5000; now !== "200 7" && Date.now() < end; await new Promise((res) => setTimeout(res, 50))) now = await post(`${relay}/bump`, JSON.stringify({ n: 0 }))
        assert.equal(now, "200 7", "the refused turn was not applied once the storage recovered")
        assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 1 })), "200 8", "the refused turn was applied other than once")
      } else {
        let total = ""
        for (const end = Date.now() + 4 * WAIT + 5000; total !== "200 7" && Date.now() < end; await new Promise((res) => setTimeout(res, 50))) total = await post(`${sink}/total`, "")
        assert.equal(total, "200 7", "the refused turn was not applied exactly once once the storage recovered")
        assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 1 })), "200 3")
      }
    })
  }
  for (const late of [false, true]) {
    const r = `delete-${late ? "late" : "now"}`
    const relay = `/rtrelay/${encodeURIComponent(`arg:${JSON.stringify({ r })}`)}`
    await check(`RD-CF a turn whose commit puts and deletes, only its delete refused ${late ? "late" : "at once"}, is applied once`, async () => {
      assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 2 })), "200 2")
      await plan({ name: `rtrelay/arg:${JSON.stringify({ r })}`, late, hits: 0, keep: false, kind: "delete", deleted: [] })
      const heard = await post(`${relay}/bump`, JSON.stringify({ n: 5 }))
      const p = await plan({ name: null, kind: "put" })
      // (the control: the turn's delete was refused, and it was the commit's, with puts beside it)
      assert.equal(p.hits, 1, "the control: the storage refused a delete of the turn")
      assert.ok(p.deleted.length > 0, "the control: the refused delete named keys")
      assert.deepEqual({ heard, next: await post(`${relay}/bump`, JSON.stringify({ n: 1 })) }, { heard: "200 7", next: "200 8" })
    })
  }
  {
    const r = "gone"
    const relay = `/rtrelay/${encodeURIComponent(`arg:${JSON.stringify({ r })}`)}`
    await check("RG-CF a caller over a request that goes away while the storage refuses its turn has nothing of it applied, once the storage recovers", async () => {
      const name = `rtrelay/arg:${JSON.stringify({ r })}`
      assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 2 })), "200 2")
      await plan({ name, late: false, hits: 0, keep: true })
      // (its caller leaves 300 ms on, the turn refused meanwhile)
      assert.equal(await post("/selfcall", JSON.stringify({ name, method: "bump", argument: { n: 5 }, handle: "ext-rg-cf", abort: 300 })), "200 left")
      assert.ok((await plan({})).hits >= 1, "the control: the storage refused the turn")
      // (its interruption applied: the invoke kept before its turn is no longer kept, so no later try applies it)
      const kept = async () => (JSON.parse((await post("/keys", JSON.stringify({ name }), 10000, true)).slice(4))).filter((k) => k.startsWith("ktrig:"))
      let left = await kept()
      for (const end = Date.now() + 10_000; left.length > 0 && Date.now() < end; await new Promise((res) => setTimeout(res, 20))) left = await kept()
      assert.deepEqual(left, [], "the invoke its caller left is still kept, to be applied once the storage recovers")
      await plan({ name: null, keep: false })
      assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 1 })), "200 3", "the call its caller left was applied once the storage recovered")
    })
  }
  {
    const r = "order"
    const relay = `/rtrelay/${encodeURIComponent(`arg:${JSON.stringify({ r })}`)}`
    await check("RO-CF a later call to an actor whose turn the storage refuses lands after the refused one, never first", async () => {
      assert.equal(await post(`${relay}/bump`, JSON.stringify({ n: 2 })), "200 2")
      await plan({ name: `rtrelay/arg:${JSON.stringify({ r })}`, late: false, hits: 0, keep: true })
      const first = post(`${relay}/bump`, JSON.stringify({ n: 5 }), 10000, true)
      for (const end = Date.now() + 5000; (await plan({})).hits < 1 && Date.now() < end;) await new Promise((res) => setTimeout(res, 10))
      const later = post(`${relay}/bump`, JSON.stringify({ n: 1 }))
      // (the refused one tried again at least twice while the later one waits; then the storage recovers: the first's
      // caller hears its run, or, past the bound, Unavailable, its turn still applied first)
      for (const end = Date.now() + 5000; (await plan({})).hits < 3 && Date.now() < end;) await new Promise((res) => setTimeout(res, 10))
      await plan({ name: null, keep: false })
      const seen = { first: await first, later: await later }
      assert.ok(seen.first === "200 7" || /^500 .*"StoreRefused"/.test(seen.first), JSON.stringify(seen))
      assert.equal(seen.later, "200 8", `the later call landed first: ${JSON.stringify(seen)}`)
    })
  }
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
