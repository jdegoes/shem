// Ticket 414, system: the real `shem console --web` over a `shem dev` with the shop seed (test/fixture/shop/app.ts:
// the incident's orders, payments, inventory and shipments), in a real browser. The fixture gives the console the
// module the dev serves, so the sidebar lists the shop's four types, each with the count `shem actors` gives, and
// one type's list holds its rows. Planted: the same check over a console given the test app (counter and cart)
// finds the shop missing, so the check would see the fixture pass the wrong app.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { APP, type Dev, orderKey, SHOP, startDev } from "../../fixture/shem-dev.ts"
import { scaled, type Servers, startWalk, type Walk } from "./walk.ts"

let shop: Dev, web: WebConsole, wrong: WebConsole
beforeAll(async () => {
  shop = await startDev({ seed: "shop" })
  ;[web, wrong] = await Promise.all([startWebConsole(shop), startWebConsole({ ...shop, app: APP })])
}, scaled(240_000))
afterAll(async () => { await web?.stop(); await wrong?.stop(); await shop?.stop() }, scaled(60_000))

const serversOf = (console: WebConsole): Servers => ({ dev: shop, web: console, stop: async () => {} })
/** Each shop type's count, as `shem actors` gives it. */
const counts = () => Object.fromEntries(shop.types.map((t) =>
  [t, (JSON.parse(shop.shem(["actors", t, "--json"])) as { actors: ReadonlyArray<unknown> }).actors.length]))

/** What the console shows wrong of the shop: each type missing from the sidebar or with another count, and the
 *  order list's rows not the seed's orders. Empty when it shows the shop. */
const shopProblems = async (walk: Walk, want: Readonly<Record<string, number>>): Promise<ReadonlyArray<string>> => {
  const out: Array<string> = []
  const sidebar = walk.page.locator("aside.sidebar")
  await sidebar.waitFor()
  // (the counts read once the list has loaded: until then they are "…")
  await walk.page.waitForFunction(() => document.querySelector('[role="grid"]') !== null || document.querySelector(".placeholder") !== null, undefined, { timeout: scaled(30_000) })
  for (const [type, n] of Object.entries(want)) {
    const entry = sidebar.locator(`[data-entry="type:${type}"]`)
    if (await entry.count() === 0) { out.push(`no sidebar entry for ${type}`); continue }
    const ok = await walk.page.waitForFunction(([sel, w]) => document.querySelector(sel!)?.querySelector(".count")?.textContent === w, [`[data-entry="type:${type}"]`, String(n)], { timeout: scaled(15_000) }).then(() => true, () => false)
    if (!ok) out.push(`${type}: the sidebar's count is ${await entry.locator(".count").textContent()}, not ${n}`)
  }
  await walk.page.goto(`${walk.page.url().split("/").slice(0, 3).join("/")}/actors/order`)
  // (the list shown: the screen's own section, not the full list kept hidden behind it)
  const GRID = 'main section:not([hidden]) [role="grid"]'
  const rows = await walk.page.waitForFunction(([sel, w]) => {
    const n = document.querySelector(sel!)?.getAttribute("aria-rowcount")
    return n === w ? n : false
  }, [GRID, String(want.order)], { timeout: scaled(15_000) }).then((h) => h.jsonValue(), () => walk.page.locator(GRID).first().getAttribute("aria-rowcount").catch(() => null))
  if (rows !== String(want.order)) out.push(`the order list holds ${rows} rows, not ${want.order}`)
  else {
    const keys = await walk.page.locator(`${GRID} tbody tr`).evaluateAll((ns) => ns.map((n) => n.getAttribute("data-row")))
    const known = new Set([...SHOP.legacy, ...SHOP.fresh].map(orderKey))
    const strays = keys.filter((k) => k === null || !known.has(k.split("\u0000").slice(1).join("\u0000")))
    if (strays.length > 0) out.push(`rows that are not the seed's orders: ${strays.slice(0, 3).join(", ")}`)
  }
  return out
}

describe("the web console over the shop seed (ticket 414)", () => {
  it("the sidebar lists the shop's four types with their counts, and the order list holds the seed's orders", async () => {
    const want = counts()
    assert.deepStrictEqual(Object.keys(want), ["order", "payment", "inventory", "shipment"])
    assert.strictEqual(want.order, SHOP.legacy.length + SHOP.fresh.length)
    const walk = await startWalk({ servers: serversOf(web) })
    try { assert.deepStrictEqual(await shopProblems(walk, want), []) } finally { await walk.close() }
  }, scaled(240_000))

  it("planted: a console given the test app instead fails the same check", async () => {
    const walk = await startWalk({ servers: serversOf(wrong) })
    try {
      const problems = await shopProblems(walk, counts())
      assert.include(problems.join("\n"), "no sidebar entry for order")
    } finally { await walk.close() }
  }, scaled(240_000))
})

