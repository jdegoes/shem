// Ticket 426, unit: the terminal Overview's window (`windowOf`) over every shape of view up to a bound: one to four
// cards, each a heading (its gap and title) and none to two lines under it, a stop on any content line (or none), in
// three to eight rows, on the last stop or not. Each window keeps the focused line shown, says when more is below
// with a cue row it leaves room for, never ends on a heading cut off from its content, and on the last stop shows the
// view's end when the stop fits there.
import { assert, describe, it } from "@effect/vitest"
import { type Line, windowOf } from "../../../src/tui/overview.ts"

const heading = (i: number): ReadonlyArray<Line> => [{ key: `c${i}-gap`, text: "", role: "plain" }, { key: `c${i}-title`, text: ` ─ C${i} ─`, role: "plain" }]
const body = (i: number, n: number): ReadonlyArray<Line> => Array.from({ length: n }, (_, j) => ({ key: `c${i}-note${j}`, text: `  n${j}`, role: "dim" as const }))

/** Every view of one to four cards with none to two lines each, the headline first. */
const views = (): ReadonlyArray<ReadonlyArray<Line>> => {
  const out: Array<ReadonlyArray<Line>> = []
  const go = (cards: ReadonlyArray<number>) => {
    if (cards.length > 0) out.push([{ key: "headline", text: " h", role: "plain" }, ...cards.flatMap((n, i) => [...heading(i), ...body(i, n)])])
    if (cards.length < 4) for (const n of [0, 1, 2]) go([...cards, n])
  }
  go([])
  return out
}
const isHeading = (l: Line) => l.key.endsWith("-title") || l.key.endsWith("-gap")

describe("the Overview's window (ticket 426)", () => {
  it("keeps every law over every view shape, row count and stop", () => {
    const seen = { cue: 0, end: 0, trimmed: 0, scrolled: 0 }
    for (const lines of views())
      for (let rows = 3; rows <= 8; rows++) {
        const content = lines.flatMap((l, i) => isHeading(l) ? [] : [i])
        for (const at of [-1, ...content])
          for (const last of [false, true]) {
            const { from, to, below } = windowOf(lines, at, rows, last)
            const at_ = `${lines.length} lines, ${rows} rows, at ${at}${last ? ", last" : ""}`
            assert.ok(0 <= from && from < to && to <= lines.length, `a window in the view: ${at_}`)
            assert.ok(to - from + (below ? 1 : 0) <= rows, `it and its cue fit: ${at_}`)
            assert.equal(below, to < lines.length, `the cue says what is below: ${at_}`)
            if (at >= 0) assert.ok(from <= at && at < to, `the stop shown: ${at_}`)
            if (below) assert.ok(!isHeading(lines[to - 1]!), `no heading left at the foot: ${at_}`)
            if (lines.length <= rows) assert.deepEqual({ from, to }, { from: 0, to: lines.length }, `all of it when it fits: ${at_}`)
            if (last && at >= lines.length - rows) assert.equal(to, lines.length, `the last stop reaches the end: ${at_}`)
            if (below) seen.cue++
            if (!below && lines.length > rows) seen.end++
            if (below && to - from < rows - 1) seen.trimmed++
            if (from > 0) seen.scrolled++
          }
      }
    // (each shape the window takes is among those checked)
    for (const [shape, n] of Object.entries(seen)) assert.ok(n > 0, `the ${shape} case is covered`)
  })
})
