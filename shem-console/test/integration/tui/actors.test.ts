// Ticket 345, integration: the terminal's Actors list over the real Shem client (the TUI's own client Layer) against
// #331's throwaway `shem dev` SQLite app with the sample shop (no Golem). `type:order` lists the seed's orders and
// says where it ran (over the loaded page: the provider filters nothing yet, #251); a saved view reopens from its
// link as `shem console <link>` opens it (src/core/routes.ts's `land`); the cost notice on a Cloudflare form says
// what a listing costs and lists nothing until asked, then one request a type; Golem past 10 000 agents says so in
// its own words (#331's capability stub); `d` on two seeded orders opens the comparison with the paths that differ.
// The incident's query (`status:defect attempt.version:v14` returning its 23) lands with #240 and #258: until then
// those terms say they are not served here.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { compared } from "../../../src/core/compare.ts"
import { type ConsoleModel, Screen, top } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import type { ConnectionInfo } from "../../../src/core/domain.ts"
import { land } from "../../../src/core/routes.ts"
import { viewLink } from "../../../src/core/saved-views.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { tuiKeys } from "../../../src/tui/keys.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"

let dev: Dev, cloudflare: Stub, golem: Stub
beforeAll(async () => {
  dev = await startDev({ seed: "shop" })
  ;[cloudflare, golem] = await Promise.all([startStub(tableOf("shem-cloudflare"), dev.url, dev.headers), startStub(tableOf("shem-golem-past-cap"), dev.url, dev.headers)])
}, 180_000)
afterAll(async () => {
  await Promise.all([cloudflare?.close(), golem?.close()])
  await dev?.stop()
}, 60_000)

/** `body` over the TUI's client to `url`, each request it sends counted by its path. */
const run = (url: string, body: Effect.Effect<void, any, any>, seen: Array<string> = [], provider?: ConnectionInfo["provider"]) => {
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input instanceof Request ? input.url : input))
    seen.push(u.pathname + u.search)
    return globalThis.fetch(input, init)
  }) as typeof globalThis.fetch
  return Effect.runPromise(body.pipe(Effect.provide(clientLayer({ url, types: dev.types, headers: dev.headers, fetch, provider }).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>)
}
const connection = (name: string, url: string, provider?: ConnectionInfo["provider"]): ConnectionInfo =>
  ({ name, url, types: [...dev.types], production: false, ...(provider === undefined ? {} : { provider }) })
const open = (c: ConnectionInfo, start: ReadonlyArray<Screen> = [Screen.Actors({})]) =>
  overIo(OpenTuiPlay.make(TuiConsole, { start: start as [Screen, ...Array<Screen>], connection: c, width: 140, height: 50 }))
const press = (play: any, key: keyof typeof tuiKeys) => {
  const n = tuiKeys[key]!
  return play.pressKey(n.key, n.shift === true ? { shift: true } : {}) as Effect.Effect<void, unknown>
}
const lines = (play: any): ReadonlyArray<string> =>
  play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("actors-")).map((n: any) => Locator.textOf(n))
