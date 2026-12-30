// Ticket 189, integration: the core over the real Shem client, against a throwaway `shem dev` SQLite app this file
// starts (test/fixture/shem-dev.ts; no Golem). The list matches `shem actors`, the detail matches `shem inspect`, and
// a turn the test makes reaches the tail, in order, as the core's batches.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { InspectActor } from "../../src/core/actor-detail.ts"
import { LoadActors } from "../../src/core/actor-list.ts"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { batches } from "../../src/core/event-tail.ts"
import { WebConsole } from "../../src/web/views.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"

let dev: Dev
const TYPES = ["counter", "cart"]
beforeAll(async () => { dev = await startDev() }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

const client = () => ShemClient.make({ connection: { url: dev.url, types: TYPES }, base: dev.url, headers: dev.headers })
const layer = () =>
  Layer.mergeAll(LoadActors.layer, InspectActor.layer).pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: dev.url, types: TYPES }, base: dev.url, headers: dev.headers })),
    Layer.provideMerge(AtomRegistry.layer)
  )
const keysOf = (json: string) => (JSON.parse(json) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)

describe("first slice over shem dev", () => {
  it.live("the list matches shem actors, for every type", () =>
    Effect.gen(function*() {
      for (const type of TYPES) {
        const page = yield* client().actors(type, { limit: 1000, after: null })
        assert.deepStrictEqual(page.actors.map((a) => a.key), keysOf(dev.shem(["actors", type, "--json"])), type)
      }
      // and the console's list shows them all, newest activity first
      const play = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors()], width: 140, height: 40 })
      yield* play.expect(HtmlLocator.role("grid", { name: "Actors" })).toHaveAttribute("aria-rowcount", "5")
      const all = [...keysOf(dev.shem(["actors", "counter", "--json"])), ...keysOf(dev.shem(["actors", "cart", "--json"]))]
      const shown = play.root.all(Locator.attr("data-row")).map((n) => Locator.textOf(n))
      for (const key of all) assert.isTrue(shown.some((t) => t.includes(key.slice(0, 20))), `${key} shown`)
    }).pipe(Effect.provide(layer().pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped))

  it.live("the detail matches shem inspect", () =>
    Effect.gen(function*() {
      const [key] = keysOf(dev.shem(["actors", "cart", "--json"]))
      const ours = yield* client().inspect("cart", key!)
      const theirs = JSON.parse(dev.shem(["inspect", "cart", key!, "--json"])) as Record<string, unknown>
      assert.deepStrictEqual({ ...ours }, theirs)
      const play = yield* HtmlPlay.make(WebConsole, { start: [Screen.Actors(), Screen.Actor({ type: "cart", key: key! })], width: 140, height: 40 })
      yield* play.expect(HtmlLocator.role("heading")).toHaveText(new RegExp(`cart ${key}`))
      yield* play.expect(Locator.text(/"owner": "owner-/)).toExist()
    }).pipe(Effect.provide(layer().pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped))

  it.live("a turn the test makes reaches the tail, in order", () =>
    Effect.gen(function*() {
      const [key] = keysOf(dev.shem(["actors", "counter", "--json"]))
      const tail = yield* batches({ actor: "counter", key: key! }).pipe(
        Stream.flatMap((m) => m._tag === "ReceivedEvents" ? Stream.fromIterable(m.events) : Stream.die(m.message)),
        Stream.takeUntil((e) => e.wire === "end"),
        Stream.runCollect,
        Effect.forkChild
      )
      yield* Effect.sleep("300 millis")
      yield* Effect.promise(() => dev.post(`/counter/${encodeURIComponent(key!)}/add`, { by: 5 }))
      const events = yield* Fiber.join(tail).pipe(Effect.timeout("10 seconds"))
      assert.isTrue(events.every((e) => e.actor === "counter" && e.key === key), "only the actor's events")
      assert.deepStrictEqual(events.map((e) => e.wire).slice(-1), ["end"])
      assert.isTrue(events.some((e) => e.wire === "invoke" && e.method === "add"), `the invoke of add: ${JSON.stringify(events)}`)
    }).pipe(Effect.provide(Layer.succeed(ShemClient.ShemClient, client()))))
})
