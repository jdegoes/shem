// Adversarial regressions for the Cloudflare provider, pass 112, on Miniflare (as test/adversarial103.mjs). Each check
// fails before its fix. Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

// ADV112-CF1: a function call runs in its caller's object, and the elements the caller sends it (`send`) went only to
// the running call's memory. An eviction loses the call, and a restored object re-runs it from the start (at least
// once, same key), but the elements sent before were never sent again: the re-run call saw only what came after, and
// answered a wrong total (or waited for ever). Core's guide (Durability): a re-sent request is "followed by the
// elements its caller had sent it that the callee may not hold"; core keeps them (decision 299), and Cloudflare's
// README documents no such limit (G1, G6). The object now stores each element it sends a function call with the turn
// that sent it, until the call ends, and a restored object sends them again after the re-run call.
const source = `
import { Cause, Effect, Schema, Exit } from "effect"
import { Actor, Fn, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Sum = Fn.define("sum112cf", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() => Fn.fold(0, (total, n) => { globalThis.__seen = (globalThis.__seen ?? 0) + 1; return n === 0 ? Cause.Done(total) : total + n }))
const Adder = Actor.define("adder112cf", { methods: { go: { result: Schema.Number } } })
const adder = Actor.implement(Adder)({
  methods: {
    go: Method.implement(Adder.methods.go)({
      calls: { s: Call.one(Sum), t1: Call.one(Timer.Sleep), t2: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.s(undefined), request.t1({ millis: 50 })],
        response: {
          t1: ({ calls, send, request }) => calls.s ? [send(calls.s, 5), send(calls.s, 2), request.t2({ millis: 300 })] : [],
          t2: ({ calls, send }) => calls.s ? [send(calls.s, 0)] : [],
          s: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)]
        }
      }
    })
  }
})
// (called from another actor: the external call waits in the front's object, which the eviction leaves alone)
const Front = Actor.define("front112cf", { methods: { go: { result: Schema.Number } } })
const front = Actor.implement(Front)({
  methods: {
    go: Method.implement(Front.methods.go)({
      calls: { a: Call.one(Adder.methods.go) },
      on: { start: ({ request }) => [request.a(undefined, Actor.idFor(Adder)())], response: { a: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})
const hosted = host({ actors: [adder, front], functions: sum })
// (the adder's object evicted once: at its first snapshot after the function call has had both elements, the turn
// applying the second timer's end)
let cut = false
const cutting = (storage, state) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (!cut && (globalThis.__seen ?? 0) >= 2 && typeof a === "object" && a !== null && "hostParts" in a && String(a.name ?? "").startsWith("adder112cf/")) { cut = true; globalThis.__cut = true; state.abort("evicted while applying a timer's end") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(cutting(txn, state)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? cutting(t.storage, t) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/cut") return new Response(JSON.stringify(globalThis.__cut === true))
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-adv112-"))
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
  await check("ADV112-CF1 a function call re-run after its caller's eviction gets the elements its caller had sent it", async () => {
    const got = await post(`/front112cf/${encodeURIComponent("arg:")}/go`, "", 20000)
    assert.equal(await post("/cut", ""), "200 true", "the control: the adder's object was evicted")
    assert.equal(got, "200 7", `the re-run function call did not get the elements sent before the eviction: ${got}`)
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
