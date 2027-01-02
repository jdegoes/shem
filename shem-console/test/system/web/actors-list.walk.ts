// Ticket 200, system: the Actors screen of the real `shem console --web` in a real browser (Playwright; Chromium
// under npm test, Firefox and WebKit under npm run properties), keyboard only (a control is focused, then Enter), each
// step judged by the walk helper (walk.ts: no page error, no dead control, no history added by Esc, axe on each
// page): filter, sort, mark, save a view and open it from the sidebar, copy a link, the cost notice on a Cloudflare
// connection (#331's capability stub, named so in `$SHEM_CONSOLE_CONNECTIONS`), and two marked rows compared with
// `d` (use case 45). Then the layout at 760, 1119, 1120, 1121, 1200, 1280, 1366 and 1440 px: with a state column
// added and an actor open, the list's card, its table and every th and td never overlap the detail's pane, and none
// runs past the card (decision 971); below 1120 px the detail replaces the list.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { SPLIT_COLUMNS } from "../../../src/core/frame.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { boxesOf, browserName, overlapsOf, pastOf, scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, stub: Stub, withCf: Servers, cfConsole: WebConsole, sqliteStub: Stub, withLack: Servers, lackConsole: WebConsole
beforeAll(async () => {
  servers = await startServers()
  // (a second console over the same app: its own connection, and a Cloudflare form of it behind the stub)
  stub = await startStub(tableOf("shem-cloudflare"), servers.dev.url, servers.dev.headers)
  cfConsole = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "cf", url: stub.url, types: ["counter", "cart"], provider: "cloudflare" }]) }
  })
  withCf = { dev: servers.dev, web: cfConsole, stop: async () => { await cfConsole.stop() } }
  // (ticket 520: a third over the same app, whose connection names a type the app lacks, as the coordinator's did)
  sqliteStub = await startStub(tableOf("shem-sqlite"), servers.dev.url, servers.dev.headers)
  lackConsole = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "lacking", url: sqliteStub.url, types: ["counter", "cart", "support"], provider: "sqlite" }]) }
  })
  withLack = { dev: servers.dev, web: lackConsole, stop: async () => { await lackConsole.stop() } }
}, scaled(180_000))
afterAll(async () => {
  await lackConsole?.stop(); await sqliteStub?.close(); await cfConsole?.stop(); await stub?.close(); await servers?.stop()
}, scaled(60_000))

const L = copy.web.list, V = copy.web.views
const settle = (walk: Walk) => walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 150))))
const path = (walk: Walk) => { const u = new URL(walk.page.url()); return `${u.pathname}${u.search}` }
const list = (walk: Walk) => walk.page.locator('main section[aria-label^="Actors"]:not([hidden])')
const rowCount = (walk: Walk) => list(walk).locator("[role=grid]").getAttribute("aria-rowcount")
const loaded = (walk: Walk, n: number) =>
  walk.page.waitForFunction((want) => document.querySelector('main section[aria-label^="Actors"]:not([hidden]) [role="grid"]')?.getAttribute("aria-rowcount") === String(want), n)
/** A control reached by the keyboard: focused, then Enter (judged as a step). */
const activate = async (walk: Walk, locator: ReturnType<Walk["page"]["locator"]>) => { await locator.focus(); await walk.press("Enter") }
/** Text typed into the focused field, a key at a time. */
const type = async (walk: Walk, text: string) => { await walk.page.keyboard.type(text); await settle(walk) }

