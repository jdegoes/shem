/**
 * Property suite: option and config fuzz. Decisions 166–281 (pattern OV)
 * found options accepted while invalid and then silently ignored or
 * misread: NaN set no step limit, NaN placed no budget, a misspelled key
 * dropped. Each case takes one option site and gives it a generated value
 * (NaN, ±Infinity, negative, zero, fractional, 2⁵³, 1e300, a string, a
 * malformed duration, an Invalid Date, a date past 2189) or a misspelled
 * key (one edit away, as a variable passes it past TypeScript's excess-key
 * check), and requires the option refused (when built or used, naming
 * itself) or observably honoured by a probe:
 *
 * - `Harness.loop`'s `maxSteps`: a model that keeps calling a tool fails
 *   with "step limit" after exactly that many steps;
 * - `Fn.implement`'s `timeout`: a 30 ms call ends interrupted iff the
 *   timeout is shorter;
 * - `Model.withBudget`'s `perStep` (and `resource`): prompts spend it until
 *   `Budget.memory`'s limit refuses one with "budget exceeded";
 * - `Budget.memory`'s limits;
 * - `Timer.Sleep`'s `millis` on memory and TestRuntime: a sleep ends after
 *   that long (NaN and negatives as 0, decision 191; past the start of 2189,
 *   Infinity included, never: the guide);
 * - a client's `triggerAt(at)`, an actor's and a function's: a call at `at`;
 * - `Http.provider`'s `fetch` and `headers`.
 *
 * (Cluster's, Cloudflare's and Golem's options are typed records their own
 * suites cover; `ClaudeAgent.layer`'s run-owned options are a documented
 * requirement, decision 280.)
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (./common.ts);
 * `SHEM_PROPERTY_DEBUG` prints each case on stderr.
 */
import { Arbitrary, Cause, Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Budget, Fn, Harness, Http, Model, ShemProvider, TestRuntime, Timer, Call, Method } from "../../src/shem/index.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, oneOf, property, runs, show } from "./common.js"
import { Coverage, dimension, shapePass } from "./shapes.js"
import { optionsObjects } from "./options-sites.js"

// ---------------------------------------------------------------- values

const NUMBERS: ReadonlyArray<unknown> = [Number.NaN, -1, 0, 0.5, 1, 2, 3, 7, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53, 1e300, -0, "3", null, undefined]
type Site = "maxSteps" | "timeout" | "perStep" | "budgetLimit" | "sleep" | "triggerAt" | "provider"
interface Case { readonly site: Site; readonly value: unknown; readonly misspelled: boolean }
const DURATIONS: ReadonlyArray<unknown> = [...NUMBERS, "1 millis", "20 millis", "1 second", "nope", "-5 millis", "Infinity", {}]
const LAST = Date.UTC(2189, 0, 1)
const DATES: ReadonlyArray<string> = ["invalid", "past", "soon", "2200", "3000"]
const cases: Arbitrary.Arbitrary<Case> = oneOf<Case>(
  Arbitrary.map(Arbitrary.all({ value: elementOf(NUMBERS), misspelled: elementOf([false, false, true]) }), (x): Case => ({ site: "maxSteps", ...x })),
  Arbitrary.map(Arbitrary.all({ value: elementOf(DURATIONS), misspelled: elementOf([false, false, true]) }), (x): Case => ({ site: "timeout", ...x })),
  Arbitrary.map(Arbitrary.all({ value: elementOf(NUMBERS), misspelled: elementOf([false, false, true]) }), (x): Case => ({ site: "perStep", ...x })),
  Arbitrary.map(elementOf(NUMBERS), (value): Case => ({ site: "budgetLimit", value, misspelled: false })),
  Arbitrary.map(elementOf<unknown>([Number.NaN, -1, 0, 0.5, 30, Number.POSITIVE_INFINITY, 1e300, 2 ** 53, -0]), (value): Case => ({ site: "sleep", value, misspelled: false })),
  Arbitrary.map(Arbitrary.all({ value: elementOf(DATES), misspelled: elementOf([false, true]) }), (x): Case => ({ site: "triggerAt", value: x.value, misspelled: x.misspelled })),
  Arbitrary.map(elementOf<unknown>(["fetch", "headers"]), (value): Case => ({ site: "provider", value, misspelled: true })))
