/**
 * Ticket 13 (decision 409): a deploy with work in flight, on SQLite (a deploy is a restart in which the code changed:
 * a new provider, built from other code, over the same store) and through `Http.handler` and `Http.provider`.
 *
 * Each check runs v1 (`deploys-app.ts`), leaves work in flight (a state, an invocation open and kept by a receipt, a
 * stream open and kept by a receipt, requests pending), stops it, and starts another version over the same store:
 *
 * - D1 compatible (a field added): moved by the deploy, it runs the new code: the state is read, every turn runs the new handlers, the open
 *   invocation ends by the new code and the open stream goes on with it (its elements from both, in order).
 * - D2 renamed by a transform: the same, the state read through the transform.
 * - D3 a field removed with no transform: the state does not decode (strictly), so the actor is not hosted: every call
 *   dies with `Unavailable` naming its state, the open invocations' receipts too, and the snapshot is left as it was:
 *   a later deploy whose Schema reads it (the field removed with a transform) hosts it, its state intact.
 * - D4 incompatible (a field's type changed): the same, then v1 deployed back reads it.
 * - D5 a method removed: its open invocation's receipt dies with `Unavailable` ("no such method hold"); the rest of
 *   the actor is hosted (the stream goes on), and a caller with the earlier definition, over HTTP, hears the same.
 * - D6 pending requests whose argument the new Schemas do not read: to an actor type hosted only after the deploy, and
 *   to a function implemented again: each request ends `Unavailable`, which its calling actor's handler hears.
 *
 * - D7 the same key across a deploy (decision 714): a call v1 ran with a key, made again with it under the new code,
 *   hears the kept end and runs nothing; a stream v1 opened with a key, made again with it under the new code while it
 *   runs, attaches to it (it hears the element v1 emitted before it, then the rest), and once it has ended, again, hears
 *   its kept elements and end.
 *
 * Before ticket 13, D3 and D4 answered interruption, D5's receipt waited for ever, and D6's requests ended interrupted.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Layer, Logger } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Idempotency, Invocation, ShemProvider } from "../src/shem/index.js"
import type { Receipt } from "../src/shem/internal/launch.js"
import { Caller, caller, Counter, CounterLess, counter, describe, f1, f1Started, f2, Holder, holder, target2, type Version } from "./deploys-app.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

const fresh = () => ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-deploys-")), "shem.db"))
/** One process of a version, over `store`, running `program`. */
const deployed = <A>(v: Version, store: Layer.Layer<ShemProvider.Store>, program: Effect.Effect<A, unknown, any>, also?: unknown): Effect.Effect<A, unknown> =>
  Effect.scoped(Effect.flatMap(Layer.build((also === undefined ? ShemProvider.host(counter(v) as never) : ShemProvider.host(counter(v) as never, also as never)).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store), Layer.provide(quiet))),
    (ctx) => Effect.provide(program, ctx as never))) as never
const id = { id: "a" }
/** A receipt's call, run to its end: its elements and how it ended. */
const attached = (receipt: Receipt<any>, d: typeof Counter | typeof CounterLess = Counter): Effect.Effect<{ readonly elements: ReadonlyArray<unknown>; readonly end: string }, never, any> =>
  Effect.gen(function* () {
    const call = yield* (Invocation.attach(d as typeof Counter))(receipt as never) as Effect.Effect<unknown, never, any>
    const elements: Array<unknown> = []
    const exit = yield* Effect.exit(Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runForEach(call as never, (e: unknown) => Effect.sync(() => { elements.push(e) })) as Effect.Effect<unknown, unknown>)
    return { elements, end: describe(exit) }
  })
const within = <A, E, R>(e: Effect.Effect<A, E, R>) => Effect.timeoutOrElse(e, { duration: "10 seconds", orElse: () => Effect.die(new Error("waited for ever")) })

/** v1's run: a state (n = 5), an invocation of `hold` and one of `watch` open (an element out), each kept by a receipt. */
const v1Work = Effect.gen(function* () {
  const c = Actor.client(Counter)(id)
  assert.equal(yield* c.add({ by: 5 }), 5)
  const hold = yield* c.hold.submit()
  const watch = yield* c.watch.submit()
  yield* c.push({ x: 1 })
  assert.equal(yield* c.version(), "v1")
  return { hold, watch }
})

