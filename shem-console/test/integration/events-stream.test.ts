// Ticket 559, integration: the console's two readers of Shem's `?events`, against a small Shem of the test's own
// (a Node server that answers the stream as each case needs): the terminal's client (src/tui/client.ts's layer,
// src/core/client.ts) and the web backend's feed (src/web/feeds.ts) as the page reads it (src/web/sse.ts, with
// test/fixture/event-source.ts as Node's EventSource).
//
// - A stream silent past the runtime's body timeout stays open. Node's is 300 s; the test shortens it through undici's
//   global dispatcher, the one every `fetch` in this process takes unless it is given its own, to 300 ms.
// - A stream the server ends is asked again with backoff: `reconnecting`, then connected, with the gap named.
// - A server that stays down reads `lost` after the tries, with the last one's reason.
import { afterAll, afterEach, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Layer, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { createServer, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici"
import { connectionAtom, type ConnectionState } from "../../src/core/atoms.ts"
import * as ShemClient from "../../src/core/client.ts"
import type { ShemEvent } from "../../src/core/domain.ts"
import { clientLayer } from "../../src/tui/client.ts"
import { type Running, start } from "../../src/web/server.ts"
import { sseEvents } from "../../src/web/sse.ts"
import { installEventSource } from "../fixture/event-source.ts"

/** How the test's Shem answers `?events`: each answer a line, then held open, or ended after 100 ms; `down` closes
 *  the server with the first answer's end, so each try after it is refused. */
type Mode = "silent" | "close-once" | "down"
interface Upstream { readonly url: string; readonly asked: Array<number>; readonly stop: () => Promise<void> }

const line = (n: number) => `${JSON.stringify({ at: new Date(1_798_000_000_000 + n * 1000).toISOString(), actor: "counter", key: `create:${n}`, wire: "init" })}\n`

const upstream = async (mode: Mode): Promise<Upstream> => {
  const asked: Array<number> = []
  const open = new Set<ServerResponse>()
  const server: Server = createServer((req, res) => {
    if (!(req.url ?? "").startsWith("/?events")) { res.writeHead(404, { "content-type": "application/json" }); res.end(`{"error":"not here"}`); return }
    asked.push(Date.now())
    open.add(res)
    res.on("close", () => open.delete(res))
    res.writeHead(200, { "content-type": "application/x-ndjson" })
    res.write(line(asked.length))
    if (mode === "silent" || (mode === "close-once" && asked.length > 1)) return
    setTimeout(() => {
      if (mode === "down") { server.close(); server.closeAllConnections() }
      res.end()
    }, 100)
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url, asked,
    stop: () => new Promise<void>((go) => { for (const r of open) r.destroy(); server.close(() => go()); server.closeAllConnections() })
  }
}

// (the runtime's body timeout, shortened: every `fetch` here that is not given a dispatcher of its own takes this one)
let before: ReturnType<typeof getGlobalDispatcher>
beforeAll(() => { before = getGlobalDispatcher(); setGlobalDispatcher(new Agent({ bodyTimeout: 300 })) })
afterAll(() => { setGlobalDispatcher(before) })

const stops: Array<() => Promise<void>> = []
afterEach(async () => { for (const s of stops.splice(0)) await s() })
const shem = async (mode: Mode) => { const u = await upstream(mode); stops.push(u.stop); return u }

/** The states the connection Atom passes through, in order, repeats folded. */
const watched = (registry: AtomRegistry.AtomRegistry) => {
  const seen: Array<ConnectionState> = []
  const note = () => { const s = registry.get(connectionAtom); if (seen.at(-1)?.state !== s.state) seen.push(s) }
  note()
  registry.subscribe(connectionAtom, note)
  return { seen, states: () => seen.map((s) => s.state) }
}

/** `events({})` read in the background, in the case's scope, and the connection Atom watched. */
const following = Effect.gen(function*() {
  const registry = yield* AtomRegistry.AtomRegistry
  const client = yield* ShemClient.ShemClient
  const watch = watched(registry)
  const got: Array<ShemEvent> = []
  const fiber = yield* Effect.forkScoped(Stream.runForEach(client.events({}), (e) => Effect.sync(() => { got.push(e) })))
  return { registry, watch, got, fiber }
})
/** A case run under `layer`, its scope closing (and its stream with it) when it ends. */
const under = <A, E>(layer: Layer.Layer<ShemClient.ShemClient | AtomRegistry.AtomRegistry>, body: Effect.Effect<A, E, ShemClient.ShemClient | AtomRegistry.AtomRegistry | import("effect").Scope.Scope>) =>
  Effect.scoped(body).pipe(Effect.provide(layer))
const tracked = (url: string) => ShemClient.httpTracked({ connection: { url, types: ["counter"] }, base: url, retryMs: [50, 50, 50] }).pipe(Layer.provideMerge(AtomRegistry.layer))

describe("the terminal's events stream (ticket 559)", () => {
  it.live("stays open while Shem says nothing, past the runtime's body timeout", () => Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem("silent"))
    yield* under(clientLayer({ url: u.url, types: ["counter"], headers: {} }), Effect.gen(function*() {
    const f = yield* following
    yield* Effect.sleep("1500 millis")
    assert.isUndefined(f.fiber.pollUnsafe(), `the stream ended: ${JSON.stringify(f.registry.get(connectionAtom))}`)
    assert.deepStrictEqual(f.watch.states().at(-1), "connected", JSON.stringify(f.watch.seen))
    assert.strictEqual(u.asked.length, 1, "asked once")
    assert.strictEqual(f.got.length, 1)
    }))
  }), 20_000)

  it.live("a stream Shem ends is asked again: reconnecting, then connected, with the gap named", () => Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem("close-once"))
    yield* under(tracked(u.url), Effect.gen(function*() {
    const f = yield* following
    yield* Effect.sleep("1000 millis")
    assert.isUndefined(f.fiber.pollUnsafe(), "the stream goes on")
    assert.strictEqual(u.asked.length, 2, "asked again once")
    assert.deepStrictEqual(f.got.map((e) => e.key), ["create:1", "create:2"], "the wires after the reconnect are read")
    assert.deepStrictEqual(f.watch.states().slice(-3), ["connected", "reconnecting", "connected"], JSON.stringify(f.watch.seen))
    const now = f.registry.get(connectionAtom)
    assert.isDefined(now.gap)
    assert.isAtMost(now.gap!.from, now.gap!.to)
    assert.isAtLeast(now.gap!.to - now.gap!.from, 40, "from the loss to the answer, a wait apart")
    }))
  }), 20_000)

  it.live("a Shem that stays down reads lost after the tries, with the last one's reason", () => Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem("down"))
    yield* under(tracked(u.url), Effect.gen(function*() {
    const f = yield* following
    const exit = yield* Fiber.await(f.fiber).pipe(Effect.timeout("10 seconds"))
    assert.isTrue(Exit.isFailure(exit), "the stream fails")
    const now = f.registry.get(connectionAtom)
    assert.strictEqual(now.state, "lost")
    assert.include(now.message ?? "", u.url, "the reason is the last try's: its request was not answered")
    assert.notInclude(now.message ?? "", "Shem ended it")
    assert.deepStrictEqual(f.watch.states().slice(-3), ["connected", "reconnecting", "lost"], JSON.stringify(f.watch.seen))
    assert.strictEqual(u.asked.length, 1)
    }))
  }), 20_000)
})

