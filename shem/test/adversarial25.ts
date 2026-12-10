/**
 * Adversarial regressions, pass 25: each check is a bug an adversarial read
 * found (it failed before its fix; decision 207). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"
import { isDeepStrictEqual } from "node:util"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})
const interrupted = (e: Exit.Exit<unknown, unknown>) => Exit.isFailure(e) && Exit.hasInterrupts(e)

// ---------------------------------------------------------------- ADV25-1
// Decision 206 made TestRuntime's turn atomic, but its catch (runtime.ts
// `process`) only handles `Began` and `Invoked`. A handler that throws on any
// other input (here `done.p` of a multi-turn invocation) is recorded as a
// defect and nothing else: the invocation stays in the tree and its caller
// never hears an end. Providers (`ActorHost.crashed`, host.ts) remove the
// invocation the input belongs to and end it interrupted.
const Echo1 = Fn.define("echo251", { argument: Schema.Number, result: Schema.Number })
const Crash1 = Actor.define("crash251", { methods: { go: { result: Schema.Number }, ok: { result: Schema.Number } } })
const crash1 = Actor.implement(Crash1)({
  methods: {
    go: Method.implement(Crash1.methods.go)({
      state: Schema.Number, calls: { p: Call.one(Echo1) },
      on: {
        start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.p(1)] } },
        response: { p: () => { throw new Error("bang") } }
      }
    }),
    ok: ({ succeed }) => [succeed(1)]
  }
})
const adv251 = check("ADV25-1 TestRuntime: a handler that throws in a multi-turn invocation (done.<child>) ends that invocation interrupted, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Crash1)()
    const e = yield* Effect.exit(Effect.timeout(c.go(), "1 second")); return interrupted(e as never)
  }).pipe(Effect.provide(ShemProvider.host(crash1).pipe(Layer.provide(Fn.implement(Echo1)((n) => Effect.succeed(n))), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(crash1).provide(Echo1, (n) => ({ ok: true, result: n }))
  const h = rt.invoke(Actor.idFor(Crash1)(), Crash1.methods.go, undefined)
  let thrown: string | undefined
  try { rt.run() } catch (e) { thrown = String(e) }
  assert.deepEqual({ memory: onMemory, thrown, inbox: rt.inbox }, { memory: true, thrown: undefined, inbox: [`${h.id} interrupted`] })
}) as never)

// ---------------------------------------------------------------- ADV25-2
// An actor's request to a created id that names no actor: TestRuntime's
// `calleeOf` records a defect and `process` drops the request (`if (!callee)
// break`), so the requesting child never opens or ends and its invocation
// hangs. Memory (LocalSystem.deliver: "its caller hears interruption rather
// than waiting for ever") ends the request interrupted: done.p runs.
const Tgt2 = Actor.define("tgt252", { methods: { ping: { result: Schema.Number } } })
const tgt2 = Actor.implement(Tgt2)({ methods: { ping: ({ succeed }) => [succeed(1)] } })
type Tgt2Id = ReturnType<ReturnType<typeof Actor.idFor<typeof Tgt2>>>
const ghost = { actor: "tgt252", key: "create:never" } as Tgt2Id
const Caller2 = Actor.define("caller252", { methods: { go: { result: Schema.String } } })
const caller2 = Actor.implement(Caller2)({
  methods: {
    go: Method.implement(Caller2.methods.go)({
      state: Schema.Number, calls: { p: Call.one(Tgt2.methods.ping) },
      on: {
        start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.p(undefined, ghost)] } },
        response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "ok" : Exit.hasInterrupts(response) ? "interrupted" : "failed")] }
      }
    })
  }
})
const adv252 = check("ADV25-2 TestRuntime: an actor's request to a never-created actor ends interrupted (done.<child> runs), as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Caller2)()
    return yield* Effect.timeout(c.go(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(caller2).pipe(Layer.provideMerge(ShemProvider.host(tgt2)), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(caller2).register(tgt2)
  const h = rt.invoke(Actor.idFor(Caller2)(), Caller2.methods.go, undefined)
  rt.run()
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox }, { memory: "interrupted", inbox: [`${h.id} = "interrupted"`] })
}) as never)

// ---------------------------------------------------------------- ADV25-3
// An actor for an argument whose `init` throws: TestRuntime's `start` calls
// `impl.init` unguarded, reached from `calleeOf` -> `ensure` inside `process`'s
// outputs loop, outside its try: the exception escapes `run()` after the
// caller's turn committed, and the rest of the queue is not delivered.
// Memory (LocalSystem.host) makes it a defect and the request ends interrupted.
const Bad3 = Actor.define("bad253", { make: { n: Schema.Number }, methods: { ping: { result: Schema.Number } } })
const bad3 = Actor.implement(Bad3)({
  state: Schema.Number, methods: { ping: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument }) => ({ state: (({ n }) => { if (n < 0) throw new Error("negative"); return n })(argument) }) }
})
const Caller3 = Actor.define("caller253", { methods: { go: { result: Schema.String } } })
const caller3 = Actor.implement(Caller3)({
  methods: {
    go: Method.implement(Caller3.methods.go)({
      state: Schema.Number, calls: { p: Call.one(Bad3.methods.ping) },
      on: {
        start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.p(undefined, Actor.idFor(Bad3)({ n: -1 }))] } },
        response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "ok" : Exit.hasInterrupts(response) ? "interrupted" : "failed")] }
      }
    })
  }
})
const adv253 = check("ADV25-3 TestRuntime: a request to an actor whose start throws ends interrupted and is a defect, as on memory (not an exception out of run())", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Caller3)()
    return yield* Effect.timeout(c.go(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(caller3).pipe(Layer.provideMerge(ShemProvider.host(bad3)), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(caller3).register(bad3)
  const h = rt.invoke(Actor.idFor(Caller3)(), Caller3.methods.go, undefined)
  let thrown: string | undefined
  try { rt.run() } catch (e) { thrown = String(e) }
  assert.deepEqual({ memory: onMemory, thrown, inbox: rt.inbox }, { memory: "interrupted", thrown: undefined, inbox: [`${h.id} = "interrupted"`] })
}) as never)

// ---------------------------------------------------------------- ADV25-4
// A function stand-in that throws: TestRuntime's `begin` calls it unguarded
// (outside `process`'s try), so the exception escapes `run()`. A function that
// defects on a provider ends its request interrupted (decision 202).
const Thrower4 = Fn.define("thrower254", { argument: Schema.Number, result: Schema.Number })
const Caller4 = Actor.define("caller254", { methods: { go: { result: Schema.String } } })
const caller4 = Actor.implement(Caller4)({
  methods: {
    go: Method.implement(Caller4.methods.go)({
      state: Schema.Number, calls: { p: Call.one(Thrower4) },
      on: {
        start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.p(1)] } },
        response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "ok" : Exit.hasInterrupts(response) ? "interrupted" : "failed")] }
      }
    })
  }
})
const adv254 = check("ADV25-4 TestRuntime: a function stand-in that throws (a defect) ends its request interrupted, as a defecting function does on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Caller4)()
    return yield* Effect.timeout(c.go(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(caller4).pipe(Layer.provide(Fn.implement(Thrower4)(() => Effect.die("boom"))), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(caller4).provide(Thrower4, () => { throw new Error("boom") })
  const h = rt.invoke(Actor.idFor(Caller4)(), Caller4.methods.go, undefined)
  let thrown: string | undefined
  try { rt.run() } catch (e) { thrown = String(e) }
  assert.deepEqual({ memory: onMemory, thrown, inbox: rt.inbox }, { memory: "interrupted", thrown: undefined, inbox: [`${h.id} = "interrupted"`] })
}) as never)

// ---------------------------------------------------------------- ADV25-5
// The guide: "a handler that throws (or an output that does not encode)
// changes nothing and is a defect, and the invocation it belongs to ends as
// interrupted". Providers encode every element when the turn is planned
// (`ActorHost.elementOn`, inside `turnOnce`'s try); TestRuntime's `process` passes
// an element (`Send` from `outputs`) raw: `emit(1.5)` on `yields: Schema.Int`
// reaches the client and the invocation succeeds.
const Strm5 = Actor.define("strm255", { methods: { go: { yields: Schema.Int, result: Schema.Number } } })
const strm5 = Actor.implement(Strm5)({
  methods: { go: Method.implement(Strm5.methods.go)({ state: Schema.Number, on: { start: ({ argument, emit, succeed }) => { const state = (() => 0)(); return { state, do: [emit(1.5), succeed(2)] } } } }) }
})
const adv255 = check("ADV25-5 TestRuntime: an element that does not encode (emit(1.5) on yields Schema.Int) is a defect and its invocation ends interrupted, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Strm5)()
    const e = yield* Effect.exit(Effect.timeout(Ch.runCollect(c.go()), "1 second")); return interrupted(e as never)
  }).pipe(Effect.provide(ShemProvider.host(strm5).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(strm5)
  const h = rt.invoke(Actor.idFor(Strm5)(), Strm5.methods.go, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox }, { memory: true, inbox: [`${h.id} interrupted`] })
}) as never)

// ---------------------------------------------------------------- ADV25-6
// Likewise a request's argument: the host encodes it through the child's
// Schema while planning (`encodeWith(target.schemas.argument, ...)`, host.ts),
// so `call("p", 1.5)` to a function taking `Schema.Int` crashes the turn and
// the invocation ends interrupted; TestRuntime hands 1.5 to the function.
const Int6 = Fn.define("int256", { argument: Schema.Int, result: Schema.Number })
const Caller6 = Actor.define("caller256", { methods: { go: { result: Schema.String } } })
const caller6 = Actor.implement(Caller6)({
  methods: {
    go: Method.implement(Caller6.methods.go)({
      state: Schema.Number, calls: { p: Call.one(Int6) },
      on: { start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.p(1.5)] } }, response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `got ${response.value}` : "not ok")] } }
    })
  }
})
const adv256 = check("ADV25-6 TestRuntime: a request argument that does not encode (1.5 to Schema.Int) is a defect and its invocation ends interrupted, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Caller6)()
    const e = yield* Effect.exit(Effect.timeout(c.go(), "1 second")); return interrupted(e as never)
  }).pipe(Effect.provide(ShemProvider.host(caller6).pipe(Layer.provide(Fn.implement(Int6)((n) => Effect.succeed(n))), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(caller6).provide(Int6, (n) => ({ ok: true, result: n }))
  const h = rt.invoke(Actor.idFor(Caller6)(), Caller6.methods.go, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox }, { memory: true, inbox: [`${h.id} interrupted`] })
}) as never)

// ---------------------------------------------------------------- ADV25-7
// Timer due times: the host clamps a sleep's millis (`millis > 0 ? millis : 0`,
// so NaN fires at once) and never schedules one ending past LAST_TIMER (2189).
// TestRuntime's `begin` sets `now + millis` as given: a NaN sleep is due at NaN
// and no `advance` ever fires it (`NaN <= target` is false); memory fires it.
const Nap7 = Actor.define("nap257", { methods: { go: { argument: Schema.Number, result: Schema.String } } })
const nap7 = Actor.implement(Nap7)({
  methods: {
    go: Method.implement(Nap7.methods.go)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument: state, request }) => [request.t({ millis: state })], response: { t: ({ succeed }) => [succeed("fired")] } }
    })
  }
})
const adv257 = check("ADV25-7 TestRuntime: a sleep of NaN millis fires (as the host's clamp to 0 does on memory), not never", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Nap7)()
    return yield* Effect.timeout(c.go(NaN), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(nap7).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(nap7)
  const h = rt.invoke(Actor.idFor(Nap7)(), Nap7.methods.go, NaN); rt.run()
  rt.advance(1000)
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox, pending: [...rt.timers.values()] }, { memory: "fired", inbox: [`${h.id} = "fired"`], pending: [] })
}) as never)

// ---------------------------------------------------------------- ADV25-8
// Decision 206 respells argument keys in `invoke` and actor requests
// (`Runtime.canon`), but `state`, `paths` and `replay` still key by
// `showId(id)` as given: for the id spelled `{"b":2,"a":1}`, which `invoke`
// reached, they throw a TypeError (`this.running.get(...)!` is undefined).
const Pair8 = Actor.define("pair258", { make: { a: Schema.Number, b: Schema.Number }, methods: { bump: { result: Schema.Number } } })
const pair8 = Actor.implement(Pair8)({ state: Schema.Number, methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) },
  on: { start: () => ({ state: 0 }) } })
const adv258 = check("ADV25-8 TestRuntime.state/paths/replay respell an argument key as invoke does (one actor however spelled)", Effect.sync(() => {
  const spelled = { actor: "pair258", key: 'arg:{"b":2,"a":1}' } as ReturnType<ReturnType<typeof Actor.idFor<typeof Pair8>>>
  const rt = new TestRuntime().register(pair8)
  const h = rt.invoke(spelled, Pair8.methods.bump, undefined); rt.run()
  const tryIt = (f: () => unknown) => { try { f(); return "ok" } catch (e) { return String(e) } }
  assert.deepEqual({ inbox: rt.inbox, state: tryIt(() => rt.state(spelled)), paths: tryIt(() => rt.paths(spelled)), replay: tryIt(() => rt.replay(spelled)) },
    { inbox: [`${h.id} = 1`], state: "ok", paths: "ok", replay: "ok" })
}) as never)

// ---------------------------------------------------------------- ADV25-9
// A start that throws: TestRuntime's catch sets `started: true` on the state
// (runtime.ts `process`) but logs nothing, so `replay(id)` (the log from
// `initial`) has `started: false` and no longer equals `state(id)`: the
// round-trip check TestRuntime exists for (test/shem.ts) fails. A provider's
// snapshot is the state itself. Since decision 373 an actor's start that throws refuses its creation (decision
// 212), leaving no actor to replay, so the start that throws is a method's machine's, inside an actor that runs.
const Bad9 = Actor.define("bad259", { methods: { ok: { result: Schema.Number }, boom: {} } })
const bad9 = Actor.implement(Bad9)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: {
    ok: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    boom: Method.implement(Bad9.methods.boom)({ on: { start: () => { throw new Error("bang") } } })
  }
})
const adv259 = check("ADV25-9 TestRuntime: after a start that throws, replay(id) still equals state(id)", Effect.sync(() => {
  const rt = new TestRuntime().register(bad9)
  const id = Actor.idFor(Bad9)()
  rt.invoke(id, Bad9.methods.boom, undefined); rt.run()
  rt.invoke(id, Bad9.methods.ok, undefined); rt.run()
  assert.ok(isDeepStrictEqual(rt.replay(id), rt.state(id)), `state ${JSON.stringify(rt.state(id))}, replay ${JSON.stringify(rt.replay(id))}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv251
  yield* adv252
  yield* adv253
  yield* adv254
  yield* adv255
  yield* adv256
  yield* adv257
  yield* adv258
  yield* adv259
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
