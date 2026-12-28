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
// half millisecond is pure arithmetic, sized once when the module loads)
// The sleep is timed from a point the runtime fixes, not from when its caller hears of it (ticket 281): the store's
// write of the worker's last turn, which the runtime makes before it delivers that turn's answer to the chain, so
// before the turn that starts the sleep. That turn reads the burst clock after the write, and the clock is then never
// more than SLOW_DELIVERY (5 ms) behind the write (read again after the worker's delivery once 5 ms have passed since
// its last reading), so a sleep that lasts its length ends at least 195 ms after the write; one counted from the
// burst's start ends some 200 ms before it. The runtime is the in-memory one over a store in memory, so that its writes
// can be timed: the burst clock is `ShemProvider.memory`'s. Timed from the element `go` emits, as before, the caller's
// hearing (after the drain, then its fiber's scheduling) came after the sleep's start by however long the machine was
// busy, and a loaded run read a sleep of its length as 139 ms.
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
// (a store in memory that notes when it last wrote one of the worker's turns, by the caller's clock: the time a write
// is made is fixed by the runtime, which makes it within the worker's delivery)
const saved79 = new Map<string, string>()
let clients79: string | undefined
let workerSaved = 0
const timedStore = Layer.succeed(ShemProvider.Store, {
  save: (id: string, snap: string) => Effect.sync(() => { saved79.set(id, snap); if (id.startsWith("adv79worker/")) workerSaved = Date.now() }),
  load: (id: string) => saved79.get(id),
  remove: (id: string) => Effect.sync(() => { saved79.delete(id) }),
  ids: () => [...saved79.keys()],
  saveClients: (json: string) => Effect.sync(() => { clients79 = json }),
  loadClients: () => clients79
})
const adv1 = check("ADV79-1 memory: a sleep started after a long burst of short deliveries lasts its length", Effect.gen(function* () {
  const c = Actor.client(Chain)()
  const t0 = Date.now()
  let began = 0
  yield* Ch.runForEach(c.go(), () => Effect.sync(() => { began = Date.now() }))
  const end = Date.now()
  assert.ok(began > 0, "go emitted no element before its sleep")
  assert.ok(workerSaved > 0, "the worker's turns were never written")
  const slept = end - workerSaved
  const burst = workerSaved - t0
  assert.ok(slept >= 190, `the 200 ms sleep lasted ${slept} ms from the worker's last write, after a ${burst} ms burst: it counted from the burst's start`)
}).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(chain), ShemProvider.host(worker79)).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(timedStore)))) as never)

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
