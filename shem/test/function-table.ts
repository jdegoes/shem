/**
 * Ticket 118's function stage (decision 815): a function's table of calls by key, on memory, memory-durable and SQLite
 * (and `TestRuntime`'s given keys). The app is `function-table-app.ts`: functions that count their runs, and
 * `ftcaller`, whose `go` calls one under its invocation's key (a key given to the submission, so the call is one per
 * key, scoped by the caller) and answers what it heard.
 *
 * - FT1 a duplicate while the call runs attaches to it (two Effect calls with one given key, one run; a streaming one
 *   hears what was emitted so far, then the rest).
 * - FT2 a duplicate after the end gets the kept end, one run: (a) by the provider's own resend after a restart
 *   (numbered: the caller's snapshot rewound to its pending request), a stream's caller that had heard an element
 *   hearing the rest and the end, each once; (b) a new handle with the same given key (Effect calls, before and after a
 *   restart, and two timed triggers); (c) `TestRuntime.call` with a given key.
 * - FT3 after eviction (bounds of 1 and 2 calls), a resend first sent at or below the watermark is `Unconfirmed` and
 *   does not run; a newer key runs.
 * - FT4 a crash mid-run: a function safe to repeat runs again (run 2); one unsafe to repeat is `Unconfirmed`, one run
 *   begun.
 * - FT5 a streaming call's duplicate after the end hears its elements and end; one whose end is over `endBytes` is
 *   `Unconfirmed`.
 * - FT6 the scope is part of the key: two callers' calls of one derived key are two calls, each one's resend its own
 *   kept end.
 * - FT7 a crash between the table's record and the end's send (the store dies after the first write that follows the
 *   run's end): that write is the table's, and the resend after the restart hears the kept end, one run; a later
 *   resend too.
 * - FT8 a resend of a call cut by a restart, whose count of runs (the caller's snapshot) the store refuses, sends
 *   nothing: the host's sends of the request are counted as they are made (`LocalSystem`'s `requestsSent`), and
 *   none is made by the time its refusal is said, after which nothing more can send it. Once the store takes the save,
 *   the call runs again once (ticket 170).
 * - FT9 an end whose record in the function's table the store refuses is withheld: its caller hears `Unconfirmed`.
 * - FT10 a result its Schema refuses to encode is a crash of the call (decisions 636 and 391): its host reports it in
 *   `defectReport`'s wording and the call ends interrupted, an end its table records, so a duplicate with the same
 *   given key hears the same interrupted end without a second run.
 * - FT11 a run whose every caller went away is interrupted and did not end: nothing of it is recorded, so the same key
 *   later runs again (a function safe to repeat), or hears `Unconfirmed` (one unsafe to repeat, its start recorded).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { availableParallelism, loadavg } from "node:os"
import { Effect, Fiber, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Idempotency, TestRuntime } from "../src/shem/index.js"
import { type LocalSystem, localSystems } from "../src/shem/internal/local.js"
import type { Process, StoreName, StoreService } from "./function-table-app.js"
import {
  afterEnd, attach, callerEntry, counts, describe, dyingAfterEnd, FtLoose, FtSafe, FtStream, FtUnsafe, holdRuns, inProcess, put, release, reset, answered, start, storeOf, submit, until
} from "./function-table-app.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.map(Effect.exit(Effect.scoped(body)), (exit) => {
  if (exit._tag === "Success") console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 14).join("\n  ")}`) }
})
const durable: ReadonlyArray<StoreName> = ["memory-durable", "SQLite"]
type Where = "memory" | StoreName
const everywhere: ReadonlyArray<Where> = ["memory", ...durable]
const storeFor = (w: Where): Effect.Effect<StoreService | undefined, never, Scope.Scope> => w === "memory" ? Effect.succeed(undefined) : storeOf(w)
const keyed = <A, E, R>(e: Effect.Effect<A, E, R>, key: string) => Idempotency.withIdempotencyKey(e, key)
const callSafe = (p: Process, x: number, key: string) => Effect.map(Effect.exit(inProcess(p, keyed(Fn.client(FtSafe)({ x }) as Effect.Effect<string, never, never>, key))), describe)
const callStream = (p: Process, x: number, key: string) => Effect.gen(function* () {
  const got: Array<string> = []
  const exit = yield* Effect.exit(Effect.timeout(inProcess(p, Ch.runForEach(Idempotency.withIdempotencyKey(Fn.client(FtStream)({ x }) as never, key) as never, (e: string) => Effect.sync(() => { got.push(e) })) as Effect.Effect<unknown>), "5 seconds"))
  return [...got, describe(exit)].join(" ")
})
/** The caller's stored snapshot's open requests and invocations: none once it heard its call's end. */
const settledCaller = (store: StoreService, k: string) => () => {
  const s = JSON.parse(callerEntry(store, k)[1]) as { outgoing: object; incoming: object }
  return Object.keys(s.outgoing).length === 0 && Object.keys(s.incoming).length === 0
}
/** The caller's stored request heard at least `n` elements (its `got`). */
const callerHeard = (store: StoreService, k: string, n: number) => () => {
  const s = JSON.parse(callerEntry(store, k)[1]) as { outgoing: Record<string, { got?: { next: number } }> }
  return Object.values(s.outgoing).some((o) => (o.got?.next ?? 0) >= n)
}

