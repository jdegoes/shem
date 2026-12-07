/**
 * Property suite: values at every Schema position (pass 109, the coverage matrix's proposal 6). Each shape of
 * `values-model.ts`'s catalog (a string, -0, an integer, a literal union, null and undefined, an optional key, a brand,
 * a date, an option, a bigint, a tagged class, a record, a tuple with an optional element, a recursive tree, unknown,
 * and a symbol: a registered one crosses, an unregistered one must be refused) is carried at each position (a method's argument and result, its error, its
 * elements, the elements it receives, the constructor, the state, a forgotten request's argument, a receipt's result)
 * over each path (memory, SQLite with the provider rebuilt before the read, `Http.provider` over `Http.handler`). The
 * value that arrives is the value sent (`toJson` equality), or it is refused cleanly: an unregistered symbol before it
 * is sent, a receiving method and a receipt over `Http.provider` (which offers neither); never a garbled value, and
 * never a refusal of a value its Schema carries. Effect Cluster and Cloudflare run the same in their own files.
 *
 * Generation (decision 289): every pair of (shape, position, path), each shape's every representative.
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`, `SHEM_PROPERTY_FAST=1` (each shape once).
 */
import { Effect, Exit, Layer, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Child, Http, Invocation, ShemProvider } from "../../src/shem/index.js"
import { toJson } from "../../src/shem/internal/json.js"
import type { Failure } from "./common.js"
import { fail, finish, seed, show } from "./common.js"
import { combinations, Coverage, dimension, rng, seedOf, shapePass } from "./shapes.js"
import type { Position, Probe, Shape } from "./values-model.js"
import { agrees, makeValueActors, POSITIONS, probe, shapeOf, SHAPES } from "./values-model.js"

const PATHS = ["memory", "SQLite rebuilt", "Http"] as const
type Path = (typeof PATHS)[number]
/** Positions a path does not offer (refused, saying so). */
const unoffered = (path: string, position: Position) => path.startsWith("Http") && (position === "receives" || position === "receipt")
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
let runs = 0
const actors = new Map<Shape, ReturnType<typeof makeValueActors> | string>()
const actorsOf = (shape: Shape) => {
  if (!actors.has(shape)) {
    const { schema } = shapeOf(Schema, Option, shape)
    try { actors.set(shape, makeValueActors(Schema, Actor, Child, shape, schema)) } catch (e) { actors.set(shape, e instanceof Error ? e.message : String(e)) }
  }
  return actors.get(shape)!
}

/** One shape at one position over one path: every representative. */
const check = (shape: Shape, position: Position, path: Path): Effect.Effect<Failure | undefined> => quiet(Effect.gen(function* (): Generator<any, Failure | undefined, any> {
  const { schema, values, refused } = shapeOf(Schema, Option, shape)
  const defs = actorsOf(shape)
  if (typeof defs === "string") return fail(`defining the actor of ${shape} was refused: ${defs}`)
  const eq = (a: unknown, b: unknown) => agrees(toJson as never, schema, a, b)
  for (const value of [...values, ...(refused ?? [])]) {
    const mustRefuse = (refused ?? []).includes(value)
    const other = values.find((x) => !eq(x, value)) ?? value
    const dir = path === "SQLite rebuilt" ? mkdtempSync(join(scratch, "shem-values-")) : undefined
    const scope = yield* Scope.make()
    const server = (ShemProvider.host as any)(defs.v, defs.rel).pipe(Layer.provideMerge(dir ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, "shem.db")))) : ShemProvider.memory)) as Layer.Layer<never>
    let ctx = yield* Layer.buildWithScope(server, scope)
    if (path === "Http") {
      const handle = yield* Effect.provide(Http.handler(defs.V, defs.R) as Effect.Effect<(q: Request) => Promise<Response>, never, any>, ctx) as Effect.Effect<(q: Request) => Promise<Response>>
      ctx = yield* Layer.buildWithScope((ShemProvider.remote as any)({ actors: [defs.V, defs.R] }).pipe(Layer.provideMerge(Http.provider("http://values.test", { fetch: ((i: string, init: RequestInit) => handle(new Request(i, init))) as never }))) as Layer.Layer<never>, scope)
    }
    const inCtx = (e: any) => Effect.suspend(() => Effect.provide(e, ctx))
    const r = `v${++runs}`
    const seen = (yield* probe({ Effect, Exit, Ch, Actor, Invocation }, defs, position, value, other, r, inCtx, eq)) as Probe
    let after: Probe | undefined
    // (SQLite: the provider rebuilt over its store, and what the actor keeps read back)
    if (dir && (position === "state" || position === "make" || position === "forgotten argument") && seen.t === "got") {
      yield* Scope.close(scope, Exit.void)
      const again = yield* Scope.make()
      const c2 = yield* Layer.buildWithScope(server, again)
      const x = yield* Effect.exit(Effect.provide(Effect.flatMap(Actor.client(defs.V)({ r, m: position === "make" ? value : other }) as Effect.Effect<any>, (c: any) => c.read()), c2))
      after = Exit.isSuccess(x) ? { t: "got", value: x.value } : { t: "refused", why: String(x.cause).split("\n")[0]! }
      yield* Scope.close(again, Exit.void)
    } else yield* Scope.close(scope, Exit.void)
    if (dir) rmSync(dir, { recursive: true, force: true })
    if (mustRefuse) {
      if (seen.t !== "refused") return fail(`${shape} ${show(value)} cannot cross as JSON, yet at ${position} over ${path} it ${seen.t === "got" ? `arrived as ${show(seen.value)}` : seen.why}`)
      continue
    }
    for (const [what, p] of [["", seen], [" (read back after the rebuild)", after]] as const) {
      if (p === undefined) continue
      if (p.t === "garbled") return fail(`${shape} ${show(value)} at ${position} over ${path}${what}: ${p.why}`)
      if (p.t === "refused" && !unoffered(path, position)) return fail(`${shape} ${show(value)} at ${position} over ${path}${what} was refused, though its Schema carries it: ${p.why}`)
      if (p.t === "got" && unoffered(path, position)) return fail(`${position} over ${path} is not offered, yet it answered ${show(p.value)}`)
      if (p.t === "got" && !eq(value, p.value)) return fail(`${shape} ${show(value)} at ${position} over ${path}${what} arrived as ${show(p.value)}`)
    }
  }
  return undefined
}) as Effect.Effect<Failure | undefined, never, never>)

finish(Effect.gen(function* () {
  const started = Date.now()
  const dims = [dimension("shape", SHAPES), dimension("position", POSITIONS), dimension("path", PATHS)]
  const cov = new Coverage("values", dims)
  const rows = combinations(dims, 0, rng(seedOf(`${seed}:values`)))
  yield* shapePass("values: every Schema shape at every position (argument, result, error, elements both ways, constructor, state, forgotten argument, receipt) over memory, SQLite rebuilt and Http.provider: the value sent arrives, or is refused cleanly, never garbled", cov, rows,
    (row) => ({ shape: row["shape"] as Shape, position: row["position"] as Position, path: row["path"] as Path }), (x) => check(x.shape, x.position, x.path), (x) => `${x.shape} / ${x.position} / ${x.path}`)
  cov.report()
  console.log(`# ${rows.length} cases; ran in ${Date.now() - started} ms`)
}))
