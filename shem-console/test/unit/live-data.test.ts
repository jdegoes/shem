// Ticket 275, unit: live data (src/core/live.ts, src/core/live-view.ts; C40, C11, G-UI §4). A write through the core
// invalidates every query showing what it wrote (the actor's header, band and open tab; the sidebar's and Checks'
// counts) and nothing else; the list's cursor holds on its actor while the rows a write brought wait; `Story.explore`
// over every ordering of writes, their answers and the stream's invalidations finds no view left stale; and a poll
// past its budget is refused before its first read. Short budgets under npm test, the full ones under npm run
// properties (SHEM_CONSOLE_FULL=1).
import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Queue, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { Story } from "effect/ui/testing"
import { ActorListLogic, ActorListMessage, LoadActors } from "../../src/core/actor-list.ts"
import { ShemClient, type ShemClientShape } from "../../src/core/client.ts"
import { Write } from "../../src/core/dialogs.ts"
import { ShemError } from "../../src/core/domain.ts"
import { actorKey, BUDGET, COUNTS, feed, type FeedSignal, invalidations, keysOf, liveWrite, LiveWrite, LiveWriteMessage, Mode, pollPlan, SURFACES, surfaceKeys, typeKey } from "../../src/core/live.ts"
import { LiveViewLogic, LiveViewMessage, liveScreen, reduce } from "../../src/core/live-view.ts"
import { copy } from "../../src/core/copy.ts"
import { type Call, clientOf, detail, row } from "./harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const order = { type: "order", key: "arg:{\"id\":\"o-48213\"}" }
const other = { type: "order", key: "arg:{\"id\":\"o-50117\"}" }

/** A client whose writes answer (or fail as `fail` says), over the unit world's reads. */
const writing = (fail?: ShemError["kind"]): ShemClientShape => {
  const base = clientOf({ types: ["order"] })
  const answer = <A>(a: A) => fail === undefined ? Effect.succeed(a) : Effect.fail(new ShemError({ kind: fail, status: null, message: fail }))
  return {
    ...base,
    create: () => answer({ key: "create:new" }),
    call: () => answer(1),
    submit: (type, key, method) => answer({ actor: { actor: type, key }, method, handle: "h-1" }),
    cancel: () => answer({ cancelled: true }),
    cancelTimer: () => answer({ cancelled: true })
  }
}

/** Which surfaces of `actor` hear the write: each surface's keys watched, then the write sent. */
const heard = (write: Write, actor: typeof order, client: ShemClientShape) => Effect.gen(function*() {
  const heardBy = yield* Queue.unbounded<string>()
  const fibers = yield* Effect.forEach(SURFACES, (s) =>
    invalidations(surfaceKeys(s, actor)).pipe(Stream.runForEach(() => Queue.offer(heardBy, s)), Effect.forkChild))
  yield* Effect.yieldNow
  yield* liveWrite(write).pipe(Effect.ignore)
  yield* Effect.yieldNow
  for (const f of fibers) yield* Fiber.interrupt(f)
  return [...new Set(yield* Queue.clear(heardBy))].sort()
}).pipe(Effect.provide(Layer.merge(Reactivity.layer, Layer.succeed(ShemClient, client))), Effect.scoped)

