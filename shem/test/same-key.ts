/**
 * Ticket 126 (decision 714): the idempotency key a caller gives is a dedupe key, on memory and SQLite as on every
 * provider. A call of an actor's method made with it is one call per (actor, method, key) within the callee's window
 * (decision 780: its table of calls by key, bounded by count and bytes): made again after its end, it hears the kept end
 * and nothing runs; made again while it runs, it attaches to it (what it emitted so far, then the rest and its end) and
 * nothing more runs; once the table has evicted it, a caller that gives no first send (as these do) runs it again.
 *
 * Each check runs on `memory` and on `sqlite`, and through each way a caller gives a key: Effect code
 * (`Idempotency.withIdempotencyKey`), `Http.provider` over `Http.handler`, and a plain `Idempotency-Key` header (as the
 * CLI and any HTTP client send it). The actor is `samekey` (`same-key-app.ts`), whose answers show a second run:
 *
 * - SK1 the same key after the end: `next` twice with one key answers 1 twice, the count 1; another key runs (2).
 * - SK2 the same key during the run: a `watch` held open, then one with its key: the second hears the first's 0 and,
 *   once `release` ends the one open watch (1), the same end (1); a third with the key after the end hears 0 and the
 *   kept end at once, and opens nothing (`release` answers 0).
 * - SK3 the key is per method: `next` and then `add` with one key both run.
 * - SK4 within the window (two calls here, `ShemProvider.CallTableBounds`) the kept end; once two later calls have
 *   evicted it, the same key runs again (no first send given, so no watermark refuses it).
 * - SK5 an implementation's own key is passed on, not given: a function calling `next` twice under it gets 1 and 2.
 * - SK6 a submission with the key is the same call as a call with it: it attaches to the kept end.
 * - SK7 a trigger with the key is the same call (ticket 141): two triggers of `next` and a call with one key run it
 *   once (the call hears 1, the count 1); a trigger with a call's key after its end runs nothing.
 * - SK8 a timed call (`triggerAt`) with the key is the same call: two due at once with one key, then one of `add`
 *   (100) with none; once that has run (due timers fire in the order set) the count is 101, one run of `next`.
 *
 * And on `TestRuntime`, its window set as a provider's (`callTableBounds`):
 *
 * - SKR1 the same key after the end (`invoke` with a key): the kept end, the count 1; another key runs.
 * - SKR2 the same key during the run: attached (the first's 0, then its end), one watch open; after the end, at once.
 * - SKR3 the key is per method.
 * - SKR4 within the window the kept end, however much time passes; once evicted, a second run.
 * - SKR5 Effect code through `messageClient` giving a key (`Idempotency.withIdempotencyKey`) runs once; without one,
 *   twice.
 * - SKR6 the first caller gone while a call is attached: it runs on for that one, which hears its end; both gone:
 *   interrupted, and kept so (a later call with the key hears interrupted, and opens nothing).
 *
 * Prints `ok - <name>` or `not ok - <name>` with the cause under it; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Logger } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, Idempotency, Invocation, ShemProvider, TestRuntime } from "../src/shem/index.js"
import { keySegment } from "../src/shem/internal/path.js"
import { Pair, pair, SameKey, sameKey } from "./same-key-app.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const within = <A, E, R>(e: Effect.Effect<A, E, R>, what: string) => Effect.timeoutOrElse(e, { duration: "10 seconds", orElse: () => Effect.die(new Error(`${what}: waited for ever`)) })

type Kind = "memory" | "sqlite"
type Via = "effect" | "http" | "header"
const providerOf = (kind: Kind): Layer.Layer<ShemProvider.ShemProvider, unknown> => kind === "memory" ? ShemProvider.memory
  : ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-same-key-")), "shem.db")))) as never
/** The application on `kind`, its actors' tables holding `window` calls (else the default). */
const appOf = (kind: Kind, window?: number) => Layer.mergeAll(ShemProvider.host(sameKey), pair).pipe(Layer.provideMerge(providerOf(kind)),
  Layer.provide(quiet), Layer.provide(window === undefined ? Layer.empty : Layer.succeed(ShemProvider.CallTableBounds, { ...ShemProvider.CallTableBounds.defaultValue(), count: window })))

