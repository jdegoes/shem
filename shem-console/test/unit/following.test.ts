// Ticket 575, unit: `following` (src/core/client.ts, decision 1282), the helper every view's events go through. A
// spent stream is not ended: it says `Lost` once, with why, and is parked. Only a wake (the user's refresh) asks it
// again, once: refused, one more `Lost` with the new reason; answered, its events go on in order, asked with
// `since`, the time of the first loss, so the gap is named. Reads never ask it. It ends with its scope.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Component } from "effect/ui"
import { Story } from "effect/ui/testing"
import { connectionAtom } from "../../src/core/atoms.ts"
import * as ShemClient from "../../src/core/client.ts"
import { RefreshStreams } from "../../src/core/client.ts"
import { ShemError, type ShemEvent } from "../../src/core/domain.ts"
import { OverviewLogic, OverviewMessage } from "../../src/core/overview.ts"

const event = (n: number): ShemEvent => ({ at: new Date(1_798_000_000_000 + n * 1000).toISOString(), actor: "counter", key: `create:${n}`, wire: "init" })
const lost = (why: string) => new ShemError({ kind: "unreachable", status: null, message: why })

/** A client whose `events` answers each ask with the next of `answers` (a failure, or events then held open), and
 *  whose refresh wakes what is parked. Each ask is recorded with its `since`. */
const scripted = (answers: ReadonlyArray<ShemError | ReadonlyArray<ShemEvent>>) => {
  const asks: Array<number | undefined> = []
  const parked = new Set<() => void>()
  let reads = 0
  const client = {
    connection: { url: "http://shem.test", types: ["counter"] },
    actors: () => Effect.sync(() => { reads++; return { actors: [], next: null } }),
    events: (_scope: unknown, since?: number) => Stream.suspend(() => {
      asks.push(since)
      const answer = answers[asks.length - 1]
      if (answer === undefined) return Stream.never
      return answer instanceof ShemError ? Stream.fail(answer) : Stream.concat(Stream.fromIterable(answer), Stream.never)
    }),
    wakes: (now: () => void) => { parked.add(now); return () => { parked.delete(now) } },
    refresh: () => Effect.sync(() => { for (const now of [...parked]) now() })
  } as unknown as ShemClient.ShemClientShape
  return { client, asks, reads: () => reads, parked }
}

/** `following({}, identity)` read in the background under `client`, what it says collected. */
const follow = (client: ShemClient.ShemClientShape) => Effect.gen(function*() {
  const said: Array<ShemClient.Followed<ShemEvent>> = []
  const fiber = yield* Effect.forkChild(Stream.runForEach(ShemClient.following({}, (s) => s), (f) => Effect.sync(() => { said.push(f) }))
    .pipe(Effect.provide(Layer.succeed(ShemClient.ShemClient, client))))
  return { said, fiber }
})
const settle = Effect.sleep("30 millis")
const tags = (said: ReadonlyArray<ShemClient.Followed<ShemEvent>>) => said.map(ShemClient.followed({ Heard: (e) => `heard ${e.key}`, Lost: (m) => `lost ${m}` }))