const ft1 = (w: Where) => Effect.gen(function* () {
  reset()
  const store = yield* storeFor(w)
  const p = yield* start(store)
  holdRuns()
  const a = yield* Effect.forkChild(callSafe(p, 1, "k1"))
  yield* until(() => counts.runs === 1, "the first run")
  const b = yield* Effect.forkChild(callSafe(p, 1, "k1"))
  yield* Effect.sleep(50)
  release()
  const got = [yield* Fiber.join(a), yield* Fiber.join(b)]
  assert.deepEqual(got, ["v:1:1", "v:1:1"], `${w}: the duplicate attached: one end for both`)
  assert.equal(counts.runs, 1, `${w}: one run`)
  // (a stream: the attached call hears what was emitted so far, then the rest)
  holdRuns()
  const s1 = yield* Effect.forkChild(callStream(p, 2, "k2"))
  yield* until(() => counts.runs === 2, "the stream's run")
  const s2 = yield* Effect.forkChild(callStream(p, 2, "k2"))
  yield* Effect.sleep(50)
  release()
  assert.deepEqual([yield* Fiber.join(s1), yield* Fiber.join(s2)], ["e2.0 e2.1 e2.2 v:2:2", "e2.0 e2.1 e2.2 v:2:2"], `${w}: the stream attached: its elements so far, then the rest`)
  assert.equal(counts.runs, 2, `${w}: one run of the stream`)
  yield* p.close
})

const ft2a = (w: StoreName) => Effect.gen(function* () {
  reset()
  const store = (yield* storeOf(w))!
  holdRuns()
  let p = yield* start(store)
  const r = yield* submit(p, "a", { x: 3, fn: "safe" }, "g-a")
  yield* until(() => counts.runs === 1, "the run")
  const [id, pending] = callerEntry(store, "a")
  release()
  yield* until(settledCaller(store, "a"), "the caller's end")
  assert.equal(yield* attach(p, r), "v:v:3:1")
  yield* p.close
  // (the caller rewound to its pending request: a restart re-sends it, numbered, as its next run)
  put(store, id, pending)
  p = yield* start(store)
  yield* until(settledCaller(store, "a"), "the resend's end")
  assert.equal(answered(store, "a", "g-a"), "v:v:3:1", `${w}: the resend heard the kept end`)
  assert.equal(counts.runs, 1, `${w}: one run`)
  yield* p.close
  // (a stream whose caller heard its first element before the restart: it hears the rest and the end, each once)
  holdRuns()
  p = yield* start(store)
  const s = yield* submit(p, "b", { x: 4, fn: "stream" }, "g-b")
  yield* until(callerHeard(store, "b", 1), "the stream's first element heard")
  const [sid, partial] = callerEntry(store, "b")
  release()
  yield* until(settledCaller(store, "b"), "the stream's end")
  assert.equal(yield* attach(p, s), "e4.0 e4.1 e4.2 v:e4.0,e4.1,e4.2 v:4:2")
  yield* p.close
  put(store, sid, partial)
  p = yield* start(store)
  yield* until(settledCaller(store, "b"), "the stream's resend's end")
  assert.equal(answered(store, "b", "g-b"), "v:e4.0,e4.1,e4.2 v:4:2", `${w}: the rest of the kept stream, under its run, each element once`)
  assert.equal(counts.runs, 2, `${w}: one run of the stream`)
  yield* p.close
})

