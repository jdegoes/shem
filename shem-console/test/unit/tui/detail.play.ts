// Ticket 347, unit: the terminal's actor detail (OpenTuiPlay, FFI-free, on Node), over the core's `actorScreenOf`
// as the web draws it. `1` to `8` select the guide's tabs and `9` Events, the strip showing the one selected and the
// frame's link naming it; a tab the terminal does not draw yet says which ticket brings it. The write keys open
// their dialogs, or say why not, from every tab, and the header names them, `x` among them (no tab the terminal
// draws owns a key yet). Below 120 columns the header folds the provider and the open receipts behind `⋯` and the
// keys into More (judged by the detail's own columns, as the web judges its pane's room). On Golem it asks before it inspects, and Enter opens. An actor with a late timer opens at Timers.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer, Stream } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen, type ConsoleModel, top } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { TERMINAL_LATER } from "../../../src/core/actor-screen.ts"
import { GUIDE_TABS } from "../../../src/core/trouble.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { detail, row, worldLayer } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const late = new Date(Date.now() - 10 * 60_000).toISOString()
const world = {
  types: ["order"],
  rows: [row("order", "o-1", t(5), 3), row("order", "o-2", t(4), 2)],
  details: [
    detail("order", "o-1", { id: "o-1" }, 3),
    { ...detail("order", "o-2", { id: "o-2" }, 2), timers: [{ at: late, wire: "invoke", method: "remind", timer: "t-late" }] }
  ],
  events: Stream.empty
}
const provided = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
const local = (provider?: string) => ({ name: "local", url: "http://127.0.0.1:1", types: ["order"], production: false, ...(provider === undefined ? {} : { provider }) })

type Play = any
const lines = (play: Play): ReadonlyArray<string> => play.root.all(Locator.tag("text")).map(Locator.textOf)
/** The detail's lines: its header (the title and a turn), the tab strip (a tab in brackets), the band. */
const LINES = { head: (l: string) => /^turn \d/.test(l), title: (l: string) => / order o-\d/.test(` ${l}`) && l.includes(copy.actor.asInspected), tabs: (l: string) => /\[\d [A-Z]/.test(l), band: (l: string) => /was due at/.test(l) }
const line = (play: Play, which: keyof typeof LINES): string => lines(play).find(LINES[which]) ?? ""
const modelOf = (play: Play) => play.root.model() as ConsoleModel
/** The strip's text holding the `i`th tab shown, its label whole in brackets (ticket 528). */
const whole = (i: number, tab: (typeof GUIDE_TABS)[number]) => new RegExp(`\\[${i + 1} ${copy.tabs[tab]}\\]`)
const open = (key: string, width = 100, provider?: string) =>
  OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "order", key })], width, height: 30, connection: local(provider) as never })

describe("the terminal's actor detail (#347)", () => {
  it.effect("1 to 8 select the guide's tabs and 9 Events; the strip and the link follow; each tab not drawn yet names its ticket", () =>
    provided(Effect.gen(function*() {
      const play = yield* open("o-1")
      yield* play.expect(Locator.text(/State after turn 3/)).toExist()
      assert.include(line(play, "tabs"), "[1 State]")
      for (const [i, tab] of GUIDE_TABS.entries()) {
        yield* play.pressKey(String(i + 1))
        // (the shown tab's label whole at any width it fits, never cut mid-word: tabStrip, ticket 528)
        yield* play.expect(Locator.text(whole(i, tab))).toExist()
        const screen = top(modelOf(play))
        assert.strictEqual(screen._tag === "Actor" && (screen.at ?? screen.tab ?? "state"), tab, `${tab}: the link names it`)
        const later = TERMINAL_LATER[tab]
        if (later !== undefined) assert.isTrue(lines(play).some((l) => l.includes(copy.actor.body.terminalLater(copy.tabs[tab], later).slice(0, 40))), `${tab}: it names ticket ${later}`)
      }
      yield* play.pressKey("2")
      assert.isTrue(lines(play).some((l) => l.includes(copy.actor.body.history.slice(0, 30))), "History says why it is not served, as the web does")
    })))

  it.effect("the write keys open their dialogs, or say why not, from every tab; the header names them, x among them", () =>
    provided(Effect.gen(function*() {
      const play = yield* open("o-1", 130)
      yield* play.expect(Locator.text(/State after turn 3/)).toExist()
      for (const [i, tab] of GUIDE_TABS.entries()) {
        yield* play.pressKey(String(i + 1))
        yield* play.expect(Locator.text(whole(i, tab))).toExist()
        assert.match(lines(play).join("\n"), /c invoke .* x cancel/, `${tab}: the header's keys`)
        for (const k of ["r", "b", "x"]) {
          yield* play.pressKey(k)
          const m = modelOf(play)
          assert.isTrue(m.dialog !== null || (m.invoke ?? null) !== null || m.note !== null, `${tab}: ${k} opened its dialog or said why not`)
          if (m.dialog !== null) yield* play.pressKey("escape")
          assert.strictEqual(top(modelOf(play))._tag, "Actor", `${tab}: ${k} left the detail shown`)
        }
      }
    })))

  it.effect("below 120 columns the header folds: turn, mode and version kept, the rest behind ⋯, the keys into More", () =>
    provided(Effect.gen(function*() {
      const wide = yield* open("o-1", 130)
      yield* wide.expect(Locator.text(/State after turn 3/)).toExist()
      assert.include(line(wide, "head"), copy.actor.providerUnknown)
      assert.match(lines(wide).join("\n"), /c invoke .* x cancel/)
      const narrow = yield* open("o-1", 100)
      yield* narrow.expect(Locator.text(/State after turn 3/)).toExist()
      const head = line(narrow, "head")
      assert.include(head, "turn 3")
      assert.include(head, "⋯ 2")
      assert.include(head, copy.actor.more)
      assert.notInclude(head, "c invoke")
      assert.notInclude(head, copy.actor.providerUnknown)
    })))

  it.effect("on Golem it asks before it inspects, and Enter opens", () =>
    provided(Effect.gen(function*() {
      const play = yield* open("o-1", 100, "golem")
      yield* play.expect(Locator.text(new RegExp(copy.actor.ask.head))).toExist()
      assert.isFalse(lines(play).some((l) => l.includes("State after turn")), "nothing inspected yet")
      yield* play.pressKey("return")
      yield* play.expect(Locator.text(/State after turn 3/)).toExist()
    })))

  it.effect("an actor with a late timer opens at Timers, its count in the strip, the band naming it", () =>
    provided(Effect.gen(function*() {
      const play = yield* open("o-2", 100)
      yield* play.expect(Locator.text(/\[5 Timers? 1\]/)).toExist()
      assert.match(line(play, "band"), /remind/)
      assert.include(lines(play).join("\n"), copy.actor.body.terminalLater(copy.tabs.timers, 351).slice(0, 40))
    })))
})
