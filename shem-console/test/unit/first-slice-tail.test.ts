// Ticket 189, unit: the live tail. As a Story, events keep their order, pause holds what arrives and resume releases
// it in order, and moving the cursor pauses. As a Play over the web console, a burst of 1 000 events is one update per
// batch (not one per event), and the rows mounted stay within the viewport.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { Screen } from "../../src/core/console.ts"
import { BATCH_MAX, CAP, EventTailLogic, EventTailMessage, reduce, eventTailInit } from "../../src/core/event-tail.ts"
import { tailScreen } from "../../src/core/screens.ts"
import { WebConsole } from "../../src/web/views.ts"
import { event, eventSource, worldLayer } from "./harness.ts"

const props = { scope: {}, active: false, rows: 10, width: 120 }
const keys = (rows: ReadonlyArray<{ readonly key: string }>) => rows.map((r) => r.key)

describe("first slice: the live tail", () => {
  it.effect("newest first, in the order received", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventTailLogic, props)
      s.send(EventTailMessage.ReceivedEvents({ events: [event(1), event(2)] }))
      s.send(EventTailMessage.ReceivedEvents({ events: [event(3)] }))
      assert.deepStrictEqual(keys(s.model.rows), ["create:0003", "create:0002", "create:0001"])
      assert.strictEqual(s.model.received, 3)
    }))

  it.effect("p holds what arrives, counted; resume releases it in order", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventTailLogic, props)
      s.send(EventTailMessage.ReceivedEvents({ events: [event(1)] }))
      s.send(EventTailMessage.ToggledPause())
      s.emitted({ _tag: "Paused", paused: true })
      s.send(EventTailMessage.ReceivedEvents({ events: [event(2), event(3)] }))
      assert.deepStrictEqual(keys(s.model.rows), ["create:0001"], "the rows shown do not move while paused")
      assert.strictEqual(tailScreen(s.model).held, "2 new while paused")
      s.send(EventTailMessage.ToggledPause())
      s.emitted({ _tag: "Paused", paused: false })
      assert.deepStrictEqual(keys(s.model.rows), ["create:0003", "create:0002", "create:0001"])
      assert.deepStrictEqual([s.model.held.length, s.model.paused], [0, false])
    }))

  it.effect("moving the cursor pauses, so the row under it stays", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(EventTailLogic, props)
      s.send(EventTailMessage.ReceivedEvents({ events: [event(1), event(2), event(3)] }))
      s.send(EventTailMessage.MovedCursor({ by: 1 }))
      s.emitted({ _tag: "Paused", paused: true })
      assert.strictEqual(s.model.paused, true)
      s.send(EventTailMessage.ReceivedEvents({ events: [event(4)] }))
      assert.strictEqual(s.model.rows[s.model.cursor]!.key, "create:0002")
      s.send(EventTailMessage.RequestedOpen())
      s.emitted({ _tag: "Opened", type: "counter", key: "create:0002" })
    }))

  it("the newest CAP rows are kept", () => {
    const many = Array.from({ length: CAP + 5 }, (_, i) => event(i))
    const m = reduce(eventTailInit(10), EventTailMessage.ReceivedEvents({ events: many }))
    assert.strictEqual(m.rows.length, CAP)
    assert.strictEqual(m.rows[0]!.key, many[many.length - 1]!.key)
  })

  it.effect("1 000 events: one update per batch, and only the viewport's rows mounted", () =>
    Effect.gen(function*() {
      const source = yield* eventSource
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Events()], width: 120, height: 30 })
        yield* play.expect(Locator.text(/Waiting for the first event/)).toExist()
        yield* source.offer(Array.from({ length: 1000 }, (_, i) => event(i)))
        yield* TestClock.adjust("200 millis")
        yield* TestHost.settle
        // (the Events screen's count since ticket 221: the wires kept of those in the last minute)
        yield* play.expect(Locator.text(/^showing 1 000 of 1 000 in the last minute$/)).toExist()
        const updates = play.root.log().filter((e) =>
          e._tag === "Update" && (e.message as { readonly _tag?: string })._tag === "ReceivedEvents")
        assert.strictEqual(updates.length, Math.ceil(1000 / BATCH_MAX), "one update per batch of at most BATCH_MAX")
        const mounted = play.root.all(Locator.attr("data-row"))
        assert.isAtMost(mounted.length, 30, "the rows mounted are the viewport's, not the thousand")
        assert.isAbove(mounted.length, 0)
        yield* play.expect(HtmlLocator.role("grid", { name: "Events" })).toHaveAttribute("aria-rowcount", "1000")
      }).pipe(Effect.provide(worldLayer({ types: ["counter"], events: source.stream }).pipe(Layer.provideMerge(TestHost.layer()))))
    }).pipe(Effect.scoped))
})
