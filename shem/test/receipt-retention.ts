/**
 * Ticket 32: a submitted invocation's record is kept while the invocation runs and for its retention after its end
 * (`ShemProvider.ReceiptRetention`, 24 hours unless set), then deleted, so storage stays bounded for a program that
 * submits for ever. Before the fix every record was kept for ever, all in one store entry rewritten whole at every
 * change. On memory and SQLite (across a restart too), on a store that cannot list its ids, and over `Http.handler`
 * and `Http.provider`:
 *
 * - RR1 storage returns to its size over N submits once their retention has passed (waiting for the deletion itself,
 *   not a time), each attach before the deadline hears its invocation's end, and one after the deletion fails with
 *   `ReceiptNotFound`;
 * - RR2 a write costs one record: the bytes one submission writes do not grow with the records kept;
 * - RR3 an invocation that runs longer than the retention attaches while it runs and for the retention after its end;
 * - RR4 a receipt never submitted, and one holding another method's handle, fail with `ReceiptNotFound`;
 * - RR5 SQLite across a restart: a record kept before its deadline, deleted by the provider started after it;
 * - RR6 a store that cannot list its ids reuses its slots: no more than the records held at once;
 * - RR7 a store from before (every record in one entry) moves each to an entry of its own, and empties the one; an
 *   earlier version's ended record gets no deadline (not migrated: Shem had no release before ticket 32);
 * - RR8 over HTTP: a re-attach with no record answers 404 tagged `ReceiptNotFound` (streams too), and `Http.provider`
 *   fails the call with it;
 * - RR9 an attach is decided by the stamped deadline: at or after it, `ReceiptNotFound`, though the store still holds
 *   the record (one whose deletion lags), on memory and SQLite;
 * - RR10 a submission's own retention (`Invocation.withRetention`): kept that long, at most `MaxReceiptRetention`; a
 *   negative or endless one refused; a provider whose default is past its maximum refused; over HTTP, the
 *   `Receipt-Retention` header (a bad one 400);
 * - RR11 memory's sweep takes only the records due: it never walks the records kept (counted);
 * - RR12 SQLite: an ended record is held only in the store, a restart reads only the running ones, and the sweep and
 *   its next deadline go through the deadline's index (the query plans);
 * - RR13 to RR15, exactly once for retries (parity with Golem's outside retries, scripts/outside-retry.mjs): a caller
 *   retries by attaching its receipt, and the call runs once: a retry while it runs hears the same end (RR13), one
 *   after its end within the retention too (RR14), and retries timed around the record's deletion hear the end or
 *   `ReceiptNotFound`, never a second run (RR15). Mutant `attach-runs-again` (an attach that submits the call anew,
 *   applied by hand): each counts two runs;
 * - RR16 parity (decision 391): an attach issued while its actor is in a long turn (computing, no host call) answers
 *   within `ATTACH_PAST_TURN` of that turn's end, the same bound on every provider (Golem: scripts/attach-long-turn.mjs).
 *   Mutant `attach-behind-queue` (`SHEM_RR_MUTANT`: the attach waits behind a later turn of twice the bound, as a look
 *   queued behind the actor's own turns would): refused. The long turn is `spinTo`, ended by the clock at a deadline
 *   (ticket 405; `shem/test-clock`), and checked to have lasted `LONG_TURN`: the mutant `calibrated`
 *   (`SHEM_CLOCK_MUTANT`, the old sizing by calibrated rounds) under a planted slow machine (`SHEM_PLANT_STALL=rr16:<ms>`,
 *   the machine stopped while it calibrates) comes out short, and is refused.
 * - RR17 parity (decision 391) over HTTP: a re-attached stream whose record goes under it after it began ends with the
 *   404's body as its end line, tagged `ReceiptNotFound`, and `Http.provider` fails the call with it after its elements.
 *
 * - RR18 over HTTP: an attach past its bound answers "still running" (202, or a stream's last line), its invocation
 *   running on, and `Http.provider` attaches again until the end: elements once each, input passed on once each.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Duration, Effect, Exit, Fiber, Layer, Logger, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Http, Invocation, Method, ShemProvider, Timer } from "../src/shem/index.js"
import { SYSTEM } from "../src/shem/internal/launch.js"
import type { Receipt } from "../src/shem/internal/launch.js"
import { AttachBound } from "../src/shem/internal/forms.js"
import type { LocalSystem, SystemStore } from "../src/shem/internal/local.js"
import { tempDir } from "./temp.js"
import { calibrated, calibration, deadlineIn, stall } from "./by-the-clock.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

const Desk = Actor.define("rrdesk", {
  methods: {
    next: { result: Schema.Number },
    other: { result: Schema.String },
    slow: { argument: Schema.Struct({ millis: Schema.Number }), result: Schema.Number },
    count: { argument: Schema.Struct({ to: Schema.Number }), emits: Schema.Number, result: Schema.String },
    once: { argument: Schema.Struct({ millis: Schema.Number }), result: Schema.Number },
    spin: { argument: Schema.Struct({ rounds: Schema.Number }), result: Schema.Number },
    spinTo: { argument: Schema.Struct({ until: Schema.Number }), result: Schema.Number },
    drip: { argument: Schema.Struct({ gap: Schema.Number }), emits: Schema.Number, result: Schema.String },
    tally: { receives: Schema.Number, result: Schema.Number }
  }
})
/** A million steps of arithmetic, pure: a round of `spin`. */
const spinRound = (): number => { let x = 0; for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; return x }
/** `rrdesk.spinTo`: rounds until the clock reads `until` (absolute, so every evaluation of the turn ends then), the
 *  time it stopped; its own constant, so handler-purity.mjs's exemption names this handler alone (ticket 405). */