describe("following (ticket 575)", () => {
  it.live("spent, Lost; a wake refused, Lost with the new reason; a wake answered, the events in order, asked since the loss", () => Effect.gen(function*() {
    const s = scripted([lost("first: refused"), lost("second: refused"), [event(1), event(2)]])
    const before = Date.now()
    const f = yield* follow(s.client)
    yield* settle
    assert.deepStrictEqual(tags(f.said), ["lost first: refused"])
    assert.strictEqual(s.asks.length, 1)
    assert.strictEqual(s.parked.size, 1, "parked, not ended")
    yield* s.client.refresh!()
    yield* settle
    assert.deepStrictEqual(tags(f.said), ["lost first: refused", "lost second: refused"])
    yield* s.client.refresh!()
    yield* settle
    assert.deepStrictEqual(tags(f.said), ["lost first: refused", "lost second: refused", "heard create:1", "heard create:2"])
    assert.strictEqual(s.asks.length, 3, "one ask per wake")
    const [first, second, third] = s.asks
    assert.isUndefined(first)
    assert.isAtLeast(second!, before)
    assert.strictEqual(third, second, "each ask again is since the first loss")
    assert.isUndefined(f.fiber.pollUnsafe(), "it goes on")
    yield* Fiber.interrupt(f.fiber)
  }))

  it.live("nothing repeats while parked: reads answering ask nothing, and refreshes while an ask is out ask nothing more", () => Effect.gen(function*() {
    const s = scripted([lost("refused")])
    const f = yield* follow(s.client)
    yield* settle
    for (let i = 0; i < 20; i++) yield* s.client.actors("counter", { limit: 1, after: null })
    yield* settle
    assert.strictEqual(s.reads(), 20)
    assert.strictEqual(s.asks.length, 1, "reads never wake it")
    assert.deepStrictEqual(tags(f.said), ["lost refused"], "one Lost, said once")
    // (a refresh wakes it; the ask it makes is held open, so the next refreshes find nothing parked)
    yield* s.client.refresh!()
    yield* s.client.refresh!()
    yield* settle
    yield* s.client.refresh!()
    yield* settle
    assert.strictEqual(s.asks.length, 2, "one ask for the wake, none for the refreshes after it")
    yield* Fiber.interrupt(f.fiber)
  }))

  it.live("a parked stream ends when its client's scope closes", () => Effect.gen(function*() {
    const s = scripted([lost("refused")])
    const scope = yield* Scope.make()
    const client = yield* ShemClient.scopedEvents(s.client).pipe(Scope.provide(scope))
    const f = yield* follow(client)
    yield* settle
    assert.deepStrictEqual(tags(f.said), ["lost refused"])
    yield* Scope.close(scope, Exit.void)
    const exit = yield* Fiber.await(f.fiber).pipe(Effect.timeout("1 second"))
    assert.isTrue(Exit.isSuccess(exit), "it ends, and ends well")
    assert.strictEqual(s.asks.length, 1, "closing asks nothing: the ask it wakes to is empty")
  }))

  it.live("over the terminal's client: a first ask refused is spent at once; a refresh with Shem back is heard, the gap named", () => Effect.gen(function*() {
    let up = false
    let asked = 0
    const fetch = (async (input: string | URL | Request) => {
      if (!String(input).includes("?events")) return new Response(`{"actors":[],"next":null}`, { status: 200, headers: { "content-type": "application/json" } })
      asked++
      if (!up) throw new TypeError("fetch failed")
      return new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode(`${JSON.stringify(event(1))}\n`)) } }), { status: 200, headers: { "content-type": "application/x-ndjson" } })
    }) as typeof globalThis.fetch
    const registry = AtomRegistry.make()
    const layer = ShemClient.httpTracked({ connection: { url: "http://shem.test", types: ["counter"] }, base: "http://shem.test", fetch, retryMs: [5_000] })
      .pipe(Layer.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry)))
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* ShemClient.ShemClient
      const f = yield* follow(client)
      yield* Effect.sleep("100 millis")
      assert.strictEqual(f.said[0]?._tag, "Lost")
      assert.strictEqual(registry.get(connectionAtom).state, "lost")
      // (Shem back: reads answer, and ask nothing; the chip stays lost. A first ask refused is sent twice, as every
      //  request is on a connection lost before any answer: ticket 398)
      const spent = asked
      up = true
      for (let i = 0; i < 5; i++) yield* Effect.exit(client.actors("counter", { limit: 1, after: null }))
      yield* Effect.sleep("50 millis")
      assert.strictEqual(asked, spent, "reads ask nothing")
      assert.strictEqual(registry.get(connectionAtom).state, "lost")
      const refreshed = Date.now()
      yield* client.refresh!()
      yield* Effect.sleep("100 millis")
      assert.strictEqual(asked, spent + 1, "the refresh asked once")
      const now = registry.get(connectionAtom)
      assert.strictEqual(now.state, "connected")
      assert.isDefined(now.gap, "the gap from the loss is named")
      assert.isAtMost(now.gap!.from, refreshed)
      assert.deepStrictEqual(tags(f.said), ["lost " + (f.said[0] as { message: string }).message, "heard create:1"])
      yield* Fiber.interrupt(f.fiber)
    }).pipe(Effect.provide(layer)))
  }))

})

/** The terminal's client over a `fetch` whose first `?events` is answered with a line and ended (a cut, which a read
 *  does not wake), and each ask after it held until `answer()` (Shem's answer, not the request going out). */
