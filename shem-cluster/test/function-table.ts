/**
 * Ticket 118 F2 (decision 868) on Effect Cluster: a function's table of calls by key, as on memory and SQLite
 * (code/shem/test/function-table.ts, decision 815). The table is the `ShemFnTable` entity of the function and the
 * calls' scope; a call one per key claims its key there before it runs. The app is `function-table-app.ts`: functions
 * that count their runs. Calls from Effect code give a key (`Idempotency.withIdempotencyKey`), so they are one per key
 * (`callOnce`, scope ""); an actor's calls are, scoped by the actor (`scope`, `sent`), sent here raw
 * (`persistedForTesting.run`, replied to no one, as CSK9 sends an actor's request), their runs counted.
 *
 * - CFT1 a duplicate while the call runs attaches to it (`fnAttached`): two Effect calls with one given key, one run;
 *   a streaming one hears what was emitted so far, then the rest.
 * - CFT2 a duplicate after the end gets the kept end, one run: a new handle with the same key, before and after the
 *   runner restarts over the same store; two timed triggers with one key run once, and a call with it hears that run.
 * - CFT3 the watermark: with a window of one call, an actor's call first sent at or below the evicted call's first
 *   send is `Unconfirmed` and does not run; one first sent after runs.
 * - CFT4 the runner ends mid-run: a function safe to repeat runs again once the next runner takes the call (run 2,
 *   which the same key then hears); one unsafe to repeat does not, and the same key hears `Unconfirmed`.
 * - CFT5 a streaming call's duplicate after the end hears its elements and end; an end over `endBytes` is kept as
 *   "ran", and the same key hears `Unconfirmed`.
 * - CFT6 the scope is part of the key: two actors' calls of one key are two runs; one actor's again runs nothing.
 * - CFT7 the runner ends between the end's record and its send (`fnRecorded` holds the sends): the next runner answers
 *   the call from its table, and the same key hears the kept end; one run.
 * - CFT9 an end whose record the store refuses (`refuseWrite`, the table's second write) is withheld: the caller hears
 *   `Unconfirmed`, and the same key later runs again (nothing was recorded).
 * - CFT10 a result its Schema refuses to encode is a crash of the call (decisions 636 and 391): it is reported once,
 *   in `defectReport`'s wording, the call ends interrupted, and a duplicate with its key hears the same end without
 *   running or another report.
 * - CFT11 a run whose every caller went away is stopped and did not end (`fnKeyed` "left"): nothing of it is recorded,
 *   so the same key runs again (safe), or hears `Unconfirmed` (unsafe, its start recorded).
 * - CFT12 a run whose first caller goes away while a call is attached to it goes on, and the attached call hears its
 *   end; the same key then hears the kept end.
 *
 * Its bound, `WAIT`, only fails a check: a wait for a run, an attach or a call's end that never comes (none would fail
 * otherwise). Derived: a call here is a handful of SQLite commits (its `Run`, its claim, its end's record, its answers),
 * each under 10 ms on an idle file and under 1 s on a loaded one (ticket 113's saturated gauge: E up to 22 s a commit
 * is the stall that ticket fixes); 30 s is that loaded second for each of the ~6 commits, five times over.
 *
 * `SHEM_FT_ONLY=<prefix>` runs only the checks whose names start with it (function-table-mutants.mjs's targets).
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Fiber, Layer, Logger, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Idempotency, ShemProvider } from "shem"
import type { TableBounds } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { CftLoose, CftSafe, CftStream, CftUnsafe, counts, describe, functions, holdRuns, release, reset } from "./function-table-app.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const WAIT = 30_000
let failed = false
const only = process.env.SHEM_FT_ONLY ?? ""
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  if (!name.startsWith(only)) return
  reset()
  hooks.clear()
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(body, "120 seconds")))
  release()
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- the hooks

const hooks = {
  attached: [] as Array<string>,
  keyed: [] as Array<string>,
  /** The calls one per key that heard their own caller go (`fnFirstGone`). */
  firstGone: [] as Array<string>,
  /** Hold the sends of the next run's end recorded (CFT7). */
  holdRecorded: false,
  recordedHeld: 0,
  /** Refuse the next `n`-th write of a function's table entry (CFT9): its count of such writes so far. */
  refuseTableWrite: 0,
  tableWrites: 0,
  clear() { this.attached = []; this.keyed = []; this.firstGone = []; this.holdRecorded = false; this.recordedHeld = 0; this.refuseTableWrite = 0; this.tableWrites = 0 }
}
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  fnAttached: (_at: string, listener: string) => { hooks.attached.push(listener) },
  fnKeyed: (entity: string, how: string) => { hooks.keyed.push(`${how} ${entity}`) },
  fnFirstGone: (entity: string) => { hooks.firstGone.push(entity) },
  fnRecorded: () => { if (!hooks.holdRecorded) return undefined; hooks.holdRecorded = false; hooks.recordedHeld++; return new Promise<void>(() => {}) },
  refuseWrite: (entry: string) => {
    if (hooks.refuseTableWrite === 0 || !entry.startsWith("~fntable/")) return undefined
    if (++hooks.tableWrites !== hooks.refuseTableWrite) return undefined
    return Promise.resolve()
  }
}

