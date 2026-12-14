// Property suite: the address plane on the Cloudflare Worker, under Miniflare (the Cloudflare half of
// code/shem/test/properties/addresses.ts, whose grammar it follows). Generated cases, from a seeded generator:
//
// 1. Statuses: requests (known and unknown actors, methods named like Object.prototype's members, keys that do
//    not decode, a `~` form that is not base64url, ids never created, bodies absent, null, not JSON or the wrong
//    shape, verbs other than POST) get the same status from the Worker's `POST /<actor>/<key>/<method>` route as
//    from Shem's `Http.handler` over the same definitions (on memory, in this process).
// 2. Keys: equal constructor arguments, their keys spelled with fields permuted, an extra field, every character
//    escaped, numbers and dates spelled otherwise, and the segment percent-encoded or as `~` base64url, reach one
//    Durable Object (a counter's bumps run 1, 2, ...), as they reach one actor through `Http.handler`.
// 3. Names: actor and method names of the same pool (Object.prototype's members, reserved prefixes, percent
//    escapes, `~`, `?`, `#`, control characters, non-ASCII) that `Actor.define` accepts reach their actor
//    through the Worker, as through `Http.handler`.
//
// Each property prints `ok - <name>` or `not ok - <name>` with its first (shrunk) counterexample; a known cause's
// check is marked `# TODO` and does not fail the file. Environment: SHEM_PROPERTY_RUNS (cases per property),
// SHEM_PROPERTY_SEED.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "shem"
import { send } from "./send.mjs"
import { tempDir } from "./temp.mjs"

// ---------------------------------------------------------------- the definitions (the same source, in the Worker and here)

