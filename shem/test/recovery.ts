// Recovery and receipts. A process submits an invocation (getting a
// receipt), the actor requests a function, and the process dies before the
// function answers. A new provider over the same store hosts the actor
// again: it re-executes the function (at least once, with the same
// idempotency key), the invocation completes, and the receipt re-attaches
// to its outcome. Also: a streaming invocation's elements replay on attach.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Schema, Exit } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Idempotency, Invocation, ShemProvider, Call, Method } from "../src/shem/index.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("recovery")

const ok = (name: string) => console.log(`ok - ${name}`)

const Charge = Fn.define("charge", { argument: { cents: Schema.Number }, result: Schema.String })
const Order = Actor.define("order", {
  make: { id: Schema.String },
  methods: {
    place: { argument: { cents: Schema.Number }, result: Schema.String },
    progress: { emits: Schema.Number, result: Schema.String }
  }
})
const order = Actor.implement(Order)({
  methods: {
    place: Method.implement(Order.methods.place)({
      state: Schema.Number,
      calls: { charge: Call.one(Charge) },
      on: {
        start: ({ argument, request }) => ({ state: argument.cents, do: [request.charge({ cents: argument.cents })] }),
        response: { charge: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `paid ${response.value}` : "failed")] }
      }
    }),
    progress: Method.implement(Order.methods.progress)({
      on: { start: ({ emit, succeed }) => [emit(1), emit(2), emit(3), succeed("shipped")] }
    })
  }
})

/** The charge function: the first execution never answers (the process dies
 *  first); a re-execution answers. It records each execution's key. */
const executions: string[] = []
const charge = Fn.implement(Charge)(({ cents }) => Effect.gen(function* () {
  const key = (yield* Effect.service(Idempotency.IdempotencyKey)) ?? "none"
  executions.push(key)
  if (executions.length === 1) return yield* Effect.never
  return `${cents} cents`
}))
const boot = (store: Layer.Layer<ShemProvider.Store>) =>
  ShemProvider.host(order).pipe(Layer.provideMerge(charge), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
const shared = <A>(l: Layer.Layer<A>) => Effect.map(Layer.build(l), (ctx) => Layer.succeedContext(ctx))

const scenario = (label: string, store: Layer.Layer<ShemProvider.Store>) => Effect.gen(function* () {
  executions.length = 0
  // Process 1: submit, and die while the charge is in flight.
  const receipt = yield* Effect.gen(function* () {
    const o = Actor.client(Order)({ id: "o-1" })
    const r = yield* o.place.submit({ cents: 500 })
    for (let i = 0; i < 100 && executions.length === 0; i++) yield* Effect.sleep(2)
    return Schema.encodeSync(Invocation.receiptSchema(Order.methods.place))(r)   // a receipt is data
  }).pipe(Effect.provide(boot(store)))
  assert.equal(executions.length, 1)

  // Process 2: host the order actor again; its pending work resumes.
  yield* Effect.gen(function* () {
    const r = Schema.decodeUnknownSync(Invocation.receiptSchema(Order.methods.place))(receipt)
    const call = yield* Invocation.attach(Order)(r)
    assert.equal(yield* call, "paid 500 cents")
    assert.equal(executions.length, 2)
    assert.equal(executions[0], executions[1])     // re-executed with the same idempotency key

    // A streaming invocation: submitted, then re-attached; elements replay.
    const o = Actor.client(Order)({ id: "o-2" })
    const p = yield* o.progress.submit()
    const seen: number[] = []
    const result = yield* (Ch.runForEach((yield* Invocation.attach(Order)(p)) as never, (n: number) => Effect.sync(() => { seen.push(n) })) as Effect.Effect<string>)
    assert.deepEqual([seen, result], [[1, 2, 3], "shipped"])
  }).pipe(Effect.provide(boot(store)))
  ok(`${label}: a crash mid-request is recovered (function re-executed, same key); receipts re-attach`)
})

// R3. A request from one actor to another that was lost (the process died
// with it undelivered: here, the callee is not hosted yet) is resent when
// the caller's type resumes, with the same key, even if the callee's type
// is hosted after it.
const Ledger = Actor.define("ledger", { methods: { record: { argument: { cents: Schema.Number }, result: Schema.Number } } })
const ledger = Actor.implement(Ledger)({
  state: Schema.Number,
  methods: { record: ({ state, argument, succeed }) => ({ state: state + argument.cents, do: [succeed(state + argument.cents)] }) },
  on: { start: () => ({ state: 0 }) }
})
const Till = Actor.define("till", { methods: { sell: { argument: { cents: Schema.Number }, result: Schema.Number } } })
const till = Actor.implement(Till)({
  methods: {
    sell: Method.implement(Till.methods.sell)({
      calls: { record: Call.one(Ledger.methods.record) },
      on: {
        start: ({ argument: state, request }) => [request.record({ cents: state.cents }, Actor.idFor(Ledger)())],
        response: { record: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
const lostRequest = Effect.scoped(Effect.gen(function* () {
  const store = yield* shared(ShemProvider.memoryStore)
  const receipt = yield* Effect.gen(function* () {
    const t = Actor.client(Till)()
    return Schema.encodeSync(Invocation.receiptSchema(Till.methods.sell))(yield* t.sell.submit({ cents: 5 }))
  // only the till is hosted (its need for the ledger is waived here, to lose the request)
  }).pipe(Effect.provide(ShemProvider.host(till).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store)) as unknown as Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"till", typeof Till>>))
  // the callee's type is hosted after the caller's resumes
  yield* Effect.gen(function* () {
    const call = yield* Invocation.attach(Till)(Schema.decodeUnknownSync(Invocation.receiptSchema(Till.methods.sell))(receipt))
    assert.equal(yield* call, 5)
    assert.equal(yield* Actor.client(Ledger)().record({ cents: 0 }), 5)   // recorded once
  }).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(till), ShemProvider.host(ledger)).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))))
  ok("R3 a lost request between actors is resent on recovery, and runs once")
}))

const program = Effect.scoped(Effect.gen(function* () {
  yield* scenario("R1 memory store", yield* shared(ShemProvider.memoryStore))
  yield* scenario("R2 SQLite store", ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-")), "shem.db")))
  yield* lostRequest
}))
Effect.runPromise(program).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
