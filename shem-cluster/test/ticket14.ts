/**
 * Ticket 14, Cluster's part: a function's `triggerAt` (`Fn.client(F).triggerAt`) is kept by the Effect Cluster provider,
 * as an actor's is: a persisted message to the call's own `ShemFn` entity, delivered at its time and answered once the
 * call has ended. Before the fix it ran in the caller's process (a detached fiber sleeping until its time), so a
 * restart before its time lost it, and it ran after its provider had gone. The checks match the memory and SQLite
 * ones (code/shem/test/fn-trigger-at.ts): once after a restart, with its key; held while no implementation is built;
 * run again if the process ended while it ran; through an intercepted implementation; and on time.
 *
 * Each "process" is a provider over Effect's in-process `Sharding` (a TestRunner), with the message storage and Shem's
 * store kept across them. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Fn, Idempotency, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** What the function saw, each call: its argument and key, and whether it finished. */
const runs: Array<{ n: number; key: string | undefined; done: boolean; at: number }> = []
const Note = Fn.define("ticket14note", { argument: { n: Schema.Number, wait: Schema.Number }, result: Schema.Number })
const note = Fn.implement(Note)(({ n, wait }) => Effect.gen(function* () {
  const run = { n, key: yield* Effect.service(Idempotency.IdempotencyKey), done: false, at: Date.now() }
  runs.push(run)
  if (wait > 0) yield* Effect.sleep(wait)
  run.done = true
  return n
}))

/** The storage every "process" shares (the cluster's messages and runners, and Shem's store), and how to boot one. */
const cluster = (poll = "200 millis") => Effect.gen(function* () {
  const config = ShardingConfig.layer({ entityMessagePollInterval: poll } as never)
  const base = yield* Layer.build(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  /** One process: a fresh runner and provider, with the function's implementation built over it (or another Layer). */
  const inProcess = <A>(body: Effect.Effect<A, unknown, any>, implementation: Layer.Layer<any, never, any> | undefined = note) =>
    Effect.scoped(Effect.flatMap(Layer.build((implementation ?? Layer.empty).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
      Layer.provide(Layer.succeedContext(base)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>), (ctx) => Effect.provide(body, ctx as Context.Context<never>))) as Effect.Effect<A, unknown>
  return { inProcess }
})

// The ticket's check: a triggerAt due after a restart runs once, with its key, in the new process (not in the old one's).
const t1 = Effect.gen(function* () {
  runs.length = 0
  const { inProcess } = yield* cluster()
  yield* inProcess(Effect.gen(function* () {
    yield* Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(Date.now() + 300), { n: 1, wait: 0 }), "ticket14-key")
    yield* Effect.sleep(50)
  }))
  assert.equal(runs.length, 0, "the control: it is not due before the restart")
  yield* Effect.sleep(500)   // (its time passes with no provider)
  assert.equal(runs.length, 0, "it ran in the caller's process after its provider had gone")
  yield* inProcess(Effect.sleep(1000))
  assert.deepEqual(runs.map(({ n, key, done }) => ({ n, key, done })), [{ n: 1, key: "ticket14-key", done: true }], `after a restart, the function's triggerAt did not run once with its key: ${JSON.stringify(runs)}`)
  // and once only: a third process runs nothing
  yield* inProcess(Effect.sleep(800))
  assert.equal(runs.length, 1, "a third process ran it again")
}).pipe(Effect.scoped)

// Due while the new process has no implementation of the function: held (still kept), and run by the next one that has.
const t2 = Effect.gen(function* () {
  runs.length = 0
  const { inProcess } = yield* cluster()
  yield* inProcess(Effect.andThen(Fn.client(Note).triggerAt(new Date(Date.now() + 50), { n: 2, wait: 0 }), Effect.sleep(10)))
  yield* inProcess(Effect.sleep(800), Layer.empty as never)
  assert.equal(runs.length, 0, "the control: nothing implements it in the second process")
  yield* inProcess(Effect.sleep(1000))
  assert.deepEqual(runs.map((r) => r.n), [2], `a triggerAt due while no implementation was built was lost: ${JSON.stringify(runs)}`)
}).pipe(Effect.scoped)

