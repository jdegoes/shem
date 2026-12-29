// The guide's examples (src/shem/README.md), compiled and run, so the guide
// stays true: definitions, a one-turn method, a streaming invocation, a
// multi-turn invocation holding its argument, clients, Channels without
// casts, function Layers merged into the environment, a loop harness.
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Harness, Method, Model, ShemProvider } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("guide")

const ok = (name: string) => console.log(`ok - ${name}`)

const Price = Fn.define("price", {
  description: "Price an item",
  argument: { item: Schema.String },
  result: Schema.Number,
  error: Schema.Literal("unknown item")
})
const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number } },
    watch: { emits: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    watch: Method.implement(Counter.methods.watch)({
      on: { start: ({ emit, succeed }) => [emit(1), emit(2), succeed()] }
    })
  }
})
const price = Fn.implement(Price)(({ item }) =>
  item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const))

const Shop = Actor.define("shop", {
  methods: { buy: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") } }
})
const shop = Actor.implement(Shop)({
  methods: {
    buy: Method.implement(Shop.methods.buy)({
      calls: { price: Call.one(Price), add: Call.one(Counter.methods.add) },
      on: {
        start: ({ argument, request }) => [request.price({ item: argument.item })],
        response: {
          price: ({ argument, response, request, fail }) => {
            const counter = Actor.idFor(Counter)({ start: 0 })
            if (Exit.isSuccess(response))
              return [request.add({ by: response.value }, counter)]
            const error = Exit.findErrorOption(response)
            return Option.isSome(error) ? [fail(error.value)]
              : [request.price({ item: argument.item })]   // interrupted: retry
          },
          add: ({ succeed }) => [succeed(1)]
        }
      }
    })
  }
})

// Checked at compile time (these lines must not compile):
const OtherPrice = Fn.define("price", { argument: { item: Schema.Number }, result: Schema.Number })
// @ts-expect-error evidence for one definition named "price" is not evidence for another
export const wrongPrice: Effect.Effect<unknown> = Effect.provide(Fn.client(OtherPrice), price)
export const unawaited = Method.implement(Shop.methods.buy)({
  // @ts-expect-error a trigger names a call declared under calls, so the actor's requirements include it
  on: { start: ({ argument, trigger }) => [trigger.price({ item: argument.item })] }
})

const Count = Fn.define("count", { emits: Schema.Number })
// (never called: `Fn.implement` also refuses it when called, decision 210)
// @ts-expect-error a policy applies to functions that answer one value, not to streams
export const timedCount = () => Fn.implement(Count)(() => Ch.fromIterable([1, 2]), { timeout: "1 second" })
// a harness's tool names are unique: a method tool may not take a function's name (a need no Layer
// provides, so hosting such a harness does not run)
export const clash = () => {
  const hosted = ShemProvider.host(Harness.loop({ tools: [Price, Actor.tool(Counter.methods.next, { name: "price" })] }))
  // @ts-expect-error a harness's tool names are unique: a method tool may not take a function's name
  const runs: Layer.Layer<never, never, ShemProvider.ShemProvider | Fn.Available<"model.step", any> | Fn.Available<"price", any>> = hosted
  return runs
}
// @ts-expect-error a misspelled key in a definition names itself: '"reslt" is not a key here'
export const Misspelt = Fn.define("misspelt", { argument: { item: Schema.String }, reslt: Schema.Number })
export const misspelled = () => Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    watch: Method.implement(Counter.methods.watch)({ on: { start: ({ succeed }) => [succeed()] } }),
    // @ts-expect-error a method key that names no method of the definition
    nxt: ({ succeed }: { succeed: (n: number) => unknown }) => [succeed(1)]
  }
})

// (how many slow steps have started: G4 interrupts once one has, not after a fixed 20 ms, which a loaded machine outran,
// the interruption coming before the prompt and the prompt then waiting its hour)
let slowSteps = 0
const model = Model.scripted((a) => {
  // a model may answer as an Effect: here, one that takes an hour
  if (a.messages.some((m) => m.role === "user" && m.text === "Think slowly.")) return Effect.as(Effect.andThen(Effect.sync(() => { slowSteps++ }), Effect.sleep("1 hour")), { text: "Done." })
  const answered = a.messages.some((m) => m.role === "tool")
  return answered ? { text: "Tea costs 3." } : { text: "", calls: [{ id: "c1", name: "price", params: { item: "tea" } }] }
})
// Streaming functions (the guide's "Streaming and receiving functions")
const Upto = Fn.define("upto", { argument: { to: Schema.Number }, emits: Schema.Number })
const upto = Fn.implement(Upto)(({ to }) => Ch.fromIterable(Array.from({ length: to }, (_, i) => i + 1)))
const Sum = Fn.define("sum", { receives: Schema.Number, result: Schema.Number })
// a caller sends no end of input: the callee decides when it has heard enough (here, a 0)
const sum = Fn.implement(Sum)(() => Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))