const deskSpinTo = Method.implement(Desk.methods.spinTo)({
  on: { start: ({ argument, succeed }) => { let now = Date.now(); while (now < argument.until) { if (spinRound() < 0) break; now = Date.now() } return [succeed(now)] } }
})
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
    count: Method.implement(Desk.methods.count)({
      on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] }
    }),
    // (each run counted, by a `next` to itself, then a sleep: RR13 to RR15 count the runs by `next` after)
    once: Method.implement(Desk.methods.once)({
      calls: { t: Call.one(Timer.Sleep), n: Call.one(Desk.methods.next) },
      on: { start: ({ argument, request, trigger, self }) => [trigger.n(undefined, self), request.t({ millis: argument.millis })], response: { t: ({ succeed }) => [succeed(7)] } }
    }),
    // (a long turn: `rounds` rounds of pure arithmetic, no clock, no host call (a handler is pure, and may be
    // evaluated more than once for a turn); RR16 times it from outside)
    spin: ({ argument, succeed }) => { let x = 0; for (let n = 0; n < argument.rounds; n++) for (let i = 0; i < 1_000_000; i++) x = (x * 31 + i) % 1_000_003; return [succeed(x < 0 ? -1 : argument.rounds)] },
    spinTo: deskSpinTo,
    // (three elements `gap` ms apart, then its end: RR18's stream past the attach's bound)
    drip: Method.implement(Desk.methods.drip)({
      state: Schema.Struct({ n: Schema.Number, gap: Schema.Number }),
      calls: { t: Call.many(Timer.Sleep) },
      on: {
        start: ({ argument, emit, request }) => ({ state: { n: 1, gap: argument.gap }, do: [emit(1), request.t({ millis: argument.gap }, { key: "1" })] }),
        response: { t: ({ state, emit, request, succeed }) => state.n >= 3 ? [succeed("done")] : { state: { ...state, n: state.n + 1 }, do: [emit(state.n + 1), request.t({ millis: state.gap }, { key: String(state.n + 1) })] } }
      }
    }),
    // (what it receives summed, until a 0: RR18's input across attaches)
    tally: Method.implement(Desk.methods.tally)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    })
  }
})

/** A store in memory whose entries a test can read, and which records every write's bytes; `ids` left out on request
 *  (a store that cannot list its ids). */
const recording = (listable = true) => {
  const m = new Map<string, string>()
  let clients: string | undefined
  const writes: Array<{ readonly id: string; readonly bytes: number }> = []
  const store: SystemStore = {
    save: (id, snap) => Effect.sync(() => { writes.push({ id, bytes: id.length + snap.length }); m.set(id, snap) }),
    load: (id) => m.get(id),
    remove: (id) => Effect.sync(() => { writes.push({ id, bytes: id.length }); m.delete(id) }),
    ...(listable ? { ids: () => [...m.keys()] } : {}),
    saveClients: (json) => Effect.sync(() => { writes.push({ id: "~clients", bytes: json.length }); clients = json }),
    loadClients: () => clients
  }
  return { m, writes, store, setClients: (json: string) => { clients = json }, clients: () => clients }
}
const retention = (millis: number) => Layer.succeed(ShemProvider.ReceiptRetention, Duration.millis(millis))
const over = (store: SystemStore, millis: number) =>
  ShemProvider.host(desk).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(retention(millis)), Layer.provide(quiet))

/** The receipt's call, attached and run: its end, as an Exit. */
const attach = (r: Receipt<any>) => Effect.exit(Effect.flatMap(Invocation.attach(Desk)(r as never) as Effect.Effect<unknown, never, ShemProvider.ShemProvider>,
  (call) => Effect.isEffect(call) ? call as Effect.Effect<unknown, unknown> : Ch.runCollect(call as never) as Effect.Effect<unknown, unknown>))
const notFound = (exit: Exit.Exit<unknown, unknown>, what: string) => {
  const e = Exit.findErrorOption(exit)
  assert.ok(Option.isSome(e) && e.value instanceof Invocation.ReceiptNotFound, `${what}: ${String(exit)}`)
  return e.value as Invocation.ReceiptNotFound
}
/** Wait until `cond` holds (the deletion itself, not a time), at most `ms`. */
const until = (cond: () => boolean, ms: number, what: string) => Effect.gen(function* () {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) return yield* Effect.die(new Error(`not within ${ms} ms: ${what}`))
    yield* Effect.sleep("10 millis")
  }
})
const receiptKeys = (m: ReadonlyMap<string, string>) => [...m.keys()].filter((k) => k.startsWith("~receipt"))
/** A record as the store holds it (its own entry, or a slot naming it), if it is there. */
const storedRecord = (m: ReadonlyMap<string, string>, handle: string): { readonly until?: number } | undefined => {
  const own = m.get(`~receipt/${handle}`)
  if (own !== undefined) return JSON.parse(own)
  for (const [k, v] of m) if (k.startsWith("~receipt-slot/") && v !== "") { const [h, r] = JSON.parse(v) as [string, { readonly until?: number }]; if (h === handle) return r }
  return undefined
}
/** An attach, judged by the record's own deadline (its stamped `until`), read as it starts: one that starts with the
 *  record there and before its deadline (or with none yet: it runs) must hear its end (`onTime`); one that starts
 *  later may find it deleted, which is right. A loaded machine makes some late; a check allows at most a third. */
const judged = (m: ReadonlyMap<string, string>, r: Receipt<any>) => Effect.gen(function* () {
  const record = storedRecord(m, r.handle)
  const onTime = record !== undefined && (record.until === undefined || Date.now() < record.until)
  const x = yield* attach(r)
  if (Exit.isFailure(x)) {
    if (onTime) assert.fail(`an attach before the deadline: ${String(x)}`)
    notFound(x, "an attach after the deadline")
  }
  return { x, onTime }
})

const N = 40
const R = 400

