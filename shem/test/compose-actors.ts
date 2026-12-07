// Actors' methods composed as functions (decision 337): Actor.fn sees a
// method as a function whose argument carries the actor, and Actor.provide
// implements a function by a method. The laws are checked by comparing each
// call with the same call made through the actor's client, on success, on
// error and on interruption, and by the state each leaves behind.
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Counter = Actor.define("counter", {
  make: { name: Schema.String },
  methods: {
    add: { argument: { n: Schema.Number }, result: Schema.Number, error: Schema.Literal("too big") },
    get: { result: Schema.Number },
    hang: {}
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number, init: () => 0,
  methods: {
    add: ({ state, argument, succeed, fail }) => argument.n > 100 ? [fail("too big")] : { state: state + argument.n, do: [succeed(state + argument.n)] },
    get: ({ state, succeed }) => [succeed(state)],
    hang: Child.invocation(Counter.methods.hang, { on: { start: () => [] } })
  }
})
const a = Actor.upsert(Counter)({ name: "a" })
const b = Actor.upsert(Counter)({ name: "b" })

const Add = Actor.fn(Counter, "add")
const Get = Actor.fn(Counter, "get")
const Hang = Actor.fn(Counter, "hang")
// a method composes with functions: a fixed actor, by mapInput; two actors at once, by zip
const AddToA = Fn.mapInput(Add, Schema.Number, (n) => ({ to: a, argument: { n } }), { name: "add-to-a" })
const GetA = Fn.mapInput(Get, Schema.Void, () => ({ to: a, argument: undefined }), { name: "get-a" })
const GetB = Fn.mapInput(Get, Schema.Void, () => ({ to: b, argument: undefined }), { name: "get-b" })
const Both = Fn.zip(GetA, GetB)

// functions served by the method, with a fixed actor and with one chosen by the argument
const Deposit = Fn.define("deposit", { argument: { n: Schema.Number }, result: Schema.Number, error: Schema.Literals(["too big", "closed"]) })
const Routed = Fn.define("routed", { argument: { n: Schema.Number, who: Schema.Literals(["a", "b"]) }, result: Schema.Number, error: Schema.Literal("too big") })
const deposit = Actor.provide(Deposit, Counter, "add", a)
const routed = Actor.provide(Routed, Counter, "add", (x) => (x.who === "a" ? a : b))

const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.matchCause(call, {
  onSuccess: (result) => ({ result }) as const,
  onFailure: (cause) => Cause.hasInterrupts(cause) && !Cause.hasFails(cause) ? "interrupted" as const : ({ error: Cause.squash(cause) }) as const
})
/** Run a call, interrupt it once it has started, and report how it ended. */
const interrupted = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.gen(function* () {
  const fiber = yield* Effect.forkChild(call)
  yield* Effect.sleep("20 millis")
  yield* Fiber.interrupt(fiber)
  const exit = yield* Fiber.await(fiber)
  return Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) && !Cause.hasFails(exit.cause)
})

