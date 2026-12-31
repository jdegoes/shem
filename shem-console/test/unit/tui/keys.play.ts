// Ticket 340, unit (OpenTuiPlay, FFI-free, on Node): the terminal's keys on the views they name, the Esc order one
// step at a time, the focus trap of an open dialog, a printable key typed into a field never acting, the focus given
// with `OpenTuiCommand.focus` on each move, and Settings' remap (a key remapped acts and the old one does not; a key
// turned off does nothing), given as data (the remap's model is #190's, Settings' screen #375's).
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import * as TestOpenTuiEvents from "@effect/ui-opentui/testing/TestOpenTuiEvents"
import { Effect, Layer, Stream } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { type ConsoleModel, reduce, Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { chromeKeys, frameKeys, type Key, listKeys, tailKeys, writeKeys } from "../../../src/core/keys.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { detail, row, worldLayer } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const writes: Array<string> = []
// (cart has no actors: on its list `c` with no row is New actor, ticket 200; on order's a row has the write keys)
const world = {
  types: ["order", "cart"],
  rows: [row("order", "o-1", t(5), 3), row("order", "o-2", t(4), 1), row("order", "o-3", t(3), 2)],
  details: [detail("order", "o-1", { id: "o-1" }, 3), detail("order", "o-2", { id: "o-2" }, 1), detail("order", "o-3", { id: "o-3" }, 2)],
  events: Stream.empty,
  writes
}
const provided = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(Layer.mergeAll(worldLayer(world), TestOpenTuiEvents.layer).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
const local = (over: { readonly writes?: boolean; readonly production?: boolean } = {}) =>
  ({ name: "local", url: "http://127.0.0.1:1", types: ["order", "cart"], production: over.production ?? false, ...(over.writes === false ? { writes: false } : {}) })

/** OpenTUI's name for a core key, and its Shift. */
const press = (play: any, key: Key): Effect.Effect<void, unknown> => {
  const name = tuiKeys[key]!
  return play.pressKey(name.key, { ...(name.shift === true ? { shift: true } : {}), ...(name.ctrl === true ? { ctrl: true } : {}) })
}
const modelOf = (play: any) => play.root.model() as ConsoleModel & { readonly shown: string; readonly typed: string }
/** The frame's own fields, as the core's reducer keeps them. */
const core = (m: ConsoleModel) => {
  const { shown: _s, typed: _t, ...rest } = m as ConsoleModel & { shown?: string; typed?: string }
  return rest
}
const focuses = (host: TestOpenTuiEvents.TestOpenTuiHost) => host.actions.filter((a) => a._tag === "Focus").length
const dialogShown = (play: any) => play.root.all(Locator.tag("box")).some((n: any) => n.props?.id === "dialog")
const EMPTY = Locator.text(/No live actors yet/)

describe("the terminal's keys (#340)", () => {
  it.effect("every frame, chrome and write row acts on the frame as the core's reducer says", () =>
    provided(Effect.gen(function*() {
      const rows = [...frameKeys.filter((r) => r.key !== "escape" && r.key !== ":" && r.key !== "ctrlK"), ...chromeKeys.filter((r) => r.key !== "sidebar"), ...writeKeys]
      for (const r of rows) {
        yield* Effect.scoped(Effect.gen(function*() {
          const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "order", key: "o-1" })], width: 160, height: 40, connection: local({ writes: false }) })
          yield* play.expect(Locator.text(/State after turn/)).toExist()
          const before = modelOf(play)
          yield* press(play, r.key)
          assert.deepStrictEqual(core(modelOf(play)), core(reduce(before, r.message as never)), r.key)
        }))
      }
    })))

  it.effect("the list's and the tail's rows act on their views; : and Ctrl-K open the palette", () =>
    provided(Effect.gen(function*() {
      for (const r of listKeys) {
        yield* Effect.scoped(Effect.gen(function*() {
          const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "order" })], width: 120, height: 30 })
          yield* play.expect(Locator.text(/3 actors/)).toExist()
          yield* press(play, r.key)
        }))
      }
      for (const r of tailKeys) {
        yield* Effect.scoped(Effect.gen(function*() {
          const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Events()], width: 120, height: 30 })
          yield* press(play, r.key)
        }))
      }
      for (const key of [":", "ctrlK"] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 120, height: 30 })
          yield* press(play, key)
          assert.strictEqual(modelOf(play).palette, "", key)
        }))
      }
    })))

  it.effect("each Esc undoes one thing: the dialog, then the agent's pane, then the view", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "cart" }), Screen.Actor({ type: "order", key: "o-1" })], width: 160, height: 40, connection: local() })
      yield* play.expect(Locator.text(/State after turn/)).toExist()
      yield* press(play, "a")
      yield* press(play, "escape")
      assert.isFalse(modelOf(play).agent)
      assert.strictEqual(modelOf(play).stack.length, 2, "the pane, not the view")
      yield* press(play, "a")
      yield* press(play, "escape")
      yield* press(play, "escape")
      assert.strictEqual(modelOf(play).stack.length, 1, "then the view")
      yield* press(play, "c")
      assert.isTrue(dialogShown(play))
      yield* press(play, "escape")
      assert.isFalse(dialogShown(play))
      assert.strictEqual(modelOf(play).stack.length, 1, "the dialog, not the view")
    })))

  it.effect("keys outside an open dialog do nothing; Enter runs it, and only then does the write leave", () =>
    provided(Effect.gen(function*() {
      writes.length = 0
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "cart" })], width: 120, height: 30, connection: local() })
      yield* play.expect(EMPTY).toExist()
      yield* press(play, "c")
      yield* play.expect(Locator.text(/shem create cart/)).toExist()
      const open = core(modelOf(play))
      for (const key of ["a", "o", "-", "r", "j", ":", "q", "tab", "y", "c"] as const) {
        yield* press(play, key)
        yield* play.expectIgnored()
      }
      assert.deepStrictEqual(core(modelOf(play)), open, "nothing outside the dialog acted")
      assert.deepStrictEqual(writes, [], "no write before the dialog's second step")
      yield* press(play, "enter")
      yield* play.expect(Locator.text(/the unit world takes no writes/)).toExist()
      assert.deepStrictEqual(writes, ["create cart"], "one write, at the second step")
      assert.isFalse(dialogShown(play))
    })))

  it.effect("on production the word is typed into the field: a printable key there never acts, and Enter sends only once it matches", () =>
    provided(Effect.gen(function*() {
      writes.length = 0
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "cart" })], width: 120, height: 30, connection: local({ production: true }) })
      yield* play.expect(EMPTY).toExist()
      yield* press(play, "c")
      const word = modelOf(play).dialog!.confirm!.word
      yield* play.type("rx")
      assert.isNotNull(modelOf(play).dialog, "r and x typed into the field, not written")
      yield* play.fire(Locator.tag("input"), "enter", {})
      assert.deepStrictEqual(writes, [], "a word that does not match sends nothing")
      yield* play.fire(Locator.tag("input"), "input", { value: word })
      yield* play.fire(Locator.tag("input"), "enter", {})
      yield* play.expect(Locator.text(/the unit world takes no writes/)).toExist()
      assert.deepStrictEqual(writes, ["create cart"])
    })))

  it.effect("on a list the write keys act on its focused row (ticket 200): an invoke there is a method, not New actor", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "order" })], width: 120, height: 30, connection: local() })
      yield* play.expect(Locator.text(/3 actors/)).toExist()
      yield* press(play, "c")
      assert.isFalse(dialogShown(play))
      assert.strictEqual(modelOf(play).note, copy.writes.noMethodsOn(1))
      yield* press(play, "r")
      assert.strictEqual(modelOf(play).note, copy.writes.unserved(copy.writes.labels.retry))
    })))

  it.effect("a printable key in the palette's field never acts", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "order" })], width: 120, height: 30, connection: local() })
      yield* play.expect(Locator.text(/3 actors/)).toExist()
      yield* press(play, ":")
      yield* play.type("caq")
      assert.isNull(modelOf(play).dialog, "c typed, no dialog")
      assert.isFalse(modelOf(play).agent, "a typed, no pane")
      assert.strictEqual(modelOf(play).palette, "caq")
    })))

  it.effect("OpenTuiCommand.focus is dispatched on each focus move", () =>
    provided(Effect.gen(function*() {
      const host = yield* TestOpenTuiEvents.TestOpenTuiHost
      // (order's list for the panels; cart's, with no row, for New actor's dialog)
      const walks: ReadonlyArray<readonly [string, ReadonlyArray<readonly [Key, string]>]> = [
        ["order", [["enter", "detail"], ["a", "agent"], ["tab", "list"], ["tab", "detail"], ["escape", "detail"], ["escape", "list"], [":", "palette"], ["escape", "list"]]],
        ["cart", [["c", "dialog"], ["escape", "list"]]]
      ]
      for (const [type, moves] of walks) {
        yield* Effect.scoped(Effect.gen(function*() {
          const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type })], width: 160, height: 40, connection: local() })
          yield* play.expect(type === "order" ? Locator.text(/3 actors/) : EMPTY).toExist()
          let n = focuses(host)
          assert.isAtLeast(n, 1, "the first focus")
          for (const [key, target] of moves) {
            const before = modelOf(play).shown
            yield* press(play, key)
            assert.strictEqual(modelOf(play).shown, target, key)
            const m = focuses(host)
            assert.strictEqual(m, before === target ? n : n + 1, `${key}: a focus command when the focus moved, none when it stayed`)
            n = m
          }
        }))
      }
    })))

  it.effect("a remapped key acts on its new key and not its old; a key turned off does nothing", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "cart" })], width: 120, height: 30, connection: local(), keymap: { c: "u", r: null } })
      yield* play.expect(EMPTY).toExist()
      yield* press(play, "c")
      yield* play.expectIgnored()
      assert.isNull(modelOf(play).dialog, "c no longer invokes")
      yield* press(play, "r")
      yield* play.expectIgnored()
      assert.isNull(modelOf(play).note, "r is off")
      yield* press(play, "u")
      assert.isNotNull(modelOf(play).dialog, "u invokes now")
    })))

  it.effect("with writes off each write key says why on the command line and opens nothing", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.ActorsOfType({ type: "order" })], width: 120, height: 30, connection: local({ writes: false }) })
      yield* play.expect(Locator.text(/3 actors/)).toExist()
      for (const r of writeKeys) {
        yield* press(play, r.key)
        assert.isFalse(dialogShown(play), r.key)
        const action = (r.message as { readonly action: keyof typeof copy.writes.labels }).action
        yield* play.expect(Locator.text(new RegExp(copy.writes.off("local", copy.writes.labels[action]).slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toExist()
      }
    })))
})
