// Ticket 340, integration: the terminal's write keys over the real Shem client (the TUI's own client Layer, its
// requests counted) against #331's throwaway `shem dev` SQLite app. With writes off on the fixture's connection
// (`--read-only`), every write key says why on the command line, opens nothing and sends nothing. With writes on, `c`
// on a list of one type opens New actor, nothing leaves while it is open, and its second step (the Create button)
// sends the one create (refused by the fixture's cart, whose make needs an owner: the argument field is #359's); the writes Shem does not serve say so and send nothing.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { type ConsoleModel, Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { writeKeys } from "../../../src/core/keys.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"

/** The requests that are not reads: what a write sends. */
const counted = () => {
  const sent: Array<string> = []
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET")
    if (method !== "GET") sent.push(`${method} ${new URL(String(input instanceof Request ? input.url : input)).pathname}`)
    return globalThis.fetch(input, init)
  }) as typeof globalThis.fetch
  return { sent, fetch }
}
const run = (dev: Dev, readOnly: boolean, fetch: typeof globalThis.fetch, body: Effect.Effect<void, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(clientLayer({ url: dev.url, types: dev.types, headers: dev.headers, readOnly, fetch }).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>)
const press = (play: any, key: keyof typeof tuiKeys) => play.pressKey(tuiKeys[key]!.key, tuiKeys[key]!.shift === true ? { shift: true } : {}) as Effect.Effect<void>
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const modelOf = (play: any) => play.root.model() as ConsoleModel
const dialogShown = (play: any) => play.root.all(Locator.tag("box")).some((n: any) => n.props?.id === "dialog")
const carts = (dev: Dev) => (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)

describe("the terminal's write keys over the fixture (#340)", () => {
  it("writes off: every write key says why on the command line, opens nothing, and sends nothing", async () => {
    const dev = await startDev()
    const { sent, fetch } = counted()
    try {
      await run(dev, true, fetch, Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, {
          start: [Screen.ActorsOfType({ type: "cart" })], width: 140, height: 40,
          connection: { name: "fixture", url: dev.url, types: [...dev.types], production: false, writes: false }
        }))
        yield* settledIo()
        yield* play.expect(Locator.text(/2 actors/)).toExist()
        for (const r of writeKeys) {
          yield* press(play, r.key)
          const action = (r.message as { readonly action: keyof typeof copy.writes.labels }).action
          assert.strictEqual(modelOf(play).note, copy.writes.off("fixture", copy.writes.labels[action]), r.key)
          assert.isFalse(dialogShown(play), r.key)
          yield* play.expect(Locator.text(new RegExp(escape(copy.writes.off("fixture", copy.writes.labels[action]).slice(0, 30))))).toExist()
        }
      }))
      assert.deepStrictEqual(sent, [], "no write request left")
    } finally { await dev.stop() }
  }, 120_000)

  it("writes on: on a row c invokes a method; with no row c opens New actor and nothing leaves until its second step", async () => {
    // (a row has the list's write keys, ticket 200: with carts, c is a method on the focused one, and Invoke opens on
    //  it from Shem's method list, ticket 461; nothing is sent until its frame's Run)
    const seeded = await startDev()
    const { sent: seen, fetch: seenFetch } = counted()
    try {
      await run(seeded, false, seenFetch, Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, {
          start: [Screen.ActorsOfType({ type: "cart" })], width: 140, height: 40,
          connection: { name: "fixture", url: seeded.url, types: [...seeded.types], production: false }
        }))
        yield* settledIo()
        yield* play.expect(Locator.text(/2 actors/)).toExist()
        yield* press(play, "c")
        assert.isFalse(dialogShown(play))
        assert.strictEqual(modelOf(play).invoke?.type, "cart")
        yield* play.expect(Locator.text(new RegExp(copy.invoke.method))).toExist()
        assert.isNull(modelOf(play).note)
      }))
      assert.deepStrictEqual(seen, [], "no write request left")
    } finally { await seeded.stop() }
    const dev = await startDev({ seed: { counters: 1, carts: 0 } })
    const { sent, fetch } = counted()
    try {
      const before = carts(dev)
      await run(dev, false, fetch, Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, {
          start: [Screen.ActorsOfType({ type: "cart" })], width: 140, height: 40,
          connection: { name: "fixture", url: dev.url, types: [...dev.types], production: false }
        }))
        yield* settledIo()
        yield* play.expect(Locator.text(/No live actors yet/)).toExist()
        // (with no row the list's write keys say so on its top line; u, the frame's, says Shem serves no undo)
        for (const key of ["r", "b", "e", "f", "H", "x"] as const) {
          yield* press(play, key)
          assert.isFalse(dialogShown(play), key)
          yield* play.expect(Locator.text(new RegExp(escape(copy.list.noRow)))).toExist()
        }
        yield* press(play, "u")
        assert.strictEqual(modelOf(play).note, copy.writes.unserved(copy.writes.labels.undo))
        yield* press(play, "c")
        yield* play.expect(Locator.text(/shem create cart/)).toExist()
        for (const key of ["j", "a", "r", "c"] as const) {
          yield* press(play, key)
          yield* play.expectIgnored()
        }
        assert.deepStrictEqual(sent, [], "nothing sent while the dialog is open")
        yield* press(play, "enter")
        for (let i = 0; i < 200 && modelOf(play).sending !== null; i++) yield* Effect.sleep("25 millis")
        // (New actor sends `{}` until #359's argument field; the cart's make needs an owner, so Shem refuses it, and
        // the command line says so with Shem's own message)
        assert.match(modelOf(play).note ?? "", new RegExp(`^${escape(copy.writes.failed(copy.dialogs.title.create("cart"), "", false))}`))
      }))
      assert.deepStrictEqual(sent, ["POST /cart"], "one create, at the second step")
      assert.deepStrictEqual(carts(dev), before, "refused: the fixture lists no new cart")
    } finally { await dev.stop() }
  }, 120_000)
})
