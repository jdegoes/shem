// Ticket 574, unit: an events stream whose answer is a 5xx (a proxy's 502, a server's 503) is the stream down, not
// Shem's no. The terminal's client (src/core/client.ts, tracked) asks it again, as a lost stream, so the connection
// reads `reconnecting`, then `lost` with what the answer said; it never reads connected. A 501 (not served) and a 404
// are answers still: the stream fails at once, asked once, and the connection is connected.
import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { connectionAtom, type ConnectionState } from "../../src/core/atoms.ts"
import * as ShemClient from "../../src/core/client.ts"

/** A `fetch` that answers every `?events` with `status` and `body`, counting them. */
const answering = (status: number, body: unknown) => {
  const asked: Array<string> = []
  const fetch = (async (input: string | URL | Request) => {
    asked.push(String(input))
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  }) as typeof globalThis.fetch
  return { asked, fetch }
}

/** The stream read to its end under the tracked client, and the states the connection Atom passed through. */
const follow = (status: number, body: unknown) => Effect.gen(function*() {
  const { asked, fetch } = answering(status, body)
  const registry = AtomRegistry.make()
  const seen: Array<ConnectionState["state"]> = []
  registry.subscribe(connectionAtom, (s) => { if (seen.at(-1) !== s.state) seen.push(s.state) }, { immediate: true })
  const layer = ShemClient.httpTracked({ connection: { url: "http://shem.test", types: ["counter"] }, base: "http://shem.test", fetch, retryMs: [5, 5] })
    .pipe(Layer.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry)))
  const exit = yield* Effect.exit(Effect.gen(function*() { yield* Stream.runDrain((yield* ShemClient.ShemClient).events({})) }).pipe(Effect.provide(layer)))
  return { exit, asked, seen, now: registry.get(connectionAtom) }
})

describe("an events stream answered 5xx is down, not connected (ticket 574)", () => {
  for (const status of [502, 503]) {
    it.live(`a ${status}: reconnecting while it is asked again, then lost with what it said`, () => Effect.gen(function*() {
      const f = yield* follow(status, { error: `upstream ${status}` })
      assert.isTrue(Exit.isFailure(f.exit), "the stream fails after the tries")
      assert.strictEqual(f.asked.length, 3, "asked once, then after each of the two waits")
      assert.deepStrictEqual(f.seen, ["connecting", "reconnecting", "lost"])
      assert.include(f.now.message ?? "", `${status}`)
      assert.include(f.now.message ?? "", `upstream ${status}`)
    }))
  }

  it.live("a 501 (not served) is an answer: it fails at once, asked once, and the connection is connected", () => Effect.gen(function*() {
    const f = yield* follow(501, { error: "the events stream is not served here", instead: "golem agent stream" })
    assert.isTrue(Exit.isFailure(f.exit))
    assert.strictEqual(f.asked.length, 1)
    assert.deepStrictEqual([f.now.state, f.now.events], ["connected", false])
  }))

  it.live("a 404 is an answer too: it fails at once, asked once, and the connection is connected", () => Effect.gen(function*() {
    const f = yield* follow(404, { error: "no actor counter/nope" })
    assert.isTrue(Exit.isFailure(f.exit))
    assert.strictEqual(f.asked.length, 1)
    assert.strictEqual(f.now.state, "connected")
  }))


  it.live("the client's layer closing while a 5xx is waiting to be asked again ends the stream: no more asked, nothing written after", () => Effect.gen(function*() {
    const { asked, fetch } = answering(503, { error: "upstream 503" })
    const registry = AtomRegistry.make()
    const layerScope = yield* Scope.make()
    const context = yield* Layer.buildWithScope(
      ShemClient.httpTracked({ connection: { url: "http://shem.test", types: ["counter"] }, base: "http://shem.test", fetch, retryMs: [200, 200] })
        .pipe(Layer.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry))), layerScope)
    // (the view reading it lives outside the layer, as a mounted view does: overview.test.ts, C31)
    const reader = yield* Effect.forkChild(Stream.runDrain(Context.get(context, ShemClient.ShemClient).events({})))
    while (registry.get(connectionAtom).state !== "reconnecting") yield* Effect.sleep("5 millis")
    assert.strictEqual(asked.length, 1)
    yield* Scope.close(layerScope, Exit.void)
    registry.dispose()
    const exit = yield* Fiber.await(reader).pipe(Effect.timeout("1 second"))
    yield* Effect.sleep("500 millis")
    assert.isTrue(Exit.isSuccess(exit), `the reader ended: ${String(exit)}`)
    assert.strictEqual(asked.length, 1, "asked once: the wait to ask again was interrupted")
  }))

  it.live("a stream that does not end when the client closes is a defect naming it, and the close does not wait on it", () => Effect.gen(function*() {
    // (a stream whose read ignores the interrupt, as a fetch deaf to its abort would)
    const deaf = { connection: { url: "http://shem.test", types: ["counter"] }, events: () => Stream.fromEffect(Effect.uninterruptible(Effect.sleep("3 seconds"))).pipe(Stream.drain) } as unknown as ShemClient.ShemClientShape
    const scope = yield* Scope.make()
    const client = yield* ShemClient.scopedEvents(deaf, 100).pipe(Scope.provide(scope))
    yield* Effect.forkDetach(Stream.runDrain(client.events({ actor: "counter", key: "c1" })))
    yield* Effect.sleep("20 millis")
    const started = Date.now()
    const exit = yield* Scope.close(scope, Exit.void).pipe(Effect.exit)
    const took = Date.now() - started
    assert.isBelow(took, 1_000, `the close returned in ${took} ms`)
    assert.isTrue(Exit.isFailure(exit))
    assert.include(String(exit), "an events stream did not end within 100 ms of the client closing: http://shem.test/?events&actor=counter&key=c1")
  }))

  it.live("a burst of reads answering while a 503 stream waits wakes nothing: reconnecting, asked no more than its tries (ticket 575)", () => Effect.gen(function*() {
    // (after a 5xx Shem answered: a read answering is no news, so the waits run as counted, decision 1282)
    let events = 0
    const fetch = (async (input: string | URL | Request) => {
      if (String(input).includes("?events")) { events++; return new Response(`{"error":"upstream 503"}`, { status: 503, headers: { "content-type": "application/json" } }) }
      return new Response(`{"actors":[],"next":null}`, { status: 200, headers: { "content-type": "application/json" } })
    }) as typeof globalThis.fetch
    const registry = AtomRegistry.make()
    const layer = ShemClient.httpTracked({ connection: { url: "http://shem.test", types: ["counter"] }, base: "http://shem.test", fetch, retryMs: [400, 400] })
      .pipe(Layer.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry)))
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* ShemClient.ShemClient
      yield* Effect.forkScoped(Stream.runDrain(client.events({})))
      while (registry.get(connectionAtom).state !== "reconnecting") yield* Effect.sleep("5 millis")
      for (let i = 0; i < 30; i++) yield* Effect.exit(client.actors("counter", { limit: 1, after: null }))
      yield* Effect.sleep("150 millis")
      assert.deepStrictEqual([registry.get(connectionAtom).state, events], ["reconnecting", 1], "the burst woke no wait")
      yield* Effect.sleep("1 second")
      assert.isAtMost(events, 3, "no more asks than the tries")
    }).pipe(Effect.provide(layer)))
  }))
})
