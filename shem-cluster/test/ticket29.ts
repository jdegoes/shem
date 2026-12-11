/**
 * Ticket 29: a call from Effect code keeps a record (`~call/<handle>`, in its `ShemCall` entity) until its caller has
 * the end, or goes away: the caller then tells the entity (`Done`), which collects the record. A provider that stops
 * tells each call still waiting that its caller left (`Done "left"`). Two orders of a restart against a call's end left
 * the record for good, one key per call:
 *
 * - the caller had the end, or interrupted the call, and its `Done` was on its way when the provider stopped: the stop
 *   cut it off, and, the caller no longer waiting, told the entity nothing;
 * - the end was in the record, not yet polled by its caller, when the provider stopped: the entity, told its caller
 *   left, kept a record whose end had come (a guard for an element the end overtook, decision 307, which the record
 *   kept since ticket 16 no longer needs: an entity with no record drops what still comes).
 *
 * Each order is made to happen, deterministically, on the TestRunner over one memory store and message storage: the
 * client of the cluster is wrapped so that a chosen send never ends (not saved), or a caller's polls never answer, and
 * the provider is then rebuilt over the same storage; once quiet, the store must hold no call record. Prints
 * `ok - <name>` or `not ok - <name>` per order; any failure exits non-zero.
 */
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Call, Method, ShemProvider, Timer } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false

/** `go`: answers "done" 400 ms after it is called (a sleep). */
const Slow = Actor.define("t29slow", { methods: { go: { result: Schema.String } } })
const slow = Actor.implement(Slow)({
  methods: {
    go: Method.implement(Slow.methods.go)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.t({ millis: 400 })], response: { t: ({ succeed }) => [succeed("done")] } }
    })
  }
})

const ORDERS = [
  "the end is in the record, its caller has not polled it, and the provider stops",
  "the caller has the end, its Done is on its way, and the provider stops",
  "the caller interrupts the call, its Done is on its way, and the provider stops",
  "the provider stops while the call runs, and its end comes after",
  "the caller interrupts the call, its Done is saved, and the provider stops"
] as const
type Order = typeof ORDERS[number]

// ---------------------------------------------------------------- the hold (a wrapped Sharding)

type Send = (payload: unknown, options?: unknown) => Effect.Effect<unknown, unknown>
/** What is held: the first `Done` sent, or every `Poll`; held ones never end (until interrupted), unsaved. */
const hold: { what: "nothing" | "first Done" | "polls"; held: number } = { what: "nothing", held: 0 }
const wrapClient = (type: string, client: Record<string, Send>): Record<string, Send> => new Proxy(client, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (typeof k !== "string" || typeof v !== "function") return v
    const original = v as Send
    return (payload: unknown, options?: unknown) => Effect.suspend(() => {
      if (type === "ShemCall" && ((hold.what === "first Done" && k === "Done" && hold.held === 0) || (hold.what === "polls" && k === "Poll"))) {
        hold.held++
        return Effect.never
      }
      return original.call(t, payload, options)
    })
  }
})
const wrapped = Layer.effect(Sharding.Sharding, Effect.map(Effect.service(Sharding.Sharding), (s) => new Proxy(s, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (k !== "makeClient" || typeof v !== "function") return typeof v === "function" ? (v as (...a: Array<unknown>) => unknown).bind(t) : v
    return (entity: { readonly type: string }) => Effect.map((v as (e: unknown) => Effect.Effect<(id: string) => Record<string, Send>>).call(t, entity),
      (make) => (id: string) => wrapClient(entity.type, make(id)))
  }
})))

// ---------------------------------------------------------------- one order

const onCluster = (order: Order) => Effect.gen(function* () {
  const wrong: Array<string> = []
  Object.assign(hold, { what: "nothing", held: 0 })
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const build = (scope: Scope.Scope) => Layer.buildWithScope((ShemProvider.host(slow) as Layer.Layer<never, never, any>).pipe(
    Layer.provideMerge(ShemCluster.provider), Layer.provide(wrapped), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base as Context.Context<never>)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const records = () => (store.ids?.() ?? []).filter((x) => x.startsWith("~call/"))
  const ended = () => records().some((x) => !x.slice("~call/".length).includes("/") && (store.load(x) ?? "").includes(`"end"`))
  let scope = yield* Scope.make()
  const ctx = yield* build(scope)
  const call = Effect.provide(Actor.client(Slow)().go(), ctx) as unknown as Effect.Effect<string, unknown>
  // (a caller still waiting when the provider stops, its polls held: interrupted only once the store is checked)
  let waiting: Fiber.Fiber<unknown, unknown> | undefined
  const body = Effect.gen(function* () {
    if (order === ORDERS[0]) {
      hold.what = "polls"
      waiting = yield* Effect.forkDetach(call)
      for (let i = 0; i < 100 && !ended(); i++) yield* Effect.sleep(50)
      if (!ended()) wrong.push("the control: the end never reached the record")
      if (hold.held === 0) wrong.push("the control: no poll was held")
    } else if (order === ORDERS[1]) {
      hold.what = "first Done"
      const answer = yield* call
      if (answer !== "done") wrong.push(`the caller had ${answer}`)
      yield* Effect.sleep(100)
      if (hold.held !== 1) wrong.push("the control: the caller's Done was not held")
    } else if (order === ORDERS[2]) {
      hold.what = "first Done"
      const caller = yield* Effect.forkDetach(call)
      yield* Effect.sleep(150)
      yield* Fiber.interrupt(caller)
      yield* Effect.sleep(100)
      if (hold.held !== 1) wrong.push("the control: the caller's Done was not held")
      if (records().length === 0) wrong.push("the control: no record was there when the provider stopped")
    } else if (order === ORDERS[3]) {
      yield* Effect.forkDetach(call)
      yield* Effect.sleep(150)
      if (ended()) wrong.push("the control: the end came before the provider stopped")
    } else {
      const caller = yield* Effect.forkDetach(call)
      yield* Effect.sleep(150)
      yield* Fiber.interrupt(caller)
      yield* Effect.sleep(400)
    }
    // (the restart: the provider stops, and another is built over the same storage)
    yield* Scope.close(scope, Exit.void)
    hold.what = "nothing"
    scope = yield* Scope.make()
    yield* build(scope)
    for (let i = 0; i < 60 && records().length > 0; i++) yield* Effect.sleep(50)
    yield* Effect.sleep(300)
    if (records().length > 0) wrong.push(`the store keeps ${records().join(", ")}: ${records().map((x) => store.load(x)).join(" | ").slice(0, 300)}`)
  })
  const exit = yield* Effect.exit(Effect.timeout(body, "30 seconds"))
  if (Exit.isFailure(exit)) wrong.push(`did not end well: ${String(exit.cause).split("\n")[0]}`)
  if (waiting) yield* Effect.ignore(Effect.timeout(Fiber.interrupt(waiting), "2 seconds"))
  yield* Effect.ignore(Effect.timeout(Scope.close(scope, Exit.void), "5 seconds"))
  yield* Effect.ignore(Effect.timeout(Scope.close(storeScope, Exit.void), "5 seconds"))
  return wrong
})

await Effect.runPromise(Effect.gen(function* () {
  for (const order of ORDERS) {
    const wrong = yield* onCluster(order)
    const name = `ticket 29: an actor call from Effect code leaves no record once quiet, when ${order}`
    if (wrong.length === 0) console.log(`ok - ${name}`)
    else { failed = true; console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`) }
  }
}) as Effect.Effect<void>)
process.exit(failed ? 1 : 0)