const said = (play: any) => lines(play).join("\n").replace(/\s+/g, " ")
const modelOf = (play: any) => play.root.model() as ConsoleModel
/** Settles until `ok` holds, or fails after 30 s with what was drawn. */
const until = (play: any, ok: () => boolean, what: string) => Effect.gen(function*() {
  for (const end = Date.now() + 30_000; !ok();) {
    if (Date.now() > end) return assert.fail(`never ${what}:\n${lines(play).join("\n")}`)
    yield* settledIo()
    yield* Effect.sleep("20 millis")
  }
})
const keysOf = (type: string) => (JSON.parse(dev.shem(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
/** The rows drawn, as `[type, key]`: after the gutter, the status, the type and the key (a key has no space). */
const rowsOf = (play: any): ReadonlyArray<readonly [string, string]> =>
  lines(play).flatMap((l) => {
    const [, type, key] = l.slice(2).trim().split(/\s+/)
    return type !== undefined && key !== undefined && dev.types.includes(type) ? [[type, key] as const] : []
  })
const rowKeys = (play: any) => rowsOf(play).map(([, key]) => key)
/** A list request (`GET /<type>?limit=`), not an inspect or the events stream. */
const listings = (seen: ReadonlyArray<string>) => seen.filter((p) => /^\/[^/?]+\?limit=/.test(p))
const query = (play: any, text: string) => Effect.gen(function*() {
  yield* press(play, "/")
  yield* play.type(text)
  yield* play.fire(Locator.tag("input"), "enter", {})
})

describe("the terminal's Actors list over shem dev (#345)", () => {
  it("type:order lists the seed's orders and says where it ran: over the loaded page, until the provider filters (#251)", async () => {
    await run(dev.url, Effect.gen(function*() {
      const play = yield* open(connection("local", dev.url, "sqlite"))
      const orders = keysOf("order")
      yield* until(play, () => rowKeys(play).length > 0, "the rows")
      yield* query(play, "type:order")
      yield* until(play, () => said(play).includes(copy.query.count(orders.length)), "the orders counted")
      const total = dev.types.reduce((n, t) => n + keysOf(t).length, 0)
      assert.include(said(play), copy.query.pageAll(total), "the query ran over the page loaded")
      assert.isTrue(rowsOf(play).every(([type, k]) => type === "order" && orders.includes(k)), `orders only:\n${lines(play).join("\n")}`)
      assert.isAtLeast(orders.length, 30, "the shop's orders")
    }))
  }, 90_000)

  it("a saved view reopens from its link, as shem console <link> opens it", async () => {
    await run(dev.url, Effect.gen(function*() {
      const local = connection("local", dev.url, "sqlite")
      const link = viewLink({ name: "orders", connection: "local", screen: Screen.Actors({ view: { q: "type:order", sort: { by: "key", desc: false } } }) })
      const landing = land(link, [local])
      assert.isNull(landing.note)
      const play = yield* open(local, landing.start)
      // (the orders by key, oldest or smallest first: as many as the panel shows)
      const want = [...keysOf("order")].sort()
      yield* until(play, () => rowKeys(play).length > 3, "the view's rows")
      const shown = rowKeys(play)
      assert.deepStrictEqual(shown, want.slice(0, shown.length), "the view's query and its sort by key")
      assert.isTrue(rowsOf(play).every(([type]) => type === "order"), "orders only")
      assert.match(lines(play)[0] ?? "", /\/ type:order/, "the query bar holds the view's query")
      assert.deepStrictEqual(modelOf(play).stack[0], landing.start[0])
    }))
  }, 90_000)

  it("the cost notice on a Cloudflare form: what a listing costs, nothing listed until asked, then one request a type", async () => {
    const seen: Array<string> = []
    await run(cloudflare.url, Effect.gen(function*() {
      const play = yield* open(connection("cf", cloudflare.url, "cloudflare"))
      yield* until(play, () => said(play).includes(copy.cost.head), "the cost notice")
      assert.include(said(play), copy.cost.list.cloudflare(dev.types.length, null, null).replace(/\s+/g, " "), "how many requests, and that each wakes every object")
      yield* Effect.sleep("300 millis")
      yield* settledIo()
      assert.deepStrictEqual(listings(seen), [], "nothing listed before the person says so")
      yield* press(play, "enter")
      yield* until(play, () => rowKeys(play).length > 0, "the rows listed")
      assert.strictEqual(listings(seen).length, dev.types.length, `one request a type: ${JSON.stringify(listings(seen))}`)
      assert.include(said(play), copy.list.byHand, "it reads again only by hand")
    }), seen, "cloudflare")
  }, 90_000)

  it("Golem past 10 000 agents (#331's capability stub): the listing's refusal in its own words, and where to list instead", async () => {
    await run(golem.url, Effect.gen(function*() {
      const play = yield* open(connection("golem", golem.url, "golem"))
      yield* until(play, () => /golem agent list/.test(said(play)), "the refusal")
      assert.include(said(play), "the component has more agents than a listing reads (10000)")
      assert.deepStrictEqual(rowKeys(play), [], "no row guessed")
    }))
  }, 90_000)

  it("d on two seeded orders opens the comparison with the paths that differ", async () => {
    await run(dev.url, Effect.gen(function*() {
      const play = yield* open(connection("local", dev.url, "sqlite"))
      yield* query(play, "type:order")
      yield* until(play, () => rowKeys(play).length > 1, "the orders")
      const [a, b] = rowKeys(play)
      yield* press(play, "space")
      yield* press(play, "j")
      yield* press(play, "space")
      yield* press(play, "d")
      assert.deepStrictEqual(top(modelOf(play)), Screen.Actor({ type: "order", key: a!, compare: b! }))
      const paths = () => play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("compare-path-")).map((n: any) => String(n.props.id).slice("compare-path-".length))
      const marked = () => play.root.all(Locator.tag("text")).filter((n: any) => String(n.props?.id ?? "").startsWith("compare-path-") && Locator.textOf(n).includes(copy.compare.mark)).map((n: any) => String(n.props.id).slice("compare-path-".length))
      yield* until(play, () => paths().length > 0, "the comparison")
      const state = (key: string) => (JSON.parse(dev.shem(["inspect", "order", key, "--json"])) as { state: unknown }).state
      const differ = compared(state(a!), state(b!)).filter((r) => r.differs).map((r) => r.path)
      assert.isAbove(differ.length, 0, "two orders differ somewhere")
      assert.deepStrictEqual(marked().filter((p: string) => paths().includes(p)), differ.filter((p) => paths().includes(p)), "the paths shown that differ are the marked ones")
    }))
  }, 90_000)

  describe("incident", () => {
    it.todo("status:defect attempt.version:v14 returns the incident's 23 (lands with #240 and #258)")
    it("until then those terms say they are not served here", async () => {
      await run(dev.url, Effect.gen(function*() {
        const play = yield* open(connection("local", dev.url, "sqlite"))
        yield* until(play, () => rowKeys(play).length > 0, "the rows")
        yield* query(play, "status:defect attempt.version:v14")
        yield* until(play, () => /not served by this connection yet/.test(said(play)), "the unserved terms")
        assert.match(said(play), /status/)
        assert.match(said(play), /attempt\.version/)
      }))
    }, 90_000)
  })
})
