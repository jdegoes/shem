// Ticket 336, unit: the terminal host's start (src/tui/start.ts) and its quit, FFI-free on Node. What `shem console`'s
// words open: a route from argv and the stack it builds, `--url` with `--token-env`, a saved connection by name, the
// last one, the first run, `--no-color` and `--read-only`; a deep link from argv is the same route the web's link
// names (src/core/routes.ts, #190's route union); and `q` dispatches OpenTUI's quit Command, on the console and on
// the first run.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import * as TestOpenTuiEvents from "@effect/ui-opentui/testing/TestOpenTuiEvents"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { parseOptions, parseTerminalOptions, UsageError } from "../../../src/core/options.ts"
import { land, linkOf } from "../../../src/core/routes.ts"
import { noneSaved, remember, type Saved } from "../../../src/core/saved.ts"
import { TuiFirstRun } from "../../../src/tui/first-run.ts"
import { startOf } from "../../../src/tui/start.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { detail, row, worldLayer } from "../harness.ts"

const URL_ = "http://127.0.0.1:7400"
const start = (argv: ReadonlyArray<string>, saved: Saved = noneSaved, env: Record<string, string | undefined> = {}) =>
  startOf(parseTerminalOptions(argv, env), saved, env)
const opened = (s: ReturnType<typeof start>) => {
  if (s._tag !== "Open") throw new Error(`not opened: ${JSON.stringify(s)}`)
  return s
}
const prod = { name: "prod", url: "https://shop.example", types: ["order"], production: true, tokenEnv: "PROD_TOKEN" }
const savedWith = (...cs: ReadonlyArray<typeof prod | { name: string; url: string; types: Array<string> }>): Saved =>
  ({ project: {}, user: { connections: cs } })

