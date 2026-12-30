// Ticket 330, unit: OpenTuiPlay (no FFI, so on Node) drives the harness app's terminal view by keys: j and Return
// open a core Logic by name in its bare screen, its own key table drives it, and Escape goes back to the picker.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect } from "effect"
import { Locator } from "effect/ui/testing"
import { HarnessTui } from "../../harness/tui.ts"
import { inWorld, row } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const world = { types: ["counter"], rows: [row("counter", "create:a", t(3)), row("counter", "create:b", t(2))] }

describe("the harness's terminal view (OpenTuiPlay)", () => {
  it.effect("keys pick a Logic by name, drive it, and close it", () =>
    inWorld(world)(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(HarnessTui, { open: null, params: {} })
      yield* play.expect(Locator.text(/▸ ActorList/)).toExist()
      yield* play.pressKey("j")
      yield* play.expect(Locator.text(/▸ ActorDetail/)).toExist()
      yield* play.pressKey("k")
      yield* play.pressKey("return")
      yield* play.expect(Locator.text(/\[ActorList\]/)).toExist()
      yield* play.expect(Locator.text(/loaded: true/)).toExist()
      assert.match(play.root.text(), /cursor: \{"type":"counter","key":"create:a"\}/)
      yield* play.pressKey("j")
      yield* play.expect(Locator.text(/cursor: \{"type":"counter","key":"create:b"\}/)).toExist()
      assert.match(play.root.text(), /cursor: \{"type":"counter","key":"create:b"\}/, "j moved the cursor through the core's key table")
      yield* play.pressKey("escape")
      yield* play.expect(Locator.text(/▸ ActorList/)).toExist()
    })))
})
