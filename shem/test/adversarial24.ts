/**
 * Adversarial regressions, pass 24: each check is a bug an adversarial read
 * found (it failed before its fix; decision 206). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV24-1
// A triggered creation (`request(Actor.create(Leaf))(arg).trigger()`) never
// creates the actor on any provider: `ActorHost.plan` (host.ts) sends a
// triggered request straight to `addressOf(request)`, the function address
// `create:leaf241`, bypassing `begin`, which is what answers the core
// requests (`create:`, `shem.sleep`) locally. The function executor has no
// such function: "no implementation for function create:leaf241", and the
// actor never starts. TestRuntime (and the guide: "Creating is a request
// too"; `.trigger()` "sends it and drops the outcome") create it.
const Seen = Actor.define("seen241", { methods: { saw: { argument: Schema.Number }, seen: { result: Schema.Array(Schema.Number) } } })
const seen = Actor.implement(Seen)({
  state: Schema.Array(Schema.Number), methods: { saw: ({ state, argument }) => ({ state: [...state, argument] }), seen: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const Leaf = Actor.define("leaf241", { make: { n: Schema.Number }, methods: { n: { result: Schema.Number } } })
const leaf = Actor.implement(Leaf)({
  state: Schema.Number, on: { start: ({ argument, request, trigger }) => { const state = (({ n }) => n)(argument); return { state, do: [trigger(Actor.idFor(Seen)()).saw(state)] } } },
  methods: { n: ({ state, succeed }) => [succeed(state)] }
})
const Maker = Actor.define("maker241", { methods: { make: { argument: Schema.Number } } })
const maker = Actor.implement(Maker)({
  calls: { c: Call.one(Actor.create(Leaf)) },
  methods: { make: ({ argument, request, trigger }) => [trigger(Actor.create(Leaf))({ n: argument })] }
})
const adv241 = check("ADV24-1 a triggered creation (request(Actor.create(D))(arg).trigger()) creates the actor on memory, as TestRuntime does", Effect.gen(function* () {
  const rt = new TestRuntime().register(maker).register(leaf).register(seen)
  rt.invoke(Actor.idFor(Maker)(), Maker.methods.make, 7); rt.run()
  const h = rt.invoke(Actor.idFor(Seen)(), Seen.methods.seen, undefined); rt.run()
  const test = rt.inbox.at(-1) === `${h.id} = [7]`
  const onMemory = yield* Effect.gen(function* () {
    yield* Actor.client(Maker)().make(7)
    yield* Effect.sleep("100 millis")
    return yield* Actor.client(Seen)().seen()
  }).pipe(Effect.provide(ShemProvider.host(maker).pipe(Layer.provideMerge(ShemProvider.host(leaf)), Layer.provideMerge(ShemProvider.host(seen)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual({ test, memory: onMemory }, { test: true, memory: [7] })
}) as never)

// ---------------------------------------------------------------- ADV24-2
// TestRuntime routes a request's outcome by the caller's path
// (`Route.callerPath`, runtime.ts `endFrom`: `Ended` at `r.callerPath`),
// never checking that the node there is still the request it answers. A
// `Call.one` called again replaces its request; a function answers at once
// (TestRuntime's are synchronous), so the first call's `Ended` is already
// queued when the second request opens in the same place, and it ends the
// SECOND request with the FIRST call's result; the second's own result is
// then dropped. Here `ask(1)`, `ask(2)`: done.p sees 1 for the request of 2
// (state [1]). Providers route by handle (`ActorHost.outgoing`): memory
// answers [1, 2] (or [2], had the first been replaced before answering);
// [1] is no interleaving.
const Echo = Fn.define("echo242", { argument: Schema.Number, result: Schema.Number })
const Rep = Actor.define("rep242", { methods: { ask: { argument: Schema.Number }, got: { result: Schema.Array(Schema.Number) } } })
const rep = Actor.implement(Rep)({
  state: Schema.Array(Schema.Number), calls: { p: Call.one(Echo) },
  on: { start: () => ({ state: [] }), response: { p: ({ state, response }) => ({ state: [...state, Exit.isSuccess(response) ? response.value : -1] }) } },
  methods: { ask: ({ argument, request }) => [request.p(argument)], got: ({ state, succeed }) => [succeed(state)] }
})
const adv242 = check("ADV24-2 TestRuntime delivers a replaced Call.one request's outcome to it, not to the request that replaced it", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Rep)()
    yield* c.ask(1); yield* c.ask(2)
    yield* Effect.sleep("50 millis")
    return yield* c.got()
  }).pipe(Effect.provide(ShemProvider.host(rep).pipe(Layer.provide(Fn.implement(Echo)((n) => Effect.succeed(n))), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(rep).provide(Echo, (n) => ({ ok: true, result: n }))
  const id = Actor.idFor(Rep)()
  rt.invoke(id, Rep.methods.ask, 1); rt.invoke(id, Rep.methods.ask, 2); rt.run()
  const h = rt.invoke(id, Rep.methods.got, undefined); rt.run()
  const test = JSON.parse(rt.inbox.at(-1)!.slice(`${h.id} = `.length)) as Array<number>
  // the last outcome done.p saw is the second request's
  assert.deepEqual({ memory: onMemory.at(-1), test: test.at(-1) }, { memory: 2, test: 2 }, `memory ${JSON.stringify(onMemory)}, TestRuntime ${JSON.stringify(test)}`)
}) as never)

// ---------------------------------------------------------------- ADV24-3
// The guide: "A turn is atomic: a handler that throws ... changes nothing and
// is a defect, and the invocation it belongs to ends as interrupted." Every
// provider does so (`ActorHost.turnOnce` catches, `crashed`); TestRuntime's
// `process` (runtime.ts) has no catch, so the handler's exception escapes
// `run()` (and `messageClient`'s calls), the rest of the queue is left
// undelivered, the caller never hears an end, and nothing is in `defects`.
const Boom = Actor.define("boom243", { methods: { boom: { result: Schema.Number }, ok: { result: Schema.Number } } })
const boom = Actor.implement(Boom)({ methods: { boom: () => { throw new Error("bang") }, ok: ({ succeed }) => [succeed(1)] } })
const adv243 = check("ADV24-3 TestRuntime: a handler that throws is a defect and its invocation ends interrupted (as on memory), not an exception out of run()", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Boom)()
    const a = yield* Effect.exit(c.boom())
    return [Exit.hasInterrupts(a as Exit.Exit<unknown, unknown>), yield* c.ok()]
  }).pipe(Effect.provide(ShemProvider.host(boom).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(boom)
  const id = Actor.idFor(Boom)()
  let thrown: string | undefined
  const a = rt.invoke(id, Boom.methods.boom, undefined)
  try { rt.run() } catch (e) { thrown = String(e) }
  const b = rt.invoke(id, Boom.methods.ok, undefined)
  try { rt.run() } catch (e) { thrown ??= String(e) }
  assert.deepEqual({ memory: onMemory, thrown, inbox: rt.inbox, defects: rt.defects.length > 0 },
    { memory: [true, 1], thrown: undefined, inbox: [`${a.id} interrupted`, `${b.id} = 1`], defects: true })
}) as never)

// ---------------------------------------------------------------- ADV24-4
// `TestRuntime.advance(t)` sets `now` to the end of the processing before firing
// the timers due in it (runtime.ts `advance`), and runs their actors only
// after; so a sleep a fired timer's handler starts is measured from the end
// of the processing, not from when its timer fired. Sleeps of 20 then 30 ms: after
// advance(60) a provider (real time) has fired both by 50 ms; TestRuntime has
// fired one, and the second is due at 90.
const Chain = Actor.define("chain244", { methods: { go: { result: Schema.String } } })
const chain = Actor.implement(Chain)({
  methods: {
    go: Method.implement(Chain.methods.go)({
      state: Schema.Number, calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.t({ millis: 20 })] } },
        response: { t: ({ state, request, succeed }) => state === 0 ? { state: 1, do: [request.t({ millis: 30 })] } : [succeed("both")] }
      }
    })
  }
})
const adv244 = check("ADV24-4 TestRuntime.advance(60) fires a 30 ms sleep started when a 20 ms one fired (due at 50), as elapsed time does on a provider", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Chain)()
    return yield* Effect.timeout(c.go(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(chain).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(chain)
  const h = rt.invoke(Actor.idFor(Chain)(), Chain.methods.go, undefined); rt.run()
  rt.advance(60)
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox, pending: [...rt.timers.values()] }, { memory: "both", inbox: [`${h.id} = "both"`], pending: [] })
}) as never)

// ---------------------------------------------------------------- ADV24-5
// The guide: "Equal arguments give the same actor, however their JSON is
// spelled." Providers respell an argument key through its definition
// (`respelled`, LocalSystem.host/deliver); TestRuntime keys running actors by
// the id as given (runtime.ts `ensure`, `showId`), so `arg:{"b":2,"a":1}`
// starts a second actor beside `arg:{"a":1,"b":2}`: two counters at 1
// where memory has one at 2.
const Pair = Actor.define("pair245", { make: { a: Schema.Number, b: Schema.Number }, methods: { bump: { result: Schema.Number } } })
const pair = Actor.implement(Pair)({ state: Schema.Number, methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: () => ({ state: 0 }) } })
const adv245 = check("ADV24-5 TestRuntime respells an argument key, as providers do: {\"b\":2,\"a\":1} and {\"a\":1,\"b\":2} name one actor", Effect.gen(function* () {
  const spelled = { actor: "pair245", key: 'arg:{"b":2,"a":1}' } as ReturnType<ReturnType<typeof Actor.idFor<typeof Pair>>>
  const onMemory = yield* Effect.gen(function* () {
    yield* Actor.client(Pair)({ a: 1, b: 2 }).bump()
    return yield* Actor.fromId(Pair)(spelled).bump()
  }).pipe(Effect.provide(ShemProvider.host(pair).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(pair)
  rt.invoke(Actor.idFor(Pair)({ a: 1, b: 2 }), Pair.methods.bump, undefined); rt.run()
  const h = rt.invoke(spelled, Pair.methods.bump, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, test: rt.inbox.at(-1), actors: rt.ids().length }, { memory: 2, test: `${h.id} = 2`, actors: 1 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv241
  yield* adv242
  yield* adv243
  yield* adv244
  yield* adv245
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
