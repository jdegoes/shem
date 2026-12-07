/**
 * Adversarial checks, pass 120, on Effect Cluster: an actor's request to a method of definition Q while its name is
 * hosted as another definition Q2 ("calls to other actors by id are not needs", so this compiles on every provider).
 * Pass 120 made TestRuntime decode what crosses through the receiving side's own Schemas, as the host does on memory
 * (an end that does not decode ends the request interrupted; an element that does not decode is dropped, either way).
 * Cluster runs the same host: this checks it answers as memory does. Prints `ok - <name>` or `not ok - <name>` per
 * check; any failure exits non-zero.
 */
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
const Q = Actor.define("adv120cq", { methods: {
  m: { result: Schema.Number },
  s: { yields: Schema.Number, result: Schema.Number },
  r: { receives: Schema.Number, result: Schema.Number }
} })
const Q2 = Actor.define("adv120cq", { methods: {
  m: { result: Schema.String },
  s: { yields: Schema.String, result: Schema.Number },
  r: { receives: Schema.String, result: Schema.Number }
} })
const q2 = Actor.implement(Q2)({
  methods: {
    m: ({ succeed }) => [succeed("not a number")],
    s: Child.invocation(Q2.methods.s, { on: { start: ({ emit, succeed }) => [emit("x"), succeed(1)] } }),
    r: Child.invocation(Q2.methods.r, {
      children: { t: Child.one(Timer.Sleep) },
      on: { start: ({ call }) => [call("t", { millis: 300 })], received: ({ succeed }) => [succeed(1)], done: { t: ({ succeed }) => [succeed(2)] } }
    })
  }
})
const A = Actor.define("adv120ca", { methods: { m: { result: Schema.String }, s: { result: Schema.String }, r: { result: Schema.String } } })
const outcome = (input: { readonly ok: boolean; readonly result?: unknown; readonly interrupted?: boolean }) =>
  input.ok ? `ok ${JSON.stringify(input.result)}` : input.interrupted ? "interrupted" : "failed"
const a = Actor.implement(A)({
  methods: {
    m: Child.invocation(A.methods.m, {
      children: { c: Child.one(Q.methods.m) },
      on: { start: ({ call }) => [call("c", undefined, Actor.upsert(Q)())], done: { c: ({ input, succeed }) => [succeed(outcome(input))] } }
    }),
    s: Child.invocation(A.methods.s, {
      state: Schema.Number, init: () => 0,
      children: { c: Child.one(Q.methods.s) },
      on: {
        start: ({ call }) => [call("c", undefined, Actor.upsert(Q)())],
        yielded: { c: ({ state }) => ({ state: state + 1 }) },
        done: { c: ({ state, input, succeed }) => [succeed(`${state} elements, ${outcome(input)}`)] }
      }
    }),
    r: Child.invocation(A.methods.r, {
      children: { c: Child.one(Child.request(Q.methods.r, { on: { start: ({ callee, send }) => [send(callee, 5)] } })) },
      on: { start: ({ call }) => [call("c", undefined, Actor.upsert(Q)())], done: { c: ({ input, succeed }) => [succeed(outcome(input))] } }
    })
  }
})
const EXPECTED = { m: "interrupted", s: "0 elements, ok 1", r: "ok 2" } as const

const run = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const env = ShemProvider.host(a, q2).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(Logger.layer([])))
  const ctx = (yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  const body = Effect.gen(function* () {
    const wrong: Array<string> = []
    for (const which of ["m", "s", "r"] as const) {
      const heard = yield* (Effect.provide(Effect.timeout(Effect.flatMap(Actor.client(A)(), (c) => c[which]()), "10 seconds"), ctx) as Effect.Effect<string, unknown>)
      if (heard !== EXPECTED[which]) wrong.push(`${which}: ${JSON.stringify(heard)}, not ${JSON.stringify(EXPECTED[which])}`)
    }
    if (wrong.length > 0) return yield* Effect.fail(wrong.join("\n"))
  })
  yield* Effect.ensuring(body, Scope.close(scope, Exit.void))
})

const quiet = <X, Er>(body: Effect.Effect<X, Er>): Effect.Effect<X, Er> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
await Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV120-C1 a request whose callee's name is hosted as another definition: an end or element that does not decode at the receiving side is treated as on memory", quiet(run) as Effect.Effect<void, unknown, never>, "120 seconds")
}))
process.exit(failed ? 1 : 0)