const program = Effect.gen(function* () {
  const ca = yield* Actor.attach(Counter)(a)
  const cb = yield* Actor.attach(Counter)(b)
  const add = yield* Fn.client(Add)

  // C1. Actor.fn is the method: same answers as the client's, on success and on error, at the actor named.
  assert.equal(Add.name, "counter.add")
  assert.deepEqual(yield* outcome(add({ to: a, argument: { n: 2 } })), { result: 2 })
  assert.deepEqual(yield* outcome(ca.add({ n: 3 })), { result: 5 })
  assert.deepEqual(yield* outcome(add({ to: a, argument: { n: 101 } })), yield* outcome(ca.add({ n: 101 })))
  assert.deepEqual(yield* outcome(add({ to: b, argument: { n: 7 } })), { result: 7 })
  assert.equal(yield* ca.get(), 5)
  assert.equal(yield* cb.get(), 7)
  ok("C1 Actor.fn behaves as the actor's client: same results, errors and state, at the actor named")

  // C2. An interruption reaches the method, through either.
  const hang = yield* Fn.client(Hang)
  assert.equal(yield* interrupted(hang({ to: a, argument: undefined })), true)
  assert.equal(yield* interrupted(ca.hang()), true)
  ok("C2 interrupting a call of Actor.fn interrupts it, as through the client")

  // C3. A method composes with functions: a fixed actor by mapInput, two actors by zip.
  const addToA = yield* Fn.client(AddToA)
  assert.equal(yield* addToA(10), 15)
  assert.deepEqual(yield* outcome(addToA(500)), { error: "too big" })
  assert.deepEqual(yield* (yield* Fn.client(Both))(), [15, 7])
  assert.equal(Both.name, "zip(get-a,get-b)")
  ok("C3 Actor.fn composes with Fn operators: mapInput fixes the actor, zip asks two")

  // C4. Actor.provide: a call of the function is the call of the method, at a fixed actor or a routed one.
  assert.deepEqual(yield* outcome((yield* Fn.client(Deposit))({ n: 1 })), { result: 16 })
  assert.deepEqual(yield* outcome((yield* Fn.client(Deposit))({ n: 1000 })), yield* outcome(ca.add({ n: 1000 })))
  const r = yield* Fn.client(Routed)
  assert.equal(yield* r({ n: 1, who: "b" }), 8)
  assert.equal(yield* r({ n: 1, who: "a" }), 17)
  assert.equal(yield* cb.get(), 8)
  ok("C4 Actor.provide serves a function by a method: same outcomes, at the actor the argument routes to")

  // C5. What the types cannot see is refused when the operator is called.
  const Feed = Actor.define("feed", { methods: { feed: { yields: Schema.Number } } })
  assert.throws(() => (Actor.fn as any)(Feed, "feed"), /streams/)
  assert.throws(() => (Actor.fn as any)(Counter, "nope"), /has no method nope/)
  assert.throws(() => (Actor.fn as any)(Deposit, "add"), /not an actor's definition/)
  assert.throws(() => (Actor.fn as any)(Counter, "__proto__"), /has no method/)
  assert.throws(() => (Actor.provide as any)(Deposit, Counter, "add", 3), /actor's id/)
  ok("C5 a streaming or missing method, or a non-actor, is refused when called")
})

const env = Fn.implement(Both)().pipe(
  Layer.provideMerge(Layer.mergeAll(Fn.implement(AddToA)(), Fn.implement(GetA)(), Fn.implement(GetB)(), deposit, routed)),
  Layer.provideMerge(Layer.mergeAll(Fn.implement(Add)(), Fn.implement(Get)(), Fn.implement(Hang)())),
  Layer.provideMerge(ShemProvider.host(counter)),
  Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// C6 (type-only): the types of a method as a function, and what they refuse.
export const typeOnly = () => {
  const Feed = Actor.define("feed", { methods: { feed: { yields: Schema.Number } } })
  // @ts-expect-error a streaming method is not a function
  Actor.fn(Feed, "feed")
  // @ts-expect-error no such method
  Actor.fn(Counter, "nope")
  // the function's type: the actor and the argument in, the method's result and error out
  const c: Effect.Effect<number, "too big", unknown> = Effect.flatMap(Fn.client(Add), (f) => f({ to: a, argument: { n: 1 } }))
  // @ts-expect-error the argument carries the actor
  Effect.flatMap(Fn.client(Add), (f) => f({ n: 1 }))
  // @ts-expect-error the method's implementation needs the actor and a provider
  Effect.runPromise(Fn.client(Add).pipe(Effect.provide(Fn.implement(Add)())))
  const Narrow = Fn.define("narrow", { argument: { n: Schema.Number }, result: Schema.Number, error: Schema.Never })
  // @ts-expect-error the method's error ("too big") is not one the function may answer
  Actor.provide(Narrow, Counter, "add", a)
  const Wide = Fn.define("wide", { argument: Schema.String, result: Schema.Number, error: Schema.Literal("too big") })
  // @ts-expect-error the function's argument is not one the method takes
  Actor.provide(Wide, Counter, "add", a)
  const Text = Fn.define("text", { argument: { n: Schema.Number }, result: Schema.String, error: Schema.Literal("too big") })
  // @ts-expect-error the method's result is not the function's
  Actor.provide(Text, Counter, "add", a)
  const Other = Actor.define("other", { methods: { add: { argument: { n: Schema.Number }, result: Schema.Number } } })
  // @ts-expect-error the id names another actor
  Actor.provide(Deposit, Counter, "add", Actor.upsert(Other)())
  // a provided function needs the actor and a provider
  const l: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof Deposit>>, never, ShemProvider.ShemProvider | Actor.AvailableOf<typeof Counter>> = deposit
  return [c, l]
}
