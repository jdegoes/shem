// Ticket 221, unit: the Events screen (src/core/events.ts), the tail of event-tail.ts with the cap, the rate, pause
// and the filter around it. As a Story: deliveries enter in order, pause holds them and resume releases them, the
// cap reads "1 000 of 1 920" at 32 wires/s, and the filter applies to what is kept and to what arrives. Where no
// stream is served, polling marks each change of turn, and Golem shows its unsupported state and reads nothing, never
// an empty table. `Story.check` over generated deliveries (by class): the shown count never passes the cap. A short
// budget under npm test; the full one under npm run properties (SHEM_CONSOLE_FULL=1).
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Fiber, Layer, Queue, Stream } from "effect"
import { AtomRegistry, Reactivity } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { ShemClient, type ShemClientShape } from "../../src/core/client.ts"
import { coreLayer } from "../../src/core/services.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { ShemError, type ShemEvent } from "../../src/core/domain.ts"
import { EVENTS_CAP, EventsLogic, EventsMessage, eventsScreen, follow, rateOf, reduce, eventsInit, WATCH_MAX } from "../../src/core/events.ts"
import { countsFollowStream, traitsOf } from "../../src/core/cost.ts"
import { COUNTS_FOLLOW_MS, countsFollower } from "../../src/core/counts-follow.ts"
import { sidebarOf } from "../../src/core/frame.ts"
import { BUDGET, COUNTS, invalidations, type Provider } from "../../src/core/live.ts"
import { PROVIDERS } from "../../src/core/options.ts"
import { parse } from "../../src/core/query.ts"
import { fitHeads, type Head, HEAD_PAD, hiddenNote } from "../../src/core/screens.ts"
import { WebConsole } from "../../src/web/views.ts"
import { arbitrary, coverage, enumerate, events as eventGen, type Gen } from "./generators.ts"
import { Settings } from "../../src/core/settings.ts"
import { type Call, clientOf, detail, event, settingsOf, worldLayer, type World } from "./harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const runs = FULL ? 2000 : 100
const props = { provider: "sqlite" as const, types: ["counter", "cart"], live: false, active: false, rows: 10, width: 120 }
const keys = (rows: ReadonlyArray<{ readonly key: string }>) => rows.map((r) => r.key)
const T0 = Date.UTC(2026, 11, 30, 10, 0, 0)
/** `n` wires, `perSec` a second from T0. */
const steady = (n: number, perSec: number): ReadonlyArray<ShemEvent> =>
  Array.from({ length: n }, (_, i) => event(i, { at: new Date(T0 + Math.floor((i * 1000) / perSec)).toISOString() }))
const unsupported = (status: number) => new ShemError({ kind: status === 404 ? "not-found" : "unsupported", status, message: "no events here" })