const NAMES = ["a", "constructor", "toString", "hasOwnProperty", "valueOf", "shem.x", "create:x", "finish", "fn", "call", "deliver", "seed", "~", "~a", "%", "%2F", "%2e", "a%20b", "a b", "?", "#", "a?b=c", "é", "日本", "😀", "\u0001", "\u007f", "\u0085", "a b", "+", "'", "arg:", "...", ".a"]
// (one function, called here and stringified into the Worker's source, so both hold the same definitions)
const makeDefinitions = (Schema, Actor, NAMES) => {
  const Echo = Actor.define("cecho", { make: { k: Schema.String }, methods: { bump: { result: Schema.Number }, echo: { argument: { x: Schema.Number }, result: Schema.Number } } })
  const echo = Actor.implement(Echo)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: {
    bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    echo: ({ argument, succeed }) => [succeed(argument.x)] } })
  const Keyed = Actor.define("ckeyed", { make: { s: Schema.String, n: Schema.Number, d: Schema.optionalKey(Schema.Date) }, methods: { bump: { result: Schema.Number } } })
  const keyed = Actor.implement(Keyed)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) } })
  // one actor per name (its method named by the next name in the pool), each answering who it is
  const tryDefine = (n, m) => { try { return Actor.define(n, { methods: { [m]: { result: Schema.String } } }) } catch { return undefined } }
  const named = NAMES.map((n, i) => ({ n, m: NAMES[(i + 1) % NAMES.length] })).map(({ n, m }) => ({ n, m, d: tryDefine(n, m) })).filter((x) => x.d !== undefined)
  const namedImpls = named.map(({ n, m, d }) => Actor.implement(d)({ methods: { [m]: ({ succeed }) => [succeed("who:" + n + ":" + m)] } }))
  return { Echo, echo, Keyed, keyed, named, namedImpls }
}
const dir = tempDir(join(tmpdir(), "shem-cf-props-"))
const workerOut = join(dir, "worker.mjs")
const src = new URL("../src", import.meta.url).pathname
await build({
  stdin: { contents: `import { Schema } from "effect"\nimport { Actor } from "shem"\nimport { host } from "./shem-cloudflare.js"\nconst { echo, keyed, namedImpls } = (${makeDefinitions.toString()})(Schema, Actor, ${JSON.stringify(NAMES)})\nconst hosted = host({ actors: [echo, keyed, ...namedImpls] })\nexport class ShemActor extends hosted.ShemActor {}\nexport default hosted.worker\n`, resolveDir: src, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022", outfile: workerOut, external: ["cloudflare:*"], logLevel: "error"
})
const { Echo, echo, Keyed, keyed, named, namedImpls } = makeDefinitions(Schema, Actor, NAMES)

// ---------------------------------------------------------------- the runner

const runs = (d) => { const n = Number(process.env.SHEM_PROPERTY_RUNS); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d }
const seedText = process.env.SHEM_PROPERTY_SEED ?? "shem"
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
const rng = (label) => { let a = hash(`${seedText}:${label}`); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const pick = (r, xs) => xs[Math.floor(r() * xs.length)]
let failed = false
/**
 * Check `prop` (a case to undefined, or { reason, bucket? }) on `count` generated cases; a failing case is shrunk
 * greedily with `shrink`. Prints one line per check: unknown failures, then each known cause marked TODO.
 */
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
    for (let tries = 0, moved = true; moved && tries < 200;) {
      moved = false
      for (const s of shrink(c)) { if (++tries >= 200) break; const g = await prop(s); if (g && (g.bucket ?? "") === bucket) { c = s; f = g; moved = true; break } }
    }
    if (!mark) failed = true
    console.log(`not ok - ${label}${mark ? ` # TODO known: ${mark}` : ""}\n  counterexample (after ${hit.at} cases): ${display(c)}\n  why: ${f.reason}`)
  }
  await report("", name)
  for (const k of known) await report(k.bucket, `${name} [${k.bucket}]`, k.note)
  for (const [b, hit] of found) if (b !== "" && !known.some((k) => k.bucket === b)) { failed = true; console.log(`not ok - ${name}: a failure bucketed ${b} no known cause names\n  ${hit.f.reason}`) }
}

// ---------------------------------------------------------------- the servers

const quiet = Logger.layer([])
const scope = await Effect.runPromise(Scope.make())
const ctx = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(echo), ShemProvider.host(keyed), ...namedImpls.map((i) => ShemProvider.host(i))).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)), scope))
const handle = await Effect.runPromise(Effect.provide(Http.handler(Echo, Keyed, ...named.map((x) => x.d)), ctx))
const mf = new Miniflare({ modules: true, scriptPath: workerOut, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" } })
const viaHandler = async (path, init) => { const r = await handle(new Request(`http://shem${path}`, init)); return `${r.status} ${(await r.text()).trim().slice(0, 160)}` }
const viaWorker = async (path, init) => { if (process.env.SHEM_PROPERTY_DEBUG) { const x = await viaWorker0(path, init); console.error("# worker", path.slice(0, 80), x.slice(0, 80)); return x } return viaWorker0(path, init) }
const viaWorker0 = async (path, init) => {
  try { const r = await send(mf, `http://shem${path}`, { ...init, signal: AbortSignal.timeout(20000) }); return `${r.status} ${(await r.text()).trim().slice(0, 160)}` }
  catch (e) { return `no answer: ${String(e).slice(0, 100)}` }
}
const status = (x) => x.split(" ")[0]
const tilde = (key) => `~${Buffer.from(key, "utf8").toString("base64url")}`
const enc = (n) => { try { return encodeURIComponent(n) } catch { return undefined } }

try {
  // ---------------------------------------------------------------- 1. statuses
  const KEYS = ["percent", "tilde", "badTilde", "notJson", "wrongShape", "singleton", "neverCreated", "empty"]
  const keyOf = (k) => {
    const good = 'arg:{"k":"a/b"}'
    return { percent: encodeURIComponent(good), tilde: tilde(good), badTilde: "~!!", notJson: encodeURIComponent("arg:{"), wrongShape: encodeURIComponent('arg:{"k":1}'),
      singleton: encodeURIComponent("arg:"), neverCreated: encodeURIComponent("create:never-made"), empty: "" }[k]
  }
  const genReq = (r) => ({ actor: pick(r, ["known", "unknown"]), key: pick(r, KEYS), method: pick(r, ["bump", "echo", "missing", "constructor", "__proto__"]),
    body: pick(r, ["none", "null", "valid", "notJson", "wrongShape", "extraKey"]), verb: pick(r, ["POST", "POST", "GET", "PUT"]) })
  const bodyOf = (q) => ({ none: undefined, null: "null", valid: q.method === "echo" ? '{"x":3}' : undefined, notJson: "{nope", wrongShape: '{"x":"three"}', extraKey: '{"x":3,"y":4}' }[q.body])
  // (the cause pass 102 found, the Worker reading the body before the route, is fixed: none is known)
  const STATUS_KNOWN = []
  await property("the Worker's routes give each request the status Http.handler gives", runs(150), genReq, async (q) => {
    const path = `/${q.actor === "known" ? "cecho" : "nobody"}/${keyOf(q.key)}/${encodeURIComponent(q.method)}`
    const body = q.verb === "GET" ? undefined : bodyOf(q)
    const init = { method: q.verb, ...(body === undefined ? {} : { body }) }
    const [h, w] = [await viaHandler(path, init), await viaWorker(path, init)]
    if (status(h) === status(w)) return undefined
    return { reason: `${q.verb} ${path} (body ${JSON.stringify(body)}): Http.handler answered ${h}, the Worker ${w}` }
  }, { shrink: (q) => [...(q.verb !== "POST" ? [{ ...q, verb: "POST" }] : []), ...(q.key !== "percent" ? [{ ...q, key: "percent" }] : []), ...(q.body !== "none" ? [{ ...q, body: "none" }] : []), ...(q.method !== "bump" ? [{ ...q, method: "bump" }] : [])], known: STATUS_KNOWN })

  // ---------------------------------------------------------------- 2. keys
  const STRINGS = ["k", "", "a/b", "a\\b", "~x", "%", "%2F", "a b", "é", "😀", "\u0000", "\u001f", "\u007f", " ", "\ud800", "\"", "arg:", "x".repeat(1500)]
  const NUMBERS = [0, -0, 1, 1.5, -7, 1e21, 1e-7]
  const escaped = (s) => `"${Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, "0")}`).join("")}"`
  const keyText = (v, sp) => {
    const str = (s) => sp.escape ? escaped(s) : JSON.stringify(s)
    const num = sp.number === "exp" && v.n !== 0 ? v.n.toExponential().replace("e+", "E+") : sp.number === "decimal" && Number.isInteger(v.n) && Math.abs(v.n) < 1e21 ? `${JSON.stringify(v.n)}.0` : JSON.stringify(v.n)
    const fields = [["s", str(v.s)], ["n", num]]
    if (v.d !== undefined) { const iso = new Date(v.d).toISOString(); fields.push(["d", str(sp.date === "noMillis" && iso.endsWith(".000Z") ? iso.replace(".000Z", "Z") : sp.date === "offset" ? iso.replace("Z", "+00:00") : iso)]) }
    if (sp.extra) fields.push(["zz", "[1]"])
    return `{${(sp.reversed ? fields.reverse() : fields).map(([k, x]) => `${str(k)}:${x}`).join(",")}}`
  }
  let serial = 0
  const genKey = (r) => ({ v: { s: `${pick(r, STRINGS)}${pick(r, STRINGS)}#${serial++}`, n: pick(r, NUMBERS), ...(r() < 0.5 ? { d: pick(r, [0, 1600000000123, 1600000000000]) } : {}) },
    bumps: Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({ server: pick(r, ["worker", "worker", "handler"]), form: pick(r, ["percent", "tilde"]),
      sp: { reversed: r() < 0.5, extra: r() < 0.5, escape: r() < 0.5, number: pick(r, ["as", "exp", "decimal"]), date: pick(r, ["as", "noMillis", "offset"]) } })) })
  // (the handler and the Worker hold different actors: each server's bumps count on their own)
  await property("equal constructor arguments, however their key is spelled, reach one Durable Object through the Worker (and one actor through Http.handler)", runs(60), genKey, async (c) => {
    const counts = { worker: 0, handler: 0 }
    for (const [i, b] of c.bumps.entries()) {
      const key = `arg:${keyText(c.v, b.sp)}`
      const path = `/ckeyed/${b.form === "tilde" ? tilde(key) : encodeURIComponent(key)}/bump`
      const got = b.server === "worker" ? await viaWorker(path, { method: "POST" }) : await viaHandler(path, { method: "POST" })
      const want = `200 ${++counts[b.server]}`
      if (got !== want) return { reason: `bump ${i + 1} through ${b.server === "worker" ? "the Worker" : "Http.handler"} (${b.form}) with the key ${key.slice(0, 200)} answered ${got}, not ${want}` }
    }
    return undefined
  }, { shrink: (c) => c.bumps.length > 1 ? c.bumps.map((_, i) => ({ ...c, bumps: c.bumps.filter((_, j) => j !== i) })) : [], display: (c) => JSON.stringify(c).slice(0, 600) })

  // ---------------------------------------------------------------- 3. names
  console.log(`# ${named.length} of ${NAMES.length} names accepted as actor names: ${JSON.stringify(named.map((x) => x.n))}`)
  await property("every accepted actor and method name reaches its actor through the Worker as through Http.handler", runs(60), (r) => pick(r, named), async ({ n, m }) => {
    const [en, em] = [enc(n), enc(m)]
    if (en === undefined || em === undefined) return undefined
    const path = `/${en}/${encodeURIComponent("arg:")}/${em}`
    const want = `200 ${JSON.stringify(`who:${n}:${m}`)}`
    const [h, w] = [await viaHandler(path, { method: "POST" }), await viaWorker(path, { method: "POST" })]
    if (h !== want) return { reason: `the actor ${JSON.stringify(n)}'s method ${JSON.stringify(m)} through Http.handler answered ${h}, not ${want}` }
    if (w !== want) return { reason: `the actor ${JSON.stringify(n)}'s method ${JSON.stringify(m)} through the Worker answered ${w}, not ${want}` }
    return undefined
  }, { display: (x) => JSON.stringify({ n: x.n, m: x.m }) })
} finally {
  await mf.dispose()
  await Effect.runPromise(Scope.close(scope, Exit.void))
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
