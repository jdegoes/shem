// Ticket 330, unit: the terminal's pure layout model's primitives (src/tui/layout.ts; decision 916: OpenTuiPlay has
// no layout, so columns and fit are asserted here). A width budget, truncation by display width with wide glyphs,
// and dropping parts from the left. The frame's own rules are #339's, in test/unit/tui/layout.test.ts.
import { assert, describe, it } from "@effect/vitest"
import { budget, displayWidth, dropLeft, truncate } from "../../../src/tui/layout.ts"

describe("the terminal's layout model: primitives", () => {
  it("display width counts columns: a wide glyph is two, a combining mark none", () => {
    assert.strictEqual(displayWidth("cart"), 4)
    assert.strictEqual(displayWidth("店舗"), 4)
    assert.strictEqual(displayWidth("🛒"), 2)
    assert.strictEqual(displayWidth("é"), 1)
    assert.strictEqual(displayWidth("● live"), 6)
  })

  it("truncates by display width, never through a wide glyph, padding when asked", () => {
    assert.strictEqual(truncate("create:000123", 8), "create:…")
    assert.strictEqual(truncate("short", 8), "short")
    assert.strictEqual(truncate("short", 8, true), "short   ")
    // (店 is two columns: 店舗店 is six; in five, two wide glyphs and the ellipsis)
    assert.strictEqual(truncate("店舗店", 5), "店舗…")
    // (in four, one wide glyph fits before the ellipsis; the next would cross the edge, so it is dropped whole)
    assert.strictEqual(truncate("店舗店", 4), "店…")
    assert.strictEqual(displayWidth(truncate("店舗店", 4, true)), 4)
    assert.strictEqual(truncate("anything", 0), "")
    for (let w = 1; w < 12; w++) for (const t of ["a🛒b店c", "plain text", "ééé"])
      assert.isAtMost(displayWidth(truncate(t, w)), w, `${t} in ${w}`)
  })

  it("a width budget gives each column what it wants while it lasts, the last the rest, and drops what cannot fit", () => {
    assert.deepStrictEqual(budget([12, 40, 6, 16], 100), [12, 40, 6, 39])
    assert.deepStrictEqual(budget([12, 40, 6, 16], 60), [12, 40, 6])
    assert.deepStrictEqual(budget([12, 40], 20), [12, 7])
    assert.deepStrictEqual(budget([12, 40], 14), [12])
    for (let width = 0; width < 120; width++) {
      const ws = budget([12, 40, 6, 16], width)
      assert.isAtMost(ws.reduce((a, b) => a + b, 0) + Math.max(0, ws.length - 1), width, `in ${width}`)
      assert.isTrue(ws.every((w) => w >= 3))
    }
  })

  it("drops parts from the left behind … until the rest fits", () => {
    assert.strictEqual(dropLeft(["shop", "order", "o-48213", "History"], 80), "shop › order › o-48213 › History")
    assert.strictEqual(dropLeft(["shop", "order", "o-48213", "History"], 24), "… › o-48213 › History")
    assert.strictEqual(dropLeft(["shop", "order", "o-48213", "History"], 12), "… › History")
    assert.strictEqual(dropLeft(["shop", "order", "o-48213", "History"], 5), "Hist…")
    assert.isAtMost(displayWidth(dropLeft(["店舗", "注文", "o-48213"], 9)), 9)
  })
})
