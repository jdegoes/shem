// Unions of actors (decisions 332, 338 and 346): Actor.taggedUnion
// joins actors' clients; each call `a.m` is part a's `m`, at the actor its
// client names. The laws are checked by comparing each union call with the
// same call through the part's own client: outcome and state left.
import assert from "node:assert/strict"
import { Cause, Effect, Layer, Schema } from "effect"
import { Actor, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Till = Actor.define("till", {
  make: { name: Schema.String },
  methods: { pay: { argument: { amount: Schema.Number }, result: Schema.Number, error: Schema.Literal("refused") }, total: { result: Schema.Number } }
})
const till = Actor.implement(Till)({
  state: Schema.Number, methods: {
    pay: ({ state, argument, succeed, fail }) => argument.amount > 100 ? [fail("refused")] : { state: state + argument.amount, do: [succeed(state + argument.amount)] },
    total: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const Stock = Actor.define("stock", {
  make: { name: Schema.String },
  methods: { take: { argument: Schema.String, result: Schema.Number, error: Schema.Literal("none") } }
})
const stock = Actor.implement(Stock)({
  state: Schema.Number, methods: { take: ({ state, succeed, fail }) => state === 0 ? [fail("none")] : { state: state - 1, do: [succeed(state - 1)] } },
  on: { start: () => ({ state: 2 }) }
})
const Log = Actor.define("log", { make: { name: Schema.String }, methods: { note: { argument: Schema.String, result: Schema.Number } } })
const log = Actor.implement(Log)({
  state: Schema.Array(Schema.String), methods: { note: ({ state, argument, succeed }) => ({ state: [...state, argument], do: [succeed(state.length + 1)] }) },
  on: { start: () => ({ state: [] }) }
})

const parts = (n: string) => ({ till: Actor.client(Till)({ name: n }), stock: Actor.client(Stock)({ name: n }) })

const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.matchCause(call, {
  onSuccess: (result) => ({ result }) as const,
  onFailure: (cause) => Cause.hasInterrupts(cause) && !Cause.hasFails(cause) ? "interrupted" as const : ({ error: Cause.squash(cause) }) as const
})

const program = Effect.gen(function* () {
  // C1. Routing: the union's `a.m` is part a's `m`: same outcomes, same state.
  const d = parts("one")
  const desk = Actor.taggedUnion(d)
  const t = Actor.fromId(Till)(Actor.idOf(d.till))
  const s = Actor.client(Stock)({ name: "one" })
  assert.deepEqual(Object.keys(desk).sort(), ["stock.take", "till.pay", "till.total"])
  assert.deepEqual(yield* outcome(desk["till.pay"]({ amount: 3 })), { result: 3 })
  assert.deepEqual(yield* outcome(t.pay({ amount: 4 })), { result: 7 })
  assert.deepEqual(yield* outcome(desk["till.pay"]({ amount: 500 })), yield* outcome(t.pay({ amount: 500 })))
  assert.equal(yield* desk["till.total"](), yield* t.total())
  assert.deepEqual(yield* outcome(desk["stock.take"]("tea")), { result: 1 })
  assert.deepEqual(yield* outcome(s.take("tea")), { result: 0 })
  assert.deepEqual(yield* outcome(desk["stock.take"]("tea")), { error: "none" })
  yield* desk["till.pay"].trigger({ amount: 1 })                     // the part's call, trigger included
  assert.equal(typeof desk["till.pay"].triggerAt, "function")
  ok("C1 a union routes a.m to part a: same outcomes and state as the part's client")

  // C2. Each part stays itself: another union of the same actor sees the same state; cases gives the parts back.
  const again = Actor.taggedUnion({ t: Actor.fromId(Till)(Actor.idOf(d.till)) })
  assert.equal(yield* again["t.total"](), yield* t.total())
  assert.equal(Actor.cases(desk).till, d.till)
  assert.deepEqual(Object.keys(Actor.cases(desk)), ["till", "stock"])
  ok("C2 a union is its parts: cases gives them back, and parts keep their own identity and state")

  // C3. Associativity up to renaming: ((till, stock), log) behaves as (till, stock, log), tag for tag.
  const nested = Actor.taggedUnion({ desk: Actor.taggedUnion(parts("two")), log: Actor.client(Log)({ name: "two" }) })
  const flat = Actor.taggedUnion({ ...parts("three"), log: Actor.client(Log)({ name: "three" }) })
  assert.deepEqual(Object.keys(nested).map((k) => k.replace(/^desk\./, "")).sort(), Object.keys(flat).sort())
  for (const [tag, arg] of [["till.pay", { amount: 5 }], ["till.pay", { amount: 900 }], ["till.total", undefined], ["stock.take", "x"], ["stock.take", "x"], ["stock.take", "x"], ["log.note", "hi"]] as const) {
    const n = (nested as unknown as Record<string, (a: unknown) => Effect.Effect<unknown, unknown>>)[tag.startsWith("log.") ? tag : `desk.${tag}`]!
    const f = (flat as unknown as Record<string, (a: unknown) => Effect.Effect<unknown, unknown>>)[tag]!
    assert.deepEqual(yield* outcome(n(arg)), yield* outcome(f(arg)), tag)
  }
  ok("C3 nesting is associative up to renaming tags")

  // C4. The unit: no parts, no calls.
  assert.deepEqual(Object.keys(Actor.taggedUnion({})), [])
  ok("C4 the empty union is the unit: no calls")

  // C5. A union's call is a client's call, so it composes like one; Actor.fn makes a part's method a function.
  const payFn = Actor.fn(Till, "pay")
  const before = yield* desk["till.total"]()
  assert.deepEqual(yield* outcome(payFn({ to: Actor.idOf(d.till), argument: { amount: 2 } })), { result: before + 2 })
  assert.equal(yield* desk["till.total"](), before + 2)
  ok("C5 Actor.fn reaches the same actor as the union's part")

  // C6. What the types cannot see is refused when called.
  assert.throws(() => (Actor.taggedUnion as any)({ "a.b": d.till }), /may not be empty or hold/)
  assert.throws(() => (Actor.taggedUnion as any)({ "": d.till }), /may not be empty or hold/)
  assert.throws(() => (Actor.taggedUnion as any)({ a: Till }), /not an actor's client \(make its client/)
  assert.throws(() => (Actor.cases as any)(d.till), /not a union of actors/)
  ok("C6 a bad key, a definition given for a client, and cases of a plain client are refused")
})

const env = ShemProvider.host(till, stock, log).pipe(
  Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// C7 (type-only): a union's calls, and refusals.
export const typeOnly = () => Effect.gen(function* () {
  const desk = Actor.taggedUnion(parts("t"))
  const n: number = yield* desk["till.total"]()
  // @ts-expect-error no such method
  desk["till.nope"]
  // @ts-expect-error the argument is the part's
  desk["stock.take"](3)
  // @ts-expect-error a part's key may not hold "."
  Actor.taggedUnion({ "a.b": Actor.client(Till)({ name: "x" }) })
  // a union's calls need their part's
  const r: Effect.Effect<number, "refused", ShemProvider.ShemProvider | Actor.AvailableOf<typeof Till>> = desk["till.pay"]({ amount: 1 })
  return [n, r]
})