// ---------------------------------------------------------------- runners and calls

const port = await portBlock(20)
let nextPort = port
const fresh = () => join(tempDir(join(tmpdir(), "shem-cluster-function-table-")), "shem.db")
/** A runner over `sqlite` (its functions the app's), its tables bounded by `bounds` over the defaults; its errors
 *  logged into `errors`. Closed by `close`, or with the check's scope. */
interface Runner { readonly ctx: unknown; readonly close: Effect.Effect<void>; readonly errors: Array<string> }
const start = (sqlite: string, bounds?: Partial<TableBounds>): Effect.Effect<Runner, unknown, Scope.Scope> => Effect.gen(function* () {
  const errors: Array<string> = []
  const logger = Logger.layer([Logger.make((o) => { if (o.logLevel === "Error") errors.push(String(o.message)) })])
  // (the functions built over the provider, so a call from Effect code here reaches them through it, `callOnce`)
  const app = (functions as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(ShemCluster.provider),
    Layer.provideMerge(ShemCluster.runner({ sqlite, runner: { port: nextPort++ } }) as Layer.Layer<any, unknown>), Layer.provide(logger),
    Layer.provide(bounds === undefined ? Layer.empty : Layer.succeed(ShemProvider.CallTableBounds, { ...ShemProvider.CallTableBounds.defaultValue(), ...bounds })))
  const scope = yield* Scope.make()
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void))
  const ctx = yield* Layer.buildWithScope(app, scope)
  return { ctx, close: Scope.close(scope, Exit.void), errors }
})
const keyed = <A>(e: A, key: string): A => Idempotency.withIdempotencyKey(e as never, key) as A
const on = <A>(r: Runner, e: Effect.Effect<A, unknown, any>) => Effect.provide(e, r.ctx as never) as Effect.Effect<A, unknown>
const call = (r: Runner, f: typeof CftSafe | typeof CftUnsafe | typeof CftLoose, x: number, key: string) =>
  Effect.map(Effect.exit(on(r, keyed(Fn.client(f as typeof CftSafe)({ x }) as unknown as Effect.Effect<string, unknown>, key))), describe)
const callStream = (r: Runner, x: number, key: string, heard?: Array<string>) => Effect.gen(function* () {
  const got = heard ?? []
  const exit = yield* Effect.exit(on(r, Ch.runForEach(keyed(Fn.client(CftStream)({ x }) as never, key) as never, (e: string) => Effect.sync(() => { got.push(e) })) as Effect.Effect<unknown>))
  return [...got, describe(exit)].join(" ")
})
/** An actor's call of `name`, as its request carries it (its scope, the calling actor's id, and its first send),
 *  replied to no one, to a `ShemFn` entity of its own. */
const actorCall = (r: Runner, name: string, x: number, key: string, scope: string, sent: number) => {
  const handle = `raw-${Idempotency.fresh()}`
  return on(r, ShemCluster.persistedForTesting.run(`${scope}|${handle}`, { t: "call", handle, name, argument: { x }, key, replyTo: { kind: "void" }, scope, sent }))
}
const until = (ok: () => boolean, what: string) => Effect.gen(function* () {
  const t = performance.now()
  while (!ok()) {
    if (performance.now() - t > WAIT) return yield* Effect.die(new Error(`${what}: not within ${WAIT} ms`))
    yield* Effect.sleep(5)
  }
})
const keyedOver = (n: number) => until(() => hooks.keyed.length >= n, `${n} calls one per key over (${hooks.keyed.join(", ")})`)

