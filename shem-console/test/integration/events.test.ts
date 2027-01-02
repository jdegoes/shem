// Ticket 221, integration: the Events screen over the real Shem client, through the web backend, as the page reads
// it: Shem's own requests through `/connections/<name>/shem` and the tail through the backend's server-sent stream
// (`/connections/<name>/events`, src/web/sse.ts, with test/fixture/event-source.ts as Node's EventSource). Against
// #331's throwaway `shem dev` SQLite app with the sample shop: turns the test makes reach the tail, a dropped stream
// resumes without loss, and the filter applies. On #331's capability stub with no stream, in front of the plain app:
// Cluster's tail polls `inspect` within C11's budget (the stub counts the requests), and Golem's shows its unsupported
// state and polls nothing. Then a describe block each for #249, #262, #264 and #265.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import type { ConnectionInfo } from "../../src/core/domain.ts"
import { BUDGET, pollPlan } from "../../src/core/live.ts"
import { coreLayer } from "../../src/core/services.ts"
import { type Running, start } from "../../src/web/server.ts"
import { settingsLayerAt } from "../../src/web/settings-client.ts"
import { sseEvents } from "../../src/web/sse.ts"
import { WebConsole } from "../../src/web/views.ts"
import { type Stub, startStub, tableOf } from "../fixture/capability-stub.ts"
import { dropAll, installEventSource, NodeEventSource } from "../fixture/event-source.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"

type Provider = NonNullable<ConnectionInfo["provider"]>
interface Behind { readonly web: Running; readonly name: string; readonly info: ConnectionInfo; readonly cookie: string }

