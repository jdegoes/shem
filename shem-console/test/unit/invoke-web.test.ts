// Ticket 461, unit (HtmlPlay, the web host over the unit world): Invoke on the web. `c` on an actor's screen opens
// it in the frame's shell; the methods are buttons in their definition's order; the picked method's form has a field
// a row (a text box, a select for a choice); Review on a refused value stays and says why, and sends nothing; a valid
// one shows the dialog frame's lines (decision 1151's sentence, `shem call`) and Run sends the call once, its answer
// checked against the result schema. With no method list served, `c` says decision 967's note, as before.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { type ConsoleModel, Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { WebConsole } from "../../src/web/views.ts"
import { detail, row, worldLayer } from "./harness.ts"
import { LEDGER } from "../fixture/ledger.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const worldOf = (methods: boolean, writes: Array<string>) => ({
  types: ["ledger"],
  rows: [row("ledger", "l-1", t(5), 3)],
  details: [detail("ledger", "l-1", { balance: 100 }, 3)],
  events: Stream.empty,
  writes,
  ...(methods ? { methods: { ledger: LEDGER }, answers: { "ledger post": 140 } } : {})
})
const local = { name: "local", url: "http://127.0.0.1:1", types: ["ledger"], production: false }
const provided = (world: ReturnType<typeof worldOf>) => <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)
const open = Effect.gen(function*() {
  const play = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "ledger", key: "l-1" })], width: 180, height: 40, connection: local })
  yield* play.expect(Locator.text(/State after turn|turn 3/)).toExist()
  return play
})
const textOf = (play: any) => play.root.all(Locator.attr("data-part", "invoke")).map((n: any) => Locator.textOf(n)).join("\n")

describe("Invoke on the web (#461)", () => {
  it.effect("pick, fill, review, run: the call sent once with the form's value, its answer checked", () => {
    const writes: Array<string> = []
    return provided(worldOf(true, writes))(Effect.gen(function*() {
      const play = yield* open
      yield* play.press("c")
      yield* play.expect(Locator.attr("data-method", "post")).toExist()
      const names = play.root.all(Locator.attr("data-method")).map((n: any) => n.props?.attrs?.["data-method"] ?? Locator.textOf(n))
      assert.lengthOf(names, 2, "both methods, as buttons")
      yield* play.click(Locator.attr("data-method", "post"))
      yield* play.expect(Locator.attr("data-key", ".amount")).toExist()
      yield* play.fire(Locator.attr("data-key", ".amount"), "input", { value: "2.5" })
      yield* play.fire(Locator.attr("data-key", ".kind"), "change", { value: "1" })
      yield* play.click(Locator.attr("data-part", "review"))
      yield* play.expect(Locator.attr("data-part", "problem")).toHaveText(copy.invoke.problem(".amount", copy.invoke.form.notInteger))
      assert.deepStrictEqual(writes, [], "nothing sent")
      yield* play.fire(Locator.attr("data-key", ".amount"), "input", { value: "40" })
      yield* play.click(Locator.attr("data-part", "review"))
      yield* play.expect(Locator.attr("data-part", "unguarded")).toExist()
      assert.include(textOf(play), copy.dialogFrame.unguarded("ledger l-1", null).slice(0, 30))
      yield* play.expect(Locator.attr("data-part", "command")).toHaveText(/^shem call ledger l-1 post '\{"amount":40,"kind":"debit"\}'/)
      yield* play.click(Locator.attr("data-part", "run"))
      yield* play.expect(Locator.attr("data-part", "check")).toHaveText(copy.invoke.check.result)
      assert.deepStrictEqual(writes, ['call ledger l-1 post {"amount":40,"kind":"debit"}'], "one call, the form's value")
      // (one actor, named by the title: its answer without its key, ticket 458)
      assert.include(textOf(play), copy.dialogFrame.done("140"))
      assert.notInclude(textOf(play), copy.invoke.answer("l-1", copy.dialogFrame.done("140")))
      yield* play.click(HtmlLocator.role("button", { name: copy.dialogFrame.close }))
      assert.isNull((play.root.model() as ConsoleModel).invoke ?? null, "closed")
    }))
  })

  it.effect("no method list served: c says decision 967's note, and no Invoke stays open", () => {
    const writes: Array<string> = []
    return provided(worldOf(false, writes))(Effect.gen(function*() {
      const play = yield* open
      yield* play.press("c")
      // (the web's detail tells the frame its actor as a row, ticket 200: the note for one actor, as before)
      yield* play.expect(Locator.text(copy.writes.noMethodsOn(1))).toExist()
      assert.isNull((play.root.model() as ConsoleModel).invoke ?? null)
    }))
  })
})