describe("the Actors screen, keyboard only", () => {
  it("filter, sort, mark, save a view, open it from the sidebar, copy its link", async () => {
    const walk = await startWalk({ servers })
    try {
      if (browserName() === "chromium") await walk.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: servers.web.origin })
      await loaded(walk, 5)
      // filter: `/` focuses the query, Enter leaves it
      await walk.press("/")
      assert.strictEqual(await walk.page.evaluate(() => document.activeElement?.getAttribute("aria-label")), L.queryField)
      await type(walk, "type:cart")
      await walk.press("Enter")
      await loaded(walk, 2)
      assert.include(path(walk), "q=type%3Acart", "the address carries the query")
      assert.include(await list(walk).textContent(), copy.query.pageAll(5))
      // mark: Space on the row under the cursor (the query gave the keys back); the bulk bar says load all to act
      await walk.press(" ")
      const bulk = walk.page.getByRole("toolbar", { name: copy.list.bulk.marked(1) })
      await bulk.waitFor()
      assert.include(await bulk.textContent(), copy.list.loadAllToAct)
      assert.strictEqual(await list(walk).locator("tr.marked").count(), 1)
      // sort: the KEY header's button, by the keyboard; the mark holds
      await activate(walk, list(walk).locator("th button.sorter", { hasText: copy.list.heads.key }))
      assert.strictEqual(await list(walk).locator("th.c-key").getAttribute("aria-sort"), "ascending")
      assert.include(path(walk), "sort=key")
      const keys = await list(walk).locator("td.c-key").allTextContents()
      assert.deepStrictEqual(keys, [...keys].sort())
      assert.strictEqual(await list(walk).locator("tr.marked").count(), 1)
      // save the view: Save view, a name, Enter
      await activate(walk, list(walk).getByRole("button", { name: V.save }))
      await walk.page.getByRole("textbox", { name: V.name }).focus()
      await type(walk, "carts by key")
      await walk.press("Enter")
      const saved = walk.page.getByRole("navigation", { name: V.section }).locator('[data-view="carts by key"]')
      await saved.waitFor()
      assert.include(await list(walk).textContent(), copy.views.saved("carts by key"))
      const viewAddress = path(walk)
      // the query cleared (every actor again), then the saved view opened from the sidebar
      await walk.press("/")
      for (let i = 0; i < "type:cart".length; i++) await walk.page.keyboard.press("Backspace")
      await walk.press("Enter")
      await loaded(walk, 5)
      assert.strictEqual(await saved.locator("a").count(), 1, "the view, not shown, is a link")
      await activate(walk, saved.locator("a"))
      await loaded(walk, 2)
      assert.strictEqual(path(walk), viewAddress, "the view opens its list with its query and sort")
      assert.strictEqual(await walk.page.getByRole("textbox", { name: L.queryField }).inputValue(), "type:cart")
      assert.strictEqual(await saved.locator("[aria-current=page]").count(), 1, "the sidebar marks the view shown")
      // copy its link: the note says so; in Chromium the clipboard holds the link
      await activate(walk, list(walk).getByRole("button", { name: V.copyLink }))
      await walk.page.waitForFunction((t) => document.querySelector(".listnote")?.textContent === t, copy.views.copied)
      if (browserName() === "chromium")
        assert.strictEqual(await walk.page.evaluate(() => navigator.clipboard.readText()), `${servers.web.origin}${viewAddress}`)
      // the view survives a reload: kept by the backend
      await walk.page.reload()
      await saved.waitFor()
    } finally { await walk.close() }
  }, scaled(240_000))

  it("d on two marked rows of one type compares them side by side (use case 45)", async () => {
    const walk = await startWalk({ servers })
    try {
      await loaded(walk, 5)
      await walk.press("/")
      await type(walk, "type:counter")
      await walk.press("Enter")
      await loaded(walk, 3)
      await walk.page.locator("body").focus()
      await walk.press(" ")
      await walk.press("j")
      await walk.press(" ")
      await walk.press("d")
      const compare = walk.page.locator("main section.compare")
      await compare.waitFor()
      assert.match(await compare.getAttribute("aria-label") ?? "", /^counter \S+ and \S+$/)
      assert.include(path(walk), "compare=")
      await walk.page.waitForFunction(() => document.querySelector("main section.compare table") !== null)
      assert.include(await compare.textContent(), copy.compare.caption)
      assert.isAbove(await compare.locator("tbody tr").count(), 0)
      await walk.press("Escape")
      await loaded(walk, 3)
    } finally { await walk.close() }
  }, scaled(240_000))

  it("the cost notice: on the Cloudflare connection the list asks first; List them reads, by hand after", async () => {
    const walk = await startWalk({ servers: withCf })
    try {
      await walk.page.goto(`${cfConsole.origin}/?connection=cf`)
      const ask = walk.page.getByRole("region", { name: copy.cost.eyebrow })
      await ask.waitFor()
      assert.include(await ask.textContent(), copy.cost.head)
      assert.include(await ask.textContent(), "2 types")
      assert.strictEqual(await walk.page.locator("main [role=grid]:visible").count(), 0, "nothing listed yet")
      await activate(walk, ask.getByRole("button", { name: copy.cost.accept }))
      await walk.page.waitForFunction(() => Number(document.querySelector('main section[aria-label^="Actors"]:not([hidden]) [role="grid"]')?.getAttribute("aria-rowcount") ?? 0) > 0)
      assert.include(await list(walk).textContent(), copy.list.byHand)
      // the sidebar's counts read nothing on their own here
      const actors = walk.page.locator('[data-entry="actors"]')
      assert.include(await actors.textContent(), copy.none)
    } finally { await walk.close() }
  }, scaled(240_000))

  it("a type the server lacks (ticket 520): the others' actors and counts shown, it named as not served", async () => {
    const walk = await startWalk({ servers: withLack })
    try {
      await walk.page.goto(`${lackConsole.origin}/?connection=lacking`)
      await loaded(walk, 5)
      const unread = list(walk).locator('[data-part="unread"]')
      await unread.waitFor()
      const said = await unread.textContent() ?? ""
      assert.match(said, /^support is not served here: .*support/, "named, with the server's words")
      assert.strictEqual(await list(walk).locator('[data-row^="support"]').count(), 0)
      // the sidebar: each other type's count, the lacked one's "—" marked not served, and no total
      const count = (id: string) => walk.page.locator(`[data-entry="${id}"] .count`)
      await walk.page.waitForFunction(() => /^\d+$/.test(document.querySelector('[data-entry="type:counter"] .count')?.textContent ?? ""))
      for (const type of ["counter", "cart"]) assert.match(await count(`type:${type}`).textContent() ?? "", /^\d+$/, `${type}'s count`)
      assert.strictEqual(await count("type:support").textContent(), copy.none)
      assert.include(await walk.page.locator('[data-entry="type:support"]').textContent(), copy.frame.sidebar.notServed)
      assert.strictEqual(await count("actors").textContent(), copy.none)
      // the lacked type's own list: no rows, its line in their place
      await activate(walk, walk.page.locator('[data-entry="type:support"] a'))
      // (in the list shown: the all-types list, hidden now, still holds its own line)
      await list(walk).getByText(said, { exact: true }).waitFor()
      assert.strictEqual(await list(walk).locator('[data-part="unread"]').count(), 0, "said once, in place of the rows")
    } finally { await walk.close() }
  }, scaled(240_000))
})