/** How a caller of `via` calls: each call made with the key given (or none), its answer. */
interface Caller {
  readonly next: (id: string, key: string) => Effect.Effect<number, unknown>
  readonly add: (id: string, by: number, key: string) => Effect.Effect<number, unknown>
  /** A watch, started: its elements so far, and its end once it has one. */
  readonly watch: (id: string, key: string) => Effect.Effect<{ readonly elements: ReadonlyArray<number>; readonly end: Effect.Effect<number, unknown> }, unknown>
  readonly release: (id: string) => Effect.Effect<number, unknown>
  readonly get: (id: string) => Effect.Effect<number, unknown>
  /** A trigger (fire and forget) of `next`, or of `add` by `by`, with the key given (or none), at `at` if given. */
  readonly trigger: (id: string, key: string | undefined, by?: number, at?: Date) => Effect.Effect<void, unknown>
}
/** The effect-code caller, in `ctx` (the application, or a client of it over HTTP). */
const effectCaller = (ctx: Layer.Layer<any, any, never> | any, keyed: (key: string) => <A>(e: A) => A): Caller => {
  const run = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, ctx as never) as Effect.Effect<A, unknown>
  const c = (id: string) => Actor.client(SameKey)({ id })
  return {
    next: (id, key) => run(keyed(key)(c(id).next())),
    add: (id, by, key) => run(keyed(key)(c(id).add({ by }))),
    watch: (id, key) => Effect.gen(function* () {
      const elements: Array<number> = []
      const heard = yield* Deferred.make<void>()
      const fiber = yield* Effect.forkDetach(run(Ch.runForEach(keyed(key)(c(id).watch()) as never, (e: number) => Effect.andThen(Effect.sync(() => { elements.push(e) }), Deferred.succeed(heard, undefined))) as Effect.Effect<number, unknown>))
      // (its first element heard: its call reached the actor, run or attached; or its end, if it has one at once)
      yield* within(Effect.raceFirst(Deferred.await(heard), Effect.ignore(Fiber.await(fiber))), "a watch's first element")
      return { elements: [...elements], end: Fiber.join(fiber) as Effect.Effect<number, unknown> }
    }),
    release: (id) => run(c(id).release()),
    get: (id) => run(c(id).get()),
    trigger: (id, key, by, at) => {
      const t: Effect.Effect<unknown, unknown, any> = by === undefined
        ? (at === undefined ? c(id).next.trigger() : c(id).next.triggerAt(at))
        : (at === undefined ? c(id).add.trigger({ by }) : c(id).add.triggerAt(at, { by }))
      return Effect.asVoid(run(key === undefined ? t : keyed(key)(t)))
    }
  }
}
const viaKey = (key: string) => <A>(e: A): A => Idempotency.withIdempotencyKey(e as never, key) as A
/** A caller that sends plain requests with an `Idempotency-Key` header to `handle`. */
const headerCaller = (handle: (r: Request) => Promise<Response>, fallback: Caller): Caller => {
  const post = (id: string, method: string, key: string, body?: unknown) => Effect.promise(async () => {
    const r = await handle(new Request(`http://shem.test/samekey/${keySegment(`arg:${JSON.stringify({ id })}`)}/${method}`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
    const text = await r.text()
    if (r.status !== 200) throw new Error(`${method}: ${r.status} ${text}`)
    return JSON.parse(text) as number
  })
  // (a trigger: `Prefer: respond-async`, at a `Trigger-At` if given, answered 202)
  const trigger = (id: string, key: string | undefined, by?: number, at?: Date) => Effect.promise(async () => {
    const method = by === undefined ? "next" : "add"
    const headers: Record<string, string> = { "content-type": "application/json", prefer: "respond-async", ...(key === undefined ? {} : { "idempotency-key": key }), ...(at === undefined ? {} : { "trigger-at": at.toISOString() }) }
    const r = await handle(new Request(`http://shem.test/samekey/${keySegment(`arg:${JSON.stringify({ id })}`)}/${method}`, { method: "POST", headers, ...(by === undefined ? {} : { body: JSON.stringify({ by }) }) }))
    const text = await r.text()
    if (r.status !== 202) throw new Error(`a trigger of ${method}: ${r.status} ${text}`)
  })
  return { ...fallback, next: (id, key) => post(id, "next", key), add: (id, by, key) => post(id, "add", key, { by }), trigger }
}

/** Run `body` with a caller of `via` against the application on `kind`. */
const withCaller = (kind: Kind, via: Via, body: (c: Caller) => Effect.Effect<void, unknown>, window?: number) => Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(appOf(kind, window))
  const direct = effectCaller(ctx, viaKey)
  if (via === "effect") return yield* body(direct)
  const handle = yield* Effect.provide(Http.handler(SameKey, Pair), ctx as never)
  const client = yield* Layer.build(ShemProvider.remote({ actors: [SameKey], functions: [Pair] } as never).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) }))) as Layer.Layer<any, unknown, never>)
  const overHttp = effectCaller(client, viaKey)
  return yield* body(via === "http" ? overHttp : headerCaller(handle, overHttp))
}))

