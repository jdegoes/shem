/**
 * Adversarial regressions, pass 37: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, ShemProvider } from "../src/shem/index.js"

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
      saveClients: (json: string) => Effect.sync(() => { clients = json }), loadClients: () => clients
    })
  }
}

// ---------------------------------------------------------------- ADV37-1
let inits1 = 0
const C1 = Actor.define("c371", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const c1 = Actor.implement(C1)({ state: Schema.Number, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument }) => { inits1++; return { state: argument.n } } } })
const adv371 = check("ADV37-1 persistent: a creation through a provider whose scope has ended writes nothing to the store (a later provider does not bring that actor to life)", Effect.gen(function* () {
  const disk = diskOf()
  const boot = () => ShemProvider.host(c1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(disk.layer))
  // process 1: its provider kept past its scope (as a client kept past its Layer is)
  const p = yield* (Effect.service(ShemProvider.ShemProvider).pipe(Effect.provide(boot())) as Effect.Effect<ShemProvider.Provider>)
  const id = yield* p.start("c371", { create: { n: 7 } })
  // process 2, over the same store
  inits1 = 0
  const after = yield* (Effect.gen(function* () {
    const resumedInits = inits1
    const fromId = kind(yield* Effect.exit(Effect.timeout(Actor.fromId(C1)(id as Actor.Id<"c371">).get(), "2 seconds")))
    return { resumedInits, fromId }
  }).pipe(Effect.provide(boot())) as Effect.Effect<unknown>)
  assert.deepEqual({ stored: [...disk.saved.keys()].filter((k) => k.includes(id.key)), after }, { stored: [], after: { resumedInits: 0, fromId: "died" } })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv371
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