// Running when the process ends: run again after the restart (at least once, with the same key), then kept no more.
const t3 = Effect.gen(function* () {
  runs.length = 0
  const { inProcess } = yield* cluster()
  yield* inProcess(Effect.gen(function* () {
    yield* Fn.client(Note).triggerAt(new Date(Date.now() + 10), { n: 3, wait: 1500 })
    yield* Effect.sleep(600)
  }))
  assert.equal(runs.length, 1, "the control: it started in the first process")
  assert.equal(runs[0]!.done, false, "the control: it had not finished")
  yield* inProcess(Effect.sleep(2500))
  assert.equal(runs.length, 2, `a triggerAt running when its process ended was not run again: ${JSON.stringify(runs)}`)
  assert.equal(runs[1]!.key, runs[0]!.key, "run again with another key")
  assert.equal(runs[1]!.done, true)
  yield* inProcess(Effect.sleep(800))
  assert.equal(runs.length, 2, "a finished triggerAt ran again in a third process")
}).pipe(Effect.scoped)

// An intercepted implementation (`Fn.intercept`) runs intercepted, in the caller's process and after a restart.
const t4 = Effect.gen(function* () {
  runs.length = 0
  const seen: Array<number> = []
  const intercepted = Fn.intercept(Note, (argument, next) => Effect.andThen(Effect.sync(() => { seen.push(argument.n) }), next))(note)
  const { inProcess } = yield* cluster()
  yield* inProcess(Effect.gen(function* () {
    yield* Fn.client(Note).triggerAt(new Date(Date.now() + 20), { n: 6, wait: 0 })
    yield* Fn.client(Note).triggerAt(new Date(Date.now() + 1500), { n: 7, wait: 0 })
    yield* Effect.sleep(600)
  }), intercepted as never)
  assert.deepEqual([seen, runs.map((r) => r.n)], [[6], [6]], "the control: the first ran intercepted in the caller's process")
  yield* Effect.sleep(1200)   // (the second's time passes with no provider)
  assert.deepEqual([seen, runs.map((r) => r.n)], [[6], [6]], "the second ran in the caller's process after its provider had gone")
  yield* inProcess(Effect.sleep(1000), intercepted as never)
  assert.deepEqual([seen, runs.map((r) => r.n)], [[6, 7], [6, 7]], `after a restart, the kept call did not run intercepted: ${JSON.stringify([seen, runs])}`)
}).pipe(Effect.scoped)

// On time: with the cluster polling for due messages only every 5 seconds, a call due in 300 ms starts within a few
// hundred ms of its time (the runner that set it tells the entity's runner to read its due messages then).
const t5 = Effect.gen(function* () {
  runs.length = 0
  const { inProcess } = yield* cluster("5 seconds")
  const due = yield* inProcess(Effect.gen(function* () {
    // (the first poll for due messages is made as the runner starts: past it, the next is 5 seconds on)
    yield* Effect.sleep(300)
    const at = Date.now() + 300
    yield* Fn.client(Note).triggerAt(new Date(at), { n: 5, wait: 0 })
    assert.equal(runs.length, 0, "ran before its time")
    yield* Effect.sleep(1500)
    return at
  }))
  assert.equal(runs.length, 1, `a triggerAt did not run within 1.2 s of its time: ${JSON.stringify(runs)}`)
  assert.ok(runs[0]!.at >= due - 5, `it ran ${due - runs[0]!.at} ms before its time`)
}).pipe(Effect.scoped)

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ticket 14: a function's triggerAt due after a restart of a Cluster provider runs once, with its key, and not after its provider went", t1)
  yield* check("ticket 14: a function's triggerAt due while no implementation of it is built waits for one", t2)
  yield* check("ticket 14: a function's triggerAt running when its process ends runs again after the restart, with its key", t3)
  yield* check("ticket 14: a function's triggerAt runs through its implementation's interceptor, before and after a restart", t4)
  yield* check("ticket 14: a function's triggerAt starts on time, not at the cluster's next poll for due messages", t5)
}) as Effect.Effect<void>)
process.exit(failed ? 1 : 0)
