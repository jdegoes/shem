// Adversarial regressions for the Cloudflare provider, pass 103, on Miniflare (as test/adversarial94.mjs). Each check
// is a bug a new property suite found (test/properties-crashes.mjs), and fails before its fix. Each prints
// `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

// ADV103-CF1: a numbered send (an actor's outbox, `deliver`'s `out:` entries) goes by fetch to its receiver, which
// applies it and commits its snapshot with the sender's `from:` mark. If the receiver is evicted while applying it (its
// commit cut off: here `state.abort`, once, at the receiver's first write holding a `from:` key), the fetch fails at
// the sender, and `sendAll` logs the failure and deletes the send from its outbox anyway: nothing sends it again, so
// the wire is lost, and here the caller's call never answers (the crashes property, `outbox-send-dropped`). A send
// is kept until it has gone (decision 263's outbox); one that failed has not gone.
const source = `
import { Effect, Schema, Exit } from "effect"
import { Actor, Fn, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Sink = Actor.define("sink103cf", { methods: { take: { argument: Schema.Number, result: Schema.Number } } })
const sink = Actor.implement(Sink)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { take: ({ state, argument, succeed }) => ({ state: state + argument, do: [succeed(state + argument)] }) } })
const Sender = Actor.define("sender103cf", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const sender = Actor.implement(Sender)({
  methods: {
    go: Method.implement(Sender.methods.go)({
      state: Schema.Number,
      calls: { take: Call.one(Sink.methods.take) },
      on: {
        start: ({ argument, request }) => { const state = ((n) => n)(argument); return { state, do: [request.take(state, Actor.idFor(Sink)())] } },
        response: { take: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
// (ADV103-CF2: an actor whose invocation calls a slow function, and the object cut while it applies the answer)
const Slow = Fn.define("slow103cf", { argument: Schema.Number, result: Schema.Number })
const slow = Fn.implement(Slow)((n) => Effect.map(Effect.sleep("100 millis"), () => { globalThis.__slowAnswered(); return n * 2 }))
const Worker = Actor.define("worker103cf", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const worker = Actor.implement(Worker)({
  methods: {
    go: Method.implement(Worker.methods.go)({
      state: Schema.Number,
      calls: { f: Call.one(Slow) },
      on: { start: ({ argument, request }) => { const state = ((n) => n)(argument); return { state, do: [request.f(state)] } }, response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})
const Front = Actor.define("front103cf", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const front = Actor.implement(Front)({
  methods: {
    go: Method.implement(Front.methods.go)({
      state: Schema.Number,
      calls: { w: Call.one(Worker.methods.go) },
      on: { start: ({ argument, request }) => { const state = ((n) => n)(argument); return { state, do: [request.w(state, Actor.idFor(Worker)())] } }, response: { w: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})
const hosted = host({ actors: [sink, sender, worker, front], functions: slow })
// (the sink's object evicted once, at its first write that marks a sender's wire applied; the worker's once, at its
// first write after its function call has answered)
let cut = false, cutWorker = false, answered = false
globalThis.__slowAnswered = () => { answered = true }
const cutting = (storage, state) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (!cut && typeof a === "object" && a !== null && Object.keys(a).some((x) => x.startsWith("from:"))) { cut = true; state.abort("evicted while applying a wire") }
    if (!cutWorker && answered && typeof a === "object" && a !== null && "hostParts" in a && String(a.name ?? "").startsWith("worker103cf/")) { cutWorker = true; state.abort("evicted while applying a function's answer") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(cutting(txn, state)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(new Proxy(state, { get: (t, k) => k === "storage" ? cutting(t.storage, t) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env) }
}
export default hosted.worker
`
const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv103-"))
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
  await check("ADV103-CF1 a send whose receiver is evicted while applying it is sent again, not dropped (the call answers)", async () => {
    assert.equal(await post(`/sender103cf/${encodeURIComponent("arg:")}/go`, "5"), "200 5")
  })
  // ADV103-CF2: a function call runs in its caller's object (`send`, case "function"), and its answer is applied there;
  // an eviction loses the call with the object's memory, and the comment on `outKey` says "a lost function call is
  // re-run from the host's pending calls instead": `load` resends a restored host's pending function calls. But a host
  // is restored only when a wire or an alarm wakes its object, and nothing does: the caller waits on the object, the
  // object waits on nothing (the answer's own timers and sends were in the lost commit). Here the worker's object is
  // evicted as it commits its function's answer; its caller, another actor, never hears (the crashes property, met with
  // ADV103-CF1's sends kept: a cut at a timer's write while applying a function's answer).
  await check("ADV103-CF2 an object evicted while applying its function call's answer still answers its caller (the call is re-run)", async () => {
    assert.equal(await post(`/front103cf/${encodeURIComponent("arg:")}/go`, "21", 15000), "200 42")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
