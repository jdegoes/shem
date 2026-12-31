// Ticket 198, integration: Overview through the real Shem client and the web backend, against #331's throwaway
// `shem dev` SQLite app with the sample shop (test/fixture/shem-dev.ts; no Golem). Its counts match `shem actors`
// for each type; a defect the test makes reaches the recent defects, on an actor `shem actors` lists; the version card
// is marked not served (Shem serves no code revision yet, #258); Restart is offered on `shem dev` (C31) and restarts it.
// Golem's 501 with `instead` past 10 000 agents is played by #331's capability stub (its `shem-golem-past-cap`
// table, from shem-golem's own answer). Degraded: status reads "not served" and the check cards are absent and
// marked so. Gains: `describe("status")` lands with #250, `describe("check cards")` with #277.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { coreLayer } from "../../src/core/services.ts"
import { direct } from "../../src/core/settings.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebConsole } from "../../src/web/views.ts"
import { startStub, type Stub, tableOf } from "../fixture/capability-stub.ts"
import { type Dev, orderKey, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"

const O = copy.overview
let shop: Dev, web: Running, golem: Stub
beforeAll(async () => {
  shop = await startDev({ seed: "shop" })
  web = await start({ url: shop.url, types: shop.types, headers: shop.headers, port: 0 })
  golem = await startStub(tableOf("shem-golem-past-cap"), shop.url, shop.headers)
}, 180_000)
afterAll(async () => {
  await Promise.all([web?.close(), golem?.close()])
  await shop?.stop()
}, 60_000)

/** A browser's session on the backend: its cookie, and the connection the page is told of. */
const session = async () => {
  const first = await fetch(web.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const listed = await (await fetch(`${web.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>
  return { cookie, connection: listed[0]! }
}
const through = Layer.unwrap(Effect.promise(async () => {
  const { cookie, connection } = await session()
  return coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${web.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie } })),
    // (Connect's settings, ticket 197: the core's layer holds its Commands too)
    Layer.provideMerge(settingsLayerAt({ base: web.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer()))
}))
const connectionOf = () => Effect.promise(session).pipe(Effect.map((s) => s.connection))

const countOf = (type: string) => Effect.promise(() => shop.shemAsync(["actors", type, "--json"])).pipe(
  Effect.map((out) => (JSON.parse(out) as { actors: ReadonlyArray<{ key: string }> }).actors))
type Root = { readonly all: (l: Locator.Locator) => ReadonlyArray<any> }
const cardText = (root: Root, id: string) => { const [n] = root.all(Locator.attr("data-card", id)); return n === undefined ? undefined : Locator.textOf(n) }
const typeCount = (root: Root, type: string) => { const [n] = root.all(Locator.attr("data-type", type)); return n === undefined ? undefined : Locator.textOf(n) }
const open = (connection: ConnectionInfo) => overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Overview()], connection, width: 180, height: 50 }))

describe("Overview over shem dev and the web backend", () => {
  it.live("its counts match shem actors, for each type and in all; the version, status and checks are marked not served", () =>
    Effect.gen(function*() {
      const play = yield* open(yield* connectionOf())
      yield* settledIo()
      let total = 0
      for (const type of shop.types) {
        const n = (yield* countOf(type)).length
        total += n
        assert.strictEqual(typeCount(play.root, type), `${type}${n}`, type)
      }
      yield* play.expect(HtmlLocator.role("heading", { name: `${total} actors on local` })).toExist()
      assert.include(cardText(play.root, "version"), O.version.notServed)
      assert.include(cardText(play.root, "status"), O.status.notServed)
      assert.include(cardText(play.root, "checks"), O.checks.notServed)
      assert.strictEqual(play.root.all(Locator.attr("data-card", "checks")).length, 1, "one card for checks: the mark, no check card")
    }).pipe(Effect.provide(through), Effect.scoped), 120_000)

  it.live("a defect made after it opened reaches the recent defects, on an actor shem actors lists, named by its method", () =>
    Effect.gen(function*() {
      const play = yield* open(yield* connectionOf())
      yield* settledIo()
      assert.include(cardText(play.root, "defects"), O.defects.none)
      // (an order whose total is "": its pay is a defect each time; the stream gives no sign it is listening, so a pay
      //  each half second until one is heard, ticket 396)
      const id = shop.shop!.defectsOnV15[0]!
      const key = orderKey(id)
      for (let i = 0; ; i++) {
        if (i === 60) return yield* Effect.die(new Error("no defect heard in 60 pays"))
        yield* Effect.promise(() => fetch(`${shop.url}/order/${encodeURIComponent(key)}/pay`, { method: "POST", headers: { "content-type": "application/json", ...shop.headers }, body: "{}" }))
        yield* Effect.sleep("500 millis")
        yield* TestHost.settle
        if (play.root.all(Locator.attr("data-row", `order ${key}`)).length > 0) break
      }
      const [row] = play.root.all(Locator.attr("data-row", `order ${key}`))
      assert.include(Locator.textOf(row!), "pay")
      assert.include((yield* countOf("order")).map((a) => a.key), key)
      assert.include(cardText(play.root, "defects"), O.defects.since)
    }).pipe(Effect.provide(through), Effect.scoped), 120_000)

  it.live("Restart is offered on shem dev, asks first, and restarts it over what it kept (C31)", () =>
    Effect.gen(function*() {
      const play = yield* open(yield* connectionOf())
      yield* settledIo()
      assert.include(cardText(play.root, "restart"), "shem restart --url")
      yield* play.click(HtmlLocator.role("button", { name: O.restart.button }))
      yield* play.expect(Locator.text(O.restart.confirm("local"))).toExist()
      const before = (yield* countOf("order")).length
      yield* play.click(HtmlLocator.role("button", { name: O.restart.confirmButton }))
      yield* settledIo(60_000)
      yield* play.expect(Locator.text(/Restarted in \d+ ms\./)).toExist()
      // (over what it kept: the same actors, counted again)
      yield* settledIo()
      assert.strictEqual(typeCount(play.root, "order"), `order${before}`)
      assert.strictEqual((yield* countOf("order")).length, before)
    }).pipe(Effect.provide(through), Effect.scoped), 120_000)

  it.live("Golem past 10 000 agents: its 501 with instead is said in the card, and no count is a guess", () =>
    Effect.gen(function*() {
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Overview()], connection: { name: "golem", url: golem.url, types: shop.types, production: false }, width: 180, height: 50 }))
      yield* settledIo()
      const text = cardText(play.root, "types")!
      assert.include(text, "the component has more agents than a listing reads (10000)")
      assert.include(text, "instead: golem agent list")
      for (const type of shop.types) assert.strictEqual(typeCount(play.root, type), `${type}${copy.none}`)
      yield* play.expect(HtmlLocator.role("heading", { name: `${copy.none} actors on golem` })).toExist()
      // (on loopback, so Restart is offered; what answers is no serve or dev, and the card says so, alone)
      yield* play.click(HtmlLocator.role("button", { name: O.restart.button }))
      yield* play.click(HtmlLocator.role("button", { name: O.restart.confirmButton }))
      yield* settledIo()
      assert.include(cardText(play.root, "restart"), O.restart.failed(copy.client.noRestart(golem.url)))
      assert.include(cardText(play.root, "types")!, "instead: golem agent list")
    }).pipe(Effect.provide(Layer.suspend(() => coreLayer.pipe(
      Layer.provideMerge(ShemClient.httpTracked({ connection: { url: golem.url, types: shop.types, name: "golem" }, base: golem.url, headers: shop.headers })),
      // (Connect's settings, ticket 197: this one connection, held here)
      Layer.provideMerge(direct({ url: golem.url, headers: shop.headers, types: shop.types, name: "golem" })),
      Layer.provideMerge(AtomRegistry.layer),
      Layer.provideMerge(TestHost.layer())))), Effect.scoped), 120_000)
})

describe("status", () => {
  it.todo("the status card from Shem's actor status, with the code revision (lands with #250)")
})

describe("check cards", () => {
  it.todo("a card per firing check, each failing alone, with Explain (lands with #277)")
})