describe("a write invalidates every query showing it", () => {
  const call = Write.Call({ type: order.type, key: order.key, method: "pay", argument: {} })

  it.effect("a call: the actor's header, band and open tab, and the sidebar's and Checks' counts", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* heard(call, order, writing()), [...SURFACES].sort())
    }))

  it.effect("another actor's header, band and tab do not read again; the counts do", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* heard(call, other, writing()), ["checks", "sidebar"])
    }))

  it.effect("each write's keys: a create its type and the counts; the others their actor too", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(keysOf({ type: "order" }), [typeKey("order"), COUNTS])
      assert.deepStrictEqual(yield* heard(Write.Create({ type: "order", argument: { id: "o-1" } }), order, writing()), ["checks", "sidebar"])
      for (const write of [
        Write.Submit({ type: order.type, key: order.key, method: "pay", argument: {} }),
        Write.Cancel({ receipt: { actor: { actor: order.type, key: order.key }, method: "pay", handle: "h-1" } }),
        Write.CancelTimer({ timer: { actor: { actor: order.type, key: order.key }, method: "remind", timer: "t-1" } })
      ]) assert.deepStrictEqual(yield* heard(write, order, writing()), [...SURFACES].sort(), write._tag)
    }))

  it.effect("a write lost before its answer may have been made: it invalidates too; a refused one does not", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* heard(call, order, writing("unreachable")), [...SURFACES].sort())
      assert.deepStrictEqual(yield* heard(call, order, writing("refused")), [])
    }))

  it.effect("the live view: a landed write reads its detail and the counts again (their Queries' args move)", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(LiveViewLogic, { ...order, active: false, rows: 10, width: 100 })
      const load = () => { s.loaded("detail", detail(order.type, order.key, { total: 1 })); s.loaded("counts", { byType: { order: 2 }, capped: false, unsupported: null }) }
      load()
      const before = s.model
      s.send(LiveViewMessage.RequestedWrite({ write: call }))
      s.expectExact(LiveWrite)
      s.resolve(LiveWrite, LiveWriteMessage.Wrote() as never)
      assert.isAbove(s.model.generation, before.generation, "the header, band and tab read again")
      assert.isAbove(s.model.countsGeneration, before.countsGeneration, "the counts read again")
      load()
      s.send(LiveViewMessage.RequestedWrite({ write: call }))
      s.expectExact(LiveWrite)
      s.resolve(LiveWrite, LiveWriteMessage.WriteFailed({ message: "refused", maybe: false }) as never)
      s.expectNone()
      assert.strictEqual(liveScreen(s.model).failure, copy.failed("refused"))
    }))
})

describe("the cursor holds while new rows wait", () => {
  const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
  it.effect("a write's reload leaves the rows shown and the cursor; the new actor waits behind N new", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, { active: false, rows: 10, width: 100 })
      s.expectExact(LoadActors)
      const rows = [row("order", "create:a", t(3)), row("order", "create:b", t(2)), row("order", "create:c", t(1))]
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows }))
      s.send(ActorListMessage.MovedCursor({ by: 1 }))
      // (the write's invalidation: the list reads again)
      s.send(ActorListMessage.RequestedLoad())
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: [row("order", "create:new", t(9)), { ...rows[0]!, turn: 9 }, rows[1]!, rows[2]!] }))
      assert.deepStrictEqual(s.model.rows.map((r) => r.key), ["create:a", "create:b", "create:c"], "the rows shown keep their order")
      assert.strictEqual(s.model.rows[0]!.turn, 9, "a row shown is updated where it is")
      assert.deepStrictEqual(s.model.cursor, { type: "order", key: "create:b" }, "the cursor holds")
      assert.deepStrictEqual(s.model.pending.map((r) => r.key), ["create:new"], "the new actor waits")
    }))
})

