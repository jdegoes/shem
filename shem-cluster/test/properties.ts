/**
 * Property suite: Effect Cluster (its in-process TestRunner) against the
 * reference model, as code/shem/test/properties/providers.ts checks memory,
 * SQLite, TestRuntime and Http.provider: random sequences of operations over
 * a small fixed actor set (a counter with a streaming method, timers, modes,
 * a hanging method; a parent that creates children; receipts and triggerAts),
 * with restarts (the runner and provider rebuilt over the same Shem store),
 * each sequence's outcomes and final state compared with the model's, shrunk
 * when they differ.
 *
 * Self-contained: the installed `shem` ships only its sources' build, so the
 * runner, the actors and the model are copied from Shem's suite (keep them in
 * step). `SHEM_PROPERTY_RUNS` and `SHEM_PROPERTY_SEED` as there.
 */
import { Arbitrary, Cause, Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { inspect } from "node:util"
import { Actor, Fn, Invocation, ShemProvider, Timer, Call, Method } from "shem"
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

const Double = Fn.define("pdouble", { argument: { n: Schema.Number }, result: Schema.Number })
const Negate = Fn.define("pnegate", { argument: { n: Schema.Number }, result: Schema.Number })
const Counter = Actor.define("pcounter", {
  make: { k: Schema.String },
  methods: {
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    bump: { argument: { by: Schema.Number } },
    get: { result: Schema.Struct({ value: Schema.Number, ops: Schema.Number }) },
    hang: { result: Schema.Number },
    open: { result: Schema.Number },
    ticks: { argument: { n: Schema.Number }, yields: Schema.Number, result: Schema.String },
    nap: { argument: { ms: Schema.Number }, result: Schema.Number },
    pick: { argument: { which: Schema.Literals(["dbl", "neg"]), n: Schema.Number }, result: Schema.Number }
  }
})
const State = Schema.Struct({ value: Schema.Number, ops: Schema.Number })
const counter = Actor.implement(Counter)({
  state: State,
  on: { start: () => ({ state: { value: 0, ops: 0 } }) },
  methods: {
    add: ({ state, argument, succeed }) => ({ state: { value: state.value + argument.by, ops: state.ops + 1 }, do: [succeed(state.value + argument.by)] }),
    bump: ({ state, argument }) => ({ state: { value: state.value + argument.by, ops: state.ops + 1 } }),
    get: ({ state, succeed }) => [succeed(state)],
    hang: Method.implement(Counter.methods.hang)({}),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hang).length)],
    ticks: Method.implement(Counter.methods.ticks)({ on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.n }, (_, i) => emit(i + 1)), succeed("done")] } }),
    nap: Method.implement(Counter.methods.nap)({
      calls: { wait: Call.one(Timer.Sleep) },
      on: { start: ({ argument: state, request }) => [request.wait({ millis: state.ms })], response: { wait: ({ argument: state, succeed }) => [succeed(state.ms)] } }
    }),
    pick: Method.implement(Counter.methods.pick)({
      modes: { dbl: Double, neg: Negate },
      on: {
        start: ({ argument: state, enter }) => [state.which === "dbl" ? enter("dbl", { n: state.n }) : enter("neg", { n: state.n })],
        response: { dbl: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : Number.NaN)],
      neg: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : Number.NaN)] }
      }
    })
  }
})
const Kid = Actor.define("pkid", { make: { start: Schema.Number }, methods: { value: { result: Schema.Number } } })
const kid = Actor.implement(Kid)({ state: Schema.Number, on: { start: ({ argument: { start } }) => ({ state: start }) }, methods: { value: ({ state, succeed }) => [succeed(state * 10)] } })
const Parent = Actor.define("pparent", { make: { k: Schema.String }, methods: { spawn: { argument: { start: Schema.Number }, result: Schema.Number } } })
const parent = Actor.implement(Parent)({
  methods: {
    spawn: Method.implement(Parent.methods.spawn)({
      calls: { mk: Call.one(Actor.create(Kid)), val: Call.one(Kid.methods.value) },
      on: {
        start: ({ argument: state, request }) => [request.mk({ start: state.start })],
        response: {
          mk: ({ response, request, succeed }) => Exit.isSuccess(response) ? [request.val(undefined, response.value)] : [succeed(-1)],
          val: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)]
        }
      }
    })
  }
})
const double = Fn.implement(Double)(({ n }) => Effect.succeed(2 * n))
const negate = Fn.implement(Negate)(({ n }) => Effect.succeed(-n))
const hosted = Layer.mergeAll(ShemProvider.host(counter).pipe(Layer.provide(Layer.merge(double, negate))), ShemProvider.host(parent), ShemProvider.host(kid))

// ---------------------------------------------------------------- operations and the model