const rr1 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, R))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    yield* c.next()   // (the actor's own entries made before the baseline)
    const baseline = [...s.m.keys()].sort()
    const receipts: Array<Receipt<any>> = []
    for (let i = 0; i < N; i++) receipts.push(yield* c.next.submit())
    // (each record's deadline, as stamped at its end; one already deleted on a loaded machine has none to read)
    const dues = new Map<string, number>()
    yield* until(() => receipts.every((r) => {
      const record = storedRecord(s.m, r.handle)
      if (record?.until !== undefined) dues.set(r.handle, record.until)
      return record === undefined || record.until !== undefined
    }), 5_000, "every record ended")
    // (every attach before the deadline hears its invocation's end, its value the one its submission made)
    let late = 0
    for (const [i, r] of receipts.entries()) {
      const { x, onTime } = yield* judged(s.m, r)
      if (Exit.isSuccess(x)) assert.equal(x.value, i + 2)
      if (!onTime) late++
    }
    assert.ok(late <= N / 3, `${late} of ${N} attaches started past their deadline: the machine is too loaded for this check`)
    // (no record goes before its deadline: each seen gone is past it)
    yield* until(() => {
      for (const [h, due] of dues) if (storedRecord(s.m, h) === undefined) { assert.ok(Date.now() >= due, `${h} deleted ${due - Date.now()} ms before its deadline`); dues.delete(h) }
      return receiptKeys(s.m).length === 0
    }, R + 5_000, "every record deleted")
    assert.deepEqual([...s.m.keys()].sort(), baseline, "the store is back to its size")
    for (const r of receipts.slice(0, 3)) notFound(yield* attach(r), "an attach after the deletion")
    const e = notFound(yield* attach(receipts[0]!), "an attach after the deletion")
    assert.deepEqual([e.actor.actor, e.method, e.handle], ["rrdesk", "next", receipts[0]!.handle])
  }).pipe(Effect.provide(ctx))
}))

const rr2 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, 60 * 60_000))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    yield* c.next()
    /** The bytes one submission's record writes take (its entries, not the actor's). */
    const cost = () => Effect.gen(function* () {
      const from = s.writes.length
      yield* c.next.submit()
      return s.writes.slice(from).filter((w) => w.id.startsWith("~receipt") || w.id === "~clients").reduce((n, w) => n + w.bytes, 0)
    })
    const one = yield* cost()
    for (let i = 0; i < 200; i++) yield* c.next.submit()
    const later = yield* cost()
    assert.ok(one > 0, "a submission writes its record")
    // (a handle's length may differ by a few characters; never by the records kept)
    assert.ok(Math.abs(later - one) <= 8, `a submission wrote ${one} bytes with 1 record kept, ${later} with 202`)
    assert.ok(receiptKeys(s.m).length >= 202, "one entry per record")
  }).pipe(Effect.provide(ctx))
}))

const rr3 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, R))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const t0 = Date.now()
    const r = yield* c.slow.submit({ millis: 8 * R })
    // (past the retention, still running: attachable, and it hears the end; its record has no deadline yet, as it runs)
    yield* Effect.sleep(Duration.millis(2 * R))
    assert.ok(Date.now() >= t0 + 2 * R, "attached past the retention after the submission")
    const { x, onTime } = yield* judged(s.m, r)
    assert.ok(onTime, `the attach started ${Date.now() - t0} ms after the submission, past its deadline: the machine is too loaded for this check`)
    assert.ok(Exit.isSuccess(x) && x.value === 42, String(x))
    yield* until(() => receiptKeys(s.m).length === 0, R + 5_000, "the record deleted after its end's retention")
    notFound(yield* attach(r), "after the deletion")
  }).pipe(Effect.provide(ctx))
}))

const rr4 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, 60_000))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const r = yield* c.next.submit()
    const e = notFound(yield* attach({ actor: r.actor, method: "next", handle: "c-never" } as never), "a receipt never submitted")
    assert.equal(e.handle, "c-never")
    notFound(yield* attach({ actor: r.actor, method: "other", handle: r.handle } as never), "a receipt holding another method's handle")
    // (a streaming method's receipt with no record: the Channel fails with it, before any element)
    notFound(yield* attach({ actor: r.actor, method: "count", handle: "c-never" } as never), "a stream's receipt never submitted")
    // (and its own receipt still attaches)
    const x = yield* attach(r)
    assert.ok(Exit.isSuccess(x), String(x))
  }).pipe(Effect.provide(ctx))
}))

const rr5 = Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-receipt-retention-"))
  const db = join(dir, "shem.db")
  const env = (millis: number) => ShemProvider.host(desk).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db)), Layer.provide(retention(millis)), Layer.provide(quiet))
  const rows = () => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
    const d = new DatabaseSync(db)
    try { return (d.prepare("select count(*) as n from shem_receipts").get() as { n: number }).n } finally { d.close() }
  }
  const deadline = () => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
    const d = new DatabaseSync(db)
    try { const row = d.prepare("select until from shem_receipts").get() as { until: number | null } | undefined; return row?.until ?? undefined } finally { d.close() }
  }
  // (the directory removed however the test ends: a failure, a defect or an interruption, decision 494)
  return yield* Effect.ensuring(Effect.gen(function* () {
    const receipt = yield* Effect.scoped(Effect.gen(function* () {
      const ctx = yield* Layer.build(env(R))
      return yield* Effect.gen(function* () {
        const c = Actor.client(Desk)()
        const r = yield* c.next.submit()
        yield* until(() => rows() === 1, 5_000, "the record stored")
        return r
      }).pipe(Effect.provide(ctx))
    }))
    // (a restart before the deadline: the record is there, and attaches; judged by its stamped deadline, read as the
    // attach starts, as a slow restart on a loaded machine may come after it)
    const before = yield* Effect.scoped(Effect.gen(function* () {
      const ctx = yield* Layer.build(env(R))
      const until = deadline()
      const onTime = until !== undefined && Date.now() < until
      return { exit: yield* Effect.provide(attach(receipt), ctx), onTime }
    }))
    if (before.onTime) assert.ok(Exit.isSuccess(before.exit) && before.exit.value === 1, String(before.exit))
    else notFound(before.exit, "a restart past the deadline")
    // (a provider started after the deadline deletes it at once; the stamped deadline is the record's, whatever the
    // new provider's retention)
    yield* Effect.sleep(Duration.millis(R + 50))
    yield* Effect.scoped(Effect.gen(function* () {
      const ctx = yield* Layer.build(env(60 * 60_000))
      notFound(yield* Effect.provide(attach(receipt), ctx), "after the deadline, across a restart")
      yield* until(() => rows() === 0, 5_000, "the record deleted from SQLite")
    }))
  }), Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
})

