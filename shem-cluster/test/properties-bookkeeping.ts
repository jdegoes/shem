/**
 * Property suite: bookkeeping on Effect Cluster (its in-process TestRunner), the Cluster half of the real-provider pass
 * of code/shem/test/properties/bookkeeping.ts (pass 109). Effect code makes `bkk`'s `go` (a call, a trigger, a
 * call triggered at a time, a submission and its attachment) again and again, `go` making one request of a kind (a call to an
 * actor, a stream, a function call, a triggered request, a sleep) ended one way (answered, the caller interrupts it, the
 * callee fails or crashes, the caller's invocation ends with it open), also with the runner and provider rebuilt over
 * the same storage mid-way. Once quiet, after `N1` rounds and again after `N2`:
 *
 * - what the provider keeps in memory about sends and timers is empty (its per-destination hand-over chain, `tails`,
 *   and the on-time sends of sleeps, `timerFibers`);
 * - the store holds the same keys after `N2` rounds as after `N1`, but for what the provider documents it keeps for
 *   ever (a submitted call's callee, `~callee/`, and its elements and end, `~call/`, which back its receipt; a call
 *   from Effect code's record and creation records, once kept too, are collected, ticket 10), and
 *   about the same bytes: no per-message growth (pass 109: every timer left a `~fired/` mark, decision 292).
 *
 * The actors are Shem's own (`shem/test-properties/bookkeeping`), as are the shapes helpers.
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_FAST=1` (each shape once: `npm test`).
 */
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Call, Fn, Invocation, Method, Mode, ShemProvider, Timer } from "shem"
import { ENDS, KINDS, makeBookkeeping } from "shem/test-properties/bookkeeping"
import { combinations, Coverage, diagonal, dimension, rng, seedOf } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"

let failures = 0
const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"
const { K, c, k, fnImplementation } = makeBookkeeping(Schema, Actor, Call, Method, Mode, Timer, Fn)
const functions = fnImplementation(Effect) as Layer.Layer<never>
const WHERE = ["Effect Cluster", "Effect Cluster restarted mid-way"] as const
const FORMS = ["call", "trigger", "triggerAt", "submit and attach"] as const
const N1 = 2, N2 = 5
type StoreSvc = ShemProvider.Store["Service"]
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
/** Keys the provider documents it keeps for ever: a submitted call's records, which back its receipt (its callee, and
 *  its elements and end), as memory and SQLite keep a receipt's. (A call's record from Effect code, and an actor's
 *  creation record, once kept too, are collected: ticket 10.) */
const kept = (store: StoreSvc, key: string) => key.startsWith("~callee/")
  || (key.startsWith("~call/") && store.load(`~callee/${key.slice("~call/".length).split("/")[0]}`) !== undefined)
  // (an attached caller's lease on a record kept, deleted with it, ticket 32)
  || (key.startsWith("~rlease/") && store.load(`~callee/${key.slice("~rlease/".length)}`) !== undefined)

