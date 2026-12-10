// Adversarial regressions for the Cloudflare provider, pass 94, on Miniflare
// (as test/adversarial92.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { serialize } from "node:v8"

// (the storage limits, and the serialized-size estimate they use, are test/limits-shim.mjs's: shared with the other suites)
import { serializedSize } from "./limits-shim.mjs"

// ADV94-CF1: Cloudflare documents, for both storage backends, that the asynchronous KV API's `put(entries)`,
// `get(keys)` and `delete(keys)` each take "up to 128" keys at a time
// (https://developers.cloudflare.com/durable-objects/api/storage-api/). Miniflare does not enforce it (a put and a
// delete of 300 keys pass there, on SQLite- and KV-backed objects alike), so the worker below wraps each object's
// storage in that documented limit, throwing as the platform refuses such a call. ShemActor writes, in one
// `put(entries)`, every due timer moved to its outbox (`alarmRun`), and every send a wire made with its snapshot's
// chunks (`deliver`), and deletes the due timers in one `delete(keys)`: 200 sleeps due together, or one turn calling
// 200 actors, exceed it, so in production the alarm's write is refused (and retried, refused again: the sleeps never
// end) and the processing's write is refused (the wire dropped, its caller interrupted).
const source = `
import { Schema, Exit } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { limited } from "../test/limits-shim.mjs"
const Many = Actor.define("many94cf", { methods: { go: { argument: { n: Schema.Number, t: Schema.Number }, result: Schema.Number }, count: { result: Schema.Number }, bump: {} } })
const many = Actor.implement(Many)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: {
    bump: ({ state }) => ({ state: state + 1 }),
    count: ({ state, succeed }) => [succeed(state)],
    go: Method.implement(Many.methods.go)({
      state: Schema.Struct({ n: Schema.Number, t: Schema.Number, done: Schema.Number }),
      calls: { ties: Call.many(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = (({ n, t }) => ({ n, t, done: 0 }))(argument); const r = (Array.from({ length: state.n }, (_, i) => request.ties({ millis: state.t }, { key: String(i) }))) as any; return r === undefined ? { state } : Array.isArray(r) ? { state, do: r } : r },
        response: { ties: ({ state, succeed }) => ({ state: { ...state, done: state.done + 1 }, do: state.done + 1 === state.n ? [succeed(state.n)] : [] }) }
      }
    })
  }
})
const Leaf = Actor.define("leaf94cf", { methods: { ping: { result: Schema.Number } } })
const leaf = Actor.implement(Leaf)({ methods: { ping: ({ succeed }) => [succeed(1)] } })
const Fan = Actor.define("fan94cf", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const fan = Actor.implement(Fan)({
  methods: {
    go: Method.implement(Fan.methods.go)({
      state: Schema.Struct({ n: Schema.Number, done: Schema.Number }),
      calls: { pings: Call.many(Leaf.methods.ping) },
      on: {
        start: ({ argument, request }) => { const state = ((n) => ({ n, done: 0 }))(argument); const r = (Array.from({ length: state.n }, (_, i) => request.pings(undefined, Actor.idFor(Leaf)(), { key: String(i) }))) as any; return r === undefined ? { state } : Array.isArray(r) ? { state, do: r } : r },
        response: { pings: ({ state, succeed }) => ({ state: { ...state, done: state.done + 1 }, do: state.done + 1 === state.n ? [succeed(state.n)] : [] }) }
      }
    })
  }
})
const Named = Actor.define("named94cf", { make: { pad: Schema.String }, methods: { go: { result: Schema.Number } } })
const named = Actor.implement(Named)({
  methods: {
    go: Method.implement(Named.methods.go)({
      calls: { ping: Call.one(Leaf.methods.ping) },
      on: {
        start: ({ request }) => [request.ping(undefined, Actor.idFor(Leaf)())],
        response: { ping: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
const Sink = Actor.define("sink94cf", { methods: { take: { argument: Schema.Array(Schema.Number), result: Schema.Number } } })
const sink = Actor.implement(Sink)({ methods: { take: ({ argument, succeed }) => [succeed(argument.length)] } })
const Sender = Actor.define("sender94cf", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const sender = Actor.implement(Sender)({
  methods: {
    go: Method.implement(Sender.methods.go)({
      state: Schema.Number,
      calls: { take: Call.one(Sink.methods.take) },
      on: {
        start: ({ argument, request }) => { const state = ((n) => n)(argument); return { state, do: [request.take(Array.from({ length: state }, () => 0.1), Actor.idFor(Sink)())] } },
        response: { take: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
const hosted = host({ actors: [many, leaf, fan, named, sink, sender] })
// each object's storage, held to the documented limit of 128 keys per put(entries), get(keys) and delete(keys)
// (and a KV-backed object's 2 KiB keys and 128 KiB values; a transaction's storage too: test/limits-shim.mjs)
// (and, for ADV94-CF4, a way to put what an object stored before into its storage directly, and to send it a wire)
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(limited(state), env); this.raw = state }
  async fetch(request) {
    if (new URL(request.url).pathname !== "/seed") return super.fetch(request)
    const { entries, alarm } = await request.json()
    await this.raw.storage.put(entries)
    if (alarm) await this.raw.storage.setAlarm(Date.now() + 20)
    return new Response("ok")
  }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path !== "/seed" && path !== "/deliver") return hosted.worker.fetch(request, env)
    const body = await request.json()
    return env.SHEM.get(env.SHEM.idFromName(body.name)).fetch(\`https://shem\${path}\`, { method: "POST", body: JSON.stringify(body) })
  }
}
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv94-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body, ms = 20000) => {
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
    return `${r.status} ${(await r.text()).slice(0, 200)}`
  } catch (e) { return `no answer in ${ms / 1000} s` }
}
const key = (k) => encodeURIComponent(`arg:${JSON.stringify(k)}`)

try {
  await check("ADV94-CF1a 200 sleeps due at one time all end within Cloudflare's 128 keys per storage call", async () => {
    assert.equal(await post(`/many94cf/${encodeURIComponent("arg:")}/go`, JSON.stringify({ n: 200, t: 1000 })), "200 200")
  })
  await check("ADV94-CF1b one turn calling 200 actors stays within Cloudflare's 128 keys per storage call", async () => {
    assert.equal(await post(`/fan94cf/${encodeURIComponent("arg:")}/go`, "200"), "200 200")
  })
  // ADV94-CF2: KV-backed objects (the ones whose 128 KiB value limit CHUNK is sized for) take keys of at most 2 KiB
  // (https://developers.cloudflare.com/durable-objects/platform/limits/). A receiver records each sender's last applied
  // wire under `from:<the sender's object name>` (`deliver`), and that name holds the sender's whole argument key, its
  // constructor argument as JSON: a sender whose constructor argument is over 2 KiB makes every receiver's write
  // refused, so its call is dropped and it hears interruption (here, -1 or no answer).
  await check("ADV94-CF2 an actor whose argument key is over 2 KiB can call another (the receiver's from: key within a KV-backed object's limit)", async () => {
    assert.equal(await post(`/named94cf/${key({ pad: "x".repeat(2100) })}/go`, ""), "200 1")
  })
  // ADV94-CF3: the same page documents a KV-backed object's value limit as its SERIALIZED size, 128 KiB ("if the
  // serialized value exceeds the 128 KiB (131072 bytes) value-size limit", put throws a RangeError). CHUNK bounds
  // characters of JSON (60,000, "two bytes a character at most"), which holds for a string; but a pending send or a
  // timer whose wire's JSON is at most CHUNK is stored as the object itself (\`storeWire\`), not as its JSON text, and
  // V8 writes each non-integral number as 9 bytes against JSON's 4 (\`0.1,\`): a send of 14,600 such numbers (ten
  // 1,460-dimension embeddings), 58,475 JSON characters, is 131,476 bytes serialized. The sender's write is refused,
  // its wire dropped, and its caller hears interruption.
  await check("ADV94-CF3 a send whose JSON is under CHUNK but whose serialized value is over a KV-backed object's 128 KiB is stored (14,600 numbers)", async () => {
    const sample = { seq: 1, to: { kind: "actor", id: "x" }, wire: { t: "invoke", argument: Array.from({ length: 14600 }, () => 0.1), s: "é", n: [1, -5, 300] } }
    const sizeOf = serializedSize
    assert.equal(sizeOf(sample), serialize(sample).length, "the size estimate agrees with V8's serializer")
    assert.equal(await post(`/sender94cf/${encodeURIComponent("arg:")}/go`, "14600"), "200 14600")
  })
  // ADV94-CF4 (the fixes' compatibility): an object stored before CF2's and CF3's fixes still works. A sender's last
  // applied wire under the old key (\`from:<its name>\`) still drops what it already applied, and a later wire is
  // applied once; a timer stored as the old whole object still fires.
  await check("ADV94-CF4 what an object stored before (a from: key by name, a timer stored whole) is still read", async () => {
    const name = "many94cf/arg:"
    const count = async () => post(`/many94cf/${encodeURIComponent("arg:")}/count`, "")
    const before = await count()
    const n0 = Number(before.split(" ")[1])
    const bump = (handle) => ({ t: "invoke", handle, method: "bump", argument: null, key: handle, replyTo: { kind: "client", id: `nobody-${handle}` } })
    const deliver = (seq, handle) => mf.dispatchFetch("http://shem/deliver", { method: "POST", body: JSON.stringify({ name, wire: bump(handle), from: "old94/arg:", seq }) })
    await mf.dispatchFetch("http://shem/seed", { method: "POST", body: JSON.stringify({ name, entries: { "from:old94/arg:": 5 } }) })
    await deliver(5, "h5")   // applied already (the old key says 5): dropped
    assert.equal(await count(), `200 ${n0}`, "a wire the old from: key had applied was applied again")
    await deliver(6, "h6")
    await deliver(6, "h6")   // the same wire again: once
    assert.equal(await count(), `200 ${n0 + 1}`, "a later wire was not applied once")
    const at = Date.now()
    await mf.dispatchFetch("http://shem/seed", { method: "POST", body: JSON.stringify({ name, alarm: true, entries: {
      [`timer:${String(at * 1000).padStart(19, "0")}:${String(999999).padStart(12, "0")}`]: { at, to: { kind: "actor", actor: "many94cf", key: "arg:" }, wire: bump("t1") } } }) })
    let seen = ""
    for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); seen = await count(); if (seen === `200 ${n0 + 2}`) break }
    assert.equal(seen, `200 ${n0 + 2}`, "a timer stored whole did not fire")
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