const rr6 = Effect.scoped(Effect.gen(function* () {
  const s = recording(false)
  const ctx = yield* Layer.build(over(s.store, R))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const slots = () => [...s.m.keys()].filter((k) => k.startsWith("~receipt-slot/"))
    for (let round = 0; round < 3; round++) {
      const receipts: Array<Receipt<any>> = []
      for (let i = 0; i < 10; i++) receipts.push(yield* c.next.submit())
      for (const r of receipts) yield* judged(s.m, r)
      yield* until(() => [...s.m.entries()].every(([k, v]) => !k.startsWith("~receipt-slot/") || v === ""), R + 5_000, `round ${round}: every slot freed`)
      assert.ok(slots().length <= 10, `round ${round}: ${slots().length} slots for 10 records held at once`)
      assert.equal([...s.m.keys()].filter((k) => k.startsWith("~receipt/")).length, 0, "no record entry left")
    }
  }).pipe(Effect.provide(ctx))
  // (a restart over the slots: records named in them are found)
  const r = yield* Effect.provide(Effect.gen(function* () { return yield* Actor.client(Desk)().next.submit() }), ctx)
  yield* Effect.scoped(Effect.gen(function* () {
    const again = yield* Layer.build(over(s.store, R))
    const x = yield* Effect.provide(attach(r), again)
    assert.ok(Exit.isSuccess(x), `a record named in a slot, after a restart: ${String(x)}`)
  }))
}))

const rr7 = Effect.scoped(Effect.gen(function* () {
  // a store from before: one record, ended, in the one entry
  const s = recording()
  const old = Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(over(s.store, 60_000))
    return yield* Effect.provide(Effect.gen(function* () { return yield* Actor.client(Desk)().next.submit() }), ctx)
  }))
  const r = yield* old
  yield* until(() => s.m.get(`~receipt/${r.handle}`)?.includes('"outcome"') === true, 5_000, "the record ended")
  const record = JSON.parse(s.m.get(`~receipt/${r.handle}`)!) as Record<string, unknown>
  delete record.until
  s.m.delete(`~receipt/${r.handle}`)
  s.setClients(JSON.stringify([[r.handle, record]]))
  const ctx = yield* Layer.build(over(s.store, 60_000))
  const x = yield* Effect.provide(attach(r), ctx)
  assert.ok(Exit.isSuccess(x) && x.value === 1, String(x))
  assert.equal(s.clients(), "[]", "the one entry emptied")
  const moved = s.m.get(`~receipt/${r.handle}`)
  assert.ok(moved !== undefined && !moved.includes('"until"'), `moved to an entry of its own, no deadline given: ${moved}`)
}))

const rr8 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, R))
  const handle = yield* Effect.provide(Http.handler(Desk), ctx)
  const post = (path: string) => Effect.promise(async () => { const res = await handle(new Request(`http://shem.test${path}`, { method: "POST" })); return { status: res.status, text: await res.text() } })
  const k = encodeURIComponent("arg:")
  const missing = yield* post(`/rrdesk/${k}/next/receipts/c-never`)
  assert.equal(missing.status, 404)
  assert.deepEqual(JSON.parse(missing.text), { error: { _tag: "ReceiptNotFound", actor: { actor: "rrdesk", key: "arg:" }, method: "next", handle: "c-never" } })
  const streamMissing = yield* post(`/rrdesk/${k}/count/receipts/c-never`)
  assert.equal(streamMissing.status, 404, `a stream's re-attach with no record: ${streamMissing.text}`)
  assert.equal((JSON.parse(streamMissing.text) as { error: { _tag: string } }).error._tag, "ReceiptNotFound")
  const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const r = yield* c.next.submit()
    yield* judged(s.m, r)
    const rs = yield* c.count.submit({ to: 2 })
    const { x: xs } = yield* judged(s.m, rs)
    if (Exit.isSuccess(xs)) assert.deepEqual(Array.from(xs.value as Iterable<number>), [1, 2])
    const e = notFound(yield* attach({ actor: r.actor, method: "next", handle: "c-never" } as never), "through Http.provider")
    assert.equal(e.handle, "c-never")
    notFound(yield* attach({ actor: r.actor, method: "count", handle: "c-never" } as never), "a stream's, through Http.provider")
    yield* until(() => receiptKeys(s.m).length === 0, R + 5_000, "both records deleted")
    notFound(yield* attach(r), "after the deletion, through Http.provider")
    notFound(yield* attach(rs), "a stream's after the deletion, through Http.provider")
  }).pipe(Effect.provide(client))
}))

/** The in-process system under the provider in `ctx` (tests only). */
const systemOf = (ctx: Context.Context<never>) => (Context.get(ctx as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider) as unknown as Record<symbol, unknown>)[SYSTEM] as LocalSystem & { readonly sweeps: { taken: number; deleted: number } }

const rr9 = Effect.gen(function* () {
  // (memory: deletion held up, as on a loaded machine, by a store whose removals do nothing yet; SQLite: by a store
  // whose sweep deletes nothing; either way the record is still stored past its deadline)
  const s = recording()
  const held: SystemStore = { ...s.store, remove: () => Effect.void }
  const dir = tempDir(join(tmpdir(), "shem-receipt-a-"))
  // (the directory removed however the test ends: a failure, a defect or an interruption, decision 494)
  return yield* Effect.ensuring(Effect.gen(function* () {
    // (built in a scope of its own, left open: the store is used past this block, and a store closes with its scope)
    const sqlite = Context.get(yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, "shem.db")), yield* Scope.make()), ShemProvider.Store)
    const lagging: SystemStore = { ...sqlite, receipts: { ...sqlite.receipts!, removeDue: () => Effect.succeed(0) } }
    for (const [what, store, stored] of [
      ["memory", held, (h: string) => storedRecord(s.m, h)?.until],
      ["SQLite", lagging, (h: string) => { const j = lagging.receipts!.load(h); return j === undefined ? undefined : (JSON.parse(j) as { until?: number }).until }]
    ] as const) {
      yield* Effect.scoped(Effect.gen(function* () {
        const ctx = yield* Layer.build(over(store, R))
        yield* Effect.gen(function* () {
          const c = Actor.client(Desk)()
          const r = yield* c.next.submit()
          yield* until(() => stored(r.handle) !== undefined, 5_000, `${what}: the deadline stamped`)
          const due = stored(r.handle)!
          yield* Effect.sleep(Duration.millis(Math.max(0, due - Date.now()) + 20))
          assert.ok(stored(r.handle) !== undefined, `${what}: the record is still stored past its deadline`)
          notFound(yield* attach(r), `${what}: an attach past the deadline, the record still stored`)
        }).pipe(Effect.provide(ctx))
      }))
    }
  }), Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
})

