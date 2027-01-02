/**
 * Property suite: policies and idempotency keys (the coverage matrix's
 * proposal 10, rows G3 and G7). Declared shapes (decision 289), every pair:
 *
 * - `site`: where the policy is: around a call from Effect code
 *   (`Policy.retry`, `Effect.timeout`), on the function's implementation
 *   (`Fn.implement(F)(run, { retry, timeout })`), or on the implementation
 *   of a function an actor requests (the request durable, re-sent after a
 *   restart with the same key);
 * - `policy`: none, a retry (`Schedule.recurs(2)`), a retry with a delay
 *   between attempts, a timeout, a retry with a timeout;
 * - `callee`: answers, fails once then answers, fails twice then answers,
 *   always fails, dies, is slow (held until the timeout interrupts it, where
 *   there is one; a case's timeout is short only where the model says it ends
 *   the call, and cannot fire elsewhere, ticket 632);
 * - `key`: the call's key given (`Idempotency.withIdempotencyKey`), or none;
 * - `provider`: memory, SQLite, `Http.provider` over `Http.handler`;
 * - `fault`: none, an interruption during the first attempt, a restart of
 *   the provider during the first attempt (or, for a retry with a delay,
 *   between attempts; only where the call is durable: an actor's request).
 *
 * The oracle (the guide, "Policies, timers and budgets" and "Idempotency
 * keys"; `Policy.ts`): the outcome is a model's of the schedule (a failure
 * retried while attempts remain, a defect never retried and its call ended
 * interrupted on every site and provider (decision 636: a crashed
 * implementation is reported on its host, its call interrupted), a timeout ending
 * the call, interrupted where the implementation's own, a `TimeoutError`
 * where the caller's); the attempts' keys are the call's key and then
 * `derive(key, "retry", n)`; a function deduplicating by key sees exactly as
 * many distinct keys as the model has attempts, a restart's re-sends
 * included (each key's effect applied once); an actor's request derives
 * the same key on every provider and across a restart; an interruption or
 * a timeout interrupts the attempt in flight, and no attempt starts after
 * it. Decision 293: nothing about the order of messages is checked.
 *
 * A callee that dies is not sampled with the rest: every one of its classes
 * (site × provider × fault × policy × key, each site with its own faults) is
 * run, in a pass of its own whose coverage fails for any class missing. The
 * pairs once drew it with no fault only on SQLite, which hid a model that
 * still said "defect" after decision 636.
 *
 * A second property, key spellings × provider × path: a key either travels
 * unchanged to the implementation (and derives the same keys) on every
 * provider, or `withIdempotencyKey` refuses it when given.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH` (SQLite files),
 * `SHEM_PROPERTY_DEBUG` (each case on stderr).
 */
