// Ticket 207, integration: the actor detail's Modes, Timers, Outbox, Graph and Agent tabs (guide §4.3, §4.5, §4.15)
// through the real Shem client and the web backend, against #331's throwaway `shem dev` SQLite app with the sample
// shop (test/fixture/shem-dev.ts). A call is triggered on an order at a time far ahead (`shem trigger --at`): Timers
// draws the timers `shem inspect` shows, each by its reference as `shem calls --kind timed` lists it, its Cancel
// disabled with its reason (#216); Modes, Outbox and Graph draw what the order's inspect holds.
//
// The shop has no harness actor, so the Agent tab's `support` is played by #331's capability stub (a harness's state
// as inspect shows it, with a prompt running and a tool call held), as 206 played its running invocation: no canon
// `support` actor is added (ticket 207's Log). Degraded: on a Cluster form (the stub's Cluster table) Timers says why
// its timers are missing (#263); and under `npm run properties` (`SHEM_CONSOLE_FULL=1`) the same on a throwaway Cluster
// server of code/shem-cluster's harness (test/fixture/cluster.ts).
//
// Gains: `describe("timer cancel")` lands with #216, `describe("modes path")` with #240, `describe("cluster
// timers")` with #263, and the modes reader's (#511 modes from the definition) with its route. The static graph
// (#512) landed with ticket 550: the Graph tab reads shem dev's own `GET /order?permissions`.
// `describe("spend")` landed with #551: the stub's support inspect carries a loop harness's `spend`.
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
import { type ClusterApp, startCluster } from "../fixture/cluster.ts"
import { hookMs } from "../fixture/providers.ts"
import { type Dev, orderKey, SHOP, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"

const T = copy.tabs207
const ID = SHOP.fresh[1]!, KEY = orderKey(ID)
const SUPPORT = "s-1", PROMPT = "p-running", PLAIN = "s-plain"
const FULL = process.env.SHEM_CONSOLE_FULL === "1"
let dev: Dev, web: Running, stub: Stub, stubWeb: Running, clusterStub: Stub, clusterWeb: Running
/** What `shem inspect order <key> --json` showed once the timer was set, and its reference. */
let inspected: { readonly timers: ReadonlyArray<{ readonly at: string; readonly method?: string; readonly timer?: string }>; readonly outbox: ReadonlyArray<unknown>; readonly mode: unknown; readonly calls: ReadonlyArray<unknown>; readonly serving: ReadonlyArray<unknown> }
let timed: ReadonlyArray<ListedCall>

const HARNESS = {
  instructions: "Help the customer.", workspace: null, bindings: {}, steers: [],
  history: [
    { role: "user", text: "Where is my order?" },
    { role: "assistant", text: "Let me look.", calls: [{ id: "c1", name: "lookupOrder", input: { id: ID } }] },
    { role: "tool", id: "c1", name: "lookupOrder", result: { status: "paid" }, failed: false },
    { role: "assistant", text: "It is paid.", calls: [] }
  ]
}

beforeAll(async () => {
  dev = await startDev({ seed: "shop" })
  web = await start({ url: dev.url, types: dev.types, headers: dev.headers, port: 0, provider: "sqlite" })
  // (a call triggered at a time far ahead, as `shem trigger --at` sends it: a timer with a reference to cancel)
  const line = JSON.stringify({ sku: "sku-207", qty: 1, price: "1.00" })
  await dev.shemAsync(["trigger", "order", KEY, "add", line, "--at", "2099-01-01T00:00:00Z"])
  inspected = JSON.parse(await dev.shemAsync(["inspect", "order", KEY, "--json"]))
  timed = (JSON.parse(await dev.shemAsync(["calls", "order", KEY, "--kind", "timed", "--json"])) as { calls: ReadonlyArray<ListedCall> }).calls
  // (a harness actor, played: inspect of support s-1 with a prompt running and a tool call held)
  const base = tableOf("shem-sqlite")
  const support: Table = {
    ...base, id: "shem-sqlite-support",
    routes: [
      { name: "inspect", method: "GET", match: `^/support/${SUPPORT}$`, answer: { status: 200, body: {
        actor: "support", key: SUPPORT, turn: 7, readable: true, state: HARNESS, mode: null,
        calls: [{ slot: "tool", key: "c2", target: "fn/escalate", handle: "r-9" }],
        serving: [{ handle: PROMPT, method: "prompt", caller: "external" }], timers: [], outbox: [],
        // (ticket 551: a loop harness's spend, as Shem's 513 serves it)
        spend: { unit: "steps", limit: 16, prompts: [{ handle: PROMPT, steps: 3 }] }
      } as never } },
      // (ticket 551: a harness with no `spend` key, as a harness that is no loop harness inspects)
      { name: "inspect", method: "GET", match: `^/support/${PLAIN}$`, answer: { status: 200, body: {
        actor: "support", key: PLAIN, turn: 2, readable: true, state: HARNESS, mode: null, calls: [],
        serving: [{ handle: "p-plain", method: "prompt", caller: "external" }], timers: [], outbox: []
      } as never } },
      ...base.routes
    ]
  }
  stub = await startStub(support, dev.url, dev.headers)
  stubWeb = await start({ url: stub.url, types: [...dev.types, "support"], headers: {}, port: 0, provider: "sqlite" })
  // (a Cluster form: the order's real inspect, as Cluster's carries it, with no timers)
  const cluster: Table = {
    ...tableOf("shem-cluster"), id: "shem-cluster-order",
    routes: [
      { name: "inspect", method: "GET", match: `^/order/${encodeURIComponent(KEY).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, answer: { status: 200, body: { ...inspected, timers: [] } as never } },
      ...tableOf("shem-cluster").routes
    ]
  }
  clusterStub = await startStub(cluster, dev.url, dev.headers)
  clusterWeb = await start({ url: clusterStub.url, types: dev.types, headers: {}, port: 0, provider: "effect-cluster" })
}, 180_000)
afterAll(async () => {
  await clusterWeb?.close(); await clusterStub?.close(); await stubWeb?.close(); await stub?.close(); await web?.close(); await dev?.stop()
}, 30_000)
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
type Tab = "modes" | "timers" | "outbox" | "graph" | "agent"
const tabOf = (at: Tab, type = "order", key = KEY, provider: "sqlite" | "effect-cluster" = "sqlite", url = dev.url) =>
  overIo(HtmlPlay.make(WebActorDetail, { type, key, at, active: true, rows: 40, width: 180, provider, url }))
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
const textOf = (root: Root) => root.all(Locator.attr("role", "tabpanel")).map((e) => Locator.textOf(e)).join(" ")
const rowsOf = (root: Root) => root.all(Locator.attr("data-row")).map((e) => String(e.attrs["data-row"]))

describe("the detail's Modes, Timers, Outbox, Graph and Agent tabs over shem dev and the web backend", () => {
  it.live("Timers draws the timers shem inspect shows, each by the reference shem calls --kind timed lists; Cancel disabled with its reason (#216)", () =>
    Effect.gen(function*() {
      const play = (yield* tabOf("timers")) as unknown as Play
      const drawn = yield* until(() => rowsOf(play.root), (r) => r.length > 0, "the timers drawn")
      const refs = inspected.timers.map((t) => t.timer ?? `${t.at} ${t.method}`)
      assert.isAbove(refs.length, 0, "the trigger set a timer (not vacuous)")
      assert.deepStrictEqual(drawn, refs)
      for (const t of inspected.timers.filter((t) => t.timer !== undefined)) {
        assert.isTrue(timed.some((c) => c.timer?.timer === t.timer), `shem calls --kind timed lists ${t.timer}`)
      }
      const cancel = play.root.all(Locator.attr("data-action", "cancel-timer"))
      assert.lengthOf(cancel, refs.length)
      assert.deepStrictEqual([cancel[0].attrs.disabled, cancel[0].attrs.title], ["", T.timers.cancelOff])
    }).pipe(Effect.provide(layerThrough(web)), Effect.scoped))

  it.live("Modes, Outbox and Graph draw what the order's inspect holds", () =>
    Effect.gen(function*() {
      assert.isNull(inspected.mode, "the shop's order is in no mode")
      const modes = (yield* tabOf("modes")) as unknown as Play
      yield* until(() => textOf(modes.root), (t) => t.includes(T.modes.none), "Modes: no mode")
      assert.include(textOf(modes.root), T.modes.degraded.definition(511), "the definition's modes said missing (#511)")
      assert.deepStrictEqual(inspected.outbox, [])
      const outbox = (yield* tabOf("outbox")) as unknown as Play
      yield* until(() => textOf(outbox.root), (t) => t.includes(T.outbox.none), "Outbox: every wire delivered")
      const graph = (yield* tabOf("graph")) as unknown as Play
      const want = inspected.calls.length + inspected.serving.length + inspected.outbox.length
      if (want === 0) yield* until(() => textOf(graph.root), (t) => t.includes(T.graph.none), "Graph: no neighbour")
      else yield* until(() => rowsOf(graph.root).length, (n) => n === want, "Graph: each neighbour")
      // (ticket 550: the order's static graph, as shem dev's own `GET /order?permissions` answers it, each kind by its
      //  label: the names it declares, or that it declares none)
      const route = yield* Effect.promise(async () => await (await fetch(`${dev.url}/order?permissions`, { headers: dev.headers })).json() as Record<"functions" | "calls" | "creates" | "core", ReadonlyArray<string>>)
      const S = T.graph.statics
      yield* until(() => textOf(graph.root), (t) => t.includes(S.caption("order")) && t.includes(S.kinds.core), "Graph: the static graph read")
      const text = textOf(graph.root)
      assert.notInclude(text, S.reading)
      for (const kind of ["functions", "calls", "creates", "core"] as const) {
        assert.include(text, S.kinds[kind])
        if (route[kind].length === 0) assert.include(text, S.none(kind), `${kind}: declares none`)
        else for (const name of route[kind]) assert.include(text, name, `${kind}: ${name}`)
      }
    }).pipe(Effect.provide(layerThrough(web)), Effect.scoped))

  it.live("Agent draws a harness's transcript, the prompt running and the tool call it holds", () =>
    Effect.gen(function*() {
      const play = (yield* tabOf("agent", "support", SUPPORT, "sqlite", stub.url)) as unknown as Play
      const entries = yield* until(() => play.root.all(Locator.attr("data-entry")).map((e) => String(e.attrs["data-role"])), (r) => r.length === 4, "the transcript")
      assert.deepStrictEqual(entries, ["user", "assistant", "tool", "assistant"])
      const text = textOf(play.root)
      for (const said of [T.agent.running(1), "fn/escalate"]) assert.include(text, said)
      assert.lengthOf(play.root.all(Locator.attr("data-action", "interrupt-prompt")), 1, "Interrupt, a prompt running")
      const order = (yield* tabOf("agent")) as unknown as Play
      yield* until(() => textOf(order.root), (t) => t.includes(T.agent.notHarness), "an order: not a harness")
    }).pipe(Effect.provide(layerThrough(stubWeb)), Effect.scoped))

  describe("degraded", () => {
    it.live("on a Cluster form (#331's stub), Timers says why its timers are missing (#263)", () =>
      Effect.gen(function*() {
        const play = (yield* tabOf("timers", "order", KEY, "effect-cluster", clusterStub.url)) as unknown as Play
        yield* until(() => textOf(play.root), (t) => t.includes(T.timers.cluster), "the Cluster note")
        assert.include(textOf(play.root), T.timers.none)
      }).pipe(Effect.provide(layerThrough(clusterWeb)), Effect.scoped))

    ;(FULL ? it.live : it.live.skip)("on a throwaway Cluster server (shem-cluster's harness, under npm run properties), the same", () =>
      Effect.gen(function*() {
        const app: ClusterApp = yield* Effect.acquireRelease(Effect.promise(() => startCluster(1)), (a) => Effect.promise(() => a.stop()))
        const on: Running = yield* Effect.acquireRelease(Effect.promise(() => start({ url: app.url, types: app.types, headers: app.headers, port: 0, provider: "effect-cluster" })),
          (r) => Effect.promise(() => r.close()))
        yield* Effect.gen(function*() {
          const play = (yield* tabOf("timers", app.types[0]!, app.keys[0]!, "effect-cluster", app.url)) as unknown as Play
          yield* until(() => textOf(play.root), (t) => t.includes(T.timers.cluster), "the Cluster note")
        }).pipe(Effect.provide(layerThrough(on)))
      }).pipe(Effect.scoped), hookMs(180_000))
  })

  describe("timer cancel", () => {
    it.todo("x on a triggered call's timer opens the Cancel dialog and cancels it, as shem timers cancel does (lands with #216)")
  })
  describe("modes path", () => {
    it.todo("v lists the modes it passed through, each with the turns it stayed, from the turn journal (lands with #240)")
  })
  describe("cluster timers", () => {
    it.todo("on Cluster, Timers lists the timers shem calls --kind timed lists (lands with #263)")
  })
  describe("modes from the definition", () => {
    it.todo("Modes draws the type's modes and transitions, the current one lit (lands with #511)")
  })
  // (the static graph landed with ticket 550: "Modes, Outbox and Graph draw what the order's inspect holds" reads it
  //  over shem dev's own route; the same on a real Golem type is test/golem/actor-detail.test.ts)
  // (ticket 551: the reader over the real client and the web backend, against the stub's inspect; the same on a real
  //  Golem loop harness is test/golem/actor-detail.test.ts, under npm run properties)
  describe("spend", () => {
    it.live("Agent's budget bar shows each running prompt's steps of the limit, by its handle; no spend key says no step budget", () =>
      Effect.gen(function*() {
        const play = (yield* tabOf("agent", "support", SUPPORT, "sqlite", stub.url)) as unknown as Play
        const meters = yield* until(() => play.root.all(Locator.attr("role", "meter")).map((e) => [e.attrs["aria-label"], e.attrs["aria-valuenow"], e.attrs["aria-valuemax"]]),
          (m) => m.length > 0, "the budget bar")
        assert.deepStrictEqual(meters, [[PROMPT, "3", "16"]])
        assert.include(textOf(play.root), "3 of 16 steps")
        assert.notInclude(textOf(play.root), "#513")
        const plain = (yield* tabOf("agent", "support", PLAIN, "sqlite", stub.url)) as unknown as Play
        yield* until(() => textOf(plain.root), (t) => t.includes("no step budget"), "no step budget")
        assert.lengthOf(plain.root.all(Locator.attr("role", "meter")), 0)
      }).pipe(Effect.provide(layerThrough(stubWeb)), Effect.scoped))
  })
})
