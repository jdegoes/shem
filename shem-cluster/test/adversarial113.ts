/**
 * Adversarial checks, pass 113, on Effect Cluster: core's pass-113 bug (an element sent after its sender reloaded,
 * once the receiver held the earlier ones, numbered 0 again and dropped) tried on Cluster, whose dedupe is by message
 * id. Each direction, with another turn of the sender before a runner death or a refused turn, must still be heard.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Child, ShemProvider, Timer } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const LATER = 1500 // well past the poke that arms the refusal, so the sender's timer turn is always the refused one
const E = Actor.define("adv113ce", { methods: { watch: { yields: Schema.Number }, poke: { result: Schema.Number } } })
const e = Actor.implement(E)({
  methods: {
    watch: Child.invocation(E.methods.watch, {
      children: { t: Child.one(Timer.Sleep) },
      on: { start: ({ call, emit }) => [emit(1), call("t", { millis: LATER })], done: { t: ({ emit, succeed }) => [emit(2), succeed()] } }
    }),
    poke: ({ succeed }) => [succeed(0)]
  }
})
const R = Actor.define("adv113cr", { methods: { go: { result: Schema.Number }, result: { result: Schema.Number } } })
const r = Actor.implement(R)({
  state: Schema.Number, init: () => -1,
  methods: {
    go: Child.invocation(R.methods.go, {
      state: Schema.Number, init: () => 0,
      children: { s: Child.one(E.methods.watch) },
      on: {
        start: ({ call }) => [call("s", undefined, Actor.upsert(E)())],
        yielded: { s: ({ state, input }) => ({ state: state + input.value }) },
        done: { s: ({ state, input, succeed }) => input.ok ? [succeed(state)] : [] }
      }
    }),
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { served: { go: ({ input }) => ({ state: input.ok ? input.result : 0 }) } }
})
const K = Actor.define("adv113ck", { methods: { sum: { receives: Schema.Number, result: Schema.Number } } })
const k = Actor.implement(K)({
  methods: {
    sum: Child.invocation(K.methods.sum, {
      state: Schema.Number, init: () => 0,
      on: { received: ({ state, input, succeed }) => input.value === 0 ? [succeed(state)] : { state: state + input.value } }
    })
  }
})
const P = Actor.define("adv113cp", { methods: { go: { result: Schema.Number }, poke: { result: Schema.Number }, result: { result: Schema.Number } } })
const p = Actor.implement(P)({
  state: Schema.Number, init: () => -1,
  methods: {
    go: Child.invocation(P.methods.go, {
      children: { s: Child.one(K.methods.sum), t: Child.one(Timer.Sleep), u: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("s", undefined, Actor.upsert(K)()), call("t", { millis: 20 })],
        done: {
          t: ({ children, send, call }) => [...(children.s ? [send(children.s, 1)] : []), call("u", { millis: LATER })],
          u: ({ children, send }) => children.s ? [send(children.s, 2), send(children.s, 0)] : [],
          s: ({ input, succeed }) => input.ok ? [succeed(input.result)] : []
        }
      }
    }),
    poke: ({ succeed }) => [succeed(0)],
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { served: { go: ({ input }) => ({ state: input.ok ? input.result : 0 }) } }
})

type StoreSvc = ShemProvider.Store["Service"]
const scenario = (direction: "emit" | "send", reload: "runner death" | "refused turn") => Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, storeScope)
  const inner = Context.get(base as any, ShemProvider.Store as any) as StoreSvc
  const sender = direction === "emit" ? "adv113ce/" : "adv113cp/"
  const st = { refuseNext: false, refused: 0 }
  const store: StoreSvc = { ...inner, save: (key, v) => { if (st.refuseNext && key.startsWith(sender)) { st.refuseNext = false; st.refused++; throw new Error("the store is busy") } inner.save(key, v) } }
  const storage = Context.add(base as Context.Context<any>, ShemProvider.Store as any, store)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const hosted = (ShemProvider.host as any)(e, r, k, p) as Layer.Layer<never, never, any>
  let scope = yield* Scope.make()
  let ctx: Context.Context<never> = Context.empty() as never
  const build = () => Effect.tap(Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(storage)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope), (x) => Effect.sync(() => { ctx = x }))
  yield* build()
  const inCtx = <X>(eff: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(eff, ctx)) as Effect.Effect<X, unknown>
  const body = Effect.gen(function* () {
    if (direction === "emit") yield* inCtx(Effect.flatMap(Actor.client(R)(), (c) => c.go.trigger()))
    else yield* inCtx(Effect.flatMap(Actor.client(P)(), (c) => c.go.trigger()))
    yield* Effect.sleep(200)
    yield* inCtx(direction === "emit" ? Effect.flatMap(Actor.client(E)(), (c) => c.poke()) : Effect.flatMap(Actor.client(P)(), (c) => c.poke()))
    if (reload === "runner death") { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); yield* build() }
    else st.refuseNext = true
    yield* Effect.sleep(LATER + 300)
    let v = -1
    for (let t = 0; t < 6000 && v === -1; t += 100) {
      v = yield* inCtx(direction === "emit" ? Effect.flatMap(Actor.client(R)(), (c) => c.result()) : Effect.flatMap(Actor.client(P)(), (c) => c.result()))
      if (v === -1) yield* Effect.sleep(100)
    }
    if (reload === "refused turn") assert.equal(st.refused, 1, "the control: the store refused the sender's turn")
    assert.equal(v, 3, "the receiver's sum of the elements sent (1 and 2)")
  })
  yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void))))
})

const quiet = <X, Er>(body: Effect.Effect<X, Er>): Effect.Effect<X, Er> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
await Effect.runPromise(Effect.gen(function* () {
  for (const direction of ["emit", "send"] as const) for (const reload of ["runner death", "refused turn"] as const)
    yield* check(`ADV113-C ${direction === "emit" ? "an element a callee emits its actor caller" : "an element a caller sends its actor request"} after a ${reload}, once the receiver held the earlier ones and the sender had another turn, is heard`, quiet(scenario(direction, reload)) as Effect.Effect<void, unknown, never>)
}))
process.exit(failed ? 1 : 0)
