/**
 * Ticket 32: a submitted invocation's record is kept while it runs and for the system's retention after its end
 * (`ShemProvider.ReceiptRetention`), then deleted; an attach after the deletion fails with `Invocation.ReceiptNotFound`,
 * as does a receipt never submitted or holding another method's handle. The same checks, the same answers, on memory,
 * SQLite and Effect Cluster (before the fix Cluster kept every record for ever, and a receipt with no record ended
 * interrupted on every provider):
 *
 * - T32-1 storage returns to its size over N submits once their retention has passed (no store entry names any of
 *   their handles; waiting for the deletion itself, not a time); each attach before the deadline hears its end, and
 *   one after the deletion fails with ReceiptNotFound;
 * - T32-2 an invocation that runs past the retention attaches while it runs, and goes the retention after its end;
 * - T32-3 a receipt never submitted, and one holding another method's handle, fail with ReceiptNotFound (an Effect's
 *   and a stream's);
 * - T32-4 over `Http.handler` on the provider: a re-attach with no record answers 404 tagged ReceiptNotFound (a stream's
 *   too), and `Http.provider` fails the call with it.
 * - T32-6 an attach is decided by the stamped deadline: at or after it, ReceiptNotFound, though the store still holds
 *   the record (its deletion lagging), on memory and Cluster;
 * - T32-7 a submission's own retention (`Invocation.withRetention`): kept that long, at most `MaxReceiptRetention`;
 * - T32-8 Cluster's sweep takes only the records due, counted (`sweeps.taken`), never every record kept; and with
 *   none due it makes no pass at all (`sweeps.passes`), its timer armed for the next deadline, an hour off (decision
 *   638; mutant `sweep-when-idle`, a sweep every 500 ms, as before);
 * - T32-9 Cluster's SQLite store finds the due records through its index by shard and deadline (the query plan of
 *   each statement, a chunk of shards in each, handoff 10b);
 * - T32-10 a runner whose shard another has taken has its sweep's deletions refused (fenced): the record and its mark
 *   stay, for the runner that holds the shard now; an attach past the deadline fails with ReceiptNotFound meanwhile.
 * - T32-11 a caller attached before the deadline reads on while it lives: parked on its first element for longer than
 *   a lease past the deadline, then released, it hears every element and the end (Cluster: its runtime renews its
 *   lease, `Renew`, and the sweep holds the record, counted; memory and SQLite: it holds what it was given). Before,
 *   Cluster's sweep deleted the record at its deadline, and the caller's next poll read null elements.
 * - T32-12 Cluster: a caller whose renewals stop (its runner gone, as far as the record's owner can tell) is gone: its
 *   record follows the deadline; and when it returns, it hears ReceiptNotFound.
 * - T32-13 Cluster: the same, its record's entity passivated before it returns (the record read again, found gone):
 *   ReceiptNotFound. Before, its poll was answered "lost" past its first element, and it ended interrupted.
 * - T32-14 to T32-16, exactly once for retries (parity with Golem's outside retries): a caller retries by attaching its
 *   receipt, and the call runs once: a retry while it runs hears the same end (14), one after its end within the
 *   retention too (15), and retries timed around the record's deletion hear the end or ReceiptNotFound, never a
 *   second run (16). Mutant `attach-runs-again` (an attach that submits the call anew): each counts two runs.
 * - T32-17 parity (decision 391): an attach issued while its actor is in a long turn answers within
 *   `ATTACH_PAST_TURN` of the turn's end, as on every provider.
 * - T32-19 Cluster: the sweep's timer, armed for an hour's deadline, is armed again by an earlier one's end: that record
 *   goes within `REARM_BOUND_MS` of its deadline (mutant `timer-not-rearmed`); both are submitted only once the
 *   runner's startup look (which arms once, for whatever is past due) is past, so only a record's end arms it;
 * - T32-20 Cluster: a runner that takes a released shard (its runner stopped before the record's deadline, the new
 *   one started after it, so the take is the later moment) sweeps the record it finds marked there, within
 *   `HANDOFF_BOUND_MS` of the take, seen in the shard's lock: it held no shard when its timer was first armed, so only
 *   the take arms it (mutant `missed-after-handoff`).
 * - T32-21 Cluster: the same when the runner holding the shard dies (a process of its own, SIGKILL: no release): the
 *   survivor takes the shard within the lease (5 s here; on one node at once, its process judged dead, ticket 123) and
 *   sweeps the record within `HANDOFF_BOUND_MS` of the later of the deadline and the take, the README's promise (it
 *   timed from the take alone, which held only while the take came after the deadline), and within the lease, the
 *   health check and the assignments' refresh, from its settings, and `HANDOFF_BOUND_MS` of the later of the deadline
 *   and the death (mutant `missed-after-expiry`).
 * - T32-22 Cluster: one arm of a runner's sweep (its pass, and its look for the next deadline) reads the marks in a
 *   statement a chunk of shards (`DUE_CHUNK`, 500), never one a shard: on the default 300 shards, two a pass (handoff
 *   10b: 600 a pass before, measured; mutant `per-shard-statements`).
 * - T32-23 Cluster: the SQLite store's index over 1200 shards, three chunks, marks due in each with deadlines crossing
 *   them: the marks due earliest first across the chunks, up to the limit, the skipped left out, and the earliest
 *   deadline the least of the chunks', a statement a chunk (mutants `due-first-chunk-only`, `earliest-first-chunk-only`).
 * - T32-24 Cluster: a plain call reads its `~callee/` once, as its entity starts, never again at its end (handoff
 *   10b; mutant `stamp-reads-callee`).
 * - T32-25, the index Cluster sweeps by, in memory and in SQLite: 450 marks due over three shards, their deadlines
 *   interleaved, two skipped: the first batch is the earliest 200 by deadline and then handle, the same on both
 *   (decision 646; mutants `memory-shard-major`, `sqlite-shard-major`).
 * - T32-18 parity (decision 391) over HTTP: a stream's record gone under it mid-stream (T32-12's lapse) ends with the
 *   404's body as its end line, tagged ReceiptNotFound, and `Http.provider` fails the call with it after its elements
 *   (memory and SQLite: a caller never lapses, it holds what it was given, T32-11).
 * - T32-26 over HTTP (decision 517): an attach past its bound answers "still running", its invocation running on, and
 *   `Http.provider` attaches again to the end, a stream's elements each once.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero (`SHEM_T32_ONLY`: some alone).
 */