const showCase = (c: Case) => `${c.site}${c.misspelled ? (c.site === "triggerAt" ? " (a function's)" : " (key misspelled)") : ""} = ${show(c.value)}`

// ---------------------------------------------------------------- probes

const quiet = Logger.layer([])
const threw = (f: () => unknown): string | undefined => { try { f(); return undefined } catch (e) { return String(e instanceof Error ? e.message : e).split("\n")[0]! } }
const exitText = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? `ok ${JSON.stringify(e.value)}` : Exit.findErrorOption(e)._tag === "Some" ? `error ${JSON.stringify((Exit.findErrorOption(e) as { value: unknown }).value)}`
  : Cause.hasDies(e.cause) ? `defect ${String(Cause.squash(e.cause)).split("\n")[0]!.slice(0, 120)}` : Exit.hasInterrupts(e) ? "interrupted" : `other ${String(e.cause).slice(0, 80)}`

/** Harness.loop's maxSteps: a model that calls a tool for 8 steps, then answers. */
const Ping = Fn.define("hoping", { argument: { n: Schema.Number }, result: Schema.Number })
const ping = Fn.implement(Ping)(({ n }) => Effect.succeed(n))
const maxStepsProbe = (c: Case) => Effect.gen(function* () {
  const v = c.value
  const valid = Number.isInteger(v) && (v as number) >= 1
  const options = c.misspelled ? { tools: [Ping], workspaceTools: false, maxStep: 2 } : { tools: [Ping], workspaceTools: false, maxSteps: v }
  let loop: unknown
  const refused = threw(() => { loop = Harness.loop(options as never) })
  if (refused !== undefined) return c.misspelled || !valid || v == null ? undefined : fail(`Harness.loop refused maxSteps ${show(v)}: ${refused}`)
  if (c.misspelled) {
    // (refused, or honoured: a limit of 2)
  } else if (!valid && v != null) return fail(`Harness.loop accepted maxSteps ${show(v)}, which is no step limit`)
  let steps = 0
  const model = Model.scripted((a) => { steps++; return a.messages.filter((m) => m.role === "tool").length < 8 ? { text: "", calls: [{ id: `c${steps}`, name: Ping.name, params: { n: steps } }] } : { text: "done" } })
  const exit = yield* Effect.exit(Effect.timeout(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(ShemProvider.host(loop as never).pipe(Layer.provide(Layer.merge(model, ping)), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as Layer.Layer<never>), Effect.scoped), "10 seconds"))
  // (null, as undefined, leaves the default: an option not given)
  const limit = c.misspelled ? 2 : v == null ? 16 : (v as number)
  const want = limit <= 8 ? `error "step limit" after ${limit} steps` : "ok after 9 steps"
  const got = `${Exit.isSuccess(exit) ? "ok" : exitText(exit)} after ${steps} steps`
  if (got === want) return undefined
  return fail(`maxSteps ${c.misspelled ? "misspelled maxStep: 2" : show(v)}: the prompt ended ${got}, not ${want}`)
})

/** Fn.implement's timeout: a call that takes 30 ms. */
const Slow = Fn.define("hoslow", { argument: { ms: Schema.Number }, result: Schema.Number })
/** A duration's milliseconds, or undefined if it is not one (NaN, negative, a string that is not a duration). */
const durationMs = (v: unknown): number | undefined => {
  if (typeof v === "number") return Number.isNaN(v) || v < 0 ? undefined : v
  // ({} is a DurationObject of nothing: zero, a Duration.Input the types take; pass 109)
  if (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0) return 0
  if (typeof v !== "string") return undefined
  const m = /^(\d+(?:\.\d+)?) (millis|second)s?$/.exec(v)
  return v === "Infinity" ? Number.POSITIVE_INFINITY : m ? Number(m[1]) * (m[2] === "second" ? 1000 : 1) : undefined
}
const timeoutProbe = (c: Case) => Effect.gen(function* () {
  const v = c.value
  const ms = v === undefined ? Number.POSITIVE_INFINITY : durationMs(v)
  const policy = c.misspelled ? { timeot: "1 millis" } : { timeout: v }
  let layer: unknown
  const refused = threw(() => { layer = Fn.implement(Slow)(({ ms }) => Effect.as(Effect.sleep(ms), ms), policy as never) })
  if (refused !== undefined) return c.misspelled || ms === undefined ? undefined : fail(`Fn.implement refused the timeout ${show(v)}: ${refused}`)
  const exit = yield* Effect.exit(Effect.timeout(Fn.client(Slow)({ ms: 30 }), "2 seconds").pipe(Effect.provide(Layer.provideMerge(layer as Layer.Layer<never>, ShemProvider.memory).pipe(Layer.provide(quiet)))))
  const got = exitText(exit)
  if (c.misspelled) return got === "interrupted" ? undefined : fail(`the policy { timeot: "1 millis" } (misspelled) was accepted and ignored: the call answered ${got}`)
  if (ms === undefined) return fail(`Fn.implement accepted the timeout ${show(v)}, which is no duration; a 30 ms call answered ${got}`)
  const want = ms < 30 ? "interrupted" : "ok 30"
  return got === want ? undefined : fail(`the timeout ${show(v)}: a 30 ms call answered ${got}, not ${want}`)
})

