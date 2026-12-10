/**
 * Adversarial regressions, pass 65, on Effect Cluster: each check is a bug an
 * adversarial read found (it failed before its fix; decision 248). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import { Actor, Fn, ShemProvider, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV65-1
// A streaming call from Effect code whose consumer stops early (takes one element, then closes the channel) leaves
// the invocation running on Effect Cluster. On memory (and TestRuntime), the channel's scope finalizer interrupts
// an invocation that has not ended (forms.ts `channelOf`). shem-cluster.ts `awaitEnd` builds the stream with
// `Ch.fromPull` and sends the actor `end` only from `Effect.onInterrupt` around a poll in flight: a consumer that
// closes the channel between polls (the element already buffered) interrupts no poll, so nothing tells the actor,
// and it keeps streaming (and calling functions) to the end. Each element here calls a function that counts its runs.
let naps = 0
const Nap = Fn.define("adv65nap", { argument: { millis: Schema.Number }, result: Schema.Number })
const nap = Fn.implement(Nap)(({ millis }) => Effect.as(Effect.sleep(millis), ++naps))
const Tick = Actor.define("adv65tick", { methods: { count: { argument: { to: Schema.Number, gap: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
const tick = Actor.implement(Tick)({
  methods: {
    count: Method.implement(Tick.methods.count)({
      state: Schema.Struct({ to: Schema.Number, gap: Schema.Number, n: Schema.Number }),
      calls: { t: Call.one(Nap) },
      on: {
        start: ({ argument, emit, request }) => { const state = (({ to, gap }) => ({ to, gap, n: 0 }))(argument); return ({ state: { ...state, n: 1 }, do: [emit(1), request.t({ millis: state.gap })] }) },
        response: {
          t: ({ state, emit, request, succeed }) => state.n >= state.to ? [succeed("done")]
            : { state: { ...state, n: state.n + 1 }, do: [emit(state.n + 1), request.t({ millis: state.gap })] }
        }
      }
    })
  }
} as never)
const takeOne = Effect.gen(function* () {
  naps = 0
  const c = Actor.client(Tick)()
  const first = yield* Stream.runCollect(Stream.take(Stream.fromChannel(Ch.map((c as any).count({ to: 8, gap: 150 }), (x: number) => [x]) as never), 1))
  yield* Effect.sleep(2000)
  return { first: Array.from(first as Iterable<number>), naps }
})
const adv1 = check("ADV65-1 a streaming call whose consumer stops early interrupts the invocation on Effect Cluster, as on memory", Effect.gen(function* () {
  const app = ShemProvider.host(tick as never).pipe(Layer.provide(nap))
  const memory = yield* (takeOne.pipe(Effect.provide(app.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  const cluster = yield* (takeOne.pipe(Effect.provide(app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<unknown>)
  assert.deepEqual({ memory, cluster }, { memory: { first: [1], naps: 1 }, cluster: { first: [1], naps: 1 } })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
