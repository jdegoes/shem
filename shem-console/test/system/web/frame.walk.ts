// Ticket 195, system: the frame of the real `shem console --web` in a real browser (Playwright; Chromium under npm
// test), keyboard only: each link is focused and followed with Enter, and every step is judged by the walk helper
// (walk.ts: no page error, no dead control, no history added by Esc, axe on each page). It opens every link of every
// list the frame draws (the sidebar's, the breadcrumb's) and checks that no other view's state changed (the list's
// cursor, the detail's tab); it goes back and forward with the browser's own history; and it folds the frame at 1024
// and 800px (the header behind ⋯, the agent panel over the content).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Locator } from "playwright"
import { copy } from "../../../src/core/copy.ts"
import { SPLIT_COLUMNS } from "../../../src/core/frame.ts"
import { type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers
beforeAll(async () => { servers = await startServers() }, 120_000)
afterAll(async () => { await servers?.stop() }, 30_000)

const F = copy.web.frame
const settle = (walk: Walk) => walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 150))))
const path = (walk: Walk) => { const u = new URL(walk.page.url()); return `${u.pathname}${u.search}` }
/** The all-actors list's cursor: the actor its selected row names. */
const cursor = (walk: Walk) => walk.page.locator('section[aria-label="Actors"] [aria-selected="true"][data-row]').getAttribute("data-row")
/** A link followed by the keyboard: focused, then Enter (judged as a step). */
const follow = async (walk: Walk, link: Locator) => { await link.focus(); await walk.press("Enter") }
const sidebar = (walk: Walk) => walk.page.getByRole("complementary", { name: F.sidebar })
const back = async (walk: Walk) => { await walk.page.goBack(); await settle(walk) }
const forward = async (walk: Walk) => { await walk.page.goForward(); await settle(walk) }