describe("the terminal's start: what shem console's words open", () => {
  it("--url opens that connection, named local on loopback, on the list", () => {
    const s = opened(start(["--url", URL_, "--types", "order,cart"]))
    assert.strictEqual(s.opened.name, "local")
    assert.deepStrictEqual(s.opened.types, ["order", "cart"])
    assert.deepStrictEqual(s.landing.start, [Screen.Actors({})])
    assert.strictEqual(s.landing.note, null)
    assert.isFalse(s.opened.readOnly)
  })

  it("a route from argv opens at its view, with the list beneath it (Esc goes back to it)", () => {
    const s = opened(start(["--url", URL_, "--types", "order", "/actors/order/o-48213?tab=events"]))
    assert.deepStrictEqual(s.landing.start, [Screen.Actors({}), Screen.Actor({ type: "order", key: "o-48213", tab: "events" })])
    assert.deepStrictEqual(opened(start(["--url", URL_, "/events"])).landing.start, [Screen.Actors({}), Screen.Events()])
  })

  it("a deep link from argv is the same route the web's link names", () => {
    for (const screen of [Screen.Actors({}), Screen.Events(), Screen.Actor({ type: "order", key: "a b/c?d#e%f'g" }), Screen.Actor({ type: "order", key: "k", tab: "events" })]) {
      const link = linkOf({ connection: "local", screen })
      const tui = opened(start(["--url", URL_, "--types", "order", link])).landing
      const web = land(link, [{ name: "local", url: URL_, types: ["order"], production: false }])
      assert.deepStrictEqual(tui.start, web.start, link)
      assert.strictEqual(tui.connection.name, web.connection.name, link)
    }
  })

  it("--url with --token-env sends the token, and the saved record names the variable, never the token", () => {
    const s = opened(start(["--url", URL_, "--token-env", "SHEM_TOKEN"], noneSaved, { SHEM_TOKEN: "s3cret-token-value" }))
    assert.strictEqual(s.opened.headers.authorization, "Bearer s3cret-token-value")
    assert.strictEqual(s.record.tokenEnv, "SHEM_TOKEN")
    assert.notInclude(JSON.stringify(s.record), "s3cret-token-value")
    assert.throws(() => start(["--url", URL_, "--token-env", "SHEM_TOKEN"]), UsageError, "$SHEM_TOKEN is not set")
  })

  it("headers handed over on a descriptor: the token's variable is only named", () => {
    const options = parseTerminalOptions(["--url", URL_, "--token-env", "SHEM_TOKEN", "--headers-fd", "3"], { SHEM_CONSOLE_HEADERS: `{"authorization":"Bearer t"}` })
    assert.strictEqual(options.headers.authorization, "Bearer t")
    assert.strictEqual(options.tokenEnv, "SHEM_TOKEN")
    assert.strictEqual(options.headersFd, 3)
    assert.throws(() => parseTerminalOptions(["--url", URL_, "--headers-fd", "1"], {}), UsageError)
  })

  it("--connection opens the saved connection of that name, its token from its variable; an unknown name is a mistake", () => {
    const s = opened(start(["--connection", "prod"], savedWith(prod), { PROD_TOKEN: "p" }))
    assert.strictEqual(s.opened.url, "https://shop.example")
    assert.strictEqual(s.opened.headers.authorization, "Bearer p")
    assert.isTrue(s.opened.production)
    assert.throws(() => start(["--connection", "nope"], savedWith(prod), { PROD_TOKEN: "p" }), UsageError, "prod")
    assert.throws(() => start(["--connection", "prod"], savedWith(prod), {}), UsageError, "PROD_TOKEN")
    assert.throws(() => start(["--connection", "prod", "--url", URL_], savedWith(prod)), UsageError)
  })

  it("no --url: the last connection opened; with none saved, the first run", () => {
    const local = { name: "local", url: URL_, types: ["cart"] }
    const file = remember(remember({}, local, new Date(0)), prod, new Date(1))
    assert.strictEqual(opened(start([], { project: {}, user: file }, { PROD_TOKEN: "p" })).opened.name, "prod")
    assert.strictEqual(opened(start([], { project: { connections: [local] }, user: {} })).opened.name, "local", "the only one saved")
    assert.deepStrictEqual(start([]), { _tag: "FirstRun", note: null, saved: 0 })
    assert.deepStrictEqual(start([], { project: { connections: [local] }, user: { connections: [{ ...prod }] } }, {}), { _tag: "FirstRun", note: null, saved: 2 }, "two, none last")
  })

  it("a link naming a saved connection opens on it; naming none, the first run says so", () => {
    const local = { name: "local", url: URL_, types: ["cart"] }
    const s = opened(start(["/actors/order/o-1?connection=prod"], savedWith(local, prod), { PROD_TOKEN: "p" }))
    assert.strictEqual(s.opened.name, "prod")
    assert.deepStrictEqual(s.landing.start, [Screen.Actors({}), Screen.Actor({ type: "order", key: "o-1" })])
    const none = start(["/actors/order/o-1?connection=staging"], savedWith(local))
    assert.strictEqual(none._tag, "FirstRun")
    assert.match((none as { note: string }).note, /staging/)
    // (--url with a link naming a saved connection: that one, never --url's in its place)
    assert.strictEqual(opened(start(["--url", URL_, "/?connection=prod"], savedWith(prod), { PROD_TOKEN: "p" })).opened.name, "prod")
  })

  it("--read-only turns writes off, as does a saved connection's; --no-color is the none colour mode", () => {
    assert.isTrue(opened(start(["--url", URL_, "--read-only"])).opened.readOnly)
    assert.isFalse(opened(start(["--url", URL_, "--read-only"])).landing.connection.writes)
    assert.isTrue(opened(start(["--connection", "ro"], savedWith({ name: "ro", url: URL_, types: [], readOnly: true } as never))).opened.readOnly)
    assert.strictEqual(parseTerminalOptions(["--url", URL_, "--no-color"], { TERM: "xterm-256color" }).colour, "none")
    assert.isTrue(parseTerminalOptions(["--read-only"], {}).readOnly)
  })

  it("one parser for both: the web's keeps --url required and refuses the terminal's flags", () => {
    assert.throws(() => parseOptions([], {}), UsageError, "--url")
    for (const flag of ["--read-only", "--connection", "--headers-fd"]) assert.throws(() => parseOptions(["--url", URL_, flag, "x"], {}), UsageError, flag)
    assert.throws(() => parseTerminalOptions(["--url", "nope"], {}), UsageError)
    assert.strictEqual(parseTerminalOptions([], {}).url, undefined)
  })
})

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
const world = { types: ["cart"], rows: [row("cart", "create:a", t(3), 2)], details: [detail("cart", "create:a", 1, 2)] }
const recorded = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(Layer.mergeAll(worldLayer(world), TestOpenTuiEvents.layer).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)

describe("q dispatches the quit Command", () => {
  it.effect("on the console", () =>
    recorded(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 100, height: 30 })
      yield* play.expect(Locator.text(/create:a/)).toExist()
      const host = yield* TestOpenTuiEvents.TestOpenTuiHost
      assert.deepStrictEqual(host.actions.filter((a) => a._tag === "Quit"), [])
      yield* play.pressKey("q")
      assert.deepStrictEqual(host.actions.filter((a) => a._tag === "Quit").length, 1)
    })))

  it.effect("on the first run, which says how to connect", () =>
    recorded(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiFirstRun, { width: 100, height: 30, note: null, saved: 0 })
      yield* play.expect(Locator.text(/not connected/)).toExist()
      yield* play.expect(Locator.text(/--token-env SHEM_TOKEN/)).toExist()
      yield* play.expect(Locator.text(/console\.json/)).toExist()
      const host = yield* TestOpenTuiEvents.TestOpenTuiHost
      yield* play.pressKey("q")
      assert.deepStrictEqual(host.actions.filter((a) => a._tag === "Quit").length, 1)
    })))

  it.effect("but not while the palette's field has the key", () =>
    recorded(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 100, height: 30 })
      yield* play.expect(Locator.text(/create:a/)).toExist()
      yield* play.pressKey(":")
      yield* play.type("q")
      const host = yield* TestOpenTuiEvents.TestOpenTuiHost
      assert.deepStrictEqual(host.actions.filter((a) => a._tag === "Quit"), [])
    })))
})
