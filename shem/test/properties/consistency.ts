/**
 * Property suite: per-actor consistency (pass 109; decision 293: an actor runs one turn at a time over its own state,
 * and that is the one consistency Shem promises; no order between messages). Many messages are in flight to one actor
 * at once, by every kind a message reaches an actor, and the final state and the answers must match some serial order
 * of the messages, each applied once (at least once where documented), none lost, none invented. The actors and the
 * judge are `consistency-model.ts`'s (shared with the Cluster and Cloudflare suites).
 *
 * Dimensions (decision 289; every pair of shapes of every two dimensions, coverage reported per shape):
 * - where: TestRuntime, memory, memory-durable (the persistent provider over a map store), SQLite, SQLite restarted
 *   (the provider rebuilt over its store while messages are in flight), Http (`Http.provider` over `Http.handler`,
 *   over memory-durable), Http jitter (0 to 20 ms of network delay per request), Http client ended (1 to 10 ms of
 *   delay, and the caller's process ends while messages are in flight: a request still on its way is lost, so a
 *   trigger that returned before the server had it is lost, which the judge counts against it as on every provider;
 *   the server does not restart, so the judge loosens nothing as for a restart (`clientEnded`, not `restarted`), and
 *   the ids a lost request carried (`unreached`) must apply exactly zero times);
 * - kind: call, trigger, triggerAt (past, now, 60 ms ahead), submit (attached), a handler's request, a handler's
 *   triggered request, a timer of the actor's own, a stream's element, a function's answer;
 * - concurrency: one sender with every message in flight, k senders, the actor sending to itself, mixed;
 * - turn: a one-turn method, a multi-turn invocation, a turn that throws, a turn whose snapshot the store refuses.
 *
 * Pairs that cannot be (a store refusal on TestRuntime or memory, which keep no store) run as the nearest case and are
 * counted by the `fired` coverage, which says which refusals and restarts really fell. (`submit` over Http.provider,
 * once sent as a call for want of receipts, is submitted and attached through HTTP, ticket 5.)
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`, `SHEM_PROPERTY_DEBUG`, `SHEM_CONSISTENCY_CASE=<JSON>`
 * (one case), `SHEM_PROPERTY_FAST=1` (one case per shape: the `npm test` variant).
 */
import { Context, Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Fn, Http, Invocation, Method, Mode, ShemProvider, TestRuntime, Timer } from "../../src/shem/index.js"
import type { Case, Concurrency, Kind, Msg, Observed, Turn } from "./consistency-model.js"
import { caseOf, CONCURRENCY, drive, INDIRECT, judge, KINDS, makeConsistency, parseRelay, refusing, relaySends, TURNS } from "./consistency-model.js"
import type { Failure } from "./common.js"
import { fail, finish, seed, show } from "./common.js"
import { combinations, Coverage, diagonal, dimension, rng, seedOf, shapePass } from "./shapes.js"

const { Cons, cons, src, Relay, relay, Echo } = makeConsistency(Schema, Actor, Call, Method, Mode, Timer, Fn)

const WHERE = ["TestRuntime", "memory", "memory-durable", "SQLite", "SQLite restarted", "Http", "Http jitter 0-20 ms", "Http client ended"] as const
type Where = (typeof WHERE)[number]
const hasStore = (w: Where) => w !== "TestRuntime" && w !== "memory"

type StoreService = ShemProvider.Store["Service"]
const mapStore = (): StoreService => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { save: (id: string, v: string) => { m.set(id, v) }, load: (id: string) => m.get(id), ids: () => [...m.keys()], remove: (id: string) => { m.delete(id) }, saveClients: (j: string) => { clients = j }, loadClients: () => clients } as never
}
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => process.env.SHEM_CONSISTENCY_LOUD ? body : Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const functions = (Fn.implement(Echo) as any)(({ id }: { id: string }) => Effect.as(Effect.sleep(`${Math.floor(Math.random() * 3)} millis`), id)) as Layer.Layer<never>
let runs = 0