type K = "a" | "b"
type Op =
  | { readonly op: "add"; readonly k: K; readonly by: number }
  | { readonly op: "bump"; readonly k: K; readonly by: number }
  | { readonly op: "get"; readonly k: K }
  | { readonly op: "create"; readonly start: number }
  | { readonly op: "spawn"; readonly k: K; readonly start: number }
  | { readonly op: "ticks"; readonly k: K; readonly n: number; readonly take: number }
  | { readonly op: "nap"; readonly k: K; readonly ms: number }
  | { readonly op: "pick"; readonly k: K; readonly which: "dbl" | "neg"; readonly n: number }
  | { readonly op: "hang"; readonly k: K }
  | { readonly op: "restart" }
  /** `add` submitted (a receipt), a restart between or not, then re-attached by its receipt */
  | { readonly op: "submit"; readonly k: K; readonly by: number; readonly restart: boolean }
  /** `bump` triggered a little later, a restart between or not, then awaited until it shows */
  | { readonly op: "triggerAt"; readonly k: K; readonly by: number; readonly restart: boolean }
const key = elementOf<K>(["a", "b"])
const opArb: Arbitrary.Arbitrary<Op> = oneOf<Op>(
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5) }), (x): Op => ({ op: "add", ...x })),
  Arbitrary.map(key, (k): Op => ({ op: "get", k })),
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5) }), (x): Op => ({ op: "bump", ...x })),
  Arbitrary.map(int(0, 3), (start): Op => ({ op: "create", start })),
  Arbitrary.map(Arbitrary.all({ k: key, start: int(0, 3) }), (x): Op => ({ op: "spawn", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, n: int(0, 4), take: int(1, 5) }), (x): Op => ({ op: "ticks", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, ms: int(0, 20) }), (x): Op => ({ op: "nap", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, which: elementOf(["dbl", "neg"] as const), n: int(-3, 3) }), (x): Op => ({ op: "pick", ...x })),
  Arbitrary.map(key, (k): Op => ({ op: "hang", k })),
  Arbitrary.Constant<Op>({ op: "restart" }),
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5), restart: elementOf([false, true]) }), (x): Op => ({ op: "submit", ...x })),
  Arbitrary.map(Arbitrary.all({ k: key, by: int(-2, 5), restart: elementOf([false, true]) }), (x): Op => ({ op: "triggerAt", ...x })))
const sequences = Arbitrary.array(opArb, { minLength: 1, maxLength: 12 })

/** What an operation answers, and the final state, as plain JSON-able values. */
type Outcome = unknown
/** The reference: a few lines of plain code. */
const modelRun = (ops: ReadonlyArray<Op>): { readonly outcomes: ReadonlyArray<Outcome>; readonly final: Outcome } => {
  const st: Record<K, { value: number; ops: number }> = { a: { value: 0, ops: 0 }, b: { value: 0, ops: 0 } }
  const outcomes = ops.map((o): Outcome => {
    switch (o.op) {
      case "add": case "submit": st[o.k] = { value: st[o.k].value + o.by, ops: st[o.k].ops + 1 }; return st[o.k].value
      case "triggerAt": st[o.k] = { value: st[o.k].value + o.by, ops: st[o.k].ops + 1 }; return "fired"
      case "bump": st[o.k] = { value: st[o.k].value + o.by, ops: st[o.k].ops + 1 }; return "sent"
      case "get": return { ...st[o.k] }
      case "create": case "spawn": return o.start * 10
      case "ticks": return o.take > o.n ? { elements: Array.from({ length: o.n }, (_, i) => i + 1), result: "done" } : { elements: Array.from({ length: o.take }, (_, i) => i + 1), result: "stopped" }
      case "nap": return o.ms
      case "pick": return o.which === "dbl" ? 2 * o.n : -o.n
      case "hang": return { open: 0 }
      case "restart": return "restarted"
    }
  })
  return { outcomes, final: { a: { ...st.a }, b: { ...st.b } } }
}
/** The ops count each counter should show after the operations so far (a trigger is awaited until it shows). */
const opsAfter = (ops: ReadonlyArray<Op>, k: K) => ops.filter((o) => (o.op === "add" || o.op === "bump" || o.op === "submit" || o.op === "triggerAt") && o.k === k).length

// ---------------------------------------------------------------- drivers

/** A provider, as the suite drives it: run an operation (the ones before it, for what a trigger awaits). */
interface Driver {
  readonly name: string
  readonly run: (op: Op, before: ReadonlyArray<Op>) => Effect.Effect<Outcome | typeof SKIP>
  /** Whether it offers an operation (one it documents it does not is left out of the sequence, and the model's) */
  readonly offers: (op: Op) => boolean
  readonly close: Effect.Effect<void>
}
const SKIP = Symbol("skip")
const STOP = { stop: true } as const
const failure = (e: unknown) => `failed: ${String(e).split("\n")[0]!.slice(0, 200)}`

