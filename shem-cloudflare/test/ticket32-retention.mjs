// Ticket 32, on Miniflare: a submitted invocation's record is kept in its actor's object while it runs and for the
// host's `receiptRetention` after its end, then deleted by the object's alarm, its elements with it; an attach after
// the deletion fails with `Invocation.ReceiptNotFound` (404 tagged so over HTTP), as does a receipt never submitted or
// holding another method's handle: the same checks, the same answers, as on memory, SQLite and Cluster
// (shem/test/receipt-retention.ts, shem-cluster/test/ticket32.ts). Before the fix the object kept every record for ever,
// and a receipt with no record ended interrupted (409). The deletion is waited for on what the object has stored
// (test/store-peek.mjs), never at a fixed time. An attach is decided by the record's deadline, even while its deletion
// lags (CF5, the object's alarm held), and a submission may ask its own retention (CF6), as on every provider. A
// retry, an attach of the receipt, never runs the call again: while it runs, after its end, and around its record's
// deletion (CF8 to CF10, parity with Golem's outside retries). A stream whose record goes under it mid-stream (its
// object lost after an element, its record past its deadline when reached again) ends over HTTP with the 404's body
// as its last line, and `Http.provider` fails the call with ReceiptNotFound after its elements (CF12, decision 391).
// An attach past ATTACH_BOUND (50 s, the real one) answers "still running", its invocation running on, and
// `Http.provider` attaches again to the end (CF13, decision 517).
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero. (`SHEM_T32_CF_ONLY=<check>`: only
// the checks whose names hold it, which then run alone: the mutants' runs, test/attach-bound-mutants.mjs)
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Invocation, ShemProvider } from "shem"
import { ATTACH_BOUND } from "shem/provider"
import { calibrated, calibration, deadlineIn, stall } from "shem/test-clock"
import { tempDir } from "./temp.mjs"
import { send } from "./send.mjs"
import { look, until } from "./store-peek.mjs"

