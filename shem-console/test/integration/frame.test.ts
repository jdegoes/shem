// Ticket 195, integration: the frame over the real Shem client and the web backend, against #331's throwaway
// `shem dev` SQLite app with the sample shop (test/fixture/shem-dev.ts; no Golem). The sidebar's counts match
// `shem actors`; on the gated variant the user menu names the identity its token carries (by its fingerprint: the
// fixture's token is no JWT, and names no subject), and no answer to the page carries the token. Degraded: with no job
// service, the chip and the badge are absent and Jobs says "not served". Gain: `describe("job chip")` lands with #266.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { InspectActor } from "../../src/core/actor-detail.ts"
import { LoadActors } from "../../src/core/actor-list.ts"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { ActorCounts, fingerprint } from "../../src/core/frame.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebConsole } from "../../src/web/views.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { coreLayer } from "../../src/core/services.ts"

let shop: Dev, gated: Dev, shopWeb: Running, gatedWeb: Running
beforeAll(async () => {
  ;[shop, gated] = await Promise.all([startDev({ seed: "shop" }), startDev({ gated: true })])
  ;[shopWeb, gatedWeb] = await Promise.all([
    start({ url: shop.url, types: shop.types, headers: shop.headers, port: 0 }),
    start({ url: gated.url, types: gated.types, headers: gated.headers, port: 0, name: "gated" })
  ])
}, 180_000)
afterAll(async () => {
  await Promise.all([shopWeb?.close(), gatedWeb?.close()])
  await Promise.all([shop?.stop(), gated?.stop()])
}, 60_000)

/** A browser's session on `web`: its cookie, and the connections the page is told of. */
const session = async (web: Running) => {
  const first = await fetch(web.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const listed = await (await fetch(`${web.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>
  return { cookie, listed }
}

/** The page's client, through the backend with the session's cookie, and the core's Commands and Queries over it. */
const layerThrough = (web: Running, cookie: string, connection: ConnectionInfo) =>
  coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${web.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie } })),
    Layer.provideMerge(settingsLayerAt({ base: web.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )

const countOf = (dev: Dev, type: string) => Effect.promise(() => dev.shemAsync(["actors", type, "--json"])).pipe(
  Effect.map((out) => (JSON.parse(out) as { actors: ReadonlyArray<unknown> }).actors.length))

/** A sidebar entry's text (its label and its count), by its id. */
const entryText = (play: { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<any> } }, id: string) => {
  const [node] = play.root.all(Locator.attr("data-entry", id))
  return node === undefined ? undefined : Locator.textOf(node)
}

describe("the frame over shem dev and the web backend", () => {
  it.live("the sidebar's counts match shem actors, for every type of the shop, and in all", () =>
    Effect.gen(function*() {
      const { cookie, listed } = yield* Effect.promise(() => session(shopWeb))
      const connection = listed[0]!
      assert.deepStrictEqual(connection.types, shop.types)
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({})], connection, width: 180, height: 40 }))
      yield* settledIo()
      let total = 0
      for (const type of shop.types) {
        const n = yield* countOf(shop, type)
        total += n
        assert.strictEqual(entryText(play, `type:${type}`), `${type}${n}`, type)
      }
      assert.isAbove(total, 30, "the shop's 30 orders and more")
      assert.strictEqual(entryText(play, "actors"), `${copy.frame.sidebar.actors}${total}`)
    }).pipe(Effect.provide(Layer.unwrap(Effect.promise(async () => {
      const { cookie, listed } = await session(shopWeb)
      return layerThrough(shopWeb, cookie, listed[0]!)
    }))), Effect.scoped))

  it.live("on the gated variant the user menu names the identity its token carries, and never the token", () =>
    Effect.gen(function*() {
      const { listed } = yield* Effect.promise(() => session(gatedWeb))
      const connection = listed[0]!
      const want = copy.frame.identity.token(yield* Effect.promise(() => fingerprint(gated.token!)))
      assert.deepStrictEqual(connection.identity, { kind: "token", name: want })
      assert.notInclude(JSON.stringify(listed), gated.token!)
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({})], connection, width: 180, height: 40 }))
      yield* settledIo()
      yield* play.expect(HtmlLocator.role("button", { name: copy.web.frame.userMenu(want) })).toExist()
      yield* play.click(HtmlLocator.role("button", { name: copy.web.frame.userMenu(want) }))
      yield* play.expect(HtmlLocator.role("dialog", { name: copy.web.frame.userMenuLabel })).toHaveText(new RegExp(`${want}.*${copy.frame.identity.how.token.replace(/[()]/g, ".")}.*on gated`))
      // (and the counts came through the token the backend holds: Shem refuses a bare request)
      assert.oneOf((yield* Effect.promise(() => fetch(`${gated.url}/counter?limit=1`))).status, [401, 403])
      assert.strictEqual(entryText(play, "type:counter"), `counter${yield* countOf(gated, "counter")}`)
    }).pipe(Effect.provide(Layer.unwrap(Effect.promise(async () => {
      const { cookie, listed } = await session(gatedWeb)
      return layerThrough(gatedWeb, cookie, listed[0]!)
    }))), Effect.scoped))

  it.live("degraded: with no job service, the chip and the badge are absent, and Jobs says not served", () =>
    Effect.gen(function*() {
      const { cookie, listed } = yield* Effect.promise(() => session(shopWeb))
      const jobs = yield* Effect.promise(() => fetch(`${shopWeb.origin}/console/jobs`, { headers: { cookie } }))
      assert.strictEqual(jobs.status, 501, "the backend serves no jobs")
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({})], connection: listed[0]!, width: 180, height: 40 }))
      yield* settledIo()
      assert.strictEqual(entryText(play, "jobs"), `${copy.frame.sidebar.jobs}${copy.frame.sidebar.notServed}`)
      assert.strictEqual(play.root.all(Locator.className("job")).length, 0, "no job chip")
      assert.notInclude(Locator.textOf(play.root.all(Locator.tag("footer"))[0]!), copy.frame.jobs.none, "and no claim of no jobs")
      yield* play.expect(Locator.text(/journal not served/)).toExist()
    }).pipe(Effect.provide(Layer.unwrap(Effect.promise(async () => {
      const { cookie, listed } = await session(shopWeb)
      return layerThrough(shopWeb, cookie, listed[0]!)
    }))), Effect.scoped))
})

describe("job chip", () => {
  it.todo("the chip and the Jobs badge match the job service's jobs (lands with #266)")
})
