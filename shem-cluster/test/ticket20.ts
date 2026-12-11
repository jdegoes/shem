/**
 * Ticket 20, Cluster's part: interrupting an attached receipt interrupts its invocation, and the invocation's record
 * (its `ShemCall`) keeps that end, so every later `Invocation.attach` of the receipt ends interrupted at once, as on
 * memory and SQLite (code/shem/test/receipt-interrupt.ts). Before the fix the actor answered no end to the caller that
 * ended it, the record never got one, and a later attach polled for ever. Directly, with two attachments at once, and
 * over `Http.handler` and `Http.provider` on the cluster's provider. Each "process" is a provider over Effect's
 * in-process `Sharding`. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Call, Fn, Http, Invocation, Method, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const seen = { started: 0, interrupted: 0 }
const Wait = Fn.define("t20cwait", { result: Schema.Number })
const wait = Fn.implement(Wait)(() => Effect.onInterrupt(Effect.andThen(Effect.sync(() => { seen.started++ }), Effect.never), () => Effect.sync(() => { seen.interrupted++ })))
const Desk = Actor.define("t20cdesk", {
  methods: { hold: { result: Schema.Number }, sum: { receives: Schema.Number, result: Schema.Number } }
})
const desk = Actor.implement(Desk)({
  methods: {
    hold: Method.implement(Desk.methods.hold)({
      calls: { wait: Call.one(Wait) },
      on: { start: ({ request }) => [request.wait()], response: { wait: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    }),
    sum: Method.implement(Desk.methods.sum)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    })
  }
})

type Receipt = { readonly actor: { readonly actor: string; readonly key: string }; readonly method: string; readonly handle: string }
const attached = (receipt: Receipt): Effect.Effect<unknown, unknown, ShemProvider.ShemProvider> =>
  Effect.flatMap(Invocation.attach(Desk)(receipt as never) as Effect.Effect<unknown, never, ShemProvider.ShemProvider>,
    (call) => Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runDrain(call as never) as Effect.Effect<unknown, unknown>)
const attachThenInterrupt = (receipt: Receipt, ms = 500) => Effect.gen(function* () {
  const fiber = yield* Effect.forkChild(attached(receipt))
  yield* Effect.sleep(ms)
  yield* Fiber.interrupt(fiber)
})
/** A later attach's end, which must come at once (within ten seconds, polls and all; it used to wait for ever). */
const reattached = (receipt: Receipt): Effect.Effect<Exit.Exit<unknown, unknown>, never, ShemProvider.ShemProvider> =>
  Effect.timeoutOrElse(Effect.exit(attached(receipt)), { duration: "10 seconds", orElse: () => Effect.die(new Error("the re-attach waited (ticket 20)")) })
const interrupted = (exit: Exit.Exit<unknown, unknown>, what: string) => assert.ok(Exit.isFailure(exit) && Exit.hasInterrupts(exit), `${what}: ${String(exit)}`)

const inCluster = <A>(body: (ctx: Context.Context<never>) => Effect.Effect<A, unknown, any>): Effect.Effect<A, unknown> => Effect.scoped(Effect.gen(function* () {
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const ctx = (yield* Layer.build((ShemProvider.host(desk) as Layer.Layer<never, never, any>).pipe(Layer.provideMerge(wait as never), Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(Logger.layer([]))) as never)) as Context.Context<never>
  return yield* (body(ctx) as Effect.Effect<A, unknown>)
})) as Effect.Effect<A, unknown>

const t1 = inCluster((ctx) => Effect.provide(Effect.gen(function* () {
  seen.started = 0; seen.interrupted = 0
  const d = Actor.client(Desk)()
  const held = yield* d.hold.submit()
  yield* attachThenInterrupt(held)
  interrupted(yield* reattached(held), "a re-attach after an interrupted attach")
  interrupted(yield* reattached(held), "and again")
  for (let i = 0; i < 200 && seen.interrupted === 0; i++) yield* Effect.sleep(10)
  assert.deepEqual(seen, { started: 1, interrupted: 1 }, "the invocation was interrupted, its function call with it")
  const summing = yield* d.sum.submit()
  yield* attachThenInterrupt(summing)
  interrupted(yield* reattached(summing), "a receiving method's re-attach")
  // two attachments at once: interrupting one ends the other interrupted
  const r = yield* d.hold.submit()
  const other = yield* Effect.forkChild(reattached(r))
  yield* attachThenInterrupt(r)
  interrupted(yield* Fiber.join(other), "the other attachment")
}), ctx))

const t2 = inCluster((ctx) => Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(Desk), ctx)
  const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  const receipt = yield* Effect.provide(Effect.gen(function* () {
    const held = yield* Actor.client(Desk)().hold.submit()
    yield* attachThenInterrupt(held)
    interrupted(yield* reattached(held), "a re-attach through Http.provider")
    return held
  }), client)
  const r = yield* Effect.promise(() => handle(new Request(`http://x/t20cdesk/arg%3A/hold/receipts/${encodeURIComponent(receipt.handle)}`, { method: "POST" })))
  assert.equal(r.status, 409, "a re-attach by hand answers 409 at once")
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ticket 20 (Cluster): an attach interrupted interrupts the invocation; every later attach ends interrupted at once (a receiving method too; two attachments)", t1)
  yield* check("ticket 20 (Cluster): over Http.handler and Http.provider, a re-attach after an interrupted attach ends interrupted (409)", t2)
}))
process.exit(failed ? 1 : 0)
