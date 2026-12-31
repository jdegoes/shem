/**
 * Ticket 13 (decision 409) on Effect Cluster: a deploy with work in flight. Each "deploy" stops the runner (its
 * Layer's scope closes) and starts one of another version (`deploys-app.ts`) over the same SQLite file, in this
 * process, as code/shem/test/deploys.ts does on SQLite:
 *
 * - C1 compatible, C2 renamed by a transform, C2b a field removed with a transform: moved by the deploy, each runs the new code (the state read,
 *   an open invocation ended by the new code, an open stream going on under it, its elements from both).
 * - C3 a field removed without a transform, C4 a field's type changed: the actor is not hosted (every call, and the
 *   receipts of its open invocations, die with `Unavailable`), and its snapshot is left for a deploy that reads it.
 * - C5 a method removed: its open invocation's receipt dies with `Unavailable`, and so does a new call of it over the
 *   runner's HTTP routes from a caller with the earlier definition; the rest of the actor goes on. The deploy comes
 *   once an actor's request of `hold` has begun (`holdBegunAfter`, a latch, ticket 454; a 300 ms sleep stood for it
 *   and lost under load). Mutant batch: `ticket454-mutants.mjs`.
 * - C6 a pending function call whose argument the new Schema does not read ends `Unavailable`, which its actor hears.
 * - C7 the protocol guard: a runner refuses to start beside a live runner of another Shem protocol, naming both and
 *   the fix (stop every runner, then start the new version).
 * - C8 the guard's own mark: a runner whose mark the store refuses does not start, and says why; one refused once
 *   starts on its retry (the delivery property's fault points do not count the mark's writes, so they are faulted
 *   here).
 * - C9 to C12 the guard itself (`protocolGuardForTesting`, runners of any protocol, at a fast pace): two runners of
 *   different protocols started at once (each swap held until both have read): one starts, the other refuses; a
 *   runner that stops removes its own mark only; a store without swap is refused; a mark that stops moving lapses
 *   after the lease, by the reader's clock, and a runner taken as gone while another protocol's started stops.
 *
 * - C13 the same key across a deploy (decision 714), as code/shem/test/deploys.ts's D7: a call v1 ran with a key,
 *   made again with it by the new runner, hears the kept end; a stream v1 opened with a key, made again with it while
 *   it runs, attaches to it, and once it has ended hears its kept elements and end.
 *
 * (`deploys-rolling.ts` runs old and new code side by side.) Prints `ok - <name>` or `not ok - <name>`; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Effect, Exit, Layer, Logger, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import * as Ch from "effect/Channel"
import { Actor, Http, Idempotency, Invocation, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Caller, caller, Counter, CounterLess, counter, describe, f1, f1Started, f2, Holder, holdBegun, holdBegunAfter, holder, type Version } from "./deploys-app.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  // (`DPL_ONLY=<prefix>`: only the checks whose name starts so, to look at one)
  if (process.env.DPL_ONLY !== undefined && !name.startsWith(process.env.DPL_ONLY)) return
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "120 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const port = await portBlock(20)
const fresh = () => join(tempDir(join(tmpdir(), "shem-cluster-deploys-")), "shem.db")
type Receipt = { readonly actor: { readonly actor: string; readonly key: string }; readonly method: string; readonly handle: string }

/** One runner of a version over `sqlite`, running `program` (its Layer's scope closed after: the runner stops). */
const deployed = <A>(actors: ReadonlyArray<unknown>, sqlite: string, program: Effect.Effect<A, unknown, any>, functions?: Layer.Layer<any, any, any>): Effect.Effect<A, unknown> =>
  Effect.scoped(Effect.flatMap(Layer.build(ShemCluster.host({ actors: actors as never, ...(functions ? { functions: functions as never } : {}), sqlite, runner: { port }, http: { port: port + 1 } }) as never),
    (ctx) => Effect.provide(program, ctx as never))) as never
const of = (v: Version) => [counter(v)]
const id = { id: "a" }
const attached = (receipt: Receipt, d: typeof Counter | typeof CounterLess = Counter): Effect.Effect<{ readonly elements: ReadonlyArray<unknown>; readonly end: string }, never, any> =>
  Effect.gen(function* () {
    const call = yield* (Invocation.attach(d as typeof Counter))(receipt as never) as Effect.Effect<unknown, never, any>
    const elements: Array<unknown> = []
    const exit = yield* Effect.exit(Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runForEach(call as never, (e: unknown) => Effect.sync(() => { elements.push(e) })) as Effect.Effect<unknown, unknown>)
    return { elements, end: describe(exit) }
  })