describe("the Actors screen beside the detail", () => {
  const BREAK = SPLIT_COLUMNS * 8
  for (const width of [760, BREAK - 1, BREAK, BREAK + 1, 1200, 1280, 1366, 1440]) it(`at ${width}px: the list's card, table, th and td keep off the detail's pane`, async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.setViewportSize({ width, height: 800 })
      await loaded(walk, 5)
      await settle(walk)
      // a state column, so the table is as wide as a person makes it
      await walk.page.getByRole("textbox", { name: L.columnField }).focus()
      await type(walk, "state.owner")
      await walk.press("Enter")
      // (drawn where it fits; where it cannot, beside the columns that always stay, the note names it: ticket 422)
      await walk.page.waitForFunction(() => new URL(location.href).searchParams.get("cols") === "state.owner")
      await list(walk).locator('th.c-state, [role="note"].hiddencols').first().waitFor()
      if (await list(walk).locator("th.c-state").count() === 0)
        assert.include(await list(walk).locator('[role="note"].hiddencols').textContent(), "state.owner", `at ${width}px`)
      // (Esc gives the keys back to the list)
      await walk.press("Escape")
      await walk.press("j")
      await walk.press("Enter")
      await walk.page.locator("main section:has(> .detail-head)").waitFor()
      await settle(walk)
      const listSel = 'main section[aria-label^="Actors"]'
      const cards = await boxesOf(walk.page, listSel)
      const split = width >= BREAK
      assert.strictEqual(cards.length, split ? 1 : 0, split ? "beside its list" : "in place of its list")
      const parts = await boxesOf(walk.page, `${listSel}, ${listSel} table, ${listSel} th, ${listSel} td`)
      const pane = await boxesOf(walk.page, "main .pane, main section:has(> .detail-head), main section:has(> .detail-head) *")
      assert.isAbove(pane.length, 0, "the detail is shown")
      const overlaps = overlapsOf(parts, pane)
      assert.deepStrictEqual(overlaps.slice(0, 3), [], `at ${width}px: ${overlaps.length} overlaps of the list's boxes and the detail's`)
      if (split) {
        const [card] = cards
        assert.isAbove(await boxesOf(walk.page, `${listSel} td`).then((b) => b.length), 0, "the list's cells are shown")
        assert.deepStrictEqual(pastOf(parts, card!), [], `at ${width}px: parts past the list's card ${JSON.stringify(card)}`)
        // the key cut with …, never wrapped: each row one line
        const tall = await walk.page.locator(`${listSel} td.c-key`).evaluateAll((ns) => ns.filter((n) => n.getBoundingClientRect().height > 60).length)
        assert.strictEqual(tall, 0)
      }
      await walk.press("Escape")
      await loaded(walk, 5)
    } finally { await walk.close() }
  }, scaled(240_000))
})