interface Row { readonly where: string; readonly form: string; readonly kind: string; readonly end: string }
const onCluster = (row: Row): Effect.Effect<string | undefined> => quiet(Effect.gen(function* (): Generator<any, string | undefined, any> {
  const storeScope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as StoreSvc
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const hosted = Layer.mergeAll((ShemProvider.host as any)(c).pipe(Layer.provide(functions)), (ShemProvider.host as any)(k).pipe(Layer.provide(functions))) as unknown as Layer.Layer<never, never, any>
  let scope = yield* Scope.make()
  let ctx: Context.Context<never>
  const build = () => Effect.tap(Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(base)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope), (x) => Effect.sync(() => { ctx = x }))
  yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); yield* build() })
  const internals = () => (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { tails: Map<unknown, unknown>; timerFibers: Map<unknown, unknown>; waitingCalls?: Set<unknown> } | undefined>)[Symbol.for("shem/internal/system")]
  const round = Effect.gen(function* () {
    const arg = { kind: row.kind, end: row.end }
    const kc = (Actor.client as any)(K)() as any
    const go = row.form === "call" ? kc.go(arg)
      : row.form === "trigger" ? kc.go.trigger(arg)
      : row.form === "triggerAt" ? kc.go.triggerAt(new Date(Date.now() + 2), arg)
      : Effect.flatMap(kc.go.submit(arg), (receipt: unknown) => inCtx(Effect.flatMap(Invocation.attach(K)(receipt as never) as Effect.Effect<any, unknown, any>, (x: any) => x)))
    const f = yield* Effect.forkDetach(Effect.timeout(inCtx(go), "6 seconds"))
    if (row.where === "Effect Cluster restarted mid-way") { yield* Effect.sleep(5); yield* restart }
    yield* Effect.exit(Fiber.await(f))
    yield* Effect.sleep(row.form === "call" || row.form === "submit and attach" ? 50 : 300)
  })
  const probe = Effect.gen(function* () {
    // (quiet: a persisted timer's copy comes at the cluster's poll, every 200 ms)
    yield* Effect.sleep(700)
    const open: Array<string> = []
    const mem = internals()
    if (mem === undefined) open.push("the provider shows nothing of what it keeps in memory")
    else {
      if (mem.tails.size > 0) open.push(`tails holds ${mem.tails.size}`)
      if (mem.timerFibers.size > 0) open.push(`timerFibers holds ${mem.timerFibers.size}`)
      if ((mem.waitingCalls?.size ?? 0) > 0) open.push(`waitingCalls holds ${mem.waitingCalls!.size}`)
    }
    const keys = (store.ids?.() ?? []).filter((x) => !kept(store, x)).sort()
    const bytes = keys.reduce((n, x) => n + x.length + (store.load(x) ?? "").length, 0)
    for (const x of keys) if (x.startsWith("~fired/")) open.push(`the store keeps ${x}`)
    return { open, keys, bytes }
  })
  const body = Effect.gen(function* (): Generator<any, string | undefined, any> {
    for (let i = 0; i < N1; i++) yield* round
    const p1 = yield* probe
    for (let i = N1; i < N2; i++) yield* round
    const p2 = yield* probe
    const why: Array<string> = []
    if (p1.open.length > 0) why.push(`after ${N1}: ${p1.open.slice(0, 4).join("; ")}`)
    if (p2.open.length > 0) why.push(`after ${N2}: ${p2.open.slice(0, 4).join("; ")}`)
    const added = p2.keys.filter((x) => !p1.keys.includes(x))
    if (added.length > 0) why.push(`the store grew by ${added.length} key(s) in ${N2 - N1} more rounds: ${added.slice(0, 4).join(", ")}`)
    // (an entity's `seen` grows to its cap of 64 ids, each about 40 bytes; otherwise counters and ids change length)
    if (p2.bytes - p1.bytes > 3000) why.push(`the store grew by ${p2.bytes - p1.bytes} bytes in ${N2 - N1} more rounds (from ${p1.bytes})`)
    return why.length === 0 ? undefined : why.join("; ")
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))))
}) as Effect.Effect<string | undefined, never, never>)

const fast = process.env.SHEM_PROPERTY_FAST === "1"
const started = Date.now()
Effect.runPromise(Effect.gen(function* () {
  const dims = [dimension("where", WHERE), dimension("Effect code's form", FORMS), dimension("request", KINDS), dimension("how it ends", ENDS)]
  const cov = new Coverage("cluster bookkeeping", dims, () => { failures++ })
  const rows = fast ? diagonal(dims) : combinations(dims, 0, rng(seedOf(`${seed}:cluster-bookkeeping`)))
  const bad: Array<string> = []
  for (const row of rows) {
    cov.saw(row)
    const r: Row = { where: row["where"]!, form: row["Effect code's form"]!, kind: row["request"]!, end: row["how it ends"]! }
    const why = yield* onCluster(r)
    if (why !== undefined) bad.push(`${Object.values(r).join(" / ")}\n    why: ${why}`)
  }
  const name = `cluster bookkeeping: every form of call, request and end on the TestRunner (restarted mid-way): once quiet, nothing kept in memory about sends or timers, and the store the same keys (but receipts) and about the same bytes after ${N2} rounds as after ${N1}`
  if (bad.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { failures++; console.log(`not ok - ${name}\n  ${bad.length} of ${rows.length} cases fail; the first ${Math.min(3, bad.length)}:\n  ${bad.slice(0, 3).join("\n  ")}`) }
  cov.report()
  console.log(`# ${rows.length} cases; ran in ${Date.now() - started} ms`)
})).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
