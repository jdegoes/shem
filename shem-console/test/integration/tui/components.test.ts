// Ticket 338, integration: the terminal's component gallery over the real Shem client (the TUI's own client Layer)
// against #331's throwaway `shem dev` SQLite app seeded with the sample shop. The gallery is fed the fixture's live
// rows (its orders and the first one's state) and draws every page without a layout error (the fit rule,
// test/system/tui/facts.ts). The job row reads from the job component's model alone until #266.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { galleryPages, sampleJob } from "../../../src/core/components.ts"
import { copy } from "../../../src/core/copy.ts"
import { statuses } from "../../../src/core/tokens.ts"
import { clientLayer } from "../../../src/tui/client.ts"
import { TuiGallery } from "../../../src/tui/gallery.ts"
import { startDev, type Dev } from "../../fixture/shem-dev.ts"
import { overIo, settledIo } from "../../fixture/settled.ts"
import { misfits } from "../../system/tui/facts.ts"

describe("the component gallery over the sample shop (#338)", () => {
  let dev: Dev
  // (the shop is served open, as #331's fixture serves it; the refusal is the gated two-type app's)
  const before = async (gated = false) => { dev = await startDev(gated ? { gated: true } : { seed: "shop" }) }

  it("draws every page from the shop's live rows, each within the fit rule, at 80×24 and 140×40", async () => {
    await before()
    try {
      for (const [width, height] of [[80, 24], [140, 40]] as const) {
        await Effect.runPromise(Effect.gen(function*() {
          const play = yield* overIo(OpenTuiPlay.make(TuiGallery, { width, height, connection: "shop" }))
          yield* settledIo()
          // (each drawn line: a text element's text; TestHost has no screen, so the frame is its lines in order)
          const text = () => play.root.all(Locator.tag("text")).map((n) => Locator.textOf(n)).join("\n")
          yield* play.expect(Locator.text(/Status chips/)).toExist()
          const seen: Array<string> = []
          for (const page of galleryPages) {
            const frame = text()
            seen.push(frame)
            const bad = misfits(frame, width)
            assert.deepStrictEqual(bad, [], `${width}×${height}, ${page}:\n${frame}`)
            assert.isAtMost(frame.split("\n").length, height - 2, `${width}×${height}, ${page}: the frame's height, less its border`)
            // (on the last page the typed field has focus, and takes `]` as text)
            if (page !== galleryPages[galleryPages.length - 1]) yield* play.pressKey("]")
          }
          const [status, parts, data, dialog] = seen as [string, string, string, string]
          for (const s of Object.values(statuses)) assert.include(status, `${s.terminal} ${s.word}`, `${width}: the ${s.word} chip`)
          assert.match(parts, /shem inspect \S+ \S+/, "the command block names a live actor")
          assert.include(parts, sampleJob().text.slice(0, 10), "the job row, from its model alone (#266)")
          assert.notMatch(data, /Waiting for/, "the table holds the shop's actors")
          assert.notInclude(data, copy.components.gallery.stateDetail.empty, "the tree holds the first actor's state")
          assert.match(dialog, new RegExp(copy.components.typeToConfirm("\\S{1,5}").replace(/\./g, "\\.")), "the typed field asks for the key's last five characters")
        }).pipe(Effect.provide(clientLayer({ url: dev.url, types: dev.types, headers: dev.headers }).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>)
      }
    } finally { await dev.stop() }
  }, 180_000)

  // (the refusal's checks, over the real fetch or one that holds every request first, as a slow runner answers)
  const refused = (fetch?: typeof globalThis.fetch) => Effect.runPromise(Effect.gen(function*() {
    // (the refusal is the gallery's load answering: the play waits for that read to finish, not a bare settle, ticket 416)
    const play = yield* overIo(OpenTuiPlay.make(TuiGallery, { width: 100, height: 30, connection: "shop" }))
    yield* play.expect(Locator.text(new RegExp(`${statuses.error.terminal} error`))).toExist()
    yield* play.expect(Locator.text(new RegExp(copy.components.states.retry[1]))).toExist()
    yield* play.expect(Locator.text(/Status chips/)).toBeAbsent()
  }).pipe(Effect.provide(clientLayer({ url: dev.url, types: dev.types, headers: { authorization: "Bearer wrong" }, ...(fetch === undefined ? {} : { fetch }) })
    .pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped) as Effect.Effect<void>)

  it("a connection that refuses the token draws the error state, with its next step, not an empty gallery", async () => {
    await before(true)
    try { await refused() } finally { await dev.stop() }
  }, 120_000)

  it("a refusal that comes late, after the first frame, still ends in the error state (#416)", async () => {
    await before(true)
    const late = ((input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((go) => setTimeout(go, 2_500)).then(() => globalThis.fetch(input, init))) as typeof globalThis.fetch
    try { await refused(late) } finally { await dev.stop() }
  }, 120_000)
})