const within = <A, E, R>(e: Effect.Effect<A, E, R>) => Effect.timeoutOrElse(e, { duration: "30 seconds", orElse: () => Effect.die(new Error("waited for ever")) })

const v1Work = Effect.gen(function* () {
  const c = Actor.client(Counter)(id)
  assert.equal(yield* c.add({ by: 5 }), 5)
  const hold = yield* c.hold.submit()
  const watch = yield* c.watch.submit()
  yield* c.push({ x: 1 })
  assert.equal(yield* c.version(), "v1")
  return { hold, watch } as { hold: Receipt; watch: Receipt }
})

const newestWins = (v: Version) => Effect.gen(function* () {
  const sqlite = fresh()
  const { hold, watch } = yield* deployed(of("v1"), sqlite, v1Work)
  yield* deployed(of(v), sqlite, Effect.gen(function* () {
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
  yield* deployed(of(v), sqlite, Effect.gen(function* () { assert.equal(yield* Actor.client(Counter)(id).get(), 6) }))
})

const refused = (v: Version, fixed: Version) => Effect.gen(function* () {
  const sqlite = fresh()
  const { hold, watch } = yield* deployed(of("v1"), sqlite, v1Work)
  yield* deployed(of(v), sqlite, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.match(describe(yield* Effect.exit(c.get())), /^unavailable \(not run\): its state does not decode under the current Schemas/, "a call")
    assert.match(describe(yield* Effect.exit(c.add({ by: 1 }))), /^unavailable \(not run\): its state does not decode/, "another call")
    assert.match((yield* within(attached(hold))).end, /^unavailable \(ran\): its state does not decode/, "the open invocation's receipt")
    const w = yield* within(attached(watch))
    assert.deepEqual(w.elements, [1], "the open stream's element before the deploy")
    assert.match(w.end, /^unavailable \(ran\): its state does not decode/, "the open stream's receipt")
  }))
  yield* deployed(of(fixed), sqlite, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.equal(yield* c.version(), fixed)
    assert.equal(yield* c.get(), 5, "the state, untouched by the refused deploy")
    assert.equal(yield* c.add({ by: 2 }), 7)
  }))
})

/** C13: the same key is the same call across a deploy, after its end and during its run (decision 714). */
const sameKey = Effect.gen(function* () {
  const sqlite = fresh()
  const k = (key: string) => <A, E, R>(e: Effect.Effect<A, E, R>) => Idempotency.withIdempotencyKey(e, key)
  const first = yield* deployed(of("v1"), sqlite, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.equal(yield* k("add-1")(c.add({ by: 5 })), 5)
    const watch = yield* k("watch-1")(c.watch.submit())
    yield* c.push({ x: 1 })
    return watch as Receipt
  }))
  yield* deployed(of("compatible"), sqlite, Effect.gen(function* () {
    const c = Actor.client(Counter)(id)
    assert.equal(yield* k("add-1")(c.add({ by: 5 })), 5, "the same key after the end, across the deploy: the kept end, not a second run")
    assert.equal(yield* c.get(), 5, "it ran once")
    const retry = (yield* k("watch-1")(c.watch.submit())) as Receipt
    yield* c.push({ x: 2 })
    yield* c.stop()
    assert.deepEqual(yield* within(attached(first)), { elements: [1, 200], end: "ok 100" }, "the stream v1 opened")
    assert.deepEqual(yield* within(attached(retry)), { elements: [1, 200], end: "ok 100" }, "the same key during the run, across the deploy: attached to it, told what it emitted before")
    const after = (yield* k("watch-1")(c.watch.submit())) as Receipt
    assert.deepEqual(yield* within(attached(after)), { elements: [1, 200], end: "ok 100" }, "the same key after its end: its kept elements and end")
  }))
})

