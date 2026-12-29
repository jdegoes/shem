// The machine layer (decision 373): calls, modes, responses as Exits, arguments remembered beside a state, requests by
// call, triggers, and the type errors its names give.
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, Mode, ShemProvider, TestRuntime } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("machine")

const ok = (name: string) => console.log(`ok - ${name}`)

const Order = Schema.Struct({ id: Schema.String })
const Charge = Fn.define("m1.charge", { argument: { order: Order }, result: Schema.Boolean })
const Ship = Fn.define("m1.ship", { argument: { order: Order } })
const Shop = Actor.define("m1.shop", { methods: { checkout: { argument: { order: Order } } } })
// the deck's "Your program, inside out" slide (code/shem-website/src/pages/talk/index.astro), as written there
const checkout = Method.implement(Shop.methods.checkout)({
  state: Schema.Struct({ order: Order, tries: Schema.Number }),
  calls: { charge: Call.one(Charge), ship: Call.one(Ship) },
  on: {
    start: ({ argument, request }) =>
      ({ state: { order: argument.order, tries: 1 },
         do: [request.charge({ order: argument.order })] }),
    response: {
      charge: ({ state, response, request }) =>
        Exit.isSuccess(response) && response.value
          ? [request.ship({ order: state.order })]
          : { state: { ...state, tries: state.tries + 1 },
              do: [request.charge({ order: state.order })] },
      ship: ({ succeed }) => [succeed()]
    }
  }
})
const shop = Actor.implement(Shop)({ methods: { checkout } })
let declines = 2
const charge = Fn.implement(Charge)(() => Effect.sync(() => declines-- <= 0))
const ship = Fn.implement(Ship)(() => Effect.void)

// modes: a Schema (data), a definition (a call), a Mode.make (behavior); `enter` and `on.response.<mode>`
const Review = Fn.define("m1.review", { argument: { doc: Schema.String }, result: Schema.Literals(["yes", "no"]) })
const Desk = Actor.define("m1.desk", { methods: {
  submit: { argument: { doc: Schema.String } },
  status: { result: Schema.String } } })
const desk = Actor.implement(Desk)({
  state: Schema.Struct({ log: Schema.Array(Schema.String) }),
  modes: {
    idle: Schema.Null,
    reviewing: Review,
    counting: Mode.make({
      argument: Schema.Number,
      result: Schema.Number,
      on: { start: ({ argument, succeed }) => [succeed(argument * 2)] }
    })
  },
  on: {
    start: ({ enter }) => ({ state: { log: [] }, do: [enter("idle", null)] }),
    response: {
      reviewing: ({ state, response, enter }) =>
        ({ state: { log: [...state.log, Exit.isSuccess(response) ? response.value : "failed"] }, do: [enter("counting", 21)] }),
      counting: ({ state, response }) => ({ state: { log: [...state.log, Exit.isSuccess(response) ? String(response.value) : "?"] } })
    }
  },
  methods: {
    submit: ({ argument, enter }) => [enter("reviewing", { doc: argument.doc })],
    status: ({ state, mode, succeed }) => [succeed(`${mode?.mode ?? "none"}:${state.log.join(",")}`)]
  }
})
const review = Fn.implement(Review)(({ doc }) => Effect.succeed(doc === "good" ? "yes" as const : "no" as const))

// a machine without a state holds its argument; one with a state sees its argument too
const Echo = Actor.define("m1.echo", { make: { greeting: Schema.String }, methods: {
  hello: { result: Schema.String },
  twice: { argument: { word: Schema.String }, result: Schema.String } } })
const echo = Actor.implement(Echo)({
  methods: {
    hello: ({ succeed }) => [succeed("hi")],
    twice: Method.implement(Echo.methods.twice)({
      state: Schema.Number,
      on: { start: ({ argument, succeed }) => ({ state: 2, do: [succeed(`${argument.word} ${argument.word}`)] }) }
    })
  }
})

// a handled call: handlers of its own, between me and what I call
const Ticks = Fn.define("m1.ticks", { argument: { n: Schema.Number }, emits: Schema.Number })
const ticks = Fn.implement(Ticks)(({ n }) => Ch.fromIterable(Array.from({ length: n }, (_, i) => i + 1)))
const Sum = Actor.define("m1.sum", { methods: { sum: { argument: { n: Schema.Number }, result: Schema.Number } } })
const sum = Actor.implement(Sum)({
  methods: {
    sum: Method.implement(Sum.methods.sum)({
      state: Schema.Number,
      calls: {
        // a handled call: it hears its callee's elements, and emits its own to me
        ticks: Call.one(Call.handled(Ticks, {
          emit: Schema.Number,
          on: { received: ({ element, emit }) => [emit(element * 10)] }
        }))
      },
      on: {
        start: ({ argument, request }) => ({ state: 0, do: [request.ticks({ n: argument.n })] }),
        emitted: { ticks: ({ state, element }) => ({ state: state + element }) },
        response: { ticks: ({ state, succeed }) => [succeed(state)] }
      }
    })
  }
})