/** The backend in front of `url`, and a session on it. */
const behind = async (url: string, types: ReadonlyArray<string>, headers: Readonly<Record<string, string>>, name: string, provider: Provider): Promise<Behind> => {
  const web = await start({ url, types, headers, port: 0, name, provider })
  const first = await fetch(web.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  return { web, name, cookie, info: { name, url, types, production: false, provider } }
}

/** The page's client: Shem's routes and the events stream, both through the backend, as src/web/browser.ts makes it. */
const layerOf = (b: Behind) => {
  const at = `${b.web.origin}/connections/${b.name}`
  const http = ShemClient.make({ connection: { url: b.info.url, types: b.info.types, provider: b.info.provider }, base: `${at}/shem`, headers: { cookie: b.cookie } })
  return coreLayer.pipe(
    Layer.provideMerge(Layer.succeed(ShemClient.ShemClient, { ...http, events: sseEvents(`${at}/events`) })),
    // (Connect's settings, ticket 197: the frame's capability map, through the backend)
    Layer.provideMerge(settingsLayerAt({ base: b.web.origin, headers: { cookie: b.cookie } })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )
}

const sleep = (ms: number) => Effect.sleep(`${ms} millis`)
type Play = { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<Locator.Node> } }
interface Drawn { readonly actor: string; readonly wire: string; readonly method: string; readonly handle: string; readonly end: string; readonly text: string }
/** The rows drawn, by their cells (TIME, ACTOR, WIRE, METHOD, HANDLE, END). */
/** (the Events grid's rows only: the Actors list stays mounted, hidden, under the screen) */
const rowsOf = (play: Play): ReadonlyArray<Drawn> => play.root.all(Locator.inside(HtmlLocator.role("grid", { name: "Events" }), Locator.attr("data-row"))).map((n) => {
  const [, actor = "", wire = "", method = "", handle = "", end = ""] = (n.children ?? []).map((c) => Locator.textOf(c))
  return { actor, wire, method, handle, end, text: [actor, wire, method, handle, end].join(" | ") }
})
const textsOf = (play: Play, l: Locator.Locator) => play.root.all(l).map((n) => Locator.textOf(n))

/** Calls `call` every half second, settling between, until `done` reads true of what is drawn (a call made before
 *  the stream listens is not one it delivers, so no fixed wait), dying after `n` calls. */
const until = <P extends Play>(play: P, call: () => Promise<unknown>, done: () => boolean, what: string, n = 60, why: () => string = () => "") =>
  Effect.gen(function*() {
    for (let i = 0; ; i++) {
      yield* settledIo()
      if (done()) return
      if (i === n) return yield* Effect.die(new Error(`${what}: not after ${n} calls${why() === "" ? "" : ` (${why()})`}; drawn: ${JSON.stringify(rowsOf(play).slice(0, 5))}`))
      yield* Effect.promise(call)
      yield* sleep(500)
    }
  })

let shop: Dev, plain: Dev
let undo: () => void
beforeAll(async () => {
  ;[shop, plain] = await Promise.all([startDev({ seed: "shop" }), startDev()])
}, 120_000)
afterAll(async () => { undo?.(); await Promise.all([shop?.stop(), plain?.stop()]) }, 30_000)

describe("Events over shem dev with the sample shop, through the backend", () => {
  let b: Behind
  let order: string
  beforeAll(async () => {
    b = await behind(shop.url, shop.types, shop.headers, "shop", "sqlite")
    undo = installEventSource(b.cookie)
    // (an order's key as the HTTP surface takes it: `shem actors`')
    order = (JSON.parse(await shop.shemAsync(["actors", "order", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  }, 30_000)
  afterAll(async () => { await b?.web.close() })
  const add = () => shop.post(`/order/${encodeURIComponent(order)}/add`, { sku: "tea", qty: 1, price: "1.50" })

  it.live("turns made by the test reach the tail through the server-sent stream, newest first", () =>
    Effect.gen(function*() {
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Events()], width: 160, height: 40, connection: b.info }))
      const mine = () => rowsOf(play).filter((r) => r.actor === `order ${order}`)
      yield* until(play, add, () => mine().some((r) => r.wire === "invoke" && r.method === "add") && mine().some((r) => r.wire === "end"), "an add and its end reached the tail")
      // (newest first: an add's end is drawn above its invoke)
      const rows = mine()
      const handle = rows.find((r) => r.wire === "end")!.handle
      assert.isBelow(rows.findIndex((r) => r.handle === handle && r.wire === "end"), rows.findIndex((r) => r.handle === handle && r.wire === "invoke"), "its end above its invoke")
      yield* play.expect(Locator.text(/^showing [\d ]+ of [\d ]+ in the last minute$/)).toExist()
      yield* play.expect(Locator.text(/^● live · \d+ wires\/s$/)).toExist()
      assert.isTrue(NodeEventSource.connections.some((c) => c.url.endsWith(`/connections/${b.name}/events`)), "read through the backend's stream")
    }).pipe(Effect.provide(layerOf(b)), Effect.scoped), 90_000)

  it.live("a dropped stream resumes from its last event: the calls made while it was down arrive, none twice", () =>
    Effect.gen(function*() {
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Events()], width: 160, height: 80, connection: b.info }))
      yield* until(play, add, () => rowsOf(play).length > 0, "the first wires")
      const before = NodeEventSource.connections.length
      // (the quick retry put back however the wait ends, a failure or an interruption too: `Effect.ensuring`, not a
      // `finally`, which a failed `yield*` skips, ticket 639)
      NodeEventSource.retryMs = 1500
      yield* Effect.gen(function*() {
        dropAll()
        // (made while it is down: the backend's feed keeps them for its reader's return)
        for (let i = 0; i < 3; i++) yield* Effect.promise(add)
        const invokes = () => rowsOf(play).filter((r) => r.actor === `order ${order}` && r.wire === "invoke").length
        const had = invokes()
        const back = () => NodeEventSource.connections.length > before
        // (which half did not hold, ticket 486: the stream did not come back, or the calls made while down are not drawn)
        const why = () => [
          back() ? `reconnected: ${NodeEventSource.connections.length - before} new connection(s)` : `no reconnect: ${NodeEventSource.connections.length} connection(s), ${before} before the drop`,
          `invokes drawn: ${invokes()}, expected at least ${had + 3} (${had} before the drop, 3 made while down), ${rowsOf(play).length} rows drawn`
        ].join("; ")
        yield* until(play, async () => {}, () => back() && invokes() >= had + 3, "the calls made while down", 30, why)
      }).pipe(Effect.ensuring(Effect.sync(() => { NodeEventSource.retryMs = 100 })))
      const back = NodeEventSource.connections.slice(before)
      assert.isTrue(back.some((c) => c.lastEventId !== null), "it came back with Last-Event-ID")
      const seen = rowsOf(play).map((r) => `${r.wire} ${r.handle} ${r.actor}`)
      assert.strictEqual(new Set(seen).size, seen.length, "none twice")
    }).pipe(Effect.provide(layerOf(b)), Effect.scoped), 90_000)

  it.live("the filter applies: to the wires kept at once, and to each that arrives", () =>
    Effect.gen(function*() {
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Events()], width: 160, height: 60, connection: b.info }))
      yield* until(play, add, () => rowsOf(play).some((r) => r.wire === "invoke") && rowsOf(play).some((r) => r.wire === "end"), "invokes and ends")
      yield* play.fire(HtmlLocator.role("textbox", { name: copy.web.events.filter }), "input", { value: "wire:end type:order" })
      yield* settledIo()
      const ends = rowsOf(play)
      assert.isAbove(ends.length, 0)
      for (const r of ends) assert.isTrue(r.wire === "end" && r.actor.startsWith("order "), `only an order's end: ${r.text}`)
      yield* play.expect(Locator.text(new RegExp(`^${ends.length} match$`))).toExist()
      const n = ends.length
      yield* until(play, add, () => rowsOf(play).length > n, "a new end, filtered")
      for (const r of rowsOf(play)) assert.isTrue(r.wire === "end" && r.actor.startsWith("order "), `nothing else arrives past the filter: ${r.text}`)
    }).pipe(Effect.provide(layerOf(b)), Effect.scoped), 90_000)
})

