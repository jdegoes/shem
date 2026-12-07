/**
 * Adversarial regressions, pass 36: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Child, Http, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const kind = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"

// ---------------------------------------------------------------- ADV36-1
const Thr1 = Actor.define("thr361", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const thr1 = Actor.implement(Thr1)({ state: Schema.Number, init: (): number => { throw new Error("no") }, methods: { get: ({ state, succeed }) => [succeed(state)] } })
const Maker1 = Actor.define("maker361", { methods: { make: { result: Schema.String } } })
const maker1 = Actor.implement(Maker1)({
  methods: {
    make: Child.invocation(Maker1.methods.make, {
      children: { c: Child.one(Actor.create(Thr1)) },
      on: {
        start: ({ call }) => [call("c", { n: 1 })],
        done: { c: ({ input, succeed }) => [succeed(input.ok ? input.result.key : "not created")] }
      }
    })
  }
})
const prog1 = Effect.gen(function* () {
  const m = yield* Actor.client(Maker1)()
  const key = yield* m.make()
  const id = { actor: "thr361", key } as Actor.Id<"thr361">
  const attached = kind(yield* Effect.exit(Effect.timeout(Effect.flatMap(Actor.attach(Thr1)(id), (a) => a.get()), "2 seconds")))
  const handle = yield* (Http.handler(Thr1) as unknown as Effect.Effect<Http.Handler>)
  const http = yield* Effect.promise(() => handle(new Request(`http://shem/thr361/${encodeURIComponent(key)}/get`, { method: "POST" })).then((r) => r.status))
  return { attached, http }
})
const adv361 = check("ADV36-1 Cluster: an actor-created actor that cannot start is answered interrupted when attached by its id (409), as on memory, not a die or a 404 (memory half; the Cluster half is in code/shem-cluster)", Effect.gen(function* () {
  const onMemory = yield* (prog1.pipe(Effect.provide(ShemProvider.host(thr1, maker1).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  assert.deepEqual({ onMemory }, { onMemory: { attached: "interrupted", http: 409 } })
}) as never)

// ---------------------------------------------------------------- ADV36-2
const attachStatus = (key: string) => Effect.gen(function* () {
  const id = { actor: "thr361", key } as Actor.Id<"thr361">
  const attached = kind(yield* Effect.exit(Effect.timeout(Effect.flatMap(Actor.attach(Thr1)(id), (a) => a.get()), "2 seconds")))
  const handle = yield* (Http.handler(Thr1) as unknown as Effect.Effect<Http.Handler>)
  const http = yield* Effect.promise(() => handle(new Request(`http://shem/thr361/${encodeURIComponent(key)}/get`, { method: "POST" })).then((r) => r.status))
  return { attached, http }
})
const adv362 = check("ADV36-2 SQLite/persistent: a client-created actor that cannot start is still answered interrupted (409) when attached after a restart, as before it and as an actor-created one is, not a die or a 404", Effect.gen(function* () {
  const saved = new Map<string, string>()
  let clients: string | undefined
  const disk = Layer.succeed(ShemProvider.Store, {
    save: (id: string, snap: string) => { saved.set(id, snap) }, load: (id: string) => saved.get(id), ids: () => [...saved.keys()],
    saveClients: (json: string) => { clients = json }, loadClients: () => clients
  })
  const boot = () => ShemProvider.host(thr1, maker1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(disk))
  // process 1: a client creates one, an actor creates another
  const keys = yield* (Effect.gen(function* () {
    const c = yield* Actor.create(Thr1)({ n: 1 })
    const byClient = Actor.idOf(c).key
    const byActor = yield* (yield* Actor.client(Maker1)()).make()
    return { byClient, byActor, before: yield* attachStatus(byClient) }
  }).pipe(Effect.provide(boot())) as Effect.Effect<{ byClient: string; byActor: string; before: unknown }>)
  // process 2, over the same store
  const after = yield* (Effect.gen(function* () {
    return { byClient: yield* attachStatus(keys.byClient), byActor: yield* attachStatus(keys.byActor) }
  }).pipe(Effect.provide(boot())) as Effect.Effect<unknown>)
  const want = { attached: "interrupted", http: 409 }
  assert.deepEqual({ before: keys.before, after }, { before: want, after: { byClient: want, byActor: want } })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv361
  yield* adv362
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
