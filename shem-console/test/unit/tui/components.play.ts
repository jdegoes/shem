// Ticket 338, unit: the terminal's component set as OpenTuiPlay on TestHost (no FFI, so on Node). Each component's
// keys: the table's j, k, g, G and Space; the tree's h and l; the typed field. The table's virtualisation mounts only
// the rows the layout model (`tableWindow`, over `windowOf`) gives it. The gallery pages through every part on the
// harness's world.
import { assert, describe, it } from "@effect/vitest"
import * as OpenTuiPlay from "@effect/ui-opentui/testing/OpenTuiPlay"
import { Effect, Layer } from "effect"
import { Locator, TestHost } from "effect/ui/testing"
import { chip, galleryStatuses, sparkline, stateKinds, stateView, tableWindow, treeLines, typedKey } from "../../../src/core/components.ts"
import { copy } from "../../../src/core/copy.ts"
import { statuses } from "../../../src/core/tokens.ts"
import { TuiConfirm, TuiTable, TuiTree } from "../../../src/tui/components.ts"
import { TuiGallery } from "../../../src/tui/gallery.ts"
import { detail, row, worldLayer } from "../harness.ts"

const host = <A, E, R>(self: Effect.Effect<A, E, R>) => self.pipe(Effect.provide(TestHost.layer()), Effect.scoped)

const N = 50
const ids = Array.from({ length: N }, (_, i) => `r-${String(i).padStart(2, "0")}`)
const tableProps = (rows: number) => ({
  ids, header: ["ROW", "VALUE"], wants: [8, 10], cells: ids.map((id, i) => [id, String(i * 3)]), statuses: ids.map(() => null),
  rows, active: true, width: 60
})
type Rooted = { readonly root: { readonly all: (l: Locator.Locator) => ReadonlyArray<any> } }
/** The lines drawn: each text element's text, in order. */
const linesOf = (play: Rooted): ReadonlyArray<string> => play.root.all(Locator.tag("text")).map((n) => Locator.textOf(n))
const textOf = (play: Rooted) => linesOf(play).join("\n")
/** The rows the table mounted: its text elements that hold a row's id. */
const mounted = (play: Rooted) => linesOf(play).filter((l) => /r-\d\d/.test(l))
const cursorOf = (text: string) => text.split("\n").find((l) => l.startsWith("▸"))?.match(/r-\d\d/)?.[0]
/** Enter in the focused field: the input's `enter` (the native renderer sends it on Return; TestHost has no editor). */
const enter = (play: any): Effect.Effect<void> => play.fire(Locator.tag("input"), "enter", {})

describe("the component set: the table (#338)", () => {
  it.effect("j, k, g, G move the cursor; Space marks the row under it, and again unmarks it", () =>
    host(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiTable, tableProps(5))
      assert.strictEqual(cursorOf(textOf(play)), "r-00")
      yield* play.pressKey("j")
      yield* play.pressKey("j")
      yield* play.pressKey("k")
      assert.strictEqual(cursorOf(textOf(play)), "r-01")
      yield* play.pressKey("g", { shift: true })
      assert.strictEqual(cursorOf(textOf(play)), "r-49")
      yield* play.pressKey("g")
      assert.strictEqual(cursorOf(textOf(play)), "r-00")
      yield* play.pressKey("space")
      assert.match(textOf(play), /^▸• r-00/m, "the mark, drawn as a glyph")
      yield* play.pressKey("j")
      yield* play.pressKey("space")
      assert.match(textOf(play), /^ • r-00/m)
      assert.match(textOf(play), /^▸• r-01/m)
      yield* play.pressKey("k")
      yield* play.pressKey("space")
      assert.match(textOf(play), /^▸  r-00/m, "Space again unmarks")
    })))

  it.effect("only the rows the layout model gives are mounted, as the cursor moves through all of them", () =>
    host(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiTable, tableProps(7))
      for (let step = 0; step < N + 3; step++) {
        const shown = mounted(play)
        const cursor = Number(cursorOf(textOf(play))!.slice(2))
        const w = tableWindow({ cursor, marks: [] }, ids, 7)
        assert.strictEqual(shown.length, w.end - w.start, `step ${step}: ${shown.length} rows mounted`)
        assert.deepStrictEqual(shown.map((t) => t.match(/r-\d\d/)![0]), ids.slice(w.start, w.end), `step ${step}`)
        yield* play.pressKey("j")
      }
      assert.strictEqual(cursorOf(textOf(play)), "r-49", "the cursor stops at the last row")
    })))

  it("the window holds the cursor, and is never taller than asked or than the rows", () => {
    for (const height of [1, 2, 5, 7, 60]) {
      for (let cursor = 0; cursor < N; cursor += 7) {
        const w = tableWindow({ cursor, marks: [ids[3]!] }, ids, height)
        assert.isAtMost(w.end - w.start, Math.min(height, N))
        assert.isTrue(w.start <= cursor && cursor < w.end)
        assert.strictEqual(w.rows.filter((r) => r.selected).length, 1)
      }
    }
    assert.strictEqual(tableWindow({ cursor: 0, marks: [] }, [], 5).rows.length, 0)
  })
})

