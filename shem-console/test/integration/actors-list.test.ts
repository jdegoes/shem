// Ticket 200, integration: the Actors list (C5, C11) through the real Shem client and the web backend, against
// #331's throwaway `shem dev` SQLite app with the sample shop (test/fixture/shem-dev.ts; no Golem). The list matches
// `shem actors`; an actor created by the test from the CLI arrives behind "1 new · show" while the cursor holds
// (decision 757; its `init` is heard live, ticket 404); the saved views round-trip through the backend; and the cost
// notice for a Cloudflare-local form, played by #331's capability stub: nothing is listed until the person says so,
// then one request a type. Degraded: "All N matching" reads "load all to act" (#251), and status reads "not served"
// (#250). Under `npm run properties` the same notice on a Miniflare the test starts through code/shem-cloudflare's
// harness (test/fixture/miniflare.ts), whose listing wakes every Durable Object.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { Screen } from "../../src/core/screen.ts"
import { actorsScreen } from "../../src/core/screens.ts"
import { coreLayer } from "../../src/core/services.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebActorList } from "../../src/web/views.ts"
import { startStub, type Stub, tableOf } from "../fixture/capability-stub.ts"
import { type MiniflareApp, startMiniflare } from "../fixture/miniflare.ts"
import { hookMs } from "../fixture/providers.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { readFull } from "../harness/read.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"
import { mount } from "../unit/harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
let dev: Dev, web: Running
beforeAll(async () => {
  dev = await startDev({ seed: "shop" })
  web = await start({ url: dev.url, types: dev.types, headers: dev.headers, port: 0, provider: "sqlite" })
}, 120_000)
afterAll(async () => { await web?.close(); await dev?.stop() }, 30_000)
printLogOnFailure(() => [dev])