interface Page { readonly web: Running; readonly events: string; readonly cookie: string }
const webs: Array<Running> = []
afterEach(async () => { for (const w of webs.splice(0)) await w.close() })
/** The backend in front of `url`, and a session on it; its heartbeat every 100 ms, so the page's own stream is never
 *  silent past the shortened timeout. */
const behind = async (url: string): Promise<Page> => {
  const web = await start({ url, types: ["counter"], headers: {}, port: 0, name: "quiet", provider: "sqlite", feeds: { heartbeatMs: 100, retryMs: [50, 50, 50] } })
  webs.push(web)
  const first = await fetch(web.url, { redirect: "manual" })
  const cookie = first.headers.get("set-cookie")!.split(";")[0]!
  return { web, cookie, events: `${web.origin}/connections/quiet/events` }
}

/** The page's events read in the background, with its hooks writing the connection Atom (src/web/browser.ts). */
const onPage = (page: Page) => Effect.gen(function*() {
  const undo = installEventSource(page.cookie)
  yield* Effect.addFinalizer(() => Effect.sync(undo))
  const registry = AtomRegistry.make()
  const watch = watched(registry)
  const got: Array<ShemEvent> = []
  const fiber = yield* Effect.forkScoped(Stream.runForEach(sseEvents(page.events, ShemClient.streamHooks(registry))({}), (e) => Effect.sync(() => { got.push(e) })))
  return { registry, watch, got, fiber }
})

describe("the web backend's events feed (ticket 559)", () => {
  it.live("stays open while Shem says nothing, past the runtime's body timeout", () => Effect.scoped(Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem("silent"))
    const page = yield* Effect.promise(() => behind(u.url))
    const f = yield* onPage(page)
    yield* Effect.sleep("1500 millis")
    assert.isUndefined(f.fiber.pollUnsafe(), `the stream ended: ${JSON.stringify(f.registry.get(connectionAtom))}`)
    assert.strictEqual(u.asked.length, 1, "the feed asked Shem once")
    assert.strictEqual(f.got.length, 1)
  })), 20_000)

  it.live("a stream Shem ends is asked again: reconnecting, then connected, with the gap named", () => Effect.scoped(Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem("close-once"))
    const page = yield* Effect.promise(() => behind(u.url))
    const f = yield* onPage(page)
    yield* Effect.sleep("1000 millis")
    assert.isUndefined(f.fiber.pollUnsafe(), "the stream goes on")
    assert.strictEqual(u.asked.length, 2, "the feed asked Shem again once")
    assert.deepStrictEqual(f.got.map((e) => e.key), ["create:1", "create:2"])
    assert.deepStrictEqual(f.watch.states().slice(-3), ["connected", "reconnecting", "connected"], JSON.stringify(f.watch.seen))
    const now = f.registry.get(connectionAtom)
    assert.isDefined(now.gap)
    assert.isAtLeast(now.gap!.to - now.gap!.from, 40)
  })), 20_000)

  it.live("a Shem that stays down reads lost after the tries, with the last one's reason", () => Effect.scoped(Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem("down"))
    const page = yield* Effect.promise(() => behind(u.url))
    const f = yield* onPage(page)
    const exit = yield* Fiber.await(f.fiber).pipe(Effect.timeout("10 seconds"))
    assert.isTrue(Exit.isFailure(exit), "the stream fails")
    const error = Exit.isFailure(exit) ? JSON.stringify(exit.cause) : ""
    assert.include(error, "did not answer", "the last try's reason: its request was not answered")
    assert.deepStrictEqual(f.watch.states().filter((s) => s === "reconnecting").length, 1, JSON.stringify(f.watch.seen))
  })), 20_000)
})
