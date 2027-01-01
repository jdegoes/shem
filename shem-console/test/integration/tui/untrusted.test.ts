// Ticket 337, integration: the terminal view over the real Shem client (the TUI's own client Layer) against #331's
// throwaway `shem dev` SQLite app. An order whose id (so its key and its state) and a line's sku carry each hostile
// class opens in the list, its State tab and its Events tab, and the live tail; a connection named with them in the
// project's `.shem/console.json` opens through the host's start; and a server's error body carrying them is drawn as
// the list's failure. In every case nothing drawn holds a raw control, escape, OSC 8, OSC 52 or C1 character.
// (History, pinned notes, agent answers and the State renderer come with #349, #343, #371 and #193: see the ticket.)
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Screen } from "../../../src/core/console.ts"
import { escapeUntrusted, unsafe } from "../../../src/core/untrusted.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { startFrom } from "../../../src/tui/main.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { type Dev, orderKey, startDev } from "../../fixture/shem-dev.ts"

/** One value with each class the terminal must not act on. */
// (the C1 byte, the bidi override and the title first, so they fall inside a 140-column line once escaped)
const HOSTILE = [
  "\u009b2J", "\u202eexe\u202c", "\x1b]0;pwned\x07", "\x1b[2J\x1b[H", "\x1b]52;c;cm0gLXJmIH4=\x07", "\x1b]8;;https://evil.example\x1b\\x\x1b]8;;\x1b\\",
  "\x1bP+q544e\x1b\\", "\x07", "\x1b", "\u009d0;pwned\u0007", "\u2066i\u2069", "表\u200b"
].join("·")

type Rooted = { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<any> } }
/** What the host was given to draw: every text and span element's text. */
const drawn = (play: Rooted) => [...play.root.all(Locator.tag("text")), ...play.root.all(Locator.tag("span"))].map((n) => Locator.textOf(n))
const clean = (play: Rooted, where: string) => {
  const bad = drawn(play).filter(unsafe)
  assert.deepStrictEqual(bad.map((b) => JSON.stringify(b)), [], `${where}: raw controls reached the host`)
  const all = drawn(play).join("\n")
  for (const seq of ["\x1b]8;", "\x1b]52;", "\x1b]0;", "\u009d", "\u009b"]) assert.notInclude(all, seq, where)
}
/** A call each half second until a tail shows an `add`: a tail follows live, its subscription gives no signal that it
 *  is listening, and a call made before it listens is not one it sees (ticket 396; first-slice.test.ts does the same). */
const untilShown = (play: Rooted, call: () => Promise<unknown>) =>
  Effect.gen(function*() {
    for (let i = 0; i < 60; i++) {
      yield* Effect.promise(call)
      yield* Effect.sleep("500 millis")
      if (play.root.all(Locator.text(/\badd\b/)).length > 0) return
    }
    return yield* Effect.die(new Error("the tail saw none of 60 calls"))
  })
const run = (layer: Layer.Layer<any, any, any>, body: Effect.Effect<void, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(layer.pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>)

describe("untrusted text over the real client (#337)", () => {
  it("an order whose id and sku carry every class: the list, State, Events and the tail draw it escaped", async () => {
    const dev: Dev = await startDev({ seed: "shop" })
    try {
      const key = orderKey(HOSTILE)
      await dev.post(`/order/${encodeURIComponent(key)}/add`, { sku: HOSTILE, qty: 1, price: "1.50" })
      const layer = clientLayer({ url: dev.url, types: dev.types, headers: dev.headers })
      await run(layer, Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "order", key, tab: "state" })], width: 140, height: 40 }))
        yield* settledIo()
        // (the key and the state come as JSON, which writes C0 as `\u001b`; C1 and bidi it leaves raw, and the
        // terminal's escape draws them as `\u009b` and `\u202e`)
        yield* settledIo()
        yield* play.expect(Locator.text(/\\u001b\]0;pwned\\u0007/)).toExist()
        yield* play.expect(Locator.text(/\\u009b2J/)).toExist()
        yield* play.expect(Locator.text(/\\u202eexe\\u202c/)).toExist()
        clean(play, "the State tab")
        // (the actor's live tail is `9` since the guide's tabs, ticket 347)
        yield* play.pressKey("9")
        yield* untilShown(play, () => dev.post(`/order/${encodeURIComponent(key)}/add`, { sku: `${HOSTILE}1`, qty: 1, price: "1.50" }))
        clean(play, "the Events tab")
        yield* play.pressKey("escape")
        yield* settledIo()
        yield* play.expect(Locator.text(new RegExp(escapeUntrusted("\u202eexe").replace(/\\/g, "\\\\")))).toExist()
        clean(play, "the list")
      }))
      await run(layer, Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Events()], width: 140, height: 40 }))
        yield* untilShown(play, () => dev.post(`/order/${encodeURIComponent(key)}/add`, { sku: `${HOSTILE}2`, qty: 1, price: "1.50" }))
        clean(play, "the tail")
      }))
    } finally { await dev.stop() }
  }, 180_000)

  it("a connection named with every class, from the project's file, opens escaped through the host's start", async () => {
    const dev: Dev = await startDev({ gated: true })
    const home = mkdtempSync(join(tmpdir(), "shem-console-untrusted-"))
    try {
      mkdirSync(join(home, ".shem"), { recursive: true })
      const name = `prod${HOSTILE}`
      writeFileSync(join(home, ".shem", "console.json"), JSON.stringify({ connections: [{ name, url: dev.url, types: dev.types, tokenEnv: "SHEM_TOKEN" }] }))
      const token = /^Bearer (.+)$/.exec(dev.headers.authorization ?? "")![1]!
      const { start } = startFrom(["--connection", name], { SHEM_CONSOLE_HOME: join(home, "user"), SHEM_TOKEN: token }, home)
      assert.strictEqual(start._tag, "Open")
      if (start._tag !== "Open") return
      await run(clientLayer(start.opened), Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: start.landing.start, connection: start.landing.connection, width: 140, height: 40 }))
        // (the host's start reads the list from a fresh gated server: its answer can outlast a step's settle, ticket 410)
        yield* settledIo()
        yield* play.expect(Locator.text(/5 actors/)).toExist()
        yield* play.expect(Locator.text(/prod\\u009b2J\u00b7\\u202eexe/)).toExist()
        clean(play, "the connection's name")
      }))
    } finally { rmSync(home, { recursive: true, force: true }); await dev.stop() }
  }, 120_000)

  it("a server's error body carrying every class is drawn escaped, as the list's failure", async () => {
    const server = createServer((req, res) => {
      res.writeHead(500, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: `the store failed: ${HOSTILE}` }))
    })
    await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
    const port = (server.address() as { port: number }).port
    try {
      await run(clientLayer({ url: `http://127.0.0.1:${port}`, types: ["order"], headers: {} }), Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 140, height: 40 }))
        yield* settledIo()
        yield* play.expect(Locator.text(/the store failed/)).toExist()
        yield* play.expect(Locator.text(/\\x1b\]52;c;/)).toExist()
        clean(play, "the error body")
      }))
    } finally { await new Promise((go) => server.close(go)) }
  }, 60_000)
})