const removedMethod = Effect.gen(function* () {
  const sqlite = fresh()
  // (and an actor's request of hold, open across the deploy: its caller hears the end as a response)
  const { hold, watch, viaHold } = yield* deployed([counter("v1"), holder], sqlite, Effect.gen(function* () {
    const r = yield* v1Work
    const begun = holdBegun.n
    const viaHold = yield* Actor.client(Holder)().viaHold.submit()
    // (the deploy comes once the holder's request of hold has begun on "h": the latch its start sets, then a call of
    // "h" answered after the turn that opened it, never a sleep, which under load let the deploy come first, ticket 454)
    yield* Effect.timeoutOrElse(holdBegunAfter(begun), { duration: "30 seconds", orElse: () => Effect.die(new Error("the holder's request of hold had not begun on \"h\" in 30 s")) })
    yield* Actor.client(Counter)({ id: "h" }).get()
    return { ...r, viaHold }
  }))
  yield* deployed([counter("removed"), holder], sqlite, Effect.gen(function* () {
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
    // a caller with the earlier definition, over the runner's HTTP routes
    const client = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(Http.provider(`http://127.0.0.1:${port + 1}`)))
    yield* Effect.provide(Effect.gen(function* () {
      const old = Actor.client(Counter)(id)
      assert.equal(describe(yield* Effect.exit(old.hold())), "unavailable (not run): no such method hold", "over HTTP")
      assert.equal(yield* old.get(), 5)
    }), client)
  }))
})

const pending = Effect.gen(function* () {
  const sqlite = fresh()
  // (the deploy comes once v1's call runs: the request is made, and open, in the caller's snapshot)
  const receipt = yield* deployed([caller(1)], sqlite, Effect.gen(function* () {
    const before = f1Started.n
    const r = yield* Actor.client(Caller)().viaFn.submit()
    for (let i = 0; i < 600 && f1Started.n === before; i++) yield* Effect.sleep(50)
    assert.ok(f1Started.n > before, "the control: v1's function call ran")
    return r
  }), f1) as Effect.Effect<Receipt>
  yield* deployed([caller(2)], sqlite, Effect.gen(function* () {
    const f = yield* within(Effect.flatMap(Invocation.attach(Caller)(receipt as never) as unknown as Effect.Effect<Effect.Effect<string>>, (x) => x))
    assert.match(f, /^unavailable \(not run\): its argument does not decode/, `a request to a function: ${f}`)
  }), f2)
})

/** The protocol record as the guard writes it (`~protocol`, `protocolGuard`). */
const KEY = "~protocol"
type Marks = Record<string, { readonly protocol: number; readonly beat: number }>
const marksIn = (raw: string | undefined): Marks => raw === undefined ? {} : (JSON.parse(raw) as { readonly runners: Marks }).runners

const guard = Effect.gen(function* () {
  const sqlite = fresh()
  yield* deployed(of("v1"), sqlite, Effect.void)
  // (a live runner of another protocol: its mark, as such a runner writes it, its beat moved on every 100 ms, in
  // Shem's store's table, `sqliteStore`, from a connection of its own. Each write waits for the file's lock as the
  // store's own writes do (`whenFreeForTesting`): the runner beside it commits in its worker meanwhile, ticket 443)
  const db = ShemCluster.writerForTesting(sqlite)
  const other = ShemCluster.PROTOCOL + 1
  let beat = 0, writing: Promise<unknown> = Promise.resolve(), refused: unknown
  const put = () => db.prepare("insert into shem_actors (id, snapshot) values (?, ?) on conflict(id) do update set snapshot = excluded.snapshot")
    .run(KEY, JSON.stringify({ runners: { other: { protocol: other, beat: beat++ } } }))
  // (one write at a time: the next beat waits behind one still waiting for the lock)
  const write = () => { writing = writing.then(() => ShemCluster.whenFreeForTesting(db, put)).catch((e) => { refused ??= e }) }
  yield* Effect.promise(() => ShemCluster.whenFreeForTesting(db, put))
  const beating = setInterval(write, 100)
  const exit = yield* Effect.exit(deployed(of("v1"), sqlite, Effect.void))
  clearInterval(beating)
  yield* Effect.promise(() => writing)
  db.close()
  if (refused !== undefined) throw refused
  const said = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "it started"
  assert.match(said, new RegExp(`Shem's Cluster protocol ${ShemCluster.PROTOCOL} cannot run beside protocol ${other}`), said)
  assert.match(said, /stop every runner, then start the new version/)
})

