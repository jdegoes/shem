// Ticket 202, unit: the terminal's gap until #347. The web draws the guide's tabs (History, Modes, Invocations,
// Timers, Outbox, Graph, Agent); a screen names one of those as `at`, with `tab` left at State (src/core/trouble.ts's
// `tabPair`). The terminal reads only `tab`, so for every such tab it draws exactly what it draws for State: the same
// frame, the State tab selected and the state shown. No src/tui file changed for this.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { readLink } from "../../../src/core/routes.ts"
import { actorScreen } from "../../../src/core/screen.ts"
import { DetailTab } from "../../../src/core/trouble.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { overIo } from "../../fixture/settled.ts"
import { detail, row, worldLayer } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const world = { types: ["cart"], rows: [row("cart", "create:b", t(2), 4)], details: [detail("cart", "create:b", { owner: "ana" }, 4)] }
const provided = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)

const frameAt = (screen: Screen) => Effect.gen(function*() {
  const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), screen], width: 100, height: 30 }))
  yield* play.expect(Locator.text(/"owner": "ana"/)).toExist()
  return play.root.text()
})

describe("the terminal draws State for each of the guide's other tabs (its gap until #347)", () => {
  it.effect("every DetailTab, by its screen and by its link: the State frame", () =>
    provided(Effect.gen(function*() {
      const state = yield* frameAt(actorScreen("cart", "create:b"))
      assert.match(state, /\[1 State\]/, "the State tab selected")
      for (const tab of DetailTab.literals) {
        const screen = actorScreen("cart", "create:b", tab)
        assert.strictEqual(yield* frameAt(screen), state, `${tab}: the same frame as State`)
        assert.deepStrictEqual(readLink(`/actors/cart/create%3Ab?tab=${tab}`).screen, screen, `${tab}: its link names the same screen`)
      }
    })))
})