// ---------------------------------------------------------------- the checks

const cft1 = Effect.gen(function* () {
  const r = yield* start(fresh())
  holdRuns()
  const a = yield* Effect.forkChild(call(r, CftSafe, 1, "k1"))
  yield* until(() => counts.runs === 1, "the first run")
  const b = yield* Effect.forkChild(call(r, CftSafe, 1, "k1"))
  yield* until(() => hooks.attached.length === 1, "the duplicate attached")
  release()
  assert.deepEqual([yield* Fiber.join(a), yield* Fiber.join(b)], ["v:1:1", "v:1:1"], "the duplicate attached: one end for both")
  assert.equal(counts.runs, 1, "one run")
  // (a stream: the attached call hears what was emitted so far, then the rest)
  holdRuns()
  const first: Array<string> = []
  const s1 = yield* Effect.forkChild(callStream(r, 2, "k2", first))
  yield* until(() => first.length === 1, "the stream's first element")
  const second: Array<string> = []
  const s2 = yield* Effect.forkChild(callStream(r, 2, "k2", second))
  yield* until(() => hooks.attached.length === 2, "the stream's duplicate attached")
  // (the run is held after its first element: only the attach's replay of what it emitted so far gives it to the
  // attached call, so it is heard before the run goes on)
  yield* until(() => second.length === 1, `the attached stream heard what the run emitted before it attached (heard: ${second.join(" ")})`)
  release()
  assert.deepEqual([yield* Fiber.join(s1), yield* Fiber.join(s2)], ["e2.0 e2.1 e2.2 v:2:2", "e2.0 e2.1 e2.2 v:2:2"], "the stream attached: its elements so far, then the rest")
  assert.equal(counts.runs, 2, "one run of the stream")
})

const cft2 = Effect.gen(function* () {
  const db = fresh()
  let r = yield* start(db)
  assert.equal(yield* call(r, CftSafe, 3, "k3"), "v:3:1")
  assert.equal(yield* call(r, CftSafe, 3, "k3"), "v:3:1", "a new handle with the same key: the kept end")
  assert.equal(counts.runs, 1, "one run")
  yield* r.close
  r = yield* start(db)
  assert.equal(yield* call(r, CftSafe, 3, "k3"), "v:3:1", "after a restart over the same store: the kept end")
  assert.equal(counts.runs, 1, "and nothing ran again")
  // (two timed triggers with one key: one run, and a call with the key hears it)
  const at = new Date(Date.now() + 200)
  const over = hooks.keyed.length
  yield* on(r, keyed(Fn.client(CftSafe).triggerAt(at, { x: 4 }), "k4"))
  yield* on(r, keyed(Fn.client(CftSafe).triggerAt(at, { x: 4 }), "k4"))
  yield* keyedOver(over + 2)
  assert.equal(counts.runs, 2, `two timed triggers with one key ran once (${hooks.keyed.slice(over).join(", ")})`)
  assert.equal(yield* call(r, CftSafe, 4, "k4"), "v:4:2", "a call with the triggers' key hears their run")
  assert.equal(counts.runs, 2)
})

const cft3 = Effect.gen(function* () {
  const r = yield* start(fresh(), { count: 1 })
  yield* actorCall(r, "cftsafe", 5, "a", "asker/one", 1_000)
  yield* keyedOver(1)
  yield* actorCall(r, "cftsafe", 5, "b", "asker/one", 2_000)
  yield* keyedOver(2)
  assert.equal(counts.runs, 2, "two keys, two runs; the first evicted (a window of one)")
  // (the evicted key again, first sent when it was: at or below the watermark)
  yield* actorCall(r, "cftsafe", 5, "a", "asker/one", 1_000)
  yield* keyedOver(3)
  assert.match(hooks.keyed[2]!, /^unconfirmed /, "the evicted key is Unconfirmed")
  assert.equal(counts.runs, 2, "and does not run")
  yield* actorCall(r, "cftsafe", 5, "c", "asker/one", 3_000)
  yield* keyedOver(4)
  assert.equal(counts.runs, 3, "a key first sent after the watermark runs")
})