/** The retention the Worker's host keeps (ms). */
const R = 1000
const definitions = `
export const Desk = Actor.define("rrdesk", {
  methods: {
    next: { result: Schema.Number },
    other: { result: Schema.String },
    slow: { argument: { millis: Schema.Number }, result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    once: { argument: { millis: Schema.Number }, result: Schema.Number },
    spin: { argument: { rounds: Schema.Number }, result: Schema.Number },
    spinTo: { argument: { until: Schema.Number }, result: Schema.Number },
    drip: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String }
  }
})
`
const source = `
import { Effect, Schema } from "effect"
import { Actor, Method, Timer, Call } from "shem"
import { host } from "./shem-cloudflare.js"
import { peekable, withStorePeek } from "../test/store-peek-worker.mjs"
${definitions}
const desk = Actor.implement(Desk)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    other: Method.implement(Desk.methods.other)({ on: { start: ({ succeed }) => [succeed("other")] } }),
    slow: Method.implement(Desk.methods.slow)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => [request.t({ millis: argument.millis })], response: { t: ({ succeed }) => [succeed(42)] } }
    }),
    count: Method.implement(Desk.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    // (each run counted, by a \`next\` to itself, then a sleep: CF8 to CF10 count the runs by \`next\` around them)
    once: Method.implement(Desk.methods.once)({
      calls: { t: Call.one(Timer.Sleep), n: Call.one(Desk.methods.next) },
      on: { start: ({ argument, request, trigger, self }) => [trigger.n(undefined, self), request.t({ millis: argument.millis })], response: { t: ({ succeed }) => [succeed(7)] } }
    }),
    // (a long turn: \`rounds\` rounds of pure arithmetic, no clock, no host call (a handler is pure, and may be
    // evaluated more than once for a turn); CF11 times it from outside)
    spin: ({ argument, succeed }) => { let x = 0; for (let n = 0; n < argument.rounds; n++) for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; return [succeed(x < 0 ? -1 : argument.rounds)] },
    // (a long turn ended by the clock at its deadline, \`until\` (absolute, so every evaluation of the turn ends then),
    // one clock read a round: CF11's, ticket 405. The worker's source is a string here, which handler-purity.mjs does
    // not read, so this handler needs no exemption there)
    spinTo: Method.implement(Desk.methods.spinTo)({
      on: { start: ({ argument, succeed }) => { let now = Date.now(), x = 0; while (now < argument.until) { for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; if (x < 0) break; now = Date.now() } return [succeed(now)] } }
    }),
    // (1, then 2 and the end once its timer fires: CF13's stream past the attach's bound)
    drip: Method.implement(Desk.methods.drip)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, emit, request }) => [emit(1), request.t({ millis: argument.millis })], response: { t: ({ emit, succeed }) => [emit(2), succeed("done")] } }
    })
  }
})
const hosted = host({ actors: [desk], receiptRetention: "${R} millis" })
export const ShemActor = peekable(hosted.ShemActor)
export default withStorePeek(hosted.worker)
`
const Desk = Actor.define("rrdesk", {
  methods: {
    next: { result: Schema.Number },
    other: { result: Schema.String },
    slow: { argument: { millis: Schema.Number }, result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    once: { argument: { millis: Schema.Number }, result: Schema.Number },
    spin: { argument: { rounds: Schema.Number }, result: Schema.Number },
    spinTo: { argument: { until: Schema.Number }, result: Schema.Number },
    drip: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String }
  }
})
const dir = tempDir(join(tmpdir(), "shem-cf-t32-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  if (process.env.SHEM_T32_CF_ONLY && !name.includes(process.env.SHEM_T32_CF_ONLY)) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
// (an attach, a read, harmless twice (ticket 134): sent with a key of its own, so `send` sends it again when workerd
// closed its kept-open connection unread, ticket 624)
let attaches = 0
const attachKey = () => `attach-${process.pid}-${++attaches}`
const post = async (path, body) => {
  const r = await send(mf, `http://shem${path}`, { method: "POST", headers: { "idempotency-key": attachKey() }, signal: AbortSignal.timeout(30000), ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (url, init) => send(mf, url, init) })))
const run = (e) => Effect.runPromise(Effect.provide(e, client))
const attach = (r) => Effect.exit(Effect.flatMap(Invocation.attach(Desk)(r), (call) => Effect.isEffect(call) ? call : Ch.runCollect(call)))
const notFound = (exit, what) => {
  const e = Exit.findErrorOption(exit)
  assert.ok(Option.isSome(e) && e.value instanceof Invocation.ReceiptNotFound, `${what}: ${String(exit)}`)
  return e.value
}
/** The object of the actor `rrdesk/<key>` (every check's: the actor has no constructor): until it keeps no
 *  submitted invocation's record (its records, their elements and deadlines all deleted, and nothing left to purge).
 *  The checks run one after another, each waiting for this, so a record kept is one of the check's own. */
const RECORD_KEYS = ["rcpt", "rel", "rexp", "purge"]
const gone = (key, what) => until(mf, `rrdesk/${key}`, (l) => RECORD_KEYS.every((k) => (l.keys[k] ?? 0) === 0), what)
const named = (key) => `rrdesk/${key}`

const saved = console.error
try {
  console.error = () => {}
  await check("T32-CF1 storage returns to its size over N submits once their retention has passed; attach before the deadline works, after the deletion fails with ReceiptNotFound", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const key = Actor.idOf(c).key
    yield* c.next()
    const r0 = yield* c.next.submit()
    yield* Effect.promise(() => gone(key, "the first record deleted"))
    const before = (yield* Effect.promise(() => look(mf, named(key)))).keys
    assert.ok(r0.handle.length > 0)
    // (each attached as soon as it is submitted: one that starts within R of its submission's start is before its
    // deadline and must hear its end; one later, on a loaded machine, may find it deleted, which is right, and is
    // counted: at most a third may be)
    const receipts = []
    let late = 0
    for (let i = 0; i < 20; i++) {
      const t0 = Date.now()
      const r = yield* c.next.submit()
      receipts.push(r)
      const onTime = Date.now() < t0 + R
      const x = yield* attach(r)
      if (Exit.isSuccess(x)) assert.equal(x.value, i + 3)
      else if (onTime) assert.fail(`an attach before the deadline: ${String(x)}`)
      else { notFound(x, "an attach after the deadline"); late++ }
    }
    assert.ok(late <= 20 / 3, `${late} of 20 attaches started past their deadline: the machine is too loaded for this check`)
    yield* Effect.promise(() => gone(key, "every record deleted"))
    const after = (yield* Effect.promise(() => look(mf, named(key)))).keys
    // (what else the object keeps, its snapshot and name, is as it was: the store is back to its size)
    const sansStamp = (keys) => Object.fromEntries(Object.entries(keys).filter(([k]) => !["host", "hostParts", "outSeq", "cendScanned"].includes(k)))
    assert.deepEqual(sansStamp(after), sansStamp(before), `the store is back to its size: ${JSON.stringify(before)} then ${JSON.stringify(after)}`)
    for (const r of receipts.slice(0, 3)) notFound(yield* attach(r), "an attach after the deletion")
  })))
  await check("T32-CF2 an invocation running past the retention attaches, and its record goes the retention after its end", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    // (its timer starts after its submission does, so it runs until 8R after that at least, and its record is kept
    // until 9R after: an attach starting past R and before 9R is past the retention, and before the deadline)
    const t0 = Date.now()
    const r = yield* c.slow.submit({ millis: 8 * R })
    yield* Effect.sleep(R + R / 2)
    const at = Date.now() - t0
    assert.ok(at < 9 * R, `the attach started ${at} ms after the submission, past its deadline: the machine is too loaded for this check`)
    const x = yield* attach(r)
    assert.ok(Exit.isSuccess(x) && x.value === 42, `attached past the retention while it ran: ${String(x)}`)
    yield* Effect.promise(() => gone(Actor.idOf(c).key, "the record deleted after its end's retention"))
    notFound(yield* attach(r), "after the deletion")
  })))
  await check("T32-CF3 a receipt never submitted, or holding another method's handle, fails with ReceiptNotFound", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const r = yield* c.next.submit()
    const e = notFound(yield* attach({ actor: r.actor, method: "next", handle: "c-never" }), "never submitted")
    assert.deepEqual([e.actor.actor, e.method, e.handle], ["rrdesk", "next", "c-never"])
    notFound(yield* attach({ actor: r.actor, method: "other", handle: r.handle }), "another method's handle")
    notFound(yield* attach({ actor: r.actor, method: "count", handle: "c-never" }), "a stream's, never submitted")
    assert.ok(Exit.isSuccess(yield* attach(r)), "its own receipt attaches")
  })))
  await check("T32-CF4 over HTTP, 404 tagged ReceiptNotFound (a stream's too); a stream's record and elements deleted after its retention", async () => {
    const k = encodeURIComponent("arg:")
    const one = await post(`/rrdesk/${k}/next/receipts/c-never`)
    assert.equal(one.status, 404, one.text)
    assert.deepEqual(JSON.parse(one.text), { error: { _tag: "ReceiptNotFound", actor: { actor: "rrdesk", key: "arg:" }, method: "next", handle: "c-never" } })
    const stream = await post(`/rrdesk/${k}/count/receipts/c-never`)
    assert.equal(stream.status, 404, stream.text)
    await run(Effect.gen(function* () {
      const c = Actor.client(Desk)()
      const rs = yield* c.count.submit({ to: 3 })
      const xs = yield* attach(rs)
      assert.ok(Exit.isSuccess(xs) && Array.from(xs.value).join() === "1,2,3", String(xs))
      // (CF3's record goes too: the object keeps none once both have passed their retention)
      yield* Effect.promise(() => gone(Actor.idOf(c).key, "the stream's record and elements deleted"))
      notFound(yield* attach(rs), "a stream's after the deletion")
    }))
  })
  await check("T32-CF5 an attach at or past the stamped deadline fails with ReceiptNotFound while the record is still stored (its deletion held)", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const key = Actor.idOf(c).key
    const hold = (held) => Effect.promise(() => send(mf, `http://shem/store-hold/${encodeURIComponent(named(key))}`, { method: "POST", /* write */ body: JSON.stringify({ held }) }).then((r) => r.text()))
    yield* c.next()
    yield* hold(true)
    const r = yield* c.next.submit()
    assert.ok(Exit.isSuccess(yield* attach(r)), "attached before its deadline")
    yield* Effect.sleep(R + R / 2)
    const kept = yield* Effect.promise(() => look(mf, named(key)))
    assert.ok((kept.keys.rcpt ?? 0) > 0, `the record is still stored past its deadline: ${JSON.stringify(kept.keys)}`)
    notFound(yield* attach(r), "an attach past the deadline, the record still stored")
    yield* hold(false)
    yield* Effect.promise(() => gone(key, "the record deleted once released"))
  })))
  await check("T32-CF6 a submission's own retention (Invocation.withRetention, the Receipt-Retention header) keeps its record that long; the host's otherwise; a header that is no whole number of ms is refused, 400", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const t0 = Date.now()
    const long = yield* Invocation.withRetention(c.next.submit(), `${8 * R} millis`)
    const short = yield* c.next.submit()
    // (each ended by the time its attach answers: the short one's deadline is at most R past that)
    assert.ok(Exit.isSuccess(yield* attach(short)), "the host's retention not past")
    yield* Effect.sleep(R + R / 2)
    notFound(yield* attach(short), "the host's retention past")
    const x = yield* attach(long)
    if (Date.now() - t0 < 8 * R) assert.ok(Exit.isSuccess(x), `its own retention not past: ${String(x)}`)
    yield* Effect.promise(() => gone(Actor.idOf(c).key, "both records deleted"))
    const bad = yield* Effect.promise(async () => {
      const r = await send(mf, `http://shem/rrdesk/${encodeURIComponent("arg:")}/next/receipts`, { method: "POST", /* write: a submission */ headers: { "receipt-retention": "1.5" } })
      return { status: r.status, text: await r.text() }
    })
    assert.equal(bad.status, 400, bad.text)
  })))
  // Exactly once for retries (parity with Golem's outside retries, shem-golem/scripts/outside-retry.mjs): a caller
  // retries by attaching its receipt, and the call runs once (counted by the desk's `next`, read before and after:
  // one run adds two, its own `next` and the read). Mutant `attach-runs-again` (an attach that submits the call
  // anew): each counts two runs.
  const runsOf = (f) => Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const before = yield* c.next()
    yield* f
    return (yield* c.next()) - before - 1
  })
  await check("T32-CF8 a retry (an attach) while the call runs: one run, the same outcome on both", () => run(Effect.gen(function* () {
    const n = yield* runsOf(Effect.gen(function* () {
      const r = yield* Actor.client(Desk)().once.submit({ millis: 4 * R })
      const [a, retry] = yield* Effect.all([attach(r), Effect.andThen(Effect.sleep(R), attach(r))], { concurrency: "unbounded" })
      assert.ok(Exit.isSuccess(retry) && retry.value === 7, `the retry: ${String(retry)}`)
      assert.ok(Exit.isSuccess(a) && a.value === 7, `the first: ${String(a)}`)
    }))
    assert.equal(n, 1, "one run for a call and its retry")
  })))
  await check("T32-CF9 a retry after the call ended, within its retention: the same outcome, no second run", () => run(Effect.gen(function* () {
    const n = yield* runsOf(Effect.gen(function* () {
      const r = yield* Actor.client(Desk)().once.submit({ millis: R / 4 })
      const first = yield* attach(r), retry = yield* attach(r)
      assert.ok(Exit.isSuccess(first) && Exit.isSuccess(retry) && first.value === 7 && retry.value === 7, `${String(first)} / ${String(retry)}`)
    }))
    assert.equal(n, 1, "one run for a call and its retry after its end")
  })))
  await check("T32-CF10 retries timed around the record's deletion: the end or ReceiptNotFound, never a second run", () => run(Effect.gen(function* () {
    const key = Actor.idOf(Actor.client(Desk)()).key
    const n = yield* runsOf(Effect.gen(function* () {
      const r = yield* Actor.client(Desk)().once.submit({ millis: R / 4 })
      const first = yield* attach(r)
      assert.ok(Exit.isSuccess(first) && first.value === 7, String(first))
      const retries = yield* Effect.forEach([0, R / 2, R - 20, R, R + 20, 2 * R], (at) => Effect.andThen(Effect.sleep(at), attach(r)), { concurrency: "unbounded" })
      for (const x of retries) if (Exit.isFailure(x)) notFound(x, "a retry at the deletion"); else assert.equal(x.value, 7)
      yield* Effect.promise(() => gone(key, "the record deleted"))
      notFound(yield* attach(r), "a retry after the deletion")
    }))
    assert.equal(n, 1, "one run for a call and its retries around its record's deletion")
  })))
  // Parity (decision 391): an attach issued while its actor is in a long turn answers within ATTACH_PAST_TURN of the
  // turn's end, the bound shem/test/receipt-retention.ts measures, the same on every provider. The long turn ends by the
  // clock at its deadline (ticket 405: the mutant `calibrated`, SHEM_CLOCK_MUTANT, sizes it as before, and under
  // SHEM_PLANT_STALL=cf11:<ms> comes out short and is refused).
  const ATTACH_PAST_TURN = 1_000, LONG_TURN = 200
  await check("T32-CF11 an attach issued during its actor's long turn answers within ATTACH_PAST_TURN of the turn's end", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const r = yield* Invocation.withRetention(c.next.submit(), "1 minute")
    assert.ok(Exit.isSuccess(yield* attach(r)))
    // (the long turn: `spinTo`, ended by the clock at its deadline; under the mutant `calibrated`, as before, rounds of
    // `spin` sized from a calibrating spin timed from outside, the planted slow machine stopping it there)
    const cal = calibrated() ? calibration(50) : undefined
    if (cal) { cal.begin(); stall("cf11"); yield* c.spin({ rounds: cal.rounds }); cal.end() } else stall("cf11")
    const began = Date.now()
    const [ended, [x, answered]] = yield* Effect.all([
      Effect.map(cal ? c.spin({ rounds: cal.for(LONG_TURN) }) : c.spinTo({ until: deadlineIn(LONG_TURN) }), () => Date.now()),
      Effect.andThen(Effect.sleep(LONG_TURN / 10), Effect.map(attach(r), (x) => [x, Date.now()]))
    ], { concurrency: "unbounded" })
    assert.ok(Exit.isSuccess(x), String(x))
    // (its premise: the turn was long, as long as it was asked to be)
    assert.ok(ended - began >= LONG_TURN, `the long turn lasted ${ended - began} ms, not ${LONG_TURN}${cal ? ` (calibrated: a round ${cal.perRound().toFixed(1)} ms)` : ""}`)
    console.log(`# an attach during a long turn: answered ${answered - ended} ms after the turn's end`)
    assert.ok(answered <= ended + ATTACH_PAST_TURN, `the attach answered ${answered - ended} ms after the long turn ended (bound ${ATTACH_PAST_TURN} ms)`)
  })))
  // (parity, decision 391: a stream whose record goes under it mid-stream ends as on every provider)
  await check("T32-CF12 over HTTP: a stream's record gone under it ends with the line tagged ReceiptNotFound, and Http.provider fails with it", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const key = Actor.idOf(c).key
    // (its object lost after the first element, and its record past its deadline when reached again: store-lapse)
    const lapse = (handle) => Effect.promise(() => send(mf, `http://shem/store-lapse/${encodeURIComponent(named(key))}`, { method: "POST", /* write */ body: JSON.stringify({ handle }) }))
    const r = yield* c.count.submit({ to: 3 })
    yield* lapse(r.handle)
    const raw = yield* Effect.promise(() => post(`/rrdesk/${encodeURIComponent(key)}/count/receipts/${encodeURIComponent(r.handle)}`))
    assert.equal(raw.status, 200, raw.text)
    assert.deepEqual(raw.text.trim().split("\n").map((l) => JSON.parse(l)),
      [{ element: 1 }, { error: { _tag: "ReceiptNotFound", actor: { actor: "rrdesk", key }, method: "count", handle: r.handle } }])
    const r2 = yield* c.count.submit({ to: 3 })
    yield* lapse(r2.handle)
    const heard = []
    const x = yield* Effect.exit(Effect.flatMap(Invocation.attach(Desk)(r2), (call) => Ch.runForEach(call, (n) => Effect.sync(() => { heard.push(n) }))))
    assert.deepEqual(heard, [1], "the elements before the lapse, through Http.provider")
    const e = notFound(x, "a stream's record gone under it, through Http.provider")
    assert.deepEqual([e.actor.actor, e.method, e.handle], ["rrdesk", "count", r2.handle])
    yield* Effect.promise(() => gone(key, "its records deleted"))
  })))
  // (decision 517, with the real bound: a Worker's answer has no documented limit, so this is the one provider that
  // waits out ATTACH_BOUND itself; two raw re-attaches and two through Http.provider, side by side)
  await check("T32-CF13 over HTTP an attach past ATTACH_BOUND answers still running, its invocation running on, and Http.provider attaches again to the end", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const key = Actor.idOf(c).key, k = encodeURIComponent(key)
    const LONG = ATTACH_BOUND + 8_000
    // (kept 30 s past their ends: read again after the attaches through Http.provider end)
    const r = yield* Invocation.withRetention(c.slow.submit({ millis: LONG }), "30 seconds"), rs = yield* Invocation.withRetention(c.drip.submit({ millis: LONG }), "30 seconds")
    const r2 = yield* c.slow.submit({ millis: LONG }), rs2 = yield* c.drip.submit({ millis: LONG })
    const long = async (path) => { const t0 = Date.now(); const res = await send(mf, `http://shem${path}`, { method: "POST", headers: { "idempotency-key": attachKey() }, signal: AbortSignal.timeout(3 * ATTACH_BOUND) }); return { status: res.status, text: await res.text(), ms: Date.now() - t0 } }
    const [first, streamed, x, xs] = yield* Effect.all([
      Effect.promise(() => long(`/rrdesk/${k}/slow/receipts/${encodeURIComponent(r.handle)}`)),
      Effect.promise(() => long(`/rrdesk/${k}/drip/receipts/${encodeURIComponent(rs.handle)}`)),
      attach(r2), attach(rs2)
    ], { concurrency: "unbounded" })
    assert.deepEqual([first.status, JSON.parse(first.text)], [202, { running: { elements: 0, received: 0 } }], `the first attach past its bound: ${first.status} ${first.text}`)
    assert.ok(first.ms >= ATTACH_BOUND && first.ms < LONG, `still running answered after ${first.ms} ms (bound ${ATTACH_BOUND})`)
    assert.equal(streamed.status, 200, streamed.text)
    assert.deepEqual(streamed.text.trim().split("\n").map((l) => JSON.parse(l)), [{ element: 1 }, { running: { elements: 1, received: 0 } }], `a stream past its bound: ${streamed.text}`)
    assert.ok(Exit.isSuccess(x) && x.value === 42, `the call through Http.provider, past its bound: ${String(x)}`)
    assert.ok(Exit.isSuccess(xs), `a stream through Http.provider: ${String(xs)}`)
    assert.deepEqual(Array.from(xs.value), [1, 2], "a stream's elements through Http.provider, each once")
    // (the invocations the raw attaches left ran on, not interrupted)
    const y = yield* attach(r)
    assert.ok(Exit.isSuccess(y) && y.value === 42, `the invocation the raw attach left: ${String(y)}`)
    const ys = yield* attach(rs)
    assert.ok(Exit.isSuccess(ys) && Array.from(ys.value).join() === "1,2", `the stream the raw attach left: ${String(ys)}`)
    yield* Effect.promise(() => gone(key, "its records deleted"))
  })))
  // (last: its records kept an hour stay to the end)
  await check("T32-CF7 the alarm reads only the records due, never every record kept: rows read count what is due", () => run(Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const key = Actor.idOf(c).key
    const reads = () => Effect.promise(() => send(mf, `http://shem/store-reads/${encodeURIComponent(named(key))}`, { method: "POST", /* write: it starts the count again */ body: "{}" }).then((r) => r.json()))
    const KEPT = 100, DUE = 5
    for (let i = 0; i < KEPT; i++) yield* Invocation.withRetention(c.next.submit(), "1 hour")
    yield* Effect.promise(() => until(mf, named(key), (l) => (l.keys.rexp ?? 0) === KEPT, "the kept ones ended"))
    yield* reads()
    for (let i = 0; i < DUE; i++) yield* c.next.submit()
    yield* Effect.promise(() => until(mf, named(key), (l) => (l.keys.rexp ?? 0) === KEPT && (l.keys.rcpt ?? 0) === KEPT && (l.keys.purge ?? 0) === 0, "the due ones deleted"))
    const { rows } = yield* reads()
    // (each due record: read as its end is written and as it is deleted, its mark listed once; a few per record, never
    // the hundred kept)
    assert.ok(rows <= 6 * DUE, `${rows} record rows read for ${DUE} due among ${KEPT + DUE} kept`)
  })))
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