const sk1 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("a", "k1"), 1, "the first call")
  assert.equal(yield* c.next("a", "k1"), 1, "the same key after its end: the kept end, not a second run")
  assert.equal(yield* c.get("a"), 1, "it ran once")
  assert.equal(yield* c.next("a", "k2"), 2, "another key: another call")
})
const sk2 = (c: Caller) => Effect.gen(function* () {
  const first = yield* c.watch("w", "kw")
  const second = yield* c.watch("w", "kw")
  assert.deepEqual(second.elements, [0], "the same key during the run: attached, told what the call emitted")
  assert.equal(yield* c.release("w"), 1, "one watch open: the same key during the run attached to it rather than run it again")
  assert.equal(yield* within(first.end, "the first watch's end"), 1)
  assert.equal(yield* within(second.end, "the attached watch's end"), 1, "the attached call hears the first call's end")
  const third = yield* c.watch("w", "kw")
  assert.deepEqual(third.elements, [0], "after its end: its kept elements")
  assert.equal(yield* within(third.end, "the third watch's end"), 1, "after its end: its kept end")
  assert.equal(yield* c.release("w"), 0, "after its end: nothing opened again")
})
const sk3 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("m", "km"), 1)
  assert.equal(yield* c.add("m", 10, "km"), 11, "another method with the same key: another call")
})
const sk4 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("r", "kr"), 1)
  assert.equal(yield* c.next("r", "ka"), 2)
  assert.equal(yield* c.next("r", "kr"), 1, "within the window: the kept end")
  assert.equal(yield* c.next("r", "kb"), 3)
  assert.equal(yield* c.next("r", "kc"), 4)
  assert.equal(yield* c.next("r", "kb"), 3, "the window holds the latest two")
  assert.equal(yield* c.next("r", "kr"), 5, "evicted, with no first send given: the same key runs again")
})
// (a trigger's run is not answered: its effect is seen in the count, read until it reaches `least`, within 30 s)
const countReaches = (c: Caller, id: string, least: number) => within(Effect.gen(function* () {
  for (;;) { const n = yield* c.get(id); if (n >= least) return n; yield* Effect.sleep("20 millis") }
}), `the count of ${id} reaching ${least}`)
const sk7 = (c: Caller) => Effect.gen(function* () {
  // (each wire to one actor is applied in the order sent: the triggers before the call, the call before the read)
  yield* c.trigger("t", "kt")
  yield* c.trigger("t", "kt")
  assert.equal(yield* c.next("t", "kt"), 1, "a call with the triggers' key: the one run's end, kept (or attached to)")
  assert.equal(yield* c.get("t"), 1, "two triggers and a call with one key: it ran once")
  assert.equal(yield* c.next("t2", "kc"), 1)
  yield* c.trigger("t2", "kc")
  assert.equal(yield* c.next("t2", "other"), 2, "a trigger with a call's key after its end runs nothing")
})
const sk8 = (c: Caller) => Effect.gen(function* () {
  const past = new Date(Date.now() - 1000)
  yield* c.trigger("ta", "ka", undefined, past)
  yield* c.trigger("ta", "ka", undefined, past)
  // (a timer due later in the order set, its key not given: due timers fire in the order set, so once it has run both
  // before it have fired, adversarial pass 103)
  yield* c.trigger("ta", undefined, 100, past)
  assert.equal(yield* countReaches(c, "ta", 100), 101, "two timed calls with one key: one ran")
})
const sk5 = (kind: Kind) => Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(appOf(kind))
  const got = yield* Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Pair)({ id: "p" }), "kp"), ctx as never) as Effect.Effect<ReadonlyArray<number>>
  assert.deepEqual(got, [1, 2], "two calls under an implementation's own key are two calls")
}))
const sk6 = (kind: Kind) => Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(appOf(kind))
  const c = effectCaller(ctx, viaKey)
  assert.equal(yield* c.next("s", "ks"), 1)
  const receipt = yield* Effect.provide(Idempotency.withIdempotencyKey(Actor.client(SameKey)({ id: "s" }).next.submit(), "ks"), ctx as never) as Effect.Effect<unknown>
  const end = yield* Effect.provide(Effect.flatMap(Invocation.attach(SameKey)(receipt as never) as unknown as Effect.Effect<Effect.Effect<number>>, (x) => x), ctx as never) as Effect.Effect<number>
  assert.equal(end, 1, "a submission with the key hears the kept end")
  assert.equal(yield* c.get("s"), 1, "and runs nothing")
}))