const ft2b = (w: Where) => Effect.gen(function* () {
  reset()
  const store = yield* storeFor(w)
  let p = yield* start(store)
  assert.deepEqual([yield* callSafe(p, 5, "k5"), yield* callSafe(p, 5, "k5")], ["v:5:1", "v:5:1"], `${w}: the same given key after the end: the kept end`)
  assert.equal(counts.runs, 1, `${w}: one run`)
  if (store !== undefined) {
    yield* p.close
    p = yield* start(store)
    assert.equal(yield* callSafe(p, 5, "k5"), "v:5:1", `${w}: after a restart, the kept end`)
    assert.equal(counts.runs, 1, `${w}: one run across the restart`)
  }
  // (two timed triggers with one given key: one run)
  const at = new Date(Date.now() + 50)
  for (let i = 0; i < 2; i++) yield* inProcess(p, keyed(Fn.client(FtSafe).triggerAt(at, { x: 6 }) as Effect.Effect<unknown>, "k6"))
  yield* until(() => counts.runs >= 2, "the trigger's run")
  yield* Effect.sleep(150)
  assert.equal(counts.begun.filter((b) => b === "safe:6").length, 1, `${w}: two triggers with one key: one run`)
  yield* p.close
})

const ft2c = Effect.sync(() => {
  let runs = 0
  const rt = new TestRuntime().provide(FtSafe, ({ x }) => ({ ok: true, result: `${x}:${++runs}` }))
  const a = rt.call(FtSafe, { x: 1 }, "k"); rt.run()
  const b = rt.call(FtSafe, { x: 1 }, "k"); rt.run()
  assert.deepEqual(rt.inbox, [`${a.id} = "1:1"`, `${b.id} = "1:1"`], "TestRuntime: the same given key hears the kept end")
  const c = rt.call(FtSafe, { x: 1 }, "k2"), d = rt.call(FtSafe, { x: 1 }, "k2"); rt.run()
  assert.deepEqual(rt.inbox.slice(2), [`${c.id} = "1:2"`, `${d.id} = "1:2"`], "TestRuntime: the same key before its run attaches")
  rt.call(FtSafe, { x: 1 }); rt.call(FtSafe, { x: 1 }); rt.run()
  assert.equal(runs, 4, "TestRuntime: without a key, each call runs")
})

