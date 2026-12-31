// Ticket 345, unit (OpenTuiPlay, FFI-free, on Node): the terminal's Actors list over #200's list Logic and #199's
// query language, in the frame. `/` gives the query bar the keys, completion from the definitions (`Tab` takes the
// option picked), an error pointing at its token, `Space` marks with the bulk bar, `*` saying "load all to act" (#251),
// `d` on two marks of one type opening the comparison (and refused on two types), "add as column" from it, the hold
// behind "N new · show" while the cursor has moved (decision 757), and the saved views from the palette.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import * as TestOpenTuiEvents from "@effect/ui-opentui/testing/TestOpenTuiEvents"
import { Effect, Layer, Queue, Stream } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { type ConsoleModel, Screen, top } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import type { ShemEvent } from "../../../src/core/domain.ts"
import type { Key } from "../../../src/core/keys.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { detail, row, type World, worldLayer } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 31, 10, m)).toISOString()
/** The shop: three orders (o-1 newest) and a cart, each order's state differing in its total. */
const shop = (events: Stream.Stream<ShemEvent> = Stream.never): World => ({
  types: ["order", "cart"],
  rows: [row("order", "o-1", t(9), 3), row("order", "o-2", t(8), 1), row("order", "o-3", t(7), 2), row("cart", "c-1", t(6), 2)],
  details: [
    detail("order", "o-1", { id: "o-1", total: 10, sku: "tea" }, 3), detail("order", "o-2", { id: "o-2", total: 25, sku: "tea" }, 1),
    detail("order", "o-3", { id: "o-3", total: 5, sku: "pot" }, 2), detail("cart", "c-1", { lines: [] }, 2)
  ],
  events
})
const provided = (world: World) => <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(Layer.mergeAll(worldLayer(world), TestOpenTuiEvents.layer).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
const local = { name: "local", url: "http://127.0.0.1:1", types: ["order", "cart"], production: false }
const open = (width = 140, height = 40) => OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], connection: local, width, height })

const press = (play: any, key: Key): Effect.Effect<void, unknown> => {
  const n = tuiKeys[key]!
  return play.pressKey(n.key, n.shift === true ? { shift: true } : {})
}
const modelOf = (play: any) => play.root.model() as ConsoleModel
/** The list's lines as drawn (each carries its `actors-` id). */
const lines = (play: any): ReadonlyArray<string> =>
  play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("actors-")).map((n: any) => Locator.textOf(n))
const line = (play: any, id: string): string | undefined => {
  const n = play.root.all(Locator.tag("text")).find((x: any) => x.props?.id === `actors-${id}`)
  return n === undefined ? undefined : Locator.textOf(n)
}
const shown = (play: any) => lines(play).join("\n")
/** The rows drawn, by the actors' keys. */
const keysShown = (play: any) => lines(play).flatMap((l) => /\b([oc]-\d)\b/.exec(l)?.[1] ?? [])
/** The note on the frame's command line. */
const note = (play: any) => modelOf(play).note
/** Settles until the list has drawn `re`. */
const until = (play: any, re: RegExp, what: string) => Effect.gen(function*() {
  for (let i = 0; i < 100 && !re.test(shown(play)); i++) { yield* Effect.sleep("5 millis"); yield* TestHost.settle }
  assert.match(shown(play), re, what)
})
const loaded = (play: any) => until(play, /o-3/, "the rows loaded")
/** `Enter` in the query bar: its field's `enter` (the input's own event, as OpenTUI sends it on Return). */
const submit = (play: any) => play.fire(Locator.tag("input"), "enter", {}) as Effect.Effect<void, unknown>
const querying = (play: any) => play.root.all(Locator.tag("input")).some((n: any) => n.props?.id === "actors-query-field")

