/**
 * Property suite: the in-process system's bookkeeping once quiet (pass 108). Pass 107 gave LocalSystem (internal/
 * local.ts) more state beside each actor's snapshot: each request's element count (`got`), the elements a callee
 * keeps until its caller holds them (`emitted`); and the store
 * keeps pending timers and triggered requests. Each must go once the request it is about has ended, however it ended,
 * or it grows with the work a long-running provider does (pass 108 found three that never went: an interrupted
 * sleep's timer, the elements of a request its caller ended, and every request's place in the order, a map since
 * removed with per-sender order, decision 293).
 *
 * Dimensions (decision 289: every combination): the request a caller makes (a call to an actor, a stream from an
 * actor, a function call, a triggered request, a sleep), how it ends (answered, the caller interrupts it, the callee
 * fails, the callee crashes, the caller's invocation ends with it still open), and the store (one that lists its
 * ids, and one that does not). The check, once everything is quiet: every map of the system that is about requests is
 * empty, no timer is armed, and the store keeps no `~timer/` or `~triggered/` entry and no snapshot with `emitted`;
 * a submitted record and its entry go once its receipt retention (here 100 ms) has passed (ticket 32).
 *
 * Environment: `SHEM_PROPERTY_SEED`.
 */
import { Context, Duration, Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Fn, Http, Invocation, Method, Mode, ShemProvider, TestRuntime, Timer } from "../../src/shem/index.js"
import { SYSTEM } from "../../src/shem/internal/launch.js"
import { LocalSystem } from "../../src/shem/internal/local.js"
import type { Failure } from "./common.js"
import { fail, finish, seed } from "./common.js"
import { combinations, Coverage, diagonal, dimension, rng, seedOf, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

import { ENDS, KINDS, makeBookkeeping } from "./bookkeeping-model.js"
const STORES = ["lists its ids", "cannot list its ids"] as const

const { F, C, c, K, k } = makeBookkeeping(Schema, Actor, Call, Method, Mode, Timer, Fn)
interface Case { readonly kind: string; readonly end: string; readonly store: string }
type Maps = Record<string, Map<unknown, unknown> | Set<unknown> | Array<unknown>>
const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.promise(async () => {
  const m = new Map<string, string>()
  const listing = cs.store === "lists its ids"
  const sys = new LocalSystem({ save: (key, v) => Effect.sync(() => { m.set(key, v) }), load: (key) => m.get(key), ...(listing ? { ids: () => [...m.keys()], remove: (key: string) => Effect.sync(() => { m.delete(key) }) } : {}) })
  sys.executor = (wire, answer) => {
    const how = (wire.argument as { how: string }).how
    let gone = false
    const t = setTimeout(() => {
      if (gone) return
      answer({ t: "end", handle: wire.handle, toCaller: true, exit: how === "fail" ? { _tag: "Failure", error: "planned" } : how === "crash" ? { _tag: "Interrupt" } : { _tag: "Success", value: 1 } })
    }, 20)
    // (cut, it has ended at once: so it says, `ended`, which the system waits for before it lets the call go, ticket 147)
    return { send: () => {}, interrupt: (ended) => { gone = true; clearTimeout(t); ended?.() } }
  }
  const saved = { log: console.log, error: console.error }
  console.error = () => {}
  try {
    sys.register(c as never); sys.register(k as never)
    await new Promise<void>((done) => { sys.open(K, (Actor.idFor as any)(K)(), "go", { kind: cs.kind, end: cs.end }, "go", false, { element: () => {}, end: () => done() }) })
    await new Promise((r) => setTimeout(r, 120))
    const maps = sys as unknown as Maps
    const open: Array<string> = []
    for (const name of ["got", "emitted", "timers", "firing", "triggered", "blocked", "functionPorts", "listeners", "queue", "dropsLater", "pendingInit"]) {
      const x = maps[name]
      const size = x === undefined ? 0 : Array.isArray(x) ? x.length : x.size
      if (size > 0) open.push(`${name} holds ${size}`)
    }
    for (const [key, v] of m) {
      if ((key.startsWith("~timer/") || key.startsWith("~triggered/")) && v !== "") open.push(`the store keeps ${key}`)
      if (key === "~timers" && v !== "[]" && v !== "") open.push(`the store keeps timers ${v.slice(0, 120)}`)
      if (key === "~triggered" && v !== "[]" && v !== "") open.push(`the store keeps triggered requests ${v.slice(0, 120)}`)
      if (!key.startsWith("~") && v.includes("\"emitted\"")) open.push(`${key}'s snapshot keeps emitted elements`)
    }
    sys.stop()
    return open.length === 0 ? undefined : fail(`once quiet: ${open.join("; ")}`)
  } finally { Object.assign(console, saved) }
})

// ---------------------------------------------------------------- on real providers (pass 109)
//
// The same requests, made by Effect code through a real provider's client (call, trigger, triggerAt, submit and attach),
// on memory, memory-durable (a map store listing its ids, and one that cannot), SQLite, `Http.provider` over
// `Http.handler`, and TestRuntime; ending also by a restart mid-way (the provider rebuilt over its store) and by a
// refused store write (the caller's first snapshot of the round refused once). The check, once quiet after `n1` and
// again after `n2` repetitions: the system's maps about requests are empty (read from the provider itself), the store
// keeps no `~timer/`, `~triggered/` or `emitted`, and its growth is bounded: the same keys after `n2` as after `n1`,
// and its bytes within a slack (a submitted invocation's receipt is the one record that is kept, decision: receipts
// last as long as the store, so `submit` may add its record's bytes).

const PROVIDERS = ["memory", "memory-durable", "memory-durable, cannot list ids", "SQLite", "Http", "TestRuntime"] as const
type Prov = (typeof PROVIDERS)[number]
const FORMS = ["call", "trigger", "triggerAt", "submit and attach"] as const
const PENDS = [...ENDS, "restarted mid-way", "refused"] as const
const fnImpl = (Fn.implement(F) as any)(({ how }: { how: string }) => how === "fail" ? Effect.fail("planned") : how === "crash" ? Effect.die(new Error("planned crash")) : Effect.as(Effect.sleep(20), 1)) as Layer.Layer<never>
type StoreService = ShemProvider.Store["Service"]
interface Probe { readonly keys: ReadonlyArray<string>; readonly bytes: number; readonly open: ReadonlyArray<string> }
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const quietly = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
/** What the system and the store keep about requests, once quiet. */
const probe = (sys: LocalSystem | undefined, ids: () => ReadonlyArray<string>, load: (k: string) => string | undefined, clientsJson: () => string | undefined, submits: number): Probe => {
  const open: Array<string> = []
  if (sys) {
    const maps = sys as unknown as Maps
    for (const name of ["got", "emitted", "timers", "firing", "triggered", "blocked", "functionPorts", "listeners", "queue", "dropsLater", "pendingInit", "parked", "handles", "notices"]) {
      const x = maps[name]
      const size = x === undefined ? 0 : Array.isArray(x) ? x.length : x.size
      if (size > 0) open.push(`${name} holds ${size}`)
    }
    // (client records: a call's goes once it has ended; a submitted one's once its retention after its end has passed,
    // ticket 32: the providers here keep `RETENTION`)
    const clients = maps["clients"] as Map<string, { durable: boolean; outcome?: unknown }> | undefined
    const kept = [...(clients?.values() ?? [])]
    if (kept.some((c) => !c.durable)) open.push(`clients holds ${kept.filter((c) => !c.durable).length} record(s) of calls`)
    if (kept.some((c) => c.durable && c.outcome === undefined)) open.push(`clients holds ${kept.filter((c) => c.durable && c.outcome === undefined).length} submitted record(s) without an outcome`)
    if (kept.length > 0) open.push(`clients holds ${kept.length} records of the ${submits} submitted past their retention`)
  }
  const keys = ids()
  let bytes = 0
  for (const k of keys) {
    const v = load(k) ?? ""
    bytes += k.length + v.length
    if ((k.startsWith("~timer/") || k.startsWith("~triggered/")) && v !== "") open.push(`the store keeps ${k}`)
    if ((k === "~timers" || k === "~triggered") && v !== "[]" && v !== "") open.push(`the store keeps ${k} ${v.slice(0, 120)}`)
    if (!k.startsWith("~") && v.includes("\"emitted\"")) open.push(`${k}'s snapshot keeps emitted elements`)
    // (a receipt's record, and the slot naming it, go once its retention has passed, ticket 32)
    if (k.startsWith("~receipt") && v !== "") open.push(`the store keeps ${k}`)
  }
  bytes += (clientsJson() ?? "").length
  // (a free receipt slot, saved empty, is not a record: a store kept by slot has as many as it held records at once, ticket 32)
  return { keys: [...keys].filter((k) => !(k.startsWith("~receipt-slot/") && load(k) === "")).sort(), bytes, open }
}
interface PCase { readonly prov: Prov; readonly form: string; readonly kind: string; readonly end: string }
const N1 = 2, N2 = 5
/** The receipt retention the providers here keep (ms): short, so the probe sees records go once quiet. */
const RETENTION = 100
/** One case on a real provider: `N2` rounds of the request, probed once quiet after `N1` and after `N2`. */
const onReal = (cs: PCase): Effect.Effect<Failure | undefined> => quietly(Effect.gen(function* (): Generator<any, Failure | undefined, any> {
  const prov = cs.prov
  const durable = prov !== "memory"
  const dir = prov === "SQLite" ? tempDir(join(scratch, "shem-bookkeeping-")) : undefined
  const outer = yield* Scope.make()
  const m = new Map<string, string>()
  let clients: string | undefined
  const listing = prov !== "memory-durable, cannot list ids"
  const inner: StoreService | undefined = !durable ? undefined : dir
    ? Context.get(yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, "shem.db")) as unknown as Layer.Layer<ShemProvider.Store>, outer), ShemProvider.Store) as StoreService
    : { save: (k: string, v: string) => Effect.sync(() => { m.set(k, v) }), load: (k: string) => m.get(k), saveClients: (j: string) => Effect.sync(() => { clients = j }), loadClients: () => clients, ...(listing ? { ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { m.delete(k) }) } : {}) } as StoreService
  // (a refusal: the caller's first snapshot in each round, once)
  const refusal = { armed: false }
  const store: StoreService | undefined = inner && { ...inner, save: (k: string, v: string) => Effect.suspend(() => { if (refusal.armed && k.startsWith("bkk/")) { refusal.armed = false; throw Object.assign(new Error("the store is full"), { code: "SQLITE_FULL" }) } return inner.save(k, v) }) } as StoreService
  const ids = () => inner?.ids?.() ?? [...m.keys()]
  const server = () => Layer.mergeAll((ShemProvider.host as any)(c).pipe(Layer.provide(fnImpl)), (ShemProvider.host as any)(k).pipe(Layer.provide(fnImpl)))
    .pipe(Layer.provideMerge(store ? ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store))) : ShemProvider.memory), Layer.provide(Layer.succeed(ShemProvider.ReceiptRetention, Duration.millis(RETENTION)))) as unknown as Layer.Layer<never>
  let scope = yield* Scope.make()
  let sctx: Context.Context<never> = Context.empty() as never
  const build = (): Effect.Effect<Context.Context<never>> => Effect.gen(function* () {
    sctx = yield* Layer.buildWithScope(server(), scope)
    if (prov !== "Http") return sctx
    const handle = yield* Effect.provide(Http.handler(K) as Effect.Effect<(q: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(q: Request) => Promise<Response>>
    return yield* Layer.buildWithScope((ShemProvider.remote as any)({ actors: [K] }).pipe(Layer.provideMerge(Http.provider("http://bookkeeping.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as unknown as Layer.Layer<never>, scope)
  }) as never
  let ctx = yield* build()
  const sysOf = () => (Context.get(sctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, LocalSystem>)[SYSTEM]
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  let submits = 0
  const round = Effect.gen(function* () {
    if (cs.end === "refused" && store) refusal.armed = true
    const arg = { kind: cs.kind, end: cs.end === "restarted mid-way" || cs.end === "refused" ? "answered" : cs.end }
    const kc = (Actor.client as any)(K)() as any
    const go = cs.form === "call" ? kc.go(arg)
      : cs.form === "trigger" ? kc.go.trigger(arg)
      : cs.form === "triggerAt" ? kc.go.triggerAt(new Date(Date.now() + 2), arg)
      : Effect.flatMap(Effect.tap(kc.go.submit(arg), () => Effect.sync(() => { submits++ })), (receipt: unknown) => inCtx(Effect.flatMap(Invocation.attach(K)(receipt as never) as Effect.Effect<any, unknown, any>, (x: any) => x)))
    const f = yield* Effect.forkDetach(Effect.timeout(inCtx(go), "3 seconds"))
    if (cs.end === "restarted mid-way" && durable) { yield* Effect.sleep(5); yield* restart }
    yield* Effect.exit(Fiber.await(f))
    yield* Effect.sleep(cs.form === "call" || cs.form === "submit and attach" ? 30 : 150)
  })
  const quietProbe = Effect.gen(function* () {
    // (quiet: a refused delivery is retried after 200 ms, a removal the store refused after 100 ms)
    yield* Effect.sleep(cs.end === "refused" ? 450 : 200)
    // (and then until nothing is held, for at most 10 s: a loaded machine's SQLite retried a refused timer's delivery
    // past 450 ms, and the probe judged it kept. What is still held after 10 s is kept: the check judges it)
    const once = () => probe(prov === "Http" || prov !== "TestRuntime" ? sysOf() : undefined, ids, (key) => inner ? inner.load(key) : m.get(key), () => inner?.loadClients?.() ?? clients, submits)
    const end = Date.now() + 10_000
    let p = once()
    while (p.open.length > 0 && Date.now() < end) { yield* Effect.sleep(50); p = once() }
    return p
  })
  const body = Effect.gen(function* (): Generator<any, Failure | undefined, any> {
    for (let i = 0; i < N1; i++) yield* round
    const p1 = yield* quietProbe
    for (let i = N1; i < N2; i++) yield* round
    const p2 = yield* quietProbe
    const why: Array<string> = []
    if (p1.open.length > 0) why.push(`after ${N1}: ${p1.open.join("; ")}`)
    if (p2.open.length > 0) why.push(`after ${N2}: ${p2.open.join("; ")}`)
    const added = p2.keys.filter((x) => !p1.keys.includes(x))
    if (added.length > 0) why.push(`the store grew by ${added.length} key(s) in ${N2 - N1} more rounds: ${added.slice(0, 4).join(", ")}`)
    // (a snapshot's counters and ids may change length; a receipt's record is gone once its retention has passed,
    // ticket 32, so submissions get no allowance)
    const slack = 600
    if (p2.bytes - p1.bytes > slack) why.push(`the store grew by ${p2.bytes - p1.bytes} bytes in ${N2 - N1} more rounds (from ${p1.bytes})`)
    return why.length === 0 ? undefined : fail(why.join("; "))
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Effect.andThen(Scope.close(scope, Exit.void), Scope.close(outer, Exit.void)), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}) as Effect.Effect<Failure | undefined, never, never>)
/** TestRuntime: Effect code's forms as invokes; its routes, timers and listeners once quiet. */
const onTestRuntime = (cs: PCase): Effect.Effect<Failure | undefined> => quietly(Effect.gen(function* () {
  const rt = (new TestRuntime().register(c as never).register(k as never) as any).provide(F, ({ how }: { how: string }) => how === "fail" ? { ok: false, error: "planned" } : how === "crash" ? (() => { throw new Error("planned crash") })() : { ok: true, result: 1 })
  const arg = { kind: cs.kind, end: cs.end === "restarted mid-way" || cs.end === "refused" ? "answered" : cs.end }
  const sizes = () => {
    const x = rt as Record<string, unknown>
    const open: Array<string> = []
    const routes = x["routes"] as Map<string, { open: boolean }> | undefined
    const openRoutes = [...(routes?.values() ?? [])].filter((r) => r.open).length
    if (openRoutes > 0) open.push(`${openRoutes} open route(s)`)
    for (const name of ["timers", "listeners", "queue"]) { const v = x[name] as Map<unknown, unknown> | Array<unknown> | undefined; const n = v === undefined ? 0 : Array.isArray(v) ? v.length : v.size; if (n > 0) open.push(`${name} holds ${n}`) }
    return { open, routes: routes?.size ?? 0 }
  }
  const once = () => { rt.invoke((Actor.idFor as any)(K)(), K.methods.go, arg); for (let i = 0; i < 30; i++) { rt.run(); rt.advance(10) } }
  for (let i = 0; i < N1; i++) once()
  const s1 = sizes()
  for (let i = N1; i < N2; i++) once()
  const s2 = sizes()
  // (its closed routes are kept, as a test tool's trace: an element that arrives after its stream's end looks its route
  // up to be put in order before the end, decision 462; so only open routes are checked here)
  const why = [...s1.open.map((x) => `after ${N1}: ${x}`), ...s2.open.map((x) => `after ${N2}: ${x}`)]
  return why.length === 0 ? undefined : fail(why.join("; "))
}))

const fast = process.env.SHEM_PROPERTY_FAST === "1"
finish(Effect.gen(function* () {
  const dims = [dimension("request", KINDS), dimension("how it ends", ENDS), dimension("store", STORES)]
  const cov = new Coverage("bookkeeping", dims)
  const rows = fast ? diagonal(dims) : combinations(dims, 400, rng(seedOf(`${seed}:bookkeeping`)))
  yield* shapePass("bookkeeping: once every request has ended, however it ended, the system keeps nothing about it, in memory or in the store", cov, rows,
    (row) => ({ kind: row["request"]!, end: row["how it ends"]!, store: row["store"]! }), runCase, (x) => `${x.kind} / ${x.end} / ${x.store}`)
  cov.report()
  const pdims = [dimension("provider", PROVIDERS), dimension("Effect code's form", FORMS), dimension("request", KINDS), dimension("how it ends", PENDS)]
  const pcov = new Coverage("bookkeeping on real providers", pdims)
  // (and, beside every pair, each request in a turn the store refuses, on both store kinds: a refused turn's requests
  // and timers left the one entry of a store that cannot list its ids, ADV109-2 and ADV109-3)
  const prows = [...(fast ? diagonal(pdims) : combinations(pdims, 0, rng(seedOf(`${seed}:bookkeeping-providers`)))),
    ...(fast ? [] : KINDS.flatMap((kind) => (["memory-durable", "memory-durable, cannot list ids"] as const).map((prov) => ({ provider: prov, "Effect code's form": "call", request: kind, "how it ends": "refused" }))))]
  yield* shapePass(`bookkeeping on real providers: memory, memory-durable, SQLite, Http.provider and TestRuntime, every form of call, request and end (a restart and a refusal too): once quiet, nothing kept about requests, and the store the same keys and about the same bytes after ${N2} rounds as after ${N1}`, pcov, prows,
    (row): PCase => ({ prov: row["provider"] as Prov, form: row["Effect code's form"]!, kind: row["request"]!, end: row["how it ends"]! }),
    (cs) => cs.prov === "TestRuntime" ? onTestRuntime(cs) : onReal(cs), (x) => `${x.prov} / ${x.form} / ${x.kind} / ${x.end}`)
  pcov.report()
}))
