/**
 * Decision 462 (superseding 307's drop): a stream's end is heard only after every element emitted before it, in order,
 * on every provider. Each case delivers a stream's end before its last element, the reordering injected at the
 * transport (a test hook on the in-process system's delivery, or on TestRuntime's queue; for Http, on the delivery of
 * the provider behind `Http.handler`), never through the public API's types, and checks that the element is heard,
 * once, before the end: the handlers run for 1, then 2, then `done` once; the caller hears [1, 2] and the end; the
 * stored record holds [1, 2] and its outcome; no defect is logged; and nothing of the stream is left stored (snapshots,
 * the system's element counts `got`/`gotIn`, its kept elements `emitted`/`sent`/`toClients`). On main before 462 each
 * of these cases heard the element dropped.
 *
 * Two shapes keep 307's drop, as 462 keeps it: an element a caller sends to a request after the callee ended ("send to
 * a request": not the end of that stream, so dropped, its handler not run); and a call from Effect code whose provider
 * restarts while its end waits for the element (the call is interrupted with its provider, having heard [1]: a caller
 * in the provider's process does not outlive it).
 *
 * Generation (decision 289): the dimensions are the direction (an element yielded to a parent actor, to an Effect
 * call, to a receipt, or sent to a request), the provider (memory, memory-durable, SQLite, TestRuntime, Http) and
 * whether the provider restarts between the end and the late element; every applicable combination runs (the product
 * is small), and coverage is reported per shape. Not applicable: a restart without a store (memory, TestRuntime,
 * Http); receipts on TestRuntime and Http (neither has them); Http's actors other than through a call (they run on
 * the memory provider behind it); TestRuntime's calls (a client hears its elements at once, not through the queue).
 *
 * Before decision 307 the in-process system counted a late element yielded to an actor's request (`got`, internal/
 * local.ts) and kept the count for good, and stored a late element in a submitted call's record after its outcome,
 * so every re-attach replayed it.
 */
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Http, Invocation, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"
import { SYSTEM } from "../src/shem/internal/launch.js"
import type { LocalSystem } from "../src/shem/internal/local.js"
import type { Address, Wire } from "../src/shem/internal/host.js"
import { Coverage, dimension, product } from "./properties/shapes-core.js"
import { tempDir } from "./temp.js"

let failed = false
const quiet = Logger.layer([])

// ---------------------------------------------------------------- the actors

/** The values Sink's `received` handler ran for (a handler that runs after its invocation's end would add 2; a set, as
 *  the engine may run a handler more than once in a turn). */
const RECEIVED = new Set<number>()
const Src = Actor.define("drop307src", { methods: { feed: { argument: Schema.Number, emits: Schema.Number, result: Schema.Number }, poke: {} } })
const src = Actor.implement(Src)({
  methods: {
    // (every element and the end in one turn: they leave together, the last element just before the end)
    feed: ({ argument, emit, succeed }) => [...Array.from({ length: argument }, (_, i) => emit(i + 1)), succeed(argument)],
    // (a later turn: its snapshot is saved again, without what it kept for streams that have ended)
    poke: ({ succeed }) => [succeed()]
  }
})
const Par = Actor.define("drop307par", { methods: { go: {}, report: { result: Schema.Array(Schema.String) } } })
const par = Actor.implement(Par)({
  state: Schema.Array(Schema.String), calls: { w: Call.one(Src.methods.feed) },
  on: { start: () => ({ state: [] }),
    emitted: { w: ({ state, element }) => ({ state: [...state, `yielded ${element}`] }) },
    response: { w: ({ state, response }) => ({ state: [...state, `done ${Exit.isSuccess(response) ? response.value : "not ok"}`] }) }
  },
  methods: { go: ({ request }) => [request.w(2, Actor.idFor(Src)())], report: ({ state, succeed }) => [succeed(state)] }
})
const Sink = Actor.define("drop307sink", { methods: { take: { receives: Schema.Number, result: Schema.Number } } })
const sink = Actor.implement(Sink)({
  methods: {
    // (it ends on the first element it receives: the second arrives after the end)
    take: Method.implement(Sink.methods.take)({ on: { received: ({ element, succeed }) => { RECEIVED.add(element); return [succeed(element)] } } })
  }
})
const Snd = Actor.define("drop307snd", { methods: { go: {}, report: { result: Schema.Array(Schema.String) } } })
const snd = Actor.implement(Snd)({
  state: Schema.Array(Schema.String), calls: { s: Call.one(Sink.methods.take), t: Call.one(Timer.Sleep) },
  on: { start: () => ({ state: [] }),
    response: {
      // (once the request is open: both elements in one turn)
      t: ({ calls, send }) => calls.s ? [send(calls.s, 1), send(calls.s, 2)] : [],
      s: ({ state, response }) => ({ state: [...state, `done ${Exit.isSuccess(response) ? response.value : "not ok"}`] })
    }
  },
  methods: { go: ({ request }) => [request.s(undefined, Actor.idFor(Sink)()), request.t({ millis: 0 })], report: ({ state, succeed }) => [succeed(state)] }
})

// ---------------------------------------------------------------- the shapes

const DIRECTIONS = ["yield to a parent", "yield to a call", "yield to a receipt", "send to a request"] as const
const PROVIDERS = ["memory", "memory-durable", "SQLite", "TestRuntime", "Http"] as const
const RESTARTS = ["no restart", "restart between the end and the element"] as const
type Direction = typeof DIRECTIONS[number]
type Prov = typeof PROVIDERS[number]
type Restart = typeof RESTARTS[number]
const dims = [dimension("direction", DIRECTIONS), dimension("provider", PROVIDERS), dimension("restart", RESTARTS)]
const applicable = (d: Direction, p: Prov, r: Restart): boolean => {
  if (r !== "no restart" && p !== "memory-durable" && p !== "SQLite") return false
  if (p === "Http") return d === "yield to a call"
  if (p === "TestRuntime") return d === "yield to a parent" || d === "send to a request"
  return true
}

// ---------------------------------------------------------------- the reordering (a test hook on the in-process system)

type Item = readonly [Address, Wire, string?]
interface Hold { held: Item | undefined; released: boolean; heldHandle?: string }
/** Hold the last element (value 2) of the direction's stream when the system delivers it, and deliver it right after
 *  the end of its invocation (the same handle) is delivered; `keep`: hold it past the end (a restart delivers it). */
const reorder = (sys: LocalSystem, d: Direction, keep: boolean): Hold => {
  const s = sys as unknown as { deliver: (to: Address, wire: Wire, kept: string | undefined, then: (parked: boolean) => void) => void; queue: Array<Item> }
  const original = s.deliver.bind(sys)
  const hold: Hold = { held: undefined, released: false }
  const late = (to: Address, w: Wire): boolean => w.t === "element" && w.value === 2 && (
    d === "yield to a parent" ? w.toCaller && to.kind === "actor"
      : d === "send to a request" ? !w.toCaller && to.kind === "actor"
        : w.toCaller && to.kind === "client")
  // (a delivery ends by calling `then`, at once or once its turn's writes are made: the gate, internal/local.ts)
  s.deliver = (to, wire, kept, then) => {
    if (hold.held === undefined && !hold.released && late(to, wire)) { hold.held = [to, wire, kept]; hold.heldHandle = wire.t === "element" ? wire.handle : undefined; return then(false) }
    original(to, wire, kept, (parked) => {
      // (the end of that invocation, toward its caller: the held element follows it)
      if (wire.t === "end" && wire.toCaller && hold.held !== undefined && wire.handle === hold.heldHandle && !hold.released) {
        hold.released = true
        if (!keep) { s.queue.push(hold.held); hold.held = undefined }
      }
      then(parked)
    })
  }
  return hold
}
/** Deliver a held element on a (restarted) system. */
const inject = (sys: LocalSystem, item: Item): void => {
  const s = sys as unknown as { queue: Array<Item>; run: () => void }
  s.queue.push(item)
  s.run()
}

// ---------------------------------------------------------------- what is left

type StoreSvc = ShemProvider.Store["Service"]
const mapStore = (): StoreSvc => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k), ids: () => [...m.keys()], remove: (k) => Effect.sync(() => { m.delete(k) }), saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients }
}
/** What the system and its store still hold of streams that have all ended: should be nothing. */
const leftovers = (sys: LocalSystem, store: StoreSvc | undefined): Array<string> => {
  const out: Array<string> = []
  const s = sys as unknown as Record<string, Map<string, unknown>>
  for (const k of ["got", "gotIn", "emitted", "sent", "toClients", "listeners", "functionPorts"]) {
    const m = s[k]
    if (m && m.size > 0) out.push(`the system's ${k} holds ${JSON.stringify([...m.keys()])}`)
  }
  if (sys.defects.length > 0) out.push(`defects: ${sys.defects.join(" | ").slice(0, 400)}`)
  if (!store) return out
  for (const id of store.ids?.() ?? []) {
    const v = store.load(id)
    if (v === undefined || v === "") continue
    if (id.startsWith("~timer/") || id.startsWith("~triggered/")) { out.push(`the store keeps ${id}`); continue }
    if (id.startsWith("~") || id.startsWith("shem-init:")) continue
    const saved = JSON.parse(v) as Record<string, unknown>
    for (const k of ["got", "gotIn", "emitted", "sent", "toClients"]) if (saved[k] !== undefined) out.push(`${id}'s snapshot keeps ${k}: ${JSON.stringify(saved[k])}`)
    for (const k of ["outgoing", "incoming"]) if (Object.keys(saved[k] as object).length > 0) out.push(`${id}'s snapshot keeps ${k}: ${Object.keys(saved[k] as object).join(", ")}`)
  }
  return out
}
/** A submitted call's stored record: the elements it holds. */
// (one entry per record, ticket 32: in the store's receipts, SQLite's own table, by handle; else `~receipt/<handle>`)
const storedRecords = (store: StoreSvc, handle: string | undefined): Array<{ elements: Array<unknown>; outcome?: unknown }> =>
  store.receipts !== undefined
    ? (() => { const v = handle === undefined ? undefined : store.receipts.load(handle); return v ? [JSON.parse(v) as { elements: Array<unknown>; outcome?: unknown }] : [] })()
    : (store.ids?.() ?? []).filter((k) => k.startsWith("~receipt/")).flatMap((k) => { const v = store.load(k); return v ? [JSON.parse(v) as { elements: Array<unknown>; outcome?: unknown }] : [] })

// ---------------------------------------------------------------- one case on memory, memory-durable or SQLite

const dir = tempDir(join(tmpdir(), "shem-drop307-"))
let files = 0
const onLocal = (d: Direction, p: Prov, r: Restart): Effect.Effect<Array<string>> => Effect.gen(function* () {
  const restart = r !== "no restart"
  const storeScope = yield* Scope.make()
  const store: StoreSvc | undefined = p === "memory" ? undefined
    : p === "memory-durable" ? mapStore()
      : Context.get(yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, `s${++files}.db`)), storeScope), ShemProvider.Store)
  const layer = () => ShemProvider.host(src, par, sink, snd).pipe(
    Layer.provideMerge(store ? ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store))) : ShemProvider.memory), Layer.provide(quiet))
  let scope = yield* Scope.make()
  let ctx = yield* Layer.buildWithScope(layer(), scope)
  const sysOf = () => (Context.get(ctx, ShemProvider.ShemProvider) as unknown as Record<symbol, LocalSystem>)[SYSTEM]!
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const wrong: Array<string> = []
  RECEIVED.clear()
  const hold = reorder(sysOf(), d, restart)
  let heard: ReadonlyArray<unknown> = []
  let attachLater: Effect.Effect<ReadonlyArray<unknown>, unknown, any> | undefined
  let submitted: string | undefined
  const body = Effect.gen(function* () {
    if (d === "yield to a parent") yield* inCtx(Actor.client(Par)().go())
    if (d === "send to a request") yield* inCtx(Actor.client(Snd)().go())
    // (across a restart, forked: its end waits for the element the hold keeps until the restart; the call itself is
    // interrupted with its provider)
    const live: Array<unknown> = []
    const callFiber = d === "yield to a call" && restart ? yield* Effect.forkChild(inCtx(Ch.runForEach(Actor.client(Src)().feed(2), (x) => Effect.sync(() => { live.push(x) })))) : undefined
    if (d === "yield to a call" && !restart) heard = yield* inCtx(Ch.runCollect(Actor.client(Src)().feed(2)))
    if (d === "yield to a receipt") {
      const receipt = yield* inCtx(Actor.client(Src)().feed.submit(2))
      submitted = receipt.handle
      attachLater = Effect.flatMap(Invocation.attach(Src)(receipt), (call) => Ch.runCollect(call))
    }
    yield* Effect.sleep(50)
    if (!hold.released) wrong.push("the control: the end of the stream was never delivered after its held element")
    if (restart) {
      yield* Scope.close(scope, Exit.void)
      scope = yield* Scope.make()
      ctx = yield* Layer.buildWithScope(layer(), scope)
      yield* Effect.sleep(20)
      if (hold.held) inject(sysOf(), hold.held); else wrong.push("the control: nothing was held for the restart")
      yield* Effect.sleep(20)
    }
    if (attachLater) heard = yield* inCtx(attachLater)
    if (callFiber) {
      // (interrupted with its provider, having heard what came before the end)
      const exit = yield* Effect.timeout(Fiber.await(callFiber), "5 seconds")
      if (!Exit.isFailure(exit) || !Exit.hasInterrupts(exit)) wrong.push(`the call across the restart ended ${Exit.isSuccess(exit) ? "with its result" : String(exit.cause).split("\n")[0]}, not interrupted`)
      heard = live
    }
    yield* Effect.sleep(30)
    const report = d === "yield to a parent" ? yield* inCtx(Actor.client(Par)().report())
      : d === "send to a request" ? yield* inCtx(Actor.client(Snd)().report()) : []
    yield* inCtx(Actor.client(Src)().poke())
    yield* Effect.sleep(30)
    // the element is heard, once, before the end, and the end exactly once
    if (d === "yield to a parent" && JSON.stringify(report) !== JSON.stringify(["yielded 1", "yielded 2", "done 2"])) wrong.push(`the parent heard ${JSON.stringify(report)}, not ["yielded 1","yielded 2","done 2"]`)
    if (d === "send to a request") {
      if (JSON.stringify(report) !== JSON.stringify(["done 1"])) wrong.push(`the sender heard ${JSON.stringify(report)}, not ["done 1"]`)
      if (JSON.stringify([...RECEIVED]) !== "[1]") wrong.push(`the request's received handler ran for ${JSON.stringify([...RECEIVED])}, not [1]`)
    }
    const want = d === "yield to a call" && restart ? "[1]" : "[1,2]"
    if ((d === "yield to a call" || d === "yield to a receipt") && JSON.stringify(heard) !== want) wrong.push(`the caller heard ${JSON.stringify(heard)}, not ${want}`)
    if (d === "yield to a receipt" && store) {
      const recs = storedRecords(store, submitted)
      if (recs.length !== 1 || JSON.stringify(recs[0]!.elements) !== "[1,2]" || recs[0]!.outcome === undefined) wrong.push(`the stored record: ${JSON.stringify(recs)}`)
    }
    wrong.push(...leftovers(sysOf(), store))
  })
  const exit = yield* Effect.exit(Effect.timeout(body, "20 seconds"))
  if (Exit.isFailure(exit)) wrong.push(`ended ${String(exit.cause).split("\n")[0]}`)
  yield* Scope.close(scope, Exit.void)
  yield* Scope.close(storeScope, Exit.void)
  return wrong
}) as Effect.Effect<Array<string>>

// ---------------------------------------------------------------- one case on TestRuntime (the reordering on its queue)

const onTestRuntime = (d: Direction): Array<string> => {
  const wrong: Array<string> = []
  RECEIVED.clear()
  const rt = new TestRuntime().register(src).register(par).register(sink).register(snd)
  // (its queue's entries are enqueued through `deliver`: the last element, value 2, held, and enqueued after the next
  // end, with its index; the end waits for it)
  const q = rt as unknown as { deliver: (to: string, message: { _tag: string; value?: unknown }, front?: boolean, guard?: string, n?: number) => void }
  const original = q.deliver.bind(rt)
  let held: Parameters<typeof original> | undefined, released = false
  q.deliver = (to, message, front, guard, n) => {
    if (!released && held === undefined && message._tag === "Element" && message.value === 2) { held = [to, message, front, guard, n]; return }
    original(to, message, front, guard, n)
    if (!released && held !== undefined && message._tag === "Closed") { released = true; original(...held) }
  }
  const id = d === "yield to a parent" ? Actor.idFor(Par)() : Actor.idFor(Snd)()
  if (d === "yield to a parent") rt.invoke(Actor.idFor(Par)(), Par.methods.go, undefined)
  else rt.invoke(Actor.idFor(Snd)(), Snd.methods.go, undefined)
  rt.run()
  rt.advance(0)
  rt.run()
  if (!released) wrong.push("the control: the end was never enqueued after the held element")
  const state = rt.state(id).state
  if (d === "yield to a parent" && JSON.stringify(state) !== JSON.stringify(["yielded 1", "yielded 2", "done 2"])) wrong.push(`the parent heard ${JSON.stringify(state)}`)
  if (d === "send to a request") {
    if (JSON.stringify(state) !== JSON.stringify(["done 1"])) wrong.push(`the sender heard ${JSON.stringify(state)}`)
    if (JSON.stringify([...RECEIVED]) !== "[1]") wrong.push(`the request's received handler ran for ${JSON.stringify([...RECEIVED])}`)
  }
  for (const a of rt.ids()) if (rt.paths(a).length > 0) wrong.push(`${a.actor} keeps nodes ${rt.paths(a).join(", ")}`)
  const open = [...rt.routes].filter(([, r]) => r.open && r.callee.kind !== "void")
  if (open.length > 0) wrong.push(`open routes: ${open.map(([h]) => h).join(", ")}`)
  if (rt.defects.length > 0) wrong.push(`defects: ${rt.defects.join(" | ")}`)
  return wrong
}

