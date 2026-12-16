/**
 * Adversarial regressions, pass 107, on Effect Cluster: each check is a bug the restart-point shapes of the per-sender
 * order property (now the delivery property, test/properties-delivery.ts, after code/shem/test/properties/delivery.ts)
 * found, and fails before its fix. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV107-C1
// A timer is lost when the runner dies between acknowledging its persisted copy and applying its on-time send.
// shem-cluster.ts `dispatch` sends a timer twice: `DeliverLater` (persisted) and, on time, `Fire` (`Rpc.make("Fire")`,
// not persisted), marking the id in `firingHere` meanwhile; `fireLater` answers the persisted copy with nothing while
// the id is marked (`firingHere.has(payload.id) ? Effect.void : fireOnce(...)`), so the cluster stores its reply and
// never delivers it again. If the runner dies before the on-time `Fire` is applied and saved (its `~fired/` mark and
// the actor's snapshot), the next runner finds the persisted copy answered and the volatile `Fire` gone: the timer
// never fires, and the invocation waiting on it never ends. It shows after a restart, when the restored actor sends its
// outbox again (a timer already due: its persisted copy, delivered at once, is answered before the on-time send runs).
// Here: a 300 ms sleep set on a first runner, which stops cleanly before it is due; a second runner restores the
// actor and dies at its first `~fired/` write (the on-time send being applied: that write, and every store and
// message-storage write after it, never happen); a third recovers over the same storage. (Decision 293 removed
// `firingHere`, which existed only to order timers: the persisted copy is now applied through `fireOnce` like the
// on-time send, so this durability check still holds.)
const Waiter = Actor.define("adv107cwaiter", { make: { r: Schema.String }, methods: { go: {}, log: { result: Schema.Array(Schema.String) } } })
const waiter = Actor.implement(Waiter)({
  state: Schema.Array(Schema.String), methods: {
    go: Method.implement(Waiter.methods.go)({
      calls: { t: Call.many(Timer.Sleep) },
      state: Schema.Number, on: { start: ({ request }: any) => ({ state: 0, do: [request.t({ millis: 20 }), request.t({ millis: 20 })] }), response: { t: ({ state, succeed }: any) => state === 1 ? { state: 2, do: [succeed()] } : { state: state + 1 } } }
    } as never),
    log: ({ state, succeed }: any) => [succeed(state)]
  } as never,
  on: { start: () => ({ state: [] }), ended: { go: ({ state, outcome }: any) => ({ state: [...state, Exit.isSuccess(outcome) ? "the timer fired" : "interrupted"] }) } } as never
} as never)
const advC1 = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  // (a death: from it until the next runner is built, nothing reaches either storage; the message storage is frozen at
  // the object itself, as a runner reaches it through what it was built with, a reply included)
  const gate = { frozen: false, dieAtWrite: 0, writes: 0, dieAfterSnapshot: false }
  for (const k of Object.keys(messages)) { const f = messages[k]; if (typeof f === "function" && k !== "withTransaction") messages[k] = (...a: Array<any>) => { if (process.env.ADV_TRACE && /save/.test(k)) process.stderr.write(`# ${gate.frozen ? "frozen " : ""}${k} ${JSON.stringify(a[0], (_k, v) => typeof v === "bigint" ? String(v) : v).replace(/"~effect[^"]*":"[^"]*",?/g, "").slice(0, 200)}\n`); return gate.frozen ? Effect.never : f.apply(messages, a) } }
  const dying: ShemProvider.Store["Service"] = {
    ...store,
    save: (id, v) => Effect.suspend(() => { if (process.env.ADV_TRACE) process.stderr.write(`# store ${gate.frozen ? "frozen " : ""}${id.slice(0, 60)}\n`); if (gate.dieAtWrite > 0 && ++gate.writes >= gate.dieAtWrite) gate.frozen = true; return Effect.tap(gate.frozen ? Effect.void : store.save(id, v), () => Effect.sync(() => { if (gate.dieAfterSnapshot && id.startsWith("adv107cwaiter/")) gate.frozen = true })) }),
    ...(store.remove ? { remove: (id: string) => Effect.suspend(() => gate.frozen ? Effect.void : store.remove!(id)) } : {}),
    ...(store.swap ? { swap: (id: string, e: string | undefined, n: string | undefined) => Effect.suspend(() => gate.frozen ? Effect.succeed(true) : store.swap!(id, e, n)) } : {})
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope((ShemProvider.host as any)(waiter).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(Context.add(base as any, ShemProvider.Store as any, dying as never) as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  // (a dead runner's close never finishes, its storage frozen: given up after a while on purpose, as a process that
  // died never stops; the next runner starts over the same storage)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.ignore(Effect.timeout(Fiber.await(f), "3 seconds")))
  // the first runner sets the timer and dies once the actor's snapshot holding it is saved (its persisted copy never
  // saved, its outbox kept in the snapshot)
  gate.dieAfterSnapshot = true
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  yield* inCtx(Actor.client(Waiter)({ r: "x" }).go.submit())
  for (let t = 0; t < 3000 && !gate.frozen; t += 5) yield* Effect.sleep(5)
  assert.ok(gate.frozen, "the control: the first runner died after the actor's snapshot")
  yield* closeDetached(scope)
  yield* Effect.sleep("100 millis")
  // the second restores the actor, sends its outbox again (the timer already due), and dies applying the on-time send
  // (its third store write and all after it never happen; a caller polls it meanwhile, as a caller would)
  gate.dieAfterSnapshot = false; gate.frozen = false; gate.dieAtWrite = 3; gate.writes = 0
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  for (let t = 0; t < 5000 && !gate.frozen; t += 10) {
    yield* Effect.forkDetach(inCtx(Actor.client(Waiter)({ r: "x" }).log()))
    yield* Effect.sleep(10)
  }
  assert.ok(gate.frozen, "the control: the second runner died")
  yield* closeDetached(scope)
  // the third recovers
  gate.dieAtWrite = 0; gate.frozen = false
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  let log: ReadonlyArray<string> = []
  for (let t = 0; t < 4000 && log.length === 0; t += 100) {
    yield* Effect.sleep(100)
    log = yield* Effect.map(Effect.exit(Effect.timeout(inCtx(Actor.client(Waiter)({ r: "x" }).log()), "2 seconds")), (x) => Exit.isSuccess(x) ? x.value as ReadonlyArray<string> : [])
  }
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.deepEqual(log, ["the timer fired"], "a timer whose persisted copy was answered while its on-time send was still to be applied never fired after the runner died")
}) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV107-C1 a timer survives a runner dying between its persisted copy's answer and its on-time send's application", advC1)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