// TestRuntime (decision 714 there too): its inbox lines are `<handle> <element>`, `<handle> = <result>`
const runtime = () => { const rt = new TestRuntime(); rt.register(sameKey); return rt }
const lines = (rt: TestRuntime, h: { readonly id: string }) => rt.inbox.filter((x) => x.startsWith(`${h.id} `)).map((x) => x.slice(h.id.length + 1))
const idOf = (id: string) => Actor.idFor(SameKey)({ id })
const rtCall = (rt: TestRuntime, id: string, method: "next" | "watch" | "release" | "get", key?: string) => {
  const h = rt.invoke(idOf(id), SameKey.methods[method] as never, undefined as never, key); rt.run(); return h
}
const skr1 = Effect.sync(() => {
  const rt = runtime()
  const a = rtCall(rt, "a", "next", "k"), b = rtCall(rt, "a", "next", "k")
  assert.deepEqual([lines(rt, a), lines(rt, b)], [["= 1"], ["= 1"]], "the same key after the end: the kept end, not a second run")
  assert.deepEqual(lines(rt, rtCall(rt, "a", "get")), ["= 1"], "it ran once")
  assert.deepEqual(lines(rt, rtCall(rt, "a", "next", "k2")), ["= 2"], "another key runs")
})
const skr2 = Effect.sync(() => {
  const rt = runtime()
  const w1 = rtCall(rt, "w", "watch", "kw"), w2 = rtCall(rt, "w", "watch", "kw")
  assert.deepEqual(lines(rt, w2), ["0"], "the call with the key heard what the first emitted so far")
  assert.deepEqual(lines(rt, rtCall(rt, "w", "release")), ["= 1"], "one watch open: attached to it rather than run it again")
  assert.deepEqual([lines(rt, w1), lines(rt, w2)], [["0", "= 1"], ["0", "= 1"]], "both hear the one end")
  const w3 = rtCall(rt, "w", "watch", "kw")
  assert.deepEqual(lines(rt, w3), ["0", "= 1"], "after the end: the kept elements and end at once")
  assert.deepEqual(lines(rt, rtCall(rt, "w", "release")), ["= 0"], "and it opened nothing")
})
const skr3 = Effect.sync(() => {
  const rt = runtime()
  assert.deepEqual(lines(rt, rtCall(rt, "m", "next", "km")), ["= 1"])
  const add = rt.invoke(idOf("m"), SameKey.methods.add, { by: 10 }, "km"); rt.run()
  assert.deepEqual(lines(rt, add), ["= 11"], "another method with the same key: another call")
})
const skr4 = Effect.sync(() => {
  const rt = runtime()
  rt.callTableBounds = { ...rt.callTableBounds, count: 2 }
  assert.deepEqual(lines(rt, rtCall(rt, "r", "next", "kr")), ["= 1"])
  rt.advance(48 * 3_600_000)
  assert.deepEqual(lines(rt, rtCall(rt, "r", "next", "kr")), ["= 1"], "within the window, two days on: the kept end")
  assert.deepEqual(lines(rt, rtCall(rt, "r", "next", "ka")), ["= 2"])
  assert.deepEqual(lines(rt, rtCall(rt, "r", "next", "kb")), ["= 3"])
  assert.deepEqual(lines(rt, rtCall(rt, "r", "next", "kr")), ["= 4"], "evicted: the same key runs again")
})
const skr5 = Effect.gen(function* () {
  const rt = runtime()
  const c = Actor.methodClient(SameKey)(rt.messageClient(SameKey, idOf("e")))
  assert.equal(yield* Idempotency.withIdempotencyKey(c.next(), "ke"), 1)
  assert.equal(yield* Idempotency.withIdempotencyKey(c.next(), "ke"), 1, "Effect code giving the key: the kept end, not a second run")
  assert.equal(yield* c.next(), 2, "with no key given: it runs")
  assert.equal(yield* c.next(), 3, "and again")
})
const skr6 = Effect.sync(() => {
  const rt = runtime()
  const w1 = rtCall(rt, "l", "watch", "kl"), w2 = rtCall(rt, "l", "watch", "kl")
  rt.interrupt(w1); rt.run()
  assert.deepEqual(lines(rt, rtCall(rt, "l", "release")), ["= 1"], "its first caller gone, the call ran on for the one attached")
  assert.deepEqual([lines(rt, w1), lines(rt, w2)], [["0"], ["0", "= 1"]], "the attached call hears its end; the first, gone, nothing")
  const v1 = rtCall(rt, "g", "watch", "kg"), v2 = rtCall(rt, "g", "watch", "kg")
  rt.interrupt(v1); rt.run(); rt.interrupt(v2); rt.run()
  assert.deepEqual(lines(rt, rtCall(rt, "g", "release")), ["= 0"], "both gone: the call is interrupted")
  assert.deepEqual(lines(rt, rtCall(rt, "g", "watch", "kg")), ["0", "interrupted"], "and kept so: the same key hears interrupted")
  assert.deepEqual(lines(rt, rtCall(rt, "g", "release")), ["= 0"], "and opens nothing")
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("SKR1 TestRuntime: the same key after the end hears the kept end and runs nothing", skr1)
  yield* check("SKR2 TestRuntime: the same key during the run attaches to it", skr2)
  yield* check("SKR3 TestRuntime: the key is per method", skr3)
  yield* check("SKR4 TestRuntime: within the window the kept end, evicted a second run", skr4)
  yield* check("SKR5 TestRuntime: Effect code giving a key runs once, without one twice", skr5)
  yield* check("SKR6 TestRuntime: a call attached keeps it running; all gone, it is interrupted and kept so", skr6)
  for (const kind of ["memory", "sqlite"] as const) {
    for (const via of ["effect", "http", "header"] as const) {
      yield* check(`SK1 ${kind} ${via}: the same key after the end hears the kept end and runs nothing`, withCaller(kind, via, sk1))
      if (via !== "header") yield* check(`SK2 ${kind} ${via}: the same key during the run attaches to it`, withCaller(kind, via, sk2))
      yield* check(`SK3 ${kind} ${via}: the key is per method`, withCaller(kind, via, sk3))
      yield* check(`SK4 ${kind} ${via}: within the window the kept end, evicted a second run`, withCaller(kind, via, sk4, 2))
      yield* check(`SK7 ${kind} ${via}: a trigger with the key is the same call`, withCaller(kind, via, sk7))
      yield* check(`SK8 ${kind} ${via}: a timed call with the key is the same call`, withCaller(kind, via, sk8))
    }
    yield* check(`SK5 ${kind}: an implementation's own key is passed on, not given`, sk5(kind))
    yield* check(`SK6 ${kind}: a submission with the key is the same call`, sk6(kind))
  }
}))
process.exit(failed ? 1 : 0)