const rr10 = Effect.gen(function* () {
  // (a short one on a provider keeping an hour: deleted after it; a long one: at most the maximum)
  const s = recording()
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(over(s.store, 60 * 60_000))
    yield* Effect.gen(function* () {
      const c = Actor.client(Desk)()
      const short = yield* Invocation.withRetention(c.next.submit(), "300 millis")
      const long = yield* c.next.submit().pipe(Invocation.withRetention("30 days"))
      const plain = yield* c.next.submit()
      const stamped = (r: Receipt<any>) => storedRecord(s.m, r.handle)?.until
      yield* until(() => [short, long, plain].every((r) => stamped(r) !== undefined), 5_000, "the deadlines stamped")
      const now = Date.now()
      assert.ok(stamped(short)! <= now + 300, `the short one's deadline ${stamped(short)! - now} ms on`)
      assert.ok(Math.abs(stamped(long)! - (now + 7 * 24 * 60 * 60_000)) < 5_000, `the long one capped at 7 days: ${stamped(long)! - now} ms on`)
      assert.ok(Math.abs(stamped(plain)! - (now + 60 * 60_000)) < 5_000, `the default kept: ${stamped(plain)! - now} ms on`)
      yield* until(() => storedRecord(s.m, short.handle) === undefined, 5_000, "the short one deleted")
      notFound(yield* attach(short), "the short one after its retention")
      assert.ok(Exit.isSuccess(yield* attach(plain)), "the default one still attaches")
    }).pipe(Effect.provide(ctx))
  }))
  // (refused: a negative or endless retention, when given; a provider whose default is past its maximum, when built)
  assert.throws(() => Invocation.withRetention("-1 second"), /not a finite duration of zero or more/)
  assert.throws(() => Invocation.withRetention(Duration.infinity), /not a finite duration of zero or more/)
  const tooLong = yield* Effect.exit(Effect.scoped(Layer.build(ShemProvider.memory.pipe(Layer.provide(retention(8 * 24 * 60 * 60_000))))))
  assert.ok(Exit.isFailure(tooLong) && /longer than the maximum/.test(String(tooLong.cause)), `a default past the maximum: ${String(tooLong)}`)
  const raised = yield* Effect.exit(Effect.scoped(Layer.build(ShemProvider.memory.pipe(Layer.provide(retention(8 * 24 * 60 * 60_000)), Layer.provide(Layer.succeed(ShemProvider.MaxReceiptRetention, Duration.days(30)))))))
  assert.ok(Exit.isSuccess(raised), `a default within a raised maximum: ${String(raised)}`)
  // (over HTTP: the header carries it; a bad one is refused)
  const h = recording()
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(over(h.store, 60 * 60_000))
    const handle = yield* Effect.provide(Http.handler(Desk), ctx)
    const k = encodeURIComponent("arg:")
    const bad = yield* Effect.promise(async () => (await handle(new Request(`http://shem.test/rrdesk/${k}/next/receipts`, { method: "POST", headers: { "receipt-retention": "1.5" } }))).status)
    assert.equal(bad, 400, "a Receipt-Retention that is no whole number of milliseconds")
    const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
    yield* Effect.gen(function* () {
      const r = yield* Invocation.withRetention(Actor.client(Desk)().next.submit(), "300 millis")
      yield* until(() => storedRecord(h.m, r.handle)?.until !== undefined, 5_000, "over HTTP: the deadline stamped")
      assert.ok(storedRecord(h.m, r.handle)!.until! <= Date.now() + 300, "over HTTP: the submission's retention kept")
      yield* until(() => storedRecord(h.m, r.handle) === undefined, 5_000, "over HTTP: deleted after its retention")
    }).pipe(Effect.provide(client))
  }))
})

/** A Map that counts the entries its walks yield (a sweep over every record walks them all). */
class Walked<K, V> extends Map<K, V> {
  walked = 0
  override *entries(): MapIterator<[K, V]> { for (const e of super.entries()) { this.walked++; yield e } }
  override [Symbol.iterator](): MapIterator<[K, V]> { return this.entries() }
  override *values(): MapIterator<V> { for (const v of super.values()) { this.walked++; yield v } }
  override *keys(): MapIterator<K> { for (const k of super.keys()) { this.walked++; yield k } }
  override forEach(f: (v: V, k: K, m: Map<K, V>) => void): void { super.forEach((v, k, m) => { this.walked++; f(v, k, m) }) }
}

const rr11 = Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemProvider.host(desk).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(retention(60 * 60_000)), Layer.provide(quiet)))
  const sys = systemOf(ctx)
  const records = (sys as unknown as { clients: Map<string, unknown> })
  const walked = new Walked<string, unknown>(records.clients)
  ;(sys as unknown as { clients: Map<string, unknown> }).clients = walked
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const KEPT = 300, DUE = 20
    for (let i = 0; i < KEPT; i++) yield* c.next.submit()
    const due: Array<Receipt<any>> = []
    for (let i = 0; i < DUE; i++) due.push(yield* Invocation.withRetention(c.next.submit(), "100 millis"))
    const before = sys.sweeps.taken
    yield* until(() => sys.sweeps.deleted >= DUE, 5_000, "the due records deleted")
    for (const r of due) notFound(yield* attach(r), "a due record after its retention")
    assert.equal(walked.walked, 0, `the records kept were walked ${walked.walked} times`)
    assert.ok(sys.sweeps.taken - before <= DUE, `the sweeps took ${sys.sweeps.taken - before} deadlines for ${DUE} due among ${KEPT + DUE}`)
    assert.ok(walked.size >= KEPT, "the others kept")
  }).pipe(Effect.provide(ctx))
}))