/** A runner over a memory store changed by `change` (its own Sharding, no sockets). */
const hostedOver = (change: (s: ShemProvider.Store["Service"]) => ShemProvider.Store["Service"]) => {
  const store = Layer.effect(ShemProvider.Store, Effect.map(Effect.service(ShemProvider.Store), change)).pipe(Layer.provide(ShemProvider.memoryStore))
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  return ShemProvider.host(counter("v1")).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.mergeAll(store, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(Logger.layer([])))
}
/** A runner over a memory store whose swaps of the protocol record are refused the first `times` times. */
const refusingMark = (times: number) => {
  const seen = { n: 0 }
  return { seen, env: hostedOver((s) => ({ ...s, swap: (k, e, n) => k === KEY && seen.n++ < times ? Effect.fail(new Error("the disk is full")) : s.swap!(k, e, n) })) }
}
const markRefused = Effect.gen(function* () {
  const never = refusingMark(1_000)
  const exit = yield* Effect.exit(Effect.scoped(Layer.build(never.env as never)))
  const said = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "it started"
  assert.match(said, /protocol record \(~protocol\) could not be written to the store: the disk is full; this runner does not start/, said)
  assert.equal(never.seen.n, 3, "three tries")
  const once = refusingMark(1)
  const n = yield* (Effect.scoped(Effect.flatMap(Layer.build(once.env as never), (ctx) =>
    Effect.provide(Actor.client(Counter)(id).add({ by: 1 }), ctx as never))) as Effect.Effect<number>)
  assert.equal(n, 1, "refused once, the runner starts on its retry and serves")
})

// (the guard itself, over a memory store, as runners of any protocol run it, at a fast pace: renewed every 50 ms,
// a mark unmoved for 500 ms gone)
const T = { refresh: 50, ttl: 500 }
const P = ShemCluster.PROTOCOL
const memory = () => Effect.runSync(Effect.scoped(Effect.map(Layer.build(ShemProvider.memoryStore), (ctx) => Context.get(ctx, ShemProvider.Store))))
/** A guard run in a scope of its own: `close` stops its runner; `lost` holds why it stopped, if it did. */
const guarded = (store: ShemProvider.Store["Service"], protocol: number) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const lost: Array<string> = []
  const exit = yield* Effect.exit(Scope.provide(scope)(ShemCluster.protocolGuardForTesting(store, protocol, T, (why) => { lost.push(why) })))
  return { exit, lost, close: Scope.close(scope, Exit.void) }
})
const mismatch = (exit: Exit.Exit<unknown, unknown>) => Exit.isFailure(exit) && /cannot run beside protocol/.test(Cause.pretty(exit.cause))

const raced = Effect.gen(function* () {
  // (each write waits 30 ms before it is made, so both runners read the record before either writes it)
  const inner = memory()
  const later = <A>(e: Effect.Effect<A, unknown>) => Effect.andThen(Effect.sleep("30 millis"), e)
  const store = { ...inner, save: (k: string, v: string) => later(inner.save(k, v)), swap: (k: string, e: string | undefined, n: string | undefined) => later(inner.swap!(k, e, n)) }
  const [a, b] = yield* Effect.all([guarded(store, P), guarded(store, P + 1)], { concurrency: 2 })
  const started = [a, b].filter((g) => Exit.isSuccess(g.exit)).length
  assert.equal(started, 1, `of two runners of protocols ${P} and ${P + 1} started at once, one starts (${started} did)`)
  assert.ok(mismatch(Exit.isSuccess(a.exit) ? b.exit : a.exit), "the other refuses, naming both protocols")
  assert.deepEqual(Object.values(marksIn(store.load(KEY))).map((m) => m.protocol), [Exit.isSuccess(a.exit) ? P : P + 1], "the record holds the one that started")
  // and two of one protocol started at once both start, each with a mark of its own
  const [c, d] = yield* Effect.all([guarded(store, Exit.isSuccess(a.exit) ? P : P + 1), guarded(store, Exit.isSuccess(a.exit) ? P : P + 1)], { concurrency: 2 })
  assert.ok(Exit.isSuccess(c.exit) && Exit.isSuccess(d.exit), "two runners of one protocol both start")
  assert.equal(Object.keys(marksIn(store.load(KEY))).length, 3, "each with a mark of its own")
  for (const g of [a, b, c, d]) yield* g.close
  assert.equal(store.load(KEY), undefined, "each removes its own mark as it stops")
})