/** Model.withBudget's perStep: two prompts of one model step each, against a limit of 2. */
const perStepProbe = (c: Case) => Effect.gen(function* () {
  const v = c.value
  const valid = typeof v === "number" && Number.isFinite(v) && v >= 0
  const options = c.misspelled ? { resourc: "steps", perStep: 2 } : { resource: "steps", perStep: v }
  const model = Model.scripted(() => ({ text: "hi" }))
  let budgeted: any
  const refused = threw(() => { budgeted = model.pipe(Model.withBudget(options as never)) })
  if (refused !== undefined) return c.misspelled || !valid ? undefined : fail(`Model.withBudget refused perStep ${show(v)}: ${refused}`)
  const env = ShemProvider.host(Harness.loop({ workspaceTools: false })).pipe(Layer.provide(budgeted.pipe(Layer.provide(Budget.memory({ steps: 2 })))), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>
  const outcomes = yield* Effect.exit(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const one = () => Effect.map(Effect.exit(Effect.timeout(Ch.runDrain(h.prompt({ text: "go" })), "5 seconds")), (e) => Exit.isSuccess(e) ? "ok" : exitText(e))
    return [yield* one(), yield* one()]
  }).pipe(Effect.provide(env), Effect.scoped))
  if (Exit.isFailure(outcomes)) return valid && !c.misspelled ? fail(`perStep ${show(v)}: the harness did not run: ${exitText(outcomes)}`) : undefined
  const [a, b] = outcomes.value
  if (c.misspelled) {
    const honoured = a === "ok" && b === 'error "budget exceeded"'
    return honoured ? undefined : fail(`Model.withBudget({ resourc: "steps", perStep: 2 }) (misspelled) was accepted and ignored: the prompts answered ${a}, ${b}`)
  }
  if (!valid) {
    // (refused when used: each step's spend dies, a defect, not a spend)
    return a !== "ok" && b !== "ok" && !a!.includes("budget exceeded") ? undefined : fail(`perStep ${show(v)} is no amount, yet the prompts answered ${a}, ${b}`)
  }
  const want = [(v as number) <= 2 ? "ok" : 'error "budget exceeded"', 2 * (v as number) <= 2 ? "ok" : 'error "budget exceeded"']
  return a === want[0] && b === want[1] ? undefined : fail(`perStep ${show(v)} against a limit of 2: the prompts answered ${a}, ${b}, not ${want.join(", ")}`)
})

/** Budget.memory's limits. */
const budgetProbe = (c: Case) => Effect.gen(function* () {
  const v = c.value
  const valid = typeof v === "number" && Number.isFinite(v) && v >= 0
  const exit = yield* Effect.exit(Effect.gen(function* () {
    const b = yield* Budget.Budget
    const spent = yield* Effect.exit(b.spend("r", 1))
    return `${Exit.isSuccess(spent) ? "spent" : "refused"}`
  }).pipe(Effect.provide(Budget.memory({ r: v as number }))))
  if (!valid) return Exit.isFailure(exit) ? undefined : fail(`Budget.memory accepted the limit ${show(v)}, which is no count (a spend of 1 was ${exit.value})`)
  const want = (v as number) >= 1 ? "spent" : "refused"
  return Exit.isSuccess(exit) && exit.value === want ? undefined : fail(`Budget.memory's limit ${show(v)}: a spend of 1 was ${Exit.isSuccess(exit) ? exit.value : exitText(exit)}, not ${want}`)
})