import { Cause, Context, Effect, Exit, Fiber, Layer, Logger, Schedule, Schema, Scope } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Fn, Http, Idempotency, Method, Policy, ShemProvider } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish, seed } from "./common.js"
import { combinations, Coverage, dimension, product, rng, seedOf, shapePass } from "./shapes.js"
import type { Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const debug = process.env.SHEM_PROPERTY_DEBUG !== undefined
const quiet = Logger.layer([])

// ---------------------------------------------------------------- dimensions

const site = dimension("site", ["call", "implementation", "actor request"] as const)
const policy = dimension("policy", ["none", "retry", "retry with delay", "timeout", "retry and timeout"] as const)
const callee = dimension("callee", ["answers", "fails once", "fails twice", "always fails", "dies", "slow"] as const)
/** The callees the pairs sample: all but `dies`, whose every class runs in a pass of its own (`diesClasses`). */
const sampled = dimension("callee", callee.shapes.filter((c) => c !== "dies"))
/** A site's faults: a restart only where the call is durable, an actor's request. */
const faultsOf = (s: string) => dimension("fault", s === "actor request" ? fault.shapes : ["none", "interrupt"])
const keyed = dimension("key", ["given", "none"] as const)
const provider = dimension("provider", ["memory", "sqlite", "http"] as const)
const fault = dimension("fault", ["none", "interrupt", "restart"] as const)
/** Where a fault lands (derived from the row, `inDelay`): during the first attempt, or in a delayed retry's wait. */
const point = dimension("fault point", ["no fault", "in an attempt", "between attempts"] as const)
type Site = typeof site.shapes[number]; type PolicyShape = typeof policy.shapes[number]; type Callee = typeof callee.shapes[number]
type ProviderShape = typeof provider.shapes[number]; type Fault = typeof fault.shapes[number]
interface Case { readonly site: Site; readonly policy: PolicyShape; readonly callee: Callee; readonly key: "given" | "none"; readonly provider: ProviderShape; readonly fault: Fault }
const showCase = (c: Case) => `${c.site}: policy ${c.policy}, callee ${c.callee}, key ${c.key}, ${c.provider}, fault ${c.fault}`

const ATTEMPT_MS = 10, SLOW_MS = 600, HOLD_MS = 400, TIMEOUT_MS = 250, DELAY_MS = 60
/** A timeout that never fires: past the case's own limit (20 s), which fails the case, never passes it. */
const UNREACHED_MS = 60_000
/**
 * A case's timeout, fixed by order, not raced against the machine's speed (ticket 632): short only where the model's
 * outcome is the timeout's, a slow callee's with no interruption (its slow attempt then held until the timeout
 * interrupts it, never answering); anywhere else it cannot fire, so the schedule's attempts, or the interruption, end
 * the call whatever the load. (Before, attempts of 10 ms under a 250 ms timeout: a loaded machine's timeout ended a
 * call of an always-failing callee after its second attempt, and "error after three" became "timed out".)
 */
const timeoutOf = (c: Case) => c.callee === "slow" && c.fault !== "interrupt" ? TIMEOUT_MS : UNREACHED_MS
/** Whether a slow attempt is held until it is interrupted (the timeout's to end), not answered after `SLOW_MS`. */
const heldSlow = (c: Case) => timed(c.policy) && timeoutOf(c) === TIMEOUT_MS
/** Whether the fault lands in the delay between attempts (a delayed retry whose first attempt fails), not during the
 *  first attempt: a restart between attempts, or an interruption while the schedule waits. */
const inDelay = (c: Case) => c.policy === "retry with delay" && c.fault !== "none" && (c.fault === "restart" || behaviour(c.callee, 0) === "fail")
const retries = (p: PolicyShape) => p === "retry" || p === "retry with delay" || p === "retry and timeout"
const timed = (p: PolicyShape) => p === "timeout" || p === "retry and timeout"
const scheduleOf = (p: PolicyShape) => p === "retry with delay" ? Schedule.recurs(2).pipe(Schedule.addDelay(() => Effect.succeed(DELAY_MS))) : Schedule.recurs(2)

// ---------------------------------------------------------------- the model

/** What attempt `i` does. */
const behaviour = (c: Callee, i: number): "answer" | "fail" | "die" | "slow" =>
  c === "answers" ? "answer" : c === "fails once" ? (i < 1 ? "fail" : "answer") : c === "fails twice" ? (i < 2 ? "fail" : "answer")
  : c === "always fails" ? "fail" : c === "dies" ? "die" : "slow"
/** The model's outcome and attempt count. Outcomes: `ok <attempt>`, `error`, `defect`, `interrupted`, `timed out`. */
const model = (c: Case): { readonly outcome: string; readonly attempts: number } => {
  if (c.fault === "interrupt") return { outcome: "interrupted", attempts: 1 }
  const max = retries(c.policy) ? 3 : 1
  for (let i = 0; ; i++) {
    const b = behaviour(c.callee, i)
    if (b === "answer") return { outcome: `ok ${i}`, attempts: i + 1 }
    // (a crash, never retried: its call ends interrupted, on every site and provider, decision 636)
    if (b === "die") return { outcome: "interrupted", attempts: i + 1 }
    if (b === "slow") return timed(c.policy) ? { outcome: c.site === "call" ? "timed out" : "interrupted", attempts: i + 1 } : { outcome: `ok ${i}`, attempts: i + 1 }
    if (i + 1 >= max) return { outcome: "error", attempts: i + 1 }
  }
}

// ---------------------------------------------------------------- the callee and the actor

/** The running case's observations (the callee is one implementation per case, reading this). */
interface Observed {
  readonly c: Case
  /** every key an attempt ran with (re-sends included), and the distinct ones in first-seen order */
  readonly seen: Array<string>; readonly order: Array<string>
  readonly interrupted: Array<string>
  /** attempts started after the fault was injected */
  startedAfterFault: number; faulted: boolean
  readonly inFlight: Promise<void>; signal: () => void
}
let cur: Observed | undefined
const observe = (c: Case): Observed => {
  let signal = () => {}
  const inFlight = new Promise<void>((r) => { signal = r })
  return { c, seen: [], order: [], interrupted: [], startedAfterFault: 0, faulted: false, inFlight, signal }
}

const F = Fn.define("ppf", { argument: Schema.Number, result: Schema.Number, error: Schema.String })
const calleeLayer = (c: Case) => Fn.implement(F)(() => Effect.gen(function* () {
  const st = cur!
  const k = (yield* Effect.service(Idempotency.IdempotencyKey)) ?? "(none)"
  st.seen.push(k)
  if (st.faulted) st.startedAfterFault++
  let i = st.order.indexOf(k)
  const first = i < 0
  if (first) { st.order.push(k); i = st.order.length - 1 }
  // (the first attempt, first time seen, holds while the fault is injected; a re-send after a restart does not)
  const hold = first && i === 0 && st.c.fault !== "none" && !inDelay(st.c)
  if (hold) st.signal()
  const b = behaviour(st.c.callee, i)
  yield* Effect.onInterrupt(hold ? Effect.sleep(HOLD_MS) : b === "slow" && heldSlow(st.c) ? Effect.never : Effect.sleep(b === "slow" ? SLOW_MS : ATTEMPT_MS), () => Effect.sync(() => { st.interrupted.push(k) }))
  // (a fault between attempts: signalled once the first attempt has failed, the schedule's delay then running)
  if (inDelay(st.c) && first && i === 0) st.signal()
  if (b === "fail") return yield* Effect.fail(`failed ${i}`)
  if (b === "die") return yield* Effect.die(new Error(`died ${i}`))
  return i
}), c.site === "call" || c.policy === "none" ? undefined as never : {
  ...(retries(c.policy) ? { retry: scheduleOf(c.policy) } : {}), ...(timed(c.policy) ? { timeout: `${timeoutOf(c)} millis` as const } : {})
} as never)

const A = Actor.define("ppa", { methods: { go: { result: Schema.String }, read: { result: Schema.String } } })
const outcomeText = (r: Exit.Exit<unknown, unknown>) => Exit.isSuccess(r) ? `ok ${String(r.value)}` : Exit.hasInterrupts(r) ? "interrupted" : "error"
const actor = Actor.implement(A)({
  state: Schema.String,
  on: { start: () => ({ state: "" }), ended: { go: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? outcome.value : Exit.hasInterrupts(outcome) ? "interrupted" : "error" }) } },
  methods: {
    go: Method.implement(A.methods.go)({
      calls: { f: Call.one(F) },
      on: { start: ({ request }) => [request.f(1)], response: { f: ({ response, succeed }) => [succeed(outcomeText(response))] } }
    }),
    read: ({ state, succeed }) => [succeed(state)]
  }
})

