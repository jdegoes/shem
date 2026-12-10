/**
 * Adversarial checks, pass 116, on Effect Cluster. Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 *
 * ADV116-C1 (the intermittent bookkeeping leak of decision 304): an actor sets a long sleep and a short one in one turn;
 * the runner and provider are rebuilt over the same storage before the short one is due; the short one's end, applied
 * by the rebuilt provider, interrupts the long one. Recovery sent again what the actor's snapshot listed as not yet
 * handed over, the long sleep's schedule among them, after the turn's own `cancel` had run: the rebuilt provider kept an
 * on-time send for a sleep the actor no longer waits on until its time (here a million seconds). Checked by the
 * provider's bookkeeping view (`timerFibers`, not API), every combination of the long sleep's length and when the
 * restart comes.
 */
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const S = Actor.define("adv116cs", { methods: { go: { argument: Schema.Number } } })
const s = Actor.implement(S)({
  methods: {
    go: Method.implement(S.methods.go)({
      state: Schema.Number, calls: { z: Call.one(Timer.Sleep), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = ((long: number) => long)(argument); return { state, do: [request.z({ millis: state }), request.t({ millis: 300 })] } },
        response: { t: ({ calls, interrupt, succeed }) => [...(calls.z ? [interrupt(calls.z)] : []), succeed()], z: ({ succeed }) => [succeed()] }
      }
    })
  }
})

const once = (long: number, restartAfter: number) => Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  let scope = yield* Scope.make()
  let ctx: Context.Context<never> | undefined
  const build = () => Effect.tap(Layer.buildWithScope((ShemProvider.host(s) as Layer.Layer<never, never, any>).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(base)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope), (x) => Effect.sync(() => { ctx = x as Context.Context<never> }))
  yield* build()
  const body = Effect.gen(function* () {
    const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx!) as Effect.Effect<X, unknown>
    const c = Actor.client(S)()
    yield* inCtx(c.go.trigger(long))
    yield* Effect.sleep(restartAfter)
    yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); yield* build()
    // (the short sleep's persisted copy comes at a poll, every 200 ms)
    yield* Effect.sleep(1500)
    const mem = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { timerFibers: Map<unknown, unknown> }>)[Symbol.for("shem/internal/system")]!
    return mem.timerFibers.size
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))))
})

const quiet = <X, Er>(body: Effect.Effect<X, Er>): Effect.Effect<X, Er> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
await Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV116-C1 a sleep interrupted by the first turn after a restart keeps no on-time send in the rebuilt provider (noted under decision 297: bookkeeping, seen only through internals)", quiet(Effect.gen(function* () {
    const wrong: Array<string> = []
    for (const long of [5_000, 1e9]) for (const restartAfter of [20, 100]) {
      const n = yield* once(long, restartAfter)
      if (n !== 0) wrong.push(`long sleep ${long} ms, restart after ${restartAfter} ms: timerFibers holds ${n}`)
    }
    if (wrong.length > 0) return yield* Effect.fail(wrong.join("; "))
  })) as Effect.Effect<void, unknown, never>)
}))
process.exit(failed ? 1 : 0)
