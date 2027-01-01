/**
 * Ticket 10, Cluster's part: finished work's storage is collected.
 *
 * - Shem's store: a call from Effect code kept its elements and end under `~call/` for ever, and each created actor its
 *   creation mark under `~created/`. Now a call's record goes once its caller has the end (or went away, once the end
 *   comes), and a creation mark once the actor's first snapshot is saved; a submitted call's record stays, as it backs
 *   its receipt (as on memory and SQLite), and attaches again, for its retention (24 hours here, the default; ticket
 *   32), its expiry a persisted message waiting until then.
 * - The message storage (a real runner's SQLite): every message and reply stayed once processed. Now each runner deletes
 *   what was processed more than `retention` ago; what is not yet processed (a call triggered for later) stays and runs.
 *   Checked with time as a parameter, never a clock in an assertion (decision 639): one collection
 *   (`collectOnceForTesting`, the runner's own `collectOnce`) at a time the test chooses, `cut + R`, where `cut` is
 *   taken between the 20 calls and one more, at most 7 messages a transaction (ticket 473: several, each committed
 *   before the next). A message's age is its id's snowflake time, so (a) every message processed
 *   before `cut` is gone with its replies, (b) every message made from `cut` on is kept with its replies, and (c) the
 *   call triggered an hour on, not yet processed, is kept though it is older than `cut`. Mutants: retention ignored
 *   fails (b), a delete that deletes nothing fails (a), a delete without `processed = 1` fails (c). Separately, the
 *   runner's schedule runs its collections (at least 2 in 10 periods; mutant: the schedule never started). Before, the
 *   count raced a collector on the wall clock: a sweep every 125 ms took the first calls' messages on a loaded machine.
 *   And a collection while the runner's SQL client holds a transaction open answers "transaction", deleting nothing,
 *   and is made once it commits (`busy`; mutant: the guard removed, which rolls back the runner's own transaction).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Deferred, Duration, Effect, Exit, Fiber, Layer, Logger, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig, Snowflake } from "effect/cluster"
import * as SqlClient from "effect/sql/SqlClient"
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
  // (each kept receipt's record has its deadline stamped, for the sweep, ticket 32: no message waits for it)
  const stamped = receipts.filter((r) => (JSON.parse(st.load(`~call/${r.handle}`) ?? "{}") as { readonly until?: number }).until !== undefined).length
  const receiptsKept = st.ids!().filter((k) => k.startsWith("~call/") && !k.slice("~call/".length).includes("/")).length
  const again = yield* inCtx(Effect.all([Effect.flatMap(Invocation.attach(Counter)(receipts[0]), (call) => call), Effect.flatMap(Invocation.attach(Counter)(receipts[1]), (call) => Ch.runCollect(call))]))
  yield* Scope.close(scope, Exit.void)
  assert.deepEqual(after, { calls: [], created: [] }, `the store keeps records of calls that ended, or creation marks: ${JSON.stringify(after)}`)
  assert.equal(receiptsKept, 2, "the two submitted calls' records are kept, for their receipts")
  assert.equal(stamped, 2, "each kept receipt's record has its deadline stamped")
  assert.deepEqual([attached[0], Array.from(attached[1]), again[0], Array.from(again[1])], [6, [1, 2], 6, [1, 2]])
}) as unknown as Effect.Effect<void, unknown, never>

/**
 * The runner on `t10.db` that `messages` and then `busy` use, built by the first to ask and closed after `busy`. One
 * runner, not one each: `busy`'s runner on a file of its own (`t10-busy.db`) made about 470 commits there in a run of
 * this file (102 transactions, 368 autocommit writes, counted with a preload, 2026-12-19; how many were its start and
 * its idle seconds and how many its five calls was not counted), and that load beside the main file's was found to be
 * the cause of HB-CH1's gap (ticket 32, the coordinator's measurement). Nothing in `busy` needs volume: its window is
 * a transaction held open on a Deferred, not a race. `busy` needs a runner's own client on the
 * file holding the transaction (the guard reads that connection's state) and processed messages for its control, not
 * a file to itself: it runs after `messages` has read and asserted all it counts, and what it collects (every
 * processed message, at an hour past an hour's retention) is past what `messages` reads.
 */