describe("the frame, keyboard only", () => {
  it("every sidebar link opens its view, keeps the list's cursor, and back and forward move through them", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await walk.press("j")
      await walk.press("j")
      const kept = await cursor(walk)
      assert.isNotNull(kept)
      const home = path(walk)
      assert.match(home, /^\/\?connection=local$/, "the first address is the list's link")
      // (every link of the sidebar, as the list shows it: Events, then each type)
      const names = await sidebar(walk).locator("li:has(a)").evaluateAll((ns) => ns.map((n) => n.getAttribute("data-entry")!))
      assert.sameMembers(names, ["type:counter", "type:cart", "events"])
      for (const name of names) {
        await follow(walk, sidebar(walk).locator(`[data-entry="${name}"] a`))
        const opened = path(walk)
        assert.notStrictEqual(opened, home, `${name} opened a view`)
        assert.include(opened, "connection=local", `${name}: the link keeps the connection`)
        await back(walk)
        assert.strictEqual(path(walk), home, `back from ${name}`)
        assert.strictEqual(await cursor(walk), kept, `back from ${name}: the list's cursor is where it was`)
        await forward(walk)
        assert.strictEqual(path(walk), opened, `forward to ${name}`)
        await back(walk)
        assert.strictEqual(await cursor(walk), kept)
      }
      // Jobs and Checks are listed, marked not served, and are no links
      for (const off of ["jobs", "checks"]) {
        const entry = walk.page.locator(`[data-entry="${off}"]`)
        assert.include(await entry.textContent(), copy.frame.sidebar.notServed)
        assert.strictEqual(await entry.getByRole("link").count(), 0)
      }
    } finally { await walk.close() }
  }, 240_000)

  it("the detail's links: its tab is in the address, the breadcrumb leads to its type, and back keeps both views", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await walk.press("j")
      const kept = await cursor(walk)
      await walk.press("Enter")
      const actor = path(walk)
      assert.match(actor, /^\/actors\/[^/]+\/[^/?]+\?connection=local$/)
      // split: the list beside the detail, its cursor still on the actor opened
      assert.strictEqual(await walk.page.locator("main.split [role=separator]").count(), 1)
      assert.strictEqual(await cursor(walk), kept)
      await walk.press("2")
      assert.include(path(walk), "tab=events", "the Events tab is in the address")
      await back(walk)
      assert.strictEqual(path(walk), actor)
      assert.strictEqual(await walk.page.getByRole("tab", { selected: true }).textContent(), `1 ${copy.tabs.state}`, "back to the State tab")
      await forward(walk)
      assert.strictEqual(await walk.page.getByRole("tab", { selected: true }).textContent(), `2 ${copy.tabs.events}`)
      // o: full width and split again
      await walk.press("o")
      assert.strictEqual(await walk.page.locator("main.split").count(), 0)
      await walk.press("o")
      assert.strictEqual(await walk.page.locator("main.split").count(), 1)
      // the breadcrumb's type: that type's list; back returns to the detail on its tab
      const type = decodeURIComponent(actor.split("/")[2]!)
      await follow(walk, walk.page.getByRole("navigation", { name: F.breadcrumb }).getByRole("link", { name: type, exact: true }))
      assert.strictEqual(path(walk), `/actors/${encodeURIComponent(type)}?connection=local`)
      assert.strictEqual(await walk.page.locator(`section[aria-label="${copy.screens.ofType(type)}"]:not([hidden]) [role=grid]`).count(), 1)
      await back(walk)
      assert.include(path(walk), "tab=events")
      // Esc closes the detail without adding history (the walk's judge checks the history's length), onto the list
      // shown beneath it, the type's; the sidebar's Actors then finds the list of all with its cursor where it was
      await walk.press("Escape")
      assert.strictEqual(path(walk), `/actors/${encodeURIComponent(type)}?connection=local`)
      await follow(walk, sidebar(walk).locator('[data-entry="actors"] a'))
      assert.strictEqual(path(walk), "/?connection=local")
      assert.strictEqual(await cursor(walk), kept, "the list's cursor never moved")
    } finally { await walk.close() }
  }, 240_000)

  for (const width of [1024, 800]) it(`at ${width}px the header folds behind ⋯ and the agent panel overlays the content`, async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      assert.strictEqual(await walk.page.locator(".frame.narrow").count(), 0, "wide at 1280px")
      await walk.page.setViewportSize({ width, height: 800 })
      await walk.page.locator(".frame.narrow").waitFor()
      assert.strictEqual(await walk.page.locator("header").getByRole("navigation", { name: F.breadcrumb }).count(), 0, "the crumbs folded")
      const more = walk.page.getByRole("button", { name: F.more })
      await follow(walk, more)
      const menu = walk.page.getByRole("dialog", { name: F.more })
      assert.strictEqual(await menu.getByRole("navigation", { name: F.breadcrumb }).count(), 1, "behind ⋯: the crumbs")
      assert.strictEqual(await menu.getByRole("button", { name: new RegExp(F.search) }).count(), 1, "the search")
      await walk.press("Escape")
      assert.strictEqual(await menu.count(), 0, "Esc closes the menu")
      await walk.press("a")
      assert.strictEqual(await walk.page.locator("aside.agentpanel.overlay").count(), 1, "the agent panel overlays the content")
      const box = await walk.page.locator("aside.agentpanel").boundingBox()
      const main = await walk.page.locator("main").boundingBox()
      assert.isTrue(box !== null && main !== null && box.x < main.x + main.width, "over the main area, not beside it")
      await walk.press("Escape")
      assert.strictEqual(await walk.page.locator("aside.agentpanel").count(), 0)
      // nothing runs past the frame's width
      assert.isAtMost(await walk.page.evaluate(() => document.documentElement.scrollWidth), width)
      await walk.page.setViewportSize({ width: 1280, height: 800 })
      await walk.page.locator(".frame:not(.narrow)").waitFor()
    } finally { await walk.close() }
  }, 240_000)

  it("the top bar: the live indicator with its word, the user menu, Ctrl-\\ and the status bar", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      const live = walk.page.locator("header .live")
      assert.strictEqual(await live.textContent(), copy.frame.live.live)
      await walk.press("p")
      assert.strictEqual(await live.textContent(), copy.frame.live.paused)
      await walk.press("p")
      assert.strictEqual(await live.textContent(), copy.frame.live.live)
      // the gated fixture's token names no subject: the menu names it by its fingerprint
      const user = walk.page.locator("header button.avatar")
      assert.match(await user.getAttribute("aria-label") ?? "", /^signed in as token [0-9a-f]{8}$/)
      await follow(walk, user)
      assert.include(await walk.page.getByRole("dialog", { name: F.userMenuLabel }).textContent(), "on local")
      await walk.press("Escape")
      await walk.press("Control+\\")
      assert.strictEqual(await sidebar(walk).count(), 0, "Ctrl-\\ collapses the sidebar")
      await walk.press("Control+\\")
      assert.strictEqual(await sidebar(walk).count(), 1)
      // (a quiet application's events stream is answered, and so on, before any event arrives)
      await walk.page.waitForFunction(() => document.querySelector("footer")?.textContent?.includes("events on") === true, null, { timeout: 5_000 })
      const bar = await walk.page.locator("footer").textContent()
      assert.include(bar, "local · events on")
      assert.include(bar, "journal not served")
      assert.include(bar, "updated")
      assert.notInclude(bar, copy.frame.jobs.none, "no job service: no chip, and no claim of none")
    } finally { await walk.close() }
  }, 240_000)

  // (the two-pane breakpoint is 140 columns of 8px: 1 120px; at 760 and just below it the detail replaces the list)
  const BREAK = SPLIT_COLUMNS * 8
  for (const width of [760, BREAK - 1, BREAK, BREAK + 1, 1200, 1280, 1366, 1440]) it(`at ${width}px: an actor opened never overlaps its list, the status bar drops whole hints, the user menu is named`, async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.setViewportSize({ width, height: 800 })
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await settle(walk)
      await walk.press("j")
      const kept = await cursor(walk)
      await walk.press("Enter")
      await walk.page.getByRole("heading", { level: 2 }).waitFor()
      const visible = async (selector: string) => walk.page.locator(selector).evaluateAll((ns) => ns
        .filter((n) => (n as HTMLElement).offsetParent !== null && n.closest("[hidden]") === null)
        .map((n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
        .filter((r) => r.w > 0 && r.h > 0))
      // (every box of the list, its card, its table and each cell, against every box of the detail, its pane and each
      //  part: the panes' containers alone keep apart while a table runs out of its own under the other)
      const listSel = 'main section[aria-label^="Actors"]'
      const lists = await visible(listSel)
      const details = await visible("main section:has(> .detail-head)")
      assert.strictEqual(details.length, 1, "the detail is shown")
      const split = width >= BREAK
      assert.strictEqual(lists.length, split ? 1 : 0, split ? "beside its list" : "in place of its list (drill-down)")
      const listParts = await visible(`${listSel}, ${listSel} table, ${listSel} th, ${listSel} td`)
      const detailParts = await visible("main .pane, main section:has(> .detail-head), main section:has(> .detail-head) *")
      const meets = (l: { x: number; y: number; w: number; h: number }, d: typeof l) =>
        !(l.x + l.w <= d.x + 0.5 || d.x + d.w <= l.x + 0.5 || l.y + l.h <= d.y + 0.5 || d.y + d.h <= l.y + 0.5)
      const overlaps = listParts.flatMap((l) => detailParts.filter((d) => meets(l, d)).map((d) => `${JSON.stringify(l)} under ${JSON.stringify(d)}`))
      assert.deepStrictEqual(overlaps.slice(0, 3), [], `at ${width}px: ${overlaps.length} overlaps of the list's boxes and the detail's`)
      // (and the list's cells inside its own card: nothing runs past it)
      const [card] = lists
      if (card !== undefined) for (const c of listParts) assert.isAtMost(c.x + c.w, card.x + card.w + 0.5, `a cell ${JSON.stringify(c)} past the list's card ${JSON.stringify(card)}`)
      // the key, however long, on one line: cut with …, the whole key in the heading's title
      const title = walk.page.locator("main h2.title")
      const [box, line] = await title.evaluate((n) => [n.getBoundingClientRect().height, parseFloat(getComputedStyle(n).lineHeight) || 24])
      assert.isAtMost(box!, line! * 1.5, "one line")
      assert.match(await title.getAttribute("title") ?? "", /^\S+ (create|arg):/)
      // the status bar: each part wholly inside the bar, or wholly dropped (wrapped out of it), never cut
      const cut = await walk.page.evaluate(() => {
        const bar = document.querySelector("footer.statusbar")!
        const b = bar.getBoundingClientRect()
        const parts = [...bar.querySelectorAll(".sb > *:not(.hints), .hints > li")]
        return {
          over: bar.scrollWidth > bar.clientWidth,
          cut: parts.map((p) => ({ t: p.textContent, r: p.getBoundingClientRect() }))
            .filter(({ r }) => r.width > 0 && !(r.left >= b.left - 0.5 && r.right <= b.right + 0.5 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5)
              && !(r.top >= b.bottom - 0.5 || r.left >= b.right - 0.5))
            .map(({ t }) => t),
          shown: parts.filter((p) => { const r = p.getBoundingClientRect(); return r.width > 0 && r.top < b.bottom - 0.5 }).map((p) => p.textContent)
        }
      })
      assert.isFalse(cut.over, "nothing runs past the bar")
      assert.deepStrictEqual(cut.cut, [], "no part of the status bar is cut")
      assert.isTrue(cut.shown.some((t) => t?.includes("? keys")), `? keys stays: ${JSON.stringify(cut.shown)}`)
      // the user menu's button has a name and a tooltip, from the copy
      const user = walk.page.locator("header button.avatar")
      assert.match(await user.getAttribute("aria-label") ?? "", /^signed in as /)
      assert.strictEqual(await user.getAttribute("title"), await user.getAttribute("aria-label"))
      assert.strictEqual(await walk.page.getByRole("button", { name: /^signed in as / }).count(), 1)
      // Esc: back to the list, its cursor kept
      await walk.press("Escape")
      assert.strictEqual(path(walk), "/?connection=local")
      assert.strictEqual(await cursor(walk), kept)
    } finally { await walk.close() }
  }, 240_000)
})
