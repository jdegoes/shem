/**
 * Ticket 16: on Effect Cluster, an element for a call from Effect code that arrives after the call's record was
 * collected (its end overtook it, and a runner's end delayed it past a restart; since decision 462 the end waits in the
 * record for it, so here the caller, having heard the first element, goes away, and the record is collected) is
 * dropped however late it arrives: nothing is heard after the end (decision 307). Before the fix the element opened the record, and only the last 64 collected calls were listed (under
 * `~ended-calls`) to drop one for: after 64 more calls had ended, a late element made a record that never ended. Now
 * the caller opens the record before it sends the invocation, so a `ShemCall` entity that finds none drops what comes.
 *
 * The late element is held at the transport (the `Sharding` service the provider sends through, wrapped so the
 * `ShemCall` client it makes holds the first call's second element), 70 more calls end, the provider restarts, and the
 * restarted provider's client delivers the element. Prints `ok - <name>` or `not ok - <name>`; any failure exits
 * non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, ShemProvider, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "90 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Src = Actor.define("ticket16src", { methods: { feed: { argument: Schema.Number, emits: Schema.Number, result: Schema.Number } } })
const src = Actor.implement(Src)({
  methods: { feed: Method.implement(Src.methods.feed)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument }, (_, i) => emit(i + 1)), succeed(argument)] } }) }
})

// ---------------------------------------------------------------- the late element (a wrapped Sharding)

type Send = (payload: unknown, options?: unknown) => Effect.Effect<unknown, unknown>
const hold: { armed: boolean; held?: { readonly entityId: string; readonly payload: unknown; readonly options: unknown } } = { armed: false }
/** The latest `ShemCall` client factory the provider made (a restarted provider's, after a restart). */
let latest: ((entityId: string) => Record<string, Send>) | undefined
const wireOf = (payload: unknown): { readonly t?: string; readonly value?: unknown } | undefined => {
  const json = (payload as { wire?: unknown }).wire
  try { return typeof json === "string" ? JSON.parse(json) : undefined } catch { return undefined }
}
const wrapClient = (entityId: string, client: Record<string, Send>): Record<string, Send> => new Proxy(client, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (k !== "Complete" || typeof v !== "function") return v
    return (payload: unknown, options?: unknown) => {
      const w = wireOf(payload)
      // (the first call's second element: held, as far as its sender knows handed over; its end goes on before it)
      if (hold.armed && hold.held === undefined && w?.t === "element" && w.value === 2) { hold.held = { entityId, payload, options }; return Effect.void }
      return (v as Send).call(t, payload, options)
    }
  }
})
const wrapped = Layer.effect(Sharding.Sharding, Effect.map(Effect.service(Sharding.Sharding), (s) => new Proxy(s, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (k !== "makeClient" || typeof v !== "function") return typeof v === "function" ? (v as (...a: Array<unknown>) => unknown).bind(t) : v
    return (entity: { readonly type: string }) => Effect.map((v as (e: unknown) => Effect.Effect<(id: string) => Record<string, Send>>).call(t, entity), (make) => {
      if (entity.type !== "ShemCall") return make
      const factory = (id: string) => wrapClient(id, make(id))
      latest = factory
      return factory
    })
  }
})))

const lateElement = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const st = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const build = (scope: Scope.Scope) => Layer.buildWithScope((ShemProvider.host(src) as Layer.Layer<never, never, any>).pipe(Layer.provideMerge(ShemCluster.provider),
    Layer.provide(wrapped), Layer.provide(runner), Layer.provide(Layer.succeedContext(base)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const records = () => st.ids!().filter((k) => k.startsWith("~call/") && !k.slice("~call/".length).includes("/"))
  const body = Effect.gen(function* () {
    hold.armed = true
    // (its end waits in its record for the element held, decision 462: its caller, having heard [1], goes away, and
    // the record is collected)
    const first: Array<number> = []
    const caller = yield* Effect.forkChild(inCtx(Ch.runForEach(Actor.client(Src)().feed(2), (x) => Effect.sync(() => { first.push(x) }))))
    const waits = () => records().some((k) => (JSON.parse(st.load(k) ?? "{}") as { held?: unknown }).held !== undefined)
    for (let i = 0; i < 100 && !waits(); i++) yield* Effect.sleep(50)
    hold.armed = false
    assert.ok(waits(), "the control: the first call's record holds its end for its second element")
    assert.deepEqual(first, [1], "the control: the first call's caller heard its first element only")
    yield* Fiber.interrupt(caller)
    const held = hold.held
    assert.ok(held !== undefined, "the control: the first call's second element was held")
    // (more calls end than the 64 the old list kept)
    for (let i = 0; i < 70; i++) assert.deepEqual(Array.from(yield* inCtx(Ch.runCollect(Actor.client(Src)().feed(1)))), [1])
    for (let i = 0; i < 50 && records().length > 0; i++) yield* Effect.sleep(100)
    assert.deepEqual(records(), [], "the control: every call's record was collected")
    // (a restart: the first call's `ShemCall` entity starts afresh, and the late element reaches it)
    yield* Scope.close(scope, Exit.void)
    scope = yield* Scope.make()
    ctx = yield* build(scope)
    yield* Effect.provide(latest!(held.entityId).Complete!(held.payload, held.options), ctx)
    yield* Effect.sleep(800)
    const left = records().map((k) => `${k} = ${st.load(k)}`)
    assert.deepEqual(left, [], `a late element, after 70 more calls ended, made a record that never ends: ${left.join(", ")}`)
    assert.deepEqual(st.ids!().filter((k) => k.startsWith("~call/")), [], "a late element left an element record")
    assert.equal(st.load("~ended-calls"), undefined, "the store keeps a list of collected calls")
  })
  yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))))
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ticket 16: an element that arrives after its call's record was collected, after 70 more calls ended and a restart, is dropped: no record is made", lateElement)
}))
process.exit(failed ? 1 : 0)
