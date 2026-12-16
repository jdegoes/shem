/**
 * Adversarial regressions, pass 108, on Effect Cluster: each check is a bug found by the store-refusal property
 * (test/properties-limits.ts, the Cluster half of code/shem/test/properties/limits.ts's stores) and fails before its
 * fix. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, ShemProvider, Timer, Call, Method } from "shem"
import { Schema } from "effect"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV108-C1
// A timer is lost when Shem's store refuses the actor's snapshot as its timer fires. shem-cluster.ts `fireOnce` saved
// the timer's `~fired/` mark (`store.save(mark, "1")`) before delivering its wire (`deliver`); the store refusing the
// actor's snapshot fails the delivery (the turn is not applied, and the cluster delivers the message again), but the
// mark stays, and every later copy of the timer (the retried on-time `Fire`, the persisted `DeliverLater`) finds it
// and is dropped: the sleep never ends, and the invocation waiting on it never answers. Found by properties-limits.ts
// ("a timer's turn", refused once and until the restart).
const Nap = Actor.define("adv108cnap", { methods: { nap: { result: Schema.String } } })
const nap = Actor.implement(Nap)({
  methods: { nap: Method.implement(Nap.methods.nap)({ calls: { z: Call.one(Timer.Sleep) }, on: { start: ({ request }: any) => [request.z({ millis: 300 })], response: { z: ({ succeed }: any) => [succeed("woke")] } } } as never) } as never
})
const c1 = Effect.gen(function* () {
  const m = new Map<string, string>()
  let full = false, hits = 0
  const store = {
    save: (id: string, s: string) => Effect.sync(() => { if (full && id.startsWith("adv108cnap/")) { hits++; full = false; throw new Error("the store is full") } m.set(id, s) }),
    load: (id: string) => m.get(id), remove: (id: string) => Effect.sync(() => { m.delete(id) }), ids: () => [...m.keys()], swap: (k: string, e: string | undefined, n: string | undefined) => Effect.sync(() => { if (m.get(k) !== e) return false; if (n === undefined) m.delete(k); else m.set(k, n); return true }), saveClients: () => Effect.void, loadClients: () => undefined
  }
  const env = ShemProvider.host(nap).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(Logger.layer([])))
  const r: Exit.Exit<string, unknown> = yield* (Effect.scoped(Effect.provide(Effect.gen(function* () {
    const a = Actor.client(Nap)()
    // (the refusal armed while the sleep runs: the turn its end makes is the one refused, once)
    setTimeout(() => { full = true }, 150)
    return yield* Effect.exit(Effect.timeout((a as any).nap() as Effect.Effect<string>, "5 seconds"))
  }), env)) as unknown as Effect.Effect<Exit.Exit<string, unknown>>)
  assert.equal(hits, 1, "the control: the store refused the snapshot of the timer's turn")
  assert.ok(Exit.isSuccess(r) && r.value === "woke", `the sleep whose end's turn the store refused (once) never ended: ${Exit.isSuccess(r) ? r.value : String(r.cause).slice(0, 120)}`)
}) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV108-C1 Effect Cluster: a timer whose turn Shem's store refused is applied when the store has room, not dropped by its fired mark", c1)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