describe("the component set: the tree (#338)", () => {
  const value = { id: "o-1", customer: { name: "Ana", email: "a@x" }, lines: [{ sku: "tea" }, { sku: "oolong" }] }

  it.effect("l opens the branch under the cursor (then steps in), h closes it (or steps out)", () =>
    host(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiTree, { value, rows: 20, active: true, width: 60 })
      const cur = () => linesOf(play).find((l) => l.startsWith("▸"))!
      assert.match(cur(), /id/)
      yield* play.pressKey("j")
      assert.match(cur(), /▸ customer/)
      yield* play.expect(Locator.text(/name/)).toBeAbsent()
      yield* play.pressKey("l")
      yield* play.expect(Locator.text(/name\s+"Ana"/)).toExist()
      assert.match(cur(), /▾ customer/, "opening keeps the cursor on its node")
      yield* play.pressKey("l")
      assert.match(cur(), /name/, "l on an open branch steps in")
      yield* play.pressKey("h")
      assert.match(cur(), /▾ customer/, "h on a leaf steps out to its parent")
      yield* play.pressKey("h")
      yield* play.expect(Locator.text(/name/)).toBeAbsent()
      assert.match(cur(), /▸ customer/)
      yield* play.pressKey("j")
      yield* play.pressKey("l")
      yield* play.expect(Locator.text(/2 items/)).toExist()
      yield* play.expect(Locator.text(/^\s*▸?\s*▸ 0/m)).toExist()
    })))

  it("a tree's lines: a branch's size, a leaf's value, each child under its open parent", () => {
    const lines = treeLines(value, ["/lines", "/lines/1"])
    assert.deepStrictEqual(lines.map((l) => [l.id, l.depth, l.value]), [
      ["/id", 0, `"o-1"`], ["/customer", 0, copy.components.items(2, false)], ["/lines", 0, copy.components.items(2, true)],
      ["/lines/0", 1, copy.components.items(1, false)], ["/lines/1", 1, copy.components.items(1, false)], ["/lines/1/sku", 2, `"oolong"`]
    ])
    assert.deepStrictEqual(treeLines(7, []).map((l) => l.value), ["7"])
  })
})

describe("the component set: the typed field (#338)", () => {
  it.effect("Enter confirms only the text asked for; a wrong one says so and stays", () =>
    host(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiConfirm, { expected: "48213", active: true, width: 60 })
      yield* play.expect(Locator.text(/Type 48213 to confirm/)).toExist()
      yield* play.type("48231")
      yield* enter(play)
      yield* play.expect(Locator.text(/That is not 48213/)).toExist()
      assert.strictEqual(play.root.emitted.length, 0)
      yield* play.fire(Locator.tag("input"), "input", { value: "48213" })
      yield* play.expect(Locator.text(/it matches/)).toExist()
      yield* enter(play)
      assert.deepStrictEqual(play.root.emitted.map((e) => e._tag), ["Confirmed"])
    })))

  it("a typed key is the key's last five characters, as the guide's Confirmation says", () => {
    assert.strictEqual(typedKey("o-48213"), "48213")
    assert.strictEqual(typedKey("ab"), "ab")
    assert.strictEqual(typedKey("create:6f1d2e9a"), "1d2e9a".slice(-5))
  })
})