import assert from "node:assert/strict"
import { Context, Deferred, Duration, Effect, Exit, Fiber, Layer, Logger, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { type ChildProcess, spawn } from "node:child_process"
import { openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Actor, Call, Fn, Http, Invocation, Method, ShemProvider } from "shem"
import { AttachBound } from "shem/provider"
import { calibrated, calibration, deadlineIn, stall } from "shem/test-clock"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"
import { written } from "./writes.js"
import { Desk, desk } from "./ticket32-app.js"

/** T32-26's gate: a function whose call ends only once the test opens the gate, so a call held on it is still
 *  running when its attach answers, whatever the machine's speed (the premise is a state, not a time). */
const gate = { open: Promise.resolve(), opened: true, release: () => {} }
const closeGate = () => { gate.opened = false; gate.open = new Promise<void>((r) => { gate.release = () => { gate.opened = true; r() } }) }
const Gate = Fn.define("t32.gate", {})
const gateFn = Fn.implement(Gate)(() => Effect.promise(() => gate.open))
/** T32-26's actor: `slow` ends with 42, and `drip` emits 1, then 2 and "done", each once the gate is open. */
const Held = Actor.define("t32held", {
  methods: { slow: { result: Schema.Number }, drip: { emits: Schema.Number, result: Schema.String } }
})
const held = Actor.implement(Held)({
  methods: {
    slow: Method.implement(Held.methods.slow)({
      calls: { g: Call.one(Gate) },
      on: { start: ({ request }) => [request.g(undefined)], response: { g: ({ succeed }) => [succeed(42)] } }
    }),
    drip: Method.implement(Held.methods.drip)({
      calls: { g: Call.one(Gate) },
      on: { start: ({ emit, request }) => [emit(1), request.g(undefined)], response: { g: ({ emit, succeed }) => [emit(2), succeed("done")] } }
    })
  }
})

let failed = false
/** `SHEM_T32_ONLY=<id>[,<id>...]` (e.g. `T32-19`): only the checks of those ids run, each by its name's first word
 *  (the measurement and mutant runners'). */
const only = process.env.SHEM_T32_ONLY?.split(",")
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  if (only !== undefined && !only.includes(name.split(" ")[0]!)) return
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "90 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** The retention every provider here keeps (ms). */
const R = 1000
/** How long T32-8 watches an idle runner for a pass (ms): a window, not a bound; the mutant swept every 500 ms. */
const IDLE_WINDOW_MS = 1500
/** From a record's deadline to its deletion, its timer armed again by its end (T32-19), ms: the Cluster README's
 *  promise, "A record past its deadline is deleted within 1 s of it by the runner that holds its shard". Measured
 *  (ticket 32, 20 runs alone, a private build): 10 13 13 13 13 14 14 14 14 15 15 15 15 16 16 16 17 17 18 19 ms,
 *  median 15, worst 19. */
const REARM_BOUND_MS = 1000
/** From a shard's take by a new runner, or the record's deadline if later (T32-20: a released shard; T32-21: a dead
 *  runner's, once its lease ran out), to the record's deletion by that runner, ms: the Cluster README's promise, "when
 *  the shard changes hands, within 2 s of the later of its deadline and the new runner's taking the shard". Measured
 *  first (ticket 32, 20 runs alone, a private build) when the deadline came about 2.1 s after the first runner's stop
 *  and the take long before it, so from the deadline: 21 22 22 23 23 24 25 26 26 27 27 27 28 31 32 33 35 39 44 48 ms,
 *  median 27, worst 48. T32-20 and T32-21 now time it from the take itself, seen in the shard's lock: to be measured
 *  again so. */
const HANDOFF_BOUND_MS = 2000
/** How far past the next refresh of assignments (`refreshAssignmentsInterval`) a runner up may take a shard released
 *  before (T32-20), ms: the Cluster README's "which comes at the next refresh of assignments ... once the previous
 *  runner releases it". Set from ticket 32's stage 6 samples (the coordinator's approval, 2026-12-19). */
const TAKE_MARGIN_MS = 500
/** How far past the lease, the health check and the refresh of assignments, from its settings, a dead runner's shard
 *  may be taken after its death (T32-21), ms: the Cluster README's "within its lease ..., the health check that finds
 *  it gone ... and the refresh of assignments ... after its death". Set from ticket 32's stage 6 samples (the
 *  coordinator's approval, 2026-12-19). */
const DEAD_TAKE_MARGIN_MS = 500
const retention = Layer.succeed(ShemProvider.ReceiptRetention, Duration.millis(R))

/** A store in memory whose entries a test can read. */
const mapStore = () => {
  const m = new Map<string, string>()
  const store: ShemProvider.Store["Service"] = {
    save: (id, v) => Effect.sync(() => { m.set(id, v) }), load: (id) => m.get(id), remove: (id) => Effect.sync(() => { m.delete(id) }), ids: () => [...m.keys()],
    // (atomic in one process: Cluster records each runner's Shem protocol through it, decision 452)
    swap: (id, expected, next) => Effect.sync(() => { if (m.get(id) !== expected) return false; if (next === undefined) m.delete(id); else m.set(id, next); return true }),
    saveClients: () => Effect.void, loadClients: () => undefined
  }
  return { m, store }
}
type Where = { readonly name: string; readonly layer: (store: ShemProvider.Store["Service"]) => Layer.Layer<never, unknown, never>; readonly cleanup?: () => void }
const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
const dir = tempDir(join(tmpdir(), "shem-ticket32-"))
let dbs = 0
const wheres: ReadonlyArray<Where> = [
  { name: "memory", layer: (store) => ShemProvider.host(desk, held).pipe(Layer.provide(gateFn), Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(retention), Layer.provide(Logger.layer([]))) as never },
  // (SQLite: the store the test reads is the SQLite store itself, read through its own Layer)
  { name: "SQLite", layer: () => ShemProvider.host(desk, held).pipe(Layer.provide(gateFn), Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(join(dir, `shem-${dbs++}.db`))), Layer.provide(retention), Layer.provide(Logger.layer([]))) as never },
  { name: "Cluster", layer: (store) => (ShemProvider.host(desk, held) as Layer.Layer<never, never, any>).pipe(Layer.provide(gateFn), Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.mergeAll(Layer.succeed(ShemProvider.Store, store), MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(retention), Layer.provide(Logger.layer([]))) as never }
]

/** Cluster, its `ShemCall` entities passivated once idle a second (the provider's test hook `callIdle`, read as it
 *  registers them: set while T32-13 builds it). */
let callIdle: string | undefined
const clusterIdle: Where = { name: "Cluster", layer: (store) => Layer.unwrap(Effect.sync(() => { callIdle = "1 second"; return wheres.find((w) => w.name === "Cluster")!.layer(store) })) }

type Env = { readonly ctx: Context.Context<never>; readonly keys: () => ReadonlyArray<string>; readonly scope: Scope.Scope
  /** A submitted invocation's record as its store holds it (its deadline once ended), if it is there. */
  readonly record: (handle: string) => { readonly until?: number } | undefined }
/** A provider of `where` up, and what its store holds. */
const up = (where: Where) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const { m, store } = mapStore()
  const ctx = (yield* Layer.buildWithScope(where.layer(store), scope)) as Context.Context<never>
  // (SQLite: its rows, read from its database file)
  const db = join(dir, `shem-${dbs - 1}.db`)
  const keys = where.name === "SQLite" ? () => sqliteKeys(db) : () => [...m.keys()]
  // (memory and SQLite: `~receipt/<handle>`, the record; Cluster: `~callee/<handle>` marks it, its head `~call/<handle>`
  // holds its deadline)
  const record = (h: string): { readonly until?: number } | undefined => {
    if (where.name === "SQLite") { const v = sqliteRecord(db, h); return v === undefined ? undefined : JSON.parse(v) }
    if (where.name === "memory") { const v = m.get(`~receipt/${h}`); return v === undefined ? undefined : JSON.parse(v) }
    if (!m.has(`~callee/${h}`)) return undefined
    const head = m.get(`~call/${h}`)
    return head === undefined ? {} : JSON.parse(head)
  }
  return { ctx, keys, scope, record } satisfies Env
})
const sqliteKeys = (db: string): ReadonlyArray<string> => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const d = new DatabaseSync(db)
  try { return (d.prepare("select id from shem_actors union all select '~receipt/' || handle from shem_receipts").all() as Array<{ id: string }>).map((r) => r.id) } finally { d.close() }
}
const sqliteRecord = (db: string, handle: string): string | undefined => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const d = new DatabaseSync(db)
  try { return (d.prepare("select record from shem_receipts where handle = ?").get(handle) as { record: string } | undefined)?.record } finally { d.close() }
}
const sqliteValue = (db: string, id: string): string | undefined => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const d = new DatabaseSync(db)
  try { return (d.prepare("select snapshot from shem_actors where id = ?").get(id) as { snapshot: string } | undefined)?.snapshot } finally { d.close() }
}
/** An attach judged by its record's own deadline, read as it starts: one that starts with the record there and before
 *  its deadline (or with none yet: it runs) must hear its end (`onTime`); one that starts later may find it deleted,
 *  which is right (a loaded machine: a check allows at most a third so). */
const judged = (env: Env, r: { readonly handle: string }) => Effect.gen(function* () {
  const record = env.record(r.handle)
  const onTime = record !== undefined && (record.until === undefined || Date.now() < record.until)
  const x = yield* attach(r)
  if (Exit.isFailure(x)) {
    if (onTime) assert.fail(`an attach before the deadline: ${String(x)}`)
    notFound(x, "an attach after the deadline")
  }
  return { x, onTime, why: record === undefined ? "its record not there" : `${Date.now() - (record.until ?? 0)} ms past its deadline` }
})
const attach = (r: { readonly handle: string }, D: typeof Desk | typeof Held = Desk) => Effect.exit(Effect.flatMap(Invocation.attach(D as typeof Desk)(r as never) as Effect.Effect<unknown, never, any>,
  (call) => Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runCollect(call as never) as Effect.Effect<unknown, unknown>))
const notFound = (exit: Exit.Exit<unknown, unknown>, what: string) => {
  const e = Exit.findErrorOption(exit)
  assert.ok(Option.isSome(e) && e.value instanceof Invocation.ReceiptNotFound, `${what}: ${String(exit)}`)
  return e.value as Invocation.ReceiptNotFound
}
const until = (cond: () => boolean, ms: number, what: string) => Effect.gen(function* () {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) return yield* Effect.die(new Error(`not within ${ms} ms: ${what}`)); yield* Effect.sleep("20 millis") }
})
/** The store entries naming any of these handles. */
const naming = (env: Env, handles: ReadonlyArray<string>) => env.keys().filter((k) => handles.some((h) => k.includes(h)))

const t1 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    yield* c.next()
    const r0 = yield* c.next.submit()
    // (the baseline: one record made and gone, so whatever a first submission leaves for good is in it)
    yield* until(() => naming(env, [r0.handle]).length === 0, 3 * R + 10_000, "the first record deleted")
    const baseline = [...env.keys()].sort()
    // (each attached as soon as it is submitted, judged by its record's deadline)
    const receipts: Array<{ readonly handle: string }> = []
    let late = 0
    const whys: Array<string> = []
    for (let i = 0; i < 20; i++) {
      const t0 = Date.now()
      const r = yield* c.next.submit()
      const took = Date.now() - t0
      receipts.push(r)
      const { x, onTime, why: past } = yield* judged(env, r)
      const why = `${past}, its submission ${took} ms`
      if (Exit.isSuccess(x)) assert.equal(x.value, i + 3)
      if (!onTime) { late++; whys.push(why) }
    }
    assert.ok(late <= 20 / 3, `${late} of 20 attaches started past their deadline: the machine is too loaded for this check (${whys.slice(0, 3).join("; ")})`)
    yield* until(() => naming(env, receipts.map((r) => r.handle)).length === 0, 3 * R + 10_000, "every record deleted")
    assert.deepEqual([...env.keys()].sort(), baseline, "the store is back to its size")
    for (const r of receipts.slice(0, 3)) notFound(yield* attach(r), "an attach after the deletion")
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})

