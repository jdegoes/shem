/**
 * Decision 462 on Effect Cluster: an actor's send of an element toward its caller given up (the message storage's send
 * interrupted) while the actor runs on. The actor's outbox sends each destination's wires in order; the one given up
 * holds the rest (the end among them) in the outbox, and a persisted `Wake` of the actor sends them again, in order,
 * so the caller hears every element, then the end, without anything else reaching the actor. Before, the end was sent
 * on: on main before 462 the caller heard the element lost ([1, 3] and the result); after 462's hold, its caller held
 * the end for the element for ever, which went again only when the actor was next restored.
 *
 * Made deterministically at the transport (the `Sharding` service the provider sends through, wrapped so the
 * `ShemCall` client fails element 2's `Complete` once with an interruption), with a control call first: the case's
 * bound is 50 times the control's time (at least 2 s), and a call not ended within it is reported as a hang.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { Cause, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

const Src = Actor.define("outboxgaveup", { methods: { feed: { argument: Schema.Number, emits: Schema.Number, result: Schema.Number } } })
const src = Actor.implement(Src)({
  methods: { feed: ({ argument, emit, succeed }) => [...Array.from({ length: argument }, (_, i) => emit(i + 1)), succeed(argument)] }
})

// ---------------------------------------------------------------- the send given up (a wrapped Sharding)

type Send = (payload: unknown, options?: unknown) => Effect.Effect<unknown, unknown>
const hold = { armed: false, failed: 0, after: [] as Array<string> }
const wireOf = (payload: unknown): { readonly t?: string; readonly value?: unknown } | undefined => {
  const json = (payload as { wire?: unknown }).wire
  try { return typeof json === "string" ? JSON.parse(json) : undefined } catch { return undefined }
}
const wrapClient = (type: string, client: Record<string, Send>): Record<string, Send> => new Proxy(client, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (typeof k !== "string" || typeof v !== "function") return v
    // (noted as sent, not as made: a send is made before its turn in its chain)
    return (payload: unknown, options?: unknown) => Effect.suspend(() => {
      const w = wireOf(payload)
      if (type === "ShemCall" && k === "Complete" && w !== undefined) {
        // (element 2, once: its send fails with an interruption, and is given up)
        if (hold.armed && w.t === "element" && w.value === 2) { hold.armed = false; hold.failed++; return Effect.failCause(Cause.interrupt()) }
        if (hold.failed > 0) hold.after.push(w.t === "element" ? String(w.value) : String(w.t))
      }
      // (after the give-up, nothing reaches the actor but the Wake it sends itself: anything else, a takeover's Wake
      // say, is noted)
      if (type === "Shem/outboxgaveup" && hold.failed > 0) {
        const id = String((payload as { id?: unknown }).id ?? "")
        hold.after.push(k === "Wake" && id.includes(":stalled:") ? "its own Wake" : `actor ${k} ${id}`)
      }
      return (v as Send).call(t, payload, options)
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

// ---------------------------------------------------------------- the case

type StoreSvc = ShemProvider.Store["Service"]
const mapStore = (): StoreSvc => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k), ids: () => [...m.keys()], remove: (k) => Effect.sync(() => { m.delete(k) }),
    swap: (k, e, n) => Effect.sync(() => { if (m.get(k) !== e) return false; if (n === undefined) m.delete(k); else m.set(k, n); return true }), saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients }
}

const body = Effect.gen(function* () {
  const wrong: Array<string> = []
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const scope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, scope)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const ctx = yield* Layer.buildWithScope((ShemProvider.host(src) as Layer.Layer<never, never, any>).pipe(
    Layer.provideMerge(ShemCluster.provider), Layer.provide(wrapped), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(Context.add(base as Context.Context<never>, ShemProvider.Store, mapStore()))), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const feed = (n: number) => Effect.provide(Effect.exit(Ch.runCollect(Actor.client(Src)().feed(n) as never)), ctx) as unknown as Effect.Effect<Exit.Exit<ReadonlyArray<number>, unknown>>
  // (the control: a call with nothing given up, timed; the bound derived from it)
  const t0 = Date.now()
  const control = yield* feed(3)
  const took = Date.now() - t0
  if (!Exit.isSuccess(control) || JSON.stringify(control.value) !== "[1,2,3]") wrong.push(`the control: the call heard ${Exit.isSuccess(control) ? JSON.stringify(control.value) : "a failure"}, not [1,2,3]`)
  const bound = Math.max(2000, 50 * took)
  // (a takeover's look wakes stored actors on shards newly taken, the actor among them: armed only once a look has
  // found the shards held and none taken anew, so none wakes it after; waited for within the bound)
  const internals = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: { looks: number } }>)[Symbol.for("shem/internal/system")]!
  const looked = internals.testing.looks
  for (let t = 0; t < bound && internals.testing.looks <= looked; t += 20) yield* Effect.sleep(20)
  if (internals.testing.looks <= looked) wrong.push(`the control: no takeover look within ${bound} ms`)
  hold.armed = true
  const exit = yield* Effect.exit(Effect.timeout(feed(3), bound))
  if (hold.failed !== 1) wrong.push(`the control: element 2's send failed ${hold.failed} times, not once`)
  if (Exit.isFailure(exit)) wrong.push(`a hang: the call did not end within ${bound} ms (50 times the control call's ${took} ms): its end held for element 2, which was never sent again (sent after the give-up: ${hold.after.join(" ") || "nothing"})`)
  else if (Exit.isFailure(exit.value)) wrong.push(`the call ended ${String(exit.value.cause).split("\n")[0]}`)
  else if (JSON.stringify(exit.value.value) !== "[1,2,3]") wrong.push(`the call heard ${JSON.stringify(exit.value.value)}, not [1,2,3] (element 2 lost)`)
  if (hold.after.some((x) => x.startsWith("actor "))) wrong.push(`something else reached the actor after the give-up: ${hold.after.join(" ")}`)
  if (Exit.isSuccess(exit) && Exit.isSuccess(exit.value) && !hold.after.includes("its own Wake")) wrong.push(`the call ended, but not through the actor's own Wake: ${hold.after.join(" ")}`)
  yield* Scope.close(scope, Exit.void)
  return wrong
})

const wrong = await Effect.runPromise(body as unknown as Effect.Effect<Array<string>>).catch((e: unknown) => [`the case failed: ${String(e)}`])
const name = "outbox gave up: an actor's element send toward its caller given up while the actor runs holds its end in the outbox, and a Wake sends both again, in order: the caller hears 1 2 3, then the result (decision 462)"
if (wrong.length === 0) console.log(`ok - ${name}`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`)
process.exit(wrong.length === 0 ? 0 : 1)
