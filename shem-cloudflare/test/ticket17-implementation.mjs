// Ticket 17, on Miniflare: a function's implementation, running in its caller's function object, uses the whole client
// API through the provider, as on memory: it calls an actor, creates one, calls another function (implemented
// elsewhere: `ShemProvider.remote`), submits an invocation and attaches its receipt, streams, sends elements, triggers
// a call now and at a time, interrupts a call (the actor's invocation is interrupted), and lists what is registered.
// Each answer is compared with the same implementation's on memory. It may call back the actor awaiting it. A call the
// implementation makes whose actor's object is evicted mid-call, or whose own function object is, runs again (at least
// once), and answers; a call it triggers at a time is delivered after its actor's object is evicted. (Since decision
// 402 every operation but a function's triggerAt was a defect saying a function cannot do it, so each check failed.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Ch from "effect/Channel"
import * as Shem from "shem"
import { tempDir } from "./temp.mjs"

// the program: the same on Cloudflare and on memory (each given `Effect`, `Exit`, `Layer`, `Schema`, `Ch` and Shem's
// modules)
const program = `
const Counter = Actor.define("ctr17cf", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    sum: { receives: Schema.Number, result: Schema.Number },
    slow: { argument: { millis: Schema.Number }, result: Schema.String },
    slept: { result: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number, slept: Schema.Number }),
  on: {
    start: ({ argument: { start } }) => ({ state: { n: start, slept: 0 } }),
    ended: { slow: ({ state, outcome }) => Exit.isSuccess(outcome) ? { state: { ...state, slept: state.slept + 1 } } : [] }
  },
  methods: {
    next: ({ state, succeed }) => ({ state: { ...state, n: state.n + 1 }, do: [succeed(state.n + 1)] }),
    count: Method.implement(Counter.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    sum: Method.implement(Counter.methods.sum)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    }),
    // (each that ends counted in the actor's state: one interrupted never is)
    slow: Method.implement(Counter.methods.slow)({
      calls: { timer: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => [request.timer({ millis: argument.millis })], response: { timer: ({ succeed }) => [succeed("slept")] } }
    }),
    slept: ({ state, succeed }) => [succeed(state.slept)]
  },
})
const Double = Fn.define("double17cf", { argument: Schema.Number, result: Schema.Number })
const double = Fn.implement(Double)((n) => Effect.succeed(n * 2))
const Use = Fn.define("use17cf", { argument: { case: Schema.String, k: Schema.Number }, result: Schema.String })
const use = Fn.implement(Use)(({ case: c, k }) => Effect.gen(function* () {
  const a = Actor.client(Counter)({ start: k })
  switch (c) {
    case "call": return String(yield* a.next())
    case "create": {
      const b = yield* Actor.create(Counter)({ start: k })
      const x = yield* b.next()
      const y = yield* b.next()
      return Actor.idOf(b).key.split(":")[0] + " " + x + " " + y
    }
    case "fn": return String(yield* Fn.client(Double)(k))
    case "receipt": {
      const r = yield* a.next.submit()
      return String(yield* Effect.flatMap(Invocation.attach(Counter)(r), (call) => call))
    }
    case "stream": return Array.from(yield* Ch.runCollect(a.count({ to: 3 }))).join(",")
    case "send": return String(yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([4, 5, 0]), a.sum())))
    case "trigger": { yield* a.next.trigger(); return String(yield* a.next()) }
    case "triggerAt": { yield* a.next.triggerAt(new Date(Date.now() + 200)); yield* Effect.sleep(1200); return String(yield* a.next()) }
    case "interrupt": {
      const cut = yield* Effect.exit(Effect.timeout(a.slow({ millis: 600 }), "100 millis"))
      yield* Effect.sleep(1200)
      return (Exit.isFailure(cut) ? "cut" : "not cut") + " " + (yield* a.slept())
    }
    case "registry": return (yield* ShemProvider.registry).functions.map((f) => f.name).join(",")
    case "slow": return yield* a.slow({ millis: 1500 })
    default: return "no case " + c
  }
})).pipe(Layer.provide(ShemProvider.remote({ actors: [Counter], functions: [Double] })))
const registered = ShemProvider.register(Double).pipe(Layer.provideMerge(double))
`
const source = `
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Invocation, Method, ShemProvider, Timer } from "shem"
import { host } from "./shem-cloudflare.js"
${program}
const Kick = Actor.define("kick17cf", { make: { k: Schema.String }, methods: {
  go: { argument: { case: Schema.String, k: Schema.Number }, result: Schema.String },
  again: { argument: Schema.String, result: Schema.String },
  hello: { result: Schema.String }
} })
// (a function that calls back the actor awaiting it)
const Reenter = Fn.define("reenter17cf", { argument: Schema.String, result: Schema.String })
const reenter = Fn.implement(Reenter)((k) => Actor.client(Kick)({ k }).hello()).pipe(Layer.provide(ShemProvider.remote({ actors: [Kick] })))
const answered = (response, succeed) => [succeed(Exit.isSuccess(response) ? response.value : "failed: " + String(response.cause))]
const kick = Actor.implement(Kick)({
  methods: {
    go: Method.implement(Kick.methods.go)({ calls: { use: Call.one(Use) }, on: {
      start: ({ argument, request }) => [request.use(argument)], response: { use: ({ response, succeed }) => answered(response, succeed) } } }),
    again: Method.implement(Kick.methods.again)({ calls: { reenter: Call.one(Reenter) }, on: {
      start: ({ argument, request }) => [request.reenter(argument)], response: { reenter: ({ response, succeed }) => answered(response, succeed) } } }),
    hello: ({ succeed }) => [succeed("hi")]
  }
})
const hosted = host({ actors: [kick, counter], functions: Layer.mergeAll(use, registered, reenter) })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    if (new URL(request.url).pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname.startsWith("/evict/")) {
      try { await env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/evict/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-t17-"))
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
// the same program on memory, called directly
const memory = new Function("Effect", "Exit", "Layer", "Schema", "Ch", "Actor", "Call", "Fn", "Invocation", "Method", "ShemProvider", "Timer",
  `${program}\nreturn { use, registered, counter, Use }`)(Effect, (await import("effect/Exit")), Layer, Schema, Ch, Shem.Actor, Shem.Call, Shem.Fn, Shem.Invocation, Shem.Method, Shem.ShemProvider, Shem.Timer)
const onMemory = (argument) => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const env = yield* Layer.build(memory.use.pipe(Layer.provideMerge(memory.registered), Layer.provideMerge(Shem.ShemProvider.host(memory.counter)), Layer.provideMerge(Shem.ShemProvider.memory)))
  return yield* Effect.provide(Shem.Fn.client(memory.Use)(argument), env)
})))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body = "", ms = 10000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let kicks = 0
/** A function call of a fresh actor's (so a function object of its own), answered through the Worker. */
const go = (argument, kickKey = `arg:{"k":"${++kicks}"}`, ms) => post(`/kick17cf/${encodeURIComponent(kickKey)}/go`, JSON.stringify(argument), ms)
const fnObject = (kickKey) => `shem.fn/${createHash("sha256").update(`kick17cf/${kickKey}`).digest("hex")}`
const same = async (argument, expected) => {
  const cf = await go(argument)
  assert.equal(cf, `200 ${JSON.stringify(expected)}`, `on Cloudflare (${argument.case})`)
  assert.equal(await onMemory(argument), expected, `on memory (${argument.case})`)
}
const saved = console.error
try {
  console.error = () => {}
  await check("T17-CF1 an implementation calls an actor", () => same({ case: "call", k: 10 }, "11"))
  await check("T17-CF2 an implementation creates an actor and calls it", () => same({ case: "create", k: 100 }, "create 101 102"))
  await check("T17-CF3 an implementation calls another function, implemented elsewhere (ShemProvider.remote)", () => same({ case: "fn", k: 21 }, "42"))
  await check("T17-CF4 an implementation submits an invocation and attaches its receipt", () => same({ case: "receipt", k: 50 }, "51"))
  await check("T17-CF5 an implementation streams a call's elements", () => same({ case: "stream", k: 0 }, "1,2,3"))
  await check("T17-CF6 an implementation sends a call elements", () => same({ case: "send", k: 0 }, "9"))
  await check("T17-CF7 an implementation triggers a call now, and at a time", async () => {
    await same({ case: "trigger", k: 200 }, "202")
    await same({ case: "triggerAt", k: 300 }, "302")
  })
  await check("T17-CF8 a call an implementation interrupts is interrupted in its actor", () => same({ case: "interrupt", k: 400 }, "cut 0"))
  await check("T17-CF9 an implementation lists what is registered", () => same({ case: "registry", k: 0 }, "double17cf"))
  await check("T17-CF10 an implementation calls the actor awaiting it", async () => {
    assert.equal(await post(`/kick17cf/${encodeURIComponent('arg:{"k":"re"}')}/again`, JSON.stringify("re")), '200 "hi"')
  })
  await check("T17-CF11 a call whose actor's object is evicted mid-call runs again, and answers", async () => {
    const answer = go({ case: "slow", k: 900 }, undefined, 20000)
    await sleep(500)
    assert.equal(await post(`/evict/${encodeURIComponent('ctr17cf/arg:{"start":900}')}`), "200 evicted")
    assert.equal(await answer, '200 "slept"')
  })
  await check("T17-CF12 a call an implementation triggers at a time is kept by its actor's object: it is delivered after an eviction", async () => {
    const answer = go({ case: "triggerAt", k: 310 })
    await sleep(100)
    assert.equal(await post(`/evict/${encodeURIComponent('ctr17cf/arg:{"start":310}')}`), "200 evicted")
    assert.equal(await answer, '200 "312"')
  })
  await check("T17-CF13 a call whose function object is evicted mid-call runs again, and answers", async () => {
    const kickKey = 'arg:{"k":"evicted"}'
    const answer = go({ case: "slow", k: 901 }, kickKey, 30000)
    await sleep(500)
    assert.equal(await post(`/evict/${encodeURIComponent(fnObject(kickKey))}`), "200 evicted")
    assert.equal(await answer, '200 "slept"')
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