const ft3 = (w: StoreName, count: number) => Effect.gen(function* () {
  reset()
  const store = (yield* storeOf(w))!
  holdRuns()
  let p = yield* start(store, { count })
  const r = yield* submit(p, "a", { x: 10, fn: "safe" }, "g10")
  yield* until(() => counts.runs === 1, "the run")
  const [id, pending] = callerEntry(store, "a")
  release()
  yield* until(settledCaller(store, "a"), "the first end")
  assert.equal(yield* attach(p, r), "v:v:10:1")
  // (as many later calls of the caller as evict the first from its shard)
  for (let i = 1; i <= count; i++) assert.equal(yield* attach(p, yield* submit(p, "a", { x: 10 + i, fn: "safe" }, `g${10 + i}`)), `v:v:${10 + i}:${1 + i}`)
  yield* p.close
  put(store, id, pending)
  p = yield* start(store, { count })
  yield* until(settledCaller(store, "a"), "the resend's end")
  assert.equal(answered(store, "a", "g10"), "v:u:Unconfirmed", `${w}, ${count}: the evicted key's resend is Unconfirmed`)
  assert.equal(counts.runs, 1 + count, `${w}, ${count}: nothing ran again`)
  assert.equal(yield* attach(p, yield* submit(p, "a", { x: 20, fn: "safe" }, "g20")), `v:v:20:${2 + count}`, `${w}, ${count}: a newer key runs`)
  yield* p.close
})

const ft4 = (w: StoreName) => Effect.gen(function* () {
  reset()
  const store = (yield* storeOf(w))!
  for (const [fn, x, k] of [["safe", 30, "a"], ["unsafe", 31, "b"]] as const) {
    holdRuns()
    let p = yield* start(store)
    const r = yield* submit(p, k, { x, fn }, `g${x}`)
    yield* until(() => counts.begun.includes(`${fn}:${x}`), "the run begun")
    // (the process ends mid-run)
    yield* p.close
    release()
    p = yield* start(store)
    yield* until(settledCaller(store, k), "the resend's end")
    if (fn === "safe") {
      assert.equal(yield* attach(p, r), "v:v:30:2", `${w}: a safe function's call cut by a crash runs again`)
      assert.equal(counts.begun.filter((b) => b === "safe:30").length, 2, `${w}: two runs of the safe one`)
    } else {
      assert.equal(yield* attach(p, r), "v:u:Unconfirmed", `${w}: an unsafe function's call cut by a crash is Unconfirmed`)
      assert.equal(counts.begun.filter((b) => b === "unsafe:31").length, 1, `${w}: one run of the unsafe one begun`)
    }
    yield* p.close
  }
})

const ft5 = (w: Where) => Effect.gen(function* () {
  reset()
  const store = yield* storeFor(w)
  let p = yield* start(store)
  assert.deepEqual([yield* callStream(p, 40, "s40"), yield* callStream(p, 40, "s40")], ["e40.0 e40.1 e40.2 v:40:1", "e40.0 e40.1 e40.2 v:40:1"], `${w}: the stream's kept elements and end`)
  assert.equal(counts.runs, 1, `${w}: one run of the stream`)
  yield* p.close
  p = yield* start(store, { endBytes: 16 })
  assert.deepEqual([yield* callStream(p, 41, "s41"), yield* callStream(p, 41, "s41")], ["e41.0 e41.1 e41.2 v:41:2", "u:Unconfirmed"], `${w}: an end over endBytes: Unconfirmed`)
  assert.equal(counts.runs, 2, `${w}: one run of the large one`)
  yield* p.close
})

const ft6 = (w: StoreName) => Effect.gen(function* () {
  reset()
  const store = (yield* storeOf(w))!
  holdRuns()
  let p = yield* start(store)
  const ra = yield* submit(p, "a", { x: 50, fn: "safe" }, "g")
  const rb = yield* submit(p, "b", { x: 51, fn: "safe" }, "g")
  yield* until(() => counts.runs === 2, "both runs")
  const [ida, pa] = callerEntry(store, "a"), [idb, pb] = callerEntry(store, "b")
  release()
  yield* until(() => settledCaller(store, "a")() && settledCaller(store, "b")(), "both ends")
  const [ea, eb] = [yield* attach(p, ra), yield* attach(p, rb)]
  assert.ok(/^v:v:50:[12]$/.test(ea) && /^v:v:51:[12]$/.test(eb) && ea.slice(-1) !== eb.slice(-1), `${w}: two callers, one derived key: two calls, each its own end (${ea}, ${eb})`)
  yield* p.close
  put(store, ida, pa); put(store, idb, pb)
  p = yield* start(store)
  yield* until(() => settledCaller(store, "a")() && settledCaller(store, "b")(), "both resends' ends")
  assert.deepEqual([answered(store, "a", "g"), answered(store, "b", "g")], [ea, eb], `${w}: each caller's resend hears its own kept end`)
  assert.equal(counts.runs, 2, `${w}: two runs in all`)
  yield* p.close
})

