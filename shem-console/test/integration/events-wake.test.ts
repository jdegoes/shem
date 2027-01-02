// Ticket 575, integration: while the events stream waits to be asked again after a try Shem did not answer at all,
// another read that Shem answers ends the wait early, so the stream is asked at once (decision 1282). A wake is that
// wait's own try: the tries and their waits go on as counted, and a wait ends early at most once. So reads that keep
// answering while `?events` gets no answer run out the tries and end lost, asking `?events` no more than the tries
// allow; and a Shem that is back is heard at the next read, not after the rest of a long wait. (After a 5xx, Shem
// answered: a read is no news, and the waits are as counted; test/system/web/events-down.walk.ts.) Both readers: the terminal's client (src/core/client.ts,
// `HttpOptions.wake`) and the web backend's feed (src/web/feeds.ts, `wake`, from its proxy's answers).
import { afterEach, assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Layer, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { createServer, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { connectionAtom } from "../../src/core/atoms.ts"
import * as ShemClient from "../../src/core/client.ts"
import { start, type Running } from "../../src/web/server.ts"
import { sseEvents } from "../../src/web/sse.ts"
import { installEventSource } from "../fixture/event-source.ts"

/** The first wait short (after a cut, which a read does not wake), then long ones: a try sooner than these was woken. */
const WAITS = [50, 5_000, 5_000, 5_000]
/** The tries that get no answer: each sent twice, as every request on a connection lost before an answer (ticket 398). */
const UNANSWERED = WAITS.length

/** The test's Shem: the first `?events` answered with a line and cut, the next given no answer at all (its socket
 *  closed) until `back()`, then held open with one line; every other path a list. */
const upstream = async () => {
  const asked: Array<number> = []
  const open = new Set<ServerResponse>()
  let up = false
  const server: Server = createServer((req, res) => {
    open.add(res)
    res.on("close", () => open.delete(res))
    if (!(req.url ?? "").startsWith("/?events")) { res.writeHead(200, { "content-type": "application/json" }); res.end(`{"actors":[],"next":null}`); return }
    asked.push(Date.now())
    if (asked.length > 1 && !up) { req.socket.destroy(); return }
    res.writeHead(200, { "content-type": "application/x-ndjson" })
    res.write(`${JSON.stringify({ at: new Date(1_798_000_000_000).toISOString(), actor: "counter", key: `create:${asked.length}`, wire: "init" })}\n`)
    if (asked.length === 1) setTimeout(() => res.end(), 50)
  })
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, back: () => { up = true },
    stop: () => new Promise<void>((go) => { for (const r of open) r.destroy(); server.close(() => go()); server.closeAllConnections() })
  }
}
const stops: Array<() => Promise<void>> = []
afterEach(async () => { for (const s of stops.splice(0)) await s() })
const shem = async () => { const u = await upstream(); stops.push(u.stop); return u }

/** Until `done()`, or `ms` pass. */
const until = (done: () => boolean, ms: number) => Effect.gen(function*() {
  const end = Date.now() + ms
  while (!done() && Date.now() < end) yield* Effect.sleep("20 millis")
})

describe("the terminal's client: a read answering wakes the stream's wait (ticket 575)", () => {
  const layer = (url: string) => ShemClient.httpTracked({ connection: { url, types: ["counter"] }, base: url, retryMs: WAITS })
    .pipe(Layer.provideMerge(AtomRegistry.layer))

  it.live("reads answering while ?events gets no answer: the tries run out, ?events asked no more than they allow, and lost", () => Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem())
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* ShemClient.ShemClient
      const registry = yield* AtomRegistry.AtomRegistry
      const fiber = yield* Effect.forkScoped(Stream.runDrain(client.events({})))
      const started = Date.now()
      let reads = 0
      while (fiber.pollUnsafe() === undefined && Date.now() - started < 10_000) {
        yield* Effect.exit(client.actors("counter", { limit: 1, after: null }))
        reads++
        yield* Effect.sleep("20 millis")
      }
      const exit = yield* Fiber.await(fiber).pipe(Effect.timeout("1 second"))
      assert.isTrue(Exit.isFailure(exit), "the stream fails once its tries are spent")
      assert.isBelow(Date.now() - started, 5_000, "each wait ended early by a read, not after its 5 s")
      assert.strictEqual(u.asked.length, 1 + 2 * UNANSWERED, `asked once, then once a try (sent twice), across ${reads} reads`)
      assert.strictEqual(registry.get(connectionAtom).state, "lost")
    }).pipe(Effect.provide(layer(u.url))))
  }), 20_000)

  it.live("a Shem that is back is heard at the next read, not after the wait", () => Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem())
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* ShemClient.ShemClient
      const registry = yield* AtomRegistry.AtomRegistry
      yield* Effect.forkScoped(Stream.runDrain(client.events({})))
      // (past the cut's short wait: a try unanswered, and the stream in its long wait)
      yield* until(() => u.asked.length >= 3 && registry.get(connectionAtom).state === "reconnecting", 3_000)
      yield* Effect.sleep("50 millis")
      assert.deepStrictEqual([u.asked.length, registry.get(connectionAtom).state], [3, "reconnecting"])
      u.back()
      const read = Date.now()
      // (an answer of Shem's, whatever it says: this list's is not a page the client decodes)
      yield* Effect.exit(client.actors("counter", { limit: 1, after: null }))
      yield* until(() => registry.get(connectionAtom).state === "connected", 3_000)
      assert.strictEqual(registry.get(connectionAtom).state, "connected")
      assert.isBelow(Date.now() - read, 2_000, "asked at once, not after the 5 s wait")
      assert.strictEqual(u.asked.length, 1 + 2 + 1, "the cut stream, one try unanswered (sent twice), the woken one")
    }).pipe(Effect.provide(layer(u.url))))
  }), 20_000)
})