const t10 = join(dir, "t10.db")
const runnerScope = Effect.runSync(Scope.make())
let runnerCtx: Context.Context<never> | undefined
const sharedRunner: Effect.Effect<Context.Context<never>> = Effect.suspend(() => runnerCtx !== undefined ? Effect.succeed(runnerCtx) : Effect.gen(function* () {
  const base = yield* Effect.promise(() => portBlock(20))
  // (the runner keeps processed messages an hour: its own collections delete none of those made here)
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [counter], sqlite: t10, runner: { port: base }, retention: "1 hour" }) as never, runnerScope)
  runnerCtx = ctx as unknown as Context.Context<never>
  return runnerCtx
}) as unknown as Effect.Effect<Context.Context<never>>)

const messages = Effect.gen(function* () {
  const sqlite = t10
  const ctx = yield* sharedRunner
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx as Context.Context<never>) as Effect.Effect<X, unknown>
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const db = new DatabaseSync(sqlite)
  db.exec("pragma busy_timeout = 5000")
  type Row = { readonly id: bigint; readonly processed: bigint; readonly tag: string }
  const all = <A>(q: string, ...args: Array<bigint>): Array<A> => { const st = db.prepare(q); st.setReadBigInts(true); return st.all(...args) as Array<A> }
  const msgs = () => all<Row>("select id, processed, tag from cluster_messages")
  const repliesTo = (ids: ReadonlyArray<bigint>) => ids.length === 0 ? 0 : Number(all<{ n: bigint }>(`select count(*) as n from cluster_replies where request_id in (${ids.map(() => "?").join(",")})`, ...ids)[0]!.n)
  const replyIdsTo = (ids: ReadonlyArray<bigint>): Array<string> => ids.length === 0 ? [] : all<{ id: bigint }>(`select id from cluster_replies where request_id in (${ids.map(() => "?").join(",")})`, ...ids).map((r) => String(r.id))
  const timeOf = (id: bigint) => Snowflake.timestamp(id as Snowflake.Snowflake)
  const c = Actor.client(Counter)({ start: 0 })
  // (a call triggered an hour on: its message stays unprocessed through the collection)
  yield* inCtx(c.add.triggerAt(new Date(Date.now() + 3_600_000), { by: 100 }))
  for (let i = 0; i < 20; i++) yield* inCtx(c.next())
  // (the cut: every message made from here on has a snowflake time at or after it, every earlier one before it)
  const cut = Date.now()
  yield* inCtx(c.next())
  const seen = msgs()
  const old = seen.filter((m) => m.processed === 1n && m.tag !== "DeliverLater" && timeOf(m.id) < cut).map((m) => m.id)
  const fresh = seen.filter((m) => timeOf(m.id) >= cut).map((m) => m.id)
  // (the fresh messages' replies seen now, by id: one written since, its commit made off the loop after the call's answer,
  // ticket 443, is no reply the collection kept or dropped)
  const freshReplies = replyIdsTo(fresh)
  const later = seen.filter((m) => m.tag === "DeliverLater").map((m) => m.id)
  // (one collection, at `cut + R`: what was processed before `cut` is past its retention, what came after is not. The
  // runner is idle here, so the connection and the file should be free: a collection not made fails at once, naming its
  // cause, and a miss in any run is a finding to trace, not a retry)
  const R = 60_000
  // (at most 7 messages a transaction, in place of the provider's 1000, so that the 20 and more past their retention
  // are collected in several, each committed before the next: one collection still leaves none, ticket 473)
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { collectChunk?: number }
  hooks.collectChunk = 7
  const outcome = yield* Effect.ensuring(ShemCluster.collectOnceForTesting(sqlite, cut + R, R), Effect.sync(() => { delete hooks.collectChunk }))
  if (outcome !== "made") return yield* Effect.die(new Error(`the collection was not made: ${outcome}`))
  const after = msgs()
  const ids = new Set(after.map((m) => String(m.id)))
  const state = `cut ${cut}, R ${R}, ${old.length} old processed, ${fresh.length} fresh, ${freshReplies.length} fresh replies, ${later.length} triggered`
  const triggered = after.filter((m) => m.tag === "DeliverLater")
  // (the replies counted while the connection is open: it closes before the assertions)
  const oldReplies = repliesTo(old), freshRepliesAfter = new Set(replyIdsTo(fresh))
  db.close()
  assert.ok(old.length >= 20 && fresh.length > 0 && later.length === 1, `the control: ${state}`)
  // (a) past its retention: gone, with its replies
  assert.deepEqual({ left: old.filter((id) => ids.has(String(id))).length, replies: oldReplies }, { left: 0, replies: 0 }, `the messages processed past their retention, and their replies, are gone: ${state}`)
  // (b) within it: every one kept, with its replies
  assert.deepEqual({ left: fresh.filter((id) => ids.has(String(id))).length, replies: freshReplies.filter((id) => freshRepliesAfter.has(id)).length }, { left: fresh.length, replies: freshReplies.length }, `the messages within their retention are kept: ${state}`)
  // (c) not yet processed: kept, though older than the retention
  assert.deepEqual(triggered.map((m) => [String(m.id), m.processed]), later.map((id) => [String(id), 0n]), `the message not yet processed is kept: ${state}`)
}) as unknown as Effect.Effect<void, unknown, never>