describe("the component set: the small parts (#338)", () => {
  it("a chip is the status's word and tone; the terminal draws its glyph", () => {
    for (const s of galleryStatuses) assert.deepStrictEqual(chip(s), { status: s, word: statuses[s].word, tone: statuses[s].tone })
  })

  it("each state has its chip, its words and, for an error, its next step", () => {
    for (const k of stateKinds) {
      const v = stateView(k, "x")
      assert.strictEqual(v.chip.word, k === "error" ? "error" : k)
      assert.strictEqual(v.next === null, k !== "error", k)
    }
  })

  it("a sparkline: one level per value, the last width of them, lowest to highest", () => {
    assert.strictEqual(sparkline([0, 7], 10), "▁█")
    assert.strictEqual(sparkline([1, 2, 3, 4, 5, 6, 7, 8], 4), "▁▃▆█")
    assert.strictEqual(sparkline([5, 5, 5], 3), "▄▄▄")
    assert.strictEqual(sparkline([], 3), "")
    assert.strictEqual(sparkline([-1, Number.NaN, 4], 3), "▁▁█")
  })
})

describe("the component set: the gallery (#338)", () => {
  const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
  const world = {
    types: ["order"],
    rows: Array.from({ length: 30 }, (_, i) => row("order", `o-${48200 + i}`, t(59 - i), i + 1)),
    details: [detail("order", "o-48200", { id: "o-48200", customer: { name: "Ana" }, total: "49.99" }, 1)]
  }
  const provided = <A, E, R>(self: Effect.Effect<A, E, R>) =>
    self.pipe(Effect.provide(worldLayer(world).pipe(Layer.provideMerge(TestHost.layer()))), Effect.scoped)

  it.effect("] pages through every part on the world's rows; Tab gives the keys to the tree", () =>
    provided(Effect.gen(function*() {
      const play = yield* OpenTuiPlay.make(TuiGallery, { width: 100, height: 30, connection: "local" })
      yield* play.expect(Locator.text(/Status chips/)).toExist()
      for (const s of Object.values(statuses)) yield* play.expect(Locator.text(new RegExp(`${s.terminal} ${s.word}`))).toExist()
      yield* play.expect(Locator.text(/Waiting for the actors/)).toExist()
      yield* play.pressKey("]")
      yield* play.expect(Locator.text(/shem inspect order o-48200/)).toExist()
      yield* play.expect(Locator.text(/local › Actors › order › o-48200 › State/)).toExist()
      yield* play.expect(Locator.text(/Retried o-48200/)).toExist()
      yield* play.pressKey("]")
      yield* play.expect(Locator.text(/1 of 30/)).toBeAbsent()
      yield* play.expect(Locator.text(/o-48200/)).toExist()
      yield* play.pressKey("j")
      assert.match(linesOf(play).find((l) => l.startsWith("▸"))!, /o-48201/, "the table has the keys")
      yield* play.pressKey("tab")
      yield* play.pressKey("j")
      yield* play.pressKey("l")
      yield* play.expect(Locator.text(/name\s+"Ana"/)).toExist()
      yield* play.pressKey("]")
      yield* play.expect(Locator.text(/Actor\s+order o-48200/)).toExist()
      yield* play.expect(Locator.text(/Type 48200 to confirm/)).toExist()
      yield* play.type("48200")
      yield* enter(play)
      yield* play.expect(Locator.text(/the gallery writes nothing/)).toExist()
      yield* play.pressKey("]")
      yield* play.expect(Locator.text(/Status chips/)).toExist()
    })))
})
