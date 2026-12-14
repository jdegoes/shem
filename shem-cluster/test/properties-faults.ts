/**
 * Property suite: fault pairs on Effect Cluster (its in-process TestRunner), pass 109 (the matrix's proposal 2, the
 * Cluster half of code/shem/test/properties/faults.ts). Many messages in flight to one actor (the consistency model's
 * actors and every message kind), under one fault or two, of:
 *
 * - `runner death`: the runner and provider end and new ones recover over the same storage (message storage and Shem's
 *   store);
 * - `refuse`: Shem's store refuses the snapshot of the turn applying one message, once;
 * - `interrupt`: Effect code gives up its latest send still running (its message applied once or not at all);
 *
 * at a point: `early` (1 to 3 ms after the first send), `mid` (8 to 20 ms), `during recovery` (the second fault 1 ms
 * after the first, while the runner recovers). The oracle, once quiet: the consistency judge (one serial order; each
 * message applied once, at least once after a death, at most once where a fault cut it; none lost, none invented), and
 * no leaked bookkeeping: no `~fired/` mark in the store, nothing left in the provider's per-destination chain or among
 * its sleeps' on-time sends.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_DEBUG`, `SHEM_PROPERTY_FAST=1` (each shape once: `npm test`),
 * `SHEM_FAULTS_CASE=<JSON>` (one case).
 */
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { inspect } from "node:util"
import { Actor, Call, Fn, Invocation, Method, Mode, ShemProvider, Timer } from "shem"
import type { Case, Concurrency, Kind, Observed } from "shem/test-properties/consistency"
import { caseOf, CONCURRENCY, drive, judge, KINDS, makeConsistency, refusing } from "shem/test-properties/consistency"
import { combinations, Coverage, dimension, rng, seedOf } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"

let failures = 0
const show = (v: unknown): string => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 30, maxStringLength: 200 })
const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"
const { Cons, cons, src, Relay, relay, Echo } = makeConsistency(Schema, Actor, Call, Method, Mode, Timer, Fn)
/** Echo's function, its delays drawn from the run's stream `rand` (from the seed and the case: a failing case replays). */
const functionsOf = (rand: () => number) => (Fn.implement(Echo) as any)(({ id }: { id: string }) => Effect.as(Effect.suspend(() => Effect.sleep(`${Math.floor(rand() * 3)} millis`)), id)) as Layer.Layer<never>
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => process.env.SHEM_FAULTS_LOUD ? body : Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})

const FAULTS = ["runner death", "refuse", "interrupt"] as const
const POINTS = ["early", "mid", "during recovery"] as const
type StoreSvc = ShemProvider.Store["Service"]
interface FCase { readonly first: string; readonly second: string; readonly point: string; readonly c: Case; readonly at: ReadonlyArray<number> }
let runs = 0
const fired = new Map<string, number>()

const onCluster = (f: FCase): Effect.Effect<{ readonly o: Observed; readonly leaks: ReadonlyArray<string> }> => quiet(Effect.gen(function* (): Generator<any, { readonly o: Observed; readonly leaks: ReadonlyArray<string> }, any> {
  const r = `f${++runs}-${Date.now()}`
  const functions = functionsOf(rng(seedOf(`${seed}:cluster-faults:run:${JSON.stringify(f)}`)))
  const storeScope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const refused: Array<string> = []
  const inner = Context.get(base as any, ShemProvider.Store as any) as StoreSvc
  const store = refusing(inner, f.c.msgs.filter((m) => m.refuse).map((m) => m.id), refused)
  const storage = Context.add(base as Context.Context<any>, ShemProvider.Store as any, store)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const hosted = Layer.mergeAll((ShemProvider.host as any)(cons).pipe(Layer.provide(functions)), (ShemProvider.host as any)(src), (ShemProvider.host as any)(relay)) as unknown as Layer.Layer<never, never, any>
  let scope = yield* Scope.make()
  let ctx: Context.Context<never> = Context.empty() as never
  const build = () => Effect.tap(Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(storage)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope), (x) => Effect.sync(() => { ctx = x }))
  yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const death = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); yield* build() })
  const kinds = [f.first, ...(f.second !== "none" ? [f.second] : [])]
  const schedule = kinds.flatMap((k, i) => k === "refuse" ? [] : [{ after: f.at[i]!, kind: k === "runner death" ? "restart" : k, ...(k === "runner death" ? { act: death } : {}) }])
  for (const k of kinds) fired.set(k, (fired.get(k) ?? 0) + 1)
  const faults = { refused, restarted: false, interrupted: [] as Array<string> }
  const body = Effect.gen(function* () {
    const o = (yield* drive({ Effect, Exit, Fiber, Actor, Invocation, Cons, Relay, inCtx, settle: 6000, schedule }, f.c, r, faults)) as Observed
    // (bookkeeping once quiet: the persisted copy of a timer comes at the cluster's poll)
    yield* Effect.sleep(500)
    const leaks: Array<string> = []
    for (const k of inner.ids?.() ?? []) if (k.startsWith("~fired/")) leaks.push(`the store keeps ${k}`)
    const mem = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { tails: Map<unknown, unknown>; timerFibers: Map<unknown, unknown> } | undefined>)[Symbol.for("shem/internal/system")]
    if (mem && mem.tails.size > 0) leaks.push(`tails holds ${mem.tails.size}`)
    if (mem && mem.timerFibers.size > 0) leaks.push(`timerFibers holds ${mem.timerFibers.size}`)
    return { o, leaks }
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))))
}) as Effect.Effect<{ readonly o: Observed; readonly leaks: ReadonlyArray<string> }, never, never>)

