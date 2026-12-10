/**
 * Property suite: the unhappy path on Effect Cluster (its in-process
 * TestRunner), as code/shem/test/properties/unhappy.ts checks memory,
 * SQLite, TestRuntime and Http.provider: random sequences of calls to
 * failing callees (a handler that throws, an output or state its Schema
 * refuses, a function that fails, dies, throws when called or answers a
 * result its Schema refuses, an actor whose start throws, a created id never
 * created, a call interrupted by its caller), with healthy calls between
 * them and restarts (the runner and provider rebuilt over the same storage),
 * each outcome compared with that suite's table.
 *
 * Self-contained: the installed `shem` ships only its sources' build, so the
 * runner, the actors and the table are copied from Shem's suites (keep them
 * in step). `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` and
 * `SHEM_PROPERTY_DEBUG` as there.
 */
import { Arbitrary, Cause, Effect, Exit, Fiber, Layer, Logger, Option, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { inspect } from "node:util"
import { Actor, Fn, ShemProvider, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { inContext } from "./in-context.js"

// ---------------------------------------------------------------- the runner (as code/shem/test/properties/common.ts)

/** Runs for a property: its default, or `SHEM_PROPERTY_RUNS`. */
const runs = (byDefault: number): number => {
  const n = Number(process.env.SHEM_PROPERTY_RUNS)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : byDefault
}
/** Whether a long sweep was asked for (more runs than the defaults). */
const sweeping = (): boolean => Number(process.env.SHEM_PROPERTY_RUNS) > 0
const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"

/** Why a case fails, and the known root cause it is one of, if any. */
interface Failure { readonly reason: string; readonly bucket?: string }
const fail = (reason: string, bucket?: string): Failure => bucket === undefined ? { reason } : { reason, bucket }

/** A known root cause: its bucket name, and what the report says of it. */
interface Known { readonly bucket: string; readonly note: string }

let unknownFailures = 0
const failedAny = () => unknownFailures > 0

/** A value, shown in full (undefined, -0 and NaN as themselves). */
const show = (v: unknown): string => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 20, maxStringLength: 200 })

interface PropertyOptions<A> {
  readonly runs: number
  readonly size?: number
  readonly maxShrinks?: number
  /** How the report shows a case (default: `show`). */
  readonly display?: (a: A) => string
  /** Root causes already known: each is checked on its own, as a marked (TODO) property. */
  readonly known?: ReadonlyArray<Known>
  /** A time limit per check (default 90 seconds). */
  readonly limit?: string
  /** Simpler cases than this one: after Effect's shrinking, a greedy pass keeps any that still fails the same way. */
  readonly shrink?: (a: A) => ReadonlyArray<A>
}

/**
 * Check `property` over `arbitrary`: once for unknown failures, then once per
 * known root cause. Prints one line per check.
 */
