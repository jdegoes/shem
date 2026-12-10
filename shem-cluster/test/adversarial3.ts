/**
 * Adversarial regressions, pass 3, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial3.ts): each check is a bug an adversarial read
 * found (it failed before its fix; decision 185). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { Actor, Fn, Harness, Http, Idempotency, Model, ShemProvider, Workspace } from "shem"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})
void Schema

// ---------------------------------------------------------------- ADV3-3
// An id that names no actor (neither an argument key nor a created one) fails
// on the memory provider; on Effect Cluster the entity starts an actor at
// that key with no constructor argument, so the call succeeds.
const onCluster = <A, E, R>(l: Layer.Layer<A, E, R>) => l.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))
const Plain = Actor.define("plain3", { methods: { get: { result: Schema.Number } } })
const plain = Actor.implement(Plain)({ state: Schema.Number, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 7 }) } })
const ghost = Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Actor.fromId(Plain)({ actor: "plain3", key: "bogus" }).get(), "1 second"))
  return exit
})
const adv33 = check("ADV3-3 Cluster: an id that names no actor fails, as on memory", Effect.gen(function* () {
  const onMemory = yield* (ghost.pipe(Effect.provide(ShemProvider.host(plain).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Exit.Exit<number, unknown>>)
  assert.ok(Exit.isFailure(onMemory), `memory: ${String(onMemory)}`)
  const onC = yield* (ghost.pipe(Effect.provide(onCluster(ShemProvider.host(plain)))) as Effect.Effect<Exit.Exit<number, unknown>>)
  assert.ok(Exit.isFailure(onC), `Cluster: ${String(onC)}`)
}))

// ---------------------------------------------------------------- ADV3-4
// An actor for an argument whose `on.start` throws: on memory it does not exist and its
// call fails; on Cluster the throw escapes the entity's
// handler and the caller waits for ever.
const Frag = Actor.define("frag4", { make: { start: Schema.Number }, methods: { get: { result: Schema.Number } } })
const frag = Actor.implement(Frag)({
  state: Schema.Number,
  methods: { get: ({ succeed }) => [succeed(1)] },
  on: { start: ({ argument: { start } }) => { if (start < 0) throw new Error("negative start"); return { state: start } } }
})
const fragCall = Effect.exit(Effect.timeout(Actor.client(Frag)({ start: -1 }).get(), "1 second"))
const adv34 = check("ADV3-4 Cluster: a call to an actor whose on.start throws fails, as on memory", Effect.gen(function* () {
  const onMemory = yield* (fragCall.pipe(Effect.provide(ShemProvider.host(frag).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Exit.Exit<number, unknown>>)
  assert.ok(Exit.isFailure(onMemory) && !String(onMemory).includes("Timeout"), `memory: ${String(onMemory)}`)
  const onC = yield* (fragCall.pipe(Effect.provide(onCluster(ShemProvider.host(frag)))) as Effect.Effect<Exit.Exit<number, unknown>>)
  assert.ok(Exit.isFailure(onC) && !String(onC).includes("Timeout"), `Cluster: ${String(onC).slice(0, 300)}`)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv33
  yield* adv34
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