const t2 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    // (its timer starts after its submission does, so it runs until 8R after that at least, and its record is kept
    // until 9R after: an attach starting past R and before 9R is past the retention, and before the deadline; 8R, as
    // a process at nice 19 on a loaded machine took 6.5 s to submit and sleep 1.5 s, 2026-12-15)
    const t0 = Date.now()
    const r = yield* c.slow.submit({ millis: 8 * R })
    yield* Effect.sleep(Duration.millis(R + R / 2))
    const at = Date.now() - t0
    assert.ok(at < 9 * R, `the attach started ${at} ms after the submission, past its deadline: the machine is too loaded for this check`)
    const x = yield* attach(r)
    assert.ok(Exit.isSuccess(x) && x.value === 42, `attached past the retention while it ran: ${String(x)}`)
    yield* until(() => naming(env, [r.handle]).length === 0, 3 * R + 10_000, "the record deleted after its end's retention")
    notFound(yield* attach(r), "after the deletion")
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})

const t3 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const r = yield* c.next.submit()
    const e = notFound(yield* attach({ actor: r.actor, method: "next", handle: "c-never" } as never), "never submitted")
    assert.deepEqual([e.actor.actor, e.method, e.handle], ["t32desk", "next", "c-never"])
    notFound(yield* attach({ actor: r.actor, method: "other", handle: r.handle } as never), "another method's handle")
    notFound(yield* attach({ actor: r.actor, method: "count", handle: "c-never" } as never), "a stream's, never submitted")
    yield* judged(env, r)
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})

const t4 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  const handle = yield* Effect.provide(Http.handler(Desk), env.ctx)
  const post = (path: string) => Effect.promise(async () => { const res = await handle(new Request(`http://t32.test${path}`, { method: "POST" })); return { status: res.status, text: await res.text() } })
  const k = encodeURIComponent("arg:")
  const one = yield* post(`/t32desk/${k}/next/receipts/c-never`)
  assert.equal(one.status, 404, one.text)
  assert.deepEqual(JSON.parse(one.text), { error: { _tag: "ReceiptNotFound", actor: { actor: "t32desk", key: "arg:" }, method: "next", handle: "c-never" } })
  const stream = yield* post(`/t32desk/${k}/count/receipts/c-never`)
  assert.equal(stream.status, 404, stream.text)
  const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://t32.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const rs = yield* c.count.submit({ to: 2 })
    const { x: xs } = yield* judged(env, rs)
    if (Exit.isSuccess(xs)) assert.deepEqual(Array.from(xs.value as Iterable<number>), [1, 2])
    notFound(yield* attach({ actor: rs.actor, method: "next", handle: "c-never" } as never), "through Http.provider")
    yield* until(() => naming(env, [rs.handle]).length === 0, 3 * R + 10_000, "the stream's record deleted")
    notFound(yield* attach(rs), "a stream's after the deletion, through Http.provider")
  }).pipe(Effect.provide(client))
  yield* Scope.close(env.scope, Exit.void)
})

/** The in-process bookkeeping of a Cluster provider in `ctx` (tests only, not API). */
const clusterTesting = (ctx: Context.Context<never>) => ((Context.get(ctx as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider) as unknown as Record<symbol, { readonly testing: { readonly sweeps: { taken: number; deleted: number; refused: number; held: number; passes: number }; readonly resident: ReadonlySet<string>; readonly looks: number } }>)[Symbol.for("shem/internal/system")]!).testing

const t6 = (where: Where) => Effect.gen(function* () {
  // (deletion lagging, as on a loaded machine: a store whose removals do nothing yet)
  const { m, store } = mapStore()
  const lagging: ShemProvider.Store["Service"] = { ...store, remove: () => Effect.void }
  const scope = yield* Scope.make()
  const ctx = (yield* Layer.buildWithScope(where.layer(lagging), scope)) as Context.Context<never>
  const stamped = (h: string): number | undefined => {
    const raw = where.name === "memory" ? m.get(`~receipt/${h}`) : m.get(`~call/${h}`)
    return raw === undefined ? undefined : (JSON.parse(raw) as { readonly until?: number }).until
  }
  yield* Effect.gen(function* () {
    const r = yield* Actor.client(Desk)().next.submit()
    yield* until(() => stamped(r.handle) !== undefined, 10_000, "the deadline stamped")
    yield* Effect.sleep(Duration.millis(Math.max(0, stamped(r.handle)! - Date.now()) + 50))
    assert.ok(stamped(r.handle) !== undefined, "the record is still stored past its deadline")
    notFound(yield* attach(r), "an attach past the deadline, the record still stored")
  }).pipe(Effect.provide(ctx))
  yield* Scope.close(scope, Exit.void)
})

const t7 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const short = yield* Invocation.withRetention(c.next.submit(), "200 millis")
    const long = yield* Invocation.withRetention(c.next.submit(), "30 days")
    yield* until(() => env.record(short.handle)?.until !== undefined || env.record(short.handle) === undefined, 10_000, "the short one stamped")
    yield* until(() => env.record(long.handle)?.until !== undefined, 10_000, "the long one stamped")
    const now = Date.now()
    assert.ok(Math.abs(env.record(long.handle)!.until! - (now + 7 * 24 * 60 * 60_000)) < 10_000, `the long one capped at 7 days: ${env.record(long.handle)!.until! - now} ms on`)
    // (the short one goes before the provider's own retention would let it)
    yield* until(() => naming(env, [short.handle]).length === 0, R + 10_000, "the short one deleted after its own retention")
    notFound(yield* attach(short), "the short one after its retention")
    assert.ok(Exit.isSuccess(yield* attach(long)), "the long one still attaches")
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})

const t8 = Effect.gen(function* () {
  // (what the provider reads of the records kept: each head's load, counted, while only others come due)
  const { m, store } = mapStore()
  const loads = new Map<string, number>()
  const counted: ShemProvider.Store["Service"] = { ...store, load: (id) => { loads.set(id, (loads.get(id) ?? 0) + 1); return store.load(id) } }
  const scope = yield* Scope.make()
  const ctx = (yield* Layer.buildWithScope(wheres.find((w) => w.name === "Cluster")!.layer(counted), scope)) as Context.Context<never>
  const t = clusterTesting(ctx)
  const head = (h: string) => { const raw = m.get(`~call/${h}`); return raw === undefined ? undefined : JSON.parse(raw) as { readonly until?: number } }
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const KEPT = 150, DUE = 15
    const kept: Array<{ readonly handle: string }> = []
    for (let i = 0; i < KEPT; i++) kept.push(yield* Invocation.withRetention(c.next.submit(), "1 hour"))
    yield* until(() => kept.every((r) => head(r.handle)?.until !== undefined), 20_000, "the kept ones stamped")
    // (their entities idle: what they read as they ran is in already)
    yield* Effect.sleep("1 second")
    const keptLoads = () => kept.reduce((n, r) => n + (loads.get(`~call/${r.handle}`) ?? 0), 0)
    const loadsBefore = keptLoads()
    const before = t.sweeps.taken
    const due: Array<{ readonly handle: string }> = []
    for (let i = 0; i < DUE; i++) due.push(yield* Invocation.withRetention(c.next.submit(), "100 millis"))
    yield* until(() => due.every((r) => !m.has(`~call/${r.handle}`) && !m.has(`~callee/${r.handle}`)), 20_000, "the due ones deleted")
    // (then nothing due for an hour: no pass while the window lasts, the timer armed for the kept ones' deadline)
    const passes = t.sweeps.passes
    yield* Effect.sleep(Duration.millis(IDLE_WINDOW_MS))
    assert.equal(t.sweeps.passes - passes, 0, `the sweep made ${t.sweeps.passes - passes} passes in ${IDLE_WINDOW_MS} ms with nothing due`)
    assert.ok(t.sweeps.taken - before <= DUE, `the sweeps took ${t.sweeps.taken - before} records for ${DUE} due among ${KEPT + DUE}`)
    assert.equal(keptLoads() - loadsBefore, 0, `the sweeps read the records kept ${keptLoads() - loadsBefore} times`)
    assert.ok(kept.every((r) => head(r.handle) !== undefined), "the others kept")
  }).pipe(Effect.provide(ctx))
  yield* Scope.close(scope, Exit.void)
})

const t9 = Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "t9.db")
  yield* Layer.build(ShemCluster.sqliteStore(file))
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const d = new DatabaseSync(file)
  try {
    // (the statements of one chunk of three shards, as the store makes them: each shard looked up in the index, never
    // the table scanned; the marks found sorted by deadline across the shards, a temporary b-tree over those only)
    const q = ShemCluster.dueQueriesForTesting
    const shards = ["default:1", "default:2", "default:3"]
    for (const [what, sql, args] of [["due", q.dueSql(3), [...shards, Date.now(), 200]], ["earliest", q.firstSql(3), [...shards, 1]]] as const) {
      const plan = (d.prepare(`explain query plan ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail)
      assert.ok(plan.some((x) => /INDEX shem_due_shard_until \(shard=\?/.test(x)) && !plan.some((x) => /^SCAN shem_due/.test(x)), `the sweep's ${what} plan: ${plan.join("; ")}`)
    }
  } finally { d.close() }
}))

/** Whether this process's lock operations are held back (the provider's lease test hook). */
let blocked = false
/** Whether this process's receipt callers' renewals are held back (as from a runner gone). */
let renewBlocked = false
/** The file whose reads of the sweep's marks (`select ... from shem_due`) are counted, `dueReads` (T32-22, T32-23):
 *  each statement the provider prepares on it watched, through the provider's test hook `opened`. */
