// Ticket 439, system: the headers of the real `shem console --web`'s tables over a `shem dev` with the shop seed
// (test/fixture/shop/app.ts), in a real browser. At 760, 1120 and 1440 by 900, every header the Events table and the
// Actors list draw (the list alone, with a state column, and beside an actor's detail) shows its whole text: its
// `scrollWidth` is at most its `clientWidth` (decision 1016's readable headers). A column that cannot fit its header
// is dropped, and the hidden-columns note names it, in the table's order.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { SPLIT_COLUMNS } from "../../../src/core/frame.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { scaled, type Servers, startWalk, type Walk } from "./walk.ts"

let shop: Dev, web: WebConsole
beforeAll(async () => {
  shop = await startDev({ seed: "shop" })
  web = await startWebConsole(shop)
}, scaled(240_000))
afterAll(async () => { await web?.stop(); await shop?.stop() }, scaled(60_000))

const servers = (): Servers => ({ dev: shop, web, stop: async () => {} })
const settle = (walk: Walk, ms = 300) => walk.page.evaluate((ms) => new Promise((go) => requestAnimationFrame(() => setTimeout(go, ms))), ms)
const EVENTS = 'main section[aria-label="Events"]'
const LIST = 'main section[aria-label^="Actors"]:not([hidden])'
/** The state column the list is given, so a header with its remove button is drawn where it fits. */
const STATE = "state.total"

/** Each drawn header of the table in `sel`: its text, its `scrollWidth` and `clientWidth`, and, to the subpixel (which
 *  the two round away, while the browser cuts the text with … for a fraction of a pixel), its text's width and its
 *  content box's; with the note. */
const headsOf = (walk: Walk, sel: string) => walk.page.evaluate((sel) => {
  const section = document.querySelector(sel)!
  // (the mark's header is for a screen reader alone, out of the flow: it draws no text to cut)
  const heads = [...section.querySelectorAll('[role="grid"] thead th')]
    .filter((th) => getComputedStyle(th).display !== "none" && th.querySelector(":scope > .sr") === null)
  const note = section.querySelector('[role="note"].hiddencols')
  const textWidth = (el: Element) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    return r.getBoundingClientRect().width
  }
  const box = (el: Element) => {
    const s = getComputedStyle(el)
    return el.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth)
  }
  return {
    heads: heads.map((th) => ({ text: (th.textContent ?? "").trim(), scroll: th.scrollWidth, client: th.clientWidth, width: textWidth(th), room: box(th) })),
    note: note === null ? null : note.textContent
  }
}, sel)

/** The headers cut: each drawn header whose text runs past its box (by `scrollWidth`, or by a hundredth of a pixel
 *  measured), said with its widths. */
const cutOf = (heads: ReadonlyArray<{ readonly text: string; readonly scroll: number; readonly client: number; readonly width: number; readonly room: number }>) =>
  heads.filter((h) => h.scroll > h.client || h.width > h.room + 0.01)
    .map((h) => `${h.text} (scroll ${h.scroll} > client ${h.client}, or text ${h.width.toFixed(2)} > box ${h.room.toFixed(2)})`)

const WIDTHS = [760, 1120, 1440]

describe("every header a table draws shows its whole text (ticket 439)", () => {
  for (const width of WIDTHS) it(`Events at ${width}x900: no header cut, and a column dropped is named`, async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await walk.page.setViewportSize({ width, height: 900 })
      await walk.page.goto(`${web.origin}/events`)
      await walk.page.locator(`${EVENTS} .evlive [role=status]`).waitFor()
      // (a row in the tail: an order created, through the CLI)
      const id = `o-439-${process.pid}-${width}`
      const { key } = JSON.parse(shop.shem(["create", "order", JSON.stringify({ id })])) as { key: string }
      await walk.page.waitForFunction(([sel, id, key]) => {
        const text = document.querySelector(`${sel} [role="grid"] tbody`)?.textContent ?? ""
        return text.includes(id!) || text.includes(key!)
      }, [EVENTS, id, key], { timeout: scaled(10_000) }).catch(async (e) => {
        throw new Error(`${e.message}; the tail: ${await walk.page.locator(EVENTS).textContent()}`)
      })
      await settle(walk)
      const { heads, note } = await headsOf(walk, EVENTS)
      assert.deepStrictEqual(cutOf(heads), [], `Events at ${width}px: ${JSON.stringify(heads)}`)
      const shown = heads.map((h) => h.text)
      const gone = copy.tail.columns.filter((c) => !shown.includes(c)).map((c) => c.toLowerCase())
      // (at 760 a column cannot fit: it is dropped, never its header cut)
      if (width === 760) assert.isAbove(gone.length, 0, `Events at 760px drops a column: ${shown.join(", ")}`)
      if (gone.length === 0) assert.isNull(note, `Events at ${width}px`)
      else assert.strictEqual(note, copy.list.hiddenColumns(gone), `Events at ${width}px: ${shown.join(", ")}`)
    } finally { await walk.close() }
  }, scaled(240_000))

  for (const width of WIDTHS) it(`the Actors list at ${width}x900, alone and beside the detail: no header cut, and a column dropped is named`, async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await walk.page.setViewportSize({ width, height: 900 })
      await walk.page.goto(`${web.origin}/?cols=${encodeURIComponent(STATE)}`)
      await walk.page.locator(`${LIST} [role="grid"] tbody tr`).first().waitFor()
      await walk.page.waitForFunction((sel) => document.querySelector(sel)?.getAttribute("aria-busy") !== "true", LIST)
      await settle(walk)
      const alone = await headsOf(walk, LIST)
      assert.deepStrictEqual(cutOf(alone.heads), [], `the list at ${width}px: ${JSON.stringify(alone.heads)}`)
      // (the mark's header is for a screen reader alone; the rest are the labels, a sort's arrow after its own)
      const labels = Object.values(copy.list.heads).slice(1)
      const shown = alone.heads.map((h) => h.text)
      const has = (label: string) => shown.some((t) => t === label || t.startsWith(`${label} `))
      const gone = [...labels.filter((l) => !has(l)).map((l) => l.toLowerCase()), ...(has(STATE) ? [] : [STATE])]
      if (gone.length === 0) assert.isNull(alone.note, `the list at ${width}px`)
      else assert.strictEqual(alone.note, copy.list.hiddenColumns(gone), `the list at ${width}px: ${shown.join(", ")}`)
      if (width < SPLIT_COLUMNS * 8) return
      // beside the detail: an actor opened from the list
      await walk.press("j")
      await walk.press("Enter")
      await walk.page.locator("main section:has(> .detail-head)").waitFor()
      await settle(walk)
      const beside = await headsOf(walk, LIST)
      assert.isAbove(beside.heads.length, 0, `beside the detail at ${width}px: the list is shown`)
      assert.deepStrictEqual(cutOf(beside.heads), [], `beside the detail at ${width}px: ${JSON.stringify(beside.heads)}`)
    } finally { await walk.close() }
  }, scaled(240_000))
})
