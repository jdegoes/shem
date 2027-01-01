// Ticket 339, unit: the terminal's frame (OpenTuiPlay, FFI-free, on Node; the width given as the model's input).
// `Enter` pushes and `Esc` pops the stack, `-` goes to the previous view and back, `o` toggles the split at 140
// columns or more, and `Tab` walks the panels, the agent's pane included, while no field has the keys. The header's
// keys follow the focused panel, and there is one key line.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer, Stream } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { ink } from "../../../src/tui/theme.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { detail, row, worldLayer } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const world = {
  types: ["order"],
  rows: [row("order", "o-1", t(5), 3), row("order", "o-2", t(4), 1)],
  details: [detail("order", "o-1", { id: "o-1" }, 3), detail("order", "o-2", { id: "o-2" }, 1)],
  events: Stream.empty
}
const provided = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)

type Rooted = { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<any>; readonly text: () => string } }
/** The panels shown (the frame's boxes `panel-<name>` whose `visible` is on), in order. */
const shown = (play: Rooted) =>
  play.root.all(Locator.tag("box")).filter((n) => typeof n.props?.id === "string" && n.props.id.startsWith("panel-") && n.props.visible !== false)
    .map((n) => (n.props.id as string).slice("panel-".length))
/** The panel whose border is in focus's role: the one the keys go to. */
const focused = (play: Rooted) =>
  play.root.all(Locator.tag("box")).filter((n) => typeof n.props?.id === "string" && n.props.id.startsWith("panel-") && n.props.visible !== false)
    .filter((n) => JSON.stringify(n.props.borderColor) === JSON.stringify(ink("focus"))).map((n) => (n.props.id as string).slice("panel-".length))
const lines = (play: Rooted) => play.root.all(Locator.tag("text")).map(Locator.textOf)
/** The key rows: the lines naming quit (the frame has one). */
const keyRows = (play: Rooted) => lines(play).filter((l) => l.includes(`${copy.tui.quit[0]} ${copy.tui.quit[1]}`))
const crumb = (play: Rooted) => lines(play).find((l) => l.includes(" › ")) ?? ""

describe("the terminal's frame (#339)", () => {
  it.effect("Enter pushes and Esc pops the stack; - goes to the previous view and back; one key line throughout", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 100, height: 30 })
      yield* play.expect(Locator.text(/2 actors/)).toExist()
      assert.deepStrictEqual(shown(play), ["list"])
      assert.include(crumb(play), "Actors")
      yield* play.pressKey("return")
      yield* play.expect(Locator.text(/State after turn/)).toExist()
      assert.deepStrictEqual(shown(play), ["detail"], "below 140, the detail takes the body")
      assert.match(crumb(play), /order › o-1/)
      assert.strictEqual(keyRows(play).length, 1)
      assert.include(keyRows(play)[0]!, "1-8 tabs", "the header's keys are the detail's")
      yield* play.pressKey("escape")
      yield* play.expect(Locator.text(/2 actors/)).toExist()
      assert.deepStrictEqual(shown(play), ["list"])
      yield* play.pressKey("-")
      assert.match(crumb(play), /order › o-1/, "- goes back to the view shown before")
      yield* play.pressKey("-")
      assert.notMatch(crumb(play), /o-1/, "and - again returns")
      assert.strictEqual(keyRows(play).length, 1)
    })))

  it.effect("at 140 columns or more the list and the detail stand side by side; o toggles full width", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 160, height: 40 })
      yield* play.expect(Locator.text(/2 actors/)).toExist()
      yield* play.pressKey("return")
      yield* play.expect(Locator.text(/State after turn/)).toExist()
      assert.deepStrictEqual(shown(play), ["list", "detail"])
      assert.deepStrictEqual(focused(play), ["detail"], "the keys go to what Enter opened")
      yield* play.pressKey("o")
      assert.deepStrictEqual(shown(play), ["detail"], "o: the detail at full width")
      yield* play.pressKey("o")
      assert.deepStrictEqual(shown(play), ["list", "detail"], "o again: split")
    })))

  it.effect("Tab walks the panels shown, the agent's pane included; Esc closes the pane first", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "order", key: "o-1" })], width: 160, height: 40 })
      yield* play.expect(Locator.text(/State after turn/)).toExist()
      yield* play.pressKey("a")
      assert.deepStrictEqual(shown(play), ["list", "detail", "agent"])
      assert.deepStrictEqual(focused(play), ["agent"], "a opens the pane and gives it the keys")
      assert.include(keyRows(play)[0]!, "next panel")
      yield* play.pressKey("tab")
      assert.deepStrictEqual(focused(play), ["list"])
      assert.include(keyRows(play)[0]!, "j k move", "the header's keys are the list's")
      yield* play.pressKey("tab")
      assert.deepStrictEqual(focused(play), ["detail"])
      yield* play.pressKey("tab")
      assert.deepStrictEqual(focused(play), ["agent"])
      yield* play.pressKey("escape")
      assert.deepStrictEqual(shown(play), ["list", "detail"], "one Esc closes the pane, and nothing else")
      assert.deepStrictEqual(focused(play), ["detail"])
      yield* play.pressKey(":")
      yield* play.pressKey("tab")
      yield* play.expectIgnored()
      assert.deepStrictEqual(focused(play), ["detail"], "Tab does not walk while the command line has the keys")
    })))

  it.effect("the agent's pane is the bottom third below 140", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 100, height: 30 })
      yield* play.expect(Locator.text(/2 actors/)).toExist()
      yield* play.pressKey("a")
      const agent = play.root.all(Locator.tag("box")).find((n) => n.props?.id === "panel-agent")! as { readonly props: Record<string, unknown> }
      assert.deepStrictEqual([agent.props.width, agent.props.height], [100, Math.floor(26 / 3)])
      yield* play.expect(Locator.text(/not served here/)).toExist()
    })))
})
