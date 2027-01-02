// Ticket 347, unit (pure): the terminal detail's layout in src/tui/layout.ts. The header folds at 120 columns, as the
// core's screen says (`FOLD_COLUMNS`): at 119 it keeps turn, mode and version and folds the open receipts and the
// provider behind `⋯ 2`, the write keys into More; at 120 it shows them all, the keys beside the facts where they fit
// or on their own line. The tab strip fits its width wherever its digits alone do, keeps every digit, and a wider
// strip never has shorter labels than a narrower.
import { assert, describe, it } from "@effect/vitest"
import { AsyncResult } from "effect/reactivity"
import { actorScreenOf, FOLD_COLUMNS, TERMINAL_TABS } from "../../../src/core/actor-screen.ts"
import type { ActorDetailModel } from "../../../src/core/actor-detail.ts"
import { copy } from "../../../src/core/copy.ts"
import { detailHeader, displayWidth, tabStrip } from "../../../src/tui/layout.ts"
import { detail } from "../harness.ts"

const model: ActorDetailModel = { tab: "state", generation: 0, scroll: 0, viewport: 10 } as ActorDetailModel
const screenAt = (columns: number) =>
  actorScreenOf({ type: "order", key: "o-1", columns, drawn: TERMINAL_TABS, provider: "sqlite" }, model, AsyncResult.success(detail("order", "o-1", { id: "o-1" }, 41)), Date.now())

describe("the detail's header folds at 120 columns (#347)", () => {
  it("at 119: turn, mode and version kept, the rest behind ⋯ 2, the keys into More; at 120, all of them", () => {
    assert.strictEqual(FOLD_COLUMNS, 120)
    const narrow = detailHeader(screenAt(119), 117)
    assert.include(narrow.left, "turn 41")
    assert.include(narrow.left, "⋯ 2")
    assert.notInclude(narrow.left, "sqlite")
    assert.strictEqual(narrow.right, copy.actor.more)
    const wide = detailHeader(screenAt(120), 220)
    assert.include(wide.left, "provider sqlite")
    assert.notInclude(wide.left, "⋯")
    assert.match(wide.right, /^c invoke .* x cancel$/)
    const tight = detailHeader(screenAt(120), 118)
    assert.strictEqual(tight.right, "")
    assert.match(tight.below ?? "", /^c invoke .* x cancel$/, "where the keys do not fit beside the facts, they take their own line")
  })
  it("no key is dropped for a tab the terminal does not draw: x cancel on Invocations, Timers and Agent", () => {
    for (const tab of ["invocations", "timers", "agent"] as const) {
      const s = actorScreenOf({ type: "order", key: "o-1", columns: 160, drawn: TERMINAL_TABS }, { ...model, at: tab } as ActorDetailModel,
        AsyncResult.success(detail("order", "o-1", {}, 1)), Date.now())
      assert.strictEqual(s.actions.find((a) => a.action === "cancel")?.key, "x", tab)
      assert.strictEqual(s.body?._tag, "NotHere", tab)
    }
  })
})

describe("the tab strip (#347)", () => {
  const tabs = screenAt(120).tabs
  it("fits its width wherever its digits alone do, and keeps every digit", () => {
    for (let width = 30; width <= 160; width++) {
      const line = tabStrip(tabs, width)
      assert.isAtMost(displayWidth(line), width, `${width}`)
      for (let d = 1; d <= 9; d++) assert.include(line, String(d), `${width}: digit ${d}`)
    }
  })
  it("a wider strip never has shorter labels; the one shown is in brackets", () => {
    const letters = (s: string) => s.replace(/[^A-Za-z]/g, "").length
    for (let width = 30; width < 160; width++) assert.isAtLeast(letters(tabStrip(tabs, width + 1)), letters(tabStrip(tabs, width)), `${width}`)
    assert.include(tabStrip(tabs, 160), "[1 State]")
  })
  // (ticket 528: every width from the digits alone to the whole labels, each tab selected in turn: each label is its
  //  whole name or its digit alone, never a word cut; the selected tab's name is whole wherever it fits beside the
  //  other digits, 80 columns among them)
  it("no label is cut mid-word at any width, for each tab selected; the selected one's name is whole where it fits", () => {
    const names = new Map(tabs.map((t) => { const [d, ...w] = t.label.split(" "); return [d!, w.join(" ")] as const }))
    // (every failure gathered, each kind named: a word cut, or the selected tab not whole where it fits)
    const cut: Array<string> = [], notWhole: Array<string> = []
    for (const at of tabs.map((t) => t.tab)) {
      const shown = tabs.map((t) => ({ ...t, selected: t.tab === at }))
      const selected = shown.find((t) => t.selected)!
      const [digit] = selected.label.split(" ")
      const digits = shown.map((t) => t.selected ? `[${t.label.split(" ")[0]}]` : ` ${t.label.split(" ")[0]} `).join("")
      const whole = displayWidth(tabStrip(shown, 400))
      const room = displayWidth(digits) + names.get(digit!)!.length + 1
      for (let width = displayWidth(digits); width <= whole; width++) {
        const line = tabStrip(shown, width)
        for (const [, d, name] of line.matchAll(/(\d)(?: ([A-Za-z]+))?/g)) {
          if (name !== undefined && name !== names.get(d!)) cut.push(`${at} at ${width}: "${name}" is ${names.get(d!)} cut, in "${line}"`)
        }
        if (width >= room && !line.includes(`[${selected.label}]`)) notWhole.push(`${at} at ${width}: the selected tab not whole, in "${line}"`)
      }
      if (!tabStrip(shown, 78).includes(`[${selected.label}]`)) notWhole.push(`${at} at 78 (80 columns): the selected tab not whole`)
    }
    assert.deepStrictEqual({ cut: cut.length, notWhole: notWhole.length }, { cut: 0, notWhole: 0 },
      `words cut, the first: ${cut.slice(0, 3).join("; ")}\nselected not whole, the first: ${notWhole.slice(0, 3).join("; ")}`)
  })
})