describe("the Actors list fills the viewport over the shop seed (ticket 415)", () => {
  // (the shop's 87 actors are more than fit at 900 px: the rows reach the status bar, less than a row short; the
  //  rest scroll inside the list's card; and the cursor moved past the fold, to the last row, is scrolled into view)
  /** The list's fit: the blank below its last row, a row's height, the rows drawn, and whether its card scrolls. */
  const fitOf = (walk: Walk) => walk.page.evaluate(() => {
    const section = document.querySelector('main section[aria-label^="Actors"]:not([hidden])')!
    const bar = document.querySelector("footer.statusbar")!.getBoundingClientRect()
    // (the space there is: down to the status bar, whatever the card's own height)
    const bottom = Math.min(bar.top, document.querySelector("main")!.getBoundingClientRect().bottom)
    const rows = [...section.querySelectorAll("tbody tr")].map((r) => r.getBoundingClientRect())
    const last = Math.max(...rows.map((r) => r.bottom))
    const cursor = section.querySelector("tbody tr.cursor")?.getBoundingClientRect()
    return {
      gap: Math.max(0, bottom - last), row: rows[0]!.height, drawn: rows.length, scrolls: section.scrollHeight > section.clientHeight,
      cursorShown: cursor !== undefined && cursor.top >= section.getBoundingClientRect().top && cursor.bottom <= bottom + 1
    }
  })
  for (const width of [760, 1120, 1440]) it(`at ${width}x900: the rows fill the space down to the status bar, and the rest scroll`, async () => {
    const walk = await startWalk({ servers: serversOf(web) })
    try {
      await walk.page.setViewportSize({ width, height: 900 })
      const all = String(Object.values(counts()).reduce((a, b) => a + b, 0))
      await walk.page.waitForFunction((n) => document.querySelector('main section:not([hidden]) [role="grid"]')?.getAttribute("aria-rowcount") === n, all)
      await walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 300))))
      const fit = await fitOf(walk)
      assert.isBelow(fit.gap, fit.row, `at ${width}px: ${fit.gap}px blank below the last row (${fit.drawn} rows drawn of ${all})`)
      assert.isTrue(fit.scrolls, "the rows past the fold scroll")
      await walk.press("G")
      await walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 300))))
      assert.isTrue((await fitOf(walk)).cursorShown, "the cursor's row, the last, is scrolled into view")
    } finally { await walk.close() }
  }, scaled(240_000))
})

describe("the actor detail fits its pane over the shop seed (ticket 424)", () => {
  // (the detail opened from all actors, at the first row: its tabs each wholly inside the pane, its status chip led
  //  by a glyph, never a separator; and, beside it, no TYPE value cut while KEY has room)
  /** What the detail and the list beside it draw wrong: empty when they fit. Read once both are drawn. */
  const detailProblems = (walk: Walk) => walk.page.evaluate(() => {
    const out: Array<string> = []
    const pane = document.querySelector("main .pane")!.getBoundingClientRect()
    for (const t of document.querySelectorAll('main .pane [role="tab"]')) {
      const r = t.getBoundingClientRect()
      if (r.width === 0 || r.left < pane.left - 0.5 || r.right > pane.right + 0.5 || r.top < pane.top - 0.5 || r.bottom > pane.bottom + 0.5) {
        out.push(`the tab "${t.textContent}" at ${Math.round(r.left)} to ${Math.round(r.right)}, outside the pane's ${Math.round(pane.left)} to ${Math.round(pane.right)}`)
      }
    }
    const chip = (document.querySelector("main .pane .detail-status")?.textContent ?? "").trimStart()
    if (/^[·•|—–-]/.test(chip)) out.push(`the status chip "${chip}" starts with a separator`)
    // (beside the detail: a TYPE value is cut when its text is wider than its cell's content box; KEY has room for
    //  it when the key column's content box is wider than its widest key by at least the type's shortfall)
    const list = document.querySelector("main.split section.actors:not([hidden]) table.actgrid")
    if (list !== null) {
      const need = (td: Element) => { const r = document.createRange(); r.selectNodeContents(td); return r.getBoundingClientRect().width }
      const box = (td: Element) => { const s = getComputedStyle(td); return td.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) }
      const keys = [...list.querySelectorAll("tbody td.c-key")]
      const spare = keys.length === 0 ? 0 : Math.min(...keys.map((k) => box(k) - need(k)))
      for (const td of list.querySelectorAll("tbody td.c-type")) {
        const short = need(td) - box(td)
        if (short > 0.5 && spare >= short) out.push(`the TYPE "${td.textContent}" is cut by ${Math.round(short)}px while KEY has ${Math.round(spare)}px to spare`)
      }
    }
    return [...new Set(out)]
  })
  for (const width of [760, 1120, 1440]) it(`at ${width}x900: every tab inside the pane, the chip led by its glyph, no TYPE cut beside it`, async () => {
    const walk = await startWalk({ servers: serversOf(web) })
    try {
      await walk.page.setViewportSize({ width, height: 900 })
      const all = String(Object.values(counts()).reduce((a, b) => a + b, 0))
      await walk.page.waitForFunction((n) => document.querySelector('main section:not([hidden]) [role="grid"]')?.getAttribute("aria-rowcount") === n, all)
      await walk.press("g")
      await walk.press("Enter")
      // (read once the detail has drawn its header and its tabs: the chip comes with the inspect's answer)
      await walk.page.locator("main .pane .detail-status").waitFor({ timeout: scaled(20_000) })
      await walk.page.locator('main .pane [role="tab"]').first().waitFor()
      await walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 300))))
      // (from 1120 px the list stands beside the detail: its TYPE cells are there to read)
      if (width >= 1120) assert.isAbove(await walk.page.locator("main.split section.actors:not([hidden]) table.actgrid tbody td.c-type").count(), 0, "the list beside the detail")
      assert.deepStrictEqual(await detailProblems(walk), [], `at ${width}px`)
    } finally { await walk.close() }
  }, scaled(240_000))
})

