/**
 * Adversarial regressions, pass 109, on Effect Cluster: each check is a bug found by the bookkeeping property
 * (test/properties-bookkeeping.ts, the Cluster half of code/shem/test/properties/bookkeeping.ts's real-provider pass)
 * and fails before its fix. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Layer, Logger, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, Child, ShemProvider, Timer } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const mapStore = () => {
  const m = new Map<string, string>()
  return { m, store: { save: (id: string, s: string) => { m.set(id, s) }, load: (id: string) => m.get(id), remove: (id: string) => { m.delete(id) }, ids: () => [...m.keys()], saveClients: () => {}, loadClients: () => undefined } }
}
type Internals = { readonly tails: Map<unknown, unknown>; readonly fibers: Set<unknown> }
const internalsOf = (ctx: Context.Context<any>) => (Context.get(ctx, ShemProvider.ShemProvider as any) as unknown as Record<symbol, Internals | undefined>)[Symbol.for("shem/internal/system")]

// a sleeper: `nap` sleeps `millis`, then answers; `race` sleeps for ever and is interrupted by a short sleep
const Nap = Actor.define("adv109cnap", { methods: { nap: { argument: { millis: Schema.Number }, result: Schema.String }, race: { result: Schema.String } } })
const nap = Actor.implement(Nap)({
  methods: {
    nap: Child.invocation(Nap.methods.nap, { state: Schema.Number, init: (a: any) => a.millis, children: { z: Child.one(Timer.Sleep) }, on: { start: ({ state, call }: any) => [call("z", { millis: state })], done: { z: ({ succeed }: any) => [succeed("woke")] } } } as never),
    race: Child.invocation(Nap.methods.race, {
      children: { long: Child.one(Timer.Sleep), short: Child.one(Timer.Sleep) },
      on: { start: ({ call }: any) => [call("long", { millis: 1e9 }), call("short", { millis: 5 })], done: { short: ({ children, interrupt, succeed }: any) => [...(children.long ? [interrupt(children.long)] : []), succeed("short won")], long: () => undefined } }
    } as never)
  } as never
})
const run = <X>(body: (ctx: Context.Context<any>) => Effect.Effect<X, unknown, any>) => Effect.gen(function* () {
  const { m, store } = mapStore()
  const env = ShemProvider.host(nap).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(Logger.layer([])))
  const x = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env as Layer.Layer<any>)
    return yield* Effect.provide(body(ctx), ctx)
  }))
  return { x, m }
})

// ---------------------------------------------------------------- ADV109-C1
// Every timer left a mark in the store for good. shem-cluster.ts `fireOnce` saved `~fired/<actor>/<key>/<timer id>`
// once a timer's first copy (its on-time `Fire`, or its persisted `DeliverLater`) was applied, so that the other copy
// was dropped, and never removed it: one key per timer, for ever (decision 292 left it open). Now the mark is kept in
// the actor's snapshot until the other copy comes (an on-time copy can come at most once, and is dropped once more
// than a minute late, so a mark waiting for one is bounded too). Found by properties-bookkeeping.ts (every sleep).
const c1 = Effect.gen(function* () {
  const { x, m } = yield* run(() => Effect.gen(function* () {
    const a = (yield* Actor.client(Nap)()) as any
    const answers: Array<string> = []
    for (let i = 0; i < 4; i++) answers.push(yield* (a.nap({ millis: 5 }) as Effect.Effect<string>))
    // (both copies of each timer come: the persisted one at the cluster's poll)
    yield* Effect.sleep(1500)
    return answers
  }))
  assert.deepEqual(x, ["woke", "woke", "woke", "woke"])
  assert.deepEqual([...m.keys()].filter((k) => k.startsWith("~fired/")), [], "the store keeps a mark per timer")
  const snap = JSON.parse(m.get("adv109cnap/upsert:") ?? "{}") as { fired?: ReadonlyArray<unknown> }
  assert.ok((snap.fired ?? []).length === 0, `the actor's snapshot keeps marks of timers both of whose copies came: ${JSON.stringify(snap.fired)}`)
})

// ---------------------------------------------------------------- ADV109-C2
// A send that ended before `ordered` (shem-cluster.ts) had stored its fiber stayed in `tails` for good: the fiber's
// finalizer removed it only if it was the destination's latest (`tails.get(to) === holder.fiber`), but ran before
// `holder.fiber` was assigned, so the entry set after it was never removed (one per destination, for ever). Found by
// properties-bookkeeping.ts (`tails` holds entries once quiet).
const c2 = Effect.gen(function* () {
  const { x } = yield* run((ctx) => Effect.gen(function* () {
    const a = (yield* Actor.client(Nap)()) as any
    for (let i = 0; i < 3; i++) yield* (a.nap({ millis: 1 }) as Effect.Effect<string>)
    yield* Effect.sleep(500)
    return internalsOf(ctx)?.tails.size
  }))
  assert.equal(x, 0, "the provider's per-destination chain keeps sends that went")
})

// ---------------------------------------------------------------- ADV109-C3
// An interrupted sleep's on-time send stayed in memory until its time (a fiber sleeping for a 1e9 ms sleep, about 11
// days): the Cluster transport had no `Transport.cancel`, which the host calls when a sleep is interrupted (decision
// 292 gave it to memory and SQLite). Found by properties-bookkeeping.ts (the caller interrupts a sleep).
const c3 = Effect.gen(function* () {
  const { x } = yield* run((ctx) => Effect.gen(function* () {
    const a = (yield* Actor.client(Nap)()) as any
    const won = yield* (a.race() as Effect.Effect<string>)
    yield* Effect.sleep(300)
    return { won, waiting: internalsOf(ctx)?.fibers.size }
  }))
  assert.deepEqual(x, { won: "short won", waiting: 0 }, "an interrupted sleep's on-time send still waits (a fiber of the provider)")
})

// ---------------------------------------------------------------- ADV109-C4
// Cluster's `serve` (src/shem-cluster.ts) checked only its options' keys: any `sqlite` value was taken, and any runner
// or http port (NaN, -1, 0, Infinity), found only when the runner listened; a port or host of another type failed
// with "Schema validation failed", naming neither; a functions value that is no Layer, and actors that are no list,
// were taken or died with a TypeError naming no option. Found by code/shem/test/properties/options-sites.ts.
const refuses = (f: () => unknown, ...words: ReadonlyArray<string>) => {
  let m: string | undefined
  try { f() } catch (e) { m = e instanceof Error ? e.message : String(e) }
  assert.ok(m !== undefined, `taken, not refused (${words.join(", ")})`)
  for (const w of words) assert.ok(m.includes(w), `refused without naming ${w}: ${m}`)
}
const c4 = Effect.sync(() => {
  const ok = { actors: [nap], sqlite: "x.db", runner: { port: 34431 } }
  const serve = ShemCluster.serve as unknown as (o: unknown) => unknown
  for (const port of [Number.NaN, -1, 0, Infinity, 70000, 1.5, "80"]) {
    refuses(() => serve({ ...ok, runner: { port } }), "port")
    refuses(() => serve({ ...ok, http: { port } }), "http", "port")
  }
  for (const sqlite of [undefined, "", 3, null]) refuses(() => serve({ ...ok, sqlite }), "sqlite")
  refuses(() => serve({ ...ok, runner: { port: 34431, host: 3 } }), "host")
  refuses(() => serve({ ...ok, runner: { port: 34431, listenHost: "" } }), "listenHost")
  refuses(() => serve({ ...ok, http: { port: 8080, host: 3 } }), "host")
  refuses(() => serve({ ...ok, runner: 3 }), "runner")
  refuses(() => serve({ ...ok, functions: 3 }), "functions")
  refuses(() => serve({ ...ok, actors: nap }), "actors")
  refuses(() => serve({ ...ok, actors: [Nap] }), "actors")
  refuses(() => serve("x"), "options")
  serve(ok)
  serve({ ...ok, runner: { port: 34431, host: null }, functions: null, http: { port: 8080 } })
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV109-C1 a timer leaves no mark in the store once both its copies have come", c1 as never)
  yield* check("ADV109-C2 a send that went at once leaves no entry in the per-destination chain", c2 as never)
  yield* check("ADV109-C3 an interrupted sleep's on-time send stops", c3 as never)
  yield* check("ADV109-C4 serve refuses a bad sqlite, runner or http port or host, functions and actors, naming each", c4 as never)
})).then(() => process.exit(failed ? 1 : 0))