const held = () => {
  let events = 0
  const waiting: Array<() => void> = []
  const line = (n: number) => new TextEncoder().encode(`${JSON.stringify(event(n))}\n`)
  const fetch = (async (input: string | URL | Request) => {
    if (!String(input).includes("?events")) return new Response(`{"actors":[],"next":null}`, { status: 200, headers: { "content-type": "application/json" } })
    const n = ++events
    if (n > 1) await new Promise<void>((go) => waiting.push(go))
    return new Response(new ReadableStream({ start: (c) => { c.enqueue(line(n)); if (n === 1) setTimeout(() => { try { c.close() } catch { /* cancelled already */ } }, 20) } }), { status: 200, headers: { "content-type": "application/x-ndjson" } })
  }) as typeof globalThis.fetch
  const registry = AtomRegistry.make()
  const layer = ShemClient.httpTracked({ connection: { url: "http://shem.test", types: ["counter"] }, base: "http://shem.test", fetch, retryMs: [30_000] })
    .pipe(Layer.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry)))
  return { registry, layer, asked: () => events, answer: () => { for (const go of waiting.splice(0)) go() } }
}

describe("the user's refresh (ticket 575)", () => {
  it.live("wakes a stream waiting after a cut, and is complete only once Shem has answered its ask, not once it was sent", () => Effect.gen(function*() {
    const h = held()
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* ShemClient.ShemClient
      yield* Effect.forkScoped(Stream.runDrain(client.events({})))
      while (h.registry.get(connectionAtom).state !== "reconnecting") yield* Effect.sleep("5 millis")
      const refresh = yield* Effect.forkChild(client.refresh!())
      yield* Effect.sleep("100 millis")
      assert.strictEqual(h.asked(), 2, "the wait (30 s) was ended: the stream asked again")
      assert.isUndefined(refresh.pollUnsafe(), "the refresh is not complete while its ask waits on Shem")
      assert.strictEqual(h.registry.get(connectionAtom).state, "reconnecting")
      h.answer()
      const done = yield* Fiber.await(refresh).pipe(Effect.timeout("1 second"))
      assert.isTrue(Exit.isSuccess(done), "complete once Shem answered")
      assert.strictEqual(h.registry.get(connectionAtom).state, "connected")
    }).pipe(Effect.provide(h.layer)))
  }))

  it.live(`completes at the bound (REFRESH_MS, ${ShemClient.REFRESH_MS} ms) when Shem never answers, and leaves the stream as it is`, () => Effect.gen(function*() {
    const h = held()
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* ShemClient.ShemClient
      yield* Effect.forkScoped(Stream.runDrain(client.events({})))
      while (h.registry.get(connectionAtom).state !== "reconnecting") yield* Effect.sleep("5 millis")
      const started = Date.now()
      yield* client.refresh!()
      const took = Date.now() - started
      assert.isAtLeast(took, ShemClient.REFRESH_MS - 50)
      assert.isBelow(took, ShemClient.REFRESH_MS + 1_000)
      assert.strictEqual(h.registry.get(connectionAtom).state, "reconnecting", "not lost for the bound: as it was")
      h.answer()
    }).pipe(Effect.provide(h.layer)))
  }), ShemClient.REFRESH_MS + 10_000)

  it.effect("does not hold input: while a refresh is in flight, other keys and a second R are handled", () => Effect.gen(function*() {
    const s = yield* Story.make(OverviewLogic, { connection: "local", url: "http://127.0.0.1:8787", types: ["order"], active: true, rows: 30, width: 160 })
    s.keepPending("counts")
    const defect = (key: string) => ({ at: "2026-12-30T10:00:00.000Z", actor: "order", key, method: "pay", end: "defect" as const })
    s.send(OverviewMessage.HeardDefect({ connection: "local", defect: defect("arg:o-1") }))
    s.send(OverviewMessage.HeardDefect({ connection: "local", defect: defect("arg:o-2") }))
    s.send(OverviewMessage.RequestedRefresh())
    // (the refresh is in flight, kept unsettled: a move and a second R are handled all the same. It runs
    //  "concurrent", Command's default, so nothing in the runtime holds a message behind it)
    s.keepPending("counts").keepPending(RefreshStreams)
    s.send(OverviewMessage.MovedCursor({ by: 1 }))
    assert.strictEqual(s.model.cursor, 1, "a key while the refresh is in flight")
    s.send(OverviewMessage.RequestedRefresh())
    assert.strictEqual(s.model.generation, 2, "a second R while the first is in flight")
    s.keepPending("counts")
    s.resolve(RefreshStreams, Component.noop)
    s.resolve(RefreshStreams, Component.noop)
  }))
})