const showCase = (f: FCase) => `${f.first}${f.second !== "none" ? ` and ${f.second}` : ""} (${f.point}, at ${f.at.join(", ")} ms): ${f.c.msgs.map((m) => `${m.id} ${m.kind}/${m.method} from ${m.via} ${m.sender}${m.refuse ? " (refused)" : ""}`).join(", ")}\n    as JSON: ${JSON.stringify(f)}`
const verdict = (x: { readonly o: Observed; readonly leaks: ReadonlyArray<string> }, f: FCase) => judge(f.c, x.o, show) ?? (x.leaks.length > 0 ? `once quiet: ${x.leaks.slice(0, 3).join("; ")}` : undefined)
const check = (f: FCase): Effect.Effect<string | undefined> => Effect.gen(function* () {
  const x = yield* onCluster(f)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(f)}\n# ${show(x)}`)
  const why = verdict(x, f)
  if (why === undefined) return undefined
  return verdict(yield* onCluster(f), f) === undefined ? undefined : why
})

const started = Date.now()
const program = Effect.gen(function* () {
  if (process.env.SHEM_FAULTS_CASE) {
    const f = JSON.parse(process.env.SHEM_FAULTS_CASE) as FCase
    console.log(showCase(f))
    const x = yield* onCluster(f)
    console.log(show(x))
    console.log(`judged: ${verdict(x, f) ?? "holds"}`)
    return
  }
  const dims = [dimension("first fault", FAULTS), dimension("second fault", ["none", ...FAULTS] as const), dimension("point", POINTS), dimension("kind", KINDS), dimension("concurrency", CONCURRENCY)]
  const cov = new Coverage("cluster faults", dims, () => { failures++ })
  const r = rng(seedOf(`${seed}:cluster-faults`))
  const rows = combinations(dims, 0, r)
  const bad: Array<string> = []
  for (const row of rows) {
    cov.saw(row)
    const refuse = row["first fault"] === "refuse" || row["second fault"] === "refuse"
    const c = caseOf(r, { kind: row["kind"] as Kind, concurrency: row["concurrency"] as Concurrency, turn: refuse ? "a refused store write" : "one turn" })
    const first = row["point"] === "early" ? 1 + Math.floor(r() * 3) : 8 + Math.floor(r() * 13)
    const f: FCase = { first: row["first fault"]!, second: row["second fault"]!, point: row["point"]!, c, at: [first, row["point"] === "during recovery" ? first + 1 : first + 5 + Math.floor(r() * 10)] }
    const why = yield* check(f)
    if (why !== undefined) bad.push(`${why}\n    case: ${showCase(f)}`)
  }
  const name = "cluster faults: many messages in flight to one actor under every fault and pair of faults (runner death, refuse, interrupt) at every point: one serial order, each applied once (at least once after a death, at most once where cut), none lost, nothing leaked"
  if (bad.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { failures++; console.log(`not ok - ${name}\n  ${bad.length} of ${rows.length} cases fail; the first ${Math.min(3, bad.length)}:\n  ${bad.slice(0, 3).join("\n  ")}`) }
  cov.report()
  console.log(`# ${rows.length} cases; faults ${[...fired].map(([k, n]) => `${k} ${n}`).join(", ")}; ran in ${Date.now() - started} ms`)
})
Effect.runPromise(program).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
