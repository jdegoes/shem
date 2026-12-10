/**
 * Adversarial regressions, pass 49, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial49.ts): each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, Fn, ShemProvider, TestRuntime, Timer, Workspace, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "8 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const onCluster = (app: Layer.Layer<any, any, any>, store: Layer.Layer<any>) =>
  app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(store)) as Layer.Layer<any>
const onMemory = (app: Layer.Layer<any, any, any>, store: Layer.Layer<any>) =>
  app.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store)) as Layer.Layer<any>

// ---------------------------------------------------------------- ADV49-1
// "Effect programs (clients, `create`, `trigger`, ...) run on the first two, the same program on either"
// (the guide, Providers). On memory, `Actor.create` and `trigger` deliver before they return (LocalSystem
// `create` / `open` drain the queue). On Cluster they only fork the delivery (ClusterProvider.ts `start` and
// `trigger` call `send`, whose `ordered` forks `run(... Deliver ...)`) and return at once; the first Deliver
// to an entity takes tens of milliseconds, so a program whose scope ends right after (a CLI command, a
// request handler) loses it: the trigger never runs, and the created id is recorded as created
// (`~created/...`) while its `init` never arrives, so after a restart every call to it ends interrupted
// ("no actor ...: never created").
const Made = Actor.define("adv49made", { make: { start: Schema.Number }, methods: { get: { result: Schema.Number }, inc: {} } })
const made = Actor.implement(Made)({ state: Schema.Number, methods: {
  get: ({ state, succeed }) => [succeed(state)],
  inc: ({ state }) => ({ state: state + 1 }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) } })
const adv1 = check("ADV49-1 Cluster: a creation and a trigger made just before the provider's scope ends are delivered, as on memory", Effect.gen(function* () {
  const run = (env: (store: Layer.Layer<any>) => Layer.Layer<any>) => Effect.scoped(Effect.gen(function* () {
    const sctx = yield* Layer.build(ShemProvider.memoryStore)
    const store = Layer.succeedContext(sctx) as Layer.Layer<any>
    const id = yield* (Effect.gen(function* () {
      const c = yield* Actor.create(Made)({ start: 7 })
      yield* c.inc.trigger()
      return Actor.idOf(c)
    }).pipe(Effect.provide(env(store))) as Effect.Effect<any>)
    const after = yield* (Effect.exit(Effect.gen(function* () {
      return yield* Actor.fromId(Made)(id).get()
    }).pipe(Effect.timeout("3 seconds"))).pipe(Effect.provide(env(store))) as Effect.Effect<Exit.Exit<number, unknown>>)
    return Exit.isSuccess(after) ? after.value : "interrupted"
  }))
  const memory = yield* run((s) => onMemory(ShemProvider.host(made), s))
  const cluster = yield* run((s) => onCluster(ShemProvider.host(made), s))
  assert.deepEqual({ memory, cluster }, { memory: 8, cluster: 8 })
}) as never, "15 seconds")

// ---------------------------------------------------------------- ADV49-2
// "A provider lives as long as its Layer's scope: when that ends, its running calls are interrupted" (the
// guide, Providers). On memory a call from Effect code still waiting is interrupted at once (LocalSystem
// `stop` ends its listeners). On Cluster the caller waits in its `ShemCall` entity's `Await`
// (ClusterProvider.ts, `Await` is `Rpc.fork(Deferred.await(waiting))`), a request not annotated
// `ClusterSchema.InterruptOnTermination`, so Sharding's shutdown waits `entityTerminationTimeout` (15 s) for it
// before giving up: closing the provider's scope blocks for 15 seconds whenever a call is in flight.
const Slow = Fn.define("adv49.slow", { result: Schema.Number })
const slow = Fn.implement(Slow)(() => Effect.as(Effect.sleep("2 seconds"), 1))
const Boss = Actor.define("adv49boss", { methods: { go: { result: Schema.Number } } })
const boss = Actor.implement(Boss)({ methods: { go: Method.implement(Boss.methods.go)({
  calls: { s: Call.one(Slow) },
  on: { start: ({ request }) => [request.s(undefined)], response: { s: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] } }
}) } })
const adv2 = check("ADV49-2 Cluster: ending the provider's scope with a call in flight interrupts the call at once (not after 15 seconds), as on memory", Effect.gen(function* () {
  const run = (env: Layer.Layer<any>) => Effect.gen(function* () {
    const scope = yield* Scope.make()
    const ctx = yield* Layer.buildWithScope(env, scope)
    const caller = yield* Effect.forkDetach(Effect.gen(function* () { return yield* Actor.client(Boss)().go() }).pipe(Effect.provideContext(ctx)) as Effect.Effect<number, unknown>)
    yield* Effect.sleep("300 millis")   // the call is waiting on the slow function
    const t0 = Date.now()
    const closed = yield* Effect.exit(Effect.timeout(Scope.close(scope, Exit.void), "3 seconds"))
    const took = Date.now() - t0
    const exit = yield* Fiber.await(caller).pipe(Effect.timeout("1 second"), Effect.exit)
    return { closedWithin3s: Exit.isSuccess(closed), callerInterrupted: Exit.isSuccess(exit) && Exit.isFailure(exit.value) && Exit.hasInterrupts(exit.value), took: took < 3000 ? "fast" : `${took} ms` }
  })
  const app = ShemProvider.host(boss).pipe(Layer.provide(slow))
  const memory = yield* run(app.pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<any>)
  const cluster = yield* run(onCluster(app, ShemProvider.memoryStore))
  const want = { closedWithin3s: true, callerInterrupted: true, took: "fast" }
  assert.deepEqual({ memory, cluster }, { memory: want, cluster: want })
}) as never, "25 seconds")

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