const rr12 = Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-receipt-index-"))
  const db = join(dir, "shem.db")
  // (the directory removed however the test ends: a failure, a defect or an interruption, decision 494)
  return yield* Effect.ensuring(Effect.gen(function* () {
    // (built in a scope of its own, left open: the store is used past this line, and a store closes with its scope)
    const base = Context.get(yield* Layer.buildWithScope(ShemProvider.sqliteStore(db), yield* Scope.make()), ShemProvider.Store)
    // (what the system reads of the records: each load, and each record a restart reads as running)
    const reads = { loads: 0, running: 0 }
    const counted: SystemStore = { ...base, receipts: { ...base.receipts!, load: (h) => { reads.loads++; return base.receipts!.load(h) }, running: () => { const r = base.receipts!.running(); reads.running += r.length; return r } } }
    const KEPT = 200
    const receipts = yield* Effect.scoped(Effect.gen(function* () {
      const ctx = yield* Layer.build(over(counted, 60 * 60_000))
      const sys = systemOf(ctx)
      return yield* Effect.gen(function* () {
        const c = Actor.client(Desk)()
        const out: Array<Receipt<any>> = []
        for (let i = 0; i < KEPT; i++) out.push(yield* c.next.submit())
        const held = () => (sys as unknown as { clients: Map<string, unknown> }).clients.size
        yield* until(() => held() === 0, 5_000, "every ended record held only in the store")
        assert.ok(Exit.isSuccess(yield* attach(out[7]!)), "an ended record read from the store")
        return out
      }).pipe(Effect.provide(ctx))
    }))
    reads.loads = 0; reads.running = 0
    yield* Effect.scoped(Effect.gen(function* () {
      const ctx = yield* Layer.build(over(counted, 60 * 60_000))
      assert.equal(reads.running, 0, `a restart read ${reads.running} records as running, none runs`)
      assert.equal(reads.loads, 0, `a restart loaded ${reads.loads} records`)
      const x = yield* Effect.provide(attach(receipts[3]!), ctx)
      assert.ok(Exit.isSuccess(x) && x.value === 4, String(x))
      assert.equal(reads.loads, 1, "an attach loads its own record only")
    }))
    // (the sweep's deletion and its next deadline go through the index, never a scan of the table)
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
    const d = new DatabaseSync(db)
    try {
      const plan = (sql: string, ...args: Array<number>) => (d.prepare(`explain query plan ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail)
      const due = plan("select handle from shem_receipts where until <= ? order by until limit ?", Date.now(), 500)
      assert.ok(due.some((x) => /USING (COVERING )?INDEX shem_receipts_until/.test(x)) && !due.some((x) => /^SCAN shem_receipts/.test(x)), `the sweep's plan: ${due.join("; ")}`)
      const next = plan("select min(until) as m from shem_receipts")
      assert.ok(next.some((x) => /INDEX shem_receipts_until/.test(x)), `the next deadline's plan: ${next.join("; ")}`)
      const running = plan("select handle, record from shem_receipts where until is null")
      assert.ok(running.some((x) => /INDEX shem_receipts_until/.test(x)), `a restart's plan: ${running.join("; ")}`)
    } finally { d.close() }
  }), Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
})

/** How many times `once` ran on the desk: its `next` count, read by one more `next`. */
const runs = Effect.map(Actor.client(Desk)().next(), (n) => n - 1)
/** Exactly once for retries (ticket 32's parity with Golem's outside retries, where a retry with the caller's
 *  idempotency key attaches to the call): here a caller retries by attaching its receipt. */
const rr13 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, 60_000))
  yield* Effect.gen(function* () {
    const r = yield* Actor.client(Desk)().once.submit({ millis: 4 * R })
    const first = yield* Effect.forkChild(attach(r))
    yield* Effect.sleep(Duration.millis(R))
    const retry = yield* attach(r)
    const a = yield* Fiber.join(first)
    assert.ok(Exit.isSuccess(retry) && retry.value === 7, `the retry: ${String(retry)}`)
    assert.ok(Exit.isSuccess(a) && a.value === 7, `the first: ${String(a)}`)
    assert.equal(yield* runs, 1, "one run for a call and its retry")
  }).pipe(Effect.provide(ctx))
}))
const rr14 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, 60_000))
  yield* Effect.gen(function* () {
    const r = yield* Actor.client(Desk)().once.submit({ millis: R / 4 })
    const first = yield* attach(r), retry = yield* attach(r)
    assert.ok(Exit.isSuccess(first) && Exit.isSuccess(retry) && first.value === 7 && retry.value === 7, `${String(first)} / ${String(retry)}`)
    assert.equal(yield* runs, 1, "one run for a call and its retry after its end")
  }).pipe(Effect.provide(ctx))
}))
const rr15 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, R))
  yield* Effect.gen(function* () {
    const r = yield* Actor.client(Desk)().once.submit({ millis: R / 4 })
    const first = yield* attach(r)
    assert.ok(Exit.isSuccess(first) && first.value === 7, String(first))
    // (retries timed around the record's deletion: each hears the end or ReceiptNotFound, none runs it again)
    const retries = yield* Effect.forEach([0, R / 2, R - 20, R, R + 20, 2 * R], (at) => Effect.andThen(Effect.sleep(Duration.millis(at)), attach(r)), { concurrency: "unbounded" })
    for (const x of retries) if (Exit.isFailure(x)) notFound(x, "a retry at the deletion"); else assert.equal(x.value, 7)
    yield* until(() => receiptKeys(s.m).length === 0, R + 5_000, "the record deleted after its end's retention")
    notFound(yield* attach(r), "a retry after the deletion")
    assert.equal(yield* runs, 1, "one run for a call and its retries around its record's deletion")
  }).pipe(Effect.provide(ctx))
}))

/** RR16's bound past a long turn's end (ms): an attach issued during the turn answers by then (decision 391's parity,
 *  the same on every provider, Golem's scripts/attach-long-turn.mjs too). Measured (2026-12-16, this machine, a turn
 *  of `LONG_TURN` computing): answered 0 ms after the turn's end on memory and SQLite, 1 ms on Cluster, 1 to 2 ms on
 *  Cloudflare (Miniflare); the bound leaves room for a loaded machine and for Golem's look (a delivery and a call to
 *  the record). With turns queued ahead of the attach, every provider waits for them too (memory: four queued, it
 *  answered with the last), so each check has one turn under way and none queued. On Miniflare a turn that computes
 *  for about 2.5 s had the attach's connection closed (a request to an object that busy), so the turn is short. */