// triggers name their call, as requests do (decision 380): the slot's definition, the one the run time registered, is
// what is sent, so a slot typed as a union sends the member it holds
const Fa = Fn.define("m5.a", { argument: { s: Schema.String }, result: Schema.Number })
const Fb = Fn.define("m5.b", { argument: { s: Schema.String }, result: Schema.Number })
const heard: string[] = []
const fa = Fn.implement(Fa)(({ s }) => Effect.sync(() => (heard.push(`a:${s}`), 1)))
const fb = Fn.implement(Fb)(({ s }) => Effect.sync(() => (heard.push(`b:${s}`), 2)))
const Tally = Actor.define("m5.tally", { methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
const pick = (first: boolean) => (first ? Fa : Fb) as Fn.Definition<Fn.SignatureOf<typeof Fa> | Fn.SignatureOf<typeof Fb>>
const Kick = Actor.define("m5.kick", { methods: { go: {} } })
const kick = Actor.implement(Kick)({
  calls: { one: Call.one(pick(false)), add: Call.one(Tally.methods.add) },
  methods: { go: ({ trigger, succeed }) =>
    [trigger.one({ s: "x" }), trigger.add({ by: 5 }, Actor.idFor(Tally)()), succeed()] }
})

// an actor whose start throws is refused at creation (decision 212); TestRuntime says so of its id, not a TypeError
const Fragile = Actor.define("m6.fragile", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const fragile = Actor.implement(Fragile)({
  state: Schema.Number,
  on: { start: ({ argument }) => { if (argument.n < 0) throw new Error("negative"); return { state: argument.n } } },
  methods: { get: ({ succeed }) => [succeed(1)] }
})

// Checked at compile time (these lines must not compile):
const Sized = Actor.define("m1.sized", { methods: { checkout: { argument: { order: Order }, result: Schema.Number } } })
export const noState = () => Method.implement(Sized.methods.checkout)({
  // @ts-expect-error a machine without a state answers outputs, not a state
  on: { start: () => ({ state: 1 }) }
})
export const startRequired = () => Method.implement(Shop.methods.checkout)(
  // @ts-expect-error with a state whose values exclude null, on.start gives the first one
  { state: Schema.Number, on: {} }
)
export const collide = () => Actor.implement(Desk)(
  // @ts-expect-error a mode and a call may not share a name
  { calls: { reviewing: Call.one(Review) }, modes: { reviewing: Review }, methods: { submit: () => [], status: ({ succeed }) => [succeed("")] } }
)
export const noSuchCall = () => Method.implement(Shop.methods.checkout)({
  calls: { charge: Call.one(Charge) },
  on: {
    // @ts-expect-error a response handler names a call
    response: { charg: () => [] },
    start: ({ argument, request }) => [request.charge({ order: argument.order })]
  }
})
export const noSuchRequest = () => Method.implement(Shop.methods.checkout)({
  calls: { charge: Call.one(Charge) },
  // @ts-expect-error a request names a declared call
  on: { start: ({ argument, request }) => [request.ship({ order: argument.order })] }
})
export const responseIsExit = () => Method.implement(Sized.methods.checkout)({
  calls: { charge: Call.one(Charge) },
  on: {
    start: ({ argument, request }) => [request.charge({ order: argument.order })],
    // @ts-expect-error a response is an Exit: its value is read once it is narrowed to a success
    response: { charge: ({ response, succeed }) => [succeed(response.value ? 1 : 0)] }
  }
})

// a trigger by definition is gone: two definitions of one union type passed for each other (decision 380)
export const byDefinition = () => Actor.implement(Kick)({
  calls: { one: Call.one(pick(true)) },
  // @ts-expect-error trigger names a call: `trigger.one(...)`
  methods: { go: ({ trigger, succeed }) => [trigger(pick(false))({ s: "x" }), succeed()] }
})
export const noSuchTrigger = () => Actor.implement(Kick)({
  calls: { one: Call.one(Fa) },
  // @ts-expect-error a trigger names a declared call
  methods: { go: ({ trigger, succeed }) => [trigger.two({ s: "x" }), succeed()] }
})
export const triggerNeedsTo = () => Actor.implement(Kick)({
  calls: { add: Call.one(Tally.methods.add) },
  // @ts-expect-error a trigger to a method names its actor
  methods: { go: ({ trigger, succeed }) => [trigger.add({ by: 1 }), succeed()] }
})

const app = Layer.mergeAll(ShemProvider.host(shop), ShemProvider.host(desk), ShemProvider.host(echo), ShemProvider.host(sum),
  ShemProvider.host(kick), ShemProvider.host(tally))
  .pipe(Layer.provideMerge(Layer.mergeAll(charge, ship, review, ticks, fa, fb)), Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  yield* Actor.client(Shop)().checkout({ order: { id: "o1" } })
  assert.equal(declines, -1)                                         // declined twice, then paid
  ok("M1 the deck's checkout: calls, requests by call, responses as Exits, a state built by on.start")
  const d = Actor.client(Desk)()
  assert.equal(yield* d.status(), "idle:")
  yield* d.submit({ doc: "good" })
  yield* Effect.sleep("50 millis")
  assert.equal(yield* d.status(), "none:yes,42")
  ok("M2 modes: a Schema, a call and a Mode.make; enter, on.response.<mode>, the context's mode")
  const e = Actor.client(Echo)({ greeting: "x" })
  assert.equal(yield* e.twice({ word: "ab" }), "ab ab")
  assert.equal(yield* e.hello(), "hi")
  ok("M3 a machine sees its argument beside its state")
  assert.equal(yield* Actor.client(Sum)().sum({ n: 3 }), 60)
  ok("M4 a handled call: received from its callee, emitted to me")
  yield* Actor.client(Kick)().go()
  yield* Effect.sleep("100 millis")
  assert.deepEqual(heard, ["b:x"])                                   // the member the slot holds, registered and run
  assert.equal(yield* Actor.client(Tally)().total(), 5)
  ok("M5 triggers by call: a slot typed as a union sends the member it holds; a method's names its actor")
  const rt = new TestRuntime().register(fragile)
  const bad = Actor.idFor(Fragile)({ n: -1 })
  const h = rt.invoke(bad, Fragile.methods.get, undefined)
  rt.run()
  assert.deepEqual(rt.inbox, [`${h.id} interrupted`])                // refused: the call ends interrupted
  assert.throws(() => rt.state(bad), /no actor m6\.fragile\/.* is running here \(never created, or its creation was refused\)/)
  ok("M6 an actor whose start throws is refused at creation; TestRuntime says so of its id")
})

// M7. A request under a `Call.many` key that holds one, in the same turn or a later one, replaces it, and the replaced
// request is heard: its `response` runs, interrupted, so the machine never waits for an answer that cannot come. (It
// went unheard, and a machine counting its answers hung forever: the audit of decision 380; decision 385.)
const Len = Fn.define("m7.len", { argument: { s: Schema.String }, result: Schema.Number })
const len = Fn.implement(Len)(({ s }) => Effect.succeed(s.length))
const Twice = Actor.define("m7.twice", { methods: { go: { result: Schema.String } } })
const twice = Actor.implement(Twice)({
  methods: {
    go: Method.implement(Twice.methods.go)({
      state: Schema.Array(Schema.String), calls: { m: Call.many(Len) },
      on: {
        start: ({ request }) => ({ state: [], do: [request.m({ s: "abc" }, { key: "k" }), request.m({ s: "de" }, { key: "k" })] }),
        response: { m: ({ state, key, response, succeed }) => {
          const heard = [...state, `${key}:${Exit.isSuccess(response) ? response.value : "interrupted"}`]
          return heard.length === 2 ? { state: heard, do: [succeed(heard.join(" "))] } : { state: heard }
        } }
      }
    })
  }
})
const m7 = Effect.gen(function* () {
  const memory = yield* Effect.timeout(Actor.client(Twice)().go(), "5 seconds")
  assert.equal(memory, "k:interrupted k:2")
  const rt = new TestRuntime().register(twice).provide(Len, ({ s }) => ({ ok: true, result: s.length }))
  const h = rt.invoke(Actor.idFor(Twice)(), Twice.methods.go, undefined)
  for (let i = 0; i < 10; i++) rt.run()
  assert.deepEqual(rt.inbox, [`${h.id} = "k:interrupted k:2"`])
  ok("M7 a replaced request is heard, interrupted: two requests under one key end, not hang (memory and TestRuntime)")
}).pipe(Effect.provide(ShemProvider.host(twice).pipe(Layer.provideMerge(len), Layer.provideMerge(ShemProvider.memory))))
Effect.runPromise(program.pipe(Effect.provide(app), Effect.andThen(m7))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
