/**
 * Adversarial regressions, pass 79: each check is a bug an adversarial read
 * found (each failed before its fix; decision 262). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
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
// (a handler reads no clock, the guide's purity (the engine may evaluate one more than once for a turn), so each run's
// half millisecond is pure arithmetic, sized once when the module loads; and the sleep is timed by its caller, from
// the element `go` emits as it starts the sleep to the call's end)
const STEPS = (() => {
  const t = performance.now()
  let x = 0
  for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003
  return Math.max(1, Math.round(0.5 * 1_000_000 / Math.max(performance.now() - t, 0.001))) + (x < 0 ? 1 : 0)
})()
const busy = () => { let x = 0; for (let i = 0; i < STEPS; i++) x = (x * 31 + i) % 1_000_003; return x }
const Worker79 = Actor.define("adv79worker", { methods: { work: { argument: Schema.Number, result: Schema.Number } } })
// (a handler runs a few times per turn, decide and outputs: each run here takes 0.5 ms, a delivery about 2.5 ms)
const worker79 = Actor.implement(Worker79)({ methods: { work: ({ argument, succeed }) => [succeed(busy() < 0 ? -1 : argument)] } })
const N = 150
const Chain = Actor.define("adv79chain", { methods: { go: { emits: Schema.Number, result: Schema.Number } } })
const chain = Actor.implement(Chain)({
  methods: {
    go: Method.implement(Chain.methods.go)({
      state: Schema.Number, calls: { w: Call.one(Worker79.methods.work), t: Call.one(Timer.Sleep) },
      on: {
        // one call after another, all in one delivery burst; after the last, a 200 ms sleep, said by an element
        start: ({ request }) => ({ state: 0, do: [request.w(0, Actor.idFor(Worker79)())] }),
        response: {
          w: ({ state, request, emit }) => state + 1 === N
            ? { state: N, do: [emit(N), request.t({ millis: 200 })] }
            : { state: state + 1, do: [request.w(state + 1, Actor.idFor(Worker79)())] },
          t: ({ succeed }) => [succeed(N)]
        }
      }
    })
  }
})
const adv1 = check("ADV79-1 memory: a sleep started after a long burst of short deliveries lasts its length", Effect.gen(function* () {
  const c = Actor.client(Chain)()
  const t0 = Date.now()
  // (the sleep's start, its element heard; its end, the call's: both by the caller's clock)
  let began = 0
  yield* Ch.runForEach(c.go(), () => Effect.sync(() => { began = Date.now() }))
  const slept = Date.now() - began
  const burst = began - t0
  assert.ok(began > 0, "go emitted no element before its sleep")
  assert.ok(slept >= 190, `the 200 ms sleep lasted ${slept} ms, after a ${burst} ms burst: it counted from the burst's start`)
}).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(chain), ShemProvider.host(worker79)).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV79-2
// (Found by the type pass.) A handler for what its node's signature never carries is refused when built (decision
// 262): `received` on an invocation of a method that receives nothing, or on a request whose callee emits nothing,
// (and `yielded` for a child that emits nothing, until the type-grammar suite); one that can carry them is accepted.
const Svc79r = Actor.define("svc79r", { methods: { quiet: { result: Schema.Number }, feed: { receives: Schema.String, result: Schema.Number } } })
const Price79r = Fn.define("price79r", { argument: { item: Schema.String }, result: Schema.Number })
const Ticks79r = Fn.define("ticks79r", { emits: Schema.Number })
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