/** Timer.Sleep's millis, inside an actor, on memory and TestRuntime. */
const Napper = Actor.define("hnapper", { methods: { nap: { argument: { ms: Schema.Number }, result: Schema.String } } })
const napper = Actor.implement(Napper)({ methods: { nap: Method.implement(Napper.methods.nap)({
  calls: { wait: Call.one(Timer.Sleep) },
  on: { start: ({ argument: state, request }) => [request.wait({ millis: state.ms })], response: { wait: ({ succeed }) => [succeed("woke")] } }
}) } })
const sleepProbe = (c: Case) => Effect.gen(function* () {
  const ms = c.value as number
  const never = !(Date.now() + (ms > 0 ? ms : 0) < LAST)
  const want = never ? "still asleep" : "woke"
  const mem = yield* Effect.exit(Effect.timeout(Actor.client(Napper)().nap({ ms }), "500 millis").pipe(Effect.provide(ShemProvider.host(napper).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))))
  const memGot = Exit.isSuccess(mem) ? "woke" : String(mem.cause).includes("TimeoutError") ? "still asleep" : exitText(mem)
  const rt = new TestRuntime().register(napper)
  const h = rt.invoke(Actor.idFor(Napper)(), Napper.methods.nap, { ms })
  rt.run()
  rt.advance(1000)
  rt.run()
  const line = rt.inbox.find((l) => l.startsWith(`${h.id} `))
  const rtGot = line === undefined ? "still asleep" : line === `${h.id} = "woke"` ? "woke" : line
  if (memGot !== want) return fail(`a sleep of ${show(ms)} ms on memory: ${memGot} after 500 ms, not ${want}`)
  if (rtGot !== want) return fail(`a sleep of ${show(ms)} ms on TestRuntime: ${rtGot} after 1000 ms advanced, not ${want}`)
  return undefined
})

/** A client's triggerAt(at): an actor's method and a function, each counting its calls. */
const Ticks = Actor.define("hoticks", { methods: { tick: {}, count: { result: Schema.Number } } })
const ticks = Actor.implement(Ticks)({ state: Schema.Number, methods: { tick: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) } })
const Tock = Fn.define("hotock", {})
let tocks = 0
const tock = Fn.implement(Tock)(() => Effect.sync(() => { tocks++ }))
const dateOf = (w: string): Date => w === "invalid" ? new Date(Number.NaN) : w === "past" ? new Date(Date.now() - 1000) : w === "soon" ? new Date(Date.now() + 30) : new Date(Date.UTC(Number(w), 0, 1))
const triggerAtProbe = (c: Case) => Effect.gen(function* () {
  const w = c.value as string
  const at = dateOf(w)
  const want = w === "past" || w === "soon" ? "1" : w === "invalid" ? "refused" : "0"
  const before = tocks
  const got = yield* Effect.gen(function* () {
    const t = Actor.client(Ticks)()
    const s = c.misspelled ? Effect.suspend(() => { const f = Fn.client(Tock); return f.triggerAt(at) }) : t.tick.triggerAt(at)
    const sent = yield* Effect.exit(s as Effect.Effect<void, never, any>)
    if (Exit.isFailure(sent)) return "refused"
    yield* Effect.sleep("150 millis")
    return c.misspelled ? String(tocks - before) : String(yield* t.count())
  }).pipe(Effect.provide(ShemProvider.host(ticks).pipe(Layer.provideMerge(tock), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))))
  const which = c.misspelled ? "Fn.client(F).triggerAt" : "an actor client's triggerAt"
  if (got === want) return undefined
  return fail(`${which} at ${w === "invalid" ? "an Invalid Date" : at.toISOString()}: ${got === "refused" ? "refused" : `${got} calls after 150 ms`}, not ${want === "refused" ? "refused" : `${want} calls`}`)
})

