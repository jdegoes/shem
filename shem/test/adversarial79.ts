/**
 * Adversarial regressions, pass 79: each check is a bug an adversarial read
 * found (each failed before its fix; decision 262). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV79-1
// Decision 261 reads the memory and SQLite burst clock again only after a function's answer or after ONE delivery
// longer than SLOW_DELIVERY (5 ms) (internal/local.ts `run`: `if (after - began > SLOW_DELIVERY) this.burstNow =
// after`). Many deliveries each under 5 ms add up unseen: a burst of 150 calls to a one-turn method taking about
// 2.5 ms each runs for some 400 ms on one clock reading, and a sleep started at its end (host.ts `begin`:
// `at = processNow + millis`, `processNow` from `transport.now()`, the stale `burstNow`) counts from the burst's start, so
// a 200 ms sleep ends at once. On Cluster, Cloudflare and Golem (`Date.now()` per input processed) and on TestRuntime (its
// clock moves only by `advance`) it lasts its 200 ms.
const busy = (ms: number) => { const t = performance.now(); while (performance.now() - t < ms) { /* busy */ } }
const Worker79 = Actor.define("adv79worker", { methods: { work: { argument: Schema.Number, result: Schema.Number } } })
// (a handler runs a few times per turn, decide and outputs: each run here takes 0.5 ms, a delivery about 2.5 ms)
const worker79 = Actor.implement(Worker79)({ methods: { work: ({ argument, succeed }) => { busy(0.5); return [succeed(argument)] } } })
const N = 150
const Chain = Actor.define("adv79chain", { methods: { go: { result: Schema.Number } } })
const chain = Actor.implement(Chain)({
  methods: {
    go: Method.implement(Chain.methods.go)({
      state: Schema.Struct({ n: Schema.Number, at: Schema.Number }), calls: { w: Call.one(Worker79.methods.work), t: Call.one(Timer.Sleep) },
      on: {
        // one call after another, all in one delivery burst; after the last, a 200 ms sleep
        start: ({ argument, request }) => { const state = (() => ({ n: 0, at: 0 }))(); return { state, do: [request.w(0, Actor.idFor(Worker79)())] } },
        response: {
          w: ({ state, request }) => state.n + 1 === N
            ? { state: { n: N, at: Date.now() }, do: [request.t({ millis: 200 })] }
            : { state: { ...state, n: state.n + 1 }, do: [request.w(state.n + 1, Actor.idFor(Worker79)())] },
          // how long the sleep lasted
          t: ({ state, succeed }) => [succeed(Date.now() - state.at)]
        }
      }
    })
  }
})
const adv1 = check("ADV79-1 memory: a sleep started after a long burst of short deliveries lasts its length", Effect.gen(function* () {
  const c = Actor.client(Chain)()
  const t0 = Date.now()
  const slept = yield* c.go()
  const burst = Date.now() - t0 - slept
  assert.ok(slept >= 190, `the 200 ms sleep lasted ${slept} ms, after a ${burst} ms burst: it counted from the burst's start`)
}).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(chain), ShemProvider.host(worker79)).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV79-2
// (Found by the type pass.) A handler for what its node's signature never carries is refused when built (decision
// 262): `received` on an invocation of a method that receives nothing, or on a request whose callee yields nothing,
// (and `yielded` for a child that emits nothing, until the type-grammar suite); one that can carry them is accepted.
const Svc79r = Actor.define("svc79r", { methods: { quiet: { result: Schema.Number }, feed: { receives: Schema.String, result: Schema.Number } } })
const Price79r = Fn.define("price79r", { argument: { item: Schema.String }, result: Schema.Number })
const Ticks79r = Fn.define("ticks79r", { yields: Schema.Number })
const adv2 = check("ADV79-2 a received or yielded handler for what its node never carries is refused when built", Effect.sync(() => {
  assert.throws(() => Method.implement(Svc79r.methods.quiet)({ on: { received: () => [] } }), /on\.received would never run/)
  assert.throws(() => Call.handled(Price79r, { on: { received: () => [] } }), /on\.received would never run/)
  // (`yielded` for a child that emits nothing is let be since the type-grammar suite: on a slot typed as a union it
  // is meant for the member that emits, decision 216's reasoning; it never runs)
  Call.handled(Price79r, { calls: { p: Call.one(Price79r) }, on: { emitted: { p: () => [] } } })
  // (those that can run are accepted)
  Method.implement(Svc79r.methods.feed)({ on: { received: () => [] } })
  Call.handled(Ticks79r, { on: { received: () => [] } })
  Call.handled(Price79r, { calls: { t: Call.one(Ticks79r) }, on: { emitted: { t: () => [] } } })
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