const ft7 = (w: StoreName) => Effect.gen(function* () {
  reset()
  const store = (yield* storeOf(w))!
  const log: Array<string> = []
  const dying = dyingAfterEnd(store, log)
  holdRuns()
  let p = yield* start(dying)
  const r = yield* submit(p, "a", { x: 60, fn: "safe" }, "g60")
  yield* until(() => counts.runs === 1, "the run")
  const [id, pending] = callerEntry(store, "a")
  release()
  yield* until(() => dying.dead(), "the store's death")
  yield* Effect.sleep(50)
  yield* p.close
  assert.ok(log[0]?.startsWith("last ~fntable/"), `${w}: the first write after the run's end is its table's: ${log.join("; ")}`)
  p = yield* start(store)
  yield* until(settledCaller(store, "a"), "the resend's end")
  assert.equal(yield* attach(p, r), "v:v:60:1", `${w}: the resend after the crash heard the kept end`)
  assert.equal(counts.runs, 1, `${w}: one run`)
  yield* p.close
  // (and a resend after that: the kept end again)
  afterEnd.armed = false
  put(store, id, pending)
  p = yield* start(store)
  yield* until(settledCaller(store, "a"), "the second resend's end")
  assert.equal(answered(store, "a", "g60"), "v:v:60:1", `${w}: a later resend heard the kept end`)
  assert.equal(counts.runs, 1, `${w}: one run in all`)
  yield* p.close
})

/** `inner` with every save of a key `refuse` names refused, each refusal logged. */
const refusingSaves = (inner: StoreService, refuse: (k: string) => boolean, log: Array<string>): StoreService => ({
  ...inner,
  save: (k: string, v: string) => Effect.suspend(() => {
    if (refuse(k)) { log.push(`refused ${k}`); return Effect.fail(new Error(`refused (test): ${k}`)) }
    return inner.save(k, v)
  })
})
/** FT8's bound on the resend's end under the refusal, from the provider's start, which only fails the check (no end:
 *  the resend hangs). The path: the provider's Layer built (the store read, the actor resumed), its resend issued, the
 *  refused save (memory-durable: at once; SQLite: refused before any file write), its callback, and the defect's log,
 *  one forked fiber. Measured on John's machine (2026-12-26, 5 runs, at a 1-minute load of 23): 0.6 to 1.1 ms (FT8's
 *  `#` line prints it each run). 20 times the worst is 22 ms; END_BASE_MS is 250 ms, a floor over that for the wait's
 *  10 ms polling and a cold first run, stretched as test/run-file.mjs stretches a file's deadline: by the 1-minute load
 *  over the cores, at least 1 (a CPU-starved process runs at about that fraction of its speed). */
