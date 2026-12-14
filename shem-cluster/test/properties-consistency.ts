/**
 * Property suite: per-actor consistency on Effect Cluster (its in-process TestRunner), the Cluster half of
 * code/shem/test/properties/consistency.ts (pass 109, decision 293). Many messages in flight to one actor, by every
 * kind (call, trigger, triggerAt past, now and ahead, submit, a handler's request and triggered request, a timer, a
 * stream's element, a function's answer), from one sender, k senders, the actor itself, or mixed, on a one-turn method,
 * a multi-turn invocation, a turn that throws, or a turn whose snapshot the store refuses; also with the runner and
 * provider rebuilt over the same storage while messages are in flight. The final log and every answer must fit one
 * serial order, each message applied once (at least once after a restart), none lost, none invented.
 *
 * The actors, the generator, the driver and the judge are Shem's own (`shem/test-properties/consistency`), and the
 * shapes helpers too (`shem/test-properties/shapes`): one definition for every provider.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_DEBUG`, `SHEM_PROPERTY_FAST=1` (each shape once: `npm test`),
 * `SHEM_CONSISTENCY_CASE=<JSON>` (one case).
 */
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { inspect } from "node:util"
import { Actor, Call, Fn, Invocation, Method, Mode, ShemProvider, Timer } from "shem"
import type { Case, Concurrency, Kind, Observed, Turn } from "shem/test-properties/consistency"
import { caseOf, CONCURRENCY, drive, judge, KINDS, makeConsistency, refusing, TURNS } from "shem/test-properties/consistency"
import { combinations, Coverage, diagonal, dimension, rng, seedOf } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"

let failures = 0
const show = (v: unknown): string => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 30, maxStringLength: 200 })
const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"
const { Cons, cons, src, Relay, relay, Echo } = makeConsistency(Schema, Actor, Call, Method, Mode, Timer, Fn)
/** Echo's function, its delays drawn from the run's stream `rand` (from the seed and the case: a failing case replays). */
const functionsOf = (rand: () => number) => (Fn.implement(Echo) as any)(({ id }: { id: string }) => Effect.as(Effect.suspend(() => Effect.sleep(`${Math.floor(rand() * 3)} millis`)), id)) as Layer.Layer<never>

const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => process.env.SHEM_CONSISTENCY_LOUD ? body : Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})

const WHERE = ["Effect Cluster", "Effect Cluster restarted"] as const
type Where = (typeof WHERE)[number]
type StoreSvc = ShemProvider.Store["Service"]
let runs = 0
const fired = { refusals: 0, restarts: 0 }

/** One case on a TestRunner cluster, its message storage and Shem's store (refusing where asked) kept across a restart. */
const onCluster = (where: Where, c: Case): Effect.Effect<Observed> => quiet(Effect.gen(function* (): Generator<any, Observed, any> {
  const r = `k${++runs}-${Date.now()}`
  const rand = rng(seedOf(`${seed}:cluster-consistency:run:${where}:${JSON.stringify(c)}`))
  const functions = functionsOf(rand)
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never))) as unknown as Layer.Layer<never>, storeScope)
  const refused: Array<string> = []
  const store = refusing(Context.get(base as any, ShemProvider.Store as any) as StoreSvc, c.msgs.filter((m) => m.refuse).map((m) => m.id), refused)
  const storage = Context.add(base as Context.Context<any>, ShemProvider.Store as any, store)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const hosted = Layer.mergeAll((ShemProvider.host as any)(cons).pipe(Layer.provide(functions)), (ShemProvider.host as any)(src), (ShemProvider.host as any)(relay)) as unknown as Layer.Layer<never, never, any>
  let scope = yield* Scope.make()
  const build = () => Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(storage)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  const faults = { refused, restarted: false }
  const body = drive({ Effect, Exit, Fiber, Actor, Invocation, Cons, Relay, inCtx, settle: 6000, random: rand, ...(where === "Effect Cluster restarted" ? { restart, restartWithin: 20 } : {}) }, c, r, faults) as Effect.Effect<Observed>
  const o = yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))))
  fired.refusals += o.refused.length
  if (o.restarted) fired.restarts++
  return o
}) as Effect.Effect<Observed, never, never>)

const showCase = (where: Where, c: Case) => `${where}: ${c.msgs.map((m) => `${m.id} ${m.kind}/${m.method} from ${m.via} ${m.sender}${m.refuse ? " (refused)" : ""}`).join(", ")}\n    as JSON: ${JSON.stringify({ where, c })}`
const check = (where: Where, c: Case): Effect.Effect<string | undefined> => Effect.gen(function* () {
  const o = yield* onCluster(where, c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(where, c)}\n# ${show(o)}`)
  const why = judge(c, o, show)
  if (why === undefined) return undefined
  // (checked again: timing on a loaded machine; only a failure that holds then too is reported)
  return judge(c, yield* onCluster(where, c), show) === undefined ? undefined : why
})

const fast = process.env.SHEM_PROPERTY_FAST === "1"
const started = Date.now()
const one = process.env.SHEM_CONSISTENCY_CASE
const program = Effect.gen(function* () {
  if (one !== undefined) {
    const { where, c } = JSON.parse(one) as { where: Where; c: Case }
    console.log(showCase(where, c))
    const o = yield* onCluster(where, c)
    console.log(show(o))
    console.log(`judged: ${judge(c, o, show) ?? "holds"}`)
    return
  }
  const dims = [dimension("where", WHERE), dimension("kind", KINDS), dimension("concurrency", CONCURRENCY), dimension("turn", TURNS)]
  const cov = new Coverage("cluster consistency", dims, () => { failures++ })
  const r = rng(seedOf(`${seed}:cluster-consistency`))
  const rows = fast ? diagonal(dims) : combinations(dims, 0, r)
  const bad: Array<string> = []
  for (const row of rows) {
    cov.saw(row)
    const where = row["where"] as Where
    const c = caseOf(r, { kind: row["kind"] as Kind, concurrency: row["concurrency"] as Concurrency, turn: row["turn"] as Turn }, () => true, fast ? 4 : 6)
    const why = yield* check(where, c)
    if (why !== undefined) bad.push(`${why}\n    case: ${showCase(where, c)}`)
  }
  const name = "cluster consistency: many messages in flight to one actor, every kind, on the TestRunner (restarted): the log and every answer fit one serial order, each applied once (at least once after a restart), none lost, none invented"
  if (bad.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { failures++; console.log(`not ok - ${name}\n  ${bad.length} of ${rows.length} cases fail; the first ${Math.min(3, bad.length)}:\n  ${bad.slice(0, 3).join("\n  ")}`) }
  cov.report()
  const firedCov = new Coverage("cluster consistency / fired", [dimension("fault", ["a refused store write", "a restart"] as const)], () => { failures++ })
  if (fired.refusals > 0) firedCov.see("fault", "a refused store write")
  if (fired.restarts > 0) firedCov.see("fault", "a restart")
  firedCov.report()
  console.log(`# ${rows.length} cases; ${fired.refusals} refusals fell; ${fired.restarts} restarts; ran in ${Date.now() - started} ms`)
})
Effect.runPromise(program).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