const property = <A, R = never>(name: string, arbitrary: Arbitrary.Arbitrary<A>,
  check: (a: A) => Failure | undefined | Effect.Effect<Failure | undefined, never, R>, options: PropertyOptions<A>): Effect.Effect<void, never, R> =>
  Effect.gen(function* () {
    const display = options.display ?? show
    const asEffect = (a: A) => { const r = check(a); return Effect.isEffect(r) ? r : Effect.succeed(r) }
    /** One check: the cases it counts as failing. */
    const run = (label: string, counts: (f: Failure) => boolean, known?: Known) => Effect.gen(function* () {
      const exit = yield* Effect.exit(Arbitrary.checkEffect(arbitrary, (a) => Effect.flatMap(asEffect(a), (f) => f !== undefined && counts(f) ? Effect.fail(f) : Effect.succeed(true)),
        { runs: options.runs, seed, ...(options.size !== undefined ? { size: options.size } : {}), maxShrinks: options.maxShrinks ?? 200 }).pipe(Effect.timeout((options.limit ?? "90 seconds") as never)))
      const mark = known ? ` # TODO known: ${known.note}` : ""
      if (Exit.isFailure(exit)) {
        if (!known) unknownFailures++
        console.log(`not ok - ${label}${mark}\n  the check itself failed: ${Cause.pretty(exit.cause).split("\n").slice(0, 12).join("\n  ")}`)
        return
      }
      const r = exit.value
      if (r._tag === "Passed") { console.log(`ok - ${label}${known ? ` # TODO known, not met in these runs (once fixed, remove the mark)` : ""}`); return }
      if (r._tag === "Falsified") {
        if (!known) unknownFailures++
        let input = r.shrunkInput
        let failure = r.failure._tag === "PropertyError" ? r.failure.error as Failure : undefined
        let shrinks = r.shrinks
        if (options.shrink) {
          // greedy: the first simpler candidate failing in this check, until none does (bounded)
          for (let tries = 0, moved = true; moved && tries < 400;) {
            moved = false
            for (const c of options.shrink(input)) {
              if (++tries >= 400) break
              const f = yield* asEffect(c)
              if (f !== undefined && counts(f)) { input = c; failure = f; shrinks++; moved = true; break }
            }
          }
        }
        const why = failure ? failure.reason : "returned false"
        console.log(`not ok - ${label}${mark}\n  counterexample (shrunk ${shrinks} times, after ${r.runs} runs): ${display(input).split("\n").join("\n    ")}\n  why: ${why.split("\n").join("\n    ")}`)
        return
      }
      if (!known) unknownFailures++
      console.log(`not ok - ${label}${mark}\n  ${r._tag}: ${show(r)}`)
    })
    yield* run(name, (f) => f.bucket === undefined)
    for (const k of options.known ?? []) yield* run(`${name} [${k.bucket}]`, (f) => f.bucket === k.bucket, k)
  })

/** An Arbitrary choosing among these, the first preferred when shrinking. */
const oneOf = <A>(...arbitraries: ReadonlyArray<Arbitrary.Arbitrary<A>>): Arbitrary.Arbitrary<A> =>
  Arbitrary.flatMap(Arbitrary.schema(Schema.Literals(arbitraries.map((_, i) => i) as never) as never) as Arbitrary.Arbitrary<number>, (i) => arbitraries[i]!)
/** One of these values, the first preferred when shrinking. */
const elementOf = <A>(values: ReadonlyArray<A>): Arbitrary.Arbitrary<A> =>
  Arbitrary.map(Arbitrary.schema(Schema.Literals(values.map((_, i) => i) as never) as never) as Arbitrary.Arbitrary<number>, (i) => values[i]!)
/** An integer in [min, max], shrinking towards min. */
const int = (min: number, max: number): Arbitrary.Arbitrary<number> => elementOf(Array.from({ length: max - min + 1 }, (_, i) => min + i))

/** Ends the process: non-zero if a property failed for a cause not known. */
const finish = (program: Effect.Effect<void, unknown, never>): void => {
  Effect.runPromise(program).then(() => process.exit(failedAny() ? 1 : 0), (e) => { console.error(e); process.exit(1) })
}

/** A JSON value through JSON text, as the wire and the store carry it. */
const viaText = (j: unknown): unknown => { const t = JSON.stringify(j); return t === undefined ? undefined : JSON.parse(t) }
/**
 * Whether two values are the same: primitives by `Object.is`, arrays element
 * by element, objects key by key (own keys, a key holding undefined unlike
 * one missing; prototypes ignored). `nullish`: undefined reads as null;
 * `zero`: -0 reads as 0 (to tell known causes apart).
 */
const same = (a: unknown, b: unknown, ignoring: { readonly nullish?: boolean; readonly zero?: boolean } = {}): boolean => {
  const norm = (x: unknown) => x === undefined && ignoring.nullish ? null : Object.is(x, -0) && ignoring.zero ? 0 : x
  a = norm(a); b = norm(b)
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i], ignoring))
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    // (ignoring nullish: a key holding undefined or null reads as missing)
    const held = (o: object) => Object.keys(o).filter((k) => !(ignoring.nullish && ((o as Record<string, unknown>)[k] ?? undefined) === undefined)).sort()
    const ka = held(a), kb = held(b)
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], ignoring))
  }
  return Object.is(a, b)
}

