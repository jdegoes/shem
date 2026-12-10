// Actors' methods composed as functions (decisions 337 and 340): Actor.fn sees
// a method as a function's client whose argument carries the actor; composed
// and given a definition (Fn.implement(F)(client)), it implements a function by a
// method. The laws are checked by comparing each
// call with the same call made through the actor's client, on success, on
// error and on interruption, and by the state each leaves behind.
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Method } from "../src/shem/index.js"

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
  state: Schema.Number, methods: {
    add: ({ state, argument, succeed, fail }) => argument.n > 100 ? [fail("too big")] : { state: state + argument.n, do: [succeed(state + argument.n)] },
    get: ({ state, succeed }) => [succeed(state)],
    hang: Method.implement(Counter.methods.hang)({ on: { start: () => [] } })
  },
  on: { start: () => ({ state: 0 }) }
})
const a = Actor.idFor(Counter)({ name: "a" })
const b = Actor.idFor(Counter)({ name: "b" })

const add = Actor.fn(Counter, "add")
const get = Actor.fn(Counter, "get")
const hang = Actor.fn(Counter, "hang")
// a method composes with functions: a fixed actor, by mapInput; two actors at once, by zip
const addToA = Fn.mapInput(add, Schema.Number, (n) => ({ to: a, argument: { n } }))
const getA = Fn.mapInput(get, Schema.Void, () => ({ to: a, argument: undefined }))
const getB = Fn.mapInput(get, Schema.Void, () => ({ to: b, argument: undefined }))
const both = Fn.zip(getA, getB)

// functions implemented by the method, with Fn.implement: with a fixed actor, and with one chosen by the argument
const Deposit = Fn.define("deposit", { argument: { n: Schema.Number }, result: Schema.Number, error: Schema.Literals(["too big", "closed"]) })
const Routed = Fn.define("routed", { argument: { n: Schema.Number, who: Schema.Literals(["a", "b"]) }, result: Schema.Number, error: Schema.Literal("too big") })
const deposit = Fn.implement(Deposit)(Fn.mapInput(add, Schema.Struct({ n: Schema.Number }), (x) => ({ to: a, argument: x })))
const routed = Fn.implement(Routed)(Fn.mapInput(add, Schema.Struct({ n: Schema.Number, who: Schema.Literals(["a", "b"]) }), (x) => ({ to: x.who === "a" ? a : b, argument: { n: x.n } })))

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
  const ca = Actor.fromId(Counter)(a)
  const cb = Actor.fromId(Counter)(b)

  // C1. Actor.fn is the method: same answers as the client's, on success and on error, at the actor named.
  assert.equal(add.description, undefined)
  assert.deepEqual(yield* outcome(add({ to: a, argument: { n: 2 } })), { result: 2 })
  assert.deepEqual(yield* outcome(ca.add({ n: 3 })), { result: 5 })
  assert.deepEqual(yield* outcome(add({ to: a, argument: { n: 101 } })), yield* outcome(ca.add({ n: 101 })))
  assert.deepEqual(yield* outcome(add({ to: b, argument: { n: 7 } })), { result: 7 })
  assert.equal(yield* ca.get(), 5)
  assert.equal(yield* cb.get(), 7)
  ok("C1 Actor.fn behaves as the actor's client: same results, errors and state, at the actor named")

  // C2. An interruption reaches the method, through either.
  assert.equal(yield* interrupted(hang({ to: a, argument: undefined })), true)
  assert.equal(yield* interrupted(ca.hang()), true)
  ok("C2 interrupting a call of Actor.fn interrupts it, as through the client")

  // C3. A method composes with functions: a fixed actor by mapInput, two actors by zip.
  assert.equal(yield* addToA(10), 15)
  assert.deepEqual(yield* outcome(addToA(500)), { error: "too big" })
  assert.deepEqual(yield* both(), [15, 7])
  ok("C3 Actor.fn composes with Fn operators: mapInput fixes the actor, zip asks two")

  // C4. Implementing a definition with it: a call of the function is the call of the method, at a fixed actor or a routed one.
  assert.deepEqual(yield* outcome(Fn.client(Deposit)({ n: 1 })), { result: 16 })
  assert.deepEqual(yield* outcome(Fn.client(Deposit)({ n: 1000 })), yield* outcome(ca.add({ n: 1000 })))
  const r = Fn.client(Routed)
  assert.equal(yield* r({ n: 1, who: "b" }), 8)
  assert.equal(yield* r({ n: 1, who: "a" }), 17)
  assert.equal(yield* cb.get(), 8)
  ok("C4 Fn.implement(F)(a method's client) implements a function by a method: same outcomes, at the actor routed to")

  // C5. What the types cannot see is refused when the operator is called.
  const Feed = Actor.define("feed", { methods: { feed: { yields: Schema.Number } } })
  assert.throws(() => (Actor.fn as any)(Feed, "feed"), /streams/)
  assert.throws(() => (Actor.fn as any)(Counter, "nope"), /has no method nope/)
  assert.throws(() => (Actor.fn as any)(Deposit, "add"), /not an actor's definition/)
  assert.throws(() => (Actor.fn as any)(Counter, "__proto__"), /has no method/)
  ok("C5 a streaming or missing method, or a non-actor, is refused when called")
})

const env = Layer.mergeAll(deposit, routed).pipe(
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
  // the client's type: the actor and the argument in, the method's result and error out
  const c: Effect.Effect<number, "too big", ShemProvider.ShemProvider | Actor.AvailableOf<typeof Counter>> = add({ to: a, argument: { n: 1 } })
  // @ts-expect-error the argument carries the actor
  add({ n: 1 })
  // @ts-expect-error the method's calls need the actor and a provider
  Effect.runPromise(add({ to: a, argument: { n: 1 } }))
  const Narrow = Fn.define("narrow", { argument: { n: Schema.Number }, result: Schema.Number, error: Schema.Never })
  // @ts-expect-error the method's error ("too big") is not one the function may answer
  Fn.implement(Narrow)(Fn.mapInput(add, Schema.Struct({ n: Schema.Number }), (x) => ({ to: a, argument: x })))
  const Text = Fn.define("text", { argument: { n: Schema.Number }, result: Schema.String, error: Schema.Literal("too big") })
  // @ts-expect-error the method's result is not the function's
  Fn.implement(Text)(Fn.mapInput(add, Schema.Struct({ n: Schema.Number }), (x) => ({ to: a, argument: x })))
  const Other = Actor.define("other", { methods: { add: { argument: { n: Schema.Number }, result: Schema.Number } } })
  // @ts-expect-error the id names another actor
  add({ to: Actor.idFor(Other)(), argument: { n: 1 } })
  // a function implemented by a client needs the actor and a provider
  const l: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof Deposit>>, never, ShemProvider.ShemProvider | Actor.AvailableOf<typeof Counter>> = deposit
  return [c, l]
}