const cft4 = (f: typeof CftSafe | typeof CftUnsafe, key: string, after: string, runs: number) => Effect.gen(function* () {
  const db = fresh()
  const r1 = yield* start(db)
  holdRuns()
  const cut = yield* Effect.forkChild(call(r1, f, 6, key))
  yield* until(() => counts.runs === 1, "the run")
  yield* r1.close
  yield* Fiber.interrupt(cut)
  release()
  const r2 = yield* start(db)
  // (the next runner takes the call's `Run`, unanswered: it runs it again, or, unsafe to repeat, answers Unconfirmed)
  yield* keyedOver(1)
  assert.equal(counts.runs, runs, `${f.name}: ${runs} runs begun (${hooks.keyed.join(", ")})`)
  assert.equal(yield* call(r2, f, 6, key), after, `${f.name}: the same key after the runner ended mid-run`)
  assert.equal(counts.runs, runs, `${f.name}: and nothing more ran`)
})

const cft5 = Effect.gen(function* () {
  const r = yield* start(fresh())
  assert.equal(yield* callStream(r, 7, "k7"), "e7.0 e7.1 e7.2 v:7:1")
  assert.equal(yield* callStream(r, 7, "k7"), "e7.0 e7.1 e7.2 v:7:1", "the stream's duplicate hears its elements and end")
  assert.equal(counts.runs, 1)
  const small = yield* start(fresh(), { endBytes: 8 })
  assert.equal(yield* call(small, CftSafe, 8, "k8"), "v:8:2")
  assert.equal(yield* call(small, CftSafe, 8, "k8"), "u:Unconfirmed", "an end over endBytes is kept as ran: Unconfirmed")
  assert.equal(counts.runs, 2, "and nothing ran again")
})

const cft6 = Effect.gen(function* () {
  const r = yield* start(fresh())
  yield* actorCall(r, "cftsafe", 9, "k", "asker/one", 1_000)
  yield* keyedOver(1)
  yield* actorCall(r, "cftsafe", 9, "k", "asker/two", 1_000)
  yield* keyedOver(2)
  assert.equal(counts.runs, 2, "two actors' calls of one key: two runs")
  yield* actorCall(r, "cftsafe", 9, "k", "asker/one", 1_000)
  yield* keyedOver(3)
  assert.match(hooks.keyed[2]!, /^kept /, "one actor's call of its key again: the kept end")
  assert.equal(counts.runs, 2, "and it does not run")
})

const cft7 = Effect.gen(function* () {
  const db = fresh()
  const r1 = yield* start(db)
  hooks.holdRecorded = true
  const cut = yield* Effect.forkChild(call(r1, CftSafe, 10, "k10"))
  yield* until(() => hooks.recordedHeld === 1, "the end recorded, its sends held")
  yield* r1.close
  yield* Fiber.interrupt(cut)
  const r2 = yield* start(db)
  yield* keyedOver(1)
  assert.match(hooks.keyed[0]!, /^kept /, `the next runner answers the call from its table (${hooks.keyed.join(", ")})`)
  assert.equal(yield* call(r2, CftSafe, 10, "k10"), "v:10:1", "the same key hears the kept end")
  assert.equal(counts.runs, 1, "one run")
})

const cft9 = Effect.gen(function* () {
  const r = yield* start(fresh())
  // (the table's first write is the claim's; its second, the end's record, is refused)
  hooks.refuseTableWrite = 2
  assert.equal(yield* call(r, CftSafe, 11, "k11"), "u:Unconfirmed", "an end whose record the store refused is withheld: Unconfirmed")
  hooks.refuseTableWrite = 0
  assert.equal(counts.runs, 1)
  assert.equal(yield* call(r, CftSafe, 11, "k11"), "v:11:2", "nothing was recorded: the same key runs again")
})

