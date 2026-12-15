/**
 * Ticket 1: a function's `triggerAt` (`Fn.client(F).triggerAt`) is kept by the memory and SQLite providers, as an
 * actor's is: a timer in the store whose wire is the call, kept until the call has ended. Before the fix it ran in the
 * caller's process (a detached fiber sleeping until its time), so a restart before its time lost it. Also a function
 * call an actor triggers (`trigger.<call>`), which was only queued: kept in the store until it has ended too.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Call, Fn, Idempotency, ShemProvider } from "../src/shem/index.js"
import type { StoreService } from "../src/shem/internal/launch.js"
import { SYSTEM } from "../src/shem/internal/launch.js"
import type { LocalSystem } from "../src/shem/internal/local.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

/** What the function saw, each call: its argument and key, and whether it finished. */
const runs: Array<{ n: number; key: string | undefined; done: boolean }> = []
const Note = Fn.define("ticket1note", { argument: { n: Schema.Number, wait: Schema.Number }, result: Schema.Number })
const note = Fn.implement(Note)(({ n, wait }) => Effect.gen(function* () {
  const run = { n, key: yield* Effect.service(Idempotency.IdempotencyKey), done: false }
  runs.push(run)
  if (wait > 0) yield* Effect.sleep(wait)
  run.done = true
  return n
}))

type NoteAvailable = typeof note extends Layer.Layer<infer A, infer _E, infer _R> ? A : never
/** One "process": a fresh provider over `store`, with or without the function's implementation built over it. */
const boot = (store: Layer.Layer<ShemProvider.Store>, withNote = true) =>
  (withNote ? note : Layer.empty).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider | NoteAvailable>
const inProcess = <A, E>(store: Layer.Layer<ShemProvider.Store>, body: Effect.Effect<A, E, ShemProvider.ShemProvider | NoteAvailable>, withNote = true) =>
  Effect.scoped(Effect.flatMap(Layer.build(boot(store, withNote)), (ctx) => Effect.provide(body, ctx)))
const sqlite = () => ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-ticket1-")), "shem.db"))

// The ticket's check: a triggerAt due after a restart of a SQLite provider runs once, with its key, in the new process.
const t1 = Effect.gen(function* () {
  runs.length = 0
  const store = sqlite()
  yield* inProcess(store, Effect.gen(function* () {
    yield* Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(Date.now() + 300), { n: 1, wait: 0 }), "ticket1-key")
    yield* Effect.sleep(50)
  }))
  assert.equal(runs.length, 0, "the control: it is not due before the restart")
  yield* Effect.sleep(400)   // (its time passes with no provider)
  assert.equal(runs.length, 0, "it ran in the caller's process after its provider had gone")
  yield* inProcess(store, Effect.sleep(300))
  assert.deepEqual(runs, [{ n: 1, key: "ticket1-key", done: true }], `after a restart, the function's triggerAt did not run once with its key: ${JSON.stringify(runs)}`)
  // and once only: a third process runs nothing
  yield* inProcess(store, Effect.sleep(200))
  assert.equal(runs.length, 1, "a third process ran it again")
})

// Due while the new process has no implementation of the function: held (still kept), and run by the next one that has.
const t2 = Effect.gen(function* () {
  runs.length = 0
  const store = ShemProvider.memoryStore
  const built = yield* Layer.build(store)   // (one store across the "processes")
  const same = Layer.succeedContext(built)
  yield* inProcess(same, Fn.client(Note).triggerAt(new Date(Date.now() + 50), { n: 2, wait: 0 }).pipe(Effect.andThen(Effect.sleep(10))))
  yield* inProcess(same, Effect.sleep(200), false)
  assert.equal(runs.length, 0, "the control: nothing implements it in the second process")
  yield* inProcess(same, Effect.sleep(200))
  assert.deepEqual(runs.map((r) => r.n), [2], `a triggerAt due while no implementation was built was lost: ${JSON.stringify(runs)}`)
}).pipe(Effect.scoped)

// Running when the process ends: run again after the restart (at least once, with the same key), then kept no more.
const t3 = Effect.gen(function* () {
  runs.length = 0
  const store = sqlite()
  yield* inProcess(store, Effect.gen(function* () {
    yield* Fn.client(Note).triggerAt(new Date(Date.now() + 10), { n: 3, wait: 400 })
    yield* Effect.sleep(150)
  }))
  assert.equal(runs.length, 1, "the control: it started in the first process")
  assert.equal(runs[0]!.done, false, "the control: it had not finished")
  yield* inProcess(store, Effect.sleep(700))
  assert.equal(runs.length, 2, `a triggerAt running when its process ended was not run again: ${JSON.stringify(runs)}`)
  assert.equal(runs[1]!.key, runs[0]!.key, "run again with another key")
  assert.equal(runs[1]!.done, true)
  yield* inProcess(store, Effect.sleep(200))
  assert.equal(runs.length, 2, "a finished triggerAt ran again in a third process")
})