/** After a deploy that reads the state: the new code answers, and what was open goes on under it. */
const newestWins = (v: Version) => Effect.gen(function* () {
  const store = fresh()
  const { hold, watch } = yield* deployed("v1", store, v1Work)
  yield* deployed(v, store, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.equal(yield* c.version(), v, "the new code answers")
    assert.equal(yield* c.get(), 5, "the state, read under the new Schema")
    yield* c.release({ x: 1 })
    assert.deepEqual(yield* within(attached(hold)), { elements: [], end: "ok 600" }, "the open invocation, ended by the new code")
    yield* c.push({ x: 2 })
    yield* c.stop()
    assert.deepEqual(yield* within(attached(watch)), { elements: [1, 200], end: "ok 100" }, "the open stream, its elements from both codes")
    assert.equal(yield* c.add({ by: 1 }), 6)
  }))
  // and the new code's own snapshot reads back under it (written with its own Schemas' fingerprint)
  yield* deployed(v, store, Effect.gen(function* () { assert.equal(yield* Actor.client(Counter)(id).get(), 6) }))
})

/** After a deploy whose Schema does not read the state: not hosted, loudly; then `fixed` reads it again. */
const refused = (v: Version, fixed: Version) => Effect.gen(function* () {
  const store = fresh()
  const { hold, watch } = yield* deployed("v1", store, v1Work)
  yield* deployed(v, store, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    const got = describe(yield* Effect.exit(c.get()))
    assert.match(got, /^unavailable \(not run\): its state does not decode under the current Schemas/, "a call")
    assert.match(describe(yield* Effect.exit(c.add({ by: 1 }))), /^unavailable \(not run\): its state does not decode/, "another call")
    assert.match((yield* within(attached(hold))).end, /^unavailable \(ran\): its state does not decode/, "the open invocation's receipt")
    const w = yield* within(attached(watch))
    assert.deepEqual(w.elements, [1], "the open stream's element before the deploy")
    assert.match(w.end, /^unavailable \(ran\): its state does not decode/, "the open stream's receipt")
  }))
  // the snapshot was left as it was: code whose Schema reads it hosts it, its state intact
  yield* deployed(fixed, store, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.equal(yield* c.version(), fixed)
    assert.equal(yield* c.get(), 5, "the state, untouched by the refused deploy")
    assert.equal(yield* c.add({ by: 2 }), 7)
  }))
})

const removedMethod = Effect.gen(function* () {
  const store = fresh()
  // (and an actor's request of hold, open across the deploy: its caller hears the end as a response)
  const { hold, watch, viaHold } = yield* deployed("v1", store, Effect.gen(function* () {
    const r = yield* v1Work
    const viaHold = yield* Actor.client(Holder)().viaHold.submit()
    yield* Effect.sleep(100)
    return { ...r, viaHold }
  }), holder)
  yield* deployed("removed", store, Effect.gen(function* () {
    const c = Actor.client(CounterLess)(id)
    assert.equal(yield* c.version(), "removed")
    assert.equal(yield* c.get(), 5)
    assert.deepEqual(yield* within(attached(hold, CounterLess)), { elements: [], end: "unavailable (ran): no such method hold" }, "the removed method's open invocation")
    // (the actor that holds it is hosted again at its next call: there its open invocation of hold ends)
    assert.equal(yield* Actor.client(CounterLess)({ id: "h" }).get(), 0)
    assert.equal(yield* within(Effect.flatMap(Invocation.attach(Holder)(viaHold) as unknown as Effect.Effect<Effect.Effect<string>>, (x) => x)), "unavailable (ran): no such method hold", "an actor's open request of it")
    yield* c.push({ x: 3 })
    yield* c.stop()
    assert.deepEqual(yield* within(attached(watch, CounterLess)), { elements: [1, 300], end: "ok 100" }, "the rest of the actor goes on")
  }), holder)
  // a caller with the earlier definition, over HTTP: a new call of the removed method dies with `Unavailable` too
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(ShemProvider.host(counter("removed") as never).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store), Layer.provide(quiet)))
    const handle = yield* Effect.provide(Http.handler(CounterLess), ctx as never)
    const client = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(
      Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
    yield* Effect.provide(Effect.gen(function* () {
      const c = Actor.client(Counter)(id)
      assert.equal(describe(yield* Effect.exit(c.hold())), "unavailable (not run): no such method hold", "over HTTP")
      assert.equal(yield* c.get(), 5)
    }), client)
  }))
})