// ---------------------------------------------------------------- the actors

type How = "ok" | "fail" | "die" | "throw" | "bad"
const HOWS: ReadonlyArray<How> = ["ok", "fail", "die", "throw", "bad"]
const How = Schema.Literals(HOWS)
// (a result `Schema.Int` answered 1.5: a number its type takes and its Schema refuses, no cast needed)
const Fails = Fn.define("ufails", { argument: { how: How }, result: Schema.Int, error: Schema.Literal("nope") })
const fails = Fn.implement(Fails)(({ how }) => {
  if (how === "throw") throw new Error("thrown when called")
  return how === "ok" ? Effect.succeed(1) : how === "fail" ? Effect.fail("nope" as const) : how === "die" ? Effect.die(new Error("died")) : Effect.succeed(1.5)
})
const Bad = Actor.define("ubad", { make: { bad: Schema.Boolean }, methods: { hi: { result: Schema.String } } })
const bad = Actor.implement(Bad)({
  state: Schema.Boolean,
  on: { start: ({ argument: { bad } }) => { if (bad) throw new Error("start threw"); return { state: bad } } },
  methods: { hi: ({ succeed }) => [succeed("hi")] }
})
const Box = Actor.define("ubox", {
  make: { k: Schema.String },
  methods: {
    get: { result: Schema.Int },
    boom: { result: Schema.Int },
    badOut: { result: Schema.Int },
    badState: {},
    hang: { result: Schema.Int },
    open: { result: Schema.Int },
    callFn: { argument: { how: How }, result: Schema.String },
    spawn: { argument: { bad: Schema.Boolean }, result: Schema.String },
    orphan: { result: Schema.String }
  }
})
// (a response: its value, its error, or interrupted; a defect ends a call interrupted)
const said = (r: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(r)) return `ok ${JSON.stringify(r.value)}`
  const e = Exit.findErrorOption(r)
  return Option.isSome(e) ? `error ${JSON.stringify(e.value)}` : "interrupted"
}
const NEVER_MADE = { actor: "ubad", key: "create:never-made" }
const box = Actor.implement(Box)({
  state: Schema.Int,
  on: { start: () => ({ state: 0 }) },
  methods: {
    // (each get counts: the state shows how many turns changed it)
    get: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state)] }),
    boom: () => { throw new Error("handler threw") },
    badOut: ({ state, succeed }) => ({ state: state + 100, do: [succeed(0.5)] }),
    badState: ({ state }) => ({ state: state + 0.5 }),
    hang: Method.implement(Box.methods.hang)({}),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hang).length)],
    callFn: Method.implement(Box.methods.callFn)({
      calls: { f: Call.one(Fails) },
      on: { start: ({ argument: state, request }) => [request.f({ how: state.how })], response: { f: ({ response, succeed }) => [succeed(said(response))] } }
    }),
    spawn: Method.implement(Box.methods.spawn)({
      calls: { mk: Call.one(Actor.create(Bad)), hi: Call.one(Bad.methods.hi) },
      on: {
        start: ({ argument: state, request }) => [request.mk({ bad: state.bad })],
        response: {
          mk: ({ response, request, succeed }) => Exit.isSuccess(response) ? [request.hi(undefined, response.value)] : [succeed(`created: ${said(response)}`)],
          hi: ({ response, succeed }) => [succeed(`hi: ${said(response)}`)]
        }
      }
    }),
    orphan: Method.implement(Box.methods.orphan)({
      calls: { hi: Call.one(Bad.methods.hi) },
      on: { start: ({ request }) => [request.hi(undefined, NEVER_MADE as never as Actor.Id<"ubad", typeof Bad>)], response: { hi: ({ response, succeed }) => [succeed(`hi: ${said(response)}`)] } }
    })
  }
})
const hosted = Layer.mergeAll(ShemProvider.host(box).pipe(Layer.provide(fails)), ShemProvider.host(bad)).pipe(Layer.provideMerge(fails))

// ---------------------------------------------------------------- operations and the table

