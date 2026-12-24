/**
 * Adversarial regressions, pass 78: each check is a bug an adversarial read
 * found (each failed before its fix; decision 261). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Timer, Call, Method, Mode } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV78-1
// Decision 260 freezes the memory and SQLite clock for a whole delivery burst (internal/local.ts `run`:
// `this.burstNow = Date.now()`, and `transport.now` reads it), and the host counts every sleep from it
// (host.ts `begin`: `at = processNow + millis`, `processNow` from `transport.now()`). A burst is not one moment: a
// function whose Effect runs synchronously answers inside it (launch.ts `executor`: `Effect.runFork`, and
// local.ts pushes the answer and `run()` returns at once, the drain going on), so a sleep started after a slow
// call counts from before the call: here a 200 ms sleep started after a 400 ms call ends at once. Before the
// change (`processNow` per input processed) and on every other provider (Cluster, Cloudflare and Golem read `Date.now()` per
// input processed), and on TestRuntime (whose clock only `advance` moves), it lasts its 200 ms.
const Slow = Fn.define("adv78slow", { argument: Schema.Number, result: Schema.Number })
const slow = Fn.implement(Slow)((ms) => Effect.sync(() => { const t = Date.now(); while (Date.now() - t < ms) { /* busy */ } return ms }))
const Nap = Actor.define("adv78nap", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const nap = Actor.implement(Nap)({
  methods: {
    go: Method.implement(Nap.methods.go)({
      calls: { f: Call.one(Slow), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument: state, request }) => [request.f(state)],
        // the slow call answered: now wait 200 ms, and answer when the sleep ended (timed by the caller: a handler
        // reads no clock, the engine may evaluate one more than once for a turn)
        response: { f: ({ request }) => [request.t({ millis: 200 })], t: ({ succeed }) => [succeed(200)] }
      }
    })
  }
})
const adv1 = check("ADV78-1 memory: a sleep started after a slow call in the same delivery burst lasts its length", Effect.gen(function* () {
  const c = Actor.client(Nap)()
  const t0 = Date.now()
  yield* c.go(400)
  const total = Date.now() - t0
  // 400 ms of call, then 200 ms of sleep (a few ms of slack for the timer)
  assert.ok(total >= 590, `the call and the sleep took ${total} ms, not at least 600: the sleep counted from before the call`)
}).pipe(Effect.provide(ShemProvider.host(nap).pipe(Layer.provideMerge(slow), Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV78-2
// Decision 260: "a stopping handler that throws is a defect, its turn skipped, and the removal goes on (decision
// 167)". The engine's `remove` (internal/engine.ts) contains a throw from the handler, its decision's encoding
// and its `outputs`, but not the encoding of what the stopping turn sends: the host encodes an End's value
// (host.ts `endOn`: `mapExit(exit, this.method(i).schemas, encodeWith)`) and an Emit's element (`elementOn`)
// in `plan`, for the whole turn. So a stopping `succeed` (or `emit`) whose value its method's Schema refuses
// (here 1.5 for a `Schema.Int` result) crashes the turn that removes the node: the root's one-turn `kill` that
// interrupts the invocation is undone and its caller hears interruption, and the invocation stays, its caller
// never answered, however often it is interrupted (TestRuntime and memory alike). As a throw there would, it
// should be that node's defect: the removal goes on and the invocation's caller hears interruption.
const Stuck = Actor.define("adv78stuck", { methods: { go: { result: Schema.Int }, kill: { result: Schema.Number } } })
const stuck = Actor.implement(Stuck)({
  methods: {
    go: Method.implement(Stuck.methods.go)({ on: { stop: ({ succeed }) => [succeed(1.5)] } }),
    // interrupt every waiting invocation, and say how many there were
    kill: ({ serving, interrupt, succeed }) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)]
  }
})
const adv2 = check("ADV78-2 a stopping succeed whose value does not encode is that node's defect: the removal goes on (TestRuntime and memory)", Effect.gen(function* () {
  const rt = new TestRuntime().register(stuck)
  const id = Actor.idFor(Stuck)()
  const go = rt.invoke(id, Stuck.methods.go, undefined as never); rt.run()
  const k1 = rt.invoke(id, Stuck.methods.kill, undefined as never); rt.run()
  const k2 = rt.invoke(id, Stuck.methods.kill, undefined as never); rt.run()
  const line = (h: { id: string }) => rt.inbox.find((l) => l.startsWith(h.id))?.slice(h.id.length + 1)
  const onRt = { go: line(go), k1: line(k1), k2: line(k2) }
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Stuck)()
    const f = yield* Effect.forkChild(Effect.exit(c.go()))
    yield* Effect.sleep("30 millis")
    const k1 = yield* Effect.exit(c.kill())
    const k2 = yield* Effect.exit(c.kill())
    const g = yield* Effect.exit(Effect.timeout(Fiber.join(f), "500 millis"))
    const show = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? `= ${e.value}` : "interrupted"
    // (the call's own end, or "waiting" if it never ended)
    return { go: Exit.isSuccess(g) ? show(g.value) : "waiting", k1: show(k1), k2: show(k2) }
  }).pipe(Effect.provide(ShemProvider.host(stuck).pipe(Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual({ rt: onRt, memory: onMemory },
    { rt: { go: "interrupted", k1: "= 1", k2: "= 0" }, memory: { go: "interrupted", k1: "= 1", k2: "= 0" } })
}) as never)

// ---------------------------------------------------------------- ADV78-3
// As ADV78-2, for an element: an invocation's stopping `emit` whose element its method's `emits` refuses (1.5 for
// `Schema.Int`) is encoded by the host (`elementOn`) for the whole removing turn, which crashed and was undone.
const Chatty = Actor.define("adv78chatty", { methods: { go: { result: Schema.Number, emits: Schema.Int }, kill: { result: Schema.Number } } })
const chatty = Actor.implement(Chatty)({
  methods: {
    go: Method.implement(Chatty.methods.go)({ on: { stop: ({ emit }) => [emit(1.5)] } }),
    kill: ({ serving, interrupt, succeed }) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)]
  }
})
const adv3 = check("ADV78-3 a stopping emit whose element does not encode is that node's defect: the removal goes on (TestRuntime)", Effect.gen(function* () {
  const rt = new TestRuntime().register(chatty)
  const id = Actor.idFor(Chatty)()
  const go = rt.invoke(id, Chatty.methods.go, undefined as never); rt.run()
  const k1 = rt.invoke(id, Chatty.methods.kill, undefined as never); rt.run()
  const k2 = rt.invoke(id, Chatty.methods.kill, undefined as never); rt.run()
  const line = (h: { id: string }) => rt.inbox.filter((l) => l.startsWith(h.id)).map((l) => l.slice(h.id.length + 1))
  assert.deepEqual({ go: line(go), k1: line(k1), k2: line(k2) }, { go: ["interrupted"], k1: ["= 1"], k2: ["= 0"] })
}) as never)

// ---------------------------------------------------------------- ADV78-4
// (Found by the type pass.) Handlers that never run, refused when built as the types refuse them (decision 261):
// an actor's own `on.stop`/`on.received` (it is never removed, has no invocation of its own), however its `on`
// table was written, and a mode's `on.received` (no element reaches a mode).
const Svc78r = Actor.define("svc78r", { methods: { ping: { result: Schema.Number } } })
const adv4 = check("ADV78-4 handlers that never run (an actor's stop and received, a mode's received) are refused when built", Effect.sync(() => {
  const handlers: Record<string, unknown> = { stop: () => [] }
  assert.throws(() => Actor.implement(Svc78r)({ methods: { ping: ({ succeed }) => [succeed(1)] }, on: handlers as never }), /on\.stop would never run/)
  assert.throws(() => Actor.implement(Svc78r)({ methods: { ping: ({ succeed }) => [succeed(1)] }, on: { received: () => [] } as never }), /on\.received would never run/)
  assert.throws(() => Mode.make({ on: { received: () => [] } as never }), /on\.received would never run/)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
  yield* adv4
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
