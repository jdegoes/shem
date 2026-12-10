// Idempotency keys: ambient on calls (withIdempotencyKey), read by
// implementations (IdempotencyKey), and derived deterministically for the
// requests an actor makes while handling an invocation.
import assert from "node:assert/strict"
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, Idempotency, ShemProvider, Call, Method } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Charge = Fn.define("charge", { argument: { cents: Schema.Number }, result: Schema.String })
const seen: string[] = []
const charge = Fn.implement(Charge)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => { seen.push(k ?? "none"); return k ?? "none" }))

const Shop = Actor.define("shop", { make: { id: Schema.String }, methods: { pay: { result: Schema.Array(Schema.String) } } })
const shop = Actor.implement(Shop)({
  methods: {
    pay: Method.implement(Shop.methods.pay)({
      state: Schema.Array(Schema.String),
      calls: { first: Call.one(Charge), second: Call.one(Charge) },
      on: {
        start: ({ argument, request }) => { const state = (() => [])(); return { state, do: [request.first({ cents: 100 }), request.second({ cents: 200 })] } },
        response: {
          first: ({ state, response, succeed }) => (Exit.isSuccess(response) ? (state.length === 1 ? [succeed([...state, response.value])] : { state: [...state, response.value] }) : undefined),
          second: ({ state, response, succeed }) => (Exit.isSuccess(response) ? (state.length === 1 ? [succeed([...state, response.value])] : { state: [...state, response.value] }) : undefined)
        }
      }
    })
  }
})
const env = ShemProvider.host(shop).pipe(Layer.provideMerge(charge), Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  // I1. A function sees the caller's key, or a fresh one.
  const c = Fn.client(Charge)
  assert.equal(yield* c({ cents: 1 }).pipe(Idempotency.withIdempotencyKey("k-1")), "k-1")
  const a = yield* c({ cents: 1 }), b = yield* c({ cents: 1 })
  assert.ok(a !== b && a !== "none")
  ok("I1 a function invocation carries the caller's key, or a fresh one")

  // I2. An actor's requests get keys derived from its invocation's key, distinct per request.
  const s1 = Actor.client(Shop)({ id: "s1" })
  const keys1 = yield* s1.pay().pipe(Idempotency.withIdempotencyKey("order-7"))
  assert.equal(new Set(keys1).size, 2)
  assert.ok(!keys1.includes("order-7"))

  // I3. Deterministic: the same invocation key, on a fresh actor, derives the same keys
  //     (a replay of the same log derives the same keys); another key derives others.
  const s2 = Actor.client(Shop)({ id: "s2" })
  assert.deepEqual([...(yield* s2.pay().pipe(Idempotency.withIdempotencyKey("order-7")))].sort(), [...keys1].sort())
  const s3 = Actor.client(Shop)({ id: "s3" })
  const keys3 = yield* s3.pay().pipe(Idempotency.withIdempotencyKey("order-8"))
  assert.equal(keys3.filter((k) => keys1.includes(k)).length, 0)
  assert.equal(Idempotency.derive("a", 1, 2), Idempotency.derive("a", 1, 2))
  assert.notEqual(Idempotency.derive("a", 1, 2), Idempotency.derive("a", 2, 1))
  ok("I2-I3 requests get distinct keys derived from the invocation's key, deterministically")
})
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })
