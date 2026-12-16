/**
 * Decision 307 on Effect Cluster: a stream's elements are delivered at least once until its end arrives; an element
 * that arrives after its end is dropped. Each case delivers a stream's end before its last element, the reordering
 * injected at the transport (the `Sharding` service the provider sends through, wrapped so the entity clients it makes
 * hold the last element and send it right after the end; never through the public API's types), and checks that the
 * element is dropped: no handler runs for it, `done` (or the caller's end) runs exactly once, no defect is logged, and
 * nothing of it is stored (the actors' snapshots and outboxes, the `ShemCall` entity's elements).
 *
 * Generation (decision 289): direction (an element yielded to a parent actor, to an Effect call, to a receipt, or sent
 * to a request) by whether the provider restarts between the end and the late element (the restarted provider's
 * clients deliver it, as decision 294's case: a runner's end puts an element after its stream's end); every
 * combination runs, and coverage is reported per shape.
 *
 * Before the fix nothing changed here: the actor's host drops an element for a request it no longer holds (host.ts),
 * and a `ShemCall` that holds an end stores nothing more (shem-cluster.ts, `Complete`). This pins it.
 */
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false

// ---------------------------------------------------------------- the actors (as shem's test/adversarial-drop307.ts)

const RECEIVED = new Set<number>()
const Src = Actor.define("drop307csrc", { methods: { feed: { argument: Schema.Number, emits: Schema.Number, result: Schema.Number }, poke: {} } })
const src = Actor.implement(Src)({
  methods: { feed: ({ argument, emit, succeed }) => [...Array.from({ length: argument }, (_, i) => emit(i + 1)), succeed(argument)], poke: ({ succeed }) => [succeed()] }
})
const Par = Actor.define("drop307cpar", { methods: { go: {}, report: { result: Schema.Array(Schema.String) } } })
const par = Actor.implement(Par)({
  state: Schema.Array(Schema.String), calls: { w: Call.one(Src.methods.feed) },
  on: { start: () => ({ state: [] }),
    emitted: { w: ({ state, element }) => ({ state: [...state, `yielded ${element}`] }) },
    response: { w: ({ state, response }) => ({ state: [...state, `done ${Exit.isSuccess(response) ? response.value : "not ok"}`] }) }
  },
  methods: { go: ({ request }) => [request.w(2, Actor.idFor(Src)())], report: ({ state, succeed }) => [succeed(state)] }
})
const Sink = Actor.define("drop307csink", { methods: { take: { receives: Schema.Number, result: Schema.Number }, poke: {} } })
const sink = Actor.implement(Sink)({
  methods: {
    take: Method.implement(Sink.methods.take)({ on: { received: ({ element, succeed }) => { RECEIVED.add(element); return [succeed(element)] } } }),
    poke: ({ succeed }) => [succeed()]
  }
})
const Snd = Actor.define("drop307csnd", { methods: { go: {}, report: { result: Schema.Array(Schema.String) } } })
const snd = Actor.implement(Snd)({
  state: Schema.Array(Schema.String), calls: { s: Call.one(Sink.methods.take), t: Call.one(Timer.Sleep) },
  on: { start: () => ({ state: [] }),
    response: {
      t: ({ calls, send }) => calls.s ? [send(calls.s, 1), send(calls.s, 2)] : [],
      s: ({ state, response }) => ({ state: [...state, `done ${Exit.isSuccess(response) ? response.value : "not ok"}`] })
    }
  },
  methods: { go: ({ request }) => [request.s(undefined, Actor.idFor(Sink)()), request.t({ millis: 0 })], report: ({ state, succeed }) => [succeed(state)] }
})

// ---------------------------------------------------------------- the shapes

const DIRECTIONS = ["yield to a parent", "yield to a call", "yield to a receipt", "send to a request"] as const
const RESTARTS = ["no restart", "restart between the end and the element"] as const
type Direction = typeof DIRECTIONS[number]
const rows = DIRECTIONS.flatMap((direction) => RESTARTS.map((restart) => ({ direction, restart })))
const seen = new Map<string, number>([...DIRECTIONS, ...RESTARTS].map((s) => [s, 0]))

// ---------------------------------------------------------------- the reordering (a wrapped Sharding)

type Wire = { readonly t: string; readonly handle?: string; readonly value?: unknown; readonly toCaller?: boolean }
type Send = (payload: unknown, options?: unknown) => Effect.Effect<unknown, unknown>
interface Held { readonly type: string; readonly entityId: string; readonly tag: string; readonly payload: unknown; readonly options: unknown; readonly handle: string; readonly send: () => Effect.Effect<unknown, unknown> }
interface Hold { direction: Direction; keep: boolean; held?: Held; released: boolean }
const hold: Hold = { direction: "yield to a parent", keep: false, released: false }
/** The latest client factory the provider made for each entity type (a restarted provider's, after a restart). */
const latest = new Map<string, (entityId: string) => Record<string, Send>>()
const wireOf = (payload: unknown): Wire | undefined => {
  const json = (payload as { wire?: unknown }).wire
  try { return typeof json === "string" ? JSON.parse(json) as Wire : undefined } catch { return undefined }
}
const isLate = (type: string, tag: string, w: Wire): boolean => w.t === "element" && w.value === 2 && (
  hold.direction === "yield to a parent" ? type === "Shem/drop307cpar" && tag === "Deliver" && w.toCaller === true
    : hold.direction === "send to a request" ? type === "Shem/drop307csink" && tag === "Deliver" && w.toCaller === false
      : type === "ShemCall" && tag === "Complete")
const wrapClient = (type: string, entityId: string, client: Record<string, Send>): Record<string, Send> => new Proxy(client, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (typeof k !== "string" || (k !== "Deliver" && k !== "Complete") || typeof v !== "function") return v
    const original = v as Send
    return (payload: unknown, options?: unknown) => {
      const w = wireOf(payload)
      if (w && hold.held === undefined && !hold.released && isLate(type, k, w)) {
        hold.held = { type, entityId, tag: k, payload, options, handle: w.handle ?? "", send: () => original.call(t, payload, options) }
        return Effect.void   // (handed over, as far as its sender knows: its outbox lets it go)
      }
      const sent = original.call(t, payload, options)
      // (the end of that invocation, toward its caller: the held element is sent right after it)
      if (w && w.t === "end" && w.toCaller === true && hold.held !== undefined && w.handle === hold.held.handle && !hold.released) {
        hold.released = true
        const held = hold.held
        if (hold.keep) return sent
        hold.held = undefined
        return Effect.andThen(sent, Effect.suspend(held.send))
      }
      return sent
    }
  }
})
const wrapped = Layer.effect(Sharding.Sharding, Effect.map(Effect.service(Sharding.Sharding), (s) => new Proxy(s, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (k !== "makeClient" || typeof v !== "function") return typeof v === "function" ? (v as (...a: Array<unknown>) => unknown).bind(t) : v
    return (entity: { readonly type: string }) => Effect.map((v as (e: unknown) => Effect.Effect<(id: string) => Record<string, Send>>).call(t, entity), (make) => {
      const factory = (id: string) => wrapClient(entity.type, id, make(id))
      latest.set(entity.type, factory)
      return factory
    })
  }
})))

// ---------------------------------------------------------------- one case

type StoreSvc = ShemProvider.Store["Service"]
const mapStore = (): StoreSvc & { readonly map: Map<string, string> } => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { map: m, save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k), ids: () => [...m.keys()], remove: (k) => Effect.sync(() => { m.delete(k) }), swap: (k: string, e: string | undefined, n: string | undefined) => Effect.sync(() => { if (m.get(k) !== e) return false; if (n === undefined) m.delete(k); else m.set(k, n); return true }), saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients }
}
/** What the store still holds of streams that have all ended: should be nothing. */
const leftovers = (store: ReturnType<typeof mapStore>): Array<string> => {
  const out: Array<string> = []
  for (const [k, v] of store.map) {
    if (k.startsWith("~call/")) {
      const rest = k.slice("~call/".length)
      if (rest.includes("/")) { if (rest.endsWith("/1")) out.push(`the call keeps a second element: ${k} = ${v}`); continue }
      const head = JSON.parse(v) as { count: number; end?: unknown }
      if (head.count > 1) out.push(`the call ${rest} counts ${head.count} elements`)
      if (head.end === undefined) out.push(`the call ${rest} has no end`)
      continue
    }
    if (!k.startsWith("drop307c")) continue
    const saved = JSON.parse(v) as { host: { outgoing: object; incoming: object }; out: ReadonlyArray<{ readonly wire: Wire }> }
    if (Object.keys(saved.host.outgoing).length > 0) out.push(`${k} keeps outgoing ${Object.keys(saved.host.outgoing).join(", ")}`)
    if (Object.keys(saved.host.incoming).length > 0) out.push(`${k} keeps incoming ${Object.keys(saved.host.incoming).join(", ")}`)
    // (an outbox keeps a wire's sends until the actor's next wire, re-sent under their ids by a restored actor: after
    // each actor's last wire, a poke or a report, it holds only that wire's answer, and no element)
    const elements = saved.out.filter((o) => o.wire.t === "element")
    if (elements.length > 0) out.push(`${k} keeps ${elements.length} element(s) in its outbox: ${JSON.stringify(elements).slice(0, 300)}`)
  }
  return out
}

const onCluster = (direction: Direction, restart: boolean) => Effect.gen(function* () {
  const wrong: Array<string> = []
  const errors: Array<string> = []
  RECEIVED.clear()
  Object.assign(hold, { direction, keep: restart, held: undefined, released: false })
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const storeScope = yield* Scope.make()
  const store = mapStore()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  // (defects are logged as errors: one naming these actors is a failure)
  const logger = Logger.layer([Logger.make((o) => { if (o.logLevel === "Error" && /drop307c/.test(String(o.message))) errors.push(String(o.message).slice(0, 300)) })])
  const build = (scope: Scope.Scope) => Layer.buildWithScope((ShemProvider.host(src, par, sink, snd) as Layer.Layer<never, never, any>).pipe(
    Layer.provideMerge(ShemCluster.provider), Layer.provide(wrapped), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(Context.add(base as Context.Context<never>, ShemProvider.Store, store))), Layer.provide(logger)) as unknown as Layer.Layer<never>, scope)
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const until = (ok: () => boolean, ms: number) => Effect.gen(function* () { for (let t = 0; t < ms && !ok(); t += 20) yield* Effect.sleep(20) })
  const body = Effect.gen(function* () {
    let heard: ReadonlyArray<unknown> = []
    let attachLater: Effect.Effect<ReadonlyArray<unknown>, unknown, any> | undefined
    if (direction === "yield to a parent") yield* inCtx(Actor.client(Par)().go())
    if (direction === "send to a request") yield* inCtx(Actor.client(Snd)().go())
    if (direction === "yield to a call") heard = yield* inCtx(Ch.runCollect(Actor.client(Src)().feed(2)))
    if (direction === "yield to a receipt") {
      const receipt = yield* inCtx(Actor.client(Src)().feed.submit(2))
      attachLater = Effect.flatMap(Invocation.attach(Src)(receipt), (call) => Ch.runCollect(call))
    }
    yield* until(() => hold.released, 5000)
    if (!hold.released) wrong.push("the control: the end of the stream was never sent after its held element")
    yield* Effect.sleep(300)
    if (restart) {
      yield* Scope.close(scope, Exit.void)
      scope = yield* Scope.make()
      ctx = yield* build(scope)
      const held = hold.held
      if (!held) wrong.push("the control: nothing was held for the restart")
      else {
        hold.held = undefined
        const make = latest.get(held.type)
        if (!make) wrong.push(`the control: no client for ${held.type} after the restart`)
        else yield* Effect.provide(make(held.entityId)[held.tag]!(held.payload, held.options), ctx)
      }
      yield* Effect.sleep(600)
    }
    if (attachLater) heard = yield* inCtx(attachLater)
    // (two last wires to the stream's callee: what its outbox kept for the stream goes; after a restart the first
    // wire restores it, and its outbox is sent again, under the same ids, as decision 294's case: an element after its
    // stream's end, dropped by the parent)
    for (let i = 0; i < 2; i++) {
      if (direction === "send to a request") yield* inCtx(Actor.client(Sink)().poke())
      else yield* inCtx(Actor.client(Src)().poke())
      yield* Effect.sleep(200)
    }
    const report = direction === "yield to a parent" ? yield* inCtx(Actor.client(Par)().report())
      : direction === "send to a request" ? yield* inCtx(Actor.client(Snd)().report()) : []
    yield* Effect.sleep(300)
    if (direction === "yield to a parent" && JSON.stringify(report) !== JSON.stringify(["yielded 1", "done 2"])) wrong.push(`the parent heard ${JSON.stringify(report)}, not ["yielded 1","done 2"]`)
    if (direction === "send to a request") {
      if (JSON.stringify(report) !== JSON.stringify(["done 1"])) wrong.push(`the sender heard ${JSON.stringify(report)}, not ["done 1"]`)
      if (JSON.stringify([...RECEIVED]) !== "[1]") wrong.push(`the request's received handler ran for ${JSON.stringify([...RECEIVED])}, not [1]`)
    }
    if ((direction === "yield to a call" || direction === "yield to a receipt") && JSON.stringify(heard) !== "[1]") wrong.push(`the caller heard ${JSON.stringify(heard)}, not [1]`)
    wrong.push(...leftovers(store))
    if (errors.length > 0) wrong.push(`defects: ${errors.join(" | ")}`)
  })
  const exit = yield* Effect.exit(Effect.timeout(body, "40 seconds"))
  if (Exit.isFailure(exit)) wrong.push(`ended ${String(exit.cause).split("\n")[0]}`)
  yield* Scope.close(scope, Exit.void)
  yield* Scope.close(storeScope, Exit.void)
  return wrong
})

