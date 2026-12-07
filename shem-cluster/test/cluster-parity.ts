/**
 * The same program on Effect Cluster as on the memory provider
 * (code/shem/test/cluster-parity.ts): methods that receive, an id that
 * names no actor; and an entity that passivates while it waits on a
 * request. Each case was a cold-read finding.
 */
import assert from "node:assert/strict"
import { Deferred, Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import * as TestClock from "effect/testing/TestClock"
import { Actor, Child, Fn, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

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
const onCluster = <A, E, R>(l: Layer.Layer<A, E, R>) => l.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))

// Passivation: an entity idle past its maxIdleTime restores from the store when the
// answer to its request arrives; the request must not run again.
let runs = 0
let tallies = 0
const gate = Effect.runSync(Deferred.make<void>())
const Work = Fn.define("work", { result: Schema.String })
const work = Fn.implement(Work)(() => Effect.andThen(Effect.sync(() => { runs++ }), Effect.as(Deferred.await(gate), "done")))
const Boss = Actor.define("boss", { methods: { go: { result: Schema.String }, tally: { result: Schema.String } } })
const Tally = Actor.define("tally", { methods: { bump: { result: Schema.Number } } })
const gate2 = Effect.runSync(Deferred.make<void>())
const Work2 = Fn.define("work2", { result: Schema.String })
const work2 = Fn.implement(Work2)(() => Effect.andThen(Effect.sync(() => { tallies++ }), Effect.as(Deferred.await(gate2), "done")))
const tally = Actor.implement(Tally)({ methods: {
  bump: Child.invocation(Tally.methods.bump, { children: { w: Child.one(Work2) },
    on: { start: ({ client }) => [client(Work2)()], done: { w: ({ succeed }) => [succeed(tallies)] } } })
} })
const boss = Actor.implement(Boss)({ methods: {
  go: Child.invocation(Boss.methods.go, { children: { work: Child.one(Work) },
    on: { start: ({ client }) => [client(Work)()], done: { work: ({ input, succeed }) => [succeed(input.ok ? input.result : "x")] } } }),
  tally: Child.invocation(Boss.methods.tally, { children: { bump: Child.one(Tally.methods.bump) },
    on: { start: ({ client }) => [client(Actor.upsert(Tally)()).bump()], done: { bump: ({ input, succeed }) => [succeed(input.ok ? String(input.result) : "x")] } } })
} })

const real = (ms: number) => Effect.promise(() => new Promise((r) => setTimeout(r, ms)))
const passivation = Effect.gen(function* () {
  const b = yield* Actor.client(Boss)()
  const f = yield* Effect.forkChild(b.go())
  const g = yield* Effect.forkChild(b.tally())
  yield* real(200)
  yield* TestClock.adjust("6 minutes")          // the boss and the tally are idle: passivated
  yield* real(200)
  yield* Deferred.succeed(gate, undefined)       // the work answers, waking the boss
  assert.equal(yield* Fiber.join(f), "done")
  yield* TestClock.adjust("6 minutes")
  yield* real(200)
  yield* Deferred.succeed(gate2, undefined)
  assert.equal(yield* Fiber.join(g), "1")
  yield* real(200)
  assert.deepEqual([runs, tallies], [1, 1])
  ok("PC2 Cluster: an entity woken from passivation does not run its requests again")
})
const bosses = Layer.mergeAll(ShemProvider.host(boss).pipe(Layer.provide(work)), ShemProvider.host(tally).pipe(Layer.provide(work2)))

Effect.runPromise(Effect.gen(function* () {
  yield* parity("PC1 Cluster").pipe(Effect.provide(onCluster(app)))
  yield* passivation.pipe(Effect.provide(onCluster(bosses).pipe(Layer.provideMerge(TestClock.layer()))))
})).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
