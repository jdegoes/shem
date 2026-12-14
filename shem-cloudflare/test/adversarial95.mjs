// Adversarial regressions for the Cloudflare provider, pass 95, on Miniflare
// (as test/adversarial94.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor } from "shem"
import { host } from "./shem-cloudflare.js"
const Count = Actor.define("count95cf", { methods: { count: { result: Schema.Number }, bump: {} } })
const count = Actor.implement(Count)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { bump: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] } })
const Padded = Actor.define("padded95cf", { make: { pad: Schema.String }, methods: { ping: { result: Schema.Number } } })
const padded = Actor.implement(Padded)({ methods: { ping: ({ succeed }) => [succeed(1)] } })
const hosted = host({ actors: [count, padded] })
// What V8's serializer (the structured clone a Durable Object's storage writes) takes for a JSON-like value, in bytes
// (as test/adversarial94.mjs, which checks it against Node's own v8.serialize)
const varint = (n) => { let b = 1; while (n >= 128) { n = Math.floor(n / 128); b++ } return b }
const strBytes = (x) => { let wide = false; for (let i = 0; i < x.length; i++) if (x.charCodeAt(i) > 255) { wide = true; break } const n = wide ? 2 * x.length : x.length; return 1 + varint(n) + n }
const sizeOf = (v) => {
  if (v === null || v === undefined || typeof v === "boolean") return 1
  if (typeof v === "number") return Number.isInteger(v) && v >= -(2 ** 30) && v < 2 ** 30 ? 1 + varint(v >= 0 ? 2 * v : -2 * v - 1) : 9
  if (typeof v === "string") return strBytes(v)
  if (Array.isArray(v)) return 1 + varint(v.length) + v.reduce((a, x) => a + sizeOf(x), 0) + 1 + varint(0) + varint(v.length)
  const ks = Object.keys(v)
  return 1 + ks.reduce((a, k) => a + strBytes(k) + sizeOf(v[k]), 0) + 1 + varint(ks.length)
}
const serializedSize = (v) => 2 + sizeOf(v)
// a KV-backed object's storage, held to its documented limits (128 keys a call, 2 KiB keys, 128 KiB values serialized:
// https://developers.cloudflare.com/durable-objects/platform/limits/), which Miniflare does not enforce
const LIMIT = 128, KEY_BYTES = 2048, VALUE_BYTES = 131072
const limitedStorage = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    const keys = typeof a === "string" ? [a] : Object.keys(a)
    if (typeof a === "object" && keys.length > LIMIT) throw new RangeError(\`put of \${keys.length} keys\`)
    if (keys.some((x) => new TextEncoder().encode(x).length > KEY_BYTES)) throw new RangeError("a key over 2 KiB")
    const values = typeof a === "string" ? [r[0]] : Object.values(a)
    const i = values.findIndex((x) => serializedSize(x) > VALUE_BYTES)
    if (i >= 0) throw new RangeError(\`the value of \${typeof a === "string" ? a : keys[i]} is \${serializedSize(values[i])} bytes serialized: a KV-backed object's values are at most \${VALUE_BYTES}\`)
    return v.call(t, a, ...r)
  }
  if (k === "delete" || k === "get") return (a, ...r) => {
    if (Array.isArray(a) && a.length > LIMIT) throw new RangeError(\`\${k} of \${a.length} keys\`)
    // (a key over 2 KiB refused on reads too, as a KV-backed object refuses it)
    if ((Array.isArray(a) ? a : [a]).some((x) => new TextEncoder().encode(x).length > KEY_BYTES)) return Promise.reject(new RangeError("a key over 2 KiB"))
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(limitedStorage(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    const s = env.KV_LIMITS === "1" ? limitedStorage(state.storage) : state.storage
    super(new Proxy(state, { get: (t, k) => k === "storage" ? s : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    this.raw = state
  }
  // (what an object stored before put in its storage, written directly)
  async fetch(request) {
    if (new URL(request.url).pathname !== "/seed") return super.fetch(request)
    await this.raw.storage.put((await request.json()).entries)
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
const out = join(tempDir(join(tmpdir(), "shem-cf-adv95-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const make = (sqlite) => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: { className: "ShemActor", useSQLite: sqlite } }, bindings: { KV_LIMITS: sqlite ? "0" : "1" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const answer = async (mf, path, body, ms = 20000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return `${r.status} ${(await r.text()).trim().slice(0, 200)}` }
  catch { return `no answer in ${ms / 1000} s` }
}

// ADV95-CF1: decision 277 moved a receiver's record of each sender's last applied wire from `from:<the sender's name>`
// to `from:<SHA-256 of it>`, reading the old key too so an object stored before still drops what it applied (`deliver`).
// But it reads the old key only where it is at most 2 KiB (`MAX_KEY_BYTES`, KV-backed objects' key limit): a
// SQLite-backed object (Cloudflare's default backend, the only one on Workers Free) takes keys of up to 8 MB with their
// value (https://developers.cloudflare.com/durable-objects/platform/limits/), so before pass 94 it stored the old key
// for a sender whose name was over 2 KiB (a long argument key, the case decision 277 names), and that record is now
// ignored. A sender restored after the upgrade re-sends what it had not seen go (its stored outbox, same numbers), and
// the receiver applies a wire it had already applied: here a bump numbered 5, recorded as applied under the old key,
// is applied again.
const sqlite = make(true)
try {
  await check("ADV95-CF1 a SQLite-backed object's old from: key over 2 KiB (stored before pass 94) still drops a wire it applied", async () => {
    const name = "count95cf/arg:"
    const count = () => answer(sqlite, `/count95cf/${encodeURIComponent("arg:")}/count`, "")
    assert.equal(await count(), "200 0")
    const sender = "old95cf/arg:" + JSON.stringify({ pad: "y".repeat(3000) })
    await sqlite.dispatchFetch("http://shem/seed", { method: "POST", body: JSON.stringify({ name, entries: { [`from:${sender}`]: 5 } }) })
    const bump = { t: "invoke", handle: "h5", method: "bump", argument: null, key: "h5", replyTo: { kind: "client", id: "nobody-h5" } }
    await sqlite.dispatchFetch("http://shem/deliver", { method: "POST", body: JSON.stringify({ name, wire: bump, from: sender, seq: 5 }) })
    assert.equal(await count(), "200 0", "a wire the old from: key had applied was applied again")
  })
} finally { await sqlite.dispose() }

// ADV95-CF2: every wire's write stores the object's name whole (`entries.name = name` in `deliver`), and that name is
// `<actor>/<key>`, the key an argument key's constructor argument as JSON. Decision 277 bounded every other value (snapshot
// and wire chunks of 60,000 characters, a sender's name hashed), but not this one: on a KV-backed object, whose values
// serialize to at most 128 KiB (https://developers.cloudflare.com/durable-objects/api/storage-api/), an actor whose
// constructor argument is over 128 KiB (a harness's `instructions`, say: its key is
// `arg:{"instructions":...,"workspace":...}`) has every write refused, so each of its invocations is dropped and
// answered interrupted. (The same actor with a 1 KiB argument answers.)
const kv = make(false)
try {
  await check("ADV95-CF2 an actor whose argument key is over 128 KiB answers on a KV-backed object (its name is a stored value)", async () => {
    const call = (pad) => answer(kv, "/call", JSON.stringify({ actor: "padded95cf", key: "arg:" + JSON.stringify({ pad }), method: "ping" }))
    assert.equal(await call("x".repeat(1000)), `200 {"_tag":"Success","value":1}`, "the control: a 1 KiB key answers")
    assert.equal(await call("x".repeat(140000)), `200 {"_tag":"Success","value":1}`)
  })
  // ADV95-CF3 (CF1's fix on a KV-backed object): the old from: key, tried whatever its length, is refused by a
  // KV-backed object's storage when over 2 KiB; that refusal is nothing stored, and the wire is applied once.
  await check("ADV95-CF3 a KV-backed object applies, once, a wire from a sender whose old from: key it would refuse", async () => {
    const name = "count95cf/arg:"
    const count = () => answer(kv, `/count95cf/${encodeURIComponent("arg:")}/count`, "")
    const sender = "long95cf/arg:" + JSON.stringify({ pad: "z".repeat(3000) })
    const bump = { t: "invoke", handle: "k1", method: "bump", argument: null, key: "k1", replyTo: { kind: "client", id: "nobody-k1" } }
    const n0 = Number((await count()).split(" ")[1])
    for (let i = 0; i < 2; i++) await kv.dispatchFetch("http://shem/deliver", { method: "POST", body: JSON.stringify({ name, wire: bump, from: sender, seq: 1 }) })
    assert.equal(await count(), `200 ${n0 + 1}`)
  })
} finally { await kv.dispose() }
process.exit(failed ? 1 : 0)