describe("Events: the tail with its cap, rate and filter", () => {
  it.effect("deliveries enter newest first, in the order received", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventsLogic, props)
      s.send(EventsMessage.ReceivedEvents({ events: [event(1), event(2)] }))
      s.send(EventsMessage.ReceivedEvents({ events: [event(3)] }))
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0003", "create:0002", "create:0001"])
      assert.strictEqual(eventsScreen(s.model).table.rows[0]!.cells[1], "counter create:0003")
    }))

  it.effect("p holds what arrives, counted; resume releases it in order", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventsLogic, props)
      s.send(EventsMessage.ReceivedEvents({ events: [event(1)] }))
      s.send(EventsMessage.ToggledPause())
      s.emitted({ _tag: "Paused", paused: true })
      s.send(EventsMessage.ReceivedEvents({ events: [event(2), event(3)] }))
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0001"], "the rows shown do not move while paused")
      const paused = eventsScreen(s.model)
      assert.deepStrictEqual([paused.live, paused.held], [copy.live.paused, "2 new since"])
      s.send(EventsMessage.ToggledPause())
      s.emitted({ _tag: "Paused", paused: false })
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0003", "create:0002", "create:0001"])
      assert.isNull(eventsScreen(s.model).held)
    }))

  it.effect("the cap: 1 920 wires in a minute at 32 a second read \"showing 1 000 of 1 920\", 32 wires/s", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventsLogic, props)
      const all = steady(1920, 32)
      for (let i = 0; i < all.length; i += 512) s.send(EventsMessage.ReceivedEvents({ events: all.slice(i, i + 512) }))
      const screen = eventsScreen(s.model)
      assert.strictEqual(screen.count, "showing 1 000 of 1 920 in the last minute (cap)")
      assert.strictEqual(screen.rate, "32 wires/s")
      assert.strictEqual(screen.table.total, EVENTS_CAP)
      assert.strictEqual(s.model.tail.rows[0]!.key, all[all.length - 1]!.key, "the newest kept")
      assert.strictEqual(s.model.arrived, 1920)
    }))

  it("under the cap, the count has no (cap); the window moves on with the clock, and the rate with it", () => {
    let m = reduce(eventsInit(10), EventsMessage.ReceivedEvents({ events: steady(300, 10) }))
    assert.strictEqual(eventsScreen(m).count, "showing 300 of 300 in the last minute")
    assert.strictEqual(eventsScreen(m).rate, "10 wires/s")
    m = reduce(m, EventsMessage.Ticked({ now: T0 + 60_000 + 15_000 }))
    assert.deepStrictEqual(rateOf(m), { inWindow: 140, perSecond: 2 }, "seconds 16 to 29 of them are in the minute to 75 s, over the minute")
    m = reduce(m, EventsMessage.Ticked({ now: T0 + 200_000 }))
    assert.strictEqual(eventsScreen(m).count, "showing 300 of 0 in the last minute", "kept, though none arrived in the minute")
  })

  it.effect("the filter applies to the wires kept at once, and to each that arrives; an error points at its token", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventsLogic, props)
      s.send(EventsMessage.ReceivedEvents({ events: [event(1), event(2, { wire: "end", end: "error", method: undefined }), event(3)] }))
      s.send(EventsMessage.ChangedFilter({ text: "wire:end" }))
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0002"])
      assert.strictEqual(eventsScreen(s.model).match, "1 match")
      s.send(EventsMessage.ReceivedEvents({ events: [event(4), event(5, { wire: "end", end: "result" })] }))
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0005", "create:0002"])
      s.send(EventsMessage.ChangedFilter({ text: "wire:end -end:result method:add" }))
      assert.deepStrictEqual(keys(s.model.tail.rows), [], "the error has no method")
      assert.strictEqual(eventsScreen(s.model).placeholder, copy.events.noMatch)
      s.send(EventsMessage.ChangedFilter({ text: "turn>3" }))
      assert.isNotNull(eventsScreen(s.model).filterError, "turn is an actor's field, not a wire's")
      s.send(EventsMessage.ChangedFilter({ text: "" }))
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0005", "create:0004", "create:0003", "create:0002", "create:0001"])
      assert.isNull(eventsScreen(s.model).match)
    }))

  it.effect("a filter changed while paused keeps the held apart: resume releases the matching ones", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventsLogic, props)
      s.send(EventsMessage.ReceivedEvents({ events: [event(1)] }))
      s.send(EventsMessage.ToggledPause())
      s.emitted({ _tag: "Paused", paused: true })
      s.send(EventsMessage.ReceivedEvents({ events: [event(2, { actor: "cart" }), event(3)] }))
      s.send(EventsMessage.ChangedFilter({ text: "type:counter" }))
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0001"])
      assert.strictEqual(eventsScreen(s.model).held, "1 new since")
      s.send(EventsMessage.ToggledPause())
      s.emitted({ _tag: "Paused", paused: false })
      assert.deepStrictEqual(keys(s.model.tail.rows), ["create:0003", "create:0001"])
    }))

  it("the Actors list's query parses as it did: the fields option is the Events' own (decision 1132)", () => {
    for (const text of ["type:order turn>3", "state.total>=10 -key~x", "since:5m mode:paid", "wire:end", "stat", "type:"]) {
      const before = parse(text), with_ = parse(text, { fields: undefined })
      assert.deepStrictEqual(with_, before, text)
    }
    assert.strictEqual(parse("wire:end")._tag, "Invalid", "the actor lists take no wire field")
    assert.strictEqual(parse("state.total>1", { fields: [] })._tag, "Invalid", "a list of its own takes no state path")
  })
})