const quiet = <X, Er>(body: Effect.Effect<X, Er>): Effect.Effect<X, Er> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
await Effect.runPromise(Effect.gen(function* () {
  const failures: Array<string> = []
  for (const row of rows) {
    seen.set(row.direction, seen.get(row.direction)! + 1)
    seen.set(row.restart, seen.get(row.restart)! + 1)
    const wrong = yield* quiet(onCluster(row.direction, row.restart !== "no restart"))
    if (wrong.length > 0) failures.push(`${row.direction} / ${row.restart}:\n    ${wrong.join("\n    ")}`)
  }
  if (failures.length === 0) console.log(`ok - DROP306-C an element that arrives after its stream's end is dropped on Effect Cluster: no handler after done, done once, no defect, nothing stored (every shape: ${rows.length} cases)`)
  else { failed = true; console.log(`not ok - DROP306-C an element after its stream's end is dropped on Effect Cluster (${failures.length} of ${rows.length} cases fail)\n  ${failures.join("\n  ")}`) }
  console.log(`# coverage drop307 on Effect Cluster: ${[...seen].map(([s, n]) => `${JSON.stringify(s)} ${n}`).join(", ")}`)
  const missing = [...seen].filter(([, n]) => n === 0)
  if (missing.length === 0) console.log(`ok - coverage: drop307 on Effect Cluster generated every declared shape (direction ${DIRECTIONS.length}, restart ${RESTARTS.length})`)
  else { failed = true; console.log(`not ok - coverage: never generated ${missing.map(([s]) => s).join(", ")}`) }
}) as Effect.Effect<void>)
process.exit(failed ? 1 : 0)