let dueWatched: string | undefined
const dueReads = { n: 0 }
const watchDue = (db: import("node:sqlite").DatabaseSync) => {
  const prepare = db.prepare.bind(db)
  db.prepare = ((sql: string) => {
    const s = prepare(sql)
    if (/^\s*select\b[^;]*\bfrom shem_due\b/i.test(sql)) {
      const all = s.all.bind(s), get = s.get.bind(s)
      s.all = ((...a: Array<never>) => { dueReads.n++; return all(...a) }) as typeof s.all
      s.get = ((...a: Array<never>) => { dueReads.n++; return get(...a) }) as typeof s.get
    }
    return s
  }) as typeof db.prepare
}
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { blockLocks: () => blocked, blockRenew: () => renewBlocked, callIdle: () => callIdle,
  // (the due index is read on the store's reads' connection, ticket 443)
  opened: (path: string, _db: unknown, reads: import("node:sqlite").DatabaseSync | undefined) => { if (path === dueWatched && reads !== undefined) watchDue(reads) } }
const t10 = Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "t10.db")
  const port = yield* Effect.promise(() => portBlock(1))
  const ctx = (yield* Layer.build((ShemCluster.host({ actors: [desk], sqlite: file, runner: { port } }) as unknown as Layer.Layer<never>).pipe(Layer.provide(retention), Layer.provide(Logger.layer([]))))) as Context.Context<never>
  const t = clusterTesting(ctx)
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const read = <A>(f: (db: import("node:sqlite").DatabaseSync) => A): A => { const db = new DatabaseSync(file); try { db.exec("pragma busy_timeout = 5000"); return f(db) } finally { db.close() } }
  const markOf = (h: string) => read((db) => db.prepare("select shard, until from shem_due where handle = ?").get(h) as { shard: string; until: number } | undefined)
  const stored = (h: string) => read((db) => (db.prepare("select count(*) as n from shem_actors where id = ? or id = ?").get(`~call/${h}`, `~callee/${h}`) as { n: number }).n)
  yield* Effect.gen(function* () {
    const r = yield* Invocation.withRetention(Actor.client(Desk)().next.submit(), "1500 millis")
    yield* until(() => markOf(r.handle) !== undefined, 20_000, "its deadline marked")
    const mark = markOf(r.handle)!
    // (another runner takes the shard: its lock and its generation move on, as its take moves them, while this
    // runner, its lock operations held back as on a file too busy to answer them, still holds it as far as Effect
    // Cluster here knows, for the lease less its margin)
    blocked = true
    yield* written(file, (db) => { db.prepare("update shem_fence set gen = gen + 1, taker = 'elsewhere:1' where shard = ?").run(mark.shard); db.prepare("update cluster_locks set address = 'elsewhere:1' where shard_id = ?").run(mark.shard) })
    const refusedBefore = t.sweeps.refused
    yield* until(() => t.sweeps.refused > refusedBefore, 20_000, "a sweep past the deadline refused")
    assert.equal(t.sweeps.deleted, 0, "no deletion landed")
    assert.equal(stored(r.handle), 2, "the record is kept for the runner holding its shard now")
    assert.ok(markOf(r.handle) !== undefined, "its mark is kept")
    notFound(yield* attach(r), "an attach past the deadline, its record still stored")
  }).pipe(Effect.provide(ctx), Effect.ensuring(Effect.sync(() => { blocked = false })))
}))


/** One arm of a runner's sweep, on the default shards (300, one chunk of the SQLite store's `DUE_CHUNK`): a pass
 *  (`due`) and the look for the next deadline after it (`earliest`), a statement each a chunk, never one a shard
 *  (handoff 10b: 600 a pass, measured, for nothing due). */
const t22 = Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "t22.db")
  dueWatched = file
  const port = yield* Effect.promise(() => portBlock(1))
  const ctx = (yield* Layer.build((ShemCluster.host({ actors: [desk], sqlite: file, runner: { port } }) as unknown as Layer.Layer<never>).pipe(Layer.provide(retention), Layer.provide(Logger.layer([]))))) as Context.Context<never>
  const t = clusterTesting(ctx)
  yield* until(() => t.looks >= 1, 5_000, "the runner's startup look past")
  const chunks = Math.ceil(300 / ShemCluster.dueQueriesForTesting.chunk)
  const passes = t.sweeps.passes, reads = dueReads.n, deleted = t.sweeps.deleted
  yield* Effect.gen(function* () {
    yield* Invocation.withRetention(Actor.client(Desk)().next.submit(), "100 millis")
    yield* until(() => t.sweeps.deleted > deleted, 20_000, "the record swept")
  }).pipe(Effect.provide(ctx))
  const p = t.sweeps.passes - passes, n = dueReads.n - reads
  assert.ok(p >= 1, "no sweep pass")
  // (each pass, then its look: two a chunk; and one look under way as the count began)
  assert.ok(n <= (2 * p + 1) * chunks, `${n} statements read the marks over ${p} sweep passes of ${chunks} chunk(s): more than two a chunk a pass`)
}).pipe(Effect.ensuring(Effect.sync(() => { dueWatched = undefined }))))

/** The SQLite store's index over more shards than one chunk (1200: three of `DUE_CHUNK`), marks due in each, their
 *  deadlines crossing the chunks: the due ones earliest first up to the limit, the skipped left out, and the earliest
 *  deadline the least of all the chunks', a statement a chunk. */
const t23 = Effect.scoped(Effect.gen(function* () {
  const file = join(dir, "t23.db")
  dueWatched = file
  const ctx = yield* Layer.build(ShemCluster.sqliteStore(file))
  const store = Context.get(ctx, ShemProvider.Store) as unknown as Record<symbol, {
    readonly mark: (handle: string, shard: string, until: number) => Effect.Effect<void, unknown>
    readonly due: (shards: ReadonlyArray<string>, now: number, limit: number, skip: ReadonlySet<string>) => ReadonlyArray<{ readonly handle: string; readonly shard: string }>
    readonly earliest: (shards: ReadonlyArray<string>, skip: ReadonlySet<string>) => number | undefined }>
  const index = store[Symbol.for("shem/cluster/due")]!
  const shards = Array.from({ length: 1200 }, (_, i) => `default:${i + 1}`)
  const chunks = Math.ceil(shards.length / ShemCluster.dueQueriesForTesting.chunk)
  assert.equal(chunks, 3, "1200 shards are three chunks")
  const now = Date.now()
  // (one shard in each chunk: 10 in the first, 700 in the second, 1100 in the third)
  const marks: ReadonlyArray<readonly [string, string, number]> = [
    ["a", "default:1100", now - 500], ["b", "default:10", now - 400], ["c", "default:700", now - 300],
    ["d", "default:1100", now - 200], ["e", "default:10", now - 100], ["f", "default:700", now + 1_000], ["g", "default:10", now + 5_000]]
  for (const [h, sh, at] of marks) yield* Effect.orDie(index.mark(h, sh, at))
  const handles = (xs: ReadonlyArray<{ readonly handle: string }>) => xs.map((x) => x.handle)
  const reads = dueReads.n
  assert.deepEqual(index.due(shards, now, 200, new Set()), [
    { handle: "a", shard: "default:1100" }, { handle: "b", shard: "default:10" }, { handle: "c", shard: "default:700" },
    { handle: "d", shard: "default:1100" }, { handle: "e", shard: "default:10" }], "the marks due, earliest first across the chunks")
  assert.equal(dueReads.n - reads, chunks, "a statement a chunk for the marks due")
  assert.deepEqual(handles(index.due(shards, now, 3, new Set())), ["a", "b", "c"], "the marks due up to the limit, earliest first across the chunks")
  assert.deepEqual(handles(index.due(shards, now, 3, new Set(["a", "c"]))), ["b", "d", "e"], "the marks due up to the limit, the skipped left out")
  const before = dueReads.n
  assert.equal(index.earliest(shards, new Set()), now - 500, "the earliest deadline, the least of the chunks'")
  assert.equal(dueReads.n - before, chunks, "a statement a chunk for the earliest deadline")
  assert.equal(index.earliest(shards, new Set(["a", "b", "c", "d", "e"])), now + 1_000, "the earliest deadline not skipped, the least of the chunks'")
}).pipe(Effect.ensuring(Effect.sync(() => { dueWatched = undefined }))))

/** A plain call (not submitted) reads its `~callee/` once, as its entity starts, and never at its end (handoff 10b:
 *  `stamp` read it again at every call's end). */
const t24 = Effect.gen(function* () {
  const { store } = mapStore()
  const reads = { n: 0 }
  const counted: ShemProvider.Store["Service"] = { ...store, load: (id) => { if (id.startsWith("~callee/")) reads.n++; return store.load(id) } }
  const scope = yield* Scope.make()
  const ctx = (yield* Layer.buildWithScope(wheres.find((w) => w.name === "Cluster")!.layer(counted), scope)) as Context.Context<never>
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    yield* c.next()
    const CALLS = 10
    const before = reads.n
    for (let i = 0; i < CALLS; i++) yield* c.next()
    const n = reads.n - before
    assert.ok(n <= CALLS, `${n} reads of a call's ~callee/ over ${CALLS} plain calls: more than one each, its entity's start`)
  }).pipe(Effect.provide(ctx))
  yield* Scope.close(scope, Exit.void)
})

