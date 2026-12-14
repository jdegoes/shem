// Adversarial regressions for the Cloudflare provider, pass 110, on Miniflare (as test/adversarial108.mjs). Each check
// fails before its fix. Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

// ADV110-CF1 (pass 109's intermittent test/properties-refusals.mjs failure, made deterministic): an alarm the storage
// refused while a numbered send waited for its retry was never set again. A triggered request whose receiver's turn
// was refused (its timer's `setAlarm`, here) is refused back to its sender, which holds it and arms its alarm for the
// retry (`retryLater`, src/shem-cloudflare.ts); with that `setAlarm` refused too, the failure was only logged: no alarm
// woke the sender again, the destination stayed held, and the request (with every later one to that actor) was never
// delivered once the storage took writes again. Now an alarm that cannot be set is tried again from memory, backing
// off, until it is set.
const source = `
import { Effect, Schema, Exit } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Napper = Actor.define("nap110cf", { make: { r: Schema.String }, methods: { nap: { argument: Schema.Number }, count: { result: Schema.Number } } })
const napper = Actor.implement(Napper)({
  state: Schema.Number,
  methods: {
    nap: Method.implement(Napper.methods.nap)({ calls: { z: Call.one(Timer.Sleep) }, on: { start: ({ argument: state, request }) => [request.z({ millis: state })], response: { z: ({ succeed }) => [succeed()] } } }),
    count: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }), ended: { nap: ({ state }) => ({ state: state + 1 }) } }
})
const Kicker = Actor.define("kick110cf", { make: { r: Schema.String }, methods: { kick: { argument: Schema.String } } })
const kicker = Actor.implement(Kicker)({ calls: { nap: Call.one(Napper.methods.nap) }, methods: { kick: ({ argument, request, trigger }) => [trigger.nap(50, Actor.idFor(Napper)({ r: argument }))] } })
const Kid = Actor.define("kid110cf", { make: { start: Schema.Number }, methods: { value: { result: Schema.Number } } })
const kid = Actor.implement(Kid)({ state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) }, methods: { value: ({ state, succeed }) => [succeed(state * 10)] } })
const Spawner = Actor.define("spawn110cf", { make: { r: Schema.String }, methods: { spawn: { argument: Schema.Number, result: Schema.String } } })
const spawner = Actor.implement(Spawner)({
  methods: {
    spawn: Method.implement(Spawner.methods.spawn)({
      calls: { mk: Call.one(Actor.create(Kid)), kv: Call.one(Kid.methods.value) },
      on: {
        start: ({ argument: state, request }) => [request.mk({ start: state })],
        response: {
          mk: ({ response, request, succeed }) => Exit.isSuccess(response) ? [request.kv(undefined, response.value)] : [succeed("not created")],
          kv: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? String(response.value) : Exit.hasInterrupts(response) ? "interrupted" : "failed")]
        }
      }
    })
  }
})
const hosted = host({ actors: [napper, kicker, kid, spawner] })
// (what to refuse: every \`kind\` write whose keys match \`match\` (any, if none), until lifted, or the next one if \`once\`)
const plan = { kind: undefined, match: null, once: false, hits: 0 }
const refusing = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put" || k === "setAlarm") return (...args) => {
    const keys = typeof args[0] === "object" && args[0] !== null ? Object.keys(args[0]) : [String(args[0])]
    if (plan.kind === k && (plan.match == null || keys.includes(plan.match))) { plan.hits++; if (plan.once) plan.kind = null; throw new RangeError("the storage refused the write (planned)") }
    return v.apply(t, args)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(refusing(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? refusing(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === "/plan") { const p = await request.json(); Object.assign(plan, p); return new Response(JSON.stringify(plan)) }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-adv110-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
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
const post = async (path, body, ms = 10000) => {
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
    return `${r.status} ${(await r.text()).slice(0, 200)}`
  } catch (e) { return `no answer in ${ms / 1000} s` }
}
const plan = async (p) => JSON.parse((await post("/plan", JSON.stringify(p))).slice(4))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const saved = console.error
try {
  console.error = () => {}
  await check("ADV110-CF1 a triggered request refused to its sender while its alarm is refused too is delivered once the storage takes alarms again", async () => {
    await plan({ kind: "setAlarm", hits: 0 })
    const kicked = await post(`/kick110cf/${encodeURIComponent('arg:{"r":"k1"}')}/kick`, JSON.stringify("n1"))
    assert.match(kicked, /^200 /, `the kick was not answered: ${kicked}`)
    await sleep(300)
    const p = await plan({ kind: null })
    assert.ok(p.hits >= 2, `the control: the storage refused the receiver's alarm and the sender's (${p.hits} refusal(s))`)
    let count = ""
    for (let t = 0; t < 12000; t += 100) {
      count = await post(`/nap110cf/${encodeURIComponent('arg:{"r":"n1"}')}/count`, "")
      if (/^200 1$/.test(count)) break
      await sleep(100)
    }
    assert.match(count, /^200 1$/, `the triggered nap was never served once alarms were taken again (count: ${count})`)
  })
  await check("ADV110-CF2 a creation whose record the storage refuses is sent again, not dropped: the created actor answers", async () => {
    await plan({ kind: "put", match: "created", once: true, hits: 0 })
    const got = await post(`/spawn110cf/${encodeURIComponent('arg:{"r":"s1"}')}/spawn`, "7", 15000)
    const p = await plan({ kind: null })
    assert.equal(p.hits, 1, "the control: the storage refused the creation's record")
    assert.match(got, /^200 "70"$/, `the created actor never answered: ${got}`)
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
