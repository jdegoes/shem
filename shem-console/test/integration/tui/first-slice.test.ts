// Ticket 189, integration: the terminal console through its own client Layer (src/tui/main.ts's `clientLayer`,
// straight to Shem with the process's credentials) against a gated `shem dev`. Rendered on TestHost (OpenTuiPlay),
// so it runs under Node; the frames on a real terminal are the system tier's (test/system/tui).
import { afterAll, beforeAll, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { settledIo } from "../../fixture/settled.ts"

let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

describe("the terminal console through its client Layer", () => {
  it.live("lists the actors, opens one, shows its state, and comes back", () =>
    Effect.gen(function*() {
      const carts = (JSON.parse(yield* Effect.promise(() => dev.shemAsync(["actors", "cart", "--json"]))) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
      const play = yield* OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors()], width: 160, height: 40 })
      // (each step's I/O waited for: a real fetch outlasts a bare settle on a slow runner, ticket 396)
      yield* settledIo()
      yield* play.expect(Locator.text(/5 actors/)).toExist()
      yield* play.expect(Locator.text(/connected/)).toExist()
      for (const key of carts) yield* play.expect(Locator.text(new RegExp(key.slice(0, 24)))).toExist()
      yield* play.pressKey("return")
      yield* settledIo()
      yield* play.expect(Locator.text(/turn \d+/)).toExist()
      yield* play.pressKey("escape")
      yield* settledIo()
      yield* play.expect(Locator.text(/5 actors/)).toExist()
    }).pipe(
      Effect.provide(clientLayer({ url: dev.url, types: ["counter", "cart"], headers: dev.headers }).pipe(Layer.provideMerge(TestHost.layer()))),
      Effect.scoped))
})