/** The index's surface the sweep uses (`DueIndex`, not API). */
type Due = {
  readonly mark: (handle: string, shard: string, until: number) => Effect.Effect<void, unknown>
  readonly due: (shards: ReadonlyArray<string>, now: number, limit: number, skip: ReadonlySet<string>) => ReadonlyArray<{ readonly handle: string; readonly shard: string }>
}
/** The sweep's batch (`SWEEP_BATCH`). */
const BATCH = 200
/** More marks due than a batch (450), over three shards in turn, their deadlines interleaved across the shards (each
 *  deadline shared by two marks in different shards, so ties are broken by handle): the first batch is the earliest 200
 *  by deadline and then handle, on either store (decision 646; shard by shard, it was the first shard's 150 and the
 *  second's first 50). Two marks are skipped, as the sweep skips those it holds. */
const t25 = (store: "memory" | "SQLite") => Effect.scoped(Effect.gen(function* () {
  const index: Due = store === "memory"
    ? ShemCluster.localDueForTesting(mapStore().store) as unknown as Due
    : (Context.get(yield* Layer.build(ShemCluster.sqliteStore(join(dir, "t25.db"))), ShemProvider.Store) as unknown as Record<symbol, Due>)[Symbol.for("shem/cluster/due")]!
  const shards = ["default:1", "default:2", "default:3"]
  const now = Date.now()
  const N = 450
  const marks = Array.from({ length: N }, (_, i) => ({ handle: `h${String(i).padStart(3, "0")}`, shard: shards[i % shards.length]!, until: now - 10_000 + Math.floor(i / 2) }))
  for (const m of marks) yield* Effect.orDie(index.mark(m.handle, m.shard, m.until))
  const skip = new Set(["h001", "h004"])
  const want = marks.filter((m) => !skip.has(m.handle)).slice(0, BATCH).map((m) => ({ handle: m.handle, shard: m.shard }))
  const got = index.due(shards, now, BATCH, skip)
  assert.equal(got.length, BATCH, `a batch of ${got.length}`)
  assert.deepEqual(got, want, `the first batch is not the earliest ${BATCH} by deadline and then handle, across the shards: it starts ${got.slice(0, 4).map((x) => x.handle).join(", ")}`)
}))

/** The lease of an attached caller (ms; `CALLER_LEASE`). */
const LEASE = 10_000
/** A caller attached to `drip` submitted with a 200 ms retention, parked in its handling of 1 until `release` is
 *  done: what it heard and how it ended, to come; and the receipt. */
const parkedOnDrip = Effect.gen(function* () {
  const r = yield* Invocation.withRetention(Actor.client(Desk)().drip.submit({ millis: 300 }), "200 millis")
  const release = yield* Deferred.make<void>()
  const took = yield* Deferred.make<void>()
  const heard: Array<number> = []
  const done = yield* Effect.forkChild(Effect.exit(Effect.flatMap(Invocation.attach(Desk)(r) as Effect.Effect<unknown, never, any>,
    (call) => Ch.runForEach(call as never, (n: number) => Effect.suspend(() => { heard.push(n); return n === 1 ? Effect.andThen(Deferred.succeed(took, undefined), Deferred.await(release)) : Effect.void })))))
  yield* Deferred.await(took)
  return { r, release, heard, done }
})

const t11 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const t = where.name === "Cluster" ? clusterTesting(env.ctx) : undefined
    const { r, release, heard, done } = yield* parkedOnDrip
    yield* until(() => env.record(r.handle)?.until !== undefined || env.record(r.handle) === undefined, 20_000, "the record's end stamped")
    const deadline = env.record(r.handle)?.until
    const heldBefore = t?.sweeps.held ?? 0
    // (parked for longer than a lease past the deadline: the sweeps that came meanwhile held the record, on Cluster)
    yield* until(() => deadline === undefined || Date.now() > deadline + LEASE + 1_000, 2 * LEASE + 20_000, "a lease past the deadline")
    if (t !== undefined) {
      assert.ok(env.record(r.handle) !== undefined, "the record was deleted though its caller was alive, attached")
      assert.ok(t.sweeps.held > heldBefore, "no sweep held the record")
    }
    yield* Deferred.succeed(release, undefined)
    const x = yield* Fiber.join(done)
    assert.ok(Exit.isSuccess(x), `the caller parked past its lease: ${String(x)}`)
    assert.deepEqual(heard, [1, 2])
    yield* until(() => naming(env, [r.handle]).length === 0, LEASE + 20_000, "the record deleted once its caller left")
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})

/** Cluster: a caller parked, its renewals stopped, until its record is deleted; then, its entity resident or (`idle`)
 *  passivated first, renewing again and released: ReceiptNotFound. */
const lapsed = (idle: boolean) => Effect.gen(function* () {
  const where = idle ? clusterIdle : wheres.find((w) => w.name === "Cluster")!
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const t = clusterTesting(env.ctx)
    const { r, release, heard, done } = yield* parkedOnDrip
    renewBlocked = true
    yield* until(() => env.record(r.handle) === undefined, 2 * LEASE + 20_000, "the record deleted, its caller's renewals stopped")
    if (idle) yield* until(() => !t.resident.has(r.handle), 20_000, "its entity passivated")
    renewBlocked = false
    yield* Deferred.succeed(release, undefined)
    notFound(yield* Fiber.join(done), "a caller returning after its lease lapsed and its record went")
    assert.deepEqual(heard, [1])
    assert.equal(naming(env, [r.handle]).length, 0, "nothing of the record is left")
  }).pipe(Effect.provide(env.ctx), Effect.ensuring(Effect.sync(() => { renewBlocked = false; callIdle = undefined })))
  yield* Scope.close(env.scope, Exit.void)
})

const t19 = Effect.gen(function* () {
  const { m, store } = mapStore()
  const scope = yield* Scope.make()
  const ctx = (yield* Layer.buildWithScope(wheres.find((w) => w.name === "Cluster")!.layer(store), scope)) as Context.Context<never>
  const until_ = (h: string) => { const raw = m.get(`~call/${h}`); return raw === undefined ? undefined : (JSON.parse(raw) as { readonly until?: number }).until }
  // (the runner's startup look past first: that look, holding nothing before, finds every shard taken anew and arms
  // the sweep once, which sweeps whatever is past due then, so it would hide a missing re-arm on a record's end (the
  // mutant timer-not-rearmed was swept so, 785 ms after its deadline, in ticket 32's stage 6); `looks` counts a later
  // look that found shards held and none taken anew. A harness limit: the looks come each second)
  yield* until(() => clusterTesting(ctx).looks >= 1, 5_000, "the runner's startup look past")
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    // (the timer armed for an hour off)
    const far = yield* Invocation.withRetention(c.next.submit(), "1 hour")
    yield* until(() => until_(far.handle) !== undefined, 20_000, "the far one stamped")
    const near = yield* Invocation.withRetention(c.next.submit(), "200 millis")
    yield* until(() => until_(near.handle) !== undefined || !m.has(`~call/${near.handle}`), 20_000, "the near one stamped")
    const deadline = until_(near.handle)
    if (deadline !== undefined) {
      const ms = Math.max(0, deadline - Date.now()) + REARM_BOUND_MS
      yield* until(() => !m.has(`~call/${near.handle}`), ms, `the near one deleted within ${REARM_BOUND_MS} ms of its deadline, the timer armed for the far one`)
      console.log(`# T32-19 the near one deleted ${Date.now() - deadline} ms after its deadline (seen every 20 ms)`)
    }
    assert.ok(m.has(`~call/${far.handle}`), "the far one kept")
  }).pipe(Effect.provide(ctx))
  yield* Scope.close(scope, Exit.void)
})

/** A cluster's SQLite file, read as Sharding and Shem keep it: a record's deadline mark and its shard (`shem_due`),
 *  whether its head is stored, and which runner holds a shard's lock (`cluster_locks`, `host:port`). */
const clusterFile = (file: string) => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const read = <A>(f: (db: import("node:sqlite").DatabaseSync) => A): A => { const db = new DatabaseSync(file); try { db.exec("pragma busy_timeout = 5000"); return f(db) } finally { db.close() } }
  return {
    markOf: (h: string) => read((db) => db.prepare("select until, shard from shem_due where handle = ?").get(h) as { until: number; shard: string } | undefined),
    stored: (h: string) => read((db) => (db.prepare("select count(*) as n from shem_actors where id = ?").get(`~call/${h}`) as { n: number }).n),
    // (no table yet: no runner has taken a lock)
    lockOf: (shard: string) => { try { return read((db) => (db.prepare("select address from cluster_locks where shard_id = ?").get(shard) as { address?: string } | undefined)?.address) } catch { return undefined } }
  }
}
/** What bounds a shard's changing hands, in ms, under `settings` over `ShemCluster.shardingDefaults` (what a runner
 *  given them runs at): the lease of a shard's lock, its refresh, the runners' health check, the assignments' refresh. */
const handoverOf = (settings: ShemCluster.ShardingSettings) => {
  const all = { ...ShemCluster.shardingDefaults, ...settings }
  const ms = (d: unknown) => Duration.toMillis(Duration.fromInputUnsafe(d as Duration.Input))
  return { lease: ms(all.shardLockExpiration), lockRefresh: ms(all.shardLockRefreshInterval), health: ms(all.runnerHealthCheckInterval), refresh: ms(all.refreshAssignmentsInterval) }
}
/** Until the record `handle` is gone, looked at every 20 ms for at most `ms` (failing in `what`'s words): when it went,
 *  and when `by` was first seen holding the lock of its `shard` (a take between two looks: the earlier, the stricter). */
