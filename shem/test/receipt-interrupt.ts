/**
 * Ticket 20: interrupting an attached receipt interrupts its invocation (as the guide says: interrupting a call
 * interrupts its invocation, and a re-attached caller that goes away interrupts it), so the invocation ends
 * interrupted and its record keeps that end: every later `Invocation.attach` of the receipt ends interrupted at once.
 * Before the fix the actor answered no end to the caller that ended it, the record never got one, and a later attach
 * waited for ever. On memory, on SQLite (across a restart too), with two attachments at once, and over
 * `Http.handler` and `Http.provider`. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Http, Invocation, Method, ShemProvider } from "../src/shem/index.js"
import type { Receipt } from "../src/shem/internal/launch.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "30 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

/** A function that never answers on its own: how many times it started, and how many were interrupted. */
const seen = { started: 0, interrupted: 0 }
const Wait = Fn.define("t20wait", { result: Schema.Number })
const wait = Fn.implement(Wait)(() => Effect.onInterrupt(Effect.andThen(Effect.sync(() => { seen.started++ }), Effect.never), () => Effect.sync(() => { seen.interrupted++ })))

const Desk = Actor.define("t20desk", {
  methods: {
    // (waits on the function: it never ends on its own)
    hold: { result: Schema.Number },
    // (the sum once 0 comes: it never ends unless sent 0)
    sum: { receives: Schema.Number, result: Schema.Number }
  }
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

/** The receipt's call, attached and run to its end. */
const attached = (receipt: Receipt<any>): Effect.Effect<unknown, unknown, ShemProvider.ShemProvider> =>
  Effect.flatMap(Invocation.attach(Desk)(receipt as never) as Effect.Effect<unknown, never, ShemProvider.ShemProvider>,
    (call) => Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runDrain(call as never) as Effect.Effect<unknown, unknown>)
/** The receipt's call, attached, run until `ms` have passed, then interrupted. */
const attachThenInterrupt = (receipt: Receipt<any>, ms = 100) => Effect.gen(function* () {
  const fiber = yield* Effect.forkChild(attached(receipt))
  yield* Effect.sleep(ms)
  yield* Fiber.interrupt(fiber)
})
/** A later attach: its end, which must come at once (within five seconds; it used to wait for ever). */
const reattached = (receipt: Receipt<any>): Effect.Effect<Exit.Exit<unknown, unknown>, never, ShemProvider.ShemProvider> =>
  Effect.timeoutOrElse(Effect.exit(attached(receipt)), {
    duration: "5 seconds", orElse: () => Effect.die(new Error("the re-attach waited (ticket 20)"))
  })
const interrupted = (exit: Exit.Exit<unknown, unknown>, what: string) =>
  assert.ok(Exit.isFailure(exit) && Exit.hasInterrupts(exit), `${what}: ${String(exit)}`)

const server = (store?: Layer.Layer<ShemProvider.Store>) =>
  (store ? ShemProvider.host(desk).pipe(Layer.provideMerge(wait), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
    : ShemProvider.host(desk).pipe(Layer.provideMerge(wait), Layer.provideMerge(ShemProvider.memory))).pipe(Layer.provide(quiet))

/** The ticket's check on one provider: an attach interrupted, then two later attaches, each ending interrupted at once,
 *  for a method that waits and one that receives; and the invocation was interrupted (its function call too). */
const onProvider = Effect.gen(function* () {
  seen.started = 0; seen.interrupted = 0
  const d = Actor.client(Desk)()
  const held = yield* d.hold.submit()
  yield* attachThenInterrupt(held)
  interrupted(yield* reattached(held), "a re-attach after an interrupted attach")
  interrupted(yield* reattached(held), "and again")
  for (let i = 0; i < 100 && seen.interrupted === 0; i++) yield* Effect.sleep(5)
  assert.deepEqual(seen, { started: 1, interrupted: 1 }, "the invocation was interrupted, its function call with it")
  const summing = yield* d.sum.submit()
  yield* attachThenInterrupt(summing)
  interrupted(yield* reattached(summing), "a receiving method's re-attach after an interrupted attach")
})

const t1 = Effect.scoped(Effect.flatMap(Layer.build(server()), (ctx) => Effect.provide(onProvider, ctx)))

const t2 = Effect.gen(function* () {
  const store = ShemProvider.sqliteStore(join(mkdtempSync(join(tmpdir(), "shem-t20-")), "shem.db"))
  const receipt = yield* Effect.scoped(Effect.flatMap(Layer.build(server(store)), (ctx) => Effect.provide(Effect.gen(function* () {
    yield* onProvider
    const r = yield* Actor.client(Desk)().hold.submit()
    yield* attachThenInterrupt(r)
    return r
  }), ctx)))
  // after a restart, the record still holds the end
  yield* Effect.scoped(Effect.flatMap(Layer.build(server(store)), (ctx) => Effect.provide(Effect.gen(function* () {
    interrupted(yield* reattached(receipt), "a re-attach after a restart")
  }), ctx)))
})

// Two attachments at once: interrupting one interrupts the invocation, so the other ends interrupted too.
const t3 = Effect.scoped(Effect.flatMap(Layer.build(server()), (ctx) => Effect.provide(Effect.gen(function* () {
  const r = yield* Actor.client(Desk)().hold.submit()
  const other = yield* Effect.forkChild(reattached(r))
  yield* attachThenInterrupt(r)
  interrupted(yield* Fiber.join(other), "the other attachment")
}), ctx)))

// Over HTTP: an attach through Http.provider interrupted (its request aborted), then re-attached through it, and by hand.
const t4 = Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(server())
  const handle = yield* Effect.provide(Http.handler(Desk), ctx)
  const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  const receipt = yield* Effect.provide(Effect.gen(function* () {
    const d = Actor.client(Desk)()
    const held = yield* d.hold.submit()
    yield* attachThenInterrupt(held)
    interrupted(yield* reattached(held), "a re-attach through Http.provider")
    const summing = yield* d.sum.submit()
    yield* attachThenInterrupt(summing)
    interrupted(yield* reattached(summing), "a receiving method's re-attach through Http.provider")
    return held
  }), client)
  const r = yield* Effect.promise(() => handle(new Request(`http://x/t20desk/arg%3A/hold/receipts/${encodeURIComponent(receipt.handle)}`, { method: "POST" })))
  assert.equal(r.status, 409, "a re-attach by hand answers 409 at once")
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("T20-1 memory: an attach interrupted interrupts the invocation; every later attach ends interrupted at once", t1)
  yield* check("T20-2 SQLite: the same, and the record keeps the end across a restart", t2)
  yield* check("T20-3 two attachments: interrupting one ends the other interrupted", t3)
  yield* check("T20-4 over Http.handler and Http.provider: a re-attach after an interrupted attach ends interrupted (409)", t4)
}))
process.exit(failed ? 1 : 0)