/** The collector's schedule runs its collections: a retention of 400 ms, collected every 100 ms (`collector`). (At
 *  least 2 runs in 10 periods; measured on this machine, 2026-12-19: 9 collections in 1000 ms, 0.9 per period, in
 *  each of 3 plain runs, ticket 32.) */
const SCHEDULE_RETENTION_MS = 400
const SCHEDULE_PERIOD_MS = 100
const schedule = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const before = ShemCluster.collectionsForTesting.runs
  yield* Layer.buildWithScope(ShemCluster.collectorForTesting(join(dir, "t10-schedule.db"), SCHEDULE_RETENTION_MS), scope)
  yield* Effect.sleep(Duration.millis(10 * SCHEDULE_PERIOD_MS))
  const runs = ShemCluster.collectionsForTesting.runs - before
  console.log(`# ticket10 schedule: ${runs} collections in ${10 * SCHEDULE_PERIOD_MS} ms (${(runs / 10).toFixed(1)} per period)`)
  yield* Scope.close(scope, Exit.void)
  assert.ok(runs >= 2, `the collector ran ${runs} collections in ${10 * SCHEDULE_PERIOD_MS} ms, every ${SCHEDULE_PERIOD_MS} ms`)
}) as unknown as Effect.Effect<void, unknown, never>

/** From the client's transaction asked for to its first statement made, the runner's own statements on the connection
 *  ahead of it (ms). Measured on this machine, 2026-12-19, 20 runs of ticket10 alone (ticket 32): worst 1661 ms, median
 *  67 ms (sorted: 56, 60, 60, 61, 62, 64, 64, 64, 66, 67, 67, 68, 70, 73, 75, 75, 76, 76, 80, 1661). The 1661 ms tail is
 *  attributed to ticket 113's commit burst (inferred, not traced). */
const ENTER_BOUND_MS = 5000
/** From the transaction's release to its commit (ms). Measured in the same 20 runs: worst 0 ms, median 0 ms. */
const COMMIT_BOUND_MS = 1000
/**
 * A collection while the runner's SQL client has its transaction open on the file's one connection answers
 * "transaction" and deletes nothing; once the transaction ends, it is made. Held by the real path: the runner's own
 * client (`sqliteClient` on the same file is the same `f.client`, one per file per process), in `withTransaction`, its
 * BEGIN IMMEDIATE made, waiting on a Deferred. While it is held, the runner's other statements on that client (its
 * message poll, its lease refresh) queue for the connection behind it, and its store's writes join it, answered at its
 * commit: so the hold is bounded, on its start and on its commit, and a stall names which. What is deleted is read inside
 * the transaction, before and after the collection: a delete made in it is seen by no other connection before it
 * commits. Without the guard (mutant `collect-ignores-busy`), collectOnce's BEGIN fails inside the open transaction and
 * its rollback rolls back the runner's own transaction: that is what the guard protects against, and why this check
 * exists.
 */