export const ATTACH_PAST_TURN = 1_000
/** RR16's long turn (ms): it ends by the clock at its deadline (ticket 405). */
const LONG_TURN = 200
const rr16 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, 60_000))
  yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    const r = yield* c.next.submit()
    assert.ok(Exit.isSuccess(yield* attach(r)))
    // (a turn of `ms`: `spinTo`, ended by the clock at its deadline; under the mutant `calibrated`, as before, rounds of
    // `spin` sized from a calibrating spin timed from outside, the planted slow machine stopping it there)
    const cal = calibrated() ? calibration(50) : undefined
    if (cal) { cal.begin(); stall("rr16"); yield* c.spin({ rounds: cal.rounds }); cal.end() } else stall("rr16")
    const longTurn = (ms: number) => cal ? c.spin({ rounds: cal.for(ms) }) : c.spinTo({ until: deadlineIn(ms) })
    // (the turn under way when the attach is issued: its call's end says when it ended)
    const began = Date.now()
    const turn = yield* Effect.forkChild(Effect.map(longTurn(LONG_TURN), () => Date.now()))
    yield* Effect.sleep(Duration.millis(LONG_TURN / 10))
    // (the mutant: the attach waits behind a later turn too, as a look queued behind the actor's own turns would)
    const x = yield* (process.env.SHEM_RR_MUTANT === "attach-behind-queue" ? Effect.andThen(longTurn(2 * ATTACH_PAST_TURN), attach(r)) : attach(r))
    const answered = Date.now()
    const ended = yield* Fiber.join(turn)
    assert.ok(Exit.isSuccess(x) && x.value === 1, String(x))
    // (its premise: the turn was long, as long as it was asked to be)
    assert.ok(ended - began >= LONG_TURN, `the long turn lasted ${ended - began} ms, not ${LONG_TURN}${cal ? ` (calibrated: a round ${cal.perRound().toFixed(1)} ms)` : ""}`)
    console.log(`# an attach during a long turn: answered ${answered - ended} ms after the turn's end`)
    assert.ok(answered <= ended + ATTACH_PAST_TURN, `the attach answered ${answered - ended} ms after the long turn ended (bound ${ATTACH_PAST_TURN} ms)`)
  }).pipe(Effect.provide(ctx))
}))

/**
 * RR17 parity (decision 391): a re-attached stream whose record goes under it after it began (its reader's lease lapsed
 * past the deadline: Cluster's T32-12, Cloudflare's, Golem's `receipt-retention-reader-lapsed`) is answered over HTTP
 * as every provider answers it, since each serves `Http.handler`: 200, the elements it had, then the 404's body as its
 * end line, `{"error":{"_tag":"ReceiptNotFound",...}}`, which `Http.provider` fails the call with, after those elements.
 * The lapse is the provider's (memory and SQLite readers, in process, never lapse), so here the memory provider's attach
 * of `count` is made to lapse after one element. Before, that line was a defect, "the implementation failed
 * unexpectedly": no method's Schema encodes `ReceiptNotFound`.
 */
const rr17 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, R))
  const p = Context.get(ctx as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider) as unknown as Record<string, unknown> & { readonly attach: (...a: ReadonlyArray<unknown>) => unknown }
  const lapsing = { ...p, attach: (d: unknown, method: string, handle: string, id: never) => method === "count"
    ? Ch.fromIterable([1]).pipe(Ch.concatWith(() => Ch.fail(new Invocation.ReceiptNotFound({ actor: id, method, handle }))))
    : p.attach(d, method, handle, id) }
  const served = Context.add(ctx as Context.Context<ShemProvider.ShemProvider>, ShemProvider.ShemProvider, lapsing as never) as unknown as typeof ctx
  const handle = yield* Effect.provide(Http.handler(Desk), served)
  const k = encodeURIComponent("arg:")
  const got = yield* Effect.promise(async () => { const res = await handle(new Request(`http://shem.test/rrdesk/${k}/count/receipts/c-lapsed`, { method: "POST" })); return { status: res.status, text: await res.text() } })
  assert.equal(got.status, 200, got.text)
  assert.deepEqual(got.text.trim().split("\n").map((l) => JSON.parse(l)),
    [{ element: 1 }, { error: { _tag: "ReceiptNotFound", actor: { actor: "rrdesk", key: "arg:" }, method: "count", handle: "c-lapsed" } }])
  const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  yield* Effect.gen(function* () {
    const heard: Array<number> = []
    const x = yield* Effect.exit(Effect.flatMap(Invocation.attach(Desk)({ actor: { actor: "rrdesk", key: "arg:" }, method: "count", handle: "c-lapsed" } as never) as Effect.Effect<unknown, never, ShemProvider.ShemProvider>,
      (call) => Ch.runForEach(call as never, (n: number) => Effect.sync(() => { heard.push(n) })) as Effect.Effect<unknown, unknown>))
    assert.deepEqual(heard, [1], "the elements before the lapse")
    const e = notFound(x as Exit.Exit<unknown, unknown>, "a stream's record gone under it, through Http.provider")
    assert.deepEqual([e.actor.actor, e.method, e.handle], ["rrdesk", "count", "c-lapsed"])
  }).pipe(Effect.provide(client))
}))

/**
 * RR18 (decision 517): over HTTP one attach request waits at most its bound (`AttachBound`, here 300 ms, `ATTACH_BOUND`
 * on a server), then answers "still running", the invocation running on: 202 `{"running":{"elements":0,"received":0}}`
 * for a call that neither streams nor receives, or that object, with what it wrote, as its stream's last line.
 * `Http.provider` attaches again until the end: the call's result; a stream's every element once, then its end; what a
 * method that receives is sent after a leave, sent on to it once. Mutants (SHEM_RR_MUTANT): `leave-interrupts` (the
 * attach at its bound interrupts its invocation, as a caller going away does), `no-reattach` (`Http.provider` takes
 * "still running" for the end), `resend-all` (attached again, it sends again everything it was given).
 */
