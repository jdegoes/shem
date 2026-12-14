/**
 * Property suite: the unhappy path, across providers. About 27 bugs
 * (decisions 164–266, pattern PE) were one provider answering a failing
 * callee otherwise than the rest: a callee that cannot start, an id never
 * created, no implementation, an implementation that throws or dies, an
 * outcome its Schema refuses, an interruption during a call. Random
 * sequences of such calls, with healthy ones between them (a turn that
 * crashes must change nothing), run on memory, on SQLite (restarted at
 * random points), on TestRuntime and through `Http.provider` in front of
 * `Http.handler`; each outcome must be the one in the table below, which
 * restates the guide and decisions 216 and 255:
 *
 * | Callee | From Effect code | From inside an actor | Http.handler |
 * | --- | --- | --- | --- |
 * | a one-turn handler that throws, an output or a state its Schema refuses | interrupted, the state kept | | 409 |
 * | a function that fails | its error | `error` | 422 |
 * | a function that dies, throws when called, or answers a result its Schema refuses | a defect | interrupted | 500 |
 * | an actor for an argument whose start throws | interrupted | interrupted | 409 |
 * | a created actor whose start throws | interrupted on use | the creation's id, then interrupted on use | |
 * | a created id never created | a defect at `fromId` | interrupted | 404 |
 * | a call interrupted by its caller | interrupted, the actor's invocation ended | | |
 *
 * Operations a provider documents it does not offer are left out on it, not
 * failed (TestRuntime has no function client; `Http.provider` creates
 * through HTTP, ticket 5); TestRuntime's functions are synchronous stand-ins
 * (`TestRuntime.provide`) that throw where the Effect implementation dies.
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (./common.ts);
 * `SHEM_PROPERTY_SCRATCH` (SQLite's folder); `SHEM_PROPERTY_DEBUG` prints
 * each run on stderr.
 */
import { Arbitrary, Cause, Effect, Exit, Fiber, Layer, Logger, Option, Schema, Scope } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Fn, Http, ShemProvider, TestRuntime, Call, Method } from "../../src/shem/index.js"
import type { Known } from "./common.js"
import { elementOf, fail, finish, oneOf, property, runs, show, inContext } from "./common.js"
import { tempDir } from "../temp.js"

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
/** A response, as the table says it: a success, a typed error, or (anything else) interrupted. */
const said = (r: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(r)) return `ok ${JSON.stringify(r.value)}`
  const error = Exit.findErrorOption(r)
  return Option.isSome(error) ? `error ${JSON.stringify(error.value)}` : "interrupted"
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