// ---------------------------------------------------------------- one case on Http (the reordering behind its server)

// (one response is ordered, so the order is made where it can be: on the delivery of the provider behind
// `Http.handler`, whose call holds its end until the element is in, and writes the end line after it)
const onHttp = (): Effect.Effect<Array<string>> => Effect.gen(function* () {
  const wrong: Array<string> = []
  const scope = yield* Scope.make()
  const server = yield* Layer.buildWithScope(ShemProvider.host(src).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)), scope)
  const hold = reorder((Context.get(server, ShemProvider.ShemProvider) as unknown as Record<symbol, LocalSystem>)[SYSTEM]!, "yield to a call", false)
  const handle = yield* Effect.provide(Http.handler(Src), server)
  const lines: Array<string> = []
  const fetchSeen = async (input: string, init: RequestInit): Promise<Response> => {
    const res = await handle(new Request(input, init))
    const body = await res.text()
    lines.push(...body.split("\n").filter((l) => l !== ""))
    return new Response(body, { status: res.status, headers: res.headers })
  }
  const client = yield* Layer.buildWithScope(ShemProvider.remote({ actors: [Src] }).pipe(Layer.provideMerge(Http.provider("http://drop307.test", { fetch: fetchSeen as typeof fetch }))), scope)
  const exit = yield* Effect.exit(Effect.timeout(Effect.provide(Ch.runCollect(Actor.client(Src)().feed(2)), client), "10 seconds"))
  if (!hold.released) wrong.push("the control: the server's end was never delivered after its held element")
  if (Exit.isFailure(exit)) wrong.push(`the call ended ${String(exit.cause).split("\n")[0]}`)
  else if (JSON.stringify(exit.value) !== "[1,2]") wrong.push(`the caller heard ${JSON.stringify(exit.value)}, not [1,2]`)
  if (JSON.stringify(lines) !== JSON.stringify(['{"element":1}', '{"element":2}', '{"result":2}'])) wrong.push(`the response's lines: ${JSON.stringify(lines)}`)
  wrong.push(...leftovers((Context.get(server, ShemProvider.ShemProvider) as unknown as Record<symbol, LocalSystem>)[SYSTEM]!, undefined))
  yield* Scope.close(scope, Exit.void)
  return wrong
}) as Effect.Effect<Array<string>>

// ---------------------------------------------------------------- the pass

const silently = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error }
  console.log = () => {}; console.error = () => {}
  return Effect.ensuring(e, Effect.sync(() => { Object.assign(console, saved) }))
})
await Effect.runPromise(Effect.gen(function* () {
  const coverage = new Coverage("drop307", dims, () => { failed = true })
  const rows = product(dims).filter((row) => applicable(row["direction"] as Direction, row["provider"] as Prov, row["restart"] as Restart))
  const failures: Array<string> = []
  for (const row of rows) {
    coverage.saw(row)
    const d = row["direction"] as Direction, p = row["provider"] as Prov, r = row["restart"] as Restart
    const wrong = p === "TestRuntime" ? onTestRuntime(d) : p === "Http" ? yield* silently(onHttp()) : yield* silently(onLocal(d, p, r))
    if (wrong.length > 0) failures.push(`${d} / ${p} / ${r}:\n    ${wrong.join("\n    ")}`)
  }
  if (failures.length === 0) console.log(`ok - DROP306 an element that arrives after its stream's end is heard before the end, once, in order (decision 462); one sent to a request after its callee ended is dropped; no defect, nothing left stored (every applicable shape: ${rows.length} cases)`)
  else { failed = true; console.log(`not ok - DROP306 an element that arrives after its stream's end is heard before it (${failures.length} of ${rows.length} cases fail)\n  ${failures.join("\n  ")}`) }
  coverage.report()
}))
rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