const busy = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const sqlite = t10
  const release = yield* Deferred.make<void>()
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  let reader: import("node:sqlite").DatabaseSync | undefined
  return yield* Effect.gen(function* () {
    // (the runner `messages` used, its checks done: `sharedRunner`)
    const ctx = yield* sharedRunner
    const c = Actor.client(Counter)({ start: 0 })
    // (five calls processed: the control's floor, so the collection has its own processed messages to keep from deleting)
    for (let i = 0; i < 5; i++) yield* Effect.provide(c.next(), ctx as Context.Context<never>)
    const sql = Context.get(yield* Layer.buildWithScope(ShemCluster.sqliteClient(sqlite), scope), SqlClient.SqlClient)
    type Counts = { readonly messages: number; readonly processed: number; readonly replies: number }
    const COUNTS = "select (select count(*) from cluster_messages) as messages, (select count(*) from cluster_messages where processed = 1) as processed, (select count(*) from cluster_replies) as replies"
    const counted = Effect.map(sql.unsafe<Counts>(COUNTS), (rows) => ({ messages: Number(rows[0]!.messages), processed: Number(rows[0]!.processed), replies: Number(rows[0]!.replies) }))
    const entered = yield* Deferred.make<Counts>()
    const asked = performance.now()
    // (the runner's transaction: its counts before the collection, and, released, after it, both read inside it)
    const held = yield* Effect.forkIn(sql.withTransaction(Effect.gen(function* () {
      yield* Deferred.succeed(entered, yield* counted)
      yield* Deferred.await(release)
      return yield* counted
    })), scope)
    const limit = (bound: number) => Duration.millis(bound)
    const first = yield* Effect.timeoutOption(Deferred.await(entered), limit(ENTER_BOUND_MS))
    const enterMs = Math.round(performance.now() - asked)
    if (Option.isNone(first)) return yield* Effect.die(new Error(`the hold stalled at its start: the client's transaction made no statement within ${enterMs} ms (bound ${ENTER_BOUND_MS} ms)`))
    // (an hour past the retention of an hour: every processed message is due)
    const at = Date.now() + 2 * 3_600_000
    const outcome = yield* ShemCluster.collectOnceForTesting(sqlite, at, 3_600_000)
    yield* Deferred.succeed(release, undefined)
    const released = performance.now()
    const joined = yield* Effect.timeoutOption(Effect.exit(Fiber.join(held)), limit(COMMIT_BOUND_MS))
    const commitMs = Math.round(performance.now() - released)
    console.log(`# ticket10 busy: the transaction's first statement ${enterMs} ms after it was asked, its commit ${commitMs} ms after its release`)
    if (Option.isNone(joined)) return yield* Effect.die(new Error(`the hold stalled at its commit: the client's transaction not ended within ${commitMs} ms of its release (bound ${COMMIT_BOUND_MS} ms)`))
    const after = joined.value
    const then = Exit.isSuccess(after) ? yield* ShemCluster.collectOnceForTesting(sqlite, at, 3_600_000) : "not tried"
    reader = new DatabaseSync(sqlite, { readOnly: true })
    const left = Number((reader.prepare("select count(*) as n from cluster_messages where processed = 1").get() as { n: number | bigint }).n)
    const state = `answered ${outcome}, then ${then}; counts in the transaction before ${JSON.stringify(first.value)}, after ${Exit.isSuccess(after) ? JSON.stringify(after.value) : String(after)}; ${left} processed left`
    assert.ok(first.value.processed >= 5, `the control: ${state}`)
    assert.equal(outcome, "transaction", `a collection during the client's transaction is not made: ${state}`)
    assert.ok(Exit.isSuccess(after), `the client's transaction committed: ${state}`)
    assert.deepEqual(after.value, first.value, `a collection during the client's transaction deletes nothing: ${state}`)
    assert.equal(then, "made", `once the transaction ends, the collection is made: ${state}`)
    assert.equal(left, 0, `once the transaction ends, the collection deletes the processed messages: ${state}`)
  }).pipe(Effect.ensuring(Effect.andThen(Deferred.succeed(release, undefined), Effect.andThen(Effect.sync(() => reader?.close()), Scope.close(scope, Exit.void)))))
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ticket 10: Shem's store keeps no record of a call that ended (a submitted one's, its receipt's, is kept) and no creation mark of a saved actor", store)
  yield* check("ticket 10: a runner's message storage keeps processed messages within their retention, drops them past it, and keeps what is not yet processed", messages)
  yield* check("ticket 10: a runner's collection waits out its SQL client's open transaction, deleting nothing, and is made once it ends", busy)
  // (the shared runner closed before the schedule's check, which counts every collection in this process)
  yield* Scope.close(runnerScope, Exit.void)
  yield* check("ticket 10: a runner's collector runs its collections on its schedule", schedule)
}))
process.exit(failed ? 1 : 0)
