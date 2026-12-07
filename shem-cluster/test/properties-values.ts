/**
 * Property suite: values at every Schema position on Effect Cluster (its in-process TestRunner), the Cluster half of
 * code/shem/test/properties/values.ts (pass 109): every shape of Shem's value catalog at every position (argument and
 * result, error, elements both ways, constructor, state, a forgotten request's argument, a receipt's result), also with
 * the runner rebuilt over its storage before what the actor keeps is read back. The value sent arrives (`toJson`
 * equality), or is refused cleanly (an unregistered symbol, before it is sent); never garbled. The catalog, the actors
 * and the probe are Shem's own (`shem/test-properties/values`).
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_FAST=1` (each shape once: `npm test`).
 */
import { Context, Effect, Exit, Layer, Logger, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { inspect } from "node:util"
import { Actor, Child, Invocation, ShemProvider } from "shem"
import { toJson } from "shem/provider"
import type { Position, Probe, Shape } from "shem/test-properties/values"
import { agrees, makeValueActors, POSITIONS, probe, shapeOf, SHAPES } from "shem/test-properties/values"
import { combinations, Coverage, dimension, rng, seedOf } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"

let failures = 0
const show = (v: unknown): string => inspect(v, { depth: 8, breakLength: 160 })
const PATHS = ["Effect Cluster", "Effect Cluster rebuilt"] as const
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
let runs = 0
const check = (shape: Shape, position: Position, path: string): Effect.Effect<string | undefined> => quiet(Effect.gen(function* (): Generator<any, string | undefined, any> {
  const { schema, values, refused } = shapeOf(Schema, Option, shape)
  const defs = makeValueActors(Schema, Actor, Child, shape, schema)
  const eq = (a: unknown, b: unknown) => agrees(toJson as never, schema, a, b)
  for (const value of [...values, ...(refused ?? [])]) {
    const mustRefuse = (refused ?? []).includes(value)
    const other = values.find((x) => !eq(x, value)) ?? values[0]
    const storeScope = yield* Scope.make()
    const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
    const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
    const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
    const build = (scope: Scope.Scope) => Layer.buildWithScope((ShemProvider.host as any)(defs.v, defs.rel).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(base)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
    let scope = yield* Scope.make()
    const ctx = yield* build(scope)
    const r = `cv${++runs}`
    const seen = (yield* probe({ Effect, Exit, Ch, Actor, Invocation }, defs, position, value, other, r, (e: any) => Effect.suspend(() => Effect.provide(e, ctx)), eq)) as Probe
    let after: Probe | undefined
    if (path === "Effect Cluster rebuilt" && (position === "state" || position === "make" || position === "forgotten argument") && seen.t === "got") {
      yield* Scope.close(scope, Exit.void)
      scope = yield* Scope.make()
      const c2 = yield* build(scope)
      const x = yield* Effect.exit(Effect.timeout(Effect.provide(Effect.flatMap(Actor.client(defs.V)({ r, m: position === "make" ? value : other }) as Effect.Effect<any>, (c: any) => c.read()), c2), "6 seconds"))
      after = Exit.isSuccess(x) ? { t: "got", value: x.value } : { t: "refused", why: String(x.cause).split("\n")[0]! }
    }
    yield* Scope.close(scope, Exit.void)
    yield* Scope.close(storeScope, Exit.void)
    if (mustRefuse) { if (seen.t !== "refused") return `${shape} ${show(value)} cannot cross, yet at ${position} it ${seen.t === "got" ? `arrived as ${show(seen.value)}` : seen.why}`; continue }
    for (const [what, p] of [["", seen], [" (read back after the rebuild)", after]] as const) {
      if (p === undefined) continue
      if (p.t !== "got") return `${shape} ${show(value)} at ${position}${what}: ${p.t === "garbled" ? p.why : `refused, though its Schema carries it: ${p.why}`}`
      if (!eq(value, p.value)) return `${shape} ${show(value)} at ${position}${what} arrived as ${show(p.value)}`
    }
  }
  return undefined
}) as Effect.Effect<string | undefined, never, never>)

const started = Date.now()
Effect.runPromise(Effect.gen(function* () {
  const dims = [dimension("shape", SHAPES), dimension("position", POSITIONS), dimension("path", PATHS)]
  const cov = new Coverage("cluster values", dims, () => { failures++ })
  const rows = combinations(dims, 0, rng(seedOf(`${process.env.SHEM_PROPERTY_SEED ?? "shem"}:cluster-values`)))
  const bad: Array<string> = []
  for (const row of rows) {
    cov.saw(row)
    const why = yield* check(row["shape"] as Shape, row["position"] as Position, row["path"]!)
    if (why !== undefined) bad.push(`${Object.values(row).join(" / ")}\n    why: ${why}`)
  }
  const name = "cluster values: every Schema shape at every position on the TestRunner (rebuilt before the read): the value sent arrives, or is refused cleanly, never garbled"
  if (bad.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { failures++; console.log(`not ok - ${name}\n  ${bad.length} of ${rows.length} cases fail; the first ${Math.min(3, bad.length)}:\n  ${bad.slice(0, 3).join("\n  ")}`) }
  cov.report()
  console.log(`# ${rows.length} cases; ran in ${Date.now() - started} ms`)
})).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
