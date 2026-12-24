/**
 * Property suite: receipts across a refused client-record save (pass 112). A submitted invocation's elements and
 * outcome reach its client record, saved for receipts (its own entry, `~receipt/<handle>`). The store refuses one such save; then the
 * process dies at once (every later write lost) or lives on; then a new provider is built over the same store, and the
 * receipt is attached there. The receipt must end, with success, and hear each element once (pass 112 found both lost:
 * the refused save was only logged, and nothing but memory held what it carried).
 *
 * Dimensions (decision 289, every combination): the method (one value in one turn, one value after a timer, a stream
 * of two elements with a timer between, a stream of two elements in one turn), the refused save (the first that holds
 * something new, the one holding the outcome), what follows (the process dies at once, it lives on), the store (lists
 * its ids, cannot list them), where (memory-durable over a map, SQLite) and what comes between the refusal and the
 * restart (nothing; another turn of the actor, which sends the record nothing: pass 113 found that turn's snapshot left
 * out the count of what the record held, so the stream's next element, after the restart, was numbered 0 and dropped).
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`, `SHEM_PROPERTY_FAST=1` (one case per shape).
 */
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish, seed } from "./common.js"
import { combinations, Coverage, diagonal, dimension, rng, seedOf, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

const METHODS = ["one value, one turn", "one value, after a timer", "a stream, a timer between", "a stream, one turn"] as const
const SAVES = ["the first holding something new", "the one holding the outcome"] as const
const AFTER = ["the process dies at once", "the process lives on"] as const
const STORES = ["lists its ids", "cannot list its ids"] as const
const WHERE = ["memory-durable", "SQLite"] as const
const BETWEEN = ["nothing", "another turn of the actor"] as const

const R = Actor.define("prrec", {
  methods: {
    one: { argument: { by: Schema.Number }, result: Schema.Number },
    later: { result: Schema.Number },
    timed: { emits: Schema.Number },
    burst: { emits: Schema.Number },
    total: { result: Schema.Number }
  }
})
const r = Actor.implement(R)({
  state: Schema.Number, methods: {
    one: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    later: Method.implement(R.methods.later)({ calls: { t: Call.one(Timer.Sleep) }, on: { start: ({ request }) => [request.t({ millis: 30 })], response: { t: ({ succeed }) => [succeed(7)] } } }),
    timed: Method.implement(R.methods.timed)({ calls: { t: Call.one(Timer.Sleep) }, on: { start: ({ request, emit }) => [emit(1), request.t({ millis: 400 })], response: { t: ({ emit, succeed }) => [emit(2), succeed()] } } }),
    burst: Method.implement(R.methods.burst)({ on: { start: ({ emit, succeed }) => [emit(1), emit(2), succeed()] } }),
    total: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
interface Case { readonly method: string; readonly save: string; readonly after: string; readonly store: string; readonly where: string; readonly between: string }
type StoreService = ShemProvider.Store["Service"]
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})

const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.suspend(() => {
  const dir = cs.where === "SQLite" ? tempDir(join(scratch, "shem-receipts-")) : undefined
  return quiet(Effect.scoped(Effect.gen(function* () {
    const m = new Map<string, string>()
    let records: string | undefined
    const inner: StoreService = dir
      ? Context.get(yield* Layer.build(ShemProvider.sqliteStore(join(dir, "shem.db"))), ShemProvider.Store)
      : { save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k), ids: () => [...m.keys()], remove: (k) => Effect.sync(() => { m.delete(k) }), saveClients: (j) => Effect.sync(() => { records = j }), loadClients: () => records }
    const st = { armed: true, refused: 0, dead: false }
    const holdsNew = (j: string) => cs.save === "the one holding the outcome" ? j.includes("\"outcome\"") : j.includes("\"outcome\"") || /"elements":\[[^\]]/.test(j)
    const alive = <X extends Array<unknown>>(f: (...a: X) => Effect.Effect<void, unknown>) => (...a: X) => Effect.suspend(() => st.dead ? Effect.void : f(...a))
    // (a record is its own entry, `~receipt/<handle>`, ticket 32: the store refuses one of its saves)
    const store: StoreService = {
      save: alive((k: string, v: string) => {
        if (k.startsWith("~receipt") && st.armed && holdsNew(v)) { st.armed = false; st.refused++; if (cs.after === "the process dies at once") st.dead = true; throw new Error("the store is busy") }
        return inner.save(k, v)
      }),
      load: (k) => inner.load(k),
      ...(cs.store === "lists its ids" ? { ids: () => inner.ids?.() ?? [], remove: alive((k: string) => inner.remove?.(k) ?? Effect.void) } : {}),
      saveClients: alive((j: string) => inner.saveClients?.(j) ?? Effect.void),
      loadClients: () => inner.loadClients?.()
    }
    const env = () => ShemProvider.host(r).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(Logger.layer([])))
    const scope1 = yield* Scope.make()
    const ctx1 = yield* Layer.buildWithScope(env(), scope1)
    const c1 = Actor.client(R)()
    type Heard = { readonly elements: ReadonlyArray<number>; readonly value: unknown }
    type Hear = (ctx: typeof ctx1) => Effect.Effect<Heard, unknown>
    const one = (v: unknown): Heard => ({ elements: [], value: v })
    const many = (es: ReadonlyArray<number>): Heard => ({ elements: es, value: undefined })
    const submitted: Effect.Effect<Hear, unknown, Actor.ClientRequirements<typeof R>> =
      cs.method === "one value, one turn" ? Effect.map(c1.one.submit({ by: 5 }), (x): Hear => (ctx) => Effect.provide(Effect.map(Effect.flatMap(Invocation.attach(R)(x), (call) => call), one), ctx))
      : cs.method === "one value, after a timer" ? Effect.map(c1.later.submit(), (x): Hear => (ctx) => Effect.provide(Effect.map(Effect.flatMap(Invocation.attach(R)(x), (call) => call), one), ctx))
      : cs.method === "a stream, a timer between" ? Effect.map(c1.timed.submit(), (x): Hear => (ctx) => Effect.provide(Effect.map(Effect.flatMap(Invocation.attach(R)(x), (call) => Ch.runCollect(call)), many), ctx))
      : Effect.map(c1.burst.submit(), (x): Hear => (ctx) => Effect.provide(Effect.map(Effect.flatMap(Invocation.attach(R)(x), (call) => Ch.runCollect(call)), many), ctx))
    const hear = yield* Effect.provide(submitted, ctx1)
    // (until the refusal falls; then at once, or once a retry had time to land)
    for (let t = 0; t < 1000 && st.refused === 0; t += 5) yield* Effect.sleep(5)
    if (cs.after === "the process lives on") yield* Effect.sleep(250)
    // (before the stream's timer, 400 ms, ends)
    if (cs.between === "another turn of the actor") yield* Effect.provide(c1.total(), ctx1)
    yield* Scope.close(scope1, Exit.void)
    st.dead = false
    const scope2 = yield* Scope.make()
    const ctx2 = yield* Layer.buildWithScope(env(), scope2)
    const c2 = Actor.client(R)()
    yield* Effect.provide(c2.total(), ctx2)   // (a store that cannot list its ids: the actor resumes on first use)
    const heard = yield* Effect.exit(Effect.timeout(hear(ctx2), "3 seconds"))
    yield* Scope.close(scope2, Exit.void)
    if (st.refused !== 1) return fail(`the control: the store refused ${st.refused} record saves, not 1`)
    if (Exit.isFailure(heard)) return fail(`the receipt attached after the restart did not end with success: ${String(heard.cause).split("\n")[0]}`)
    const { elements, value } = heard.value
    const streams = cs.method.startsWith("a stream")
    if (streams && [...elements].sort().join(",") !== "1,2") return fail(`the receipt heard elements ${JSON.stringify(elements)}, not 1 and 2 once each`)
    if (cs.method === "one value, one turn" && value !== 5) return fail(`the receipt's outcome ${String(value)}`)
    if (cs.method === "one value, after a timer" && value !== 7) return fail(`the receipt's outcome ${String(value)}`)
    return undefined
  }))).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n")[0]}`))), Effect.ensuring(Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })))
})

const fast = process.env.SHEM_PROPERTY_FAST === "1"
finish(Effect.gen(function* () {
  const dims = [dimension("method", METHODS), dimension("refused save", SAVES), dimension("after", AFTER), dimension("store", STORES), dimension("where", WHERE), dimension("between", BETWEEN)]
  const cov = new Coverage("receipts", dims)
  const rows = fast ? diagonal(dims) : combinations(dims, 200, rng(seedOf(`${seed}:receipts`)))
  yield* shapePass("receipts: a submitted invocation whose client-record save the store refused (the process dying at once, or not) answers its receipt after a restart, with each element once", cov, rows,
    (row): Case => ({ method: row["method"]!, save: row["refused save"]!, after: row["after"]!, store: row["store"]!, where: row["where"]!, between: row["between"]! }),
    runCase, (x) => `${x.method} / ${x.save} / ${x.after} / ${x.store} / ${x.where} / ${x.between}`)
  cov.report()
}))
