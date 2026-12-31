// Ticket 202, integration: the actor detail (C12) through the real Shem client and the web backend, against #331's
// throwaway `shem dev` SQLite app with the sample shop (test/fixture/shem-dev.ts). The header matches `shem inspect`
// (turn, mode, readable). Degraded: the status and the revision come from `inspect`, marked "as inspected" (#250,
// #258).
//
// Its trouble, played by #331's capability stub: the shop on SQLite has no overdue timer and no unreadable snapshot
// to show (its timers fire on time; its code reads every state it wrote), so a table recorded from the real inspect
// of two orders answers for them, one with a timer ten minutes late, one unreadable; the console opens each at its
// trouble (Timers with that timer focused; State with the band).
//
// On a Golem form, played by the stub's `shem-golem` table: what the stub shows is the console's own handling, that
// no inspect is sent before the person opens the agent, and one is after. What Golem itself does on an inspect (it
// applies a queued update first, decision 514) is not the stub's to say: that is test/golem/actor-detail.test.ts,
// on a real Golem server, under `npm run properties`.
//
// Gains: `describe("status")` lands with #250 and #258, `describe("golem revision")` with #261.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import type { Provider } from "../../src/core/live.ts"
import { coreLayer } from "../../src/core/services.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebActorDetail } from "../../src/web/views.ts"
import { startStub, type Stub, type Table, tableOf } from "../fixture/capability-stub.ts"
import { type Dev, orderKey, SHOP, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"

const LATE = SHOP.legacy[3]!, BROKEN = SHOP.legacy[4]!
let dev: Dev, web: Running, troubled: Stub, troubledWeb: Running, golem: Stub, golemWeb: Running
let inspected: Record<string, unknown>
const path = (id: string) => `/order/${encodeURIComponent(orderKey(id))}`

beforeAll(async () => {
  dev = await startDev({ seed: "shop" })
  web = await start({ url: dev.url, types: dev.types, headers: dev.headers, port: 0, provider: "sqlite" })
  // (the recorded answers: each order's real inspect, one given a timer ten minutes late, one made unreadable)
  const real = async (id: string) => JSON.parse(await dev.shemAsync(["inspect", "order", orderKey(id), "--json"])) as Record<string, unknown>
  const late = await real(LATE), broken = await real(BROKEN)
  const answer = (id: string, body: unknown) => ({ name: "inspect", method: "GET" as const, match: `^${path(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, answer: { status: 200, body: body as never } })
  const base = tableOf("shem-sqlite")
  const table: Table = {
    ...base, id: "shem-sqlite-troubles",
    routes: [
      answer(LATE, { ...late, timers: [{ at: new Date(Date.now() - 600_000).toISOString(), wire: "call", method: "pay", timer: "t-late" }] }),
      answer(BROKEN, { ...broken, readable: false, reason: "total: expected a number, got a string" }),
      ...base.routes
    ]
  }
  troubled = await startStub(table, dev.url, dev.headers)
  troubledWeb = await start({ url: troubled.url, types: dev.types, headers: {}, port: 0, provider: "sqlite" })
  golem = await startStub(tableOf("shem-golem"), dev.url, dev.headers)
  golemWeb = await start({ url: golem.url, types: dev.types, headers: {}, port: 0, provider: "golem" })
  inspected = await real(SHOP.legacy[0]!)
}, 180_000)
afterAll(async () => {
  await golemWeb?.close(); await golem?.close(); await troubledWeb?.close(); await troubled?.close(); await web?.close(); await dev?.stop()
}, 30_000)
printLogOnFailure(() => [dev])

const session = async (on: Running) => {
  const first = await fetch(on.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const listed = await (await fetch(`${on.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>
  return { cookie, connection: listed[0]! }
}
/** The page's client through the backend, counting each request by its path. */
const layerThrough = (on: Running, seen: Array<string> = []) => Layer.unwrap(Effect.promise(async () => {
  const { cookie, connection } = await session(on)
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    seen.push(u.pathname + u.search)
    return globalThis.fetch(input, init)
  }) as typeof globalThis.fetch
  return coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${on.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie }, fetch })),
    // (the project file's pinned notes the header shows, ticket 197: the backend's Connect routes)
    Layer.provideMerge(settingsLayerAt({ base: on.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )
}))
const detailOf = (id: string, provider: Provider) =>
  overIo(HtmlPlay.make(WebActorDetail, { type: "order", key: orderKey(id), active: true, rows: 40, width: 180, opensAtTrouble: true, provider, url: dev.url }))
type Root = { readonly all: (l: Locator.Locator) => ReadonlyArray<any>; readonly query: (l: Locator.Locator) => any }
const text = (root: Root, attr: string, value: string) => { const [n] = root.all(Locator.attr(attr, value)); return n === undefined ? undefined : Locator.textOf(n) }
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
const inspects = (seen: ReadonlyArray<string>, id: string) => seen.filter((p) => p.endsWith(`/shem${path(id)}`))

describe("the actor detail over shem dev and the web backend", () => {
  it.live("the header matches shem inspect: its turn, its mode, readable", () =>
    Effect.gen(function*() {
      const play = yield* detailOf(SHOP.legacy[0]!, "sqlite")
      const root = play.root as Root
      const turn = yield* until(() => text(root, "data-fact", "turn"), (t) => t !== undefined, "the header drawn")
      const want = inspected as { turn: number; readable: boolean; mode: { name: string } | null }
      assert.include(turn!, want.turn === 0 ? copy.actor.noTurn : copy.detail.turn(want.turn))
      assert.include(text(root, "data-fact", "mode")!, want.mode === null ? copy.detail.noMode : want.mode.name)
      assert.isTrue(want.readable)
      assert.lengthOf(root.all(Locator.attr("data-status", "unreadable")), 0, "readable: not marked unreadable")
      assert.lengthOf(root.all(Locator.attr("data-trouble", "unreadable")), 0, "readable: no band")
    }).pipe(Effect.provide(layerThrough(web)), Effect.scoped))

  describe("degraded", () => {
    it.live("the status and the revision come from inspect, marked as inspected (#250, #258)", () =>
      Effect.gen(function*() {
        const play = yield* detailOf(SHOP.legacy[0]!, "sqlite")
        const root = play.root as Root
        const status = yield* until(() => text(root, "data-status", "idle"), (t) => t !== undefined, "the status chip")
        assert.include(status!, copy.actor.asInspected)
        assert.include(text(root, "data-fact", "version")!, `${copy.actor.revisionNotServed} · ${copy.actor.asInspected}`)
      }).pipe(Effect.provide(layerThrough(web)), Effect.scoped))
  })

  describe("its trouble (the capability stub's recorded inspects)", () => {
    it.live("a timer ten minutes late opens Timers with that timer focused, and the band names it", () =>
      Effect.gen(function*() {
        const play = yield* detailOf(LATE, "sqlite")
        const root = play.root as Root
        yield* until(() => root.all(Locator.attr("data-trouble", "overdue-timer")).length, (n) => n === 1, "the overdue band")
        const panel = root.all(Locator.attr("role", "tabpanel"))[0]
        assert.strictEqual(panel.attrs["data-tab"], "timers")
        const focused = root.all(Locator.attr("aria-current", "true"))
        assert.lengthOf(focused, 1)
        assert.include(Locator.textOf(focused[0]), "t-late")
      }).pipe(Effect.provide(layerThrough(troubledWeb)), Effect.scoped))

    it.live("an unreadable snapshot opens State, unreadable, with the band", () =>
      Effect.gen(function*() {
        const play = yield* detailOf(BROKEN, "sqlite")
        const root = play.root as Root
        const band = yield* until(() => text(root, "data-trouble", "unreadable"), (t) => t !== undefined, "the unreadable band")
        assert.strictEqual(band, copy.actor.band.unreadable("total: expected a number, got a string"))
        assert.strictEqual(root.all(Locator.attr("role", "tabpanel"))[0].attrs["data-tab"], "state")
        assert.isDefined(text(root, "data-status", "unreadable"))
      }).pipe(Effect.provide(layerThrough(troubledWeb)), Effect.scoped))
  })

  describe("on a Golem form (the capability stub's shem-golem: the console's handling only)", () => {
    const seen: Array<string> = []
    it.live("the ask comes before any inspect; Open sends the inspect, and the header follows", () =>
      Effect.gen(function*() {
        const play = yield* detailOf(SHOP.legacy[0]!, "golem")
        const root = play.root as Root
        yield* until(() => root.all(Locator.attr("role", "dialog")).length, (n) => n === 1, "the ask")
        assert.include(Locator.textOf(root.all(Locator.attr("role", "dialog"))[0]), copy.actor.ask.head)
        assert.deepStrictEqual(inspects(seen, SHOP.legacy[0]!), [], "no inspect before the person opens it")
        yield* (play as unknown as { press: (k: string) => Effect.Effect<void> }).press("Enter")
        const turn = yield* until(() => text(root, "data-fact", "turn"), (t) => t !== undefined, "the header after Open")
        assert.include(turn!, copy.detail.turn((inspected as { turn: number }).turn))
        assert.isAtLeast(inspects(seen, SHOP.legacy[0]!).length, 1, "the inspect, once opened")
      }).pipe(Effect.provide(layerThrough(golemWeb, seen)), Effect.scoped))
  })

  describe("status", () => {
    it.todo("the header's status and revision from Shem's actor status, not as inspected, and a defect opening History at its attempt (lands with #250 and #258)")
  })
  describe("golem revision", () => {
    it.todo("the agent's revision and queued update read without an inspect: the ask only when an update is queued, naming it (lands with #261)")
  })
})
