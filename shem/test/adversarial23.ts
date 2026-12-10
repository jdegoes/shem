/**
 * Adversarial regressions, pass 23: each check is a bug an adversarial read
 * found (it failed before its fix; decision 205). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV23-1
// (Decision 204, regressed.) `Http.mounted` now splits its prefix on "/" and
// compares each piece, as given, with the request's decoded segment. A request
// path never holds "." or ".." segments (WHATWG URLs resolve them), and its
// segments are compared decoded, so a prefix spelled with a dot segment
// (`./api`, `/v1/../api`) or percent-encoded (`/my%20api`, as decision 203's
// `new URL(prefix).pathname` read and matched it) can never match: every
// request is answered 404 "not under ...".
const Echo = Actor.define("echo231", { make: { name: Schema.String }, methods: { name: { result: Schema.String } } })
const echo = Actor.implement(Echo)({ state: Schema.String, methods: { name: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { name } }) => ({ state: name }) } })
const adv231 = check("ADV23-1 Http.mounted under a prefix spelled with a dot segment or percent-encoded (./api, /v1/../api, /my%20api) reaches its handler", Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(Echo), yield* Layer.build(ShemProvider.host(echo).pipe(Layer.provideMerge(ShemProvider.memory))))
  const tail = "/echo231/arg%3A%7B%22name%22%3A%22x%22%7D/name?q=1"
  const wrong: Array<string> = []
  for (const [prefix, at] of [["./api", "/api"], ["/v1/../api", "/api"], ["/my%20api", "/my%20api"]] as const) {
    const r = yield* Effect.promise(() => Http.mounted(prefix)(handle)(new Request(`http://shem.test${at}${tail}`, { method: "POST" })))
    const body = yield* Effect.promise(() => r.text())
    if (r.status !== 200 || body !== '"x"') wrong.push(`mounted(${JSON.stringify(prefix)}) at ${at}: ${r.status} ${body}`)
  }
  assert.deepEqual(wrong, [])
}).pipe(Effect.scoped) as never)

// ---------------------------------------------------------------- ADV23-2
// (Decision 204, incomplete.) `define` refuses "." and ".." because a URL
// path cannot carry them, but "" cannot be carried either: `Fn.define("")`
// and a method named "" are accepted (only an actor named "" is refused).
// Both work in process, but `Http.provider` sends `POST /fn/` and
// `POST /<actor>/<key>/`, whose empty segment every router drops
// (`split("/").filter(Boolean)`): 404, though `Http.handler` serves them.
const adv232 = check("ADV23-2 a function or method named \"\" is refused where defined, or reached over Http.handler/Http.provider", Effect.gen(function* () {
  const wrong: Array<string> = []
  const define = (f: () => any): any => { try { return f() } catch { return undefined } }   // refused: fine
  const F = define(() => Fn.define("" as string, { result: Schema.Number }))
  const A = define(() => Actor.define("empty232", { methods: { "": { result: Schema.String } } }))
  if (F) {
    const f = (Fn.implement as any)(F)(() => Effect.succeed(7)) as Layer.Layer<never>
    const handle = yield* Effect.provide(Http.handler(F), yield* Layer.build(Layer.merge(f, ShemProvider.memory)))
    const fetchIt: typeof fetch = (i, init) => handle(new Request(i as string, init))
    const client = ShemProvider.remote({ functions: [F] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: fetchIt })))
    const r = yield* Effect.exit(Effect.provide((Fn.client(F) as any)(), client) as Effect.Effect<number, unknown>)
    if (!(Exit.isSuccess(r) && r.value === 7)) wrong.push(`function "": ${Exit.isSuccess(r) ? r.value : String(r.cause).split("\n")[0]}`)
  }
  if (A) {
    const a = Actor.implement(A)({ methods: { "": ({ succeed }: any) => [succeed("hi")] } } as any) as any
    const handle = yield* Effect.provide(Http.handler(A), yield* Layer.build(ShemProvider.host(a).pipe(Layer.provideMerge(ShemProvider.memory))))
    const fetchIt: typeof fetch = (i, init) => handle(new Request(i as string, init))
    const client = ShemProvider.remote({ actors: [A] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: fetchIt })))
    const r = yield* Effect.exit(Effect.provide(Effect.gen(function* () { return yield* ((Actor.client as any)(A)() as any)[""]() }), client) as Effect.Effect<string, unknown>)
    if (!(Exit.isSuccess(r) && r.value === "hi")) wrong.push(`method "": ${Exit.isSuccess(r) ? r.value : String(r.cause).split("\n")[0]}`)
  }
  assert.deepEqual(wrong, [])
}).pipe(Effect.scoped) as never)

// ---------------------------------------------------------------- ADV23-3
// TestRuntime's timers are a function named "sleep" taking `{ after }`
// (runtime.ts `calleeOf`: `req.name === "sleep"`; `begin`: `argument.after`),
// a leftover of before `Timer.Sleep` became the core `shem.sleep` taking
// `{ millis }`. So `Timer.Sleep`, which "every provider supplies", is a
// missing function under TestRuntime (a defect, and the request never
// ends), while a user's own function named "sleep" is hijacked as a timer
// (never reaching the implementation `provide` gave it).
const Waiter = Actor.define("waiter233", { methods: { wait: { result: Schema.String } } })
const waiter = Actor.implement(Waiter)({
  methods: {
    wait: Method.implement(Waiter.methods.wait)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.t({ millis: 10 })], response: { t: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "woke" : "failed")] } }
    })
  }
})
const MySleep = Fn.define("sleep", { argument: Schema.Struct({ after: Schema.Number }), result: Schema.String })
const Napper = Actor.define("napper233", { methods: { nap: { result: Schema.String } } })
const napper = Actor.implement(Napper)({
  methods: {
    nap: Method.implement(Napper.methods.nap)({
      calls: { s: Call.one(MySleep) },
      on: { start: ({ request }) => [request.s({ after: 1000 })], response: { s: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    })
  }
})
const adv233 = check("ADV23-3 TestRuntime fires Timer.Sleep (shem.sleep, { millis }) and treats a user function named sleep as a function", Effect.sync(() => {
  const rt = new TestRuntime().register(waiter).register(napper).provide(MySleep, () => ({ ok: true, result: "mine" }))
  const w = rt.invoke(Actor.idFor(Waiter)(), Waiter.methods.wait, undefined); rt.run()
  const n = rt.invoke(Actor.idFor(Napper)(), Napper.methods.nap, undefined); rt.run()
  rt.advance(10)
  assert.deepEqual({ inbox: [...rt.inbox].sort(), defects: rt.defects }, { inbox: [`${n.id} = "mine"`, `${w.id} = "woke"`].sort(), defects: [] })
}) as never)

// ---------------------------------------------------------------- ADV23-4
// TestRuntime starts an actor with `started: true` (runtime.ts `start`) and
// never delivers `Began`, so an actor's `on.start` never runs and its linked
// children never open, while every provider (`ActorHost.start` processes
// `Began`) runs them. Here the start records itself in the state: memory
// answers 1, TestRuntime 0.
const Starter = Actor.define("starter234", { methods: { starts: { result: Schema.Number } } })
const Ping = Fn.define("ping234", { result: Schema.Number })
const starter = Actor.implement(Starter)({
  state: Schema.Number, calls: { p: Call.one(Ping) },
  on: { start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.p()] } }, response: { p: ({ state, response }) => ({ state: state + (Exit.isSuccess(response) ? response.value : 100) }) } },
  methods: { starts: ({ state, succeed }) => [succeed(state)] }
})
const adv234 = check("ADV23-4 TestRuntime runs an actor's on.start, as every provider does", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () { return yield* Actor.client(Starter)().starts() }).pipe(
    Effect.provide(ShemProvider.host(starter).pipe(Layer.provide(Fn.implement(Ping)(() => Effect.succeed(1))), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(starter).provide(Ping, () => ({ ok: true, result: 1 }))
  // (a read once everything has settled: the first may come before the start's call is answered, in either)
  rt.invoke(Actor.idFor(Starter)(), Starter.methods.starts, undefined); rt.run()
  const h = rt.invoke(Actor.idFor(Starter)(), Starter.methods.starts, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, test: rt.inbox.at(-1), defects: rt.defects }, { memory: 1, test: `${h.id} = 1`, defects: [] })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv231
  yield* adv232
  yield* adv233
  yield* adv234
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
