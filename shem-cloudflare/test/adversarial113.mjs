// Adversarial regressions for the Cloudflare provider, pass 113, on Miniflare (as test/adversarial112.mjs). Each check
// fails before its fix. Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

// ADV113-CF1 (noted under decision 297, not a bug: function calls are at least once): a write the storage refused
// sends the actor back to what is stored, and the next wire restores it; `load` then ran again every function call the
// stored actor waits on, even one still running in this object's memory (nothing was evicted). The first run went on
// unseen: the restored call's elements and interruption reached only the second run, so the first ran, and could
// receive, for ever. `load` now runs again only the calls this object no longer runs.
const source = `
import { Cause, Effect, Schema, Exit } from "effect"
import { Actor, Fn, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Sum = Fn.define("sum113cf", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() => { globalThis.__runs = (globalThis.__runs ?? 0) + 1; return Fn.fold(0, (total, n) => n === 0 ? Cause.Done(total) : total + n) })
const Adder = Actor.define("adder113cf", { methods: { go: { result: Schema.Number }, poke: { result: Schema.Number } } })
const adder = Actor.implement(Adder)({
  methods: {
    go: Method.implement(Adder.methods.go)({
      calls: { s: Call.one(Sum), t1: Call.one(Timer.Sleep), t2: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.s(undefined), request.t1({ millis: 50 })],
        response: {
          t1: ({ calls, send, request }) => calls.s ? [send(calls.s, 5), request.t2({ millis: 600 })] : [],
          t2: ({ calls, send }) => calls.s ? [send(calls.s, 2), send(calls.s, 0)] : [],
          s: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)]
        }
      }
    }),
    poke: ({ succeed }) => [succeed(0)]
  }
})
const Front = Actor.define("front113cf", { methods: { go: { result: Schema.Number } } })
const front = Actor.implement(Front)({
  methods: {
    go: Method.implement(Front.methods.go)({
      calls: { a: Call.one(Adder.methods.go) },
      on: { start: ({ request }) => [request.a(undefined, Actor.idFor(Adder)())], response: { a: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})
const hosted = host({ actors: [adder, front], functions: sum })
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
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? refusing(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path === "/arm") { globalThis.__arm = true; return new Response("armed") }
    if (path === "/runs") return new Response(JSON.stringify({ runs: globalThis.__runs ?? 0, refused: globalThis.__refused === true }))
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-adv113-"))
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
    const going = post(`/front113cf/${encodeURIComponent("arg:")}/go`, "", 20000)
    // (armed once the function call runs, not after a fixed 250 ms: on a loaded machine the adder's first turn, which
    // takes the call, came after it, and the turn refused must be a later one, the call still running)
    const until = Date.now() + 10_000
    while (!/"runs":[1-9]/.test(await post("/runs", ""))) {
      if (Date.now() > until) throw new Error(`the function call never began: ${await post("/runs", "")}`)
      await new Promise((r) => setTimeout(r, 10))
    }
    await post("/arm", "")
    const poked = await post(`/adder113cf/${encodeURIComponent("arg:")}/poke`, "")
    const poked2 = await post(`/adder113cf/${encodeURIComponent("arg:")}/poke`, "")
    const got = await going
    const runs = await post("/runs", "")
    assert.equal(got, "200 7", `the function call's total: ${got}`)
    assert.match(runs, /"refused":true/, `the control: the storage refused the poke's write (${poked}; ${poked2})`)
    assert.match(runs, /"runs":1,/, `the function call ran more than once: ${runs}`)
    // (the poke whose write was refused runs again, decision 481: its caller hears the run that is stored)
    assert.match(poked, /^200 /, `the poke whose write the storage refused was not run again: ${poked}`)
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
