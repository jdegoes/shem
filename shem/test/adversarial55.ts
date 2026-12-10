/**
 * Adversarial regressions, pass 55: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV55-1
// A provider's host completes a creation inside its own processing, re-entrantly: host.ts `begin` answers it with
// `this.receive({ t: "end", ... })`, which runs `process` again with a fresh queue of openings. The turns of that
// nested processing (the creation's `done` handler, and what it requests) are purged and superseded only against the
// nested queue (`turnOnce`), never against the openings the outer processing still holds. So a request made in one
// turn with a creation, and superseded by the creation's `done` handler (`call("f", …)` again) before it
// opened, still opens and is sent afterwards, and its answer reaches the node that replaced it (the engine
// routes an `Ended` by path): here `done.f` sees f1's result, not f2's. (f2 answers later than f1.)
const Ping = Fn.define("adv55.ping", { argument: { who: Schema.String }, result: Schema.String })
const Made = Actor.define("adv55made", { make: { n: Schema.Number }, methods: {} })
const made = Actor.implement(Made)({ state: Schema.Number, methods: {},
  on: { start: ({ argument }: any) => ({ state: argument.n }) } } as never)
const Maker = Actor.define("adv55maker", { methods: { go: { result: Schema.String } } })
const maker = Actor.implement(Maker)({
  methods: {
    go: Method.implement(Maker.methods.go)({
      calls: { mk: Call.one(Actor.create(Made)), f: Call.one(Ping) },
      on: {
        start: ({ request }: any) => [request.mk({ n: 1 }), request.f({ who: "f1" })],
        response: { mk: ({ request }: any) => [request.f({ who: "f2" })], f: ({ response, succeed }: any) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }   // (f1, superseded, is heard interrupted, decision 385)
      }
    } as never)
  }
} as never)
const adv1 = check("ADV55-1 memory: a request superseded by a creation's done handler before it opened is not sent, and its answer never reaches its replacement", Effect.gen(function* () {
  const pings: Array<string> = []
  const ping = Fn.implement(Ping)(({ who }) => Effect.as(Effect.andThen(Effect.sync(() => { pings.push(who) }), Effect.sleep(who === "f2" ? 50 : 1)), who))
  const result = yield* (Effect.gen(function* () {
    const c = Actor.client(Maker)()
    const r = yield* ((c as any).go() as Effect.Effect<string>)
    yield* Effect.sleep("100 millis")
    return r
  }).pipe(Effect.provide(ShemProvider.host(made as never, maker as never).pipe(Layer.provide(ping), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<string>)
  assert.deepEqual({ result, f1Sent: pings.includes("f1") }, { result: "f2", f1Sent: false })
}) as never)

// ---------------------------------------------------------------- ADV55-2
// TestRuntime parity with the same re-entrancy: TestRuntime answers a creation through its queue (runtime.ts
// `begin` -> `endFrom` -> `deliver`, at the back), so the other openings of the creating turn run before the
// creation's `done` handler; a provider's host runs that handler at once (above). Here `done.mk` ends the
// invocation: on memory the function request made with the creation is never sent; on TestRuntime it is.
const Ping2 = Fn.define("adv55.ping2", { argument: { who: Schema.String } })
const Maker2 = Actor.define("adv55maker2", { methods: { go: {} } })
const maker2 = Actor.implement(Maker2)({
  methods: {
    go: Method.implement(Maker2.methods.go)({
      calls: { mk: Call.one(Actor.create(Made)), f: Call.one(Ping2) },
      on: {
        start: ({ request }: any) => [request.mk({ n: 1 }), request.f({ who: "f" })],
        response: { mk: ({ succeed }: any) => [succeed()], f: ({ succeed }: any) => [succeed()] }
      }
    } as never)
  }
} as never)
const adv2 = check("ADV55-2 TestRuntime: a creation's done handler runs where a provider's host runs it, so what it ends is sent on neither or both", Effect.gen(function* () {
  const rtPings: Array<string> = []
  const rt = new TestRuntime().register(made as never).register(maker2 as never)
    .provide(Ping2 as never, ((a: { who: string }) => { rtPings.push(a.who); return { ok: true, result: undefined } }) as never)
  yield* Effect.exit((rt.messageClient(Maker2 as never, Actor.idFor(Maker2)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const memPings: Array<string> = []
  const ping = Fn.implement(Ping2)(({ who }) => Effect.sync(() => { memPings.push(who) }))
  yield* (Effect.gen(function* () {
    const c = Actor.client(Maker2)()
    yield* Effect.exit((c as any).go() as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(made as never, maker2 as never).pipe(Layer.provide(ping), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
  assert.deepEqual({ testRuntime: rtPings }, { testRuntime: memPings })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
