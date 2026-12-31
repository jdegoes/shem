// Ticket 345, unit (pure): the terminal Actors list's columns at each width (src/tui/layout.ts's `fitColumns`, over the
// core's `fitHeads`, ticket 422), over every shape of heads up to a bound: each sort column, either order, and none to
// two state columns, at every width from 0 to 200 columns. The narrow list drops in the design's order (open receipts,
// version, mode, last activity, turn, then the state columns, the last added first) and never the status, type, key
// or the sort column; what it keeps fits the width; a wider list keeps all a narrower kept; the note names what went.
import { assert, describe, it } from "@effect/vitest"
import { actorListInit } from "../../../src/core/actor-list.ts"
import { copy } from "../../../src/core/copy.ts"
import { SortColumn } from "../../../src/core/screen.ts"
import { actorsScreen, type Head } from "../../../src/core/screens.ts"
import { fitColumns, GUTTER, KEY_MOST } from "../../../src/tui/layout.ts"

const STATE = [[], ["state.total"], ["state.total", "state.sku"]] as const
/** Every shape of heads: each sort column in either order, with none to two state columns. */
const shapes = (): ReadonlyArray<{ readonly name: string; readonly heads: ReadonlyArray<Head>; readonly sort: string }> =>
  SortColumn.literals.flatMap((by) => [true, false].flatMap((desc) => STATE.map((cols) => ({
    name: `sorted by ${by} ${desc ? "desc" : "asc"}, ${cols.length} state`,
    sort: by,
    heads: actorsScreen({ ...actorListInit(), sort: { by, desc }, columns: [...cols] }, 0).heads
  }))))
const ALWAYS = ["status", "type", "key"]
/** The design's drop order, built-in columns first, then the state columns, the last added first. */
const ORDER = ["open", "version", "mode", "activity", "turn", "state:state.sku", "state:state.total"]

describe("the terminal Actors list's columns at each width (#345)", () => {
  it("keeps the laws over every shape of heads and every width from 0 to 200", () => {
    const seen = { all: 0, some: 0, least: 0 }
    for (const s of shapes()) {
      let before: ReadonlyArray<string> = []
      for (let width = 0; width <= 200; width++) {
        const { kept, widths, hidden } = fitColumns(s.heads, width)
        const ids = kept.map((h) => h.id)
        const at = `${s.name} at ${width}`
        // (never the status, type, key or sort column; the mark is the gutter's)
        for (const id of [...ALWAYS, s.sort]) assert.include(ids, id, `${id} kept: ${at}`)
        assert.notInclude(ids, "mark", `the mark is drawn in the gutter: ${at}`)
        // (what it keeps fits, or is what always stays)
        const used = GUTTER + widths.reduce((a, w) => a + w + 1, 0) - 1
        const least = kept.every((h) => h.drop === null)
        assert.ok(used <= width || least, `fits ${width}: ${used} used, ${ids.join(",")}`)
        // (a wider list keeps every column a narrower one kept)
        for (const id of before) assert.include(ids, id, `${id} kept wider: ${at}`)
        before = ids
        // (the dropped ones go in the design's order: none dropped later in the order is kept while an earlier is gone)
        const gone = s.heads.filter((h) => h.id !== "mark" && !ids.includes(h.id)).map((h) => h.id)
        const ranks = gone.map((id) => ORDER.indexOf(id)).filter((r) => r >= 0)
        // (the sort column is never dropped, so it stands outside the order)
        const keptRanks = kept.filter((h) => h.drop !== null).map((h) => ORDER.indexOf(h.id)).filter((r) => r >= 0)
        for (const g of ranks) for (const k of keptRanks) assert.ok(g < k, `${ORDER[g]} goes before ${ORDER[k]}: ${at}`)
        // (the note names what went, in the list's order; none when all fit)
        assert.strictEqual(hidden, gone.length === 0 ? null : copy.list.hiddenColumns(s.heads.filter((h) => gone.includes(h.id)).map((h) => h.path ?? h.label.toLowerCase())), at)
        // (the key's column takes the room left, up to its most)
        const key = widths[ids.indexOf("key")]!
        assert.ok(key >= kept[ids.indexOf("key")]!.want && key <= Math.max(KEY_MOST, kept[ids.indexOf("key")]!.want), at)
        if (gone.length === 0) seen.all++
        else if (least) seen.least++
        else seen.some++
      }
    }
    // (each case is among those checked: all fit, some dropped, only what always stays)
    for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `the ${k} case is covered`)
  })

  it("at 80 columns the default list drops open receipts, version and mode, and says so", () => {
    const heads = actorsScreen(actorListInit(), 0).heads
    const { kept, hidden } = fitColumns(heads, 78)
    assert.deepStrictEqual(kept.map((h) => h.id), ["status", "type", "key", "turn", "activity"])
    assert.strictEqual(hidden, copy.list.hiddenColumns(["mode", "version", "open"]))
  })
})