describe("the web backend's feed: a read it proxies wakes its upstream's wait (ticket 575)", () => {
  const webs: Array<Running> = []
  afterEach(async () => { for (const w of webs.splice(0)) await w.close() })
  const behind = async (url: string) => {
    const web = await start({ url, types: ["counter"], headers: {}, port: 0, name: "quiet", provider: "sqlite", feeds: { heartbeatMs: 100, retryMs: WAITS } })
    webs.push(web)
    const first = await fetch(web.url, { redirect: "manual" })
    const cookie = first.headers.get("set-cookie")!.split(";")[0]!
    const read = () => fetch(`${web.origin}/connections/quiet/shem/counter?limit=1`, { headers: { cookie } }).then((r) => r.text())
    return { cookie, events: `${web.origin}/connections/quiet/events`, read }
  }
  const onPage = (page: { readonly cookie: string; readonly events: string }) => Effect.gen(function*() {
    const undo = installEventSource(page.cookie)
    yield* Effect.addFinalizer(() => Effect.sync(undo))
    const registry = AtomRegistry.make()
    const fiber = yield* Effect.forkScoped(Stream.runDrain(sseEvents(page.events, ShemClient.streamHooks(registry))({})))
    return { registry, fiber }
  })

  it.live("reads answering while ?events gets no answer: the feed's tries run out, ?events asked no more than they allow", () => Effect.scoped(Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem())
    const page = yield* Effect.promise(() => behind(u.url))
    const f = yield* onPage(page)
    const started = Date.now()
    while (f.fiber.pollUnsafe() === undefined && Date.now() - started < 10_000) {
      yield* Effect.promise(page.read)
      yield* Effect.sleep("20 millis")
    }
    assert.isDefined(f.fiber.pollUnsafe(), "the page's stream ends once the feed's tries are spent")
    assert.isBelow(Date.now() - started, 5_000, "each wait ended early by a read, not after its 5 s")
    assert.isAtMost(u.asked.length, 1 + 2 * UNANSWERED, "no more than the tries allow")
    assert.isAtLeast(u.asked.length, 1 + UNANSWERED)
  })), 20_000)

  it.live("a Shem that is back is heard at the next read, not after the wait", () => Effect.scoped(Effect.gen(function*() {
    const u = yield* Effect.promise(() => shem())
    const page = yield* Effect.promise(() => behind(u.url))
    const f = yield* onPage(page)
    yield* until(() => u.asked.length >= 2 && f.registry.get(connectionAtom).state === "reconnecting", 3_000)
    yield* Effect.sleep("100 millis")
    assert.strictEqual(f.registry.get(connectionAtom).state, "reconnecting")
    const waiting = u.asked.length
    u.back()
    const read = Date.now()
    yield* Effect.promise(page.read)
    yield* until(() => f.registry.get(connectionAtom).state === "connected", 3_000)
    assert.strictEqual(f.registry.get(connectionAtom).state, "connected")
    assert.isBelow(Date.now() - read, 2_000, "asked at once, not after the 5 s wait")
    assert.strictEqual(u.asked.length, waiting + 1, "the woken try, once")
  })), 20_000)
})
