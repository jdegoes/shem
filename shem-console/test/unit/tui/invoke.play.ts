// Ticket 461, unit (OpenTuiPlay, FFI-free, on Node): Invoke in the terminal at 80×24, keyboard only, over the unit
// world. `c` on an actor's screen asks for its type's methods; `↓` and Enter pick one; the form's rows are walked with
// `↓`, a typed row edited with Enter (and left with Enter), a choice stepped with Space; Review refuses a value the
// schema refuses and says why; a valid one shows the dialog frame's lines (decision 1151's sentence) and Enter sends
// the call once, its answer checked against the result schema. Where the world serves no method list, `c` closes
// Invoke with decision 967's note on the command line, as before.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import * as TestOpenTuiEvents from "@effect/ui-opentui/testing/TestOpenTuiEvents"
import { Effect, Layer, Stream } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { type ConsoleModel, Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import type { Key } from "../../../src/core/keys.ts"
import { LEDGER } from "../../fixture/ledger.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { detail, row, worldLayer } from "../harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const worldOf = (methods: boolean, writes: Array<string>) => ({
  types: ["ledger"],
  rows: [row("ledger", "l-1", t(5), 3)],
  details: [detail("ledger", "l-1", { balance: 100 }, 3)],
  events: Stream.empty,
  writes,
  ...(methods ? { methods: { ledger: LEDGER }, answers: { "ledger post": 140 } } : {})
})
const provided = (world: ReturnType<typeof worldOf>) => <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(Layer.mergeAll(worldLayer(world), TestOpenTuiEvents.layer).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
const local = { name: "local", url: "http://127.0.0.1:1", types: ["ledger"], production: false }

const press = (play: any, key: Key): Effect.Effect<void, unknown> => {
  const name = tuiKeys[key]!
  return play.pressKey(name.key, { ...(name.shift === true ? { shift: true } : {}), ...(name.ctrl === true ? { ctrl: true } : {}) })
}
const modelOf = (play: any) => play.root.model() as ConsoleModel
/** Invoke's lines, as drawn. */
export const invokeText = (play: any): ReadonlyArray<string> =>
  play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("invoke-")).map((n: any) => Locator.textOf(n).trim())
/** The edited row's field given `text`, then left with its Enter. */
const typed = (play: any, text: string) => Effect.gen(function*() {
  yield* play.fire(Locator.tag("input"), "input", { value: text })
  yield* play.fire(Locator.tag("input"), "enter", {})
}) as Effect.Effect<void, unknown>
const has = (play: any, text: string) => invokeText(play).some((l) => l.includes(text))
const open = (world: ReturnType<typeof worldOf>) => Effect.gen(function*() {
  const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "ledger", key: "l-1" })], width: 80, height: 24, connection: local })
  yield* play.expect(Locator.text(/State after turn/)).toExist()
  return play
}).pipe(Effect.provide(Layer.empty))

describe("Invoke in the terminal (#461), at 80×24", () => {
  it.effect("pick, fill, review, run: the call sent once with the form's value, its answer checked", () => {
    const writes: Array<string> = []
    return provided(worldOf(true, writes))(Effect.gen(function*() {
      const play = yield* open(worldOf(true, writes))
      yield* press(play, "c")
      yield* play.expect(Locator.text(/post/)).toExist()
      assert.isTrue(has(play, "close") && has(play, copy.invoke.takesNothing), invokeText(play).join("\n"))
      yield* press(play, "down")
      yield* press(play, "enter")
      // (the form: amount, kind, Review)
      assert.isTrue(has(play, "amount") && has(play, "kind"), invokeText(play).join("\n"))
      yield* press(play, "enter")
      yield* typed(play, "2.5")
      yield* press(play, "down")
      yield* press(play, "space")
      yield* press(play, "down")
      yield* press(play, "enter")
      assert.isTrue(has(play, copy.invoke.problem(".amount", copy.invoke.form.notInteger)), `refused and said:\n${invokeText(play).join("\n")}`)
      assert.deepStrictEqual(writes, [], "nothing sent")
      // (back to amount, a whole number this time)
      yield* press(play, "up")
      yield* press(play, "up")
      yield* press(play, "enter")
      yield* typed(play, "40")
      yield* press(play, "down")
      yield* press(play, "down")
      yield* press(play, "enter")
      assert.isTrue(has(play, copy.dialogFrame.unguarded("ledger l-1", null).slice(0, 30)), `decision 1151's sentence:\n${invokeText(play).join("\n")}`)
      assert.isTrue(has(play, "$ shem call ledger l-1 post"), invokeText(play).join("\n"))
      yield* press(play, "enter")
      yield* play.expect(Locator.text(new RegExp(copy.invoke.check.result))).toExist()
      assert.deepStrictEqual(writes, ['call ledger l-1 post {"amount":40,"kind":"credit"}'], "one call, the form's value")
      // (one actor, named by the title: its answer without its key, ticket 458)
      assert.isTrue(has(play, copy.dialogFrame.done("140")), invokeText(play).join("\n"))
      assert.isFalse(has(play, copy.invoke.answer("l-1", copy.dialogFrame.done("140"))), invokeText(play).join("\n"))
      yield* press(play, "enter")
      assert.strictEqual(writes.length, 1, "never twice")
      yield* press(play, "escape")
      assert.isNull(modelOf(play).invoke ?? null, "Esc closes it")
    }))
  })

  it.effect("no method list served: c closes Invoke, with decision 967's note on the command line", () => {
    const writes: Array<string> = []
    return provided(worldOf(false, writes))(Effect.gen(function*() {
      const play = yield* open(worldOf(false, writes))
      yield* press(play, "c")
      yield* play.expect(Locator.text(new RegExp(copy.writes.noMethods("ledger").slice(0, 20)))).toExist()
      assert.strictEqual(modelOf(play).note, copy.writes.noMethods("ledger"))
      assert.isNull(modelOf(play).invoke ?? null)
    }))
  })
})
