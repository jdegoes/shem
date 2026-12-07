/**
 * The memory side of a parity check with Effect Cluster: methods that
 * receive, an id that names no actor. The Cluster side, and an entity that
 * passivates while it waits on a request, are in
 * code/shem-cluster/test/cluster-parity.ts. Each case was a cold-read finding.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Child, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Sum = Actor.define("sum", {
  methods: {
    feed: { receives: Schema.Number, result: Schema.Number },
    echo: { receives: Schema.Number, yields: Schema.Number, result: Schema.Number }
  }
})
const sum = Actor.implement(Sum)({
  methods: {
    feed: Child.invocation(Sum.methods.feed, {
      state: Schema.Number, init: () => 0,
      on: { received: ({ state, input, succeed }) => input.value === 0 ? [succeed(state)] : { state: state + input.value } }
    }),
    echo: Child.invocation(Sum.methods.echo, {
      state: Schema.Number, init: () => 0,
      on: { received: ({ state, input, emit, succeed }) => input.value === 0 ? [succeed(state)] : { state: state + 1, do: [emit(input.value * 10)] } }
    })
  }
})
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number, init: ({ start }) => start,
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})

const parity = (label: string) => Effect.gen(function* () {
  const s = yield* Actor.client(Sum)()
  assert.equal(yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), s.feed())), 3)
  assert.deepEqual(Array.from(yield* Ch.runCollect(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), s.echo()))), [10, 20])
  const ghost = yield* Effect.exit(Effect.flatMap(Actor.attach(Counter)({ actor: "counter", key: "create:nope" }), (c) => c.next()))
  assert.ok(Exit.isFailure(ghost), "an id that names no actor fails")
  ok(`${label}: methods that receive; an id that names no actor fails`)
})
const app = Layer.mergeAll(ShemProvider.host(sum), ShemProvider.host(counter))

Effect.runPromise(Effect.gen(function* () {
  yield* parity("PC1 memory").pipe(Effect.provide(app.pipe(Layer.provideMerge(ShemProvider.memory))))
})).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
