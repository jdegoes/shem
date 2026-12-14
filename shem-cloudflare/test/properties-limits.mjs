// Property suite: a generated large-state workload under Cloudflare's documented storage limits (pattern PL of the
// bug-pattern plan, decision 284). Miniflare does not enforce the limits (decision 277), so the test Worker holds each
// Durable Object's storage to test/limits-shim.mjs's (128 keys per call; a KV-backed object's 2 KiB keys and 128 KiB
// serialized values; a SQLite-backed object's 8 MB per key and value), once per variant.
//
// Generated operations on a few actors whose argument keys are padded around 2 KiB, one of them of a type named with
// 300 characters: states grown by many keys and by large values (one-byte and two-byte characters, and numbers, which
// V8 serializes as 9 bytes each, around 60,000 characters and 128 KiB), one turn calling 1 to 300 actors, 1 to 300
// sleeps due together, and calls carrying a large argument (strings, or arrays of fractional numbers).
//
// The oracle is refuse-or-exact, never a hang: each call answers its exact result, or is refused (interrupted, or a
// defect), within 20 s; and afterwards each actor's digest of its state is the model's, the model applying exactly the
// operations that answered (a refused one changes nothing).
//
// Each property prints `ok - <name>` or `not ok - <name>` with its first (shrunk) counterexample; a known cause's
// check is marked `# TODO` and does not fail the file. Environment: SHEM_PROPERTY_RUNS (cases per property),
// SHEM_PROPERTY_SEED, SHEM_PROPERTY_DEBUG.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

// ---------------------------------------------------------------- the actors (stringified into the Worker's source)

const LONG = "l".repeat(300)
/** A state of named parts; its digest: how many parts, their total length, and a hash of them in key order. */
const digest = (parts) => {
  const keys = Object.keys(parts).sort()
  let h = 2166136261, total = 0
  for (const k of keys) { const v = parts[k]; total += v.length; for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 16777619); for (let i = 0; i < v.length; i += 97) h = Math.imul(h ^ v.charCodeAt(i), 16777619); h = Math.imul(h ^ v.length, 16777619) }
  return `${keys.length}/${total}/${h >>> 0}`
}
const makeDefinitions = (Schema, Actor, Call, Method, Timer, LONG, digest) => {
  const make = (name) => {
    const Big = Actor.define(name, {
      make: { pad: Schema.String },
      methods: {
        grow: { argument: { prefix: Schema.String, n: Schema.Number, size: Schema.Number, wide: Schema.Boolean }, result: Schema.String },
        nums: { argument: { key: Schema.String, n: Schema.Number }, result: Schema.String },
        take: { argument: { text: Schema.String, nums: Schema.Array(Schema.Number) }, result: Schema.Number },
        fan: { argument: Schema.Number, result: Schema.Number },
        ties: { argument: Schema.Number, result: Schema.Number },
        digest: { result: Schema.String }
      }
    })
    const Parts = Schema.Record(Schema.String, Schema.String)
    const big = Actor.implement(Big)({
      state: Parts, on: { start: () => ({ state: {} }) },
      methods: {
        grow: ({ state, argument, succeed }) => {
          const next = { ...state }
          for (let i = 0; i < argument.n; i++) next[`${argument.prefix}${i}`] = (argument.wide ? "日" : "é").repeat(argument.size)
          return { state: next, do: [succeed(digest(next))] }
        },
        nums: ({ state, argument, succeed }) => {
          const next = { ...state, [argument.key]: JSON.stringify(Array.from({ length: argument.n }, (_, i) => i + 0.1)) }
          return { state: next, do: [succeed(digest(next))] }
        },
        take: ({ argument, succeed }) => [succeed(argument.text.length + argument.nums.length)],
        fan: Method.implement(Big.methods.fan)({
          state: Schema.Struct({ n: Schema.Number, done: Schema.Number }),
          calls: { pings: Call.many(Leaf.methods.ping) },
          on: {
            start: ({ argument: n, request, succeed }) => ({ state: { n, done: 0 }, do: n === 0 ? [succeed(0)] : Array.from({ length: n }, (_, i) => request.pings(undefined, Actor.idFor(Leaf)({ i }), { key: String(i) })) }),
            response: { pings: ({ state, succeed }) => ({ state: { ...state, done: state.done + 1 }, do: state.done + 1 === state.n ? [succeed(state.n)] : [] }) }
          }
        }),
        ties: Method.implement(Big.methods.ties)({
          state: Schema.Struct({ n: Schema.Number, done: Schema.Number }),
          calls: { s: Call.many(Timer.Sleep) },
          on: {
            start: ({ argument: n, request, succeed }) => ({ state: { n, done: 0 }, do: n === 0 ? [succeed(0)] : Array.from({ length: n }, (_, i) => request.s({ millis: 30 }, { key: String(i) })) }),
            response: { s: ({ state, succeed }) => ({ state: { ...state, done: state.done + 1 }, do: state.done + 1 === state.n ? [succeed(state.n)] : [] }) }
          }
        }),
        digest: ({ state, succeed }) => [succeed(digest(state))]
      }
    })
    return big
  }
  const Leaf = Actor.define("lmleaf", { make: { i: Schema.Number }, methods: { ping: { result: Schema.Number } } })
  const leaf = Actor.implement(Leaf)({ methods: { ping: ({ succeed }) => [succeed(1)] } })
  return { impls: [make("lmbig"), make(LONG), leaf] }
}