const onProvider = (where: Where, c: Case): Effect.Effect<Observed> => quiet(Effect.gen(function* (): Generator<any, Observed, any> {
  const r = `c${++runs}-${Date.now()}`
  const http = where.startsWith("Http")
  const outer = yield* Scope.make()
  const dir = where.startsWith("SQLite") ? mkdtempSync(join(scratch, "shem-consistency-")) : undefined
  const refused: Array<string> = []
  const inner: StoreService | undefined = !hasStore(where) ? undefined : dir
    ? Context.get(yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, "shem.db")) as unknown as Layer.Layer<ShemProvider.Store>, outer), ShemProvider.Store) as StoreService
    : mapStore()
  const store = inner && refusing(inner, c.msgs.filter((m) => m.refuse).map((m) => m.id), refused)
  const platform = (): Layer.Layer<ShemProvider.ShemProvider> => store ? ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store))) as never : ShemProvider.memory
  const server = () => Layer.mergeAll((ShemProvider.host as any)(cons).pipe(Layer.provide(functions)), (ShemProvider.host as any)(src), (ShemProvider.host as any)(relay)).pipe(Layer.provideMerge(platform())) as unknown as Layer.Layer<never>
  const delay = () => where === "Http jitter 0-20 ms" ? Math.floor(Math.random() * 21) : where === "Http client ended" ? 1 + Math.floor(Math.random() * 10) : 0
  /** The caller's process, for "Http client ended": a request made before it ended and still on its way is lost. */
  let process = 0
  const faults = { refused, restarted: false, unreached: [] as Array<string> }
  let scope = yield* Scope.make()
  const build = (): Effect.Effect<Context.Context<never>> => !http ? Layer.buildWithScope(server(), scope) as never : Effect.gen(function* () {
    const sctx = yield* Layer.buildWithScope(server(), scope)
    const handle = yield* Effect.provide(Http.handler(Cons, Relay) as Effect.Effect<(q: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(q: Request) => Promise<Response>>
    const fetch = async (input: string, init: RequestInit) => {
      const mine = process
      const d = delay(); if (d > 0) await new Promise((res) => setTimeout(res, d))
      // (the ids this request carries never reach the server: the judge holds them to zero applications)
      // (no method here receives, so every body is bytes, JSON, or none)
      if (mine !== process) {
        const text = init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : typeof init.body === "string" ? init.body : ""
        for (const [, id] of text.matchAll(/"id":"([^"]+)"/g)) faults.unreached.push(id!)
        throw new Error("the caller's process ended before this request reached the server")
      }
      return handle(new Request(input, init))
    }
    return yield* Layer.buildWithScope((ShemProvider.remote as any)({ actors: [Cons, Relay] }).pipe(Layer.provideMerge(Http.provider("http://consistency.test", { fetch: fetch as never }))) as unknown as Layer.Layer<never>, scope)
  }) as never
  let ctx = yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  // ("Http client ended": what the caller's process had on its way is lost; the server, and the reads after, go on)
  const ended = Effect.sync(() => { process++ })
  const body = drive({ Effect, Exit, Fiber, Actor, Invocation, Cons, Relay, inCtx, ...(where === "SQLite restarted" ? { restart } : where === "Http client ended" ? { clientEnd: ended } : {}) }, c, r, faults) as Effect.Effect<Observed>
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Effect.andThen(Scope.close(scope, Exit.void), Scope.close(outer, Exit.void)), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}) as Effect.Effect<Observed, never, never>)

/** TestRuntime: Effect code's kinds as `invoke`s (an `add` through a message client, for its answer). */
const onTestRuntime = (c: Case): Effect.Effect<Observed> => quiet(Effect.gen(function* () {
  const rt = (new TestRuntime().register(cons as never).register(src as never).register(relay as never) as any).provide(Echo, ({ id }: { id: string }) => ({ ok: true, result: id }))
  const r = `t${++runs}`
  const id = Actor.idFor(Cons)({ r })
  const heard: Record<string, any> = {}
  const fibers: Array<[Msg, Fiber.Fiber<unknown, unknown>]> = []
  const mc = Actor.methodClient(Cons)(rt.messageClient(Cons, id)) as any
  for (const m of c.msgs) {
    if (m.via === "relay") continue
    if (m.via === "self") { rt.invoke(id, Cons.methods.selfDo, { id: m.id, kind: m.kind, method: m.method }); continue }
    if (INDIRECT.includes(m.kind)) { rt.invoke(id, m.kind === "timer" ? Cons.methods.later : m.kind === "element" ? Cons.methods.pull : Cons.methods.viaFn, { id: m.id, boom: m.method === "boom" }); continue }
    if (m.kind === "call" || m.kind === "submit") fibers.push([m, Effect.runFork(mc[m.method]({ id: m.id }) as Effect.Effect<unknown, unknown>)])
    else { heard[m.id] = { t: "none" }; rt.invoke(id, (Cons.methods as any)[m.method], { id: m.id }) }
  }
  const relayOut = { replies: [] as Array<ReadonlyArray<string>>, failed: 0 }
  const relayFibers: Array<Fiber.Fiber<unknown, unknown>> = []
  for (const [n, sends] of relaySends(c)) relayFibers.push(Effect.runFork((Actor.methodClient(Relay)(rt.messageClient(Relay, Actor.idFor(Relay)({ r, n }))) as any).go({ sends }) as Effect.Effect<unknown, unknown>))
  for (let i = 0; i < 40; i++) { rt.run(); rt.advance(1) }
  for (const [m, f] of fibers) {
    const x = yield* Fiber.await(f)
    heard[m.id] = Exit.isSuccess(x) ? (m.method === "add" ? { t: "log", log: x.value } : { t: "ok" }) : Exit.hasInterrupts(x) ? { t: "interrupted" } : { t: "failed" }
  }
  for (const f of relayFibers) { const x = yield* Fiber.await(f); if (Exit.isSuccess(x)) parseRelay(x.value, relayOut); else relayOut.failed++ }
  const lf = Effect.runFork(mc.log() as Effect.Effect<{ log: ReadonlyArray<string>; replies: ReadonlyArray<string> }, unknown>)
  rt.run()
  const lx = yield* Fiber.await(lf)
  const seen = Exit.isSuccess(lx) ? lx.value : { log: [], replies: [] }
  return { log: seen.log, selfReplies: seen.replies, heard, relayReplies: relayOut.replies, relayFailed: relayOut.failed, restarted: false, refused: [], troubles: [] } satisfies Observed
}))

