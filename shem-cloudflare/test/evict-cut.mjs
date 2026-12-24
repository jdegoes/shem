// What `shem restart <actor> <key>` on cloudflare-local says it cut (decision 708): `cut` is whether a turn was under
// way and the eviction cut it, read by the object in the same synchronous step as its abort (src/local.mjs's
// `evictionEntry` and `evictOne`, the launcher's own, and the object's `turnUnderWay`). A call waiting on a function is
// no turn: its object is evicted with nothing cut.
//
// The turn is held under way by this test's own object class (product code has no hook): it wraps the object's
// `state.storage` so that, once armed, the turn's write waits on a gate the test opens. The eviction loses the turn's
// memory and its write. The law (the guide's `restart`, as Golem keeps it in restart-actor-mid-turn) is that a cut
// turn's work resumes, its effect once. EC-CF1 asserts what cloudflare-local does today, a known defect against that
// law (ticket 125): the invoke is stored only by its first turn's write, so its caller hears Interrupted and the
// effect happens zero times, until a retry with the same Idempotency-Key applies it once. It flips to the law (the
// caller hears 7, the effect once) when ticket 125 lands. (The Map of evictions and the gate are module state of the one bundled script, which the Worker and the
// object share in Miniflare, as `shem restart` does.)
//
// It bundles the Worker from `src` (esbuild, no type check), or from SHEM_EVICT_CUT_SRC (test/evict-cut-mutants.mjs's
// copies). Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const src = process.env.SHEM_EVICT_CUT_SRC ?? new URL("../src", import.meta.url).pathname
const { evictionEntry, evictOne } = await import(join(src, "local.mjs"))

const source = `
import { Effect, Exit, Schema } from "effect"
import { Actor, Call, Fn, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const G = (globalThis.__ec ??= { made: 0, writes: 0, runs: 0, armed: false, reached: false, open: undefined })
// (a counter; one isolate holds every object under Miniflare)
const Counter = Actor.define("counterec", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
// (an actor whose answer waits on a slow function)
const Long = Fn.define("longec", { argument: { millis: Schema.Number }, result: Schema.String })
const long = Fn.implement(Long)(({ millis }) => Effect.suspend(() => { G.runs++; return Effect.as(Effect.sleep(millis), "worked") }))
const Job = Actor.define("jobec", { make: { n: Schema.String }, methods: { run: { argument: { millis: Schema.Number }, result: Schema.String } } })
const job = Actor.implement(Job)({
  methods: {
    run: Method.implement(Job.methods.run)({ calls: { f: Call.one(Long) }, on: {
      start: ({ argument, request }) => [request.f(argument)],
      response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } } })
  }
})
const hosted = host({ actors: [counter, job], functions: long })
// (the held counter's object: how many times it was made (restored), and its writes; once armed, its next write waits
// on the gate, its turn under way until the test opens it)
const gated = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put" || k === "transaction") return async (...a) => {
    if (G.armed) { G.armed = false; G.reached = true; await new Promise((open) => { G.open = open }) }
    G.writes++
    return v.apply(t, a)
  }
  return v.bind(t)
} })
class Gated extends hosted.ShemActor {
  constructor(state, env) {
    const held = state.id.equals(env.SHEM.idFromName('counterec/arg:{"start":5}'))
    if (held) G.made++
    super(held ? new Proxy(state, { get: (t, k) => k === "storage" ? gated(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }) : state, env)
  }
}
const own = { fetch(request, env, ctx) {
  const path = new URL(request.url).pathname
  if (path === "/arm") { G.armed = true; G.reached = false; return new Response("armed") }
  if (path === "/gate") return Response.json({ reached: G.reached, made: G.made, writes: G.writes, runs: G.runs })
  if (path === "/open") { G.open?.(); G.open = undefined; return new Response("opened") }
  return hosted.worker.fetch(request, env, ctx)
} }
${evictionEntry({ base: "Gated", worker: "own" })}
`
const dir = tempDir(join(tmpdir(), "shem-cf-ec-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: src, loader: "ts" },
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
const post = async (path, body = "", ms = 20000, headers = {}) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, headers, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const gate = async () => JSON.parse((await post("/gate")).slice(4))
/** Waits, by polling every 20 ms, until `ready` holds (at most 10 s, else it fails naming `what`). */
const until = async (what, ready) => {
  for (const t0 = Date.now(); !(await ready());) {
    if (Date.now() - t0 > 10_000) throw new Error(`${what}: not within 10 s`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const saved = console.error
try {
  console.error = () => {}
  await check("EC-CF1 an actor's object evicted with a turn under way (its write held): cut true; today (ticket 125) its caller hears Interrupted, the effect zero times, and a retry with its Idempotency-Key applies it once", async () => {
    const key = encodeURIComponent('arg:{"start":5}'), name = 'counterec/arg:{"start":5}'
    assert.equal(await post(`/counterec/${key}/next`), "200 6", "the control: not evicted")
    assert.equal(await post("/arm"), "200 armed")
    const idem = { "idempotency-key": "ec-cf1-held" }
    const answer = post(`/counterec/${key}/next`, "", 20000, idem)
    await until("the turn's write reached the gate", async () => (await gate()).reached)
    const held = await gate()
    assert.equal(held.made, 1, "made once before the eviction")
    assert.deepEqual(await evictOne(mf, name), { cut: true }, "a turn under way: cut")
    // (its memory and its held write lost, the invoke with them: ticket 125's defect, against the law's "200 7")
    assert.equal(await answer, '409 {"interrupted":true}', "today: the caller hears Interrupted (ticket 125)")
    const after = await gate()
    assert.equal(after.made, 2, "the object restored from its storage")
    assert.equal(after.writes, held.writes, "the cut turn not run again: nothing stored for it")
    // (the retry, as the CLI's `--idempotency-key` gives it: the effect applied once, on the stored 6)
    assert.equal(await post(`/counterec/${key}/next`, "", 20000, idem), "200 7", "a retry with its Idempotency-Key applies it once")
    assert.equal(await post(`/counterec/${key}/next`), "200 8", "its effect happened once")
    await post("/open")
  })
  await check("EC-CF2 an actor's object evicted idle: cut false", async () => {
    const key = encodeURIComponent('arg:{"start":0}')
    assert.equal(await post(`/counterec/${key}/next`), "200 1")
    assert.deepEqual(await evictOne(mf, 'counterec/arg:{"start":0}'), { cut: false }, "no turn under way: nothing cut")
    assert.equal(await post(`/counterec/${key}/next`), "200 2", "its state kept")
  })
  await check("EC-CF3 an actor's object evicted while a call on it waits on a function: no turn, so cut false, and the call hears its real end", async () => {
    const key = encodeURIComponent('arg:{"n":"a"}')
    const runs = (await gate()).runs
    const answer = post(`/jobec/${key}/run`, '{"millis":1500}')
    await until("the function has started", async () => (await gate()).runs > runs)
    assert.deepEqual(await evictOne(mf, 'jobec/arg:{"n":"a"}'), { cut: false }, "a call waiting on a function is no turn")
    assert.equal(await answer, '200 "worked"', "the call in flight hears its real end")
  })
  await check("EC-CF4 the Worker keeps nothing of an eviction once read: its id read again finds nothing", async () => {
    const r = await mf.dispatchFetch("https://shem/.shem/evicted?id=none")
    assert.deepEqual(await r.json(), {}, "an unknown id: nothing")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
