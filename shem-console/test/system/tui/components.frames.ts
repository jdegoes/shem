// Ticket 338, system: frames of the real TUI's component gallery on Bun (OpenTUI's native test renderer, per #333),
// over #331's fixture with the sample shop, at 80×24 and 140 columns, in 256 colours, 16 and NO_COLOR. Every page's
// frame keeps the fit rule (the helper checks each frame it captures). Every status chip and each state keeps its
// glyph and word in every depth, and is drawn by palette index: no RGB, in 16 colours no index past 15, with no
// colour none at all.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { galleryPages, stateKinds, stateView } from "../../../src/core/components.ts"
import { copy } from "../../../src/core/copy.ts"
import type { ColourMode } from "../../../src/core/options.ts"
import { statuses } from "../../../src/core/tokens.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fixture: TuiFixture
beforeAll(async () => { fixture = await startTuiFixture({ seed: "shop" }) }, 120_000)
afterAll(async () => { await fixture?.stop() })

const SIZES = [[80, 24], [140, 40]] as const
const MODES: ReadonlyArray<ColourMode> = ["256", "16", "none"]

/** The SGR colour codes a frame's ANSI uses: `38;5;n`/`48;5;n` indices, `38;2` RGB, and the 16's `3n`/`9n`. */
const colours = (ansi: string) => {
  const out = { rgb: 0, indices: new Set<number>(), any: 0 }
  for (const m of ansi.matchAll(/\x1b\[([0-9;]*)m/g)) {
    const p = m[1]!.split(";").map(Number)
    for (let i = 0; i < p.length; i++) {
      const c = p[i]!
      if ((c === 38 || c === 48) && p[i + 1] === 2) { out.rgb++; out.any++; i += 4 }
      else if ((c === 38 || c === 48) && p[i + 1] === 5) { out.indices.add(p[i + 2]!); out.any++; i += 2 }
      else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) { out.indices.add(c >= 90 ? c - 82 : c - 30); out.any++ }
    }
  }
  return out
}

for (const [width, height] of SIZES) {
  for (const mode of MODES) {
    test(`the gallery at ${width}×${height} in ${mode === "none" ? "NO_COLOR" : `${mode} colours`}: every page, every chip and state`, async () => {
      await Effect.runPromise(Effect.gen(function*() {
        const f = yield* mountFrames({ width, height, colour: mode, root: "gallery" })
        const status = yield* f.until((s) => s.includes(copy.components.gallery.headings.chips), "the status page")
        for (const s of Object.values(statuses)) expect(status).toContain(`${s.terminal} ${s.word}`)
        for (const k of stateKinds) {
          const v = stateView(k, copy.components.gallery.stateDetail[k])
          expect(status).toContain(`${statuses[v.chip.status].terminal} ${v.chip.word}`)
          expect(status).toContain(v.text.slice(0, 20))
        }
        const c = colours(f.ansi())
        expect(c.rgb).toBe(0)
        if (mode === "none") expect(c.any).toBe(0)
        if (mode === "16") for (const i of c.indices) expect(i).toBeLessThanOrEqual(15)
        if (mode === "256") expect(c.indices.size).toBeGreaterThanOrEqual(4)
        // (forward through the pages: the last, the dialog, gives its typed field focus, which then takes `[` and `]`)
        for (let p = 1; p < galleryPages.length; p++) {
          yield* f.press("]")
          const frame = yield* f.frame
          expect(frame).toContain(copy.components.gallery.pages[galleryPages[p]!])
          expect(colours(f.ansi()).rgb).toBe(0)
          if (galleryPages[p] === "data") {
            yield* f.press("j")
            yield* f.press(" ")
            expect(yield* f.frame).toMatch(/▸•/)
          }
          if (galleryPages[p] === "dialog") expect(frame).toMatch(/to confirm\./)
        }
        expect(f.unhandled).toEqual([])
      }).pipe(Effect.provide(fixture.layer), Effect.scoped) as Effect.Effect<void>)
    }, 60_000)
  }
}
