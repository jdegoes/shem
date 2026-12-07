// Adversarial regressions for the Cloudflare provider, pass 113, on Miniflare (as test/adversarial112.mjs). Each check
// fails before its fix. Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

// ADV113-CF1 (noted under decision 297, not a bug: function calls are at least once): a write the storage refused
// sends the actor back to what is stored, and the next wire restores it; `load` then ran again every function call the
// stored actor waits on, even one still running in this object's memory (nothing was evicted). The first run went on
// unseen: the restored call's elements and interruption reached only the second run, so the first ran, and could
// receive, for ever. `load` now runs again only the calls this object no longer runs.
const source = `
import { Cause, Effect, Schema } from "effect"
import { Actor, Child, Fn, Timer } from "shem"
import { serve } from "./shem-cloudflare.js"
const Sum = Fn.define("sum113cf", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() => { globalThis.__runs = (globalThis.__runs ?? 0) + 1; return Fn.fold(0, (total, n) => n === 0 ? Cause.Done(total) : total + n) })
const Adder = Actor.define("adder113cf", { methods: { go: { result: Schema.Number }, poke: { result: Schema.Number } } })
const adder = Actor.implement(Adder)({
  methods: {
    go: Child.invocation(Adder.methods.go, {
      children: { s: Child.one(Sum), t1: Child.one(Timer.Sleep), t2: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("s", undefined), call("t1", { millis: 50 })],
        done: {
          t1: ({ children, send, call }) => children.s ? [send(children.s, 5), call("t2", { millis: 600 })] : [],
          t2: ({ children, send }) => children.s ? [send(children.s, 2), send(children.s, 0)] : [],
          s: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)]
        }
      }
    }),
    poke: ({ succeed }) => [succeed(0)]
  }
})
const Front = Actor.define("front113cf", { methods: { go: { result: Schema.Number } } })
const front = Actor.implement(Front)({
  methods: {
    go: Child.invocation(Front.methods.go, {
      children: { a: Child.one(Adder.methods.go) },
      on: { start: ({ call }) => [call("a", undefined, Actor.upsert(Adder)())], done: { a: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)] } }
    })
  }
})
const served = serve({ actors: [adder, front], functions: sum })
// (the adder's storage refuses one snapshot write, once armed: the poke's)
const refusing = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (globalThis.__arm && typeof a === "object" && a !== null && "hostParts" in a && String(a.name ?? "").startsWith("adder113cf/")) { globalThis.__arm = false; globalThis.__refused = true; return Promise.reject(new Error("the storage is busy")) }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(refusing(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends served.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? refusing(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === "/arm") { globalThis.__arm = true; return new Response("armed") }
    if (path === "/runs") return new Response(JSON.stringify({ runs: globalThis.__runs ?? 0, refused: globalThis.__refused === true }))
    return served.worker.fetch(request, env)
  }
}
`
const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv113-"))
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
const saved = console.error
try {
  console.error = () => {}
  await check("ADV113-CF1 a turn the storage refused does not run again a function call still running in its object", async () => {
    const going = post(`/front113cf/${encodeURIComponent("upsert:")}/go`, "", 20000)
    await new Promise((r) => setTimeout(r, 250))
    await post("/arm", "")
    const poked = await post(`/adder113cf/${encodeURIComponent("upsert:")}/poke`, "")
    const poked2 = await post(`/adder113cf/${encodeURIComponent("upsert:")}/poke`, "")
    const got = await going
    const runs = await post("/runs", "")
    assert.equal(got, "200 7", `the function call's total: ${got}`)
    assert.match(runs, /"refused":true/, `the control: the storage refused the poke's write (${poked}; ${poked2})`)
    assert.match(runs, /"runs":1,/, `the function call ran more than once: ${runs}`)
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