// A function call an actor triggers is kept until it has run: the process ends just after the actor's turn is saved,
// before the call is delivered, and the restart runs it (only queued, it was lost).
const Kick = Actor.define("ticket1kick", { methods: { go: { argument: Schema.Number } } })
const kick = Actor.implement(Kick)({
  calls: { note: Call.one(Note) },
  methods: { go: ({ argument, trigger, succeed }) => [trigger.note({ n: argument, wait: 0 }), succeed()] }
})
const t4 = Effect.gen(function* () {
  runs.length = 0
  const m = new Map<string, string>()
  let clients: string | undefined
  /** When set, the provider stops just after the actor's snapshot is saved (as if the process ended there). */
  let stopAfterActor: (() => void) | undefined
  const store: StoreService = {
    save: (k, v) => Effect.sync(() => { m.set(k, v); if (stopAfterActor && k.startsWith("ticket1kick/")) { const s = stopAfterActor; stopAfterActor = undefined; s() } }),
    load: (k) => m.get(k), ids: () => [...m.keys()], remove: (k) => Effect.sync(() => { m.delete(k) }),
    saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients
  }
  const env = () => ShemProvider.host(kick).pipe(Layer.provide(note), Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const provider = yield* Effect.provide(Effect.service(ShemProvider.ShemProvider), ctx)
    // (the actor started, and its first trigger run, before the process ends)
    yield* Effect.provide(Actor.client(Kick)().go.trigger(0), ctx)
    yield* Effect.sleep(50)
    assert.deepEqual(runs.map((r) => r.n), [0], "the control: an actor's triggered call runs")
    stopAfterActor = () => { ((provider as unknown as Record<symbol, LocalSystem>)[SYSTEM]).stop() }
    // (called, not triggered: a call is not re-sent after a restart, so only the kept function call can run it again)
    yield* Effect.exit(Effect.provide(Actor.client(Kick)().go(4), ctx))
    yield* Effect.sleep(100)
  }))
  assert.deepEqual(runs.map((r) => r.n), [0], "the control: the process ended before the second triggered call ran")
  yield* Effect.scoped(Effect.flatMap(Layer.build(env()), () => Effect.sleep(300)))
  assert.deepEqual(runs.map((r) => r.n), [0, 4], `a function call an actor triggered, not yet run when its process ended, was lost: ${JSON.stringify(runs)}`)
  assert.deepEqual([...m.keys()].filter((k) => k.startsWith("~triggered/")), [], "the call stayed in the store after it ran")
})

// With no store (ShemProvider.memory), a function's triggerAt still runs at its time.
const t5 = Effect.gen(function* () {
  runs.length = 0
  yield* Effect.scoped(Effect.flatMap(Layer.build(note.pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))), (ctx) => Effect.provide(Effect.gen(function* () {
    yield* Fn.client(Note).triggerAt(new Date(Date.now() + 60), { n: 5, wait: 0 })
    assert.equal(runs.length, 0, "ran before its time")
    yield* Effect.sleep(200)
  }), ctx)))
  assert.deepEqual(runs.map((r) => r.n), [5], `a triggerAt on memory did not run at its time: ${JSON.stringify(runs)}`)
})

// An intercepted implementation (`Fn.intercept`) runs intercepted, in the caller's process and after a restart.
const t6 = Effect.gen(function* () {
  runs.length = 0
  const seen: Array<number> = []
  const intercepted = Fn.intercept(Note, (argument, next) => Effect.andThen(Effect.sync(() => { seen.push(argument.n) }), next))(note)
  const store = sqlite()
  const env = () => intercepted.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store), Layer.provide(quiet))
  yield* Effect.scoped(Effect.flatMap(Layer.build(env()), (ctx) => Effect.provide(Effect.gen(function* () {
    yield* Fn.client(Note).triggerAt(new Date(Date.now() + 20), { n: 6, wait: 0 })
    yield* Fn.client(Note).triggerAt(new Date(Date.now() + 300), { n: 7, wait: 0 })
    yield* Effect.sleep(100)
  }), ctx)))
  assert.deepEqual([seen, runs.map((r) => r.n)], [[6], [6]], "the control: the first ran intercepted in the caller's process")
  yield* Effect.sleep(400)   // (the second's time passes with no provider)
  assert.deepEqual([seen, runs.map((r) => r.n)], [[6], [6]], "the second ran in the caller's process after its provider had gone")
  yield* Effect.scoped(Effect.flatMap(Layer.build(env()), () => Effect.sleep(400)))
  assert.deepEqual([seen, runs.map((r) => r.n)], [[6, 7], [6, 7]], `after a restart, the kept call did not run intercepted: ${JSON.stringify([seen, runs])}`)
})

const main = Effect.gen(function* () {
  yield* check("T1-1 a function's triggerAt due after a restart of a SQLite provider runs once, with its key", t1)
  yield* check("T1-2 a function's triggerAt due while no implementation of it is built waits for one", t2)
  yield* check("T1-3 a function's triggerAt running when its process ends runs again after the restart, with its key", t3)
  yield* check("T1-4 a function call an actor triggers, not yet run when its process ends, runs after the restart", t4)
  yield* check("T1-5 a function's triggerAt on memory runs at its time", t5)
  yield* check("T1-6 a function's triggerAt runs through its implementation's interceptor, before and after a restart", t6)
})
Effect.runPromise(main as Effect.Effect<void>).then(() => { if (failed) process.exit(1) })