describe("Story.explore over write and stream orderings finds no stale view", () => {
  const call = Write.Call({ type: order.type, key: order.key, method: "pay", argument: {} })
  it(`the live view: every change heard is read (depth ${FULL ? 7 : 5})`, () => {
    const explored = Story.explore(LiveViewLogic, { ...order, active: false, rows: 10, width: 100 }, {
      depth: FULL ? 7 : 5,
      states: FULL ? 200_000 : 20_000,
      messages: [
        LiveViewMessage.RequestedWrite({ write: call }),
        LiveViewMessage.Invalidated({ what: "actor" }),
        LiveViewMessage.Invalidated({ what: "counts" }),
        LiveViewMessage.Followed({ mode: Mode.Streaming() }),
        LiveViewMessage.Followed({ mode: Mode.Polling({ everyMs: 5000 }) }),
        LiveViewMessage.RequestedRefresh()
      ],
      commands: [[LiveWrite, { success: [LiveWriteMessage.Wrote(), LiveWriteMessage.WriteFailed({ message: "lost", maybe: true }), LiveWriteMessage.WriteFailed({ message: "refused", maybe: false })] as never }]],
      transition: ({ before, message, after }) => {
        // (a read never goes back: a Query's args only move forward)
        if (after.generation < before.generation || after.countsGeneration < before.countsGeneration) return false
        // a write that landed, or may have, reads the detail and the counts again
        if (message._tag === "Wrote" || (message._tag === "WriteFailed" && message.maybe))
          return after.generation > before.generation && after.countsGeneration > before.countsGeneration
        if (message._tag === "Invalidated") return message.what === "actor" ? after.generation > before.generation : after.countsGeneration > before.countsGeneration
        return true
      },
      // no stale view: the detail's read is at least every change heard, and every write is answered or pending
      invariant: ({ model, pending }) => model.generation >= model.heard && model.writing === pending.filter((p) => p.command.name === "shem-console/LiveWrite").length
    })
    assert.isAbove(explored.states, 10)
  })

  it(`the list: a reload between arrivals and moves keeps the cursor on a row shown (depth ${FULL ? 6 : 4})`, () => {
    const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
    const first = [row("order", "create:a", t(3)), row("order", "create:b", t(2))]
    const later = [row("order", "create:n", t(9)), ...first]
    const explored = Story.explore(ActorListLogic, { active: false, rows: 5, width: 100 }, {
      depth: FULL ? 6 : 4,
      states: FULL ? 200_000 : 20_000,
      messages: [
        ActorListMessage.RequestedLoad(),
        ActorListMessage.MovedCursor({ by: 1 }),
        ActorListMessage.ArrivedActors({ rows: [row("order", "create:m", t(8))] }),
        ActorListMessage.RequestedShowNew()
      ],
      commands: [[LoadActors, { success: [ActorListMessage.LoadedActors({ rows: first }), ActorListMessage.LoadedActors({ rows: later })] }]],
      transition: ({ before, message, after }) =>
        !(message._tag === "LoadedActors" && before.loaded && before.cursor !== null) || JSON.stringify(after.cursor) === JSON.stringify(before.cursor),
      invariant: ({ model }) => model.cursor === null || model.rows.length === 0 || model.rows.some((r) => r.type === model.cursor!.type && r.key === model.cursor!.key)
    })
    assert.isAbove(explored.states, 10)
  })

  it("the reducer: a refused write changes nothing shown", () => {
    const m = reduce(reduce({ generation: 0, countsGeneration: 0, heard: 0, mode: null, writing: 0, failure: null }, LiveViewMessage.RequestedWrite({ write: call })), LiveViewMessage.WriteFailed({ message: "no", maybe: false }))
    assert.deepStrictEqual([m.generation, m.countsGeneration, m.writing], [0, 0, 0])
  })
})

