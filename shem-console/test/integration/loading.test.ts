// Ticket 417, integration: every loading and connecting frame the console promises ("Loading: skeletons that say what
// they wait on", research/console-interaction-guide.md, States every screen handles), drawn over a real Shem while
// its read is held, and gone once the read answers. Each case holds the fetches it names behind a gate, makes its play
// with ticket 416's in-flight opt-out (`overIo(make, { first: "in-flight" })`), reads the loading frame through
// `inFlight` after a bare settle, opens the gate, waits for the answer (`settledIo`), and reads the answered frame
// through the guarded play. Both hosts: the terminal over its own client Layer, the web through the backend with a
// session's cookie. The frames, and the case of each:
//
// | Frame                                  | Copy                              | Terminal | Web |
// | -------------------------------------- | --------------------------------- | -------- | --- |
// | the live word "◌ connecting"           | `frame.live.connecting`           | yes      | yes |
// | the list's "Loading actors…"           | `list.loading`                    | yes      | yes |
// | the actor's "Loading the actor…"       | `detail.loading`                  | yes      | yes |
// | the gallery's "Waiting for the actors."| `components.gallery.stateDetail`  | yes      | -   |
// | the sidebar's counting "…"             | `frame.counting`                  | -        | yes |
// | Overview's "Counting actors…"          | `overview.types.loading`          | -        | yes |
// | the query bar's "Reading a page…"      | `query.loading`                   | harness  | harness |
//
// (the terminal has no sidebar, and draws Overview's pending line only, #344; the gallery is the terminal's; the
//  query bar is a core Logic drawn by the harness on both hosts until a screen mounts it)
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer, type Scope } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { conn } from "../../src/core/connections.ts"
import { coreLayer } from "../../src/core/services.ts"
import * as Settings from "../../src/core/settings.ts"
import { clientLayer } from "../../src/tui/client.ts"
import { TuiGallery } from "../../src/tui/gallery.ts"
import { TuiConsole } from "../../src/tui/views.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebConsole } from "../../src/web/views.ts"
import { HarnessTui } from "../harness/tui.ts"
import { HarnessWeb } from "../harness/web.ts"
import { inFlight, overIo, settledIo } from "../fixture/settled.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"

let dev: Dev, web: Running
beforeAll(async () => {
  dev = await startDev()
  web = await start({ url: dev.url, types: dev.types, headers: dev.headers, port: 0 })
}, 120_000)
afterAll(async () => { await web?.close(); await dev?.stop() }, 30_000)

/** A fetch that holds each request whose URL `which` matches until `open`, and lets the rest through. */
const gate = (which: RegExp = /./) => {
  let open!: () => void
  const opened = new Promise<void>((go) => { open = go })
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    (which.test(input instanceof Request ? input.url : String(input)) ? opened : Promise.resolve())
      .then(() => globalThis.fetch(input, init))) as typeof globalThis.fetch
  return { fetch, open: () => open() }
}

