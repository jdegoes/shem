/**
 * Ticket 71, Cluster's part: a call triggered at a time (`Trigger-At`) answers its timer's reference (`Shem-Timer`, the
 * id; the reference as the 202's body), and a runner's HTTP port answers `POST /<actor>/<key>/<method>/timers/<id>/cancel`
 * and `POST /fn/<name>/timers/<id>/cancel`. The law, checked as a property: a cancel that answers `{cancelled: true}`
 * drops the timer for good (its call never runs, past its time and across a restart of every runner); one that answers
 * `{cancelled: false}` found it fired (its effect stands), cancelled before, never made, or another target's; and a
 * cancel racing the firing, over seeded delays, answers true and the call never runs, or false and it runs. The
 * listing (`GET /?calls`) carries a pending timer's reference and drops a cancelled one; `inspect` lists a pending
 * timer with its id. Real socket runners in this process on one SQLite file: the triggers through one, the cancels
 * and reads through another, then both stopped and a third started. Prints `ok - <name>` or `not ok - <name>`; any
 * failure exits non-zero.
 *
 * No step races the clock (ticket 143). Every request is aborted past `REQUEST_MS`, failing the check by name, so k
 * requests in a row end within k × REQUEST_MS or fail; requests sent together count once. Timers that are listed and
 * cancelled but never waited for are due `PENDING_MS` (an hour) ahead, past the check's own limit. Timers cancelled and
 * then waited past are due `CANCEL_LEAD` ahead: their triggers are sent together, then their cancels together, two
 * requests in a row, so 2 × REQUEST_MS. (The race's timers are cancelled about their time on purpose: either answer is
 * checked.)
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Fn, Http } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const REQUEST_MS = 15_000
const PENDING_MS = 3_600_000
const CANCEL_LEAD = 2 * REQUEST_MS
/** `fetch`, its failure naming the request (method, port, path) and its cause's code: a reset connection says which. */
const namedFetch = (input: string | Request, init: RequestInit = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url)
  const method = init.method ?? (typeof input === "string" ? "GET" : input.method)
  return fetch(input, init).catch((e: Error & { cause?: { code?: string; message?: string } }) => {
    throw new Error(`${method} :${url.port}${url.pathname}${url.search}: ${e.message} (${e.cause?.code ?? "no code"}: ${e.cause?.message ?? ""})`, { cause: e })
  })
}
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "150 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket71-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t71counter", {
  make: { start: Schema.Number },
  methods: { add: { argument: { by: Schema.Number }, result: Schema.Number }, get: { result: Schema.Number } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number }),
  on: { start: ({ argument: { start } }) => ({ state: { n: start } }) },
  methods: {
    add: ({ state, argument, succeed }) => ({ state: { n: state.n + argument.by }, do: [succeed(state.n + argument.by)] }),
    get: ({ state, succeed }) => [succeed(state.n)]
  }
})
/** What the function ran, by its argument (the runners are in this process). */
const ran = new Set<string>()
const Remind = Fn.define("t71remind", { argument: Schema.String, result: Schema.String })
const remind = Fn.implement(Remind)((s) => Effect.sync(() => { ran.add(s); return s }))

/** A seeded generator (the race's delays), so a failing seed is found again. */
const seeded = (seed: number) => { let x = seed >>> 0 || 1; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32 } }

/** The race's outcomes, checked after the restart. */
const raced: Array<{ start: number; seed: number; a: boolean; f: boolean }> = []
interface Ref { readonly actor?: { readonly actor: string; readonly key: string }; readonly method?: string; readonly function?: string; readonly timer: string }

