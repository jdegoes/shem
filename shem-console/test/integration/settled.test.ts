// Ticket 396, integration: a step's settle and a fetch that outlasts it. Over #331's real fixture, the core's client
// answered late (each fetch held 400 ms first, as a slow runner answers): a bare settle returns with the list's fetch
// in flight and the view still loading, the failure CI's macOS and arm runners showed; `settledIo` waits for the
// answer, and the view shows every actor.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Locator, TestHost } from "effect/ui/testing"
import { InspectActor } from "../../src/core/actor-detail.ts"
import { LoadActors } from "../../src/core/actor-list.ts"
import { ActorCounts } from "../../src/core/frame.ts"
import * as ShemClient from "../../src/core/client.ts"
import { Screen } from "../../src/core/console.ts"
import { TuiConsole } from "../../src/tui/views.ts"
import { settledIo } from "../fixture/settled.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"

let dev: Dev
beforeAll(async () => { dev = await startDev() }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

const late = ((input: RequestInfo | URL, init?: RequestInit) =>
  new Promise((go) => setTimeout(go, 400)).then(() => globalThis.fetch(input, init))) as typeof globalThis.fetch
const layer = () =>
  Layer.mergeAll(LoadActors.layer, InspectActor.layer, ActorCounts.layer).pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: dev.url, types: ["counter", "cart"] }, base: dev.url, headers: dev.headers, fetch: late })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )

describe("a fetch that outlasts settle's grace", () => {
  it.live("a bare settle returns with it in flight; settledIo waits for its answer", () =>
    Effect.gen(function*() {
      const host = yield* TestHost.TestHost
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors()], width: 120, height: 30 })
      yield* TestHost.settle
      assert.isAbove(host.pending().length, 0, "the late fetch is still in flight after a bare settle")
      assert.match(play.root.text(), /Loading actors/)
      yield* settledIo()
      assert.deepStrictEqual(host.pending(), [])
      yield* play.expect(Locator.text(/5 actors/)).toExist()
    }).pipe(Effect.provide(layer()), Effect.scoped))
})
