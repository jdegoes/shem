// Ticket 189, unit: the actor detail as a Play. The console mounted on TestHost over a world of data (harness.ts):
// open an actor from the list, its header and State tab (raw), the Events tab, and back to the list with the cursor
// where it was. Then the detail's rules as a Story.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { ActorDetailLogic, ActorDetailMessage } from "../../src/core/actor-detail.ts"
import { RefreshStreams } from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { WebConsole } from "../../src/web/views.ts"
import { detail, row, savedOf, worldLayer } from "./harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const world = {
  types: ["counter", "cart"],
  rows: [row("counter", "create:a", t(3), 2), row("cart", "create:b", t(2), 4)],
  details: [
    detail("counter", "create:a", 12, 2),
    detail("cart", "create:b", { owner: "ana", lines: [{ sku: "tea", qty: 2 }] }, 4)
  ]
}

describe("first slice: the actor detail", () => {
  it.effect("open, tab, back", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors({})], width: 120, height: 30 })
      yield* play.expect(HtmlLocator.role("grid", { name: "Actors" })).toExist()
      // open: the second row (j, then Enter)
      yield* play.press("j")
      yield* play.press("Enter")
      yield* play.expect(HtmlLocator.role("heading")).toHaveText(/cart create:b/)
      yield* play.expect(Locator.text("turn 4", { exact: false })).toExist()
      yield* play.expect(HtmlLocator.role("tab", { name: "1 State" })).toHaveAttribute("aria-selected", "true")
      // the State tab, raw: the state as its Schema encodes it
      yield* play.expect(Locator.text(/"sku": "tea"/)).toExist()
      // tab: the Events tab (9 on the web since ticket 202, after the guide's eight), then back to State
      yield* play.press("9")
      yield* play.expect(HtmlLocator.role("tab", { name: "9 Events" })).toHaveAttribute("aria-selected", "true")
      yield* play.expect(Locator.text(/Waiting for the first event/)).toExist()
      yield* play.press("1")
      yield* play.expect(HtmlLocator.role("tab", { name: "1 State" })).toHaveAttribute("aria-selected", "true")
      // back: Esc, to the list, the cursor still on the actor opened
      yield* play.press("Escape")
      yield* play.expect(HtmlLocator.role("heading")).toBeAbsent()
      const selected = play.root.all(Locator.attr("aria-selected", "true"))
      assert.strictEqual(selected.length, 1)
      assert.match(Locator.textOf(selected[0]!), /create:b/)
    }).pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped))

  it.effect("a key never created says so in place of the state", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "counter", key: "create:gone" })], width: 120, height: 30 })
      yield* play.expect(Locator.text(/no actor "counter" with key "create:gone"/)).toExist()
    }).pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped))

  it.effect("the detail's rules: a tab resets the scroll, a refresh or a turn reads it again", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorDetailLogic, { type: "counter", key: "create:a", active: false, rows: 10, width: 100 })
      s.loaded("detail", detail("counter", "create:a", 1))
      // (the project file's notes, read for the header: ticket 197)
      s.loaded("notes", savedOf())
      s.send(ActorDetailMessage.Scrolled({ by: 3 }))
      assert.strictEqual(s.model.scroll, 3)
      s.send(ActorDetailMessage.SelectedTab({ tab: "events" }))
      assert.deepStrictEqual([s.model.tab, s.model.scroll], ["events", 0])
      // (and tells the frame, whose link then names the tab: ticket 195)
      s.emitted({ _tag: "ChangedTab", tab: "events" })
      s.send(ActorDetailMessage.EndedTurn())
      assert.strictEqual(s.model.generation, 1)
      s.loaded("detail", detail("counter", "create:a", 2, 2))
      s.send(ActorDetailMessage.RequestedRefresh())
      assert.strictEqual(s.model.generation, 2)
      // (and a spent events stream is asked again: ticket 575)
      s.resolve(RefreshStreams, Component.noop)
      s.loaded("detail", detail("counter", "create:a", 2, 2))
    }))
})
