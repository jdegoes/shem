/**
 * Adversarial checks, pass 114, on Effect Cluster: a submitted invocation's record (the `ShemCall` entity's elements
 * and end, under `~call/` in Shem's store) when the store refuses one of its writes once. The store-refusal property
 * (test/properties-limits.ts) refuses an actor's snapshot, a creation's record, a timer's turn or mark, a triggered
 * request's turn and a submission's callee record, never the record a receipt reads. Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
// (two elements, each after a sleep, then the end: each reaches the record in a write of its own)
const W = Actor.define("adv114cw", { methods: { watch: { yields: Schema.Number, result: Schema.String } } })
const w = Actor.implement(W)({
  methods: {
    watch: Method.implement(W.methods.watch)({
      state: Schema.Number, calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.t({ millis: 100 })] } },
        response: { t: ({ state, emit, request, succeed }) => state < 2 ? { state: state + 1, do: [emit(state + 1), request.t({ millis: 100 })] } : [succeed("done")] }
      }
    })
  }
})

type StoreSvc = ShemProvider.Store["Service"]
type Refused = "an element's record" | "the record's head after an element" | "the record's head after the end"
const scenario = (refused: Refused) => Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const inner = Context.get(base as any, ShemProvider.Store as any) as StoreSvc
  const st = { refused: 0, heads: 0 }
  // (the element records are `~call/<handle>/<n>`; the head, `~call/<handle>`, is written after each element and the end)
  const refuses = (key: string, v: string): boolean => {
    if (st.refused > 0 || !key.startsWith("~call/")) return false
    const head = key.split("/").length === 2
    if (refused === "an element's record") return !head && key.endsWith("/1")
    if (!head) return false
    const h = JSON.parse(v) as { count: number; end?: unknown }
    return refused === "the record's head after an element" ? h.count === 2 && h.end === undefined : h.end !== undefined
  }
  const store: StoreSvc = { ...inner, save: (key, v) => { if (refuses(key, v)) { st.refused++; throw new Error("the store is busy") } inner.save(key, v) } }
  const storage = Context.add(base as Context.Context<any>, ShemProvider.Store as any, store)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const hosted = ShemProvider.host(w) as Layer.Layer<never, never, any>
  let scope = yield* Scope.make()
  let ctx: Context.Context<never> = Context.empty() as never
  const build = () => Effect.tap(Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(storage)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope), (x) => Effect.sync(() => { ctx = x }))
  yield* build()
  const inCtx = <X>(eff: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(eff, ctx)) as Effect.Effect<X, unknown>
  const body = Effect.gen(function* () {
    const receipt = yield* inCtx(Actor.client(W)().watch.submit())
    const heard = (r: typeof receipt) => inCtx(Effect.timeout(Effect.flatMap(Invocation.attach(W)(r), (call) => Effect.map(Ch.runCollect(call), (es) => JSON.stringify(es))), "8 seconds"))
    // (the stream is over well before this: three sleeps of 100 ms)
    yield* Effect.sleep(1500)
    const before = yield* Effect.exit(heard(receipt))
    // (a restart: a new provider over the same store and message storage)
    yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); yield* build()
    const after = yield* Effect.exit(heard(receipt))
    assert.equal(st.refused, 1, `the control: the store refused ${refused}`)
    const show = (x: Exit.Exit<string, unknown>) => Exit.isSuccess(x) ? x.value : `no end: ${String(x.cause).slice(0, 80)}`
    assert.equal(show(before), "[1,2]", "the receipt's elements, before the restart")
    assert.equal(show(after), "[1,2]", "the receipt's elements, after the restart")
  })
  yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))))
})

const quiet = <X, Er>(body: Effect.Effect<X, Er>): Effect.Effect<X, Er> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
await Effect.runPromise(Effect.gen(function* () {
  for (const refused of ["an element's record", "the record's head after an element", "the record's head after the end"] as const)
    yield* check(`ADV114-C1 a submitted invocation whose record's write (${refused}) the store refused once still gives its receipt every element and its end, before and after a restart`, quiet(scenario(refused)) as Effect.Effect<void, unknown, never>)
}))
process.exit(failed ? 1 : 0)
