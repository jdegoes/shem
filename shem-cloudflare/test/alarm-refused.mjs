// An alarm run a refused write cuts short comes back soon, on Miniflare: the due timer it could not move to the outbox
// moves on its next run, and the caller waiting on it hears its end. (The alarm's end set the alarm for the next kept
// end, or a minute on when the collection of ends was refused as well: that replaced the runtime's retry of the run
// that threw, and the timer waited that long, a minute or a quarter of an hour, the program hung; found by
// test/properties-refusals.mjs, whose counterexample RA-CF5 runs as it was drawn.) And a caller's acknowledgement the
// storage refuses is sent again by the Worker (once refused, what it deletes was left until collected).
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Call, Method, Timer } from "shem"
import { host } from "./shem-cloudflare.js"
// (a method that waits on a timer, then answers: its timer moves to the outbox from the alarm)
const Napper = Actor.define("napra", { make: { n: Schema.String }, methods: { nap: { argument: { millis: Schema.Number }, result: Schema.String } } })
const napper = Actor.implement(Napper)({
  methods: {
    nap: Method.implement(Napper.methods.nap)({ calls: { z: Call.one(Timer.Sleep) }, on: {
      start: ({ argument, request }) => [request.z(argument)],
      response: { z: ({ succeed }) => [succeed("rested")] } } })
  }
})
const hosted = host({ actors: [napper] })
// (armed, the storage refuses the first put that moves a due timer to the outbox, and, \`until\` lifted, every put for
// 300 ms after it; or, \`ends\` armed, the next that many deletes of a kept end; /refused: how many it refused)
const plan = (globalThis.__planRa ??= { armed: false, until: false, since: 0, refused: 0, ends: 0 })
const guarded = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    const moving = typeof a === "object" && a !== null && "outSeq" in a && Object.keys(a).some((key) => key.startsWith("out:"))
    if (plan.armed && moving) { plan.armed = false; plan.since = Date.now(); plan.refused++; throw new RangeError("the storage refused the write (planned)") }
    if (plan.until && plan.since > 0 && Date.now() - plan.since < 300) { plan.refused++; throw new RangeError("the storage refused the write (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "delete") return (a, ...r) => {
    if (plan.ends > 0 && (Array.isArray(a) ? a : [a]).some((key) => String(key).startsWith("cend:"))) { plan.ends--; plan.refused++; throw new RangeError("the storage refused the write (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env); this.raw = state.storage }
  async fetch(request) {
    // (an end kept for a caller, due to be collected in a quarter of an hour: its expiry mark, as a kept end has)
    if (new URL(request.url).pathname === "/ends") return new Response(String((await this.raw.list({ prefix: "cend:" })).size))
    if (new URL(request.url).pathname === "/seed") { await this.raw.put("cexp:" + String(Date.now() + 900000).padStart(15, "0") + ":ext-seeded", 1); return new Response("seeded") }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/plan" && url.searchParams.has("ends")) { plan.ends = Number(url.searchParams.get("ends")); plan.refused = 0; return new Response("planned") }
    if (url.pathname === "/plan") { plan.armed = true; plan.until = url.searchParams.get("until") === "1"; plan.since = 0; plan.refused = 0; return new Response("planned") }
    if (url.pathname === "/refused") return new Response(String(plan.refused))
    if (url.pathname === "/ends") return env.SHEM.get(env.SHEM.idFromName(url.searchParams.get("name"))).fetch("http://object/ends", { method: "POST", body: "{}" })
    if (url.pathname === "/seed") return env.SHEM.get(env.SHEM.idFromName(url.searchParams.get("name"))).fetch("http://object/seed", { method: "POST", body: "{}" })
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-ra-"))
const out = join(dir, "worker.mjs")
const src = process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname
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
const post = async (path, body = "", ms = 10000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const nap = (n) => post(`/napra/${encodeURIComponent(`arg:{"n":"${n}"}`)}/nap`, '{"millis":20}')
const saved = console.error
try {
  console.error = () => {}
  await check("RA-CF1 the control: no write refused, the nap ends", async () => {
    assert.equal(await nap("a"), '200 "rested"')
  })
  await check("RA-CF2 the alarm's move of the due timer refused, and every write for 300 ms after (the collection of ends too): the alarm comes back, the nap ends within 10 s", async () => {
    assert.equal(await post("/plan?until=1"), "200 planned")
    assert.equal(await nap("b"), '200 "rested"')
    assert.ok(Number((await post("/refused")).slice(4)) >= 2, "the storage refused fewer than two writes")
  })
  await check("RA-CF3 the alarm's move of the due timer refused once, with an end kept to be collected in a quarter of an hour: the alarm comes back, not then, and the nap ends within 10 s", async () => {
    assert.equal(await post(`/seed?name=${encodeURIComponent('napra/arg:{"n":"c"}')}`), "200 seeded")
    assert.equal(await post("/plan?until=0"), "200 planned")
    assert.equal(await nap("c"), '200 "rested"')
    assert.equal(await post("/refused"), "200 1", "the storage refused no write")
  })
  await check("RA-CF4 the caller's acknowledgement of the end refused twice by the storage: the Worker sends it again, and the end is no longer kept within 3 s", async () => {
    assert.equal(await post("/plan?ends=2"), "200 planned")
    assert.equal(await nap("d"), '200 "rested"')
    const ends = `/ends?name=${encodeURIComponent('napra/arg:{"n":"d"}')}`
    let left = ""
    for (let t = 0; t < 3000; t += 50) { left = await post(ends); if (left === "200 0") break; await new Promise((r) => setTimeout(r, 50)) }
    assert.equal(left, "200 0", "the end is still kept")
    assert.equal(await post("/refused"), "200 2", "the storage refused fewer writes than planned")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }

// the property's counterexample, as it was drawn (its refusal at the write the property picks over a clean run's)
const drawn = {"progs":[{"n":1,"steps":[{"t":"cancel","x":16,"xs":[]},{"t":"work","x":1,"xs":[]}]},{"n":2,"steps":[{"t":"tell","x":19,"xs":[]},{"t":"work","x":19,"xs":[]},{"t":"note","x":22,"xs":[]},{"t":"read","x":20,"xs":[]},{"t":"note","x":22,"xs":[]},{"t":"fail","x":0,"xs":[]}]},{"n":3,"steps":[{"t":"read","x":7,"xs":[]},{"t":"fn","x":29,"xs":[]},{"t":"spawn","x":25,"xs":[]},{"t":"read","x":29,"xs":[]},{"t":"hold","x":0,"xs":[]}]}],"waits":[2,6,0],"cut":0.722147723659873,"variant":"sqlite","kind":"put","how":"refused until lifted","at":"a drawn write"}
await check("RA-CF5 test/properties-refusals.mjs's counterexample (sqlite / put / refused until lifted / a drawn write): every program whose kick answered is heard ended, and everything settles", async () => {
  const r = spawnSync(process.execPath, [new URL("./properties-refusals.mjs", import.meta.url).pathname], { env: { ...process.env, SHEM_PROPERTY_CASE: JSON.stringify(drawn) }, encoding: "utf8", maxBuffer: 1 << 26 })
  const lines = r.stdout.split("\n").filter((l) => l.startsWith("ok - ") || l.startsWith("not ok - ") || l.startsWith("  ") || l.startsWith("    "))
  assert.equal(r.status, 0, lines.join("\n"))
})
process.exit(failed ? 1 : 0)
