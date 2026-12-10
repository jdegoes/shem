/**
 * Adversarial regressions, pass 103, on Effect Cluster: each check is a bug the timers property
 * (test/properties-timers.ts, and code/shem/test/properties/timers.ts) found, and fails before its fix. Prints
 * `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const on = <X, E, R>(hosted: Layer.Layer<X, E, R>) => Effect.provide(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore), Layer.provide(Logger.layer([]))) as never)

// ---------------------------------------------------------------- ADV103-6
// A timer due later is sent twice (shem-cluster.ts `dispatch`): persisted (`DeliverLater`, which the cluster delivers
// once due) and on time from this process (`onTime`). The entity applies whichever arrives first, once (`fireOnce`).
// Pass 103 also kept two timers set in one turn (1 ms, then 0 ms) ending in due order; decision 293 dropped order
// between messages, timers included, so the oracle is now delivery: each timer ends once, none lost.
const Pair = Actor.define("adv103pair", { make: { i: Schema.Number }, methods: { go: { argument: Schema.Array(Schema.Number), result: Schema.String } } })
const pair = Actor.implement(Pair)({
  methods: {
    go: Method.implement(Pair.methods.go)({
      state: Schema.Struct({ ds: Schema.Array(Schema.Number), got: Schema.Array(Schema.String) }),
      calls: { s: Call.many(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = ((ds) => ({ ds, got: [] }))(argument); const r = (state.ds.map((d, i) => request.s({ millis: d }, { key: `k${i}` }))) as any; return r === undefined ? { state } : Array.isArray(r) ? { state, do: r } : r },
        response: { s: ({ state, response, key, succeed }) => { const got = [...state.got, key]; return { state: { ...state, got }, do: got.length === state.ds.length ? [succeed(got.join(" "))] : [] } } }
      }
    })
  }
})
const adv6 = check("ADV103-6 Cluster: two timers set in one turn (1 ms, then 0 ms) each end once", Effect.gen(function* () {
  let wrong = 0
  for (let i = 0; i < 30; i++) if ((yield* Actor.client(Pair)({ i }).go([1, 0])).split(" ").sort().join(" ") !== "k0 k1") wrong++
  assert.equal(wrong, 0, `a timer was lost or ended twice in ${wrong} of 30 turns`)
}).pipe(on(ShemProvider.host(pair))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv6
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
