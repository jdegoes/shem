// Ticket 344, unit (OpenTuiPlay, FFI-free, on Node): the terminal's Overview over #198's Logic, in the frame. The
// focus order over its stops (each type, each recent defect, Restart), `Enter` on each, the write keys on a recent
// defect, and each card's loading, empty, failed and unsupported state, the other cards staying. A check card's query
// line joins the stops with the checks engine (#277): until then the checks card says it is not served.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import * as TestOpenTuiEvents from "@effect/ui-opentui/testing/TestOpenTuiEvents"
import { Effect, Layer, Stream } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { type ConsoleModel, Screen, top } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import type { ShemEvent } from "../../../src/core/domain.ts"
import type { Key } from "../../../src/core/keys.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { type Call, row, type World, worldLayer } from "../harness.ts"
import type { Outcome } from "../generators.ts"

const O = copy.overview
const t = (m: number) => new Date(Date.UTC(2026, 11, 31, 10, m)).toISOString()
const ev = (wire: ShemEvent["wire"], key: string, more: Partial<ShemEvent> = {}): ShemEvent => ({ at: t(9), actor: "order", key, wire, ...more })
/** Two defects on the stream: o-1's pay, then o-2's (newest first in the card). */
const defects = Stream.make(
  ev("invoke", "o-1", { method: "pay" }), ev("end", "o-1", { end: "defect" }),
  ev("invoke", "o-2", { method: "pay" }), ev("end", "o-2", { end: "defect" }))
const shop: World = {
  types: ["order", "cart"],
  rows: [row("order", "o-1", t(5), 3), row("order", "o-2", t(4), 1), row("cart", "c-1", t(3), 2)],
  events: Stream.concat(defects, Stream.never)
}
const provided = (world: World) => <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(Layer.mergeAll(worldLayer(world), TestOpenTuiEvents.layer).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
const local = { name: "local", url: "http://127.0.0.1:1", types: ["order", "cart"], production: false }
const open = (over: { readonly url?: string; readonly width?: number; readonly height?: number } = {}) =>
  OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Overview()], connection: { ...local, url: over.url ?? local.url }, width: over.width ?? 80, height: over.height ?? 24 })

const press = (play: any, key: Key): Effect.Effect<void, unknown> => {
  const n = tuiKeys[key]!
  return play.pressKey(n.key, n.shift === true ? { shift: true } : {})
}
const modelOf = (play: any) => play.root.model() as ConsoleModel
/** Overview's lines as drawn (each carries its `overview-` id), and the one with the focus. */
const lines = (play: any): ReadonlyArray<string> =>
  play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("overview-")).map((n: any) => Locator.textOf(n))
const focused = (play: any) => lines(play).filter((l) => l.startsWith("▸ "))
const shown = (play: any) => lines(play).join("\n")
/** What the view says, its wrapped notes read as one: runs of spaces and line breaks as one space. */
const said = (play: any) => shown(play).replace(/\s+/g, " ")
/** j until the focus is on a line matching `re` (at most `n` presses). */
const stepTo = (play: any, re: RegExp, n = 12) => Effect.gen(function*() {
  for (let i = 0; i < n && !re.test(focused(play)[0] ?? ""); i++) yield* press(play, "j")
  assert.match(focused(play)[0] ?? "", re)
})
/** The defects heard: the card lists both. */
const heard = (play: any) => Effect.gen(function*() {
  for (let i = 0; i < 50 && !/o-1/.test(shown(play)); i++) { yield* Effect.sleep("10 millis"); yield* TestHost.settle }
  assert.match(shown(play), /o-2.*pay/s)
})