describe("the Actors list's columns fit its card over the shop seed (ticket 422)", () => {
  /** Each header drawn (not `display: none`), with its box, and the card's box. */
  const headsOf = (walk: Walk) => walk.page.evaluate(() => {
    const section = document.querySelector('main section[aria-label^="Actors"]:not([hidden])')!
    const card = section.getBoundingClientRect()
    const heads = [...section.querySelectorAll("thead th")].filter((th) => getComputedStyle(th).display !== "none").map((th) => {
      const b = th.getBoundingClientRect()
      return { text: (th as HTMLElement).innerText.trim(), left: b.left, right: b.right, sorted: (th.getAttribute("aria-sort") ?? "none") !== "none" }
    })
    return { card: { left: card.left, right: card.right }, heads }
  })
  for (const width of [760, 1119]) it(`at ${width}x900: every header drawn lies wholly inside the card, and the sort column is shown`, async () => {
    const walk = await startWalk({ servers: serversOf(web) })
    try {
      await walk.page.setViewportSize({ width, height: 900 })
      const all = String(Object.values(counts()).reduce((a, b) => a + b, 0))
      await walk.page.waitForFunction((n) => document.querySelector('main section:not([hidden]) [role="grid"]')?.getAttribute("aria-rowcount") === n, all)
      await walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 300))))
      const { card, heads } = await headsOf(walk)
      const out = heads.filter((h) => h.left < card.left - 0.5 || h.right > card.right + 0.5)
      assert.deepStrictEqual(out.map((h) => `${h.text} [${Math.round(h.left)}, ${Math.round(h.right)}]`), [], `at ${width}px: headers past the card [${Math.round(card.left)}, ${Math.round(card.right)}]`)
      assert.isTrue(heads.some((h) => h.sorted), `at ${width}px: the sort column is shown (${heads.map((h) => h.text).join(", ")})`)
      for (const keep of [copy.list.heads.status, copy.list.heads.type, copy.list.heads.key])
        assert.isTrue(heads.some((h) => h.text.startsWith(keep)), `${keep} is kept`)
      // the columns dropped are named by the count, never gone silently
      const drawn = new Set(heads.map((h) => h.text.replace(/ [↑↓]$/, "").toLowerCase()))
      const gone = ["mode", "turn", "version", "last activity", "open"].filter((c) => !drawn.has(c))
      const note = walk.page.locator('main section:not([hidden]) [role="note"].hiddencols')
      if (gone.length === 0) assert.strictEqual(await note.count(), 0)
      else assert.strictEqual(await note.textContent(), copy.list.hiddenColumns(gone), `at ${width}px`)
      // a state column a person adds goes last: every built-in column that may go goes first; where even then it
      // cannot fit (760 px, beside the columns that always stay), the note names it
      await walk.page.getByRole("textbox", { name: copy.web.list.columnField }).focus()
      await walk.page.keyboard.type("state.total")
      await walk.press("Enter")
      await walk.page.waitForFunction(() => new URL(location.href).searchParams.get("cols") === "state.total")
      await walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 300))))
      const after = await headsOf(walk)
      const shownState = after.heads.some((h) => h.text.startsWith("state.total"))
      const afterGone = ["mode", "turn", "version", "last activity", "open"].filter((c) => !after.heads.some((h) => h.text.replace(/ [↑↓]$/, "").toLowerCase() === c))
      if (shownState) assert.isTrue(afterGone.length >= gone.length, "the state column took a built-in's room, never kept one over it")
      else {
        assert.deepStrictEqual(afterGone, ["mode", "turn", "version", "open"], `at ${width}px: the state column goes only once every built-in that may go has`)
        assert.strictEqual(await note.textContent(), copy.list.hiddenColumns([...afterGone, "state.total"]))
      }
      assert.deepStrictEqual(after.heads.filter((h) => h.left < after.card.left - 0.5 || h.right > after.card.right + 0.5).map((h) => h.text), [], `at ${width}px, with a state column`)
      assert.isTrue(after.heads.some((h) => h.sorted), "the sort column is still shown")
    } finally { await walk.close() }
  }, scaled(240_000))
})
