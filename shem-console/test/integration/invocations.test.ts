// Ticket 206, integration: the actor detail's Invocations tab (guide §4.4, C17) through the real Shem client and the
// web backend, against #331's throwaway `shem dev` SQLite app with the sample shop (test/fixture/shem-dev.ts). Two
// `add` calls are submitted to an order; the tab's invocations are the ones `shem calls order <key> --state all`
// lists, and each one's times (its waterfall's steps) are its receipt's: it starts when it was submitted and lasts
// until it ended.
//
// Degraded (#247, #249): a running invocation's `x` is disabled with its reason, and the times are said to come from
// receipts only. The shop's methods end within their turn, so a running one is played by #331's capability stub: the
// order's real inspect and calls, with one invocation served and its receipt running.
//
// Gains: `describe("cancel")` lands with #216, `describe("interrupt")` with #247, `describe("durations")` with #249,
// `describe("turn")` with #241.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo, ListedCall } from "../../src/core/domain.ts"
import { coreLayer } from "../../src/core/services.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { WebActorDetail } from "../../src/web/views.ts"
import { startStub, type Stub, type Table, tableOf } from "../fixture/capability-stub.ts"
import { type Dev, orderKey, SHOP, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"

const ID = SHOP.fresh[0]!, KEY = orderKey(ID)
let dev: Dev, web: Running, running: Stub, runningWeb: Running
/** What `shem calls order <key> --state all --json` listed once both submitted calls had ended. */
let listed: ReadonlyArray<ListedCall>
const RUNNING = "h-running"

const callsOf = async () => (JSON.parse(await dev.shemAsync(["calls", "order", KEY, "--state", "all", "--json"])) as { calls: ReadonlyArray<ListedCall> }).calls

beforeAll(async () => {
  dev = await startDev({ seed: "shop" })
  web = await start({ url: dev.url, types: dev.types, headers: dev.headers, port: 0, provider: "sqlite" })
  // (two calls submitted, as `shem submit` sends them: each answered 202 with its receipt)
  for (const price of ["1.00", "2.50"]) {
    const r = await fetch(`${dev.url}/order/${encodeURIComponent(KEY)}/add/receipts`, {
      method: "POST", headers: { "content-type": "application/json", connection: "close", ...dev.headers }, body: JSON.stringify({ sku: "sku-1", qty: 1, price })
    })
    if (r.status !== 202) throw new Error(`submit answered ${r.status}: ${await r.text()}`)
  }
  for (const end = Date.now() + 30_000; ;) {
    listed = await callsOf()
    if (listed.filter((c) => c.kind === "submitted" && c.status === "ended").length >= 2) break
    if (Date.now() > end) throw new Error(`the submitted calls never ended: ${JSON.stringify(listed)}`)
    await new Promise((go) => setTimeout(go, 200))
  }
  // (a running invocation, played: the order's real inspect serving one, and its real calls with that one running)
  const inspected = JSON.parse(await dev.shemAsync(["inspect", "order", KEY, "--json"])) as Record<string, unknown>
  const path = `/order/${encodeURIComponent(KEY)}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const target = { actor: "order", key: KEY, method: "pay" }
  const base = tableOf("shem-sqlite")
  const table: Table = {
    ...base, id: "shem-sqlite-running",
    routes: [
      { name: "inspect", method: "GET", match: `^${path}$`, answer: { status: 200, body: { ...inspected, serving: [{ handle: RUNNING, method: "pay", caller: "external" }] } as never } },
      { name: "calls", method: "GET", match: "^/\\?calls=?(&.*)?$", answer: { status: 200, body: { next: null, calls: [
        ...listed, { kind: "submitted", target, handle: RUNNING, status: "running", submitted: new Date().toISOString(), receipt: { actor: { actor: "order", key: KEY }, method: "pay", handle: RUNNING } },
        { kind: "open", target, handle: RUNNING, status: "running" }
      ] } as never } },
      ...base.routes
    ]
  }
  running = await startStub(table, dev.url, dev.headers)
  runningWeb = await start({ url: running.url, types: dev.types, headers: {}, port: 0, provider: "sqlite" })
}, 180_000)
afterAll(async () => { await runningWeb?.close(); await running?.close(); await web?.close(); await dev?.stop() }, 30_000)
printLogOnFailure(() => [dev])

const layerThrough = (on: Running) => Layer.unwrap(Effect.promise(async () => {
  const first = await fetch(on.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  const connection = (await (await fetch(`${on.origin}/console/connections`, { headers: { cookie } })).json() as ReadonlyArray<ConnectionInfo>)[0]!
  return coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection, base: `${on.origin}/connections/${encodeURIComponent(connection.name)}/shem`, headers: { cookie } })),
    Layer.provideMerge(settingsLayerAt({ base: on.origin, headers: { cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )
}))
const tabOf = () =>
  overIo(HtmlPlay.make(WebActorDetail, { type: "order", key: KEY, at: "invocations", active: true, rows: 40, width: 180, provider: "sqlite", url: dev.url }))
type Root = { readonly all: (l: Locator.Locator) => ReadonlyArray<any> }
type Play = { readonly root: Root; readonly press: (key: string) => Effect.Effect<void> }
const until = <A>(look: () => A, ok: (a: A) => boolean, what: string) => Effect.gen(function*() {
  for (const end = Date.now() + 30_000; ;) {
    yield* settledIo()
    const r = look()
    if (ok(r)) return r
    if (Date.now() > end) return yield* Effect.die(new Error(`never ${what}: ${JSON.stringify(r).slice(0, 2000)}`))
    yield* Effect.sleep("50 millis")
  }
})
const rowsOf = (root: Root) => root.all(Locator.attr("data-row")).map((e) => String(e.attrs["data-row"]))
const timesOf = (root: Root) => root.all(Locator.attr("data-start")).map((e) => ({ step: String(e.attrs["data-step"]), start: String(e.attrs["data-start"]), ms: String(e.attrs["data-ms"]) }))

describe("the Invocations tab over shem dev and the web backend", () => {
  it.live("its invocations are the ones shem calls lists", () =>
    Effect.gen(function*() {
      const play = (yield* tabOf()) as unknown as Play
      const drawn = yield* until(() => rowsOf(play.root), (r) => r.length > 0, "the invocations drawn")
      const want = [...new Set(listed.filter((c) => c.kind === "submitted" || c.kind === "open").map((c) => c.handle))]
      assert.sameMembers(drawn, want)
      assert.isAtLeast(want.length, 2, "both submitted calls listed (not vacuous)")
    }).pipe(Effect.provide(layerThrough(web)), Effect.scoped))

  it.live("each invocation's waterfall steps are its receipt's times: from submitted, until ended", () =>
    Effect.gen(function*() {
      const play = (yield* tabOf()) as unknown as Play
      const drawn = yield* until(() => rowsOf(play.root), (r) => r.length >= 2, "the receipts drawn")
      yield* play.press("v")
      for (let i = 0; i < drawn.length; i++) {
        const handle = drawn[i]!
        const r = listed.find((c) => c.kind === "submitted" && c.handle === handle)!
        const times = yield* until(() => timesOf(play.root), (t) => t.length > 0 && t[0]!.start === r.submitted, `${handle}'s times`)
        assert.deepStrictEqual(times, [
          { step: "call", start: r.submitted!, ms: String(Date.parse(r.ended!) - Date.parse(r.submitted!)) },
          { step: "end", start: r.ended!, ms: "0" }
        ], handle)
        yield* play.press("j")
      }
    }).pipe(Effect.provide(layerThrough(web)), Effect.scoped))

  describe("degraded", () => {
    it.live("x on a running invocation is disabled with its reason (#247); the times are said to come from receipts only (#249)", () =>
      Effect.gen(function*() {
        const play = (yield* tabOf()) as unknown as Play
        const drawn = yield* until(() => rowsOf(play.root), (r) => r.includes(RUNNING), "the running invocation drawn")
        assert.strictEqual(drawn[0], RUNNING, "served first")
        const button = play.root.all(Locator.attr("data-action", "interrupt"))
        assert.lengthOf(button, 1)
        assert.strictEqual(button[0].attrs.disabled, "")
        assert.strictEqual(button[0].attrs.title, copy.invocations.interruptOff)
        yield* play.press("x")
        yield* until(() => play.root.all(Locator.text(copy.invocations.interruptOff)).length, (n) => n > 0, "x's reason said")
        assert.isAbove(play.root.all(Locator.text(copy.invocations.degraded.durations)).length, 0, "receipts only, said")
      }).pipe(Effect.provide(layerThrough(runningWeb)), Effect.scoped))
  })

  describe("cancel", () => {
    it.todo("x on a running invocation opens the Cancel dialog; cancel, interrupt and restart as #216 builds them (lands with #216)")
  })
  describe("interrupt", () => {
    it.todo("x interrupts a running invocation from outside; it ends interrupted, as shem calls then lists it (lands with #247)")
  })
  describe("durations", () => {
    it.todo("each step's own time from richer events, not the receipt's submitted to ended (lands with #249)")
  })
  describe("turn", () => {
    it.todo("a step opens the receiving actor's History at the turn that took it, from the turn journal (lands with #241)")
  })
})
