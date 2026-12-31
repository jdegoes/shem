// Ticket 330, integration: the harness app (test/harness/) mounts a core Logic by name over #331's real fixture (a
// throwaway `shem dev` on SQLite) through the real Shem client, on both hosts' views (rendered on TestHost, so under
// Node): the bare view's model holds what `shem actors` lists.
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer, type Scope } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { InspectActor } from "../../src/core/actor-detail.ts"
import { LoadActors } from "../../src/core/actor-list.ts"
import { ActorCounts } from "../../src/core/frame.ts"
import * as Settings from "../../src/core/settings.ts"
import * as ShemClient from "../../src/core/client.ts"
import { HarnessTui } from "../harness/tui.ts"
import { HarnessWeb } from "../harness/web.ts"
import { readFull } from "../harness/read.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { type Dev, startDev } from "../fixture/shem-dev.ts"
import { coreLayer } from "../../src/core/services.ts"

let dev: Dev
const TYPES = ["counter", "cart"]
beforeAll(async () => { dev = await startDev() }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

const layer = () =>
  coreLayer.pipe(
    Layer.provideMerge(Settings.direct({ name: "local", url: dev.url, headers: dev.headers, types: ["counter", "cart"] })),
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url: dev.url, types: TYPES }, base: dev.url, headers: dev.headers })),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer())
  )
/** (the harness's views are typed loosely, over any Logic: their Requirements are the Layer above's) */
const typed = <A>(self: Effect.Effect<A, any, any>) => self as Effect.Effect<A, any, Scope.Scope>
/** (the CLI run without blocking the loop, beside the client's pooled connections: ticket 396) */
const keysOf = (type: string) => Effect.promise(() => dev.shemAsync(["actors", type, "--json"])).pipe(
  Effect.map((out) => (JSON.parse(out) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)))

describe("the harness app over shem dev", () => {
  it.live("the web view mounts ActorList by name, and its model holds every actor shem actors lists", () =>
    Effect.gen(function*() {
      const play = yield* typed(overIo(HtmlPlay.make(HarnessWeb as any, { open: "ActorList", params: {} } as any)))
      yield* settledIo()
      yield* play.expect(Locator.text(/"loaded": true/)).toExist()
      // (the model whole: every actor, however many, not the printed text cut at 20, ticket 431)
      const model = readFull(play, "model") as { rows: ReadonlyArray<{ key: string }> }
      assert.deepStrictEqual(model.rows.map((r) => r.key).sort(), [...yield* keysOf("counter"), ...yield* keysOf("cart")].sort())
    }).pipe(Effect.provide(layer()), Effect.scoped))

  it.live("the terminal view mounts ActorDetail by name with its parameters, and its query reads the actor", () =>
    Effect.gen(function*() {
      const [key] = yield* keysOf("cart")
      const play = yield* typed(overIo(OpenTuiPlay.make(HarnessTui as any, { open: "ActorDetail", params: { type: "cart", key: key! } } as any)))
      yield* settledIo()
      yield* play.expect(Locator.text(/"_tag":"Success"/)).toExist()
      assert.match(play.root.text(), /"_tag":"Success","value":\{"actor":"cart"/)
    }).pipe(Effect.provide(layer()), Effect.scoped))
})