const pending = Effect.gen(function* () {
  const store = fresh()
  const base = (l: Layer.Layer<any, any, any>): Layer.Layer<any, any, never> =>
    l.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store), Layer.provide(quiet)) as never
  const env = (which: 1 | 2) => which === 1
    ? base(ShemProvider.host(caller(1) as never).pipe(Layer.provideMerge(f1)))
    : base(Layer.mergeAll(ShemProvider.host(caller(2) as never), ShemProvider.host(target2)).pipe(Layer.provideMerge(f2)))
  // v1: the caller's requests stay open (its target type is not hosted, its function never answers)
  const receipts = yield* Effect.scoped(Effect.flatMap(Layer.build(env(1)), (ctx) => Effect.provide(Effect.gen(function* () {
    const c = Actor.client(Caller)()
    const before = f1Started.n
    const a = yield* c.viaActor.submit(), f = yield* c.viaFn.submit()
    // (the deploy comes once v1's function call runs: both requests are made, and open, in the caller's snapshot)
    for (let i = 0; i < 600 && f1Started.n === before; i++) yield* Effect.sleep(10)
    assert.ok(f1Started.n > before, "the control: v1's function call ran")
    return { a, f }
  }), ctx as never))) as unknown as Effect.Effect<{ a: Receipt<any>; f: Receipt<any> }>
  // the later code: the requests, re-sent, do not decode under the new Schemas
  yield* Effect.scoped(Effect.flatMap(Layer.build(env(2)), (ctx) => Effect.provide(Effect.gen(function* () {
    const a = yield* within(Effect.flatMap(Invocation.attach(Caller)(receipts.a as never) as unknown as Effect.Effect<Effect.Effect<string>>, (x) => x))
    assert.match(a, /^unavailable \(not run\): the argument of put does not decode/, `a request to an actor: ${a}`)
    const f = yield* within(Effect.flatMap(Invocation.attach(Caller)(receipts.f as never) as unknown as Effect.Effect<Effect.Effect<string>>, (x) => x))
    assert.match(f, /^unavailable \(not run\): its argument does not decode/, `a request to a function: ${f}`)
  }), ctx as never)))
})

/** D7: the same key is the same call across a deploy, after its end and during its run (decision 714). */
const sameKey = Effect.gen(function* () {
  const store = fresh()
  const k = (key: string) => <A, E, R>(e: Effect.Effect<A, E, R>) => Idempotency.withIdempotencyKey(e, key)
  const first = yield* deployed("v1", store, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.equal(yield* k("add-1")(c.add({ by: 5 })), 5)
    const watch = yield* k("watch-1")(c.watch.submit())
    yield* c.push({ x: 1 })
    return watch
  }))
  yield* deployed("compatible", store, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.equal(yield* k("add-1")(c.add({ by: 5 })), 5, "the same key after the end, across the deploy: the kept end, not a second run")
    assert.equal(yield* c.get(), 5, "it ran once")
    const retry = yield* k("watch-1")(c.watch.submit())
    yield* c.push({ x: 2 })
    yield* c.stop()
    assert.deepEqual(yield* within(attached(first)), { elements: [1, 200], end: "ok 100" }, "the stream v1 opened")
    assert.deepEqual(yield* within(attached(retry)), { elements: [1, 200], end: "ok 100" }, "the same key during the run, across the deploy: attached to it, told what it emitted before")
    const after = yield* k("watch-1")(c.watch.submit())
    assert.deepEqual(yield* within(attached(after)), { elements: [1, 200], end: "ok 100" }, "the same key after its end: its kept elements and end")
  }))
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("D1 compatible (a field added): moved by the deploy, it runs the new code; the state, an open invocation and an open stream go on under it", newestWins("compatible"))
  yield* check("D2 renamed by a transform: the same, the state read through the transform", newestWins("renamed"))
  yield* check("D2b a field removed with a transform (the guide's example): the same", newestWins("droppedFixed"))
  yield* check("D3 a field removed without a transform: not hosted (Unavailable to every caller and receipt), the snapshot left for a deploy that reads it", refused("dropped", "droppedFixed"))
  yield* check("D4 a field's type changed: not hosted (Unavailable), then v1 deployed back reads it", refused("incompatible", "v1"))
  yield* check("D5 a method removed: its open invocation, and a new call over HTTP, die with Unavailable; the rest goes on", removedMethod)
  yield* check("D6 pending requests whose argument the new Schemas do not read end Unavailable, to an actor and to a function", pending)
  yield* check("D7 the same key across a deploy is the same call: after its end it hears the kept end, during its run it attaches", sameKey)
}))
process.exit(failed ? 1 : 0)