const cft10 = Effect.gen(function* () {
  const r = yield* start(fresh())
  assert.equal(yield* call(r, CftLoose, 12, "k12"), "i", "a result its Schema refuses: the call ends interrupted")
  // (the report found by what it reports, an encode failure, not by the function's name: a report in other words, which
  // need not name it, is then judged by its words below, not waited for until the bound, f2-land13's recording run)
  yield* until(() => r.errors.some((e) => e.includes("does not encode")), "the crash's report")
  assert.equal(yield* call(r, CftLoose, 12, "k12"), "i", "its duplicate hears the same end")
  assert.equal(counts.runs, 1, "without running")
  const reports = r.errors.filter((e) => e.includes("does not encode"))
  assert.equal(reports.length, 1, `reported once: ${reports.join(" | ")}`)
  assert.match(reports[0]!, /^cftloose: a defect; its call ends interrupted: /, "in defectReport's wording")
})

const cft11 = (f: typeof CftSafe | typeof CftUnsafe, key: string, after: string, runs: number) => Effect.gen(function* () {
  const r = yield* start(fresh())
  holdRuns()
  const gone = yield* Effect.forkChild(call(r, f, 13, key))
  yield* until(() => counts.runs === 1, "the run")
  yield* Fiber.interrupt(gone)
  yield* keyedOver(1)
  assert.match(hooks.keyed[0]!, /^left /, `${f.name}: every caller gone, the run left (${hooks.keyed.join(", ")})`)
  release()
  assert.equal(yield* call(r, f, 13, key), after, `${f.name}: the same key after a run every caller left`)
  assert.equal(counts.runs, runs, `${f.name}: ${runs} runs`)
})

const cft12 = Effect.gen(function* () {
  const r = yield* start(fresh())
  holdRuns()
  const first = yield* Effect.forkChild(call(r, CftSafe, 14, "k14"))
  yield* until(() => counts.runs === 1, "the run")
  const second = yield* Effect.forkChild(call(r, CftSafe, 14, "k14"))
  yield* until(() => hooks.attached.length === 1, "the duplicate attached")
  yield* Fiber.interrupt(first)
  // (before the run may end: its first caller's going reaches it while it runs, so the attached call is what keeps it
  // going; released at once, the run ended before that came, and the path went unchecked, run12's batch, 2026-12-27)
  yield* until(() => hooks.firstGone.length === 1, "the run heard its first caller go")
  release()
  const heard = yield* Effect.timeoutOrElse(Fiber.join(second), { duration: WAIT, orElse: () => Effect.die(new Error(`the attached call's end: not within ${WAIT} ms`)) })
  assert.equal(heard, "v:14:1", "the run goes on for the attached call, which hears its end")
  assert.equal(yield* call(r, CftSafe, 14, "k14"), "v:14:1", "the same key then hears the kept end")
  assert.equal(counts.runs, 1, "one run")
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("CFT1 a duplicate while the call runs attaches to it: one run", cft1)
  yield* check("CFT2 a duplicate after the end gets the kept end, after a restart too; two timed triggers with one key run once", cft2)
  yield* check("CFT3 the watermark: an actor's call first sent at or below an evicted call's is Unconfirmed and does not run", cft3)
  yield* check("CFT4 the runner ends mid-run: a safe function runs again, an unsafe one is Unconfirmed", Effect.andThen(cft4(CftSafe, "k6", "v:6:2", 2), Effect.andThen(Effect.sync(() => { reset(); hooks.clear() }), cft4(CftUnsafe, "k6u", "u:Unconfirmed", 1))))
  yield* check("CFT5 a streaming call's duplicate after the end hears its elements and end; one over endBytes is Unconfirmed", cft5)
  yield* check("CFT6 the scope is part of the key: two actors' calls of one key are two runs", cft6)
  yield* check("CFT7 the runner ends between the end's record and its send: the next runner answers from the table, one run", cft7)
  yield* check("CFT9 an end whose record the store refuses is withheld: Unconfirmed, and the key runs again", cft9)
  yield* check("CFT10 a result its Schema refuses is a crash: interrupted, reported once, and its duplicate hears the same end without running", cft10)
  yield* check("CFT11 a run whose every caller went away did not end: the key runs again (or is Unconfirmed when unsafe)", Effect.andThen(cft11(CftSafe, "k13", "v:13:2", 2), Effect.andThen(Effect.sync(() => { reset(); hooks.clear() }), cft11(CftUnsafe, "k13u", "u:Unconfirmed", 1))))
  yield* check("CFT12 a run whose first caller goes away while a call is attached goes on for it", cft12)
}) as Effect.Effect<void>)
process.exit(failed ? 1 : 0)