const takenThenGone = (f: ReturnType<typeof clusterFile>, handle: string, shard: string, by: string, ms: number, what: string) => Effect.gen(function* () {
  const end = Date.now() + ms
  let taken: number | undefined
  let looked = Date.now()
  for (;;) {
    const now = Date.now()
    if (taken === undefined && f.lockOf(shard) === by) taken = now
    if (f.stored(handle) === 0) {
      if (taken === undefined && f.lockOf(shard) === by) taken = looked
      return { gone: now, taken }
    }
    if (now > end) return yield* Effect.die(new Error(`not within ${ms} ms: ${what}`))
    looked = now
    yield* Effect.sleep("20 millis")
  }
})

const t20 = Effect.gen(function* () {
  const file = join(dir, "t20.db")
  const base = yield* Effect.promise(() => portBlock(2))
  const hostOn = (port: number) => (ShemCluster.host({ actors: [desk], sqlite: file, runner: { port } }) as unknown as Layer.Layer<never>).pipe(Layer.provide(retention), Layer.provide(Logger.layer([])))
  const f = clusterFile(file)
  // (the first runner, alone, holds every shard: the record is made there, its deadline a few seconds off)
  const first = yield* Scope.make()
  const a = (yield* Layer.buildWithScope(hostOn(base), first)) as Context.Context<never>
  // (the deadline 10 s off, so the first runner stops before it: its stop (Scope.close) measured 1740 ms alone and
  // 2365 ms at load 6.7 beside Cluster's suite, and overran a 4 s deadline at load 6 to 9, about 4.1 and 5.8 s, ticket 32's
  // full window 2026-12-20; the setup, not the bound, which runs from the take)
  const r = yield* Invocation.withRetention(Actor.client(Desk)().next.submit(), "10 seconds").pipe(Effect.provide(a))
  yield* until(() => f.markOf(r.handle) !== undefined, 20_000, "its deadline marked")
  const { until: deadline, shard } = f.markOf(r.handle)!
  // (it stops before the deadline, releasing its shards; none holds the shard as the deadline passes, so the record
  // stays: the second runner, started only then, takes a released shard after the deadline, the later moment, so the
  // take itself is what the bound is timed from)
  const stopping = Date.now()
  yield* Scope.close(first, Exit.void)
  const stopped = Date.now()
  assert.ok(stopped < deadline, `the control: the setup's stop of the first runner took ${stopped - stopping} ms, past the record's deadline by ${stopped - deadline} ms, so it may have swept the record itself (no verdict on the bound)`)
  yield* Effect.sleep(Duration.millis(Math.max(0, deadline - Date.now()) + 20))
  assert.equal(f.stored(r.handle), 1, "the control: the record stays past its deadline while no runner holds its shard")
  // (the second runner holds no shard when its timer is first armed, so only the take arms it)
  const second = yield* Scope.make()
  const b = (yield* Layer.buildWithScope(hostOn(base + 1), second)) as Context.Context<never>
  const up_ = Date.now()
  // (how long a shard no runner holds may wait for one: the cluster's own first-call bound, `startBoundOf`, a harness
  // limit; the promise is the bound after the take)
  const { gone, taken } = yield* takenThenGone(f, r.handle, shard, `localhost:${base + 1}`, ShemCluster.startBoundOf(undefined) + HANDOFF_BOUND_MS,
    `the record deleted by the runner that took its shard (released ${deadline - stopped} ms before its deadline)`)
  assert.ok(taken !== undefined, "the control: the second runner was never seen holding the shard, yet the record went")
  console.log(`# T32-20 the released shard taken ${taken - up_} ms after the second runner was up (${taken - deadline} ms after the deadline); the record deleted ${gone - taken} ms after the take (seen every 20 ms)`)
  const defaults = handoverOf({})
  assert.deepEqual({ lease: defaults.lease, health: defaults.health, refresh: defaults.refresh }, README_DEFAULTS, "the control: shardingDefaults gives the lease, health check and refresh the Cluster README names")
  const { refresh } = defaults
  assert.ok(taken - up_ <= refresh + TAKE_MARGIN_MS, `the released shard taken at the next refresh of assignments: within ${refresh} + TAKE_MARGIN_MS ${TAKE_MARGIN_MS} ms of the runner up (${taken - up_} ms)`)
  assert.ok(gone - taken <= HANDOFF_BOUND_MS, `the record deleted by the runner that took its shard, within ${HANDOFF_BOUND_MS} ms of the take (${gone - taken} ms)`)
  // (its mark removed once the record's removals have landed, the same promise's bound from the take: the commits are
  // made off the loop, ticket 443, so the record may be seen gone before its mark is)
  yield* until(() => f.markOf(r.handle) === undefined, Math.max(0, taken + HANDOFF_BOUND_MS - Date.now()), "its mark gone within HANDOFF_BOUND_MS of the take")
  void b
  yield* Scope.close(second, Exit.void)
})

/** T32-21's sharding: a 5 s lease (`runner` refuses one no longer than its 3 s margin and the lock refresh together),
 *  so a dead runner's shard changes hands in seconds; the rest `shardingDefaults`' own, taken from it (not spelled
 *  out), so the check runs at the defaults the README names. */
const T21_SHARDING: ShemCluster.ShardingSettings = {
  shardLockRefreshInterval: ShemCluster.shardingDefaults.shardLockRefreshInterval,
  runnerHealthCheckInterval: ShemCluster.shardingDefaults.runnerHealthCheckInterval,
  refreshAssignmentsInterval: ShemCluster.shardingDefaults.refreshAssignmentsInterval,
  shardLockExpiration: "5 seconds"
}
/** The defaults the Cluster README's promise names, in ms: the lease (`DEFAULT_LEASE`, 15 s), the health check (2 s),
 *  the refresh of assignments (1 s); T32-20 checks `shardingDefaults` still gives them, so the promise and the checks
 *  cannot drift apart. */
const README_DEFAULTS = { lease: 15_000, health: 2_000, refresh: 1_000 }
/** T32-21's runner processes, killed at the latest as this process exits. */
const children: Array<ChildProcess> = []
process.on("exit", () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL") })

const t21 = Effect.gen(function* () {
  const file = join(dir, "t21.db")
  const base = yield* Effect.promise(() => portBlock(2))
  const f = clusterFile(file)
  // (the runner that dies: a process of its own (test/ticket32-runner.ts), alone on the file, so it holds every shard;
  // its submission kept 3 s after its end, well inside the lease, so the take, not the deadline, is the later moment)
  const log = join(dir, "t21-runner.log")
  const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "ticket32-runner.js"), file, String(base), JSON.stringify(T21_SHARDING), "3000"],
    { stdio: ["ignore", openSync(log, "w"), openSync(log, "a")] })
  children.push(child)
  const said = () => { try { return readFileSync(log, "utf8") } catch { return "" } }
  yield* until(() => /submitted \S+/.test(said()) || child.exitCode !== null, 60_000, "the runner process's submission")
  const handle = /submitted (\S+)/.exec(said())?.[1]
  assert.ok(handle !== undefined, `the control: the runner process submitted nothing: ${said().slice(-400)}`)
  yield* until(() => f.markOf(handle) !== undefined, 20_000, "its deadline marked")
  const { until: deadline, shard } = f.markOf(handle)!
  // (SIGKILL: nothing of its stop runs, no finalizer, no release of its locks, no unregistering)
  child.kill("SIGKILL")
  const died = Date.now()
  yield* until(() => child.signalCode !== null, 5_000, "the runner process gone")
  assert.ok(died < deadline, `the control: the runner died ${died - deadline} ms after the deadline, so it may have swept the record itself`)
  assert.equal(f.lockOf(shard), `localhost:${base}`, "the control: the dead runner's lock on the shard stays (nothing released it)")
  assert.equal(f.stored(handle), 1, "the control: the record is there when its runner dies")
  // (the survivor, on the same settings, started now: it takes the shard once the dead runner's lease has run out)
  const second = yield* Scope.make()
  const hostOn = (port: number) => (ShemCluster.host({ actors: [desk], sqlite: file, runner: { port }, sharding: T21_SHARDING }) as unknown as Layer.Layer<never>).pipe(Layer.provide(retention), Layer.provide(Logger.layer([])))
  const b = (yield* Layer.buildWithScope(hostOn(base + 1), second)) as Context.Context<never>
  // (from the death, the shard is taken within the lease (its lock last refreshed before the death), the health check
  // that finds the runner gone, and the assignments' refresh that hands its shard on; then the promise's 2 s)
  const { lease, health, refresh } = handoverOf(T21_SHARDING)
  const bound = lease + health + refresh + HANDOFF_BOUND_MS
  // (the wait, a harness limit, the cluster's own first-call bound on these settings, `startBoundOf`: a take later than
  // the promise is judged below, in its own words, not cut off here)
  const { gone, taken } = yield* takenThenGone(f, handle, shard, `localhost:${base + 1}`, Math.max(deadline, died) - Date.now() + ShemCluster.startBoundOf(T21_SHARDING) + HANDOFF_BOUND_MS,
    "the record deleted by the runner that took its shard after its holder died")
  assert.ok(taken !== undefined, "the control: the survivor was never seen holding the shard, yet the record went")
  console.log(`# T32-21 the dead runner's shard taken ${taken - died} ms after its death (lease ${lease} ms); the record deleted ${gone - Math.max(deadline, died)} ms after the later of its deadline and the death, ${gone - taken} ms after the take (deadline ${deadline - died} ms after the death; seen every 20 ms)`)
  assert.ok(taken - died <= lease + health + refresh + DEAD_TAKE_MARGIN_MS, `the dead runner's shard taken within the lease, the health check and the refresh: ${lease} + ${health} + ${refresh} + DEAD_TAKE_MARGIN_MS ${DEAD_TAKE_MARGIN_MS} ms of its death (${taken - died} ms)`)
  assert.ok(gone - Math.max(deadline, died) <= bound, `the record deleted by the runner that took its shard after its holder died, within ${bound} ms of the later of its deadline and the death (lease ${lease} + health check ${health} + assignments ${refresh} + HANDOFF_BOUND_MS ${HANDOFF_BOUND_MS}; ${gone - Math.max(deadline, died)} ms)`)
  // (the README's promise: from the later of the record's deadline and the take; a dead runner's shard is taken at
  // once once its process is judged dead, ticket 123, before the deadline, and the sweep waits for the deadline)
  assert.ok(gone - Math.max(taken, deadline) <= HANDOFF_BOUND_MS, `the record deleted by the runner that took its shard after its holder died, within ${HANDOFF_BOUND_MS} ms of the later of its deadline and the take (${gone - Math.max(taken, deadline)} ms; ${gone - taken} ms after the take)`)
  // (its mark removed once the record's removals have landed, within the promise's bound: T32-20)
  yield* until(() => f.markOf(handle) === undefined, Math.max(0, Math.max(taken, deadline) + HANDOFF_BOUND_MS - Date.now()), "its mark gone within HANDOFF_BOUND_MS of the later of its deadline and the take")
  void b
  yield* Scope.close(second, Exit.void)
})