const BOUND = 300
const rr18 = Effect.scoped(Effect.gen(function* () {
  const s = recording()
  const ctx = yield* Layer.build(over(s.store, 60_000))
  const handle = yield* Effect.provide(Http.handler(Desk), ctx).pipe(Effect.provideService(AttachBound, BOUND))
  const raw = (path: string) => Effect.promise(async () => { const res = await handle(new Request(`http://shem.test${path}`, { method: "POST" })); return { status: res.status, text: await res.text() } })
  const client = ShemProvider.remote({ actors: [Desk] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  const k = encodeURIComponent("arg:")
  const [r, rs, rt, r2, rs2] = yield* Effect.gen(function* () {
    const c = Actor.client(Desk)()
    return [yield* c.slow.submit({ millis: 4 * BOUND }), yield* c.drip.submit({ gap: BOUND }), yield* c.tally.submit(), yield* c.slow.submit({ millis: 4 * BOUND }), yield* c.drip.submit({ gap: BOUND })] as const
  }).pipe(Effect.provide(ctx))
  // (raw: 202 still running, then the end through Http.provider: the invocation was not interrupted)
  const t0 = Date.now()
  const first = yield* raw(`/rrdesk/${k}/slow/receipts/${r.handle}`)
  assert.deepEqual([first.status, JSON.parse(first.text)], [202, { running: { elements: 0, received: 0 } }], `the first attach past its bound: ${first.status} ${first.text}`)
  assert.ok(Date.now() - t0 < 3 * BOUND, `the first attach answered after ${Date.now() - t0} ms, its bound ${BOUND}`)
  const streamed = yield* raw(`/rrdesk/${k}/drip/receipts/${rs.handle}`)
  const lines = streamed.text.trim().split("\n").map((l) => JSON.parse(l))
  assert.equal(streamed.status, 200, streamed.text)
  assert.deepEqual(lines.at(-1), { running: { elements: lines.length - 1, received: 0 } }, `a stream's last line: ${streamed.text}`)
  assert.ok(lines.slice(0, -1).every((l, i) => l.element === i + 1) && lines.length >= 2, `a stream's elements before its bound: ${streamed.text}`)
  yield* Effect.gen(function* () {
    const x = yield* attach(r2)
    assert.ok(Exit.isSuccess(x) && x.value === 42, `the call through Http.provider, past three bounds: ${String(x)}`)
    const heard: Array<number> = []
    const xs = yield* Effect.exit(Effect.flatMap(Invocation.attach(Desk)(rs2 as never) as Effect.Effect<unknown, never, ShemProvider.ShemProvider>,
      (call) => Ch.runForEach(call as never, (n: number) => Effect.sync(() => { heard.push(n) })) as Effect.Effect<unknown, unknown>))
    assert.deepEqual(heard, [1, 2, 3], "a stream's elements through Http.provider, each once")
    assert.ok(Exit.isSuccess(xs) && xs.value === "done", `a stream's end through Http.provider: ${String(xs)}`)
    // (1 and 2 at once, 3 after the first attach has left, then 0: summed once each)
    const input = Ch.fromIterable([1, 2]).pipe(Ch.concatWith(() => Ch.fromEffect(Effect.as(Effect.sleep(Duration.millis(2 * BOUND)), 3))), Ch.concatWith(() => Ch.fromIterable([0])))
    const xt = yield* Effect.exit(Effect.flatMap(Invocation.attach(Desk)(rt as never) as Effect.Effect<unknown, never, ShemProvider.ShemProvider>,
      (call) => Ch.runDrain(Ch.pipeTo(input as never, call as never)) as Effect.Effect<unknown, unknown>))
    assert.ok(Exit.isSuccess(xt) && xt.value === 6, `what a method that receives was sent, across attaches: ${String(xt)}`)
  }).pipe(Effect.provide(client))
  // (the raw attaches' invocations ran on too)
  yield* Effect.gen(function* () {
    const x = yield* attach(r)
    assert.ok(Exit.isSuccess(x) && x.value === 42, `the invocation the raw attach left: ${String(x)}`)
  }).pipe(Effect.provide(ctx))
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("RR1 storage returns to its size over N submits; attach before the deadline works, after the deletion fails with ReceiptNotFound", rr1)
  yield* check("RR2 a submission's write costs one record, however many are kept", rr2)
  yield* check("RR3 an invocation running past the retention attaches, and its record goes the retention after its end", rr3)
  yield* check("RR4 a receipt never submitted, or holding another method's handle, fails with ReceiptNotFound", rr4)
  yield* check("RR5 SQLite across a restart: kept before its deadline, deleted by a provider started after it", rr5)
  yield* check("RR6 a store that cannot list its ids reuses its receipt slots", rr6)
  yield* check("RR7 a store from before moves each record to an entry of its own", rr7)
  yield* check("RR8 over HTTP: 404 tagged ReceiptNotFound (streams too), and Http.provider fails with it", rr8)
  yield* check("RR9 an attach at or past the stamped deadline fails with ReceiptNotFound though the store still holds the record", rr9)
  yield* check("RR10 a submission's own retention, capped at MaxReceiptRetention; bad ones refused; over HTTP by Receipt-Retention", rr10)
  yield* check("RR11 memory's sweep takes only the records due, never walking the records kept", rr11)
  yield* check("RR12 SQLite holds ended records only in the store, a restart reads only running ones, the sweep goes through the deadline index", rr12)
  yield* check("RR13 a retry (an attach) while the call runs: one run, the same outcome on both", rr13)
  yield* check("RR14 a retry after the call ended, within its retention: the same outcome, no second run", rr14)
  yield* check("RR15 retries timed around the record's deletion: the end or ReceiptNotFound, never a second run", rr15)
  yield* check("RR16 an attach issued during its actor's long turn answers within ATTACH_PAST_TURN of the turn's end", rr16)
  yield* check("RR17 over HTTP: a stream's record gone under it ends with the line tagged ReceiptNotFound, and Http.provider fails with it", rr17)
  yield* check("RR18 over HTTP: an attach past its bound answers still running, its invocation running on, and Http.provider attaches again to the end", rr18)
}))
if (failed) process.exit(1)