describe("polling within C11's budget", () => {
  const at = "2026-12-30T10:00:00.000Z"
  it("a poll keeps its reads a minute within the budget, stretching its interval, and is refused past the longest", () => {
    assert.deepStrictEqual(pollPlan(1), { _tag: "Poll", everyMs: 5000, readsPerMinute: 12 })
    assert.deepStrictEqual(pollPlan(10), { _tag: "Poll", everyMs: 10_000, readsPerMinute: 60 })
    assert.deepStrictEqual(pollPlan(60), { _tag: "Poll", everyMs: 60_000, readsPerMinute: 60 })
    assert.deepStrictEqual(pollPlan(61), { _tag: "Refused", readsPerMinute: 61, budget: BUDGET.readsPerMinute })
    for (let n = 1; n <= 200; n++) {
      const p = pollPlan(n)
      if (p._tag === "Poll") assert.isAtMost(p.readsPerMinute, BUDGET.readsPerMinute, `${n} watched`)
    }
  })

  /** The feed over a world whose events stream answers as `events` says. */
  // (`pollable: false`: a connection whose every inspect wakes the actor, as Golem's)
  const feedOver = (watched: ReadonlyArray<typeof order>, events: ShemError["kind"], pollable?: boolean, take = 1) => {
    const calls: Array<Call> = []
    const world = { types: ["order"], details: watched.map((a) => detail(a.type, a.key, { total: 1 })), calls, outcome: (c: Call) => c.op === "events" ? events as never : "success" as const }
    return feed(watched, { pollable, budget: { readsPerMinute: 600, everyMs: 1000, longestMs: 2000 } }).pipe(
      Stream.take(take), Stream.runCollect,
      Effect.map((signals): { signals: ReadonlyArray<FeedSignal>; calls: ReadonlyArray<Call> } => ({ signals: [...signals], calls })),
      Effect.provide(Layer.merge(Reactivity.layer, Layer.succeed(ShemClient, clientOf(world)))))
  }

  it.effect("a scan past its budget is refused before it starts: no inspect is sent", () =>
    Effect.gen(function*() {
      const many = Array.from({ length: 30 }, (_, i) => ({ type: "order", key: `create:${i}` }))
      const { signals, calls } = yield* feedOver(many, "unsupported", true, 2)
      assert.deepStrictEqual(signals.map((s) => s._tag === "Mode" ? s.mode._tag : s._tag), ["Streaming", "Refused"])
      assert.deepStrictEqual(calls.filter((c) => c.op === "inspect"), [], "not one read")
      const refused = signals[1]!
      assert.strictEqual(refused._tag === "Mode" && liveScreen({ generation: 0, countsGeneration: 0, heard: 0, mode: refused.mode, writing: 0, failure: null }).indicator, copy.liveData.refused(900, 600))
    }))

  it.effect("no stream: it polls inspect; on Golem it does not poll at all", () =>
    Effect.gen(function*() {
      const polled = yield* feedOver([order], "unsupported", true, 2)
      assert.deepStrictEqual(polled.signals.map((s) => s._tag === "Mode" ? s.mode._tag : s._tag), ["Streaming", "Polling"])
      const golem = yield* feedOver([order], "unsupported", false, 2)
      assert.deepStrictEqual(golem.signals.map((s) => s._tag === "Mode" ? s.mode._tag : s._tag), ["Streaming", "Manual"])
      assert.deepStrictEqual(golem.calls.filter((c) => c.op === "inspect"), [])
      // (an older Shem answers 404 for the stream: no stream there either)
      const older = yield* feedOver([order], "not-found", true, 2)
      assert.strictEqual(older.signals[1]!._tag === "Mode" && older.signals[1]!.mode._tag, "Polling")
    }))

  it.effect("on the stream, a turn's end invalidates its actor; another actor's, or a call's start, does not", () =>
    Effect.gen(function*() {
      const heardBy = yield* Queue.unbounded<string>()
      const listening = yield* invalidations([actorKey(order)]).pipe(Stream.runForEach(() => Queue.offer(heardBy, "order")), Effect.forkChild)
      yield* Effect.yieldNow
      const signals = yield* feed([order]).pipe(Stream.take(2), Stream.runCollect)
      yield* Effect.yieldNow
      yield* Fiber.interrupt(listening)
      assert.deepStrictEqual([...signals].map((x) => x._tag === "Mode" ? x.mode._tag : `${x._tag} ${x.actor.key}`), ["Streaming", `Changed ${order.key}`])
      assert.deepStrictEqual(yield* Queue.clear(heardBy), ["order"])
    }).pipe(Effect.provide(Layer.merge(Reactivity.layer, Layer.succeed(ShemClient, clientOf({ types: ["order"], events: Stream.make(
      { at, actor: order.type, key: order.key, wire: "call" as const, method: "pay" },
      { at, actor: other.type, key: other.key, wire: "end" as const, method: "pay", end: "ok" },
      { at, actor: order.type, key: order.key, wire: "end" as const, method: "pay", end: "ok" }) })))), Effect.scoped))
})
