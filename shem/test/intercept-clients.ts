// Client-side interception (decision 347): Fn.intercept and Actor.intercept /
// interceptAll applied to a client give a client. The laws: the identity
// interceptor changes nothing; two interceptors compose into one; intercept
// agrees with interceptAll on its methods and leaves the rest alone; the
// server-side form (on an implementation) is unchanged.
import assert from "node:assert/strict"
import { Cause, Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const seen: Array<string> = []

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") })
const price = Fn.implement(Price)(({ item }) => item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const))

const Counter = Actor.define("counter-i", {
  methods: { add: { argument: { n: Schema.Number }, result: Schema.Number }, get: { result: Schema.Number }, fail: { error: Schema.Literal("no") } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number, methods: {
    add: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }),
    get: ({ state, succeed }) => [succeed(state)],
    fail: ({ fail }) => [fail("no")]
  },
  on: { start: () => ({ state: 0 }) }
})

const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.matchCause(call, {
  onSuccess: (result) => ({ result }) as const,
  onFailure: (cause) => ({ error: Cause.squash(cause) }) as const
})

const program = Effect.gen(function* () {
  // I1. A function's client, intercepted: the interceptor sees each call, may change the argument or the answer.
  const p = Fn.client(Price)
  const logged = Fn.intercept(Price, (argument, next) => Effect.tap(next, (n) => Effect.sync(() => seen.push(`${argument.item}=${n}`))))(p)
  assert.equal(yield* logged({ item: "tea" }), 3)
  assert.deepEqual(seen, ["tea=3"])
  const renamed = Fn.intercept(p, (_argument, _next, call) => call({ item: "tea" }))
  assert.equal(yield* renamed({ item: "anything" }), 3)
  assert.equal(renamed.schemas, p.schemas)
  ok("I1 Fn.intercept on a client gives a client: the interceptor sees each call and may change it")

  // I2. Laws: identity, and composition.
  const id = Fn.intercept(p, (_a, next) => next)
  for (const item of ["tea", "milk"]) assert.deepEqual(yield* outcome(id({ item })), yield* outcome(p({ item })))
  type Requirement = Fn.AvailableOf<Fn.SignatureOf<typeof Price>>
  const plus1 = (_a: unknown, next: Effect.Effect<number, "unknown item", Requirement>) => Effect.map(next, (n) => n + 1)
  const times2 = (_a: unknown, next: Effect.Effect<number, "unknown item", Requirement>) => Effect.map(next, (n) => n * 2)
  const twice = Fn.intercept(Fn.intercept(p, plus1), times2)
  const once = Fn.intercept(p, (a, next) => times2(a, plus1(a, next)))
  for (const item of ["tea", "milk"]) assert.deepEqual(yield* outcome(twice({ item })), yield* outcome(once({ item })))
  ok("I2 the identity interceptor changes nothing; two interceptors compose into one")

  // I3. A composite intercepted; trigger runs the intercepted call.
  const shown = Fn.intercept(Fn.map(p, Schema.String, (n) => `$${n}`), (_a, next) => Effect.map(next, (s) => `${s}!`))
  assert.equal(yield* shown({ item: "tea" }), "$3!")
  seen.length = 0
  yield* logged.trigger({ item: "tea" })
  for (let i = 0; i < 50 && seen.length === 0; i++) yield* Effect.sleep("5 millis")
  assert.deepEqual(seen, ["tea=3"])
  ok("I3 a composite is intercepted like any client; trigger runs the intercepted call")

  // I4. An actor's client, intercepted method by method, and every message.
  const c = Actor.client(Counter)()
  const doubled = Actor.intercept(Counter, { add: (argument, _next, call) => call({ n: argument.n * 2 }) })(c)
  assert.equal(yield* doubled.add({ n: 1 }), 2)
  assert.equal(yield* doubled.get(), 2)                       // not intercepted: passes through
  assert.deepEqual(Actor.idOf(doubled as never), Actor.idOf(c))
  const tags: Array<string> = []
  const all = Actor.interceptAll(Counter, (message, next) => { tags.push(message._tag); return next })(c)
  yield* all.add({ n: 1 }); yield* all.get(); yield* outcome(all.fail())
  assert.deepEqual(tags, ["add", "get", "fail"])
  ok("I4 Actor.intercept intercepts the methods it names, Actor.interceptAll every message; the id is kept")

  // I5. Laws for actors: identity; intercept agrees with interceptAll on its method and leaves the rest alone.
  const idA = Actor.interceptAll(Counter, (_m, next) => next)(c)
  assert.deepEqual(yield* outcome(idA.fail()), yield* outcome(c.fail()))
  const byRecord = Actor.intercept(Counter, { get: (_a, next) => Effect.map(next, (n) => -n) })(c)
  const bySum = Actor.interceptAll(Counter, (message, next) => message._tag === "get" ? Effect.map(next as Effect.Effect<number>, (n) => -n) as never : next)(c)
  assert.deepEqual(yield* outcome(byRecord.get()), yield* outcome(bySum.get()))
  assert.deepEqual(yield* outcome(byRecord.fail()), yield* outcome(bySum.fail()))
  ok("I5 the identity changes nothing; intercept agrees with interceptAll on its methods and leaves the rest")

  // I6. What the types cannot see is refused when called.
  assert.throws(() => (Actor.intercept as any)(Counter, { nope: (_a: unknown, n: unknown) => n }), /has no method nope/)
  assert.throws(() => (Actor.intercept(Counter, { get: (_a: unknown, n: unknown) => n } as never) as any)(counter), /an around intercepts a client; an implementation is intercepted by \{ before, after \}/)
  assert.throws(() => (Fn.intercept(Price, (_a, n) => n) as any)(42), /give an implementation \(a Layer\) or a client/)
  ok("I6 an unknown method, an around given an implementation, and a target that is neither Layer nor client are refused")
})

// I7: the server-side form, on an implementation, still applies.
const serverSide = Fn.intercept(Price, (_a, next) => Effect.map(next, (n) => n * 10))(price)
const checkServerSide = Effect.gen(function* () {
  assert.equal(yield* Fn.client(Price)({ item: "tea" }), 30)
  ok("I7 Fn.intercept on an implementation's Layer is server-side: every caller sees it")
}).pipe(Effect.provide(serverSide.pipe(Layer.provideMerge(ShemProvider.memory))))

const env = Layer.mergeAll(price, ShemProvider.host(counter)).pipe(Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(Effect.andThen(program.pipe(Effect.provide(env)), checkServerSide)).catch((e) => { console.error(e); process.exit(1) })

// I8 (type-only)
export const typeOnly = () => {
  const p = Fn.client(Price)
  // an intercepted client keeps the client's type
  const i: Effect.Effect<number, "unknown item", Fn.AvailableOf<Fn.SignatureOf<typeof Price>>> = Fn.intercept(p, (_a, next) => next)({ item: "x" })
  // @ts-expect-error the interceptor answers the call's type
  Fn.intercept(p, () => Effect.succeed("text"))
  // @ts-expect-error no such method
  Actor.intercept(Counter, { nope: (_a: unknown, next: never) => next })
  const c = Actor.intercept(Counter, {})(Actor.client(Counter)())
  // @ts-expect-error an intercepted actor call has no submit
  c.add.submit
  return i
}