// ---------------------------------------------------------------- environments

type Ctx = Context.Context<never>
interface Env {
  /** Run an Effect against the current environment (the client's side). */
  readonly run: <X>(e: Effect.Effect<X, unknown, any>) => Effect.Effect<X, unknown>
  /** Close the provider (the server's, over Http) and build a new one over the same store. */
  readonly restart: Effect.Effect<void>
}
const scratchDir = () => {
  const base = process.env.SHEM_PROPERTY_SCRATCH
  if (base) { mkdirSync(base, { recursive: true }); return tempDir(join(base, "policy-")) }
  return tempDir(join(tmpdir(), "shem-policy-"))
}
const envFor = (c: Case, dir: string, outer: Scope.Scope) => Effect.gen(function* () {
  const durable = c.provider === "sqlite" || c.fault === "restart"
  const store = durable
    ? Context.get(yield* Layer.buildWithScope((c.provider === "sqlite" ? ShemProvider.sqliteStore(join(dir, "shem.db")) : ShemProvider.memoryStore) as unknown as Layer.Layer<ShemProvider.Store>, outer), ShemProvider.Store)
    : undefined
  const platform = () => (store ? ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store))) : ShemProvider.memory) as Layer.Layer<ShemProvider.ShemProvider>
  const server = () => ShemProvider.host(actor).pipe(Layer.provideMerge(calleeLayer(c)), Layer.provideMerge(platform()), Layer.provide(quiet)) as unknown as Layer.Layer<never>
  let scope = yield* Scope.fork(outer)
  let ctx: Ctx = yield* Layer.buildWithScope(server(), scope)
  let handle: Http.Handler | undefined
  const rehandle = Effect.gen(function* () { if (c.provider === "http") handle = yield* (Http.handler(A, F) as Effect.Effect<Http.Handler, never, any>).pipe(Effect.provide(ctx)) })
  yield* rehandle
  const client: Ctx | undefined = c.provider === "http"
    ? yield* Layer.buildWithScope(ShemProvider.remote({ functions: [F], actors: [A] }).pipe(
        Layer.provideMerge(Http.provider("http://policy.invalid", { fetch: ((input: string, init: RequestInit) => handle!(new Request(input, init))) as never })),
        Layer.provide(quiet)) as unknown as Layer.Layer<never>, outer)
    : undefined
  const env: Env = {
    run: (e) => Effect.suspend(() => (e as Effect.Effect<any, unknown, never>).pipe(Effect.provide(client ?? ctx))),
    restart: Effect.gen(function* () {
      yield* Scope.close(scope, Exit.void)
      yield* Effect.sleep(20)
      scope = yield* Scope.fork(outer)
      ctx = yield* Layer.buildWithScope(server(), scope)
      yield* rehandle
    }).pipe(Effect.orDie) as Effect.Effect<void>
  }
  return env
})