/** A browser's session on `on`: its cookie, and the connection the page is told of. */
const session = async (on: Running) => {
  const first = await fetch(on.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const listed = await (await fetch(`${on.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>
  return { cookie, connection: listed[0]! }
}
/** The page's client through the backend, with the session's cookie, counting each request it sends by its path. */
const layerThrough = (on: Running, seen: Array<string> = []) => Layer.unwrap(Effect.promise(async () => {
  const { cookie, connection } = await session(on)
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    seen.push(u.pathname + u.search)
    return globalThis.fetch(input, init)
  }) as typeof globalThis.fetch
  return coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${on.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie }, fetch })),
    // (Connect's settings, ticket 197: the core's layer holds its Commands too)
    Layer.provideMerge(settingsLayerAt({ base: on.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )
}))

/** The bare view's model, whole, and the Actors screen the core draws of it. */
const read = (play: any) => {
  // (the model whole, every row, not the printed text cut at 20: ticket 431)
  const model = readFull(play, "model")
  return { model, screen: actorsScreen(model, Date.now()) }
}
/** Settles until `ok` holds, or dies after 30 s naming what it last read. */
const until = <A>(look: () => A, ok: (a: A) => boolean, what: string) => Effect.gen(function*() {
  for (const end = Date.now() + 30_000; ;) {
    yield* settledIo()
    const r = look()
    if (ok(r)) return r
    if (Date.now() > end) return yield* Effect.die(new Error(`never ${what}: ${JSON.stringify(r).slice(0, 2000)}`))
    yield* Effect.sleep("50 millis")
  }
})
/** A key pressed on the page (document listeners included). */
const press = (play: unknown, key: string) => (play as { press: (k: string) => Effect.Effect<void> }).press(key)
const actorsOf = async (on: Dev, type: string) =>
  (JSON.parse(await on.shemAsync(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => `${type}/${a.key}`)
/** A list request: `GET /<type>?limit=...` through the backend (not the events stream, not an inspect). */
const listings = (seen: ReadonlyArray<string>) => seen.filter((p) => /\/shem\/[^/?]+\?limit=/.test(p))

describe("the Actors list over shem dev and the web backend", () => {
  it.live("the list matches shem actors: every actor of every type of the shop, each once", () =>
    Effect.gen(function*() {
      const { connection } = yield* Effect.promise(() => session(web))
      const play = yield* overIo(HtmlPlay.make(WebActorList, { active: true, rows: 500, width: 180, connection: connection.name, types: connection.types, provider: "sqlite" }))
      const want: Array<string> = []
      for (const type of dev.types) want.push(...yield* Effect.promise(() => actorsOf(dev, type)))
      const ids = () => play.root.all(Locator.attr("data-row")).map((n: any) => String(n.attrs["data-row"]).replace("\u0000", "/"))
      const got = yield* until(ids, (xs) => xs.length >= want.length, "every row drawn")
      assert.sameMembers(got, want)
      assert.strictEqual(new Set(got).size, got.length, "each actor once")
      assert.isAbove(got.length, 30, "the shop's 30 orders and more")
      assert.include(play.root.text(), copy.list.count(want.length, want.length))
    }).pipe(Effect.provide(layerThrough(web)), Effect.scoped), 90_000)

  it.live("an actor created from the CLI waits behind 1 new · show while the cursor holds; n shows it", () =>
    Effect.gen(function*() {
      const list = yield* mount("ActorList", { rows: "500", provider: "sqlite" })
      yield* until(() => read(list), (r) => r.model.loaded === true && r.model.pending.length === 0, "the list loaded")
      yield* press(list, "j")
      yield* press(list, "j")
      const moved = read(list)
      assert.isNotNull(moved.model.cursor)
      const made = JSON.parse(yield* Effect.promise(() => dev.shemAsync(["create", "payment", "order=o-77777"]))) as { key: string }
      const after = yield* until(() => read(list), (r) => r.model.pending.length === 1, "the CLI's payment waiting")
      assert.strictEqual(after.screen.banner, copy.list.newRows(1))
      assert.strictEqual(after.screen.banner, "1 new · show")
      assert.deepStrictEqual(after.model.cursor, moved.model.cursor, "the cursor holds")
      assert.deepStrictEqual(after.model.rows, moved.model.rows, "the rows shown do not move")
      assert.deepStrictEqual(after.model.pending.map((p: { type: string; key: string }) => `${p.type}/${p.key}`), [`payment/${made.key}`])
      yield* press(list, "n")
      const shown = yield* until(() => read(list), (r) => r.model.pending.length === 0, "the new row shown")
      assert.isTrue(shown.model.rows.some((p: { key: string }) => p.key === made.key))
      assert.deepStrictEqual(shown.model.cursor, moved.model.cursor, "still on its actor")
    }).pipe(Effect.provide(layerThrough(web)), Effect.scoped), 90_000)

  it("a saved view round-trips through the backend: posted, listed, kept per server", async () => {
    const { cookie } = await session(web)
    const views = [{ name: "defects", connection: "local", screen: Screen.Actors({ view: { q: "type:order", sort: { by: "key", desc: false } } }) }]
    const json = { cookie, "content-type": "application/json" }
    assert.deepStrictEqual(await (await fetch(`${web.origin}/console/views`, { headers: { cookie } })).json(), [])
    const posted = await fetch(`${web.origin}/console/views`, { method: "POST", headers: json, body: JSON.stringify(views) })
    assert.strictEqual(posted.status, 200)
    assert.deepStrictEqual(await (await fetch(`${web.origin}/console/views`, { headers: { cookie } })).json(), views)
    assert.strictEqual((await fetch(`${web.origin}/console/views`, { method: "POST", headers: json, body: "[{\"name\":1}]" })).status, 400, "not a list of views")
    assert.strictEqual((await fetch(`${web.origin}/console/views`)).status, 401, "behind the session")
    assert.strictEqual((await fetch(`${web.origin}/console/views`, { method: "POST", headers: { cookie, "content-type": "text/plain" }, body: "[]" })).status, 415)
  })

  describe("degraded", () => {
    it.live("All N matching reads load all to act (no provider runs the query, #251); status reads not served (#250)", () =>
      Effect.gen(function*() {
        const { connection } = yield* Effect.promise(() => session(web))
        const play = yield* overIo(HtmlPlay.make(WebActorList, { active: true, rows: 20, width: 180, connection: connection.name, types: connection.types, provider: "sqlite" }))
        yield* until(() => play.root.text(), (t) => t.includes(copy.list.count(20, 0).split(" ")[0]!) || /actors/.test(t), "the list read")
        yield* until(() => play.root.all(Locator.attr("data-row")).length, (n) => n > 0, "rows shown")
        yield* play.press(" ")
        const text = yield* until(() => play.root.text(), (t) => t.includes(copy.list.bulk.marked(1)), "a row marked")
        assert.include(text, copy.list.loadAllToAct)
        assert.include(text, copy.list.notServed)
        assert.include(text, copy.list.heads.status)
        yield* play.press("*")
        assert.include(play.root.text(), copy.list.loadAllToAct)
      }).pipe(Effect.provide(layerThrough(web)), Effect.scoped), 90_000)
  })

  describe("gains", () => {
    it.todo("all matching: a bulk acts on every actor the query matches, run by the provider (lands with #251)")
    it.todo("status: each row's status and version, with the code revision (lands with #250)")
  })
})

// ---------------------------------------------------------------- the cost notice on a Cloudflare form

/** The notice, read and answered through the real web view: nothing listed before, one request a type after. */
const costNotice = (on: Running, types: ReadonlyArray<string>) => {
  const seen: Array<string> = []
  return Effect.gen(function*() {
    const { connection } = yield* Effect.promise(() => session(on))
    assert.strictEqual(connection.provider, "cloudflare")
    const play = yield* overIo(HtmlPlay.make(WebActorList, { active: true, rows: 20, width: 180, connection: connection.name, types: connection.types, provider: connection.provider! }))
    const asked = yield* until(() => play.root.text(), (t) => t.includes(copy.cost.head), "the cost notice")
    assert.include(asked, copy.cost.list.cloudflare(1, null, null).split(",")[0]!)
    yield* Effect.sleep("300 millis")
    yield* settledIo()
    assert.deepStrictEqual(listings(seen), [], "nothing is listed before the person says so")
    yield* play.click(copy.cost.accept)
    yield* until(() => ({ rows: play.root.all(Locator.attr("data-row")).length, text: play.root.text(), seen }), (r) => r.rows > 0, "rows listed")
    assert.strictEqual(listings(seen).length, types.length, `one request a type: ${JSON.stringify(listings(seen))}`)
    assert.include(play.root.text(), copy.list.byHand, "it reads again only by hand")
  }).pipe(Effect.provide(layerThrough(on, seen)), Effect.scoped)
}

describe("the cost notice on a Cloudflare-local form (#331's capability stub)", () => {
  let stub: Stub, behind: Running
  beforeAll(async () => {
    stub = await startStub(tableOf("shem-cloudflare"), dev.url, dev.headers)
    behind = await start({ url: stub.url, types: dev.types, headers: {}, port: 0, provider: "cloudflare", name: "cf" })
  }, 60_000)
  afterAll(async () => { await behind?.close(); await stub?.close() })

  it.live("the list asks before it reads, then lists with one request a type", () => costNotice(behind, dev.types), 90_000)
})

describe.runIf(FULL)("the cost notice on Miniflare (code/shem-cloudflare's harness)", () => {
  let cf: MiniflareApp, behind: Running
  beforeAll(async () => {
    cf = await startMiniflare()
    behind = await start({ url: cf.url, types: cf.types, headers: { ...cf.headers }, port: 0, provider: "cloudflare", name: "miniflare" })
  }, hookMs(180_000))
  afterAll(async () => { await behind?.close(); await cf?.stop() }, 60_000)

  it.live("the list asks before it reads, then lists the objects with one request a type", () =>
    costNotice(behind, cf.types).pipe(Effect.andThen(Effect.sync(() => {
      // (each listing read the namespace's objects through the account API: the wake the notice warns of)
      assert.isAbove(cf.apiCalls.filter((c) => c.includes("/objects")).length, 0, cf.apiCalls.join(", "))
    }))), 120_000)
})