// ---------------------------------------------------------------- drivers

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
const layered = (name: string, platform: () => Layer.Layer<ShemProvider.ShemProvider>, restarts: boolean): Effect.Effect<Driver> => Effect.gen(function* () {
  let scope = yield* Scope.make()
  const build = () => Layer.buildWithScope(hosted.pipe(Layer.provideMerge(platform()), Layer.provide(quiet)) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<A, unknown>
  const restart = restarts ? Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() }) : undefined
  return { name, offers: () => true, run: clientRun(inCtx, { create: true }, restart), close: Effect.suspend(() => Scope.close(scope, Exit.void)) }
})
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const memoryDriver = layered("memory", () => ShemProvider.memory, false)
const sqliteDriver = Effect.suspend(() => {
  const dir = tempDir(join(scratch, "shem-unhappy-"))
  return Effect.map(layered("SQLite", () => ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, "shem.db")))), true),
    (d): Driver => ({ ...d, close: Effect.andThen(d.close, Effect.sync(() => rmSync(dir, { recursive: true, force: true }))) }))
})
const httpDriver: Effect.Effect<Driver> = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const server = yield* Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>, scope)
  const handle = yield* Effect.provide(Http.handler(Box, Bad, Fails) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, server) as Effect.Effect<(r: Request) => Promise<Response>>
  const client = yield* Layer.buildWithScope(ShemProvider.remote({ actors: [Box, Bad], functions: [Fails] }).pipe(
    Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })), Layer.provideMerge(quiet)) as unknown as Layer.Layer<never>, scope)
  const inCtx = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, client) as Effect.Effect<A, unknown>
  // (it creates actors through HTTP, ticket 5)
  return { name: "Http.provider", offers: () => true, run: clientRun(inCtx, { create: true }), close: Scope.close(scope, Exit.void) }
})
/** TestRuntime: its function a synchronous stand-in (throwing where the implementation dies). */
const testDriver: Effect.Effect<Driver> = Effect.sync(() => {
  const rt = new TestRuntime().register(box).register(bad).provide(Fails, ({ how }) => {
    if (how === "die" || how === "throw") throw new Error(how)
    return how === "ok" ? { ok: true, result: 1 } : how === "fail" ? { ok: false, error: "nope" } : { ok: true, result: 1.5 }
  })
  const boxC = () => Actor.methodClient(Box)(rt.messageClient(Box, Actor.idFor(Box)({ k: "a" }))) as unknown as BoxClient
  const badC = (id: unknown) => Actor.methodClient(Bad)(rt.messageClient(Bad, id as never)) as unknown as BoxClient
  const run = (o: Op): Effect.Effect<string> => {
    switch (o.op) {
      case "get": return timed(Effect.suspend(() => boxC().get!()))
      case "crash": return timed(Effect.suspend(() => boxC()[o.m]!()))
      case "callFn": return timed(Effect.suspend(() => boxC().callFn!({ how: o.how })))
      case "spawn": return timed(Effect.suspend(() => boxC().spawn!({ bad: o.bad })))
      case "orphan": return timed(Effect.suspend(() => boxC().orphan!()))
      case "arg": return timed(Effect.suspend(() => badC(Actor.idFor(Bad)({ bad: o.bad })).hi!()))
      case "create": return timed(Effect.suspend(() => { const id = rt.create(Bad)({ bad: o.bad }); rt.run(); return badC(id).hi!() }))
      // (TestRuntime's message client of an id never created: a defect, as `fromId` is)
      case "fromIdNever": return timed(Effect.suspend(() => badC(NEVER_MADE).hi!()))
      case "interrupt": return Effect.gen(function* () {
        const b = boxC()
        const f = yield* Effect.forkChild(b.hang!())
        yield* Effect.yieldNow
        yield* Fiber.interrupt(f)
        return `open ${yield* b.open!()}`
      }).pipe(Effect.catchCause((c) => Effect.succeed(`failed ${String(c).slice(0, 100)}`)))
      case "fn": case "restart": return Effect.succeed(SKIP)
    }
  }
  return { name: "TestRuntime", offers: (o) => o.op !== "fn" && o.op !== "restart", run, close: Effect.void }
})

// ---------------------------------------------------------------- the property

// (the cause pass 102 found, a local function's result unchecked, is fixed: none is known)
const KNOWN: ReadonlyArray<Known> = []
/** The known cause a difference is one of, if any. */
const bucketOf = (_d: string, _o: Op, _got: string): string | undefined => undefined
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
    return fail(`${d.name}: operation ${i + 1} (${JSON.stringify(ops[i])}) answered ${show(got[i])}, the table says ${show(want[i])}`, bucketOf(d.name, ops[i]!, got[i]!))
  }
  return undefined
})
const showOps = (ops: ReadonlyArray<Op>) => ops.map((o) => JSON.stringify(o)).join(", ")
const shrinkOps = (ops: ReadonlyArray<Op>): ReadonlyArray<ReadonlyArray<Op>> => ops.map((_, i) => [...ops.slice(0, i), ...ops.slice(i + 1)]).filter((x) => x.length > 0)

const RUNS = runs(40)
const options = { runs: RUNS, size: 30, display: showOps, shrink: shrinkOps, known: KNOWN, limit: "300 seconds" }
const started = Date.now()
finish(Effect.gen(function* () {
  yield* property("memory answers each failing callee as the table says", sequences, check(memoryDriver), options)
  yield* property("SQLite, restarted, answers each failing callee as the table says", sequences, check(sqliteDriver), options)
  yield* property("TestRuntime answers each failing callee as the table says", sequences, check(testDriver), options)
  yield* property("Http.provider in front of Http.handler answers each failing callee as the table says", sequences, check(httpDriver), options)
  console.log(`# unhappy ran in ${Date.now() - started} ms`)
}) as Effect.Effect<void>)
