/**
 * Ticket 10, Cluster's part: finished work's storage is collected.
 *
 * - Shem's store: a call from Effect code kept its elements and end under `~call/` for ever, and each created actor its
 *   creation mark under `~created/`. Now a call's record goes once its caller has the end (or went away, once the end
 *   comes), and a creation mark once the actor's first snapshot is saved; a submitted call's record stays, as it backs
 *   its receipt (as on memory and SQLite), and attaches again.
 * - The message storage (a real runner's SQLite): every message and reply stayed once processed. Now each runner deletes
 *   what was processed more than `retention` ago; what is not yet processed (a call triggered for later) stays and runs.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Invocation, ShemProvider, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket10-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))

const Counter = Actor.define("t10counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    get: { result: Schema.Number },
    add: { argument: { by: Schema.Number } },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    sum: { receives: Schema.Number, result: Schema.Number },
    hang: { result: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    get: ({ state, succeed }) => [succeed(state)],
    add: ({ state, argument }) => ({ state: state + argument.by }),
    count: Method.implement(Counter.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    sum: Method.implement(Counter.methods.sum)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    }),
    hang: Method.implement(Counter.methods.hang)({})
  }
})

const store = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config)) as unknown as Layer.Layer<never>, scope)
  const st = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const ctx = yield* Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<X, unknown>
  const receipts = yield* inCtx(Effect.gen(function* () {
    const c = Actor.client(Counter)({ start: 0 })
    for (let i = 0; i < 5; i++) yield* c.next()
    for (let i = 0; i < 3; i++) yield* Ch.runCollect(c.count({ to: 3 }))
    // (a stream its caller stops early: the caller goes away before the end)
    yield* Effect.exit(Ch.runForEach(c.count({ to: 50 }), () => Effect.fail("enough")))
    for (let i = 0; i < 2; i++) yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), c.sum()))
    // (a call its caller interrupts)
    yield* Effect.exit(Effect.timeout(c.hang(), "100 millis"))
    for (let i = 0; i < 3; i++) yield* Effect.flatMap(Actor.create(Counter)({ start: i }), (k) => k.next())
    return [yield* c.next.submit(), yield* c.count.submit({ to: 2 })] as const
  }))
  const attached = yield* inCtx(Effect.all([Effect.flatMap(Invocation.attach(Counter)(receipts[0]), (call) => call), Effect.flatMap(Invocation.attach(Counter)(receipts[1]), (call) => Ch.runCollect(call))]))
  // (what the callers say, the entities hear: given a few seconds)
  const left = () => {
    const keys = st.ids!()
    const calls = keys.filter((k) => k.startsWith("~call/") && !k.slice("~call/".length).includes("/"))
    const kept = calls.filter((k) => st.load(`~callee/${k.slice("~call/".length)}`) === undefined)
    return { calls: kept, created: keys.filter((k) => k.startsWith("~created/")) }
  }
  // (once the cluster is quiet, the records are checked at once: no message waits to be processed, and the provider has no
  // send, call or caller's end still to hand over; seen so twice, longer than an entity's poll interval apart, so a
  // message a turn sends between is seen. A record still there then is kept for ever: it fails, it is not waited on. A
  // cluster that never goes quiet fails as a hang, at the ceiling.)
  const driver = Context.get(base as any, MessageStorage.MemoryDriver as any) as unknown as { readonly unprocessed: Set<unknown> }
  const internals = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { readonly tails: Map<unknown, unknown>; readonly waitingCalls: Map<unknown, unknown>; readonly fibers: Set<unknown> }>)[Symbol.for("shem/internal/system")]!
  const quiet = () => driver.unprocessed.size === 0 && internals.tails.size === 0 && internals.waitingCalls.size === 0 && internals.fibers.size === 0
  const ceiling = Date.now() + 60_000
  for (let seen = 0; seen < 2;) {
    if (Date.now() > ceiling) return yield* Effect.die(new Error(`the cluster never went quiet: ${driver.unprocessed.size} unprocessed, ${internals.tails.size} sends, ${internals.waitingCalls.size} callers, ${internals.fibers.size} runs`))
    seen = quiet() ? seen + 1 : 0
    yield* Effect.sleep("250 millis")
  }
  const after = left()
  const receiptsKept = st.ids!().filter((k) => k.startsWith("~call/") && !k.slice("~call/".length).includes("/")).length
  const again = yield* inCtx(Effect.all([Effect.flatMap(Invocation.attach(Counter)(receipts[0]), (call) => call), Effect.flatMap(Invocation.attach(Counter)(receipts[1]), (call) => Ch.runCollect(call))]))
  yield* Scope.close(scope, Exit.void)
  assert.deepEqual(after, { calls: [], created: [] }, `the store keeps records of calls that ended, or creation marks: ${JSON.stringify(after)}`)
  assert.equal(receiptsKept, 2, "the two submitted calls' records are kept, for their receipts")
  assert.deepEqual([attached[0], Array.from(attached[1]), again[0], Array.from(again[1])], [6, [1, 2], 6, [1, 2]])
}) as unknown as Effect.Effect<void, unknown, never>

const messages = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const sqlite = join(dir, "t10.db")
  const base = yield* Effect.promise(() => portBlock(20))
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [counter], sqlite, runner: { port: base }, retention: "500 millis" }) as never, scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx as Context.Context<never>) as Effect.Effect<X, unknown>
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const db = new DatabaseSync(sqlite)
  const count = (q: string) => (db.prepare(q).get() as { n: number }).n
  const c = Actor.client(Counter)({ start: 0 })
  // (a call triggered for later: its message is not yet processed, and must outlive the sweeps)
  yield* inCtx(c.add.triggerAt(new Date(Date.now() + 3000), { by: 100 }))
  for (let i = 0; i < 20; i++) yield* inCtx(c.next())
  const busy = count("select count(*) as n from cluster_messages")
  yield* Effect.sleep("2500 millis")
  // (the calls' messages, all processed long since; not the triggered call's, kept until it is applied (checked below
  // by its effect), which a loaded machine, slow at the 20 calls, applied within these 2.5 s, just after a sweep)
  const later = "(select id from cluster_messages where tag = 'DeliverLater')"
  const processed = count(`select count(*) as n from cluster_messages where processed = 1 and id not in ${later}`)
  const replies = count(`select count(*) as n from cluster_replies where request_id not in ${later}`)
  let got = 0
  for (let i = 0; i < 40 && got < 120; i++) { yield* Effect.sleep("100 millis"); got = yield* inCtx(c.get()) }
  db.close()
  yield* Scope.close(scope, Exit.void)
  assert.ok(busy >= 20, `the calls left messages while they ran (${busy})`)
  assert.deepEqual({ processed, replies }, { processed: 0, replies: 0 }, "the message storage keeps messages processed past their retention")
  assert.equal(got, 120, "the call triggered for later, not yet processed when the sweeps ran, was applied")
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ticket 10: Shem's store keeps no record of a call that ended (a submitted one's, its receipt's, is kept) and no creation mark of a saved actor", store)
  yield* check("ticket 10: a runner's message storage drops messages processed past their retention, and keeps what is not yet processed", messages)
}))
process.exit(failed ? 1 : 0)
