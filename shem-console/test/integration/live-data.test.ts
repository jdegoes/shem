// Ticket 275, integration: live data over the real Shem client, against #331's throwaway `shem dev` SQLite app
// (test/fixture/shem-dev.ts; no Golem). A write made through the core updates each open view (the list, an actor's
// detail, and the live view's detail and counts) in one runtime; where no stream exists (#331's capability stub of an
// older Shem, whose events route is not a route) polling `inspect` stays within its budget and still sees a write;
// and with the connection set to Golem's capabilities (the stub's Golem table, its events route answering 501 as
// Golem's router does) polling is off.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import { Write } from "../../src/core/dialogs.ts"
import { liveWrite } from "../../src/core/live.ts"
import { coreLayer } from "../../src/core/services.ts"
import { startStub, type Stub, tableOf } from "../fixture/capability-stub.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { settledIo } from "../fixture/settled.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"
import { mount } from "../unit/harness.ts"

let dev: Dev
beforeAll(async () => { dev = await startDev() }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)
printLogOnFailure(() => [dev])

const TYPES = ["counter", "cart"]
/** The core's Layer over the real client at `url`, counting each request it sends by its path. */
const layerAt = (url: string, seen: Array<string> = []) => {
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    seen.push(u.pathname + u.search)
    return globalThis.fetch(input, init)
  }) as typeof globalThis.fetch
  return coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url, types: TYPES }, base: url, headers: dev.headers, fetch })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )
}
const keyOf = async (type: string, i = 0) => (JSON.parse(await dev.shemAsync(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[i]!.key
const turnOf = async (type: string, key: string) => (JSON.parse(await dev.shemAsync(["inspect", type, key, "--json"])) as { turn: number }).turn

/** The bare view's model and queries, as it prints them. */
const read = (play: any) => ({
  model: JSON.parse(Locator.textOf(play.root.query(Locator.attr("data-model"))!)),
  queries: (() => { const q = play.root.query(Locator.attr("data-queries")); return q === undefined || q === null ? {} : JSON.parse(Locator.textOf(q)) })(),
  screen: (() => { const q = play.root.query(Locator.attr("data-screen")); return q === undefined || q === null ? {} : JSON.parse(Locator.textOf(q)) })()
})
/** Settles until `ok` holds of the view, or dies after 30 s naming what it last read. */
const until = (play: any, ok: (r: ReturnType<typeof read>) => boolean, what: string) => Effect.gen(function*() {
  for (const end = Date.now() + 30_000; ;) {
    yield* settledIo()
    const r = read(play)
    if (ok(r)) return r
    if (Date.now() > end) return yield* Effect.die(new Error(`never ${what}: ${JSON.stringify(r).slice(0, 2000)}`))
    yield* Effect.sleep("50 millis")
  }
})

describe("a write made through the core updates each open view", () => {
  it.live("a call: the list's row, the actor's detail, and the live view's detail and counts", () =>
    Effect.gen(function*() {
      const key = yield* Effect.promise(() => keyOf("counter"))
      const turn = yield* Effect.promise(() => turnOf("counter", key))
      const list = yield* mount("ActorList")
      const detail = yield* mount("ActorDetail", { type: "counter", key })
      const live = yield* mount("LiveView", { type: "counter", key })
      yield* until(list, (r) => r.model.loaded === true, "the list loaded")
      yield* until(detail, (r) => r.queries.detail?.value?.turn === turn, "the detail read")
      yield* until(live, (r) => r.queries.detail?.value?.turn === turn && r.queries.counts?.value?.byType?.counter !== undefined, "the live view read")
      yield* liveWrite(Write.Call({ type: "counter", key, method: "add", argument: { by: 5 } }))
      yield* until(detail, (r) => r.queries.detail?.value?.turn === turn + 1, "the detail at the new turn")
      yield* until(live, (r) => r.queries.detail?.value?.turn === turn + 1, "the live view's detail at the new turn")
      yield* until(list, (r) => r.model.rows.some((row: any) => row.key === key && row.turn === turn + 1), "the list's row at the new turn")
    }).pipe(Effect.provide(layerAt(dev.url)), Effect.scoped), 90_000)

  it.live("a create: the counts, and the list's new actor waiting behind N new while its cursor holds", () =>
    Effect.gen(function*() {
      const list = yield* mount("ActorList")
      const key = yield* Effect.promise(() => keyOf("cart"))
      const live = yield* mount("LiveView", { type: "cart", key })
      const loaded = yield* until(list, (r) => r.model.loaded === true, "the list loaded")
      const counts = (yield* until(live, (r) => r.queries.counts?.value?.byType?.cart !== undefined, "the counts")).queries.counts.value.byType.cart as number
      yield* liveWrite(Write.Create({ type: "cart", argument: { owner: "owner-live" } }))
      yield* until(live, (r) => r.queries.counts?.value?.byType?.cart === counts + 1, "the counts with the new cart")
      const after = yield* until(list, (r) => r.model.pending.length > 0, "the new cart waiting")
      assert.deepStrictEqual(after.model.cursor, loaded.model.cursor, "the cursor holds")
      assert.deepStrictEqual(after.model.rows.map((r: any) => r.key), loaded.model.rows.map((r: any) => r.key), "the rows shown keep their order")
    }).pipe(Effect.provide(layerAt(dev.url)), Effect.scoped), 90_000)
})

/** The inspects of `key` among the requests seen. */
const inspects = (seen: ReadonlyArray<string>, key: string) => seen.filter((p) => p === `/counter/${encodeURIComponent(key)}`).length

describe("a create made outside the console arrives live (ticket 404)", () => {
  it.live("a create from the CLI: the live view's counts and the list's N new hear its init, with no read by hand", () =>
    Effect.gen(function*() {
      const list = yield* mount("ActorList")
      const key = yield* Effect.promise(() => keyOf("cart"))
      const live = yield* mount("LiveView", { type: "cart", key })
      const loaded = yield* until(list, (r) => r.model.loaded === true, "the list loaded")
      const counts = (yield* until(live, (r) => r.queries.counts?.value?.byType?.cart !== undefined && r.screen.indicator === copy.liveData.streaming, "the counts, following the stream")).queries.counts.value.byType.cart as number
      const made = JSON.parse(yield* Effect.promise(() => dev.shemAsync(["create", "cart", "owner=owner-cli"]))) as { key: string }
      assert.match(made.key, /^create:/)
      yield* until(live, (r) => r.queries.counts?.value?.byType?.cart === counts + 1, "the counts with the CLI's cart")
      const after = yield* until(list, (r) => r.model.pending.length > loaded.model.pending.length, "the CLI's cart waiting behind N new")
      assert.deepStrictEqual(after.model.cursor, loaded.model.cursor, "the cursor holds")
    }).pipe(Effect.provide(layerAt(dev.url)), Effect.scoped), 90_000)
})

describe("no stream: polling inspect stays within its budget", () => {
  let stub: Stub
  beforeAll(async () => { stub = await startStub(tableOf("shem-before-events"), dev.url, dev.headers) })
  afterAll(async () => { await stub?.close() })

  it.live("on an older Shem without the events stream, it polls at the budget's pace and sees a write from the CLI", () =>
    Effect.gen(function*() {
      const seen: Array<string> = []
      const key = yield* Effect.promise(() => keyOf("counter"))
      const turn = yield* Effect.promise(() => turnOf("counter", key))
      const every = 500
      return yield* Effect.gen(function*() {
        const live = yield* mount("LiveView", { type: "counter", key, provider: "sqlite", every: String(every) })
        yield* until(live, (r) => r.model.mode?._tag === "Polling", "polling")
        assert.strictEqual(read(live).screen.indicator, copy.liveData.polling(every / 1000))
        const from = inspects(seen, key), started = Date.now()
        yield* Effect.sleep("3 seconds")
        const n = inspects(seen, key) - from, ms = Date.now() - started
        assert.isAtLeast(n, 2, "it polls")
        assert.isAtMost(n, Math.ceil(ms / every) + 1, `${n} inspects in ${ms} ms, at most one each ${every} ms`)
        // a write from the CLI, made beside the console: the poll sees its turn, and the view reads it
        yield* Effect.promise(() => dev.shemAsync(["call", "counter", key, "add", "by:=5"]))
        yield* until(live, (r) => r.queries.detail?.value?.turn === turn + 1, "the polled view at the new turn")
      }).pipe(Effect.provide(layerAt(stub.url, seen)))
    }).pipe(Effect.scoped), 60_000)
})

describe("with Golem's capabilities, polling is off", () => {
  let stub: Stub
  beforeAll(async () => {
    // (#331's Golem table, with its events route answering 501 as Golem's router does, C10: no stream to follow)
    const golem = tableOf("shem-golem")
    stub = await startStub({
      ...golem,
      routes: golem.routes.map((r) => r.name === "events"
        ? { ...r, answer: { status: 501, body: { error: "this server's provider (golem) reports no events", unsupported: "events", instead: "a provider that reports its events (memory, SQLite)" } } }
        : r)
    }, dev.url, dev.headers)
  })
  afterAll(async () => { await stub?.close() })

  it.live("it says so, and sends no inspect past the view's own first read", () =>
    Effect.gen(function*() {
      const seen: Array<string> = []
      const key = yield* Effect.promise(() => keyOf("counter"))
      return yield* Effect.gen(function*() {
        const live = yield* mount("LiveView", { type: "counter", key, provider: "golem", every: "500" })
        yield* until(live, (r) => r.model.mode?._tag === "Manual" && r.queries.detail?._tag === "Success", "manual")
        assert.strictEqual(read(live).screen.indicator, copy.liveData.manual)
        assert.strictEqual(read(live).screen.note, copy.liveData.golem)
        const from = inspects(seen, key)
        yield* Effect.sleep("2 seconds")
        assert.strictEqual(inspects(seen, key), from, "no polling inspect")
        assert.strictEqual(from, 1, "the view's own first read only")
      }).pipe(Effect.provide(layerAt(stub.url, seen)))
    }).pipe(Effect.scoped), 60_000)
})
