/**
 * Adversarial regressions, pass 38, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial38.ts): each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { Actor, Harness, Invocation, Model, ShemProvider } from "shem"
import * as Ch from "effect/Channel"
import * as LanguageModel from "effect/ai/LanguageModel"
import { Stream } from "effect"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const kind = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"
const diskOf = () => {
  const saved = new Map<string, string>()
  let clients: string | undefined
  return {
    saved,
    layer: Layer.succeed(ShemProvider.Store, {
      save: (id: string, snap: string) => Effect.sync(() => { saved.set(id, snap) }), load: (id: string) => saved.get(id), ids: () => [...saved.keys()],
      swap: (k: string, e: string | undefined, n: string | undefined) => Effect.sync(() => { if (saved.get(k) !== e) return false; if (n === undefined) saved.delete(k); else saved.set(k, n); return true }),
      saveClients: (json: string) => Effect.sync(() => { clients = json }), loadClients: () => clients
    })
  }
}

// ---------------------------------------------------------------- ADV38-1
const C1 = Actor.define("c381", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const c1 = Actor.implement(C1)({ state: Schema.Number, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { n } }) => ({ state: n }) } })
const adv381 = check("ADV38-1 Cluster: a creation through a provider whose scope has ended writes nothing to the store (a later provider does not accept that id), as on memory/SQLite (decision 219)", Effect.gen(function* () {
  const disk = diskOf()
  const boot = () => ShemProvider.host(c1).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(disk.layer))
  const p = yield* (Effect.service(ShemProvider.ShemProvider).pipe(Effect.provide(boot())) as Effect.Effect<ShemProvider.Provider>)
  // (since pass 124 a creation whose `init` is not handed over, as through a stopped provider, is interrupted: no id is
  // given, and nothing is written)
  const started = yield* Effect.exit(p.start("c381", { create: { n: 7 } }))
  if (Exit.isFailure(started)) {
    assert.ok(Exit.hasInterrupts(started), `a creation through a stopped provider ends interrupted (it ended ${String(started.cause)})`)
    assert.deepEqual([...disk.saved.keys()].filter((k) => k.includes("create:")), [])
    return
  }
  const id = started.value
  yield* Effect.sleep("200 millis")
  const after = yield* (Effect.gen(function* () {
    return kind(yield* Effect.exit(Effect.timeout(Actor.fromId(C1)(id as Actor.Id<"c381">).get(), "2 seconds")))
  }).pipe(Effect.provide(boot())) as Effect.Effect<unknown>)
  assert.deepEqual({ stored: [...disk.saved.keys()].filter((k) => k.includes(id.key)), after }, { stored: [], after: "died" })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv381
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
