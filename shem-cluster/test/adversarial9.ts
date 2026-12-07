/**
 * Adversarial regressions, pass 9, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial9.ts): each check is a bug an adversarial read
 * found (it failed before its fix; decision 191). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import * as Ch from "effect/Channel"
import { Actor, Child, Fn, Harness, Http, Mcp, Model, ShemProvider, Timer } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV9-1
// Decision 190 respells a request's actor key canonically in host.ts
// `addressOf`, with `canonicalKey`: the key's JSON with its object keys
// sorted, without the definition. Every way in from outside (`Actor.attach`,
// `Http.handler`, Cloudflare's Worker, Golem's `prepare`) respells with
// `canonicalId`: the key decoded and re-encoded through the constructor's
// Schema. The two disagree whenever the Schema's encoding is not the JSON as
// written: a `Date` spelled "2026-01-01" (encoded "2026-01-01T00:00:00.000Z"),
// a field the Struct does not declare (dropped). The same constructor
// argument then names two actors: one reached from outside, another reached
// through an id passed in an argument.
const Day1 = Actor.define("day91", { make: { day: Schema.Date }, methods: { add: {}, value: { result: Schema.Number } } })
const day1 = Actor.implement(Day1)({
  state: Schema.Number, init: () => 0,
  methods: {
    add: ({ state, succeed }) => ({ state: state + 1, do: [succeed()] }),
    value: ({ state, succeed }) => [succeed(state)]
  }
})
const Fwd1 = Actor.define("fwd91", { methods: { poke: { argument: { target: Actor.idSchema(Day1) } } } })
const fwd1 = Actor.implement(Fwd1)({
  methods: {
    poke: Child.invocation(Fwd1.methods.poke, {
      state: Schema.Struct({ target: Actor.idSchema(Day1) }), init: (a: { target: unknown }) => a,
      children: { add: Child.one(Day1.methods.add) },
      on: {
        start: ({ state, client }: any) => [client(state.target).add()],
        done: { add: ({ succeed }: any) => [succeed()] }
      }
    } as never)
  }
} as never)
const adv91 = (label: string, env: Layer.Layer<any, any, never>) => check(`ADV9-1 (${label}) an id passed in an argument reaches the actor that Actor.attach and Http reach with that key`, Effect.gen(function* () {
  // the same constructor argument, { day: 2026-01-01 }, as a person (or a URL) spells it
  const target = { actor: "day91", key: `upsert:{"day":"2026-01-01"}` }
  const fwd = yield* Actor.client(Fwd1)()
  yield* (fwd as any).poke({ target })
  // the same key, from outside
  const c = yield* Actor.attach(Day1)(target as never)
  const v = yield* c.value()
  assert.equal(v, 1, `the actor Actor.attach reaches for ${target.key} holds ${v}: the poke's add went to another actor`)
}).pipe(Effect.provide(env)) as never)
const memEnv1 = ShemProvider.host(day1, fwd1 as never).pipe(Layer.provideMerge(ShemProvider.memory))
const clusterEnv1 = ShemProvider.host(day1, fwd1 as never).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))


// ---------------------------------------------------------------- ADV9-2
// Decision 190 stops a sleep of `Infinity` from being scheduled; any other
// sleep is scheduled at `now + millis`. A finite sleep past the end of
// JavaScript dates (`Number.MAX_SAFE_INTEGER` millis, a natural "for ever")
// is fine on memory (a stored number; the wait loop steps by MAX_WAIT), but
// Cluster's transport makes it a `DateTime` (`DateTime.makeUnsafe(at)`,
// ClusterProvider.ts `schedule`), which throws "Invalid date" from inside
// host.ts `begin`, in the middle of `step`: the requests opened after the
// sleep in that turn are never opened or sent, and the wire's snapshot is
// never saved. Here the invocation's other request (a ping) never goes out,
// so `go` never answers.
const Pong2 = Actor.define("pong92", { methods: { ping: { result: Schema.String } } })
const pong2 = Actor.implement(Pong2)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })
const Sleeper2 = Actor.define("sleeper92", { methods: { go: { result: Schema.String } } })
const pongId2 = Actor.upsert(Pong2)()
const sleeper2 = Actor.implement(Sleeper2)({
  methods: {
    go: Child.invocation(Sleeper2.methods.go, {
      children: { t: Child.one(Timer.Sleep), p: Child.one(Pong2.methods.ping) },
      on: {
        start: ({ client }: any) => [client(Timer.Sleep)({ millis: Number.MAX_SAFE_INTEGER }), client(pongId2).ping()],
        done: { p: ({ input, succeed }: any) => [succeed(input.ok ? input.result : "not ok")] }
      }
    } as never)
  }
} as never)
const adv92 = (label: string, env: Layer.Layer<any, any, never>) => check(`ADV9-2 (${label}) a sleep longer than a date can hold does not stop its turn's other requests`, Effect.gen(function* () {
  const s = yield* Actor.client(Sleeper2)()
  const r = yield* Effect.exit(Effect.timeout((s as any).go(), "2 seconds"))
  assert.ok(Exit.isSuccess(r) && r.value === "pong", `go answered ${String(r)}`)
}).pipe(Effect.provide(env)) as never)
const memEnv2 = ShemProvider.host(sleeper2 as never, pong2).pipe(Layer.provideMerge(ShemProvider.memory))
const clusterEnv2 = ShemProvider.host(sleeper2 as never, pong2).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))

Effect.runPromise(Effect.gen(function* () {
  yield* adv91("cluster", clusterEnv1 as never)
  yield* adv92("cluster", clusterEnv2 as never)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
