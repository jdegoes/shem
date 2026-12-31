// Ticket 339, integration: the terminal's frame over the real Shem client (the TUI's own client Layer) against
// #331's throwaway `shem dev` SQLite app. The header's connection (its name and URL), its lock and its live word
// follow the fixture's connection: the lock only on a connection whose writes are off, the live word "● live" while
// Shem answers and "◐ stale" once it does not. The slots other tickets fill are absent until they land, each in a
// named block: the failing checks (#277), a job's progress (#266) and the defect count (#250's status). The provider
// and the version gain with #253 (its route names the provider) and #258 (the running revision): todos here.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"

type Rooted = { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<any> } }
/** The header's first row: the frame's first text elements, up to the key row. */
const header = (play: Rooted) => {
  const lines = play.root.all(Locator.tag("text")).map(Locator.textOf)
  return lines.slice(0, Math.max(1, lines.findIndex((l) => l.includes(`${copy.tui.quit[0]} ${copy.tui.quit[1]}`)))).join("")
}
const run = (dev: Pick<Dev, "url" | "types" | "headers">, body: Effect.Effect<void, any, any>) =>
  Effect.runPromise(body.pipe(Effect.provide(clientLayer({ url: dev.url, types: dev.types, headers: dev.headers }).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>)

describe("the terminal's header over the fixture (#339)", () => {
  it("the connection's name and URL, the live word while Shem answers, and no lock while writes are on", async () => {
    const dev = await startDev()
    try {
      await run(dev, Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, {
          start: [Screen.Actors({})], width: 140, height: 40,
          connection: { name: "fixture", url: dev.url, types: [...dev.types], production: false }
        }))
        yield* settledIo()
        yield* play.expect(Locator.text(/5 actors/)).toExist()
        yield* play.expect(Locator.text(copy.frame.live.live)).toExist()
        const h = header(play)
        assert.include(h, `fixture · ${dev.url}`)
        assert.include(h, copy.frame.live.live)
        assert.notInclude(h, copy.frame.writesOff)
      }))
    } finally { await dev.stop() }
  }, 120_000)

  it("the lock on a connection whose writes are off; the live word goes stale once Shem stops answering", async () => {
    const dev = await startDev()
    let stopped = false
    try {
      await run(dev, Effect.gen(function*() {
        const play = yield* overIo(OpenTuiPlay.make(TuiConsole, {
          start: [Screen.Actors({})], width: 140, height: 40,
          connection: { name: "fixture", url: dev.url, types: [...dev.types], production: true, writes: false }
        }))
        yield* settledIo()
        yield* play.expect(Locator.text(/5 actors/)).toExist()
        assert.include(header(play), copy.frame.writesOff)
        yield* Effect.promise(() => dev.stop())
        stopped = true
        yield* play.pressKey("r", { shift: true })
        yield* settledIo()
        yield* play.expect(Locator.text(copy.frame.live.stale)).toExist()
        assert.include(header(play), copy.frame.live.stale)
      }))
    } finally { if (!stopped) await dev.stop() }
  }, 120_000)

  describe("slots other tickets fill: absent until they land", () => {
    it("the failing checks (#277), a job's progress (#266) and the defect count (#250)", async () => {
      const dev = await startDev()
      try {
        await run(dev, Effect.gen(function*() {
          const play = yield* overIo(OpenTuiPlay.make(TuiConsole, { start: [Screen.Actors({})], width: 200, height: 40 }))
          yield* settledIo()
          yield* play.expect(Locator.text(/5 actors/)).toExist()
          const h = header(play)
          for (const slot of ["unreadable", "caution", "defect", "j-", "reached"]) assert.notInclude(h, slot, slot)
        }))
      } finally { await dev.stop() }
    }, 120_000)
  })

  describe("gains with #253 and #258", () => {
    it.todo("the header names the connection's provider (#253's route, S12) and its code version (#258's running revision, S17)")
  })
})
