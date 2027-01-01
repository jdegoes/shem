// Ticket 189, unit: the terminal console as an OpenTuiPlay on TestHost (no FFI, so it runs under Node): the same
// core Logic the web host finishes, driven by the terminal's key names. j and k move the cursor, Return opens the
// actor's detail, Escape goes back with the cursor where it was, and 9 shows the Events tab (`2` until ticket 347
// drew the guide's tabs).
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { detail, row, worldLayer } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const world = {
  types: ["counter", "cart"],
  rows: [row("counter", "create:a", t(3), 2), row("cart", "create:b", t(2), 4), row("counter", "create:c", t(1), 1)],
  details: [detail("counter", "create:a", 12, 2), detail("cart", "create:b", { owner: "ana" }, 4), detail("counter", "create:c", 1, 1)]
}
const provided = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
/** The one line the cursor is on. */
const cursorLine = (text: string) => text.split("\n").filter((l) => l.includes("▸"))

describe("first slice: the terminal console (OpenTuiPlay)", () => {
  it.effect("j, k, Return, Escape: open an actor and come back to it", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 120, height: 30 })
      yield* play.expect(Locator.text(/create:a/)).toExist()
      assert.match(cursorLine(play.root.text()).join(""), /create:a/)
      yield* play.pressKey("j")
      yield* play.pressKey("j")
      yield* play.pressKey("k")
      assert.match(cursorLine(play.root.text()).join(""), /create:b/)
      yield* play.pressKey("return")
      yield* play.expect(Locator.text(/cart create:b/)).toExist()
      yield* play.expect(Locator.text(/"owner": "ana"/)).toExist()
      yield* play.pressKey("9")
      yield* play.expect(Locator.text(/Waiting for the first event/)).toExist()
      yield* play.pressKey("escape")
      yield* play.expect(Locator.text(/cart create:b/)).toBeAbsent()
      assert.match(cursorLine(play.root.text()).join(""), /create:b/, "the cursor where it was")
    })))

  it.effect("under 80×24 the console asks for a larger terminal", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 120, height: 30 })
      yield* play.resize(70, 20)
      yield* play.expect(Locator.text(/smaller than 80×24/)).toExist()
      yield* play.resize(100, 30)
      yield* play.expect(Locator.text(/create:a/)).toExist()
    })))
})
