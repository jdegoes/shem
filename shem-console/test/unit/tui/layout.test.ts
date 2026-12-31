// Ticket 339, unit (pure, on Node; decision 916: this file owns the frame's rules in src/tui/layout.ts): at every
// width from 80 to 200 the list and the detail stand side by side only at 140 columns or more; the agent's pane is
// the body's bottom third below 140 and its right third at 140 or more; the panels tile the body; and the header's
// keys are the focused view's first five from the core's key table, the frame's own after them, the view's dropping
// first when narrow.
import { assert, describe, it } from "@effect/vitest"
import { copy } from "../../../src/core/copy.ts"
import { displayWidth, frameOf, headerKeyLine, headerKeys, nextPanel, panelsOf, SPLIT_COLUMNS } from "../../../src/tui/layout.ts"

const HEIGHTS = [24, 30, 40, 60]
const OPTIONS = [false, true].flatMap((detail) => [false, true].flatMap((agent) => [false, true].map((full) => ({ detail, agent, full }))))

describe("the frame's layout (#339)", () => {
  it("the split is on only at 140 columns or more, with a detail shown and not full width", () => {
    for (let width = 80; width <= 200; width++) for (const height of HEIGHTS) for (const o of OPTIONS) {
      const f = frameOf({ width, height, ...o, pane: 0.5 })
      assert.strictEqual(f.split, width >= SPLIT_COLUMNS && o.detail && !o.full, `${width}×${height} ${JSON.stringify(o)}`)
      assert.strictEqual(f.list !== null, !o.detail || f.split, "the list is shown unless a detail takes the body")
      assert.strictEqual(f.detail !== null, o.detail)
      if (f.split) assert.strictEqual(f.list!.x + f.list!.width, f.detail!.x, "the detail starts where the list ends")
    }
    assert.strictEqual(SPLIT_COLUMNS, 140)
  })

  it("the agent's pane is the bottom third below 140 and the right third at 140 or more", () => {
    for (let width = 80; width <= 200; width++) for (const height of HEIGHTS) {
      const f = frameOf({ width, height, detail: true, agent: true, full: false, pane: 0.5 })
      const a = f.agent!
      if (width >= SPLIT_COLUMNS) {
        assert.deepStrictEqual([a.width, a.x + a.width, a.y, a.height], [Math.floor(width / 3), width, f.body.y, f.body.height], `${width}`)
      } else {
        assert.deepStrictEqual([a.width, a.height, a.y + a.height], [width, Math.floor(f.body.height / 3), f.body.y + f.body.height], `${width}`)
      }
      assert.isNull(frameOf({ width, height, detail: true, agent: false, full: false, pane: 0.5 }).agent)
    }
  })

  it("the panels tile the body: none overlaps, and together they cover it", () => {
    for (let width = 80; width <= 200; width += 7) for (const height of HEIGHTS) for (const o of OPTIONS) {
      const f = frameOf({ width, height, ...o, pane: 0.4 })
      const rects = [f.list, f.detail, f.agent].filter((r) => r !== null)
      const area = rects.reduce((n, r) => n + r.width * r.height, 0)
      assert.strictEqual(area, f.body.width * f.body.height, `${width}×${height} ${JSON.stringify(o)}`)
      assert.strictEqual(f.body.y, 3, "under the header's two rows and the breadcrumb")
      assert.strictEqual(f.command, height - 1, "the command line on the bottom row")
    }
  })

  it("Tab walks the panels shown, the agent's pane included", () => {
    const f = frameOf({ width: 160, height: 40, detail: true, agent: true, full: false, pane: 0.5 })
    assert.deepStrictEqual(panelsOf(f), ["list", "detail", "agent"])
    assert.deepStrictEqual([nextPanel(f, "list"), nextPanel(f, "detail"), nextPanel(f, "agent")], ["detail", "agent", "list"])
    const narrow = frameOf({ width: 100, height: 30, detail: true, agent: false, full: false, pane: 0.5 })
    assert.deepStrictEqual(panelsOf(narrow), ["detail"])
    assert.strictEqual(nextPanel(narrow, "list"), "detail", "a panel not shown gives way to the first shown")
  })

  it("the header's keys are the focused view's first five from the key table, the frame's after them", () => {
    const frame = [copy.tui.frame.palette, copy.tui.frame.agent, copy.tui.quit]
    for (const entry of Object.values(copy.keys) as ReadonlyArray<ReadonlyArray<readonly [string, string]>>) {
      assert.deepStrictEqual(headerKeys(entry), entry.slice(0, 5))
      const line = headerKeyLine(headerKeys(entry), frame, 200)
      assert.deepStrictEqual(line.slice(0, Math.min(5, entry.length)), entry.slice(0, 5), "the view's keys first, in the table's order")
      assert.strictEqual(new Set(line.map(([k]) => k)).size, line.length, "no key named twice")
      for (let width = 40; width <= 200; width++) {
        const l = headerKeyLine(headerKeys(entry), frame, width)
        const text = ` ${l.map(([k, label]) => `${k} ${label}`).join("   ")}`
        if (width >= 60) assert.isAtMost(displayWidth(text), width - 1, `${width}`)
        assert.deepStrictEqual(l.at(-1), copy.tui.quit, "quit stays: the view's keys drop first")
      }
    }
  })
})