describe("Events when narrow, and the counts it keeps current (ticket 432)", () => {
  const width = (hs: ReadonlyArray<Head>) => hs.reduce((a, h) => a + h.want + HEAD_PAD, 0)
  const ids = (hs: ReadonlyArray<Head>) => hs.map((h) => h.id)
  it("fitHeads over the Events heads keeps TIME, ACTOR and WIRE at every room; the handle goes first, then the method, then the end; the note names them", () => {
    // (each want the widest of its head and its cells, at most its cap: the handle cut at 16, the end's longest)
    const shown = reduce(eventsInit(10), EventsMessage.ReceivedEvents({
      events: [event(1), event(2, { wire: "end", end: "interrupted" }), event(3, { wire: "element", handle: "c-a-handle-longer-than-its-cap" })]
    }))
    const heads = eventsScreen(shown).heads
    assert.deepStrictEqual(heads.map((h) => h.label), [...copy.tail.columns])
    assert.deepStrictEqual(heads.map((h) => h.want), [12, "counter create:0001".length, 7, 6, 16, 13])
    assert.deepStrictEqual(eventsScreen(eventsInit(10)).heads.map((h) => h.want), copy.tail.columns.map((c) => c.length), "no rows: each head's own width")
    let before: ReadonlyArray<string> = []
    for (let room = 0; room <= width(heads) + 5; room++) {
      const kept = fitHeads(heads, room)
      for (const id of ["time", "actor", "wire"]) assert.include(ids(kept), id, `${id} at ${room}`)
      assert.isTrue(width(kept) <= room || kept.length === 3, `what it keeps fits ${room}, or is what always stays`)
      for (const id of before) assert.include(ids(kept), id, `${id} kept at ${room - 1}, not at ${room}`)
      before = ids(kept)
    }
    assert.deepStrictEqual(ids(fitHeads(heads, width(heads) - 1)), ["time", "actor", "wire", "method", "end"])
    assert.deepStrictEqual(ids(fitHeads(heads, width(heads) - 1 - (16 + HEAD_PAD))), ["time", "actor", "wire", "end"])
    assert.strictEqual(hiddenNote(heads, fitHeads(heads, 0)), copy.list.hiddenColumns(["method", "handle", "end"]))
    assert.isNull(hiddenNote(heads, fitHeads(heads, width(heads))))
  })

  const init = (n: number) => event(n, { actor: "order", wire: "init", method: undefined, handle: undefined })
  /** The count reads (`COUNTS` invalidations) heard while `body` runs, with a follower for `provider`. */
  const readsWhile = <A>(provider: Provider, body: (tap: (events: ReadonlyArray<ShemEvent>) => Effect.Effect<void>, reads: () => number) => Effect.Effect<A>) =>
    Effect.gen(function*() {
      let n = 0
      const reads = () => n
      yield* invalidations([COUNTS]).pipe(Stream.runForEach(() => Effect.sync(() => { n++ })), Effect.forkScoped)
      yield* Effect.yieldNow
      const tap = yield* countsFollower(provider)
      const out = yield* body(tap, reads)
      return { out, reads }
    })

  it.effect("decision 1136: 500 creates in a second cause at most one count read; the last is read at the window's end; other wires none", () =>
    Effect.gen(function*() {
      const { reads } = yield* readsWhile("sqlite", (tap, reads) => Effect.gen(function*() {
        yield* tap([event(1), event(2, { wire: "end", end: "result" })])
        yield* TestClock.adjust("10 millis")
        assert.strictEqual(reads(), 0, "no actor created: nothing read")
        for (let i = 0; i < 500; i++) {
          yield* tap([init(i)])
          yield* TestClock.adjust("2 millis")
        }
        assert.strictEqual(reads(), 1, "500 creates in a second: one read")
        yield* TestClock.adjust(`${COUNTS_FOLLOW_MS} millis`)
        assert.strictEqual(reads(), 2, "the creates after the first read are counted at the window's end")
        yield* TestClock.adjust(`${10 * COUNTS_FOLLOW_MS} millis`)
        assert.strictEqual(reads(), 2, "nothing more without a create")
      }))
      assert.strictEqual(reads(), 2)
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer)))

  it.effect("decision 1136, by the listing's traits: where a listing wakes every object or is capped, the stream reads no counts", () =>
    Effect.gen(function*() {
      for (const provider of PROVIDERS) {
        // (the listing's traits from the one table, `traitsOf`: decisions 984 and 1136)
        const t = traitsOf(provider)
        const cheap = !t.listWakesEach && t.listingCap === null
        assert.strictEqual(countsFollowStream(provider), cheap, provider)
        const { reads } = yield* readsWhile(provider, (tap) => Effect.gen(function*() {
          yield* tap([init(1)])
          yield* TestClock.adjust("10 millis")
        }))
        assert.strictEqual(reads(), cheap ? 1 : 0, `${provider}: wakes every object ${t.listWakesEach}, cap ${t.listingCap}`)
      }
      // (both paths are reached by the providers there are)
      assert.isTrue(PROVIDERS.some((p) => countsFollowStream(p)) && PROVIDERS.some((p) => !countsFollowStream(p)))
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer)))

  it("decision 1136: where the stream reads no counts, the sidebar says their age under Actors; elsewhere nothing", () => {
    const counts = { byType: { order: 30 }, capped: false, unsupported: null, countedAt: 0 }
    const actorsOf = (countsAge: number | null) =>
      sidebarOf({ types: ["order"], counts, jobs: { served: false }, current: { view: "events" }, countsAge }).find((e) => e.id === "actors")!
    assert.strictEqual(actorsOf(40_500).note, copy.frame.countedAgo(40))
    assert.strictEqual(actorsOf(40_500).note, "counted 40 s ago")
    assert.isNull(actorsOf(null).note)
  })
})

