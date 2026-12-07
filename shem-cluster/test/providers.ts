// One Shem program on Effect Cluster (its in-process TestRunner), as it runs
// unchanged on the in-memory provider (code/shem/test/providers.ts): actors,
// functions, timers, actor-to-actor requests, creation, fire and forget.
import assert from "node:assert/strict"
import { Cause, Effect, Layer, Schema } from "effect"
import type * as Pull from "effect/Pull"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import { Actor, Child, Fn, Harness, Idempotency, Model, ShemProvider, Timer } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown") })
const price = Fn.implement(Price)(({ item }) => (item === "gold" ? Effect.fail("unknown" as const) : Effect.succeed(item.length * 100)))
const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number }, add: { argument: { by: Schema.Number } }, value: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  init: ({ start }) => start,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    value: ({ state, succeed }) => [succeed(state)]
  }
})
const Desk = Actor.define("desk", { methods: { quote: { argument: { item: Schema.String, wait: Schema.Number }, result: Schema.String } } })
const desk = Actor.implement(Desk)({
  methods: {
    quote: Child.invocation(Desk.methods.quote, {
      // no state of its own: the invocation holds its argument
      children: { price: Child.one(Price), timer: Child.one(Timer.Sleep), next: Child.one(Counter.methods.next) },
      on: {
        start: ({ state, client }) => [client(Price)({ item: state.item }), client(Timer.Sleep)({ millis: state.wait })],
        done: {
          price: ({ state, input, client }) => [input.ok ? client(Actor.upsert(Counter)({ start: 0 })).next() : client(Timer.Sleep)({ millis: 0 })],
          next: ({ state, input, succeed }) => [succeed(input.ok ? `${state.item} #${input.result}` : "?")],
          timer: ({ succeed }) => [succeed("timed out")]
        }
      }
    })
  }
})