describe("the terminal's Actors list (#345)", () => {
  it.live("/ gives the query bar the keys; completion from the definitions, Tab takes it; the query runs over the loaded page", () =>
    provided(shop())(Effect.gen(function*() {
      const play = yield* open()
      yield* loaded(play)
      yield* press(play, "/")
      assert.isTrue(querying(play), "the query bar's field")
      yield* play.type("type:or")
      assert.match(shown(play), /▸ type:order/, "completion offers order")
      assert.include(shown(play), copy.tui.actors.query.map(([k, l]) => `${k} ${l}`).join("   "), "the bar's keys")
      yield* play.pressKey("tab")
      yield* TestHost.settle
      assert.strictEqual(top(modelOf(play))._tag, "Actors")
      assert.deepStrictEqual(keysShown(play).sort(), ["o-1", "o-2", "o-3"], "the orders, not the cart")
      yield* submit(play)
      assert.isFalse(querying(play), "the keys back to the list")
      assert.match(line(play, "query") ?? "", new RegExp(`/ type:order\\s+${copy.query.count(3)}`))
      assert.include(shown(play), copy.query.pageAll(4), "where it ran: the loaded page, every actor")
      // (the address carries the view, as a link and a saved view do)
      assert.deepStrictEqual(modelOf(play).stack[0], Screen.Actors({ view: { q: "type:order" } }))
    })), 30_000)

  it.live("an error points at its token: the caret under it, the column and what was expected", () =>
    provided(shop())(Effect.gen(function*() {
      const play = yield* open()
      yield* loaded(play)
      yield* press(play, "/")
      const text = "type:order turn>>4"
      yield* play.type(text)
      const error = line(play, "query-error") ?? ""
      assert.match(error, /\^/, "a caret")
      assert.match(error, /column \d+: /)
      const at = error.indexOf("^") - copy.tui.actors.prompt.length
      assert.strictEqual(text.slice(at - 5, at + 1).includes(">"), true, `the caret under the token: ${error}`)
      assert.isAtLeast(at, text.indexOf("turn"), `the caret under turn's term, not before it: ${error}`)
      assert.include(line(play, "query-count") ?? "", copy.query.lastValid, "beside the field: the query before the error runs")
    })), 30_000)

  it.live("Space marks rows (the gutter and the bulk bar); * says load all to act until the provider runs the query", () =>
    provided(shop())(Effect.gen(function*() {
      const play = yield* open()
      yield* loaded(play)
      yield* press(play, "space")
      yield* press(play, "j")
      yield* press(play, "space")
      const marked = lines(play).filter((l) => l.startsWith("▌"))
      assert.strictEqual(marked.length, 2, `two rows marked:\n${shown(play)}`)
      assert.match(line(play, "bulk") ?? "", new RegExp(`^\\s*${copy.list.bulk.marked(2)}\\s+r retry`))
      assert.include(line(play, "bulk-all") ?? "", copy.list.loadAllToAct.slice(0, 30))
      yield* press(play, "*")
      assert.include(line(play, "status") ?? "", copy.list.loadAllToAct.slice(0, 30))
      // (a write key acts on the marked rows, told to the frame: Invoke on two, which Shem lists no method of yet)
      yield* press(play, "c")
      assert.strictEqual(note(play), copy.writes.noMethodsOn(2), "the frame's rule, for the two marked rows")
    })), 30_000)

  it.live("d on two marks of one type opens the comparison; on two types it says why not", () =>
    provided(shop())(Effect.gen(function*() {
      const play = yield* open()
      yield* loaded(play)
      // (o-1 and o-2, then the cart: the rows are by last activity)
      yield* press(play, "space")
      yield* press(play, "j")
      yield* press(play, "space")
      yield* press(play, "d")
      assert.deepStrictEqual(top(modelOf(play)), Screen.Actor({ type: "order", key: "o-1", compare: "o-2" }))
      yield* press(play, "escape")
      yield* TestHost.settle
      assert.strictEqual(top(modelOf(play))._tag, "Actors")
      // (o-2 unmarked, the cart marked: two types)
      yield* press(play, "space")
      for (let i = 0; i < 3; i++) yield* press(play, "j")
      yield* press(play, "space")
      yield* press(play, "d")
      assert.strictEqual(top(modelOf(play))._tag, "Actors")
      assert.include(line(play, "status") ?? "", copy.list.compareOneType)
    })), 30_000)

  it.live("the comparison marks the differing paths; Enter on one adds it to the list as a column", () =>
    provided(shop())(Effect.gen(function*() {
      const play = yield* open()
      yield* loaded(play)
      yield* press(play, "space")
      yield* press(play, "j")
      yield* press(play, "space")
      yield* press(play, "d")
      const paths = () => play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("compare-path-")).map((n: any) => Locator.textOf(n))
      for (let i = 0; i < 100 && paths().length === 0; i++) { yield* Effect.sleep("5 millis"); yield* TestHost.settle }
      const drawn = paths()
      assert.match(drawn.find((l) => /\bid\b/.test(l)) ?? "", new RegExp(`${copy.compare.mark}\\s*id`), `id differs:\n${drawn.join("\n")}`)
      assert.notMatch(drawn.find((l) => /\bsku\b/.test(l)) ?? "", new RegExp(copy.compare.mark), "sku is the same on both")
      // (the cursor to total, the second differing path, and add it)
      for (let i = 0; i < 9 && !/^▸.*total/.test(paths().find((l) => l.startsWith("▸")) ?? ""); i++) yield* press(play, "j")
      yield* play.pressKey("return")
      yield* TestHost.settle
      assert.strictEqual(top(modelOf(play))._tag, "Actors", "back on the list")
      assert.deepStrictEqual(modelOf(play).stack[0], Screen.Actors({ view: { cols: ["state.total"] } }))
      assert.strictEqual(note(play), copy.tui.compare.added("state.total"))
      for (let i = 0; i < 100 && !/state\.total/.test(line(play, "heads") ?? ""); i++) { yield* Effect.sleep("5 millis"); yield* TestHost.settle }
      assert.match(line(play, "heads") ?? "", /state\.total/, "the column in the list")
    })), 30_000)

  it.live("an actor created while the cursor has moved waits behind N new · show; n shows it and the cursor holds", () =>
    Effect.gen(function*() {
      const queue = yield* Queue.unbounded<ShemEvent>()
      return yield* provided(shop(Stream.fromQueue(queue)))(Effect.gen(function*() {
        const play = yield* open()
        yield* loaded(play)
        yield* press(play, "j")
        const before = lines(play).find((l) => l.includes("▸"))
        yield* Queue.offer(queue, { at: t(10), actor: "order", key: "o-9", wire: "init" })
        yield* until(play, /1 new · show/, "the new row waits")
        assert.notInclude(keysShown(play), "o-9", "not shown yet")
        assert.strictEqual(lines(play).find((l) => l.includes("▸")), before, "the cursor holds on its row")
        yield* press(play, "n")
        yield* TestHost.settle
        assert.include(keysShown(play), "o-9")
        assert.match(lines(play).find((l) => l.includes("▸")) ?? "", /o-2/, "still on o-2")
      }))
    }), 30_000)

  it.live("saved views from the palette: :save keeps the list's view, :views names them, a name opens it as its link", () =>
    provided(shop())(Effect.gen(function*() {
      const play = yield* open()
      yield* loaded(play)
      yield* press(play, "/")
      yield* play.type("type:order")
      yield* submit(play)
      const palette = (text: string) => Effect.gen(function*() {
        yield* press(play, ":")
        yield* play.type(text)
        yield* play.fire(Locator.tag("input"), "enter", {})
        for (let i = 0; i < 20; i++) { yield* Effect.sleep("5 millis"); yield* TestHost.settle }
      })
      yield* palette("save orders")
      // (the note gives the view's link as the command that opens it: the route's own, src/core/routes.ts)
      assert.strictEqual(note(play), copy.tui.views.saved("orders", linkOf({ connection: "local", screen: Screen.Actors({ view: { q: "type:order" } }) })))
      yield* palette("views")
      assert.strictEqual(note(play), copy.tui.views.listed(["orders"]))
      yield* palette("save ")
      assert.strictEqual(note(play), copy.views.noName)
      // (another view, then the saved one by its name)
      yield* press(play, "/")
      yield* play.type(" key:o-3")
      yield* submit(play)
      yield* palette("orders")
      assert.deepStrictEqual(modelOf(play).stack[0], Screen.Actors({ view: { q: "type:order" } }))
      yield* until(play, /o-1/, "the view's rows")
    })), 30_000)
})
