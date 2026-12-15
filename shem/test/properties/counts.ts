/**
 * Property suite: element counts across a reload (pass 113). The in-process system numbers each element an actor sends
 * (to an actor caller, `emitted`; to its own request, `sent`; to a submitted invocation's record, `toClients`) and
 * keeps it beside the sender's snapshot until the receiver holds it; then only the count (`base`) is left. A reload of
 * the sender (a restart, or a turn the store refused) must keep numbering from that count: pass 113 found that a
 * snapshot saved once the receiver held everything left the count out of `sent` and `toClients`, so the next element
 * was numbered 0 again and the receiver dropped it as one it had (a callee's sum came out 5, not 7; a receipt missed
 * the element).
 *
 * Dimensions (decision 289, every combination): the direction (an element a callee emits to an actor caller, one a
 * caller sends its actor request, one an actor emits to a submitted invocation, one a caller sends its function
 * request), the reload of the sender between its first and second element (a restart, a refused turn), what comes
 * before the reload (nothing, another turn of the sender, which sends nothing), the store (lists its ids, cannot list
 * them) and where (memory-durable over a map, SQLite).
 *
 * Oracle: the receiver hears 1 and 2, each once (a sum of 3).
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`, `SHEM_PROPERTY_FAST=1` (one case per shape).
 */
import { Cause, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Fn, Invocation, ShemProvider, Timer, Call, Method } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish, seed } from "./common.js"
import { combinations, Coverage, diagonal, dimension, rng, seedOf, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

const DIRECTIONS = ["callee emits to an actor caller", "caller sends its actor request", "actor emits to a submitted invocation", "caller sends its function request"] as const
const RELOADS = ["restart", "refused turn"] as const
const BETWEEN = ["nothing", "another turn of the sender"] as const
const STORES = ["lists its ids", "cannot list its ids"] as const
const WHERE = ["memory-durable", "SQLite"] as const
/** The sender's second element waits this long (ms): the reload comes before it. */
const LATER = 400

// the sender of a stream: one element at once, the second after a sleep
const E = Actor.define("pcnte", { methods: { watch: { emits: Schema.Number }, poke: { result: Schema.Number } } })
const e = Actor.implement(E)({
  methods: {
    watch: Method.implement(E.methods.watch)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request, emit }) => [emit(1), request.t({ millis: LATER })], response: { t: ({ emit, succeed }) => [emit(2), succeed()] } }
    }),
    poke: ({ succeed }) => [succeed(0)]
  }
})
// an actor caller of the stream, summing what it hears
const R = Actor.define("pcntr", { methods: { go: { result: Schema.Number }, result: { result: Schema.Number } } })
const r = Actor.implement(R)({
  state: Schema.Number, methods: {
    go: Method.implement(R.methods.go)({
      state: Schema.Number, calls: { s: Call.one(E.methods.watch) },
      on: {
        start: ({ request }) => ({ state: 0, do: [request.s(undefined, Actor.idFor(E)())] }),
        emitted: { s: ({ state, element }) => ({ state: state + element }) },
        response: { s: ({ state, response, succeed }) => Exit.isSuccess(response) ? [succeed(state)] : [] }
      }
    }),
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: -1 }), ended: { go: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? outcome.value : 0 }) } }
})
// a receiving actor method and function, summing what they receive until 0
const K = Actor.define("pcntk", { methods: { sum: { receives: Schema.Number, result: Schema.Number } } })
const k = Actor.implement(K)({
  methods: {
    sum: Method.implement(K.methods.sum)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    })
  }
})
const Sum = Fn.define("pcntsum", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() => Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))
// a caller sending its request one element at once, then the second and the end after a sleep
const P = Actor.define("pcntp", { methods: { actor: { result: Schema.Number }, fn: { result: Schema.Number }, poke: { result: Schema.Number }, result: { result: Schema.Number } } })
const p = Actor.implement(P)({
  state: Schema.Number, methods: {
    actor: Method.implement(P.methods.actor)({
      calls: { s: Call.one(K.methods.sum), t: Call.one(Timer.Sleep), u: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.s(undefined, Actor.idFor(K)()), request.t({ millis: 20 })],
        response: {
          t: ({ calls, send, request }) => [...(calls.s ? [send(calls.s, 1)] : []), request.u({ millis: LATER })],
          u: ({ calls, send }) => calls.s ? [send(calls.s, 2), send(calls.s, 0)] : [],
          s: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : []
        }
      }
    }),
    fn: Method.implement(P.methods.fn)({
      calls: { s: Call.one(Sum), t: Call.one(Timer.Sleep), u: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.s(undefined), request.t({ millis: 20 })],
        response: {
          t: ({ calls, send, request }) => [...(calls.s ? [send(calls.s, 1)] : []), request.u({ millis: LATER })],
          u: ({ calls, send }) => calls.s ? [send(calls.s, 2), send(calls.s, 0)] : [],
          s: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : []
        }
      }
    }),
    poke: ({ succeed }) => [succeed(0)],
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: -1 }), ended: { actor: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? outcome.value : 0 }), fn: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? outcome.value : 0 }) } }
})

