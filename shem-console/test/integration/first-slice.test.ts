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
import { ActorCounts } from "../../src/core/frame.ts"
import * as Settings from "../../src/core/settings.ts"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { batches } from "../../src/core/event-tail.ts"
import type { ShemEvent } from "../../src/core/domain.ts"
import { WebConsole } from "../../src/web/views.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { coreLayer } from "../../src/core/services.ts"

let dev: Dev
const TYPES = ["counter", "cart"]
beforeAll(async () => { dev = await startDev() }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

const client = () => ShemClient.make({ connection: { url: dev.url, types: TYPES }, base: dev.url, headers: dev.headers })
const layer = () =>
  coreLayer.pipe(
    Layer.provideMerge(Settings.direct({ name: "local", url: dev.url, headers: dev.headers, types: ["counter", "cart"] })),
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: dev.url, types: TYPES }, base: dev.url, headers: dev.headers })),
    Layer.provideMerge(AtomRegistry.layer)
  )
/** (the CLI run without blocking the loop, beside the client's pooled connections: ticket 396) */
const keysOf = (type: string) => Effect.promise(() => dev.shemAsync(["actors", type, "--json"])).pipe(
  Effect.map((out) => (JSON.parse(out) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)))

describe("first slice over shem dev", () => {
  it.live("the list matches shem actors, for every type", () =>
    Effect.gen(function*() {
      for (const type of TYPES) {
        const page = yield* client().actors(type, { limit: 1000, after: null })
        assert.deepStrictEqual(page.actors.map((a) => a.key), yield* keysOf(type), type)
      }
      // and the console's list shows them all, newest activity first
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({})], width: 140, height: 40 }))
      yield* settledIo()
      yield* play.expect(HtmlLocator.role("grid", { name: "Actors" })).toHaveAttribute("aria-rowcount", "5")
      const all = [...yield* keysOf("counter"), ...yield* keysOf("cart")]
      const shown = play.root.all(Locator.attr("data-row")).map((n) => Locator.textOf(n))
      for (const key of all) assert.isTrue(shown.some((t) => t.includes(key.slice(0, 20))), `${key} shown`)
    }).pipe(Effect.provide(layer().pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped))

  it.live("the detail matches shem inspect", () =>
    Effect.gen(function*() {
      const [key] = yield* keysOf("cart")
      const ours = yield* client().inspect("cart", key!)
      const theirs = JSON.parse(yield* Effect.promise(() => dev.shemAsync(["inspect", "cart", key!, "--json"]))) as Record<string, unknown>
      assert.deepStrictEqual({ ...ours }, theirs)
      const play = yield* overIo(HtmlPlay.make(WebConsole, { start: [Screen.Actors({}), Screen.Actor({ type: "cart", key: key! })], width: 140, height: 40 }))
      yield* settledIo()
      yield* play.expect(HtmlLocator.role("heading")).toHaveText(new RegExp(`cart ${key}`))
      yield* play.expect(Locator.text(/"owner": "owner-/)).toExist()
    }).pipe(Effect.provide(layer().pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped))

  it.live("a turn the test makes reaches the tail, in order", () =>
    Effect.gen(function*() {
      const [key] = yield* keysOf("counter")
      const tail = yield* batches({ actor: "counter", key: key! }).pipe(
        Stream.flatMap((m) => m._tag === "ReceivedEvents" ? Stream.fromIterable(m.events) : Stream.die(m.message)),
        // (from a call's invoke: the tail may start listening in the middle of one of the calls below)
        Stream.dropWhile((e) => e.wire !== "invoke"),
        Stream.takeUntil((e) => e.wire === "end"),
        Stream.runCollect,
        Effect.forkChild
      )
      // (a call each half second until the tail ends: its subscription gives no signal that it is listening, and a
      // call made before it is not one it sees, ticket 396)
      let events: ReadonlyArray<ShemEvent> | undefined
      for (let i = 0; events === undefined; i++) {
        if (i === 60) return yield* Effect.die(new Error("the tail saw none of 60 calls"))
        yield* Effect.promise(() => dev.post(`/counter/${encodeURIComponent(key!)}/add`, { by: 5 }))
        const done = yield* Fiber.join(tail).pipe(Effect.timeoutOption("500 millis"))
        if (done._tag === "Some") events = done.value
      }
      assert.isTrue(events.every((e) => e.actor === "counter" && e.key === key), "only the actor's events")
      assert.deepStrictEqual(events.map((e) => e.wire).slice(-1), ["end"])
      assert.isTrue(events.some((e) => e.wire === "invoke" && e.method === "add"), `the invoke of add: ${JSON.stringify(events)}`)
    }).pipe(Effect.provide(Layer.succeed(ShemClient.ShemClient, client()))))
})