// A streaming method; a crashing function; a harness (its model turns are a streaming function).
const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
const ticker = Actor.implement(Ticker)({
  methods: { count: Child.invocation(Ticker.methods.count, { on: { start: ({ state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] } }) }
})
const Crash = Fn.define("crash", { result: Schema.Number })
const crash = Fn.implement(Crash)(() => Effect.die(new Error("boom")))
const Guard = Actor.define("guard", { methods: { run: { result: Schema.String } } })
const guard = Actor.implement(Guard)({
  methods: {
    run: Child.invocation(Guard.methods.run, {
      children: { crash: Child.one(Crash) },
      on: { start: ({ client }) => [client(Crash)()], done: { crash: ({ input, succeed }) => [succeed(input.ok ? "ok" : input.interrupted ? "interrupted" : "failed")] } }
    })
  }
})
const model = Model.scripted((a) => ({ text: `heard ${a.messages.length}` }))

// Two callers sharing an idempotency key reach one callee; a forgotten function request still runs.
const Slow = Actor.define("slow", { methods: { echo: { argument: { text: Schema.String }, result: Schema.String } } })
const slow = Actor.implement(Slow)({
  methods: {
    echo: Child.invocation(Slow.methods.echo, {
      children: { wait: Child.one(Timer.Sleep) },
      on: { start: ({ client }) => [client(Timer.Sleep)({ millis: 20 })], done: { wait: ({ state, succeed }) => [succeed(state.text)] } }
    })
  }
})
const Front = Actor.define("front", { make: { name: Schema.String }, methods: { go: { argument: { text: Schema.String }, result: Schema.String } } })
const front = Actor.implement(Front)({
  methods: {
    go: Child.invocation(Front.methods.go, {
      children: { echo: Child.one(Slow.methods.echo) },
      on: { start: ({ state, client }) => [client(Actor.upsert(Slow)()).echo({ text: state.text })], done: { echo: ({ input, succeed }) => [succeed(input.ok ? input.result : "?")] } }
    })
  }
})
// An invocation interrupted by its caller from Effect code ends in the actor too.
const Hold = Actor.define("hold", { methods: { wait: { result: Schema.String }, open: { result: Schema.Number } } })
const hold = Actor.implement(Hold)({
  methods: { wait: Child.invocation(Hold.methods.wait, {}), open: ({ serving, succeed }) => [succeed(Object.keys(serving.wait).length)] }
})
/** A streaming function that receives: uppercases each word it is sent,
 *  until ".", and answers how many it heard. */
const Upper = Fn.define("upper", { receives: Schema.String, yields: Schema.String, result: Schema.Number })
const upper = Fn.implement(Upper)(() => Ch.fromTransform((input: Pull.Pull<string, unknown, unknown>) => Effect.sync(() => {
  let heard = 0
  return Effect.flatMap(Effect.orDie(input), (word) => word === "." ? Cause.done(heard) : Effect.sync(() => { heard++; return word.toUpperCase() }))
})) as never)
/** A shouter: its request to `upper` sends the words once open (reading
 *  them from the shouter's scope) and passes each answer up. */
const Shouter = Actor.define("shouter", { methods: { shout: { argument: { words: Schema.Array(Schema.String) }, result: Schema.String } } })
const words = {} as Fn.Token<ReadonlyArray<string>>
const shouter = Actor.implement(Shouter)({
  methods: {
    shout: Child.invocation(Shouter.methods.shout, {
      state: Schema.Struct({ words: Schema.Array(Schema.String), heard: Schema.Array(Schema.String) }),
      init: ({ words }) => ({ words, heard: [] }),
      provides: ({ state }) => ({ words: state.words }),
      children: {
        up: Child.one(Child.request(Upper, {
          uses: { words },
          emit: Schema.String,
          on: {
            start: ({ scope, callee, send }) => [...scope.words.map((w) => send(callee, w)), send(callee, ".")],
            received: ({ input, emit }) => [emit(input.value)]
          }
        }))
      },
      on: {
        start: ({ client }) => [client(Upper)()],
        yielded: { up: ({ state, input }) => ({ state: { ...state, heard: [...state.heard, input.value] } }) },
        done: { up: ({ state, succeed }) => [succeed(state.heard.join(" "))] }
      }
    })
  }
})

let noted = 0
const Note = Fn.define("note", { argument: { text: Schema.String } })
const note = Fn.implement(Note)(() => Effect.sync(() => { noted++ }))
const Logger = Actor.define("logger", { methods: { log: { argument: { text: Schema.String } } } })
const logger = Actor.implement(Logger)({
  children: { note: Child.many(Note) },                // declared, so the logger's needs include it
  methods: { log: ({ argument, client }) => [client(Note)({ text: argument.text }).forget()] }
})

const program = (label: string) => Effect.gen(function* () {
  const a = yield* Actor.create(Counter)({ start: 10 })
  assert.deepEqual([yield* a.next(), yield* a.next()], [11, 12])
  const d = yield* Actor.client(Desk)()
  assert.equal(yield* d.quote({ item: "tea", wait: 2000 }), "tea #1")     // function, then actor to actor
  assert.equal(yield* d.quote({ item: "gold", wait: 30 }), "timed out")   // the price fails; the timer wins
  yield* a.add.trigger({ by: 100 })
  let v = 0
  for (let i = 0; i < 200 && v !== 112; i++) { v = yield* a.value(); if (v !== 112) yield* Effect.sleep(5) }
  assert.equal(v, 112)
  ok(`${label}: create, functions, timers, actor to actor, fire and forget`)
  const t = yield* Actor.client(Ticker)()
  assert.deepEqual(Array.from(yield* Ch.runCollect(t.count({ to: 3 }))), [1, 2, 3])
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Echo.", workspace: null })
  assert.equal((yield* Ch.runDrain(h.prompt({ text: "hi" }))).text, "heard 1")
  assert.equal(yield* (yield* Actor.client(Guard)()).run(), "interrupted")
  ok(`${label}: streaming methods and functions (a harness), a crash ends a call as interrupted`)
  const [fa, fb] = [yield* Actor.client(Front)({ name: "a" }), yield* Actor.client(Front)({ name: "b" })]
  const both = yield* Effect.all([fa.go({ text: "a" }), fb.go({ text: "b" })], { concurrency: 2 }).pipe(Idempotency.withIdempotencyKey("shared"), Effect.timeout("2 seconds"))
  assert.deepEqual(both, ["a", "b"])
  const before = noted
  yield* (yield* Actor.client(Logger)()).log({ text: "hi" })
  for (let i = 0; i < 100 && noted === before; i++) yield* Effect.sleep(5)
  assert.equal(noted, before + 1)
  ok(`${label}: callers sharing a key do not collide; a forgotten function request runs`)
  const ho = yield* Actor.client(Hold)()
  yield* Effect.exit(Effect.timeout(ho.wait(), "50 millis"))
  let openWaits = 1
  for (let i = 0; i < 100 && openWaits !== 0; i++) { yield* Effect.sleep(5); openWaits = yield* ho.open() }
  assert.equal(openWaits, 0)
  ok(`${label}: interrupting a call from Effect code interrupts the invocation`)
  assert.equal(yield* (yield* Actor.client(Shouter)()).shout({ words: ["hi", "there"] }), "HI THERE")
  ok(`${label}: a function receives elements while it runs`)
})

const app = Layer.mergeAll(
  ShemProvider.host(counter), ShemProvider.host(desk).pipe(Layer.provide(price)), ShemProvider.host(ticker),
  ShemProvider.host(guard).pipe(Layer.provide(crash)), ShemProvider.host(Harness.native()).pipe(Layer.provide(model)),
  ShemProvider.host(slow), ShemProvider.host(front), ShemProvider.host(hold), ShemProvider.host(shouter).pipe(Layer.provide(upper)), ShemProvider.host(logger).pipe(Layer.provide(note)))
const onCluster = app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))

Effect.runPromise(Effect.gen(function* () {
  yield* program("PR2 Effect Cluster provider").pipe(Effect.provide(onCluster))
})).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