/** `shem actors`' first key, without blocking the event loop: this file's fetches pool their connections (ticket 498). */
const keyOf = async (type: string) => (JSON.parse(await dev.shemAsync(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key

/** The terminal's client Layer over the fixture, its fetches through `fetch`. */
const tui = (fetch: typeof globalThis.fetch) =>
  clientLayer({ url: dev.url, types: dev.types, headers: dev.headers, fetch }).pipe(Layer.provideMerge(TestHost.layer()))

/** The web page's client, through the backend with a session's cookie, its fetches through `fetch`. */
const session = async () => {
  const first = await globalThis.fetch(web.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const listed = await (await globalThis.fetch(`${web.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>
  return { cookie, connection: listed[0]! }
}
const page = (cookie: string, connection: ConnectionInfo, fetch: typeof globalThis.fetch) =>
  coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${web.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie }, fetch })),
    // (Connect's settings, ticket 197: the frame's capability map and the detail's notes, through the backend)
    Layer.provideMerge(settingsLayerAt({ base: web.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )
/** The harness's client straight to the fixture, its fetches through `fetch`. */
const harness = (fetch: typeof globalThis.fetch) =>
  coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: dev.url, types: dev.types }, base: dev.url, headers: dev.headers, fetch })),
    // (the one connection held, as the terminal holds it: ticket 197's settings, no files)
    Layer.provideMerge(Settings.direct({ name: conn({ url: dev.url, types: dev.types }).name, url: dev.url, headers: dev.headers, types: dev.types, fetch })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )

/** A play's case: its loading frame while the gate holds, then its answered frame once the gate opens, and the
 *  loading frame gone (unless `gone` is false: the gallery draws every state's sample once it has its rows). The play
 *  is made with `overIo(make, { first: "in-flight" })`, its first reads left in flight. */
const held = <P extends { readonly expect: (l: Locator.Locator) => { readonly toExist: () => Effect.Effect<void, any> ; readonly toBeAbsent: () => Effect.Effect<void, any> } }>(
  made: Effect.Effect<P, any, any>,
  g: { readonly open: () => void },
  loading: RegExp,
  answered: RegExp,
  gone = true
) => Effect.gen(function*() {
  const play = yield* made
  yield* TestHost.settle
  yield* inFlight(play).expect(Locator.text(loading)).toExist()
  if (!gone) yield* inFlight(play).expect(Locator.text(answered)).toBeAbsent()
  g.open()
  yield* settledIo()
  yield* play.expect(Locator.text(answered)).toExist()
  if (gone) yield* play.expect(Locator.text(loading)).toBeAbsent()
})

/** `overIo`'s opt-out: the first reads left in flight, so the loading frame is there to read. */
const IN_FLIGHT = { first: "in-flight" } as const
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const run = (body: Effect.Effect<void, any, any>, layer: Layer.Layer<any, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(layer), Effect.scoped) as Effect.Effect<void, any, never>)
/** (the harness's views are typed loosely, over any Logic: their Requirements are the Layer's) */
const typed = <A>(self: Effect.Effect<A, any, any>) => self as Effect.Effect<A, any, Scope.Scope>

describe("the terminal's loading frames over the fixture (#417)", () => {
  for (const [what, loading, answered] of [
    ["Loading actors…; then the actors", copy.list.loading, "5 actors"],
    ["◌ connecting; then ● live", copy.frame.live.connecting, copy.frame.live.live]
  ] as const)
    it(`before Shem first answers: ${what}`, async () => {
      const g = gate()
      await run(held(overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 140, height: 40 }), IN_FLIGHT), g,
        new RegExp(esc(loading)), new RegExp(esc(answered))), tui(g.fetch))
    }, 60_000)

  it("an actor's read held: Loading the actor…; then its state", async () => {
    const key = await keyOf("cart")
    const g = gate(new RegExp(`/cart/${esc(encodeURIComponent(key))}`))
    await run(held(overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "cart", key, tab: "state" })], width: 140, height: 40 }), IN_FLIGHT), g,
      new RegExp(esc(copy.detail.loading)), /owner-/), tui(g.fetch))
  }, 60_000)

  it("the gallery's rows held: Waiting for the actors.; then the gallery", async () => {
    const g = gate()
    await run(held(overIo(OpenTuiPlay.make(TuiGallery, { width: 100, height: 30, connection: "fixture" }), IN_FLIGHT), g,
      new RegExp(esc(copy.components.states.loading(copy.components.gallery.stateDetail.loading))), /Status chips/, false), tui(g.fetch))
  }, 60_000)

  it("the harness's query bar: Reading a page of actors…; then the page", async () => {
    const g = gate()
    await run(held(typed(overIo(OpenTuiPlay.make(HarnessTui as any, { open: "QueryBar", params: {} } as any), IN_FLIGHT)) as any, g,
      new RegExp(esc(copy.query.loading)), /counter /), harness(g.fetch))
  }, 60_000)
})

describe("the web's loading frames through the backend (#417)", () => {
  for (const [what, loading, answered] of [
    ["Loading actors…; then the actors", copy.list.loading, "5 actors"],
    ["◌ connecting; then ● live", copy.frame.live.connecting, copy.frame.live.live],
    ["the sidebar counting; then the counts", `counter${copy.frame.counting}`, "counter"]
  ] as const)
    it(`before Shem first answers: ${what}`, async () => {
      const { cookie, connection } = await session()
      const g = gate()
      await run(held(overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({})], connection, width: 180, height: 40 }), IN_FLIGHT), g,
        new RegExp(esc(loading)), new RegExp(esc(answered))), page(cookie, connection, g.fetch))
    }, 60_000)

  it("an actor's read held: Loading the actor…; then its state", async () => {
    const { cookie, connection } = await session()
    const key = await keyOf("cart")
    const g = gate(new RegExp(`/cart/${esc(encodeURIComponent(key))}`))
    await run(held(overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "cart", key })], connection, width: 180, height: 40 }), IN_FLIGHT), g,
      new RegExp(esc(copy.detail.loading)), /owner-/), page(cookie, connection, g.fetch))
  }, 60_000)

  it("Overview's counts held: Counting actors…; then the counts", async () => {
    const { cookie, connection } = await session()
    const g = gate()
    await run(held(overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Overview()], connection, width: 180, height: 50 }), IN_FLIGHT), g,
      new RegExp(esc(copy.overview.types.loading)), new RegExp(esc(copy.overview.types.title))), page(cookie, connection, g.fetch))
  }, 60_000)

  it("the harness's query bar: Reading a page of actors…; then the page", async () => {
    const g = gate()
    await run(held(typed(overIo(HtmlPlay.make(HarnessWeb as any, { open: "QueryBar", params: {} } as any), IN_FLIGHT)) as any, g,
      new RegExp(esc(copy.query.loading)), /counter /), harness(g.fetch))
  }, 60_000)
})