type Op =
  | { readonly op: "get" }
  | { readonly op: "crash"; readonly m: "boom" | "badOut" | "badState" }
  | { readonly op: "callFn"; readonly how: How }
  | { readonly op: "fn"; readonly how: How }
  | { readonly op: "spawn"; readonly bad: boolean }
  | { readonly op: "orphan" }
  | { readonly op: "arg"; readonly bad: boolean }
  | { readonly op: "create"; readonly bad: boolean }
  | { readonly op: "fromIdNever" }
  | { readonly op: "interrupt" }
  | { readonly op: "restart" }
const opArb: Arbitrary.Arbitrary<Op> = oneOf<Op>(
  Arbitrary.Constant<Op>({ op: "get" }),
  Arbitrary.map(elementOf(["boom", "badOut", "badState"] as const), (m): Op => ({ op: "crash", m })),
  Arbitrary.map(elementOf(HOWS), (how): Op => ({ op: "callFn", how })),
  Arbitrary.map(elementOf(HOWS), (how): Op => ({ op: "fn", how })),
  Arbitrary.map(elementOf([false, true]), (bad): Op => ({ op: "spawn", bad })),
  Arbitrary.Constant<Op>({ op: "orphan" }),
  Arbitrary.map(elementOf([false, true]), (bad): Op => ({ op: "arg", bad })),
  Arbitrary.map(elementOf([false, true]), (bad): Op => ({ op: "create", bad })),
  Arbitrary.Constant<Op>({ op: "fromIdNever" }),
  Arbitrary.Constant<Op>({ op: "interrupt" }),
  Arbitrary.Constant<Op>({ op: "restart" }))
const sequences = Arbitrary.array(opArb, { minLength: 1, maxLength: 10 })

/** The table: what each operation answers, given how many gets came before. */
const expected = (ops: ReadonlyArray<Op>): ReadonlyArray<string> => {
  let gets = 0
  return ops.map((o) => {
    switch (o.op) {
      case "get": return `ok ${gets++}`
      case "crash": return "interrupted"
      case "callFn": return `ok ${JSON.stringify(o.how === "ok" ? "ok 1" : o.how === "fail" ? 'error "nope"' : "interrupted")}`
      case "fn": return o.how === "ok" ? "ok 1" : o.how === "fail" ? 'error "nope"' : "defect"
      case "spawn": return `ok ${JSON.stringify(o.bad ? "hi: interrupted" : 'hi: ok "hi"')}`
      case "orphan": return `ok ${JSON.stringify("hi: interrupted")}`
      case "arg": case "create": return o.bad ? "interrupted" : 'ok "hi"'
      case "fromIdNever": return "defect"
      case "interrupt": return "open 0"
      case "restart": return "restarted"
    }
  })
}

const SKIP = "(skipped)"
interface Driver {
  readonly name: string
  readonly offers: (o: Op) => boolean
  readonly run: (o: Op) => Effect.Effect<string>
  readonly close: Effect.Effect<void>
}
const exitText = (e: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(e)) return `ok ${JSON.stringify(e.value)}`
  const err = Exit.findErrorOption(e)
  if (err._tag === "Some") return `error ${JSON.stringify(err.value)}`
  return Cause.hasDies(e.cause) || Cause.hasFails(e.cause) ? "defect" : Exit.hasInterrupts(e) ? "interrupted" : `other ${String(e.cause).slice(0, 100)}`
}
const timed = <A>(e: Effect.Effect<A, unknown>) => Effect.map(Effect.exit(Effect.timeout(e, "3 seconds")), (x) => Exit.isFailure(x) && Cause.squash(x.cause) instanceof Error && String(Cause.squash(x.cause)).includes("TimeoutError") ? "hung (3 seconds)" : exitText(x))
type BoxClient = Record<string, (a?: unknown) => Effect.Effect<unknown, unknown>>