/**
 * T32-18 parity (decision 391) over HTTP: a re-attached stream whose record goes under it mid-stream (its caller's
 * renewals stopped, as T32-12) answers as on every provider: 200, the elements it had, then the 404's body as its end
 * line, `{"error":{"_tag":"ReceiptNotFound",...}}`; and `Http.provider` fails the call with `ReceiptNotFound` after
 * those elements. Two re-attaches over `Http.handler`, one read raw and one through `Http.provider`, each body left
 * unread until the record is gone, so the handler waits with 2 for room, before 3 is there. Without the core's line
 * (code/shem's Http.ts) the end line is a defect, and this fails.
 */
const lapsedHttp = Effect.gen(function* () {
  const env = yield* up(wheres.find((w) => w.name === "Cluster")!)
  yield* Effect.gen(function* () {
    const handle = yield* Http.handler(Desk)
    const r = yield* Invocation.withRetention(Actor.client(Desk)().trickle.submit({ millis: 300 }), "200 millis")
    const url = `http://t32.test/t32desk/${encodeURIComponent(r.actor.key)}/trickle/receipts/${encodeURIComponent(r.handle)}`
    const raw = yield* Effect.promise(() => handle(new Request(url, { method: "POST" })))
    assert.equal(raw.status, 200)
    // (through Http.provider: its response's body read only once the gate opens)
    let open = () => {}
    const gate = new Promise<void>((ok) => { open = ok })
    const gated = async (i: unknown, init?: RequestInit) => {
      const res = await handle(new Request(i as string, init))
      if (res.body === null) return res
      const reader = res.body.getReader()
      const body = new ReadableStream<Uint8Array>({ async pull(c) { await gate; const { done, value } = await reader.read(); if (done) c.close(); else c.enqueue(value) } }, { highWaterMark: 0 })
      return new Response(body, { status: res.status, headers: res.headers })
    }
    const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://t32.test", { fetch: gated as never })))
    const heard: Array<number> = []
    const viaProvider = yield* Effect.forkChild(Effect.exit(Effect.flatMap(Invocation.attach(Desk)(r) as Effect.Effect<unknown, never, any>,
      (call) => Ch.runForEach(call as never, (n: number) => Effect.sync(() => { heard.push(n) }))).pipe(Effect.provide(client))))
    yield* until(() => env.record(r.handle)?.until !== undefined || env.record(r.handle) === undefined, 20_000, "the invocation's end stamped")
    renewBlocked = true
    yield* until(() => env.record(r.handle) === undefined, 2 * LEASE + 20_000, "the record deleted, its callers' renewals stopped")
    renewBlocked = false
    open()
    const lines = (yield* Effect.promise(() => raw.text())).trim().split("\n").map((l) => JSON.parse(l))
    assert.deepEqual(lines, [{ element: 1 }, { element: 2 }, { error: { _tag: "ReceiptNotFound", actor: { actor: "t32desk", key: r.actor.key }, method: "trickle", handle: r.handle } }])
    const x = yield* Fiber.join(viaProvider)
    assert.deepEqual(heard, [1, 2], "the elements before the lapse, through Http.provider")
    const e = notFound(x as Exit.Exit<unknown, unknown>, "a stream's record gone under it, through Http.provider")
    assert.deepEqual([e.actor.actor, e.method, e.handle], ["t32desk", "trickle", r.handle])
  }).pipe(Effect.provide(env.ctx), Effect.ensuring(Effect.sync(() => { renewBlocked = false })))
  yield* Scope.close(env.scope, Exit.void)
})

/** How many times `once` ran on the desk: its `next` count, read by one more `next`. */
const runs = Effect.map(Actor.client(Desk)().next(), (n) => n - 1)
/** Exactly once for retries (parity with Golem's outside retries, scripts/outside-retry.mjs there): here a caller
 *  retries by attaching its receipt. */
const t14 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const r = yield* Actor.client(Desk)().once.submit({ millis: 4 * R })
    const first = yield* Effect.forkChild(attach(r))
    yield* Effect.sleep(Duration.millis(R))
    const retry = yield* attach(r)
    const a = yield* Fiber.join(first)
    assert.ok(Exit.isSuccess(retry) && retry.value === 7, `the retry: ${String(retry)}`)
    assert.ok(Exit.isSuccess(a) && a.value === 7, `the first: ${String(a)}`)
    // (its `next` to itself is a trigger: counted once it has landed)
    assert.equal(yield* runs, 1, "one run for a call and its retry")
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})
const t15 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const r = yield* Actor.client(Desk)().once.submit({ millis: R / 4 })
    const first = yield* attach(r)
    assert.ok(Exit.isSuccess(first) && first.value === 7, `the first attach: ${String(first)}`)
    // (the retry judged by its record's own deadline, as stamped, not by the wall clock since the end: read once the first
    // attach heard the end, so a record deleted early is caught, not taken for one past its deadline. A retry that starts
    // before the deadline must hear the same outcome; one a loaded process started past it, or with the deadline not
    // readable (the record gone already), is no retry within the retention, and gives no verdict (decision 1170), where
    // it failed as ReceiptNotFound, ticket 457)
    const deadline = env.record(r.handle)?.until
    const started = Date.now()
    const retry = yield* attach(r)
    if (deadline === undefined || started >= deadline) {
      if (Exit.isFailure(retry)) assert.fail(`no verdict: the retry began ${deadline === undefined ? "with its record's deadline not readable once the first attach heard the end" : `${started - deadline} ms past its record's deadline`}, so it is not a retry within the retention (${R} ms)`)
    } else assert.ok(Exit.isSuccess(retry) && retry.value === 7, `the retry within the retention, begun ${deadline - started} ms before its record's deadline: ${String(retry)}`)
    if (Exit.isSuccess(retry)) assert.equal(retry.value, 7, "the retry's outcome")
    assert.equal(yield* runs, 1, "one run for a call and its retry after its end")
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})
const t16 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const r = yield* Actor.client(Desk)().once.submit({ millis: R / 4 })
    const first = yield* attach(r)
    assert.ok(Exit.isSuccess(first) && first.value === 7, String(first))
    // (retries timed around the record's deletion: each hears the end or ReceiptNotFound, none runs it again)
    const retries = yield* Effect.forEach([0, R / 2, R - 20, R, R + 20, 2 * R], (at) => Effect.andThen(Effect.sleep(Duration.millis(at)), attach(r)), { concurrency: "unbounded" })
    for (const x of retries) if (Exit.isFailure(x)) notFound(x, "a retry at the deletion"); else assert.equal(x.value, 7)
    yield* until(() => naming(env, [r.handle]).length === 0, 3 * R + 10_000, "the record deleted")
    notFound(yield* attach(r), "a retry after the deletion")
    assert.equal(yield* runs, 1, "one run for a call and its retries around its record's deletion")
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})

/** T32-17's bound past a long turn's end (ms), the same on every provider (shem/test/receipt-retention.ts's
 *  `ATTACH_PAST_TURN`, where it is measured), and its long turn, ended by the clock at its deadline (ticket 405: the
 *  mutant `calibrated`, `SHEM_CLOCK_MUTANT`, sizes it as before, and under `SHEM_PLANT_STALL=t32-17:<ms>` comes out
 *  short and is refused). */