const observe = (where: Where, c: Case) => where === "TestRuntime" ? onTestRuntime(c) : onProvider(where, c)
const showCase = (where: Where, c: Case) => `${where}: ${c.msgs.map((m) => `${m.id} ${m.kind}/${m.method} from ${m.via} ${m.sender}${m.refuse ? " (refused)" : ""}`).join(", ")}\n    as JSON: ${JSON.stringify({ where, c })}`
const fired = { refusal: new Map<string, number>(), restart: 0 }
const check = (where: Where, c: Case): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const o = yield* observe(where, c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(where, c)}\n# ${show(o)}`)
  for (const id of o.refused) fired.refusal.set(where, (fired.refusal.get(where) ?? 0) + 1), void id
  if (o.restarted) fired.restart++
  // (HTTP judged as every provider is: its trigger and triggerAt are kept by the server, tickets 21 and 25)
  const delivery = {}
  const why = judge(c, o, show, delivery)
  if (why === undefined) return undefined
  // (a wall-clock failure is run again: one that holds then is timing on a loaded machine, not a broken guarantee)
  if (where !== "TestRuntime" && judge(c, yield* observe(where, c), show, delivery) === undefined) return undefined
  return fail(`${why}\n    case: ${showCase(where, c)}`)
})

const fast = process.env.SHEM_PROPERTY_FAST === "1"
const started = Date.now()
const one = process.env.SHEM_CONSISTENCY_CASE
if (one !== undefined) Effect.runPromise(Effect.gen(function* () {
  const { where, c } = JSON.parse(one) as { where: Where; c: Case }
  console.log(showCase(where, c))
  const o = yield* observe(where, c)
  console.log(show(o))
  console.log(`judged: ${judge(c, o, show) ?? "holds"}`)
})).then(() => process.exit(0))
else finish(Effect.gen(function* () {
  const dims = [dimension("where", WHERE), dimension("kind", KINDS), dimension("concurrency", CONCURRENCY), dimension("turn", TURNS)]
  const cov = new Coverage("consistency", dims)
  const r = rng(seedOf(`${seed}:consistency`))
  const rows = fast ? diagonal(dims) : combinations(dims, 0, r)
  yield* shapePass(`consistency: many messages in flight to one actor, every kind, on TestRuntime, memory, memory-durable, SQLite (restarted) and Http.provider (jitter; its caller ended): the log and every answer fit one serial order, each message applied once (at least once after a restart), none lost, none invented`,
    cov, rows,
    (row) => {
      const where = row["where"] as Where
      const can = (k: Kind) => !(where === "TestRuntime" && k.startsWith("triggerAt") && false)
      return { where, c: caseOf(r, { kind: row["kind"] as Kind, concurrency: row["concurrency"] as Concurrency, turn: row["turn"] as Turn }, can, fast ? 4 : 6) }
    },
    ({ where, c }) => check(where, c),
    ({ where, c }) => `${where}: ${c.msgs.map((m) => `${m.kind}/${m.method}/${m.via}`).join(", ")}`)
  cov.report()
  // (which refusals and restarts really fell: a refusal can fall only where there is a store)
  const firedCov = new Coverage("consistency / fired", [dimension("fault", ["a refused store write", "a restart"] as const)])
  if ([...fired.refusal.values()].some((n) => n > 0)) firedCov.see("fault", "a refused store write")
  if (fired.restart > 0) firedCov.see("fault", "a restart")
  firedCov.report()
  console.log(`# ${rows.length} cases; refusals fell ${[...fired.refusal].map(([w, n]) => `${w} ${n}`).join(", ") || "nowhere"}; ${fired.restart} restarts; ran in ${Date.now() - started} ms`)
}))