// ---------------------------------------------------------------- one case

const exitText = (e: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(e)) return typeof e.value === "number" ? `ok ${e.value}` : String(e.value)
  const err = Exit.findErrorOption(e)
  if (err._tag === "Some") return (err.value as { _tag?: string })?._tag === "TimeoutError" ? "timed out" : "error"
  if (Cause.hasDies(e.cause)) return "defect"
  return Exit.hasInterrupts(e) ? "interrupted" : `other ${String(e.cause).slice(0, 80)}`
}
/** The actor's own key for its invocations, per provider: the request it derives must be one key everywhere. */
const derivedFirst = new Map<string, string>()
const GIVEN = "pk-7"

const runCase = (c: Case): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  const dir = scratchDir()
  yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
  const st = observe(c)
  cur = st
  const outer = yield* Effect.scope
  const env = yield* envFor(c, dir, outer)
  const withKey = <X, E, R>(e: Effect.Effect<X, E, R>) => c.key === "given" ? e.pipe(Idempotency.withIdempotencyKey(GIVEN)) : e
  let got: string
  if (c.site === "actor request" && c.fault === "restart") {
    yield* env.run(withKey(Actor.client(A)().go.trigger()))
    yield* Effect.promise(() => st.inFlight)
    st.faulted = false
    yield* env.restart
    let state = ""
    for (let t = 0; t < 100 && state === ""; t++) {
      state = (yield* Effect.exit(env.run(Actor.client(A)().read()))).pipe((x) => Exit.isSuccess(x) ? x.value as string : "")
      if (state === "") yield* Effect.sleep(50)
    }
    got = state === "" ? "(no outcome after a restart)" : state
  } else {
    const call: Effect.Effect<unknown, unknown, any> = c.site === "actor request"
      ? withKey(Actor.client(A)().go())
      : Effect.suspend(() => {
        let e: Effect.Effect<unknown, unknown, any> = Fn.client(F)(1)
        if (c.site === "call" && retries(c.policy)) e = e.pipe(Policy.retry(scheduleOf(c.policy)))
        if (c.site === "call" && timed(c.policy)) e = Effect.timeout(e, timeoutOf(c))
        return withKey(e)
      })
    const fiber = yield* Effect.forkChild(env.run(call), { startImmediately: true })
    if (c.fault === "interrupt") {
      yield* Effect.promise(() => st.inFlight)
      st.faulted = true
      yield* Fiber.interrupt(fiber)
    }
    const exit = yield* Fiber.await(fiber)
    got = exitText(exit)
  }
  // (time for anything wrongly started after a fault, or an interruption on its way to the callee)
  yield* Effect.sleep(c.fault === "none" ? 20 : 150)
  cur = undefined
  const want = model(c)
  const why: Array<string> = []
  const outcome = c.fault === "interrupt" && c.site === "actor request" && got === "interrupted" ? "interrupted" : got
  if (outcome !== want.outcome) why.push(`the outcome is ${got}, not ${want.outcome}`)
  if (st.order.length !== want.attempts) why.push(`${st.order.length} distinct keys reached the callee (${st.seen.length} attempts), not ${want.attempts}: a function deduplicating by key would apply ${st.order.length} effects`)
  for (let i = 1; i < st.order.length; i++) if (st.order[i] !== Idempotency.derive(st.order[0]!, "retry", i - 1)) why.push(`attempt ${i}'s key is not derive(first, "retry", ${i - 1})`)
  if (c.key === "given" && c.site !== "actor request" && st.order[0] !== GIVEN) why.push(`the first attempt's key is ${st.order[0]}, not the call's ${GIVEN}`)
  if (st.order[0] === "(none)") why.push("an attempt ran with no key")
  if (c.site === "actor request" && c.key === "given" && st.order[0] !== undefined) {
    const before = derivedFirst.get(GIVEN)
    if (before === undefined) derivedFirst.set(GIVEN, st.order[0])
    else if (before !== st.order[0]) why.push(`the actor's request derived ${st.order[0]} from the key ${GIVEN}, elsewhere ${before}`)
  }
  if (c.site === "actor request" && c.key === "given" && st.order[0] === GIVEN) why.push("the actor's request kept its invocation's key instead of deriving one")
  if (c.fault === "interrupt" && st.startedAfterFault > 0) why.push(`${st.startedAfterFault} attempt(s) started after the interruption`)
  if (c.fault === "interrupt" && !inDelay(c) && !st.interrupted.includes(st.order[0]!)) why.push("the attempt in flight was not interrupted")
  if (want.outcome === "timed out" || (timed(c.policy) && c.callee === "slow" && c.fault === "none")) {
    if (!st.interrupted.includes(st.order[st.order.length - 1]!)) why.push("the timeout did not interrupt the attempt in flight")
  }
  if (debug) console.error(`# ${showCase(c)}: got ${got}; keys ${st.order.length} (${st.seen.length} runs); ${why.join("; ") || "ok"}`)
  return why.length === 0 ? undefined : fail(why.join("; "))
}).pipe(Effect.timeout("20 seconds"), Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(Cause.squash(cause)).split("\n")[0]}`))))) as Effect.Effect<Failure | undefined>

// ---------------------------------------------------------------- key spellings

const spelling = dimension("spelling", ["plain", "uuid", "latin-1", "long", "comma", "empty", "padded", "newline", "non-latin-1", "not a string"] as const)
const keyProvider = dimension("provider", ["memory", "sqlite", "http"] as const)
const path = dimension("path", ["function call", "actor request"] as const)
type Spelling = typeof spelling.shapes[number]
const spell = (s: Spelling, r: () => number): unknown => {
  const n = Math.floor(r() * 1000)
  switch (s) {
    case "plain": return `order-${n}`
    case "uuid": return Idempotency.derive("k", n)
    case "latin-1": return `café-${n}`
    case "long": return "k".repeat(2000 + n)
    case "comma": return `a, b; c=${n}`
    case "empty": return ""
    case "padded": return ` k${n} `
    case "newline": return `a\nb${n}`
    case "non-latin-1": return `日本-${n}`
    case "not a string": return n
  }
}
/** What `withIdempotencyKey` refuses: a key that cannot travel as an `Idempotency-Key` header unchanged. */
const unsendable = (k: unknown) => typeof k !== "string" || k === "" || /^[ \t]|[ \t]$/.test(k) || /[\u0000-\u001f\u007f]|[^\u0000-ÿ]/.test(k)
const keyCase = (row: Row, r: () => number) => ({ spelling: row["spelling"] as Spelling, provider: row["provider"] as ProviderShape, path: row["path"] as "function call" | "actor request", key: spell(row["spelling"] as Spelling, r) })
type KeyCase = ReturnType<typeof keyCase>
const showKey = (k: KeyCase) => `key ${k.spelling} (${JSON.stringify(k.key)?.slice(0, 40)}), ${k.provider}, ${k.path}`
const keyCheck = (k: KeyCase): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  const dir = scratchDir()
  yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
  const c: Case = { site: k.path === "actor request" ? "actor request" : "implementation", policy: "none", callee: "answers", key: "given", provider: k.provider, fault: "none" }
  const st = observe(c)
  cur = st
  const env = yield* envFor(c, dir, yield* Effect.scope)
  let keyed: Effect.Effect<unknown, unknown, any> | undefined
  let refused: string | undefined
  try {
    const call: Effect.Effect<unknown, unknown, any> = k.path === "actor request" ? Actor.client(A)().go() : Fn.client(F)(1)
    keyed = call.pipe(Idempotency.withIdempotencyKey(k.key as string))
  } catch (e) { refused = e instanceof Error ? e.message : String(e) }
  const exit = keyed ? yield* Effect.exit(env.run(keyed)) : undefined
  cur = undefined
  if (unsendable(k.key)) return refused !== undefined ? undefined : fail(`withIdempotencyKey took a key that cannot travel as a header unchanged; the call ${exit ? exitText(exit) : "?"}, the callee saw ${JSON.stringify(st.order[0])?.slice(0, 60)}`)
  if (refused !== undefined) return fail(`withIdempotencyKey refused a key that travels unchanged: ${refused}`)
  if (!exit || !Exit.isSuccess(exit)) return fail(`the call ended ${exit ? exitText(exit) : "?"}`)
  const want = k.path === "function call" ? k.key as string : Idempotency.derive(k.key as string, "go", "request", 0)
  return st.order[0] === want ? undefined : fail(`the callee saw ${JSON.stringify(st.order[0])?.slice(0, 60)}, not ${JSON.stringify(want).slice(0, 60)}`)
}).pipe(Effect.timeout("10 seconds"), Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(Cause.squash(cause)).split("\n")[0]}`))))) as Effect.Effect<Failure | undefined>

