// Ticket 337, unit: the terminal's views fed hostile values (OpenTuiPlay, FFI-free, on Node). The list, an actor's
// State tab, its Events tab and the tail, the breadcrumb and the header's connection all draw the escaped form, and
// no drawn text holds a raw control, escape, C1 or bidi character. `y` on an actor copies only the command it
// prints, escaped, never raw bytes from the data.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import * as TestOpenTuiEvents from "@effect/ui-opentui/testing/TestOpenTuiEvents"
import { Effect, Layer, Stream } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { escapeUntrusted, unsafe } from "../../../src/core/untrusted.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { TuiGallery } from "../../../src/tui/gallery.ts"
import { detail, event, row, worldLayer } from "../harness.ts"

const HOSTILE = "o-1\x1b]0;pwned\x07\x1b[2J\u009b31m\u202eexe\u202c\x1b]8;;https://evil.example\x1b\\x\x1b]52;c;eA==\x07"
const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const world = {
  types: ["order"],
  rows: [row("order", HOSTILE, t(5), 3), row("order", "o-2", t(4), 1)],
  details: [detail("order", HOSTILE, { id: HOSTILE, note: "line one\nline\ttwo\x1b[8mhidden", list: [HOSTILE] }, 3), detail("order", "o-2", { id: "o-2" }, 1)],
  events: Stream.make(event(1, { actor: "order", key: HOSTILE, method: `pay${HOSTILE}`, wire: "end", end: "error" }))
}
const provided = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(Layer.mergeAll(worldLayer(world), TestOpenTuiEvents.layer).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)

/** Every text the tree draws, each text and span element's own. */
const drawn = (play: { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<any> } }) =>
  [...play.root.all(Locator.tag("text")), ...play.root.all(Locator.tag("span"))].map((n) => Locator.textOf(n))
const noneRaw = (play: Parameters<typeof drawn>[0], where: string) => {
  const bad = drawn(play).filter(unsafe)
  assert.deepStrictEqual(bad.map((b) => JSON.stringify(b)), [], `${where}: raw controls drawn`)
}

describe("untrusted text in the terminal's views (#337)", () => {
  it.effect("the list, the State tab, the Events tab and the tail draw the escaped form, never the raw one", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, {
        start: [Screen.Actors({})], width: 140, height: 40,
        connection: { name: `prod\x1b]0;x\x07\u202e`, url: "http://127.0.0.1:1", types: ["order"], production: true }
      })
      yield* play.expect(Locator.text(/o-1\\x1b\]0;pwned\\x07/)).toExist()
      noneRaw(play, "the list")
      yield* play.pressKey("return")
      yield* play.expect(Locator.text(/\\u009b31m\\u202eexe\\u202c/)).toExist()
      yield* play.expect(Locator.text(/prod\\x1b\]0;x\\x07\\u202e/)).toExist()
      noneRaw(play, "the State tab")
      yield* play.pressKey("2")
      noneRaw(play, "the Events tab")
      yield* play.pressKey("escape")
      yield* play.pressKey(":")
      yield* play.type("events")
      yield* play.fire(Locator.tag("input"), "enter", {})
      yield* play.expect(Locator.text(/pay/)).toExist()
      noneRaw(play, "the tail")
    })))

  it.effect("y copies the command the State tab prints, escaped: no raw byte of the data reaches the clipboard", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "order", key: HOSTILE, tab: "state" })], width: 140, height: 40 })
      yield* play.expect(Locator.text(/State after turn|turn 3/)).toExist()
      yield* play.pressKey("y")
      const host = yield* TestOpenTuiEvents.TestOpenTuiHost
      const copied = [...host.clipboard.values()]
      assert.strictEqual(copied.length, 1, host.actions.map((a) => a._tag).join(", "))
      assert.isFalse(unsafe(copied[0]!), JSON.stringify(copied[0]))
      assert.include(copied[0]!, escapeUntrusted(HOSTILE).slice(0, 12))
      assert.match(copied[0]!, /^shem inspect order '/)
    })))

  it.effect("the gallery draws its live rows escaped too", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiGallery, { width: 100, height: 30, connection: "local" })
      yield* play.expect(Locator.text(/Status chips/)).toExist()
      for (let p = 0; p < 3; p++) { noneRaw(play, `gallery page ${p + 1}`); yield* play.pressKey("]") }
      noneRaw(play, "the gallery's dialog")
    })))
})
