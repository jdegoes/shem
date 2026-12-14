// Adversarial regressions for the Cloudflare provider, pass 104, on Miniflare (as test/adversarial103.mjs). Each check
// fails before its fix. Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Effect, Layer, Logger, Schema } from "effect"
import { Actor, Http, ShemProvider, Call } from "shem"
import { tempDir } from "./temp.mjs"

// ADV104-CF1: pass 103 keeps a numbered send that failed in the outbox and sends it again from an alarm (`retryLater`),
// and `sendAll` skips the numbered sends after it, so they keep their order. But that holds only within one `sendAll`:
// the next wire the sender applies has its own `sendAll`, which sends its numbered sends at once, while the failed one
// waits for its retry. The receiver drops a numbered send whose number is not above the highest it applied from that
// sender (`deliver`: `from:` >= seq), so when the retry comes, the earlier send is dropped as applied already: lost.
// Here a teller triggers two notes to one sink; the sink is evicted (`state.abort`, once) while applying the first; the
// second goes through; the first never arrives.
const source = `
import { Effect, Schema } from "effect"
import { Actor, Fn, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const Sink = Actor.define("sink104cf", { methods: { add: { argument: Schema.Number }, total: { result: Schema.Array(Schema.Number) } } })
const sink = Actor.implement(Sink)({ state: Schema.Array(Schema.Number), on: { start: () => ({ state: [] }) }, methods: { add: ({ state, argument }) => ({ state: [...state, argument] }), total: ({ state, succeed }) => [succeed(state)] } })
const Teller = Actor.define("teller104cf", { methods: { tell: { argument: Schema.Number } } })
const teller = Actor.implement(Teller)({ calls: { add: Call.one(Sink.methods.add) }, methods: { tell: ({ argument, request, trigger }) => [trigger.add(argument, Actor.idFor(Sink)())] } })
// (ADV104-CF2: a method that runs a while, and one that marks)
const Lane = Actor.define("lane104cf", { methods: { slow: {}, mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const lane = Actor.implement(Lane)({
  state: Schema.Array(Schema.String), on: { start: () => ({ state: [] }) },
  methods: {
    slow: Method.implement(Lane.methods.slow)({ calls: { z: Call.one(Timer.Sleep) }, on: { start: ({ request }) => [request.z({ millis: 1500 })], response: { z: ({ succeed }) => [succeed(undefined)] } } }),
    mark: ({ state, argument }) => ({ state: [...state, argument.label] }),
    log: ({ state, succeed }) => [succeed(state)]
  }
})
const hosted = host({ actors: [sink, teller, lane] })
let cut = false
const cutting = (storage, state) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (!cut && typeof a === "object" && a !== null && Object.keys(a).some((x) => x.startsWith("from:"))) { cut = true; state.abort("evicted while applying a wire") }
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
const dir = tempDir(join(tmpdir(), "shem-cf-adv104-"))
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
const U = encodeURIComponent("arg:")
const saved = console.error
try {
  console.error = () => {}
  await check("ADV104-CF1 a send kept for a retry is not dropped by its receiver once a later send from the same sender has gone", async () => {
    assert.equal(await post(`/teller104cf/${U}/tell`, "1"), "200 null")
    assert.equal(await post(`/teller104cf/${U}/tell`, "2"), "200 null")
    // (the retry backs off from 50 ms; a few seconds are many retries)
    let total = ""
    for (let i = 0; i < 30 && total !== "200 [1,2]" && total !== "200 [2,1]"; i++) { await new Promise((r) => setTimeout(r, 200)); total = await post(`/sink104cf/${U}/total`, "") }
    assert.ok(total === "200 [1,2]" || total === "200 [2,1]", `the sink holds ${total}: the first note, sent again after its receiver was evicted, was dropped`)
  })
  // ADV104-CF2: Http.provider's calls triggered at a time hold their actor's lane until each is sent (pass 104: it held it until
  // the call ended, so a slow call held back the next one triggered at a time to that actor). The Worker answers a request with
  // `Prefer: respond-async` 202 once the actor has the invocation, as Http.handler does.
  await check("ADV104-CF2 Http.provider over the Worker: a call triggered for after a slow one to the same actor lands at its time", async () => {
    const Lane = Actor.define("lane104cf", { methods: { slow: {}, mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
    const env = ShemProvider.remote({ actors: [Lane] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (input, init) => mf.dispatchFetch(input, init) })), Layer.provide(Logger.layer([])))
    const log = await Effect.runPromise(Effect.provide(Effect.gen(function* () {
      const m = Actor.client(Lane)()
      const t0 = Date.now()
      yield* m.slow.triggerAt(new Date(t0 + 20))
      yield* m.mark.triggerAt(new Date(t0 + 40), { label: "late" })
      yield* Effect.sleep("600 millis")
      return yield* m.log()
    }), env))
    assert.deepEqual(log, ["late"], "a call triggered for 20 ms after a slow one had not landed 560 ms after its time")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
