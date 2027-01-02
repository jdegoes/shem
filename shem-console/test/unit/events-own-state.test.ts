// Ticket 575, unit: the events stream's state is its own. `tracked` (src/core/client.ts) once kept one state for every
// request, so a stream lost before the first reads answered was forgotten by them: the list's answer set connected,
// and the header read `● connected` with no stream heard. Here the stream fails (lost, or being asked again), another
// read answers, and the connection still reads what the stream left it; a stream heard again (opened, resumed, or an
// event) reads connected, and a read answering after that is connected too.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { connectionAtom } from "../../src/core/atoms.ts"
import * as ShemClient from "../../src/core/client.ts"
import { type ShemEvent, ShemError } from "../../src/core/domain.ts"

const LOST = "the events stream was lost: http://shem.test: fetch failed"

/** A client whose list answers and whose events stream is `events`, tracked over a fresh registry. */
const over = (events: Stream.Stream<ShemEvent, ShemError>) => {
  const registry = AtomRegistry.make()
  const client = ShemClient.tracked({
    connection: { url: "http://shem.test", types: ["counter"] },
    actors: () => Effect.succeed({ actors: [], next: null }),
    events: () => events
  } as unknown as ShemClient.ShemClientShape, registry, () => 9_000)
  const list = () => Effect.runSync(client.actors("counter", { limit: 1, after: null }))
  const stream = () => Effect.runSync(Effect.result(Stream.runDrain(client.events({}))))
  return { registry, list, stream, now: () => registry.get(connectionAtom) }
}

describe("the events stream's state is its own (ticket 575)", () => {
  it("a stream lost, then a list that answers: still lost, with the stream's reason", () => {
    const c = over(Stream.fail(new ShemError({ kind: "unreachable", status: null, message: LOST })))
    c.stream()
    assert.deepStrictEqual([c.now().state, c.now().message], ["lost", LOST])
    c.list()
    assert.deepStrictEqual([c.now().state, c.now().message, c.now().at], ["lost", LOST, 9_000], "the list answered (at) but the stream is not heard")
  })

  it("a stream being asked again, then a list that answers: still reconnecting", () => {
    const c = over(Stream.empty)
    ShemClient.streamHooks(c.registry).reconnecting("the events stream was lost: TypeError: terminated")
    c.list()
    assert.strictEqual(c.now().state, "reconnecting")
  })

  it("a lost stream heard again reads connected, and a list answering after it too", () => {
    for (const heard of ["opened", "resumed"] as const) {
      const c = over(Stream.fail(new ShemError({ kind: "unreachable", status: null, message: LOST })))
      c.stream()
      const hooks = ShemClient.streamHooks(c.registry, () => 10_000)
      if (heard === "opened") hooks.opened()
      else hooks.resumed({ from: 9_000, to: 10_000 })
      assert.deepStrictEqual([c.now().state, c.now().message], ["connected", null], heard)
      c.list()
      assert.deepStrictEqual([c.now().state, c.now().message], ["connected", null], `${heard}, then the list`)
    }
  })

  it("a lost stream whose next try delivers an event reads connected", () => {
    const event = { _tag: "Defect" } as unknown as ShemEvent
    let tries = 0
    const c = over(Stream.suspend(() => ++tries === 1 ? Stream.fail(new ShemError({ kind: "unreachable", status: null, message: LOST })) : Stream.make(event)))
    c.stream()
    c.list()
    assert.strictEqual(c.now().state, "lost")
    c.stream()
    assert.deepStrictEqual([c.now().state, c.now().events], ["connected", true])
  })

  it("a stream Shem does not serve (404, 501) is an answer: connected, events off, and a list keeps it so", () => {
    const c = over(Stream.fail(new ShemError({ kind: "unsupported", status: 501, message: "no events here" })))
    c.stream()
    c.list()
    assert.deepStrictEqual([c.now().state, c.now().events], ["connected", false])
  })
})
