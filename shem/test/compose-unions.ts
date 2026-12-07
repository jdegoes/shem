// Virtual unions of actors (decisions 332 and 338): Actor.taggedUnion is its
// parts, routed. Its id is the record of its parts' ids; each method `a.m`
// is part a's `m`. The laws are checked by comparing each union call with
// the same call through the part's own client: outcome and state left.
import assert from "node:assert/strict"
import { Cause, Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Till = Actor.define("till", {
  make: { name: Schema.String },
  methods: { pay: { argument: { amount: Schema.Number }, result: Schema.Number, error: Schema.Literal("refused") }, total: { result: Schema.Number } }
})
const till = Actor.implement(Till)({
  state: Schema.Number, init: () => 0,
  methods: {
    pay: ({ state, argument, succeed, fail }) => argument.amount > 100 ? [fail("refused")] : { state: state + argument.amount, do: [succeed(state + argument.amount)] },
    total: ({ state, succeed }) => [succeed(state)]
  }
})
const Stock = Actor.define("stock", {
  make: { name: Schema.String },
  methods: { take: { argument: Schema.String, result: Schema.Number, error: Schema.Literal("none") } }
})
const stock = Actor.implement(Stock)({
  state: Schema.Number, init: () => 2,
  methods: { take: ({ state, succeed, fail }) => state === 0 ? [fail("none")] : { state: state - 1, do: [succeed(state - 1)] } }
})
const Log = Actor.define("log", { make: { name: Schema.String }, methods: { note: { argument: Schema.String, result: Schema.Number } } })
const log = Actor.implement(Log)({
  state: Schema.Array(Schema.String), init: () => [],
  methods: { note: ({ state, argument, succeed }) => ({ state: [...state, argument], do: [succeed(state.length + 1)] }) }
})

const Desk = Actor.taggedUnion({ till: Till, stock: Stock }, { name: "desk" })
const Nested = Actor.taggedUnion({ desk: Desk, log: Log }, { name: "nested" })      // ((till, stock), log)
const Flat = Actor.taggedUnion({ till: Till, stock: Stock, log: Log }, { name: "flat" })
const None = Actor.taggedUnion({}, { name: "none" })
const Pay = Actor.fn(Desk, "till.pay")

const ids = (n: string) => ({ till: Actor.upsert(Till)({ name: n }), stock: Actor.upsert(Stock)({ name: n }) })
const logId = (n: string) => Actor.upsert(Log)({ name: n })

const outcome = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.matchCause(call, {
  onSuccess: (result) => ({ result }) as const,
  onFailure: (cause) => Cause.hasInterrupts(cause) && !Cause.hasFails(cause) ? "interrupted" as const : ({ error: Cause.squash(cause) }) as const
})

const program = Effect.gen(function* () {
  // C1. Routing: the union's `a.m` is part a's `m`, at ids.a: same outcomes, same state.
  const d = ids("one")
  const desk = yield* Actor.attach(Desk)(d)
  const t = yield* Actor.attach(Till)(d.till)
  const s = yield* Actor.attach(Stock)(d.stock)
  assert.deepEqual(Object.keys(Desk.methods).sort(), ["stock.take", "till.pay", "till.total"])
  assert.deepEqual(yield* outcome(desk["till.pay"]({ amount: 3 })), { result: 3 })
  assert.deepEqual(yield* outcome(t.pay({ amount: 4 })), { result: 7 })
  assert.deepEqual(yield* outcome(desk["till.pay"]({ amount: 500 })), yield* outcome(t.pay({ amount: 500 })))
  assert.equal(yield* desk["till.total"](), yield* t.total())
  assert.deepEqual(yield* outcome(desk["stock.take"]("tea")), { result: 1 })
  assert.deepEqual(yield* outcome(s.take("tea")), { result: 0 })
  assert.deepEqual(yield* outcome(desk["stock.take"]("tea")), { error: "none" })
  yield* desk["till.pay"].trigger({ amount: 1 })                     // the part's call, trigger included
  assert.equal(typeof desk["till.pay"].schedule, "function")
  ok("C1 a union routes a.m to part a at ids.a: same outcomes and state as the part's client")

  // C2. Each part stays itself: another union of the same parts at the same ids sees the same state.
  const again = yield* Actor.attach(Actor.taggedUnion({ t: Till }, { name: "again" }))({ t: d.till })
  assert.equal(yield* again["t.total"](), yield* t.total())
  assert.deepEqual(Actor.cases(Desk), { till: Till, stock: Stock })
  assert.equal(Actor.cases(Desk).till, Till)
  ok("C2 a union is its parts: cases gives them back, and parts keep their own identity and state")

  // C3. Associativity up to renaming: ((till, stock), log) behaves as (till, stock, log), tag for tag.
  const nested = yield* Actor.attach(Nested)({ desk: ids("two"), log: logId("two") })
  const flat = yield* Actor.attach(Flat)({ ...ids("three"), log: logId("three") })
  assert.deepEqual(Object.keys(Nested.methods).map((k) => k.replace(/^desk\./, "")).sort(), Object.keys(Flat.methods).sort())
  for (const [tag, arg] of [["till.pay", { amount: 5 }], ["till.pay", { amount: 900 }], ["till.total", undefined], ["stock.take", "x"], ["stock.take", "x"], ["stock.take", "x"], ["log.note", "hi"]] as const) {
    const n = (nested as Record<string, (a: unknown) => Effect.Effect<unknown, unknown>>)[tag.startsWith("log.") ? tag : `desk.${tag}`]!
    const f = (flat as Record<string, (a: unknown) => Effect.Effect<unknown, unknown>>)[tag]!
    assert.deepEqual(yield* outcome(n(arg)), yield* outcome(f(arg)), tag)
  }
  ok("C3 nesting is associative up to renaming tags and re-nesting ids")

  // C4. The unit: no parts, no methods; a union of one part is that part, renamed.
  assert.deepEqual(Object.keys(None.methods), [])
  assert.deepEqual(Object.keys(yield* Actor.attach(None)({})), [])
  ok("C4 the empty union is the unit: no methods, an empty client")

  // C5. A union's method is a function (Actor.fn), whose `to` is the union's ids.
  assert.equal(Pay.name, "desk.till.pay")
  const pay = yield* Fn.client(Pay)
  const e = ids("four")
  assert.deepEqual(yield* outcome(pay({ to: e, argument: { amount: 2 } })), { result: 2 })
  assert.equal(yield* (yield* Actor.attach(Till)(e.till)).total(), 2)
  const decoded = Schema.decodeUnknownSync(Actor.idSchema(Desk))(JSON.parse(JSON.stringify(e)))
  assert.deepEqual(decoded, { till: { actor: "till", key: e.till.key }, stock: { actor: "stock", key: e.stock.key } })
  ok("C5 Actor.fn takes a union's method, its argument carrying the union's ids; idSchema is the record of the parts'")

  // C6. What the types cannot see is refused when called.
  assert.throws(() => (Actor.taggedUnion as any)({ "a.b": Till }, { name: "x" }), /may not be empty or hold/)
  assert.throws(() => (Actor.taggedUnion as any)({ "": Till }, { name: "x" }), /may not be empty or hold/)
  assert.throws(() => (Actor.taggedUnion as any)({ a: Pay }, { name: "x" }), /not an actor's definition or a union/)
  assert.throws(() => (Actor.taggedUnion as any)({ a: Till }), /give the union a \{ name \}/)
  assert.throws(() => (Actor.cases as any)(Till), /not a union of actors/)
  const missing = yield* Effect.exit((Actor.attach(Desk) as any)({ till: d.till }) as Effect.Effect<unknown>)
  assert.ok(missing._tag === "Failure" && /no id for part stock/.test(String(Cause.squash(missing.cause))))
  ok("C6 a bad key, a non-actor part, a missing name or a missing id is refused")
})

const env = Fn.implement(Pay)().pipe(
  Layer.provideMerge(ShemProvider.host(till, stock, log)),
  Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })

// C7 (type-only): a union's client, ids and refusals.
export const typeOnly = () => Effect.gen(function* () {
  const desk = yield* Actor.attach(Desk)(ids("t"))
  const n: number = yield* desk["till.total"]()
  const r: Effect.Effect<number, "refused"> = desk["till.pay"]({ amount: 1 })
  // @ts-expect-error no such method
  desk["till.nope"]
  // @ts-expect-error the argument is the part's
  desk["stock.take"](3)
  // @ts-expect-error every part needs its id
  Actor.attach(Desk)({ till: Actor.upsert(Till)({ name: "t" }) })
  // @ts-expect-error a part's id names that part's actor
  Actor.attach(Desk)({ till: Actor.upsert(Stock)({ name: "t" }), stock: Actor.upsert(Stock)({ name: "t" }) })
  // @ts-expect-error a part's key may not hold "."
  Actor.taggedUnion({ "a.b": Till }, { name: "x" })
  // @ts-expect-error a union is virtual: there is nothing of its own to host
  ShemProvider.host(Desk)
  // a union's needs are its parts'
  const needs: Effect.Effect<unknown, never, ShemProvider.ShemProvider | Actor.AvailableOf<typeof Till> | Actor.AvailableOf<typeof Stock>> = Actor.attach(Desk)(ids("t"))
  return [n, r, needs]
})