interface Case { readonly direction: string; readonly reload: string; readonly between: string; readonly store: string; readonly where: string }
type StoreService = ShemProvider.Store["Service"]
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const quiet = <X, Er>(body: Effect.Effect<X, Er>): Effect.Effect<X, Er> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})

const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.suspend(() => {
  const dir = cs.where === "SQLite" ? tempDir(join(scratch, "shem-counts-")) : undefined
  return quiet(Effect.scoped(Effect.gen(function* () {
    const m = new Map<string, string>()
    let records: string | undefined
    const inner: StoreService = dir
      ? Context.get(yield* Layer.build(ShemProvider.sqliteStore(join(dir, "shem.db"))), ShemProvider.Store)
      : { save: (key, v) => Effect.sync(() => { m.set(key, v) }), load: (key) => m.get(key), ids: () => [...m.keys()], remove: (key) => Effect.sync(() => { m.delete(key) }), saveClients: (j) => Effect.sync(() => { records = j }), loadClients: () => records }
    // (the sender: the actor whose second element follows the reload)
    const sender = cs.direction === "callee emits to an actor caller" ? "pcnte/" : cs.direction === "actor emits to a submitted invocation" ? "pcnte/" : "pcntp/"
    const st = { refuseNext: false, refused: 0, laterDue: Number.POSITIVE_INFINITY }
    // (the turn refused is the sender's first save once its LATER sleep is due, read from the sleep's timer as the
    // store is given it: a time the provider sets, not this check. Armed after a fixed wait, a loaded machine's sender
    // had already saved that turn, and nothing was refused)
    const noteTimers = (key: string, v: string) => {
      if (v === "" || !(key.startsWith("~timer/") || key === "~timers")) return
      const ts = (key === "~timers" ? JSON.parse(v) : [JSON.parse(v)]) as ReadonlyArray<{ readonly at: number; readonly to: { readonly kind: string; readonly actor?: string } }>
      for (const t of ts) if (t.to.kind === "actor" && sender === `${t.to.actor}/` && t.at >= Date.now() + LATER / 2) st.laterDue = Math.min(st.laterDue, t.at)
    }
    const store: StoreService = {
      save: (key, v) => Effect.suspend(() => {
        noteTimers(key, v)
        if (st.refuseNext && key.startsWith(sender) && Date.now() >= st.laterDue) { st.refuseNext = false; st.refused++; throw new Error("the store is busy") }
        return inner.save(key, v)
      }),
      load: (key) => inner.load(key),
      ...(cs.store === "lists its ids" ? { ids: () => inner.ids?.() ?? [], remove: (key: string) => inner.remove?.(key) ?? Effect.void } : {}),
      saveClients: (j) => inner.saveClients?.(j) ?? Effect.void, loadClients: () => inner.loadClients?.()
    }
    const env = () => ShemProvider.host(e, r, k, p).pipe(Layer.provide(sum), Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(Logger.layer([])))
    // (the store refuses the sender's next turn once its sleep is due: the sleep's end, which sends the second element)
    if (cs.reload === "refused turn") st.refuseNext = true
    const scope1 = yield* Scope.make()
    const ctx1 = yield* Layer.buildWithScope(env(), scope1)
    type Ctx = typeof ctx1
    const poke = (ctx: Ctx) => sender === "pcnte/"
      ? Effect.provide(Actor.client(E)().poke(), ctx)
      : Effect.provide(Actor.client(P)().poke(), ctx)
    /** What the receiver heard, once it has heard the end (or after 3 s). */
    type Hear = (ctx: Ctx) => Effect.Effect<ReadonlyArray<number>, unknown>
    const polled = (read: (ctx: Ctx) => Effect.Effect<number, unknown>): Hear => (ctx) => Effect.gen(function* () {
      for (let t = 0; t < 3000; t += 50) { const v = yield* read(ctx); if (v !== -1) return [v]; yield* Effect.sleep(50) }
      return [-1]
    })
    const rResult = polled((ctx) => Effect.provide(Actor.client(R)().result(), ctx))
    const pResult = polled((ctx) => Effect.provide(Actor.client(P)().result(), ctx))
    const hear: Hear =
      cs.direction === "callee emits to an actor caller" ? yield* Effect.as(Effect.provide(Actor.client(R)().go.trigger(), ctx1), rResult)
      : cs.direction === "caller sends its actor request" ? yield* Effect.as(Effect.provide(Actor.client(P)().actor.trigger(), ctx1), pResult)
      : cs.direction === "caller sends its function request" ? yield* Effect.as(Effect.provide(Actor.client(P)().fn.trigger(), ctx1), pResult)
      : yield* Effect.map(Effect.provide(Actor.client(E)().watch.submit(), ctx1),
        (x): Hear => (ctx) => Effect.provide(Effect.timeout(Effect.flatMap(Invocation.attach(E)(x), (call) => Ch.runCollect(call)), "3 seconds"), ctx))
    // (the first element is sent and held by its receiver)
    yield* Effect.sleep(120)
    if (cs.between === "another turn of the sender") yield* poke(ctx1)
    let heard: Exit.Exit<ReadonlyArray<number>, unknown>
    if (cs.reload === "refused turn") {
      // (and nothing else reaches the sender before it: the sleep ends, its turn is refused and retried)
      yield* Effect.sleep(LATER + 300)
      heard = yield* Effect.exit(hear(ctx1))
      yield* Scope.close(scope1, Exit.void)
      if (st.refused !== 1) return fail(`the control: the store refused ${st.refused} turns of the sender, not 1`)
    } else {
      yield* Scope.close(scope1, Exit.void)
      const scope2 = yield* Scope.make()
      const ctx2 = yield* Layer.buildWithScope(env(), scope2)
      yield* poke(ctx2)   // (a store that cannot list its ids: the sender resumes on first use)
      heard = yield* Effect.exit(hear(ctx2))
      yield* Scope.close(scope2, Exit.void)
    }
    if (Exit.isFailure(heard)) return fail(`the receiver did not end: ${String(heard.cause).split("\n")[0]}`)
    const got = heard.value
    const total = got.length === 1 ? got[0] : got.reduce((a, b) => a + b, 0)
    if (cs.direction === "actor emits to a submitted invocation" ? [...got].sort().join(",") !== "1,2" : total !== 3)
      return fail(`the receiver heard ${JSON.stringify(got)}, not 1 and 2 once each`)
    return undefined
  }))).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n")[0]}`))), Effect.ensuring(Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })))
})

const fast = process.env.SHEM_PROPERTY_FAST === "1"
finish(Effect.gen(function* () {
  const dims = [dimension("direction", DIRECTIONS), dimension("reload", RELOADS), dimension("between", BETWEEN), dimension("store", STORES), dimension("where", WHERE)]
  const cov = new Coverage("counts", dims)
  const rows = fast ? diagonal(dims) : combinations(dims, 200, rng(seedOf(`${seed}:counts`)))
  yield* shapePass("counts: an element its sender sends after a reload (a restart, a refused turn), once the receiver held the earlier ones, is heard, each once", cov, rows,
    (row): Case => ({ direction: row["direction"]!, reload: row["reload"]!, between: row["between"]!, store: row["store"]!, where: row["where"]! }),
    runCase, (x) => `${x.direction} / ${x.reload} / ${x.between} / ${x.store} / ${x.where}`)
  cov.report()
}))
