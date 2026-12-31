// Ticket 189, integration: the terminal console through its own client Layer (src/tui/main.ts's `clientLayer`,
// straight to Shem with the process's credentials) against a gated `shem dev`. Rendered on TestHost (OpenTuiPlay),
// so it runs under Node; the frames on a real terminal are the system tier's (test/system/tui). Ticket 394: each
// rendered tree's plain cells carry no explicit foreground: every text is the terminal's default foreground (OpenTUI's
// "default" intent) or a palette index, never RGB (OpenTUI's own default is RGB white), and so are the borders.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import type { TestNode } from "effect/ui/testing/TestHost"
import { Screen } from "../../../src/core/console.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"

/** What in the tree would be drawn in an RGB foreground (empty when none is), and how many texts are plain. */
const foregrounds = (root: TestNode) => {
  const rgb: Array<string> = []
  let plain = 0, texts = 0, inputs = 0
  const intent = (c: unknown) => (c as { intent?: string } | undefined)?.intent
  const walk = (n: TestNode) => {
    if (n._tag !== "Element") return
    const fg = n.props.fg, label = `${n.tag} ${JSON.stringify(n.children.map((c) => (c._tag === "Text" ? c.text : "")).join("").slice(0, 40))}`
    if (n.tag === "text") {
      texts++
      if (intent(fg) === undefined) rgb.push(`${label}: no foreground (OpenTUI's RGB white)`)
      else if (intent(fg) === "rgb") rgb.push(`${label}: an RGB foreground`)
      else if (intent(fg) === "default") plain++
    }
    if (n.tag === "span" && intent(fg) === "rgb") rgb.push(`${label}: an RGB foreground`)
    // (a border is the default foreground, or a theme role's palette index: the focused panel's is clay, ticket 339)
    if (n.tag === "box" && n.props.border === true && intent(n.props.borderColor) !== "default" && intent(n.props.borderColor) !== "indexed") rgb.push(`${label}: its border neither the default foreground nor a palette index`)
    if (n.tag === "input") inputs++
    if (n.tag === "input" && (intent(n.props.textColor) !== "default" || intent(n.props.focusedTextColor) !== "default")) rgb.push(`${label}: its text not in the default foreground`)
    n.children.forEach(walk)
  }
  walk(root)
  return { rgb, plain, texts, inputs }
}

const assertPlain = (root: TestNode, where: string, inputs = 0) => {
  const found = foregrounds(root), { plain, rgb, texts } = found
  assert.strictEqual(found.inputs, inputs, `${where}: its inputs`)
  assert.deepStrictEqual(rgb, [], where)
  assert.isAbove(texts, 0, where)
  assert.isAbove(plain, 0, `${where}: the plain texts are in the default foreground`)
}

let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

describe("the terminal console through its client Layer", () => {
  it.live("lists the actors, opens one, shows its state, and comes back", () =>
    Effect.gen(function*() {
      const carts = (JSON.parse(yield* Effect.promise(() => dev.shemAsync(["actors", "cart", "--json"]))) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
      const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 160, height: 40 }))
      // (each step's I/O waited for: a real fetch outlasts a bare settle on a slow runner, ticket 396)
      yield* settledIo()
      yield* play.expect(Locator.text(/5 actors/)).toExist()
      yield* play.expect(Locator.text(/connected/)).toExist()
      for (const key of carts) yield* play.expect(Locator.text(new RegExp(key.slice(0, 24)))).toExist()
      assertPlain(play.root.container, "the list")
      yield* play.pressKey("return")
      yield* settledIo()
      yield* play.expect(Locator.text(/turn \d+/)).toExist()
      assertPlain(play.root.container, "the actor")
      yield* play.pressKey(":")
      assertPlain(play.root.container, "the palette", 1)
      yield* play.pressKey("escape")
      yield* play.pressKey("escape")
      yield* settledIo()
      yield* play.expect(Locator.text(/5 actors/)).toExist()
    }).pipe(
      Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers }).pipe(Layer.provideMerge(TestHost.layer()))),
      Effect.scoped))
})