/** Http.provider's options, a key misspelled. */
const Pinger = Actor.define("hopinger", { methods: { ping: { result: Schema.String } } })
const pinger = Actor.implement(Pinger)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })
const providerProbe = (c: Case) => Effect.gen(function* () {
  const k = c.value as "fetch" | "headers"
  const handle = yield* Http.handler(Pinger)
  const guarded = Http.verified((r) => Effect.succeed(r.headers.get("x-token") === "t"))(handle)
  const fetchFn = ((input: string, init: RequestInit) => guarded(new Request(input, init))) as never
  const options = k === "fetch" ? { fetchh: fetchFn, headers: { "x-token": "t" } } : { fetch: fetchFn, header: { "x-token": "t" } }
  let layer: unknown
  const refused = threw(() => { layer = Http.provider("http://shem.invalid", options as never) })
  if (refused !== undefined) return undefined
  const exit = yield* Effect.exit(Effect.timeout(Actor.client(Pinger)().ping(), "3 seconds").pipe(
    Effect.provide(ShemProvider.remote({ actors: [Pinger] }).pipe(Layer.provideMerge(layer as Layer.Layer<ShemProvider.ShemProvider>), Layer.provide(quiet)))))
  return fail(`Http.provider accepted the misspelled option ${k === "fetch" ? "fetchh" : "header"} and ignored it: the call answered ${exitText(exit)}`)
}).pipe(Effect.provide(ShemProvider.host(pinger).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))), Effect.scoped)

// ---------------------------------------------------------------- the property

// (the causes pass 102 found, an unchecked timeout, unread option keys and an Invalid Date triggered at, are fixed)
const KNOWN: ReadonlyArray<Known> = []
const stats = new Map<Site, number>()
const check = (c: Case): Effect.Effect<Failure | undefined> => {
  stats.set(c.site, (stats.get(c.site) ?? 0) + 1)
  const probe = c.site === "maxSteps" ? maxStepsProbe(c) : c.site === "timeout" ? timeoutProbe(c) : c.site === "perStep" ? perStepProbe(c) : c.site === "budgetLimit" ? budgetProbe(c)
    : c.site === "sleep" ? sleepProbe(c) : c.site === "triggerAt" ? triggerAtProbe(c) : providerProbe(c)
  return Effect.tap((probe as Effect.Effect<Failure | undefined>).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the probe itself failed: ${String(cause).split("\n")[0]}`)))),
    (f) => Effect.sync(() => { if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}: ${f ? f.reason : "ok"}`) }))
}
const started = Date.now()
finish(Effect.gen(function* () {
  yield* property("every numeric option and option key is refused, or honoured as a probe observes it", cases, check,
    { runs: runs(120), display: showCase, known: KNOWN, limit: "900 seconds" })
  // (decision 289: every site × every value it is given × spelled or misspelled, beside the random cases)
  const label = (v: unknown) => Object.is(v, -0) ? "-0" : show(v)
  const SLEEPS: ReadonlyArray<unknown> = [Number.NaN, -1, 0, 0.5, 30, Number.POSITIVE_INFINITY, 1e300, 2 ** 53, -0]
  const bySite: ReadonlyArray<readonly [Site, ReadonlyArray<unknown>, ReadonlyArray<boolean>]> = [
    ["maxSteps", NUMBERS, [false, true]], ["timeout", DURATIONS, [false, true]], ["perStep", NUMBERS, [false, true]], ["budgetLimit", NUMBERS, [false]],
    ["sleep", SLEEPS, [false]], ["triggerAt", DATES, [false, true]], ["provider", ["fetch", "headers"], [true]]]
  const dims = [dimension("site", bySite.map(([site]) => site)), dimension("misspelled", ["no", "yes"] as const),
    ...bySite.map(([site, values]) => dimension(`${site} value`, values.map(label)))]
  const rows = bySite.flatMap(([site, values, spellings]) => values.flatMap((v) => spellings.map((m) => ({ site, misspelled: m ? "yes" : "no", [`${site} value`]: label(v) }))))
  const caseOf = (row: Record<string, string>): Case => {
    const [site, values] = bySite.find(([s]) => s === row["site"])!
    return { site, value: values.find((v) => label(v) === row[`${site} value`]), misspelled: row["misspelled"] === "yes" }
  }
  const coverage = new Coverage("options", dims)
  yield* shapePass("every numeric option and option key is refused, or honoured as a probe observes it", coverage, rows, caseOf, check, showCase)
  coverage.report()
  // (every options object, its keys, values and carriers: types and run time, options-sites.ts)
  if (process.env.SHEM_OPTIONS_ONLY !== "values") yield* optionsObjects
  console.log(`# options ran in ${Date.now() - started} ms; cases by site: ${[...stats].map(([k, n]) => `${k} ${n}`).join(", ")}`)
}) as Effect.Effect<void>)
