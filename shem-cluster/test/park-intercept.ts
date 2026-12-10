// On Effect Cluster, as on Shem's own providers: a one-turn method's `park()` (decision 348), and server-side actor
// interception built on it (decision 349): code/shem/test/park.ts and intercept-server.ts.
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Fiber, Layer, Schema, Option } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, Fn, ShemProvider, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const log: Array<string> = []

const Desk = Actor.define("desk-pc", {
  methods: {
    quote: { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") },
    wait: { result: Schema.String },
    open: { result: Schema.Number },
    waiting: { result: Schema.Number },
    heard: { result: Schema.Array(Schema.String) }
  }
})
const desk = Actor.implement(Desk)({
  state: Schema.Array(Schema.String), methods: {
    quote: ({ argument, succeed, fail }) => argument.item === "tea" ? [succeed(3)] : [fail("unknown item")],
    wait: ({ park }) => [park()],
    open: ({ serving, succeedFor, succeed }) => [...Object.values(serving.wait).map((h) => succeedFor(h, "opened")), succeed(Object.keys(serving.wait).length)],
    waiting: ({ serving, succeed }) => [succeed(Object.keys(serving.wait).length)],
    heard: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }), ended: { wait: ({ state, outcome }) => ({ state: [...state, Exit.isSuccess(outcome) ? "ok" : Exit.hasInterrupts(outcome) ? "interrupted" : "failed"] }) } }
})
const Caller = Actor.define("desk-pc-caller", { methods: { ask: { argument: { item: Schema.String }, result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: {
    ask: Method.implement(Caller.methods.ask)({
      calls: { q: Call.one(Desk.methods.quote) },
      on: {
        start: ({ argument: state, request }) => [request.q(state, Actor.idFor(Desk)())],
        response: { q: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? `price ${response.value}` : `refused ${String(Option.getOrThrow(Exit.findErrorOption(response)))}`)] }
      }
    })
  }
})
const Check = Actor.before(Desk, "quote", "desk-pc.quote.check")
const Show = Actor.after(Desk, "quote", "desk-pc.quote.show")
const check = Fn.implement(Check)(({ item }) => Effect.andThen(Effect.sync(() => { log.push(`before ${item}`) }), item.trim() === "secret" ? Effect.fail("unknown item" as const) : Effect.succeed({ item: item.trim() })))
const show = Fn.implement(Show)((o) => Effect.andThen(Effect.sync(() => { log.push("after") }), o.ok ? Effect.succeed(o.result * 10) : Effect.succeed(0)))
const guarded = Actor.intercept(Desk, { quote: { before: Check, after: Show } })(desk)

const until = <A>(probe: Effect.Effect<A, unknown, any>, done: (a: A) => boolean) => Effect.gen(function* () {
  for (let i = 0; i < 300; i++) { const a = yield* probe; if (done(a)) return a; yield* Effect.sleep("10 millis") }
  return yield* probe
})
const program = Effect.gen(function* () {
  const d = Actor.client(Desk)()
  // P. park: open past its turn, ended by a later turn; its caller's interruption heard by on.ended
  const f = yield* Effect.forkChild(d.wait())
  yield* until(d.waiting(), (n) => n === 1)
  assert.equal(yield* d.open(), 1)
  assert.equal(yield* Fiber.join(f), "opened")
  const g = yield* Effect.forkChild(d.wait())
  yield* until(d.waiting(), (n) => n === 1)
  yield* Fiber.interrupt(g)
  yield* until(d.heard(), (h) => h.length === 1)
  assert.deepEqual(yield* d.heard(), ["interrupted"])
  ok("PC1 Effect Cluster: a parked invocation stays open, ends by a later turn, and its caller's interruption is heard")
  // X. server-side interception: before, after, and a request from inside a turn
  log.length = 0
  assert.equal(yield* d.quote({ item: " tea" }), 30)
  const refused = yield* Effect.exit(d.quote({ item: "secret" }))
  assert.equal(Exit.isFailure(refused) && String(Cause.squash(refused.cause)), "unknown item")
  assert.equal(yield* Actor.client(Caller)().ask({ item: "tea " }), "price 30")
  assert.deepEqual(log, ["before  tea", "after", "before secret", "before tea ", "after"])
  ok("PC2 Effect Cluster: server-side interception runs before and after, a request from inside a turn included")
})

const app = ShemProvider.host(guarded, caller).pipe(Layer.provideMerge(Layer.mergeAll(check, show)))
const onCluster = app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))
Effect.runPromise(program.pipe(Effect.provide(onCluster)) as Effect.Effect<void>).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