const ATTACH_PAST_TURN = 1_000, LONG_TURN = 200
const t17 = (where: Where) => Effect.gen(function* () {
  const env = yield* up(where)
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    // (kept a minute: the long turn, its handler run more than once, outlasts the retention here)
    const r = yield* Invocation.withRetention(c.next.submit(), "1 minute")
    assert.ok(Exit.isSuccess(yield* attach(r)))
    // (the long turn: `spinTo`, ended by the clock at its deadline; under the mutant `calibrated`, as before, rounds of
    // `spin` sized from a calibrating spin timed from outside, the planted slow machine stopping it there)
    const cal = calibrated() ? calibration(50) : undefined
    if (cal) { cal.begin(); stall("t32-17"); yield* c.spin({ rounds: cal.rounds }); cal.end() } else stall("t32-17")
    const began = Date.now()
    const turn = yield* Effect.forkChild(Effect.map(cal ? c.spin({ rounds: cal.for(LONG_TURN) }) : c.spinTo({ until: deadlineIn(LONG_TURN) }), () => Date.now()))
    yield* Effect.sleep(Duration.millis(LONG_TURN / 10))
    const x = yield* attach(r)
    const answered = Date.now()
    const ended = yield* Fiber.join(turn)
    assert.ok(Exit.isSuccess(x), String(x))
    // (its premise: the turn was long, as long as it was asked to be)
    assert.ok(ended - began >= LONG_TURN, `the long turn lasted ${ended - began} ms, not ${LONG_TURN}${cal ? ` (calibrated: a round ${cal.perRound().toFixed(1)} ms)` : ""}`)
    console.log(`# an attach during a long turn: answered ${answered - ended} ms after the turn's end`)
    assert.ok(answered <= ended + ATTACH_PAST_TURN, `the attach answered ${answered - ended} ms after the long turn ended (bound ${ATTACH_PAST_TURN} ms)`)
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
})

/**
 * T32-26 (decision 517): over `Http.handler` on the provider, an attach past its bound (`AttachBound`, here 300 ms)
 * answers "still running", its invocation running on (Cluster's attach sends nothing when it leaves): 202 for `slow`,
 * a stream's last line after its first element for `drip`; `Http.provider` attaches again until the end: 42, and
 * `drip`'s 1 and 2 each once, then "done". Every call is `Held`'s, held on the gate until the test opens it: the
 * raw attaches answer while their calls cannot have ended (a premise asserted by name), and `Http.provider`'s
 * attaches are let end only once each has attached again.
 */
const BOUND = 300
const t26 = (where: Where) => Effect.gen(function* () {
  closeGate()
  const env = yield* up(where)
  const handle = yield* Effect.provide(Http.handler(Held), env.ctx).pipe(Effect.provideService(AttachBound, BOUND))
  const post = (path: string) => Effect.promise(async () => { const res = await handle(new Request(`http://t32.test${path}`, { method: "POST" })); return { status: res.status, text: await res.text() } })
  const k = encodeURIComponent("arg:")
  const [r, rs, r2, rs2] = yield* Effect.gen(function* () {
    const c = Actor.client(Held)()
    // (kept a minute past their ends: the raw attaches' invocation is read again at the end)
    const kept = <A, E, R>(e: Effect.Effect<A, E, R>) => Invocation.withRetention(e, "1 minute")
    return [yield* kept(c.slow.submit()), yield* kept(c.drip.submit()), yield* kept(c.slow.submit()), yield* kept(c.drip.submit())] as const
  }).pipe(Effect.provide(env.ctx))
  const premise = (what: string) => assert.ok(!gate.opened, `T32-26's premise: ${what} answered once the gate was open, so its call may have ended before it`)
  const first = yield* post(`/t32held/${k}/slow/receipts/${r.handle}`)
  premise("the first attach")
  assert.deepEqual([first.status, JSON.parse(first.text)], [202, { running: { elements: 0, received: 0 } }], `the first attach past its bound: ${first.status} ${first.text}`)
  const streamed = yield* post(`/t32held/${k}/drip/receipts/${rs.handle}`)
  premise("the stream's attach")
  assert.equal(streamed.status, 200, streamed.text)
  assert.deepEqual(streamed.text.trim().split("\n").map((l) => JSON.parse(l)), [{ element: 1 }, { running: { elements: 1, received: 0 } }], `a stream past its bound: ${streamed.text}`)
  // (each attach request `Http.provider` makes, by the receipt it names)
  const asked = new Map<string, number>()
  const fetch = (i: unknown, init: unknown) => {
    const url = String(i)
    for (const h of [r2.handle, rs2.handle]) if (url.includes(`/receipts/${h}`)) asked.set(h, (asked.get(h) ?? 0) + 1)
    return handle(new Request(i as string, init as RequestInit))
  }
  const client = ShemProvider.remote({ actors: [Held] }).pipe(Layer.provideMerge(Http.provider("http://t32.test", { fetch: fetch as never })))
  yield* Effect.gen(function* () {
    const x = yield* Effect.forkChild(attach(r2, Held))
    const xs = yield* Effect.forkChild(attach(rs2, Held))
    // (both still running: let them end only once each has attached again, past its bound)
    yield* until(() => (asked.get(r2.handle) ?? 0) >= 2 && (asked.get(rs2.handle) ?? 0) >= 2, 20_000, "Http.provider attaching again to each held call")
    premise("Http.provider's first attaches")
    gate.release()
    const ended = yield* Fiber.join(x)
    assert.ok(Exit.isSuccess(ended) && ended.value === 42, `the call through Http.provider, past its bounds: ${String(ended)}`)
    const streamEnded = yield* Fiber.join(xs)
    assert.ok(Exit.isSuccess(streamEnded), `a stream through Http.provider: ${String(streamEnded)}`)
    assert.deepEqual(Array.from(streamEnded.value as Iterable<number>), [1, 2], "a stream's elements through Http.provider, each once")
  }).pipe(Effect.provide(client))
  // (the raw attaches' invocations ran on, to their ends once the gate opened)
  yield* Effect.gen(function* () {
    const x = yield* attach(r, Held)
    assert.ok(Exit.isSuccess(x) && x.value === 42, `the invocation the raw attach left: ${String(x)}`)
    const xs = yield* attach(rs, Held)
    assert.ok(Exit.isSuccess(xs) && Array.from(xs.value as Iterable<number>).join() === "1,2", `the stream the raw attach left: ${String(xs)}`)
  }).pipe(Effect.provide(env.ctx))
  yield* Scope.close(env.scope, Exit.void)
}).pipe(Effect.ensuring(Effect.sync(() => gate.release())))

await Effect.runPromise(Effect.gen(function* () {
  for (const w of wheres) {
    yield* check(`T32-1 ${w.name}: storage returns to its size over N submits; attach before the deadline works, after the deletion fails with ReceiptNotFound`, t1(w))
    yield* check(`T32-2 ${w.name}: an invocation running past the retention attaches, and its record goes the retention after its end`, t2(w))
    yield* check(`T32-3 ${w.name}: a receipt never submitted, or holding another method's handle, fails with ReceiptNotFound`, t3(w))
    yield* check(`T32-4 ${w.name}: over HTTP, 404 tagged ReceiptNotFound, and Http.provider fails with it`, t4(w))
    if (w.name !== "SQLite") yield* check(`T32-6 ${w.name}: an attach at or past the stamped deadline fails with ReceiptNotFound though the store still holds the record`, t6(w))
    yield* check(`T32-7 ${w.name}: a submission's own retention, capped at MaxReceiptRetention`, t7(w))
    yield* check(`T32-11 ${w.name}: a caller attached before the deadline reads on while it lives, parked past a lease`, t11(w))
    yield* check(`T32-14 ${w.name}: a retry (an attach) while the call runs: one run, the same outcome on both`, t14(w))
    yield* check(`T32-15 ${w.name}: a retry after the call ended, within its retention: the same outcome, no second run`, t15(w))
    yield* check(`T32-16 ${w.name}: retries timed around the record's deletion: the end or ReceiptNotFound, never a second run`, t16(w))
    yield* check(`T32-17 ${w.name}: an attach issued during its actor's long turn answers within ATTACH_PAST_TURN of the turn's end`, t17(w))
    yield* check(`T32-26 ${w.name}: over HTTP an attach past its bound answers still running, its invocation running on, and Http.provider attaches again to the end`, t26(w))
  }
  yield* check("T32-8 Cluster: the sweep takes only the records due, never every record kept, and makes no pass while none is due", t8)
  yield* check("T32-9 Cluster: the SQLite store finds the due records through its index by shard and deadline", t9)
  yield* check("T32-10 Cluster: a runner whose shard another has taken has its sweep's deletions refused; the record and its mark stay", t10)
  yield* check("T32-22 Cluster: one arm of the sweep reads the marks in a statement a chunk of shards, never one a shard", t22)
  yield* check("T32-23 Cluster: the SQLite store's index over three chunks of shards: the marks due earliest first, and the earliest deadline, across the chunks", t23)
  yield* check("T32-24 Cluster: a plain call reads its ~callee/ only as its entity starts, not at its end", t24)
  yield* check("T32-25 memory: more marks due than a batch, over several shards: the first batch is the earliest by deadline across them", t25("memory"))
  yield* check("T32-25 SQLite: more marks due than a batch, over several shards: the first batch is the earliest by deadline across them", t25("SQLite"))
  yield* check("T32-19 Cluster: the sweep's timer, armed for a far deadline, is armed again by a nearer one's end", t19)
  yield* check("T32-20 Cluster: a runner that takes a shard sweeps the record marked there, its timer armed by the take", t20)
  yield* check("T32-21 Cluster: a runner that takes the shard of a runner that died sweeps the record marked there", t21)
  yield* check("T32-12 Cluster: a caller whose renewals stop is gone: its record follows the deadline, and returning, it hears ReceiptNotFound", lapsed(false))
  yield* check("T32-13 Cluster: the same, its record's entity passivated before it returns: ReceiptNotFound", lapsed(true))
  yield* check("T32-18 Cluster over HTTP: a stream's record gone under it ends with the line tagged ReceiptNotFound, and Http.provider fails with it", lapsedHttp)
}))
rmSync(dir, { recursive: true, force: true })
if (failed) process.exit(1)