/** A client whose events stream answers `status` (501 or 404), with `world`'s listing and an inspect each call reads
 *  the turn `turnOf` gives. */
const noStream = (world: World, provider: "effect-cluster" | "golem" | "cloudflare" | "sqlite", status: number, turnOf: (key: string, n: number) => number): ShemClientShape => {
  const base = clientOf(world)
  const reads = new Map<string, number>()
  return {
    ...base,
    connection: { ...base.connection, provider },
    events: () => Stream.fail(unsupported(status)),
    inspect: (type, key) => {
      world.calls?.push({ op: "inspect", type, key } as Call)
      const n = (reads.get(key) ?? 0) + 1
      reads.set(key, n)
      return Effect.succeed(detail(type, key, null, turnOf(key, n)))
    }
  }
}

/** The core's services over `client` (the harness's worldLayer, with a client of the test's own). */
const layerOf = (client: ShemClientShape) =>
  // (Connect's settings, ticket 197: the frame's capability map, every capability on)
  coreLayer.pipe(Layer.provideMerge(Layer.succeed(ShemClient, client)), Layer.provideMerge(Layer.succeed(Settings, settingsOf())), Layer.provideMerge(AtomRegistry.layer))

const shop = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "counter", key: `create:${String(i).padStart(4, "0")}`, turn: 1 }))