/** Operations through Effect clients, given a context to run them in. */
const clientRun = (inCtx: <A>(e: Effect.Effect<A, unknown, any>) => Effect.Effect<A, unknown>, offers: { readonly create: boolean }, restart?: Effect.Effect<void>) => (o: Op): Effect.Effect<string> => {
  const boxC = () => Effect.succeed(inContext(Actor.client(Box)({ k: "a" }), inCtx)) as unknown as Effect.Effect<BoxClient>
  const on = (f: (b: BoxClient) => Effect.Effect<unknown, unknown>) => timed(Effect.flatMap(boxC(), f))
  switch (o.op) {
    case "get": return on((b) => b.get!())
    case "crash": return on((b) => b[o.m]!())
    case "callFn": return on((b) => b.callFn!({ how: o.how }))
    case "spawn": return on((b) => b.spawn!({ bad: o.bad }))
    case "orphan": return on((b) => b.orphan!())
    case "fn": return timed(inCtx(Fn.client(Fails)({ how: o.how })))
    case "arg": return timed(inCtx(Actor.client(Bad)({ bad: o.bad }).hi()))
    case "create": return offers.create ? timed(inCtx(Effect.flatMap(Actor.create(Bad)({ bad: o.bad }), (c) => c.hi()))) : Effect.succeed(SKIP)
    case "fromIdNever": return timed(inCtx(Actor.fromId(Bad)(NEVER_MADE as never).hi()))
    case "interrupt": return Effect.gen(function* () {
      const b = yield* boxC()
      const f = yield* Effect.forkChild(b.hang!())
      yield* Effect.sleep(10)
      yield* Fiber.interrupt(f)
      let open = -1
      for (let i = 0; i < 100 && open !== 0; i++) { open = (yield* b.open!()) as number; if (open !== 0) yield* Effect.sleep(10) }
      return `open ${open}`
    }).pipe(Effect.catchCause((c) => Effect.succeed(`failed ${String(c).slice(0, 100)}`)))
    case "restart": return restart ? Effect.as(restart, "restarted") : Effect.succeed("restarted")
  }
}
// (the crashes these operations cause are logged by design: kept off the report)
const quiet = Logger.layer([])
/** Effect Cluster as its TestRunner assembles it, its storage and Shem's store kept across restarts. */
const clusterDriver: Effect.Effect<Driver> = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  let scope = yield* Scope.make()
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer()))
  const build = () => Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(store)), Layer.provide(quiet)) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<A, unknown>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  return { name: "Effect Cluster", offers: () => true, run: clientRun(inCtx, { create: true }, restart), close: Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))) }
})

// ---------------------------------------------------------------- the property

// (the cause pass 102 found, a local function's result unchecked, is fixed: none is known)
const KNOWN: ReadonlyArray<Known> = []
const check = (make: Effect.Effect<Driver>) => (all: ReadonlyArray<Op>) => Effect.gen(function* () {
  const d = yield* make
  const ops = all.filter(d.offers)
  const got: Array<string> = []
  for (const o of ops) got.push(yield* d.run(o))
  yield* d.close
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${d.name}: ${showOps(ops)}\n#   ${got.join(" | ")}`)
  const want = expected(ops)
  for (let i = 0; i < ops.length; i++) {
    if (got[i] === SKIP || got[i] === want[i]) continue
    const o = ops[i]!
    return fail(`${d.name}: operation ${i + 1} (${JSON.stringify(o)}) answered ${show(got[i])}, the table says ${show(want[i])}`)
  }
  return undefined
})
const showOps = (ops: ReadonlyArray<Op>) => ops.map((o) => JSON.stringify(o)).join(", ")
const shrinkOps = (ops: ReadonlyArray<Op>): ReadonlyArray<ReadonlyArray<Op>> => ops.map((_, i) => [...ops.slice(0, i), ...ops.slice(i + 1)]).filter((x) => x.length > 0)
const started = Date.now()
finish(Effect.gen(function* () {
  yield* property("Effect Cluster, with restarts, answers each failing callee as the table says", sequences, check(clusterDriver), { runs: runs(30), size: 30, display: showOps, shrink: shrinkOps, known: KNOWN, limit: "300 seconds" })
  console.log(`# unhappy on Effect Cluster ran in ${Date.now() - started} ms`)
}) as Effect.Effect<void>)