const env = Layer.mergeAll(
  ShemProvider.host(counter),
  ShemProvider.host(shop),
  ShemProvider.host(Harness.loop({ tools: [Price] })).pipe(Layer.provide(model))
).pipe(Layer.provideMerge(Layer.mergeAll(price, upto, sum)), Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  const c = Actor.client(Counter)({ start: 0 })
  assert.equal(yield* c.next(), 1)
  assert.deepEqual(Array.from(yield* Ch.runCollect(c.watch())), [1, 2])
  const p = Fn.client(Price)
  assert.equal(yield* p({ item: "tea" }), 3)
  assert.equal(yield* Effect.flip(p({ item: "gold" })), "unknown item")
  ok("G1 definitions, implementations, clients; Channels run without casts")

  const s = Actor.client(Shop)()
  assert.equal(yield* s.buy({ item: "tea" }), 1)
  assert.equal(yield* Effect.flip(s.buy({ item: "gold" })), "unknown item")
  assert.equal(yield* c.next(), 5)                                 // 1 + 3 added + 1
  ok("G2 a multi-turn invocation holds its argument; outcomes narrow")

  const h = yield* Actor.create(Harness.Harness)({ instructions: "Answer.", workspace: null })
  const reply = yield* Ch.runDrain(h.prompt({ text: "What does tea cost?" }))
  assert.deepEqual([reply.text, reply.steps], ["Tea costs 3.", 2])
  const events = Array.from(yield* Ch.runCollect((yield* Actor.create(Harness.Harness)({ instructions: "Answer.", workspace: null })).prompt({ text: "What does tea cost?" })))
  assert.deepEqual(events.find((e) => e.type === "result"), { type: "result", id: "c1", name: "price", failed: false, result: 3 })
  ok("G3 a loop harness calls a Shem function as a tool; its result event carries what the tool answered")

  const slow = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "Think slowly." })))
  for (const until = Date.now() + 10_000; slowSteps === 0;) {
    assert.ok(Date.now() < until, "the slow step did not start in 10 s"); yield* Effect.sleep(10)
  }
  yield* h.interrupt()
  const exit = yield* Fiber.await(slow)
  assert.ok(Exit.hasInterrupts(exit))
  ok("G4 interrupt interrupts a prompt; its caller sees an interruption")

  const IdJson = Schema.fromJsonString(Actor.idSchema(Harness.Harness))
  const saved = Schema.encodeSync(IdJson)(Actor.idOf(h))
  const h2 = Actor.fromId(Harness.Harness)(Schema.decodeSync(IdJson)(saved))
  assert.equal((yield* h2.history()).length, 4)
  ok("G5 an actor id saved as JSON and given back to fromId")

  const counted = Fn.client(Upto)
  assert.deepEqual(Array.from(yield* Ch.runCollect(counted({ to: 3 }))), [1, 2, 3])
  const total = Fn.client(Sum)
  assert.equal(yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), total())), 3)
  ok("G6 a function that emits, and one that receives until it has heard enough")
})

// G7: the guide's and the website's examples of park() and server-side interception (decisions 348, 349), as written there
const Approver = Actor.define("approver-g7", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })
const approver = Actor.implement(Approver)({
  state: Schema.Record(Schema.String, Schema.String), on: { start: () => ({ state: {} }) },
  methods: {
    approve: ({ state, argument, caller, park }) =>
      ({ state: { ...state, [caller.id]: argument.what }, do: [park()] }),
    decide: ({ serving, argument, succeedFor }) =>
      Object.values(serving.approve).map((h) => succeedFor(h, argument.yes)) } })
const GDesk = Actor.define("desk-g7", { methods: {
  quote: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") } } })
const gdesk = Actor.implement(GDesk)({ methods: { quote: ({ succeed }) => [succeed(3)] } })
const Check = Actor.before(GDesk, "quote", "desk-g7.quote.check")
const Show = Actor.after(GDesk, "quote", "desk-g7.quote.show")
const guarded = Actor.intercept(GDesk, { quote: { before: Check, after: Show } })(gdesk)
const app7 = ShemProvider.host(guarded).pipe(Layer.provideMerge(Layer.mergeAll(
  Fn.implement(Check)(({ item }) => item === "secret"
    ? Effect.fail("unknown item" as const)
    : Effect.succeed({ item: item.trim() })),
  Fn.implement(Show)((o) => Effect.succeed(o.ok ? o.result : 0)))))
const g7 = Effect.gen(function* () {
  const a = Actor.client(Approver)()
  const waiting = yield* Effect.forkChild(a.approve({ what: "deploy" }))
  yield* Effect.sleep("50 millis")
  yield* a.decide({ yes: true })
  assert.equal(yield* Fiber.join(waiting), true)
  const d = Actor.client(GDesk)()
  assert.equal(yield* d.quote({ item: " tea" }), 3)
  assert.equal(yield* Effect.flip(d.quote({ item: "secret" })), "unknown item")
  ok("G7 the docs' park() and server-side interception examples run as written")
}).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(approver), app7).pipe(Layer.provideMerge(ShemProvider.memory))))
Effect.runPromise(Effect.andThen(program.pipe(Effect.provide(env)), g7)).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