const END_BASE_MS = 250
const endBound = () => END_BASE_MS * Math.max(1, loadavg()[0]! / availableParallelism())
/** The provider's defect when a resend's count of runs is refused (local.ts, `resend`): the resend's end. */
const COUNT_REFUSED = /count of runs of a function call \(refused by the store/
const ft8 = (w: StoreName) => Effect.gen(function* () {
  reset()
  const store = (yield* storeOf(w))!
  holdRuns()
  let p = yield* start(store)
  const r = yield* submit(p, "c", { x: 70, fn: "safe" }, "g70")
  yield* until(() => counts.begun.includes("safe:70"), "the run begun")
  // (the process ends mid-run)
  yield* p.close
  release()
  const [id, pending] = callerEntry(store, "c")
  const handle = Object.keys((JSON.parse(pending) as { outgoing: object }).outgoing)[0]!
  const refused: Array<string> = [], errors: Array<string> = []
  const entries = () => counts.entered.filter((e) => e === "safe:70").length
  const sentNothing = `${w}: a resend whose count of runs the store refused sent nothing: its call was sent`
  // (the provider's system, to count what its host sends: `requestsSent`, counted as the host calls its transport,
  // before anything is queued, so a send is seen the moment it is made, with nothing in flight to wait for)
  const systems: Array<LocalSystem> = []
  localSystems.built = (s) => { systems.push(s) }
  const began = performance.now(), bound = endBound()
  p = yield* start(refusingSaves(store, (k) => k === id, refused), undefined, errors)
  localSystems.built = undefined
  assert.equal(systems.length, 1, `${w}: one system built`)
  const sends = () => systems[0]!.requestsSent.get(handle) ?? 0
  // (waited for: the resend's end under the refusal, its defect, said after the refused save and after any send it
  // made; a send fails the check as soon as it is made. The wait's bound only fails the check, when no end comes:
  // `endBound`)
  while (!errors.some((e) => COUNT_REFUSED.test(e)) && performance.now() - began <= bound) {
    assert.equal(sends(), 0, `${sentNothing} (${refused.join("; ")})`)
    yield* Effect.sleep(10)
  }
  const tookMs = performance.now() - began
  console.log(`# FT8 ${w}: the resend's end under the refusal after ${tookMs.toFixed(1)} ms (bound ${Math.round(bound)} ms)`)
  assert.ok(errors.some((e) => COUNT_REFUSED.test(e)), `${w}: the refused save of the resend's count was said within ${Math.round(bound)} ms (${refused.length} refused; errors: ${errors.join(" | ").slice(0, 300)})`)
  assert.equal(sends(), 0, `${sentNothing} (${refused.join("; ")})`)
  assert.equal(entries(), 1, `${w}: no run again while the store refuses`)
  yield* p.close
  // (the store takes it again: the resend goes, and its call runs again once)
  p = yield* start(store)
  yield* until(settledCaller(store, "c"), "the resend's end once saves are taken")
  assert.equal(yield* attach(p, r), "v:v:70:2", `${w}: the resend's call ran again once the store took its save`)
  assert.equal(entries(), 2, `${w}: one run again in all`)
  yield* p.close
})

const ft9 = (w: StoreName) => Effect.gen(function* () {
  reset()
  const store = (yield* storeOf(w))!
  const refused: Array<string> = []
  const p = yield* start(refusingSaves(store, (k) => k.startsWith("~fntable/"), refused))
  const r = yield* submit(p, "d", { x: 80, fn: "safe" }, "g80")
  yield* until(settledCaller(store, "d"), "the call's end")
  assert.ok(refused.length > 0, `${w}: the end's record was refused (none was asked)`)
  assert.equal(yield* attach(p, r), "v:u:Unconfirmed", `${w}: an end whose record the store refused is withheld: its caller hears Unconfirmed`)
  assert.equal(counts.runs, 1, `${w}: one run`)
  yield* p.close
})

const LOOSE_REPORT = "ftloose: a defect; its call ends interrupted: its result does not encode"
const ft10 = (w: Where) => Effect.gen(function* () {
  reset()
  const store = yield* storeFor(w)
  const errors: Array<string> = []
  const p = yield* start(store, undefined, errors)
  const call = () => Effect.map(Effect.exit(inProcess(p, keyed(Fn.client(FtLoose)({ x: 90 }) as Effect.Effect<string, never, never>, "k90"))), describe)
  assert.equal(yield* call(), "i", `${w}: a result its Schema refuses ends its call interrupted`)
  assert.equal(yield* call(), "i", `${w}: its duplicate hears the same interrupted end, from the table`)
  assert.equal(counts.runs, 1, `${w}: one run: the duplicate was answered from the table (runs ${counts.runs})`)
  const reports = errors.filter((e) => e.includes(LOOSE_REPORT))
  assert.equal(reports.length, 1, `${w}: the crash reported once, in defectReport's wording: ${errors.join(" | ").slice(0, 400)}`)
  yield* p.close
})

const ft11 = (w: Where) => Effect.gen(function* () {
  reset()
  const store = yield* storeFor(w)
  const p = yield* start(store)
  const callUnsafe = (x: number, key: string) => Effect.map(Effect.exit(inProcess(p, keyed(Fn.client(FtUnsafe)({ x }) as Effect.Effect<string, never, never>, key))), describe)
  holdRuns()
  const a = yield* Effect.forkChild(callSafe(p, 110, "k110"))
  yield* until(() => counts.begun.includes("safe:110"), "the safe run begun")
  yield* Fiber.interrupt(a)
  release()
  assert.equal(yield* callSafe(p, 110, "k110"), "v:110:2", `${w}: a run whose caller went away did not end: the same key runs again`)
  holdRuns()
  const b = yield* Effect.forkChild(callUnsafe(111, "k111"))
  yield* until(() => counts.begun.includes("unsafe:111"), "the unsafe run begun")
  yield* Fiber.interrupt(b)
  release()
  assert.equal(yield* callUnsafe(111, "k111"), "u:Unconfirmed", `${w}: an unsafe run whose caller went away: its start recorded, the same key hears Unconfirmed`)
  assert.equal(counts.runs, 3, `${w}: the safe function ran twice, the unsafe once (runs ${counts.runs})`)
  yield* p.close
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("FT1 a duplicate while the call runs attaches to it: one run", Effect.forEach(everywhere, ft1, { discard: true }))
  yield* check("FT2a a duplicate after the end gets the kept end: the provider's resend after a restart", Effect.forEach(durable, ft2a, { discard: true }))
  yield* check("FT2b a duplicate after the end gets the kept end: a new handle with the same given key", Effect.forEach(everywhere, ft2b, { discard: true }))
  yield* check("FT2c a duplicate after the end gets the kept end: TestRuntime's given key", ft2c)
  yield* check("FT3 after eviction a resend at or below the watermark is Unconfirmed and does not run; a newer key runs", Effect.forEach(durable, (w) => Effect.andThen(ft3(w, 1), ft3(w, 2)), { discard: true }))
  yield* check("FT4 a crash mid-run: a safe function runs again, an unsafe one is Unconfirmed", Effect.forEach(durable, ft4, { discard: true }))
  yield* check("FT5 a streaming call's duplicate after the end hears its elements and end; one over endBytes is Unconfirmed", Effect.forEach(everywhere, ft5, { discard: true }))
  yield* check("FT6 the scope is part of the key: two callers' same derived key are two calls", Effect.forEach(durable, ft6, { discard: true }))
  yield* check("FT7 a crash between the table's record and the end's send: the resend hears the kept end, one run", Effect.forEach(durable, ft7, { discard: true }))
  yield* check("FT8 a resend whose count of runs the store refuses sends nothing; once the store takes it, the call runs again", Effect.forEach(durable, ft8, { discard: true }))
  yield* check("FT9 an end whose record the store refuses is withheld: its caller hears Unconfirmed", Effect.forEach(durable, ft9, { discard: true }))
  yield* check("FT10 a result its Schema refuses is a crash: its call interrupted, reported once, and its duplicate hears the same end without running", Effect.forEach(everywhere, ft10, { discard: true }))
  yield* check("FT11 a run whose every caller went away did not end: nothing recorded, the same key runs again (or is Unconfirmed when unsafe)", Effect.forEach(everywhere, ft11, { discard: true }))
}) as Effect.Effect<void>)
process.exit(failed ? 1 : 0)
