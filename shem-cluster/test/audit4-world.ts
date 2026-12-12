/**
 * The fourth audit's in-process cluster (`audit4*.ts`): Effect Cluster as its TestRunner assembles it (Sharding over a
 * memory message storage), with Shem's memory store, both kept across a restart: `start` builds a provider hosting the
 * audit's actors and functions over them, and closing its scope stops it (its runs cut off, as a runner's end cuts them
 * off), so the next `start` is the runner that holds the entities next. `hold` makes chosen sends of the cluster's
 * client never end (never saved), as a runner killed before saving them would leave them.
 */
import { Context, Effect, Layer, Logger, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { burst, cut, hear, once, recv, sender, slow } from "./audit4-app.js"

type Send = (payload: unknown, options?: unknown) => Effect.Effect<unknown, unknown>
/** Which sends never end: `(entity type, rpc tag, payload) => boolean`; checked at each send. */
export const hold: { what: (type: string, tag: string, payload: unknown) => boolean; held: number } = { what: () => false, held: 0 }
const wrapClient = (type: string, client: Record<string, Send>): Record<string, Send> => new Proxy(client, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t) as unknown
    if (typeof k !== "string" || typeof v !== "function") return v
    const original = v as Send
    return (payload: unknown, options?: unknown) => Effect.suspend(() => {
      if (hold.what(type, k, payload)) { hold.held++; return Effect.never }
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

export interface World {
  readonly store: ShemProvider.Store["Service"]
  readonly messages: MessageStorage.MessageStorage["Service"]
  readonly sharding: () => Sharding.Sharding["Service"]
  /** A provider over the world's storage, hosting the audit's application, until `scope` closes. */
  readonly start: (scope: Scope.Scope) => Effect.Effect<Context.Context<never>>
  /** The store's keys that start with one of `prefixes`. */
  readonly keys: (...prefixes: ReadonlyArray<string>) => ReadonlyArray<string>
  readonly close: Effect.Effect<void>
}
export const world: Effect.Effect<World> = Effect.gen(function* () {
  Object.assign(hold, { what: () => false, held: 0 })
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as MessageStorage.MessageStorage["Service"]
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  let current: Context.Context<never> | undefined
  const start = (scope: Scope.Scope) => Effect.map(Layer.buildWithScope((ShemProvider.host(sender, hear, cut, slow) as Layer.Layer<never, never, any>).pipe(
    Layer.provide(Layer.mergeAll(recv, once, burst) as Layer.Layer<never, never, any>),
    Layer.provideMerge(ShemCluster.provider), Layer.provideMerge(wrapped), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base as Context.Context<never>)), Layer.provide(Logger.layer(process.env.A4_LOG === "1" ? [Logger.consoleLogFmt] : []))) as unknown as Layer.Layer<never>, scope),
    (ctx) => { current = ctx; return ctx })
  return {
    store, messages, start,
    sharding: () => Context.get(current as any, Sharding.Sharding as any) as Sharding.Sharding["Service"],
    keys: (...prefixes) => (store.ids?.() ?? []).filter((k) => prefixes.some((p) => k.startsWith(p))),
    close: Effect.ignore(Effect.timeout(Scope.close(storeScope, { _tag: "Success", value: undefined } as never), "5 seconds"))
  }
})
/** Wait (polling every 50 ms, up to `ms`) until `ok()`; true if it holds. */
export const until = (ok: () => boolean, ms: number): Effect.Effect<boolean> => Effect.gen(function* () {
  for (let t = 0; t < ms && !ok(); t += 50) yield* Effect.sleep(50)
  return ok()
})