describe("Events where no stream is served", () => {
  it.effect("Cluster: the actors listed are polled within C11's budget, and each change of turn is a row", () =>
    Effect.gen(function*() {
      const calls: Array<Call> = []
      const world: World = { types: ["counter"], rows: shop(3), calls }
      // (create:0001 moves on its second read; the others stay)
      const client = noStream(world, "effect-cluster", 501, (key, n) => key === "create:0001" && n > 1 ? 4 : 1)
      const fiber = yield* follow("effect-cluster").pipe(Stream.take(3), Stream.runCollect, Effect.provideService(ShemClient, client), Effect.provide(Reactivity.layer), Effect.forkChild)
      yield* TestClock.adjust(BUDGET.everyMs)
      const got = yield* Fiber.join(fiber)
      const [followed, first, second] = got
      assert.deepStrictEqual(followed, EventsMessage.Followed({ follow: { _tag: "Polling", provider: "effect-cluster", everyMs: BUDGET.everyMs, watched: 3, more: false, missing: null } }))
      assert.deepStrictEqual(first, EventsMessage.Polled({ changes: [] }), "the first read is the baseline")
      assert.strictEqual(second!._tag, "Polled")
      const changes = (second as { readonly changes: ReadonlyArray<{ readonly key: string; readonly from: number; readonly to: number }> }).changes
      assert.deepStrictEqual(changes.map((c) => [c.key, c.from, c.to]), [["create:0001", 1, 4]])
      assert.strictEqual(calls.filter((c) => c.op === "inspect").length, 6, "two passes of three reads")
      // (drawn: the notice, and the change as a row)
      let m = reduce(eventsInit(10), followed!)
      m = reduce(m, second!)
      const screen = eventsScreen(m)
      assert.strictEqual(screen.notice?.title, "Events are not served by Cluster")
      assert.include(screen.notice!.text, "polling inspect of 3 actors, every 5 s")
      assert.deepStrictEqual(screen.table.rows.map((r) => r.cells.slice(1)), [["counter create:0001", "polled", "—", "—", "turn 1 → 4"]])
    }))

  it.effect("past WATCH_MAX actors, the first listed are watched, at the longest interval the budget allows", () =>
    Effect.gen(function*() {
      const world: World = { types: ["counter"], rows: shop(WATCH_MAX + 5) }
      const client = noStream(world, "effect-cluster", 501, () => 1)
      const [followed] = yield* follow("effect-cluster").pipe(Stream.take(1), Stream.runCollect, Effect.provideService(ShemClient, client), Effect.provide(Reactivity.layer))
      assert.deepStrictEqual(followed, EventsMessage.Followed({ follow: { _tag: "Polling", provider: "effect-cluster", everyMs: 60_000, watched: WATCH_MAX, more: true, missing: null } }))
      assert.isAtMost((WATCH_MAX * 60_000) / 60_000, BUDGET.readsPerMinute, "60 reads a minute")
    }))

  it.effect("an older Shem (404) polls as Cluster does, and its notice names the missing route in its words", () =>
    Effect.gen(function*() {
      const client = noStream({ types: ["counter"], rows: shop(1) }, "sqlite", 404, () => 1)
      const [followed] = yield* follow("sqlite").pipe(Stream.take(1), Stream.runCollect, Effect.provideService(ShemClient, client), Effect.provide(Reactivity.layer))
      assert.deepStrictEqual(followed, EventsMessage.Followed({ follow: { _tag: "Polling", provider: "sqlite", everyMs: BUDGET.everyMs, watched: 1, more: false, missing: "no events here" } }))
      const notice = eventsScreen(reduce(eventsInit(10), followed!)).notice!
      assert.strictEqual(notice.title, "This Shem has no events route")
      assert.strictEqual(notice.text, "GET /?events answered: no events here. The console reads changes by polling inspect of 1 actor, every 5 s.")
    }))

  for (const provider of ["golem", "cloudflare"] as const)
    it.effect(`${provider}: the unsupported state, nothing listed or polled, never an empty table`, () =>
      Effect.gen(function*() {
        const calls: Array<Call> = []
        const client = noStream({ types: ["counter"], rows: shop(3), calls }, provider, 501, () => 1)
        const fiber = yield* follow(provider).pipe(Stream.runCollect, Effect.provideService(ShemClient, client), Effect.provide(Reactivity.layer), Effect.forkChild)
        yield* TestClock.adjust("10 minutes")
        const got = yield* Fiber.join(fiber)
        assert.deepStrictEqual(got, [EventsMessage.Followed({ follow: { _tag: "Unsupported", provider } })], "the stream ends there")
        assert.deepStrictEqual(calls, [], "nothing listed, nothing inspected")
        const screen = eventsScreen(reduce(eventsInit(10), got[0]!))
        assert.strictEqual(screen.notice?.unsupported, true)
        assert.strictEqual(screen.notice?.title, provider === "golem" ? "Events are not served by Golem" : "Events are not served by Cloudflare")
        assert.isNull(screen.placeholder, "no waiting line: nothing will arrive")
        assert.isNull(screen.count)
      }))

  it.effect("drawn on Golem: the unsupported region, and no grid", () =>
    Effect.gen(function*() {
      const calls: Array<Call> = []
      const client = noStream({ types: ["counter"], rows: shop(2), calls }, "golem", 501, () => 1)
      yield* Effect.gen(function*() {
        const connection = { name: "golem", url: "http://golem.invalid", types: ["counter"], production: false, provider: "golem" as const }
        const play = yield* HtmlPlay.make(WebConsole, { start: [Screen.Events()], width: 140, height: 30, connection })
        yield* TestClock.adjust("200 millis")
        yield* TestHost.settle
        yield* play.expect(HtmlLocator.role("region", { name: "Events are not served by Golem" })).toExist()
        yield* play.expect(HtmlLocator.role("grid", { name: "Events" })).toBeAbsent()
        yield* play.expect(Locator.text(/Waiting for the first event/)).toBeAbsent()
        assert.deepStrictEqual(calls.filter((c) => c.op === "inspect"), [], "nothing inspected")
      }).pipe(Effect.provide(layerOf(client).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
    }))
})

// ---------------------------------------------------------------- generated deliveries

const STEP_CLASSES = ["empty", "one", "burst", "past-cap", "pause", "filter-on", "filter-off", "tick"] as const
type Step = { readonly cls: typeof STEP_CLASSES[number]; readonly message: EventsMessage }
/** A delivery step, by class: a batch (none, one, a burst of BATCH_MAX, past the cap), `p`, a filter given or
 *  cleared, the clock. Each batch's wires are of every event class in turn, a second apart per seed. */
const steps: Gen<typeof STEP_CLASSES[number], Step> = {
  name: "event deliveries",
  classes: STEP_CLASSES,
  of: (cls, seed) => {
    const batch = (n: number) => Array.from({ length: n }, (_, i) => {
      const e = eventGen.of(eventGen.classes[(seed + i) % eventGen.classes.length]!, (seed + i) % 1000)
      return { ...e, at: new Date(T0 + seed * 1000 + i).toISOString() }
    })
    const message = cls === "empty" ? EventsMessage.ReceivedEvents({ events: [] })
      : cls === "one" ? EventsMessage.ReceivedEvents({ events: batch(1) })
      : cls === "burst" ? EventsMessage.ReceivedEvents({ events: batch(512) })
      : cls === "past-cap" ? EventsMessage.ReceivedEvents({ events: batch(EVENTS_CAP + 1 + (seed % 7)) })
      : cls === "pause" ? EventsMessage.ToggledPause()
      : cls === "filter-on" ? EventsMessage.ChangedFilter({ text: ["wire:end", "type:cart", "-wire:invoke", "end:error,defect"][seed % 4]! })
      : cls === "filter-off" ? EventsMessage.ChangedFilter({ text: "" })
      : EventsMessage.Ticked({ now: T0 + seed * 1000 })
    return { cls, message }
  },
  classOf: (s) => s.cls
}

describe("Events over generated deliveries", () => {
  it("the generator reaches every class", () => coverage(steps, enumerate(steps, 2)))

  const seen: Array<Step> = []
  it.effect(`Story.check: the shown count never passes the cap (${runs} runs)`, () =>
    Story.check(EventsLogic, props, {
      runs,
      seed: 221,
      messages: Arbitrary.map(arbitrary(steps, seen), (s) => s.message),
      transition: ({ after }) => {
        const screen = eventsScreen(after)
        assert.isAtMost(after.tail.rows.length, EVENTS_CAP)
        assert.isAtMost(after.kept.length, EVENTS_CAP)
        assert.isAtMost(screen.table.total, EVENTS_CAP)
        const shown = screen.count === null ? null : Number(/^showing ([\d ]+) of/.exec(screen.count)![1]!.replace(/ /g, ""))
        if (shown !== null) assert.isAtMost(shown, EVENTS_CAP, screen.count!)
        assert.isAtMost(screen.table.rows.length, after.tail.viewport + 2, "only the viewport's rows")
      }
    }).pipe(Effect.andThen(Effect.sync(() => coverage(steps, seen)))))
})
