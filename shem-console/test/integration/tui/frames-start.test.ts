// Ticket 333, integration (on Node): the frames helper's start-up (test/system/tui/frames.ts). It starts #331's
// fixture and builds the TUI's own client Layer over it; the real TUI mounted on that Layer (OpenTuiPlay: no FFI)
// draws the fixture's actors; and the fixture is stopped, its PID and descendants, whether the test passes or fails.
import { assert, describe, it } from "vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { ShemClient } from "../../../src/core/client.ts"
import { Screen } from "../../../src/core/console.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { descendants } from "../../fixture/shem-dev.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { startTuiFixture, withTuiFixture } from "../../system/tui/frames.ts"

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

describe("the frames helper's start-up", () => {
  it("starts the fixture, mounts the TUI over its client Layer, and stops it", async () => {
    const fx = await startTuiFixture()
    const pids = [fx.dev.pid, ...descendants(fx.dev.pid)]
    try {
      const shown = await Effect.runPromise(Effect.gen(function*() {
        const client = yield* ShemClient
        const page = yield* client.actors("cart", { limit: 10, after: null })
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole as any, { start: [Screen.Actors({})], width: 100, height: 30 }))
        yield* settledIo()
        yield* play.expect(Locator.text(/5 actors/)).toExist()
        return { carts: page.actors.length, text: play.root.text() as string }
      }).pipe(Effect.provide(fx.layer.pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<{ carts: number; text: string }>)
      assert.strictEqual(shown.carts, 2)
      assert.match(shown.text, /connected/)
      assert.notInclude(shown.text, fx.dev.token!)
    } finally { await fx.stop() }
    for (const pid of pids) assert.isFalse(alive(pid), `pid ${pid} is left`)
  }, 120_000)

  it("stops the fixture when the test fails", async () => {
    let pids: ReadonlyArray<number> = []
    const failed = await withTuiFixture({}, async (fx) => {
      pids = [fx.dev.pid, ...descendants(fx.dev.pid)]
      throw new Error("a planted failure")
    }).then(() => undefined, (e: Error) => e.message)
    assert.strictEqual(failed, "a planted failure")
    assert.isAbove(pids.length, 1)
    for (const pid of pids) assert.isFalse(alive(pid), `pid ${pid} is left`)
  }, 120_000)
})