/** The requests a stub served for the screens, less the capability map's own probe (its header, ticket 197). */
const screens = (stub: Stub) => stub.requests.filter((r) => !r.probe)

describe("Events where no stream is served (#331's capability stub)", () => {
  let cluster: Stub, golem: Stub
  let onCluster: Behind, onGolem: Behind
  beforeAll(async () => {
    ;[cluster, golem] = await Promise.all([startStub(tableOf("shem-cluster"), plain.url, plain.headers), startStub(tableOf("shem-golem"), plain.url, plain.headers)])
    ;[onCluster, onGolem] = await Promise.all([
      behind(cluster.url, plain.types, {}, "cluster", "effect-cluster"), behind(golem.url, plain.types, {}, "golem", "golem")])
    undo ??= installEventSource(onCluster.cookie)
  }, 30_000)
  afterAll(async () => { await Promise.all([onCluster?.web.close(), onGolem?.web.close(), cluster?.close(), golem?.close()]) })

  it.live("Cluster: the tail polls inspect within C11's budget, and marks each change of turn", () =>
    Effect.gen(function*() {
      NodeEventSource.cookie = onCluster.cookie
      const counter = (JSON.parse(yield* Effect.promise(() => plain.shemAsync(["actors", "counter", "--json"]))) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Events()], width: 160, height: 40, connection: onCluster.info }))
      const notice = () => textsOf(play, Locator.attr("role", "note"))
      yield* until(play, async () => {}, () => notice().some((t) => t.startsWith("Events are not served by Cluster")), "the poll's notice", 20)
      const t0 = Date.now()
      const watched = Number(/polling inspect of (\d+) actors?/.exec(notice()[0]!)![1])
      const plan = pollPlan(watched)
      assert.strictEqual(plan._tag, "Poll")
      if (plan._tag !== "Poll") return
      assert.isAtMost(plan.readsPerMinute, BUDGET.readsPerMinute, "C11's budget")
      yield* until(play, () => plain.post(`/counter/${encodeURIComponent(counter)}/add`, { by: 1 }),
        () => rowsOf(play).some((r) => r.actor === `counter ${counter}` && r.wire === "polled" && /^turn \d+ → \d+$/.test(r.end)), "a polled change", 40)
      const elapsed = Date.now() - t0
      // (every actor watched once a pass, the first pass at once, a pass each interval: none more)
      const inspects = screens(cluster).filter((r) => r.route === "inspect")
      const passes = 1 + Math.ceil((Date.now() - inspects[0]!.at) / plan.everyMs)
      assert.isAtMost(inspects.length, watched * passes, `${inspects.length} inspects over ${watched} actors in ${elapsed} ms, every ${plan.everyMs} ms`)
      assert.isAtLeast(inspects.length, 2 * watched, "two passes at least: the baseline and the change")
      assert.strictEqual(screens(cluster).filter((r) => r.route === "events").length, 1, "the stream was asked once")
    }).pipe(Effect.provide(layerOf(onCluster)), Effect.scoped), 120_000)

  it.live("Golem: the unsupported state, and nothing polled", () =>
    Effect.gen(function*() {
      NodeEventSource.cookie = onGolem.cookie
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Events()], width: 160, height: 40, connection: onGolem.info }))
      yield* until(play, async () => {}, () => play.root.all(HtmlLocator.role("region", { name: copy.events.unsupported.golem.title })).length > 0, "the unsupported state", 20)
      yield* play.expect(HtmlLocator.role("grid", { name: "Events" })).toBeAbsent()
      const at = golem.requests.length
      yield* sleep(3000)
      yield* settledIo()
      // (no inspect at all, the capability map's included: on Golem it inspects no actor, decision 986)
      assert.deepStrictEqual(golem.requests.filter((r) => r.route === "inspect"), [], "no inspect")
      assert.deepStrictEqual(golem.requests.slice(at).filter((r) => r.route === "events" || r.route === "inspect"), [], "nothing asked after")
      assert.strictEqual(screens(golem).filter((r) => r.route === "events").length, 1)
    }).pipe(Effect.provide(layerOf(onGolem)), Effect.scoped), 60_000)
})

describe("#249, richer events (S8)", () => {
  it.todo("a wire's sender, its attempt and its version reach the tail's columns, once Shem's events carry them")
})
describe("#262, Cluster's tail", () => {
  it.todo("on Cluster serving events, the tail streams instead of polling")
})
describe("#264, Cloudflare's tail", () => {
  it.todo("on Cloudflare, a tail across objects without --wrangler")
})
describe("#265, Golem's tail", () => {
  it.todo("on Golem, a tail across actors in place of the unsupported state")
})