type CounterClient = {
  add: ((a: { by: number }) => Effect.Effect<number>) & { submit: (a: { by: number }) => Effect.Effect<unknown> }
  bump: ((a: { by: number }) => Effect.Effect<void>) & { trigger: (a: { by: number }) => Effect.Effect<void> }
  get: () => Effect.Effect<{ value: number; ops: number }>; hang: () => Effect.Effect<number>; open: () => Effect.Effect<number>
  ticks: (a: { n: number }) => Ch.Channel<number, never, string>; nap: (a: { ms: number }) => Effect.Effect<number>; pick: (a: { which: "dbl" | "neg"; n: number }) => Effect.Effect<number>
}
/** Operations through Effect clients (memory, SQLite, Http.provider), given how to reach each actor. */
const clientOps = (reach: {
  readonly counter: (k: K) => Effect.Effect<CounterClient>
  readonly spawn: (k: K, start: number) => Effect.Effect<number>
  readonly create?: (start: number) => Effect.Effect<number>
  readonly trigger: (k: K, by: number) => Effect.Effect<void>
  readonly sleep: (ms: number) => Effect.Effect<void>
  readonly restart?: Effect.Effect<void>
  /** submit, and re-attach by the receipt (absent where the provider has no receipts) */
  readonly submit?: (k: K, by: number) => Effect.Effect<unknown>
  readonly attach?: (receipt: unknown) => Effect.Effect<number>
  /** trigger a call at a time (absent where the provider cannot) */
  readonly triggerAt?: (k: K, by: number, at: Date) => Effect.Effect<void>
}) => Object.assign((o: Op, before: ReadonlyArray<Op>): Effect.Effect<Outcome | typeof SKIP> => Effect.gen(function* () {
  switch (o.op) {
    case "add": return yield* (yield* reach.counter(o.k)).add({ by: o.by })
    case "bump": {
      yield* reach.trigger(o.k, o.by)
      // (fire and forget: awaited until the counter shows it, or 3 seconds)
      const want = opsAfter([...before, o], o.k)
      const c = yield* reach.counter(o.k)
      for (let i = 0; i < 300 && (yield* c.get()).ops < want; i++) yield* reach.sleep(10)
      return "sent"
    }
    case "get": return yield* (yield* reach.counter(o.k)).get()
    case "create": return reach.create ? yield* reach.create(o.start) : SKIP
    case "spawn": return yield* reach.spawn(o.k, o.start)
    case "ticks": {
      const got: Array<number> = []
      const r = yield* Effect.exit(Ch.runForEach((yield* reach.counter(o.k)).ticks({ n: o.n }), (x: number) => { got.push(x); return got.length >= o.take ? Effect.fail(STOP) : Effect.void }))
      if (Exit.isSuccess(r)) return { elements: got, result: "done" }
      return Exit.findErrorOption(r)._tag === "Some" && (Exit.findErrorOption(r) as { value: unknown }).value === STOP ? { elements: got, result: "stopped" } : failure(r.cause)
    }
    case "nap": return yield* (yield* reach.counter(o.k)).nap({ ms: o.ms })
    case "pick": return yield* (yield* reach.counter(o.k)).pick({ which: o.which, n: o.n })
    case "hang": {
      const c = yield* reach.counter(o.k)
      const f = yield* Effect.forkChild(c.hang())
      yield* reach.sleep(10)
      yield* Fiber.interrupt(f)
      // (the invocation ends in the actor too: awaited, or 3 seconds)
      let open = yield* c.open()
      for (let i = 0; i < 300 && open !== 0; i++) { yield* reach.sleep(10); open = yield* c.open() }
      return { open }
    }
    case "restart": if (reach.restart) yield* reach.restart; return "restarted"
    case "submit": {
      if (!reach.submit || !reach.attach) return SKIP
      const receipt = yield* reach.submit(o.k, o.by)
      if (o.restart && reach.restart) yield* reach.restart
      // (its end is long recorded or comes at once: a second is plenty)
      return yield* Effect.timeout(reach.attach(receipt), "1 second")
    }
    case "triggerAt": {
      if (!reach.triggerAt) return SKIP
      yield* reach.triggerAt(o.k, o.by, new Date(Date.now() + 30))
      if (o.restart && reach.restart) yield* reach.restart
      const want = opsAfter([...before, o], o.k)
      const c = yield* reach.counter(o.k)
      let n = (yield* c.get()).ops
      for (let i = 0; i < 300 && n < want; i++) { yield* reach.sleep(10); n = (yield* c.get()).ops }
      return n === want ? "fired" : `not fired after 3 seconds (ops ${n}, want ${want})`
    }
  }
}).pipe(Effect.timeout("3 seconds"), Effect.catchCause((cause) => Effect.succeed(failure(cause)))), {
  offers: (o: Op) => o.op === "create" ? reach.create !== undefined : o.op === "submit" ? reach.submit !== undefined && reach.attach !== undefined
    : o.op === "triggerAt" ? reach.triggerAt !== undefined : true
})