const dir = tempDir(join(tmpdir(), "shem-cf-limits-"))
const workerFor = async (variant) => {
  const out = join(dir, `worker-${variant}.mjs`)
  await build({
    stdin: {
      contents: [
        `import { Schema } from "effect"`,
        `import { Actor, Timer, Call, Method } from "shem"`,
        `import { host } from "./shem-cloudflare.js"`,
        `import { limited } from "../test/limits-shim.mjs"`,
        `const digest = ${digest.toString()}`,
        `const { impls } = (${makeDefinitions.toString()})(Schema, Actor, Call, Method, Timer, ${JSON.stringify(LONG)}, digest)`,
        `const hosted = host({ actors: impls })`,
        `export class ShemActor extends hosted.ShemActor { constructor(state, env) { super(limited(state, ${JSON.stringify(variant)}), env) } }`,
        `export default hosted.worker`
      ].join("\n"),
      resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts"
    },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: out, external: ["cloudflare:*"], logLevel: "error"
  })
  return out
}
// ---------------------------------------------------------------- the runner (as test/properties-addresses.mjs)

const runs = (d) => { const n = Number(process.env.SHEM_PROPERTY_RUNS); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d }
const seedText = process.env.SHEM_PROPERTY_SEED ?? "shem"
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
const rng = (label) => { let a = hash(`${seedText}:${label}`); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
let failed = false
const property = async (name, count, gen, prop, { shrink = () => [], known = [], display = (c) => JSON.stringify(c) } = {}) => {
  const r = rng(name)
  const found = new Map()
  for (let i = 0; i < count; i++) {
    const c = gen(r)
    const f = await prop(c)
    if (f && !found.has(f.bucket ?? "")) found.set(f.bucket ?? "", { c, f, at: i + 1 })
    if (found.has("") && known.every((k) => found.has(k.bucket))) break
  }
  const report = async (bucket, label, mark) => {
    const hit = found.get(bucket)
    if (!hit) { console.log(`ok - ${label}${mark ? " # TODO known, not met in these runs (once fixed, remove the mark)" : ""}`); return }
    let { c, f } = hit
    for (let tries = 0, moved = true; moved && tries < 60;) {
      moved = false
      for (const s of shrink(c)) { if (++tries >= 60) break; const g = await prop(s); if (g && (g.bucket ?? "") === bucket) { c = s; f = g; moved = true; break } }
    }
    if (!mark) failed = true
    console.log(`not ok - ${label}${mark ? ` # TODO known: ${mark}` : ""}\n  counterexample (after ${hit.at} cases): ${display(c)}\n  why: ${f.reason}`)
  }
  await report("", name)
  for (const k of known) await report(k.bucket, `${name} [${k.bucket}]`, k.note)
  for (const [b, hit] of found) if (b !== "" && !known.some((k) => k.bucket === b)) { failed = true; console.log(`not ok - ${name}: a failure bucketed ${b} no known cause names\n  ${hit.f.reason}`) }
}

// ---------------------------------------------------------------- cases

const PADS = [0, 1000, 1990, 2048, 2100, 4000]
const generate = (r) => {
  const n = (k) => Math.floor(r() * k)
  const actors = Array.from({ length: 1 + n(2) }, () => ({ type: r() < 0.3 ? LONG : "lmbig", pad: pick(r, PADS) }))
  const ops = []
  const len = 2 + n(5)
  for (let i = 0; i < len; i++) {
    const a = n(actors.length)
    const roll = r()
    if (roll < 0.35) ops.push({ a, op: "grow", prefix: `p${i}-`, n: pick(r, [1, 2, 3, 127, 128, 129, 200]), size: pick(r, [1, 10, 500, 1000, 30000, 59999, 60001, 65600, 70000, 131072]), wide: r() < 0.3 })
    else if (roll < 0.5) ops.push({ a, op: "nums", key: `n${i}`, n: pick(r, [100, 14000, 14600, 20000, 120000]) })
    else if (roll < 0.65) ops.push({ a, op: "take", text: pick(r, [0, 1000, 60000, 70000, 140000]), nums: pick(r, [0, 1000, 14600, 30000]) })
    else if (roll < 0.8) ops.push({ a, op: "fan", n: pick(r, [1, 127, 128, 129, 300]) })
    else ops.push({ a, op: "ties", n: pick(r, [1, 127, 128, 129, 300]) })
  }
  // (state larger than a few MB is left out: Miniflare's own storage is not under test)
  let budget = 0
  return { actors, ops: ops.filter((o) => { budget += o.op === "grow" ? o.n * o.size * (o.wide ? 2 : 1) : o.op === "nums" ? o.n * 6 : 0; return budget < 6_000_000 }) }
}
const showOp = (o) => o.op === "grow" ? `#${o.a} grow ${o.n}x${o.size}${o.wide ? " wide" : ""}` : o.op === "nums" ? `#${o.a} nums ${o.n}` : o.op === "take" ? `#${o.a} take text ${o.text}, ${o.nums} numbers` : `#${o.a} ${o.op} ${o.n}`
const showCase = (c) => `${c.actors.map((a, i) => `#${i} ${a.type.length > 20 ? `${a.type.slice(0, 3)}…(${a.type.length})` : a.type} pad ${a.pad}`).join(", ")}: ${c.ops.map(showOp).join("; ")}`
const shrinkCase = (c) => c.ops.map((_, i) => ({ ...c, ops: c.ops.filter((_, j) => j !== i) })).filter((x) => x.ops.length > 0)

// ---------------------------------------------------------------- running a case

const stats = { cases: 0, ops: 0, answered: 0, refused: 0, bytes: 0 }
const quietly = async (f) => { const saved = console.error; console.error = () => {}; try { return await f() } finally { console.error = saved } }
const check = (variant, worker) => async (c) => quietly(async () => {
  stats.cases++
  const mf = new Miniflare({ modules: true, scriptPath: worker, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" } })
  const post = async (path, body) => {
    try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body), signal: AbortSignal.timeout(20000) }); return { status: r.status, body: (await r.text()).slice(0, 300) } }
    catch (e) { return { status: 0, body: `no answer in 20 s (${String(e).slice(0, 80)})` } }
  }
  const pathOf = (a, method) => `/${encodeURIComponent(c.actors[a].type)}/${encodeURIComponent(`arg:${JSON.stringify({ pad: "x".repeat(c.actors[a].pad) })}`)}/${method}`
  // (two generated actors of one type and pad are one actor, one Durable Object: one model, by identity, pass 118)
  const models = new Map(c.actors.map((x) => [`${x.type}|${x.pad}`, {}]))
  const idOf = (a) => `${c.actors[a].type}|${c.actors[a].pad}`
  try {
    for (let i = 0; i < c.ops.length; i++) {
      const o = c.ops[i]
      stats.ops++
      let body, want
      if (o.op === "grow") {
        body = { prefix: o.prefix, n: o.n, size: o.size, wide: o.wide }
        const next = { ...models.get(idOf(o.a)) }
        for (let j = 0; j < o.n; j++) next[`${o.prefix}${j}`] = (o.wide ? "日" : "é").repeat(o.size)
        want = { next, result: JSON.stringify(digest(next)) }
      } else if (o.op === "nums") {
        body = { key: o.key, n: o.n }
        const next = { ...models.get(idOf(o.a)), [o.key]: JSON.stringify(Array.from({ length: o.n }, (_, j) => j + 0.1)) }
        want = { next, result: JSON.stringify(digest(next)) }
      } else if (o.op === "take") {
        body = { text: "t".repeat(o.text), nums: Array.from({ length: o.nums }, () => 0.1) }
        want = { result: String(o.text + o.nums) }
      } else { body = o.n; want = { result: String(o.n) } }
      stats.bytes += JSON.stringify(body).length
      const r = await post(pathOf(o.a, o.op), body)
      if (r.status === 0) return { reason: `${variant}: operation ${i + 1} (${showOp(o)}) hung: ${r.body}` }
      if (r.status === 200) {
        stats.answered++
        if (r.body !== want.result) return { reason: `${variant}: operation ${i + 1} (${showOp(o)}) answered ${r.body.slice(0, 120)}, not ${want.result.slice(0, 120)}` }
        if (want.next) models.set(idOf(o.a), want.next)
      } else if (r.status === 409 || r.status === 500) stats.refused++
      else return { reason: `${variant}: operation ${i + 1} (${showOp(o)}) answered ${r.status} ${r.body}` }
    }
    for (let a = 0; a < c.actors.length; a++) {
      const r = await post(pathOf(a, "digest"))
      const want = JSON.stringify(digest(models.get(idOf(a))))
      if (r.status !== 200 || r.body !== want) return { reason: `${variant}: actor #${a}'s state afterwards: ${r.status} ${r.body.slice(0, 120)}, the model's digest ${want} (the operations that answered, applied)` }
    }
    return undefined
  } finally { await mf.dispose() }
})
const started = Date.now()
try {
  for (const variant of ["kv", "sqlite"]) {
    const worker = await workerFor(variant)
    await property(`${variant === "kv" ? "KV" : "SQLite"}-backed limits: every operation of a large-state workload answers exactly or is refused, never hangs, and each state afterwards is what the answered operations made`, runs(8),
      generate, check(variant, worker), { shrink: shrinkCase, display: showCase })
  }
  console.log(`# ${stats.cases} cases, ${stats.ops} operations (${stats.answered} answered, ${stats.refused} refused), ${(stats.bytes / 1e6).toFixed(1)} MB of arguments; ran in ${Date.now() - started} ms`)
} finally { rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
