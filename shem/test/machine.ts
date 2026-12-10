// The machine layer (decision 373): calls, modes, responses as Exits, arguments remembered beside a state, requests by
// call, triggers, and the type errors its names give.
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, Mode, ShemProvider, TestRuntime } from "../src/shem/index.js"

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
const Ticks = Fn.define("m1.ticks", { argument: { n: Schema.Number }, yields: Schema.Number })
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

const app = Layer.mergeAll(ShemProvider.host(shop), ShemProvider.host(desk), ShemProvider.host(echo), ShemProvider.host(sum))
  .pipe(Layer.provideMerge(Layer.mergeAll(charge, ship, review, ticks)), Layer.provideMerge(ShemProvider.memory))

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
})
void TestRuntime
Effect.runPromise(program.pipe(Effect.provide(app))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