const siblings = Effect.gen(function* () {
  const store = memory()
  const first = yield* guarded(store, P), second = yield* guarded(store, P)
  assert.ok(Exit.isSuccess(first.exit) && Exit.isSuccess(second.exit))
  yield* first.close
  assert.equal(Object.keys(marksIn(store.load(KEY))).length, 1, "the sibling's mark stays")
  const next = yield* guarded(store, P + 1)
  assert.ok(mismatch(next.exit), `a runner of protocol ${P + 1} refuses beside the sibling still running`)
  yield* second.close
  const after = yield* guarded(store, P + 1)
  assert.ok(Exit.isSuccess(after.exit), "once every runner has stopped, the new version starts")
  yield* after.close
})

const noSwap = Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.scoped(Layer.build(hostedOver((s) => { const { swap: _, ...rest } = s; return rest }) as never)))
  const said = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "it started"
  assert.match(said, /needs a store with swap \(an atomic compare and set, Store\.swap\).*this runner does not start/, said)
})

const lapsed = Effect.gen(function* () {
  const store = memory()
  // (a mark of another protocol whose runner ended without removing it: it never moves)
  yield* store.save(KEY, JSON.stringify({ runners: { gone: { protocol: P + 1, beat: 7 } } }))
  const began = performance.now()
  const g = yield* guarded(store, P)
  const took = performance.now() - began
  assert.ok(Exit.isSuccess(g.exit), "a runner starts beside a mark that has stopped moving")
  assert.ok(took >= T.ttl, `once it has seen it unmoved for the lease (${Math.round(took)} ms, lease ${T.ttl} ms)`)
  assert.deepEqual(Object.values(marksIn(store.load(KEY))).map((m) => m.protocol), [P], "and removes it as it joins")
  // a runner taken as gone (its mark removed) while another protocol's started stops at its next renewal
  yield* store.save(KEY, JSON.stringify({ runners: { newer: { protocol: P + 1, beat: 0 } } }))
  for (let i = 0; i < 40 && g.lost.length === 0; i++) yield* Effect.sleep("25 millis")
  assert.equal(g.lost.length, 1, "it stops")
  assert.match(g.lost[0]!, new RegExp(`taken as gone .* a runner of protocol ${P + 1} has started since; this runner \\(protocol ${P}\\) stops`))
  yield* Effect.sleep("200 millis")
  assert.deepEqual(Object.keys(marksIn(store.load(KEY))), ["newer"], "and does not mark itself again")
  yield* g.close
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("C1 compatible (a field added): moved by the deploy, it runs the new code; the state, an open invocation and an open stream go on under it", newestWins("compatible"))
  yield* check("C2 renamed by a transform: the same, the state read through the transform", newestWins("renamed"))
  yield* check("C2b a field removed with a transform: the same", newestWins("droppedFixed"))
  yield* check("C3 a field removed without a transform: not hosted (Unavailable), the snapshot left for a deploy that reads it", refused("dropped", "droppedFixed"))
  yield* check("C4 a field's type changed: not hosted (Unavailable), then v1 deployed back reads it", refused("incompatible", "v1"))
  yield* check("C5 a method removed: its open invocation, and a new call over HTTP, die with Unavailable; the rest goes on", removedMethod)
  yield* check("C6 a pending function call whose argument the new Schema does not read ends Unavailable", pending)
  yield* check("C7 a runner refuses to start beside a live runner of another Shem protocol, naming both and the fix", guard)
  yield* check("C8 a runner whose protocol mark the store refuses does not start, and says why; refused once, it starts on its retry", markRefused)
  yield* check("C9 two runners of different Shem protocols started at once: one starts, the other refuses; two of one protocol both start", raced)
  yield* check("C10 a runner that stops removes its own protocol mark only: a sibling still running keeps another protocol out", siblings)
  yield* check("C11 a store without swap: the runner does not start, and says why", noSwap)
  yield* check("C12 a protocol mark that stops moving lapses after the lease, by the reader's clock; a runner taken as gone stops", lapsed)
  yield* check("C13 the same key across a deploy is the same call: after its end it hears the kept end, during its run it attaches", sameKey)
}))
process.exit(failed ? 1 : 0)