describe("the terminal's Overview (#344)", () => {
  it.live("its stops in order: each type, each recent defect, Restart; j and k walk them, one focused at a time", () =>
    provided(shop)(Effect.gen(function*() {
      const play = yield* open({ height: 40 })
      yield* heard(play)
      const order: Array<string> = []
      for (let i = 0; i < 6; i++) {
        assert.strictEqual(focused(play).length, 1, "one stop has the focus")
        order.push(focused(play)[0]!)
        yield* press(play, "j")
      }
      assert.match(order[0]!, /order\s+2/)
      assert.match(order[1]!, /cart\s+1/)
      assert.match(order[2]!, /order o-2\s+pay/, "the newest defect first")
      assert.match(order[3]!, /order o-1\s+pay/)
      assert.match(order[4]!, new RegExp(copy.tui.overview.restartKey))
      assert.strictEqual(order[5], order[4], "j stops at the last")
      yield* press(play, "k")
      assert.match(focused(play)[0]!, /o-1/)
      for (let i = 0; i < 9; i++) yield* press(play, "k")
      assert.match(focused(play)[0]!, /order\s+2/, "k stops at the first")
    })))

  it.live("Enter on each: a type opens its list, a defect its actor, and Restart asks, j cancelling it", () =>
    provided(shop)(Effect.gen(function*() {
      const play = yield* open({ height: 40 })
      yield* heard(play)
      yield* stepTo(play, /cart/)
      yield* press(play, "enter")
      assert.deepStrictEqual(top(modelOf(play)), Screen.ActorsOfType({ type: "cart" }))
      // (a view named replaces the stack, as the sidebar's does: `-` returns to the one before)
      yield* press(play, "-")
      assert.strictEqual(top(modelOf(play))._tag, "Overview")
      yield* heard(play)
      yield* stepTo(play, /o-1/)
      yield* press(play, "enter")
      assert.deepStrictEqual(top(modelOf(play)), Screen.Actor({ type: "order", key: "o-1" }), "the defect focused, not the first")
      yield* press(play, "escape")
      yield* stepTo(play, new RegExp(copy.tui.overview.restartKey))
      yield* press(play, "enter")
      assert.include(said(play), O.restart.confirm("local"))
      assert.match(focused(play)[0]!, new RegExp(copy.tui.overview.restartConfirmKey))
      yield* press(play, "k")
      assert.notInclude(said(play), O.restart.confirm("local"), "moving away cancels the question")
      assert.include(said(play), O.restart.offer)
    })))

  it.live("the write keys act on the focused defect, as on a list's row, and the command line says why nothing opens", () =>
    provided(shop)(Effect.gen(function*() {
      const play = yield* open({ height: 40 })
      yield* heard(play)
      yield* stepTo(play, /o-1/)
      yield* press(play, "c")
      assert.strictEqual(modelOf(play).note, copy.writes.noMethodsOn(1))
      assert.isNull(modelOf(play).dialog)
      yield* press(play, "r")
      assert.strictEqual(modelOf(play).note, copy.writes.unserved(copy.writes.labels.retry))
      yield* press(play, "x")
      assert.strictEqual(modelOf(play).note, copy.writes.noCall)
      // (on a type's row no defect has the focus: an invoke names no actor)
      for (let i = 0; i < 9; i++) yield* press(play, "k")
      yield* press(play, "c")
      assert.strictEqual(modelOf(play).note, copy.writes.noActor)
      assert.isNull(modelOf(play).dialog)
    })))

  const states: ReadonlyArray<readonly [string, Outcome | "empty", RegExp]> = [
    ["loading", "slow", new RegExp(O.types.loading)],
    ["empty", "empty", /No actors yet\. Call one: shem call order/],
    ["failed", "unreachable", /The actors could not be counted/],
    ["unsupported", "unsupported", /This provider does not list its actors here: this provider does not serve it/]
  ]
  for (const [name, outcome, says] of states) {
    it.live(`the By type card ${name}: it says so, its rows stay stops, and the other cards stay`, () =>
      provided({
        ...shop, events: Stream.never, slowMs: 60_000,
        ...(outcome === "empty" ? { rows: [] } : { outcome: (c: Call) => (c.op === "actors" ? outcome : "success") })
      })(Effect.gen(function*() {
        const play = yield* open({ height: 40 })
        yield* TestHost.settle
        const text = shown(play)
        assert.match(said(play), says)
        for (const note of [O.status.notServed, O.checks.notServed, O.version.notServed, O.defects.none]) assert.include(said(play), note, `${name}: ${note}`)
        assert.match(focused(play)[0]!, /order\s+(…|—|0)/, "the first type is the first stop")
        if (name !== "empty") assert.match(text, new RegExp(`${copy.none} actors on local`), "the headline counts nothing it does not know")
      })), 30_000)
  }

  it.live("Golem past 10 000 agents says the provider's answer; off loopback no Restart is offered", () =>
    provided({ ...shop, events: Stream.never, outcome: (c: Call) => (c.op === "actors" ? "unsupported" : "success") })(Effect.gen(function*() {
      const play = yield* open({ url: "https://shop.example", height: 40 })
      yield* TestHost.settle
      assert.notInclude(shown(play), O.restart.title)
      for (let i = 0; i < 5; i++) yield* press(play, "j")
      assert.match(focused(play)[0]!, /cart/, "the types are the only stops")
    })))

  it.live("at 80×24 the view scrolls to keep the focused stop shown", () =>
    provided(shop)(Effect.gen(function*() {
      const play = yield* open()
      // (the defects' lines are below the fold here: j until Restart, the last stop, once both are heard)
      const restart = new RegExp(copy.tui.overview.restartKey)
      for (let i = 0; i < 100; i++) {
        if (restart.test(focused(play)[0] ?? "") && /o-1/.test(shown(play))) break
        yield* press(play, "j")
        yield* Effect.sleep("10 millis")
        yield* TestHost.settle
      }
      assert.match(focused(play)[0] ?? "", restart)
      assert.strictEqual(focused(play).length, 1, "the last stop is drawn")
      assert.notInclude(shown(play), "actors on local", "the headline scrolled away")
      for (let i = 0; i < 9; i++) yield* press(play, "k")
      assert.include(shown(play), "actors on local", "and back")
    })))
})