// ---------------------------------------------------------------- the suite

/** A dying callee's class, by its row: `<site>/<provider>/<fault>/<policy>/<key>`. */
const diesClass = (row: Row) => [row["site"], row["provider"], row["fault"], row["policy"], row["key"]].join("/")
const started = Date.now()
finish(Effect.gen(function* () {
  // (each site's valid shapes: a restart only where the call is durable, an actor's request; every pair within)
  const coverage = new Coverage("policy", [site, policy, sampled, keyed, provider, fault, point])
  const r = rng(seedOf(`${seed}/policy`))
  const paired: Array<Row> = site.shapes.flatMap((s) => combinations([policy, sampled, keyed, provider, faultsOf(s)], 60, r).map((row) => ({ ...row, site: s })))
  // (a fault between attempts on every site and provider, each fault the site has: the pairs above need not hold one)
  const between: Array<Row> = site.shapes.flatMap((s) => provider.shapes.flatMap((pv) => (s === "actor request" ? ["interrupt", "restart"] : ["interrupt"]).map((f, i) =>
    ({ site: s, policy: "retry with delay", callee: i === 0 ? "always fails" : "fails twice", key: pv === "http" ? "given" : "none", provider: pv, fault: f }))))
  const rows = [...paired, ...between].map((row) => ({ ...row, "fault point": row["fault"] === "none" ? "no fault" : inDelay(row as unknown as Case) ? "between attempts" : "in an attempt" }))
  yield* shapePass("policies: the outcome is the schedule's, each attempt's key derived, each key's effect applied once (a restart's re-sends included), a fault interrupts the attempt in flight", coverage, rows,
    (row) => row as unknown as Case, runCase, showCase)
  coverage.report()
  // (a callee that dies: every class, each named, and a coverage that fails for any class not run)
  const dies: Array<Row> = site.shapes.flatMap((s) => product([provider, faultsOf(s), policy, keyed]).map((row) => ({ ...row, site: s, callee: "dies" })))
    .map((row) => ({ ...row, "dies class": diesClass(row) }))
  const diesCoverage = new Coverage("policy dies", [dimension("dies class", dies.map((row) => row["dies class"]!))])
  yield* shapePass("policies, a callee that dies: its call ends interrupted, attempted once, on every site, provider, fault, policy and key (decision 636; every class)", diesCoverage, dies,
    (row) => row as unknown as Case, runCase, showCase)
  diesCoverage.report()
  const t1 = Date.now()
  const keyCoverage = new Coverage("idempotency keys", [spelling, keyProvider, path])
  const kr = rng(seedOf(`${seed}/policy/keys`))
  yield* shapePass("idempotency keys: a key travels unchanged to the implementation on every provider, or withIdempotencyKey refuses it", keyCoverage,
    combinations([spelling, keyProvider, path]), (row) => keyCase(row, kr), keyCheck, showKey)
  keyCoverage.report()
  console.log(`# policy ran in ${Date.now() - started} ms (${rows.length} policy cases and ${dies.length} of a callee that dies in ${t1 - started} ms; key spellings in ${Date.now() - t1} ms)`)
}) as Effect.Effect<void>)