const body = Effect.gen(function* () {
  const file = join(dir, "t71.db")
  const hosting = { actors: [counter], functions: remind, sqlite: file }
  const inspection = Http.bearer({ token: "t71" })
  const auth = { authorization: "Bearer t71" }
  const [httpA, httpB, httpC] = [base + 1, base + 2, base + 3]
  const first = yield* Scope.make()
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 10 }, http: { port: httpA } }) as never, first)
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 15 }, http: { port: httpB, inspection } }) as never, first)
  const req = (port: number, path: string, init: RequestInit = { method: "POST" }) =>
    Effect.promise(() => namedFetch(`http://127.0.0.1:${port}${path}`, { ...init, signal: AbortSignal.timeout(REQUEST_MS) }).then(async (r) => ({ status: r.status, text: await r.text(), timer: r.headers.get("shem-timer") })))
  const key = (start: number) => `arg:${JSON.stringify({ start })}`
  const path = (start: number) => `/t71counter/${encodeURIComponent(key(start))}`
  const get = (port: number, start: number) => Effect.map(req(port, `${path(start)}/get`), (r) => { assert.equal(r.status, 200, r.text); return JSON.parse(r.text) as number })
  /** A call triggered at `at` through `port`: its reference, checked against its 202. */
  const triggerAt = (port: number, route: string, argument: unknown, at: Date) => Effect.map(req(port, route, {
    method: "POST", body: JSON.stringify(argument), headers: { prefer: "respond-async", "trigger-at": at.toISOString(), "content-type": "application/json" }
  }), (r) => {
    assert.equal(r.status, 202, r.text)
    const ref = JSON.parse(r.text) as Ref
    assert.match(ref.timer, /^t-[0-9a-f-]{36}$/, "an unguessable id, t-...")
    assert.equal(r.timer, ref.timer, "Shem-Timer carries the id")
    return ref
  })
  const addAt = (port: number, start: number, by: number, at: Date) => Effect.map(triggerAt(port, `${path(start)}/add`, { by }, at), (ref) => {
    assert.deepEqual(ref, { actor: { actor: "t71counter", key: key(start) }, method: "add", timer: ref.timer })
    return ref
  })
  const remindAt = (port: number, s: string, at: Date) => Effect.map(triggerAt(port, "/fn/t71remind", s, at), (ref) => {
    assert.deepEqual(ref, { function: "t71remind", timer: ref.timer })
    return ref
  })
  const cancelPath = (ref: Ref) => ref.function !== undefined ? `/fn/${encodeURIComponent(ref.function)}/timers/${encodeURIComponent(ref.timer)}/cancel`
    : `/${ref.actor!.actor}/${encodeURIComponent(ref.actor!.key)}/${ref.method}/timers/${encodeURIComponent(ref.timer)}/cancel`
  const cancel = (port: number, ref: Ref) => Effect.map(req(port, cancelPath(ref)), (r) => { assert.equal(r.status, 200, r.text); return JSON.parse(r.text) as unknown })
  // (an actor's timed calls with that actor in scope, `start`; a wider listing lists the functions', decision 391)
  const calls = (start?: number) => Effect.map(req(httpB, `/?calls&state=pending${start === undefined ? "" : `&actor=t71counter&key=${encodeURIComponent(key(start))}`}`, { headers: auth }), (r) => {
    assert.equal(r.status, 200, r.text)
    return (JSON.parse(r.text) as { calls: Array<{ kind: string; target: unknown; at?: string; timer?: Ref }> }).calls
  })
  const inspect = (start: number) => Effect.map(req(httpB, path(start), { headers: auth }), (r) => {
    assert.equal(r.status, 200, r.text)
    return (JSON.parse(r.text) as { timers: Array<{ at: string; wire: string; method?: string; timer?: string }> }).timers
  })
  const until = (what: string, ok: () => Effect.Effect<boolean>, ms = 40_000) => Effect.gen(function* () {
    const end = Date.now() + ms
    while (!(yield* ok())) {
      if (Date.now() > end) assert.fail(`waited ${ms} ms for ${what}`)
      yield* Effect.sleep("100 millis")
    }
  })

  // (the actors exist: inspect reads a stored one)
  for (const s of [0, 1, 2, 3]) assert.equal(yield* get(httpA, s * 1000), s * 1000)

  // ---- pending: listed and inspected with their references, then cancelled (true), again (false), no longer listed
  const far = new Date(Date.now() + PENDING_MS)
  const pendingAdd = yield* addAt(httpA, 0, 5, far)
  const pendingFn = yield* remindAt(httpA, "listed", far)
  const control = yield* addAt(httpA, 1000, 7, far)
  const listed = [...(yield* calls()), ...(yield* calls(0))]
  const timed = (ref: Ref) => listed.find((c) => c.timer?.timer === ref.timer)
  assert.deepEqual(timed(pendingAdd)?.timer, pendingAdd, "the listing carries the actor's timer reference")
  assert.deepEqual(timed(pendingFn)?.timer, pendingFn, "and the function's")
  assert.equal(timed(pendingAdd)?.at, far.toISOString())
  const inspected = yield* inspect(0)
  assert.deepEqual(inspected.map((t) => [t.wire, t.method, t.timer]), [["invoke", "add", pendingAdd.timer]], "inspect lists the pending timer with its id")
  // (a reference rebuilt with another method, or another actor, is not this timer's)
  assert.deepEqual(yield* cancel(httpB, { ...pendingAdd, method: "get" }), { cancelled: false })
  assert.deepEqual(yield* cancel(httpB, { ...pendingAdd, actor: { actor: "t71counter", key: key(3000) } }), { cancelled: false })
  assert.deepEqual(yield* cancel(httpB, pendingAdd), { cancelled: true })
  assert.deepEqual(yield* cancel(httpB, pendingFn), { cancelled: true })
  assert.deepEqual(yield* cancel(httpA, pendingAdd), { cancelled: false }, "a second cancel")
  assert.deepEqual(yield* cancel(httpA, pendingFn), { cancelled: false }, "a second cancel of the function's")
  const after = [...(yield* calls()), ...(yield* calls(0)), ...(yield* calls(1000))]
  assert.ok(!after.some((c) => c.timer?.timer === pendingAdd.timer || c.timer?.timer === pendingFn.timer), "a cancelled timer is not listed")
  assert.ok(after.some((c) => c.timer?.timer === control.timer), "the control still is")
  assert.deepEqual(yield* inspect(0), [], "nor inspected")
  assert.deepEqual(yield* cancel(httpB, control), { cancelled: true }, "the control, cancelled last")

  // ---- cancelled before their time (sent together, then cancelled together): they never run past it, across the
  // restart below, while the one beside them runs
  const due = new Date(Date.now() + CANCEL_LEAD)
  const [goneAdd, goneFn, kept] = (yield* Effect.all([addAt(httpA, 0, 5, due), remindAt(httpA, "pending", due), addAt(httpA, 1000, 7, due)], { concurrency: 3 })) as Array<Ref>
  assert.deepEqual(yield* Effect.all([cancel(httpB, goneAdd!), cancel(httpB, goneFn!)], { concurrency: 2 }), [{ cancelled: true }, { cancelled: true }])
  assert.ok(Date.now() < due.getTime(), "the cancels ended before the time")

  // ---- never made; refusals
  assert.deepEqual(yield* cancel(httpB, { function: "t71remind", timer: "t-never-made" }), { cancelled: false })
  assert.deepEqual(yield* cancel(httpB, { actor: { actor: "t71counter", key: key(0) }, method: "add", timer: "t-never-made" }), { cancelled: false })
  assert.equal((yield* req(httpB, `/fn/t71nosuch/timers/t-x/cancel`)).status, 404)
  assert.equal((yield* req(httpB, `/t71counter/${encodeURIComponent(key(0))}/nosuch/timers/t-x/cancel`)).status, 404)
  assert.equal((yield* req(httpB, `/t71counter/${encodeURIComponent('arg:{"start":"x"}')}/add/timers/t-x/cancel`)).status, 400)
  assert.equal((yield* req(httpB, `${path(0)}/add/timers/t-x/cancel`, { method: "GET" })).status, 405)

  // ---- fired: false, its effect stands (the actor's and the function's)
  const soon = new Date(Date.now() + 1_500)
  const firedAdd = yield* addAt(httpA, 2000, 10, soon)
  const firedFn = yield* remindAt(httpA, "fired", soon)
  yield* until("the fired timers", () => Effect.map(get(httpB, 2000), (n) => n === 2010 && ran.has("fired")))
  assert.deepEqual(yield* cancel(httpB, firedAdd), { cancelled: false })
  assert.deepEqual(yield* cancel(httpB, firedFn), { cancelled: false })
  assert.equal(yield* get(httpB, 2000), 2010, "its effect stands")

  // ---- the race, over seeded delays: true and it never runs, or false and it runs (exactly once)
  const outcomes: Array<string> = []
  for (let seed = 1; seed <= 8; seed++) {
    const r = seeded(seed * 7919)
    const start = 10_000 + seed
    yield* get(httpA, start)
    const at = new Date(Date.now() + 1_200)
    const a = yield* addAt(httpA, start, 1, at)
    const f = yield* remindAt(httpA, `race-${seed}`, at)
    yield* Effect.sleep(`${Math.round(at.getTime() - Date.now() - 250 + r() * 500)} millis` as never)
    const [ca, cf] = (yield* Effect.all([cancel(httpB, a), cancel(seed % 2 === 0 ? httpA : httpB, f)], { concurrency: 2 })) as Array<{ cancelled: boolean }>
    if (!ca!.cancelled) yield* until(`seed ${seed}: the actor's call that was not cancelled`, () => Effect.map(get(httpB, start), (n) => n === start + 1))
    if (!cf!.cancelled) yield* until(`seed ${seed}: the function call that was not cancelled`, () => Effect.sync(() => ran.has(`race-${seed}`)))
    outcomes.push(`${seed}:${ca!.cancelled ? "a-cancelled" : "a-ran"},${cf!.cancelled ? "f-cancelled" : "f-ran"}`)
    // (the cancelled ones checked after the restart, past their time)
    raced.push({ start, seed, a: ca!.cancelled, f: cf!.cancelled })
  }

  // ---- every runner stopped, before the pending timers' time; a new one started on the file: the cancelled never run
  yield* Scope.close(first, Exit.void)
  const second = yield* Scope.make()
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 5 }, http: { port: httpC } }) as never, second)
  yield* until("the timer beside the cancelled ones, after the restart", () => Effect.map(get(httpC, 1000), (n) => n === 1007), 60_000)
  // (past the cancelled timers' time, with a margin for the persisted copies' poll)
  yield* Effect.sleep(`${Math.max(0, due.getTime() + 5_000 - Date.now())} millis` as never)
  assert.equal(yield* get(httpC, 0), 0, "the cancelled actor's call never ran, across the restart")
  assert.ok(!ran.has("pending"), "the cancelled function call never ran, across the restart")
  for (const r of raced) {
    assert.equal(yield* get(httpC, r.start), r.a ? r.start : r.start + 1, `seed ${r.seed}: the actor's call ${r.a ? "never ran" : "ran once"}`)
    assert.equal(ran.has(`race-${r.seed}`), !r.f, `seed ${r.seed}: the function call ${r.f ? "never ran" : "ran"}`)
  }
  assert.deepEqual(yield* cancel(httpC, goneAdd!), { cancelled: false }, "after the restart, still false")
  assert.deepEqual(yield* cancel(httpC, kept!), { cancelled: false }, "the one beside them, fired")
  console.log(`# race outcomes: ${outcomes.join(" ")}`)
  yield* Scope.close(second, Exit.void)
})
await Effect.runPromise(check("T71-CL1 a runner's Trigger-At 202 answers the timer's reference (Shem-Timer its id), listed by calls and inspect while pending; POST .../timers/<id>/cancel through another runner drops a pending timer of an actor or a function (cancelled: true; never runs, past its time and across a restart of every runner), and answers false a second time, for a fired one (its effect stands), an id never made, and another method or actor; racing the firing over 8 seeds, true and never run or false and run; 404, 400, 405", body as Effect.Effect<void, unknown, never>) as never)
if (failed) process.exit(1)
process.exit(0)