/**
 * Effect Cluster as its TestRunner assembles it (in-memory message and runner storage, no transport), with the
 * storage, and Shem's store, kept across restarts: a restart rebuilds `Sharding`, the runner and the provider over
 * them, as a runner restarting over its database does.
 */
const clusterDriver: Effect.Effect<Driver> = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  let scope = yield* Scope.make()
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer()))
  const build = () => Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(store))) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<A>
  const run = clientOps({
    counter: (k) => Effect.succeed(inContext(Actor.client(Counter)({ k }), inCtx)) as never,
    spawn: (k, start) => inCtx(Actor.client(Parent)({ k }).spawn({ start })),
    create: (start) => inCtx(Effect.flatMap(Actor.create(Kid)({ start }), (c) => c.value())),
    trigger: (k, by) => inCtx(Actor.client(Counter)({ k }).bump.trigger({ by })),
    submit: (k, by) => inCtx(Actor.client(Counter)({ k }).add.submit({ by })),
    attach: (receipt) => inCtx(Effect.flatMap(Invocation.attach(Counter)(receipt as never), (call) => call as Effect.Effect<number>)),
    triggerAt: (k, by, at) => inCtx(Actor.client(Counter)({ k }).bump.triggerAt(at, { by })),
    sleep: (ms) => Effect.sleep(ms),
    restart: Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  })
  return { name: "Effect Cluster", run, offers: run.offers, close: Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))) }
})

// ---------------------------------------------------------------- the property

/** Run a sequence on a provider: each operation's outcome, then the final state. */
const runOn = (make: Effect.Effect<Driver>, all: ReadonlyArray<Op>) => Effect.gen(function* () {
  const d = yield* make
  const ops = all.filter(d.offers)
  const outcomes: Array<Outcome | typeof SKIP> = []
  for (let i = 0; i < ops.length; i++) outcomes.push(yield* d.run(ops[i]!, ops.slice(0, i)))
  const final = { a: yield* d.run({ op: "get", k: "a" }, ops), b: yield* d.run({ op: "get", k: "b" }, ops) }
  yield* d.close
  // (SHEM_PROPERTY_DEBUG: each run, on stderr)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${d.name}: ${showOps(ops)}\n#   ${outcomes.map((x) => x === SKIP ? "(skipped)" : show(x)).join(" | ")}\n#   final ${show(final)}`)
  return { ops, outcomes, final }
})
const check = (make: Effect.Effect<Driver>) => (all: ReadonlyArray<Op>) => Effect.map(runOn(make, all), ({ ops, outcomes, final }) => {
  const want = modelRun(ops)
  for (let i = 0; i < ops.length; i++) {
    if (outcomes[i] === SKIP) continue
    const o = ops[i]!, got = outcomes[i]
    // (-0 as 0: JSON text writes -0 as 0, the guide's limit, src/shem/README.md, "Definitions")
    if (!same(got, want.outcomes[i], { zero: true })) return fail(`operation ${i + 1} (${show(o)}) gave ${show(got)}, the model ${show(want.outcomes[i])}`)
  }
  return same(final, want.final) ? undefined : fail(`the final state is ${show(final)}, the model's ${show(want.final)}`)
})
/** Simpler sequences: one operation fewer, or one operation's values simplified. */
const shrinkOps = (ops: ReadonlyArray<Op>): ReadonlyArray<ReadonlyArray<Op>> => [
  ...ops.map((_, i) => [...ops.slice(0, i), ...ops.slice(i + 1)]).filter((x) => x.length > 0),
  ...ops.flatMap((o, i) => {
    const simpler: Array<Op> = []
    if ("by" in o && o.by !== 1) simpler.push({ ...o, by: 1 })
    if ("k" in o && o.k !== "a") simpler.push({ ...o, k: "a" } as Op)
    if ("n" in o && o.n !== 1) simpler.push({ ...o, n: 1 } as Op)
    if ("ms" in o && o.ms !== 0) simpler.push({ ...o, ms: 0 })
    return simpler.map((s) => [...ops.slice(0, i), s, ...ops.slice(i + 1)])
  })
]
const showOps = (ops: ReadonlyArray<Op>) => ops.map((o) => JSON.stringify(o)).join(", ")

const RUNS = runs(40)
const options = { runs: RUNS, size: 40, display: showOps, shrink: shrinkOps, limit: "300 seconds" }
finish(Effect.gen(function* () {
  yield* property("Effect Cluster, with restarts, gives the model's outcomes and final state", sequences, check(clusterDriver), options)
}))
