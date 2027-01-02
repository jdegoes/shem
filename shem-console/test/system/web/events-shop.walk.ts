// Ticket 432, system: the Events screen of the real `shem console --web` over a `shem dev` with the shop seed
// (test/fixture/shop/app.ts), in a real browser. At 760, 1120 and 1440 by 900 the tail's table fits its card:
// no cell is cut while another column has room to spare, TIME, ACTOR and WIRE are always shown, and a column
// dropped is named (422's rule, the core's `fitHeads`). An order created while Events is live shows in the tail and
// in the sidebar's count for its type, both within the budget decision 1136 sets. The rate and Pause stand apart
// by the frame's spacing token.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { scaled, type Servers, startWalk, type Walk } from "./walk.ts"

let shop: Dev, golem: Stub, web: WebConsole
beforeAll(async () => {
  shop = await startDev({ seed: "shop" })
  // (Golem's form of the shop behind #331's capability stub: its listing is capped, so Events reads no counts there
  //  and the sidebar says their age, decision 1136)
  golem = await startStub(tableOf("shem-golem"), shop.url, shop.headers)
  web = await startWebConsole(shop, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "golem", url: golem.url, types: shop.types, provider: "golem" }]) }
  })
}, scaled(240_000))
afterAll(async () => { await web?.stop(); await golem?.close(); await shop?.stop() }, scaled(60_000))

const servers = (): Servers => ({ dev: shop, web, stop: async () => {} })
const SECTION = 'main section[aria-label="Events"]'
const settle = (walk: Walk, ms = 300) => walk.page.evaluate((ms) => new Promise((go) => requestAnimationFrame(() => setTimeout(go, ms))), ms)
/** The budget decision 1136 sets: a create shows in the tail, and in the sidebar's count, this soon. */
const BUDGET_MS = 2_000
let made = 0
/** An order created through the CLI, as a person in another terminal would; its key (`create:…`). */
const createOrder = () => {
  const id = `o-432-${process.pid}-${made++}`
  return (JSON.parse(shop.shem(["create", "order", JSON.stringify({ id })])) as { key: string }).key
}
/** The Events screen opened, with rows in its tail (each create below adds one). */
const openEvents = async (walk: Walk, width: number) => {
  await walk.page.setViewportSize({ width, height: 900 })
  await walk.page.goto(`${web.origin}/events`)
  await walk.page.locator(SECTION).waitFor()
  await walk.page.locator(`${SECTION} .evlive [role=status]`).waitFor()
}

/** Each column of the tail's table as drawn: its head, its content box, the widest text in it (head or cell), and
 *  whether any of its cells is cut; with the card's box and the hidden-columns note. */
const columnsOf = (walk: Walk) => walk.page.evaluate((sel) => {
  const section = document.querySelector(sel)!
  const card = section.getBoundingClientRect()
  const table = section.querySelector('[role="grid"]')!
  const textWidth = (el: Element) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    return r.getBoundingClientRect().width
  }
  const box = (el: Element) => {
    const s = getComputedStyle(el)
    return (el as HTMLElement).clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
  }
  const heads = [...table.querySelectorAll("thead th")].filter((th) => getComputedStyle(th).display !== "none")
  const rows = [...table.querySelectorAll("tbody tr")]
  const columns = heads.map((th, i) => {
    const cells = [th, ...rows.map((r) => r.children[i]).filter((c): c is Element => c !== undefined)]
    const room = box(th)
    const widest = Math.max(...cells.map(textWidth))
    const b = th.getBoundingClientRect()
    return {
      head: (th as HTMLElement).innerText.trim(), room, widest, left: b.left, right: b.right,
      cut: cells.filter((c) => textWidth(c) > box(c) + 0.5).map((c) => (c as HTMLElement).innerText.trim()).slice(0, 2)
    }
  })
  const note = section.querySelector('[role="note"].hiddencols')
  return { card: { left: card.left, right: card.right }, columns, note: note === null ? null : note.textContent, rows: rows.length }
}, SECTION)

describe("the Events screen over the shop seed (ticket 432)", () => {
  for (const width of [760, 1120, 1440]) it(`at ${width}x900: no cell is cut while another column has room, TIME, ACTOR and WIRE stay, and a column dropped is named`, async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await openEvents(walk, width)
      // (rows in the tail: an order created, its init wire, and the long keys of the seed's orders)
      const id = createOrder()
      await walk.page.waitForFunction(([sel, id]) => document.querySelector(`${sel} [role="grid"] tbody`)?.textContent?.includes(id!) === true, [SECTION, id], { timeout: scaled(10_000) })
      await settle(walk)
      const { card, columns, note } = await columnsOf(walk)
      const say = columns.map((c) => `${c.head} room ${Math.round(c.room)} widest ${Math.round(c.widest)}${c.cut.length > 0 ? ` cut ${JSON.stringify(c.cut)}` : ""}`).join("; ")
      const out = columns.filter((c) => c.left < card.left - 0.5 || c.right > card.right + 0.5)
      assert.deepStrictEqual(out.map((c) => c.head), [], `at ${width}px: columns past the card [${Math.round(card.left)}, ${Math.round(card.right)}]: ${say}`)
      const cut = columns.filter((c) => c.cut.length > 0)
      const spare = columns.filter((c) => c.cut.length === 0 && c.room - c.widest >= 16)
      assert.isFalse(cut.length > 0 && spare.length > 0, `at ${width}px: ${cut.map((c) => c.head).join(", ")} cut while ${spare.map((c) => c.head).join(", ")} has room: ${say}`)
      const shown = columns.map((c) => c.head)
      for (const keep of ["TIME", "ACTOR", "WIRE"]) assert.include(shown, keep, `at ${width}px: ${say}`)
      const gone = copy.tail.columns.filter((c) => !shown.includes(c)).map((c) => c.toLowerCase())
      if (gone.length === 0) assert.isNull(note, `at ${width}px`)
      else assert.strictEqual(note, copy.list.hiddenColumns(gone), `at ${width}px: ${say}`)
    } finally { await walk.close() }
  }, scaled(240_000))

  it("at 1440x900: an order created while Events is live shows in the tail and in the sidebar's count, within the budget", async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await openEvents(walk, 1440)
      const count = (type: string) => walk.page.locator(`aside.sidebar [data-entry="type:${type}"] .count`).textContent()
      // (the counts read once: until then they are "…")
      await walk.page.waitForFunction(() => /^\d+$/.test(document.querySelector('aside.sidebar [data-entry="type:order"] .count')?.textContent ?? ""), undefined, { timeout: scaled(30_000) })
      const before = Number(await count("order"))
      const t0 = Date.now()
      const id = createOrder()
      const row = await walk.page.waitForFunction(([sel, id]) => document.querySelector(`${sel} [role="grid"] tbody`)?.textContent?.includes(id!) === true, [SECTION, id], { timeout: BUDGET_MS }).then(() => Date.now() - t0, () => null)
      assert.isNotNull(row, `the init row for ${id} within ${BUDGET_MS} ms`)
      const counted = await walk.page.waitForFunction((want) => document.querySelector('aside.sidebar [data-entry="type:order"] .count')?.textContent === want, String(before + 1), { timeout: BUDGET_MS }).then(() => Date.now() - t0, () => null)
      assert.isNotNull(counted, `the sidebar's order count is ${await count("order")} ${BUDGET_MS} ms after the create, not ${before + 1} (the row showed at ${row} ms)`)
      assert.strictEqual(await walk.page.locator("aside.sidebar .age").count(), 0, "counts the stream keeps current say no age")
    } finally { await walk.close() }
  }, scaled(240_000))

  it("at 1440x900 on Golem, where a listing is capped: Events reads no counts, and the sidebar says how old they are", async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await walk.page.setViewportSize({ width: 1440, height: 900 })
      await walk.page.goto(`${web.origin}/events?connection=golem`)
      await walk.page.locator(SECTION).waitFor()
      const age = walk.page.locator('aside.sidebar [data-entry="actors"] .age')
      await age.waitFor({ timeout: scaled(30_000) })
      const first = Number(/^counted (\d+) s ago$/.exec((await age.textContent())!)?.[1] ?? NaN)
      assert.isAtLeast(first, 0, (await age.textContent())!)
      // (it ages each second, as the clock ticks)
      await walk.page.waitForFunction((n) => {
        const m = /^counted (\d+) s ago$/.exec(document.querySelector('aside.sidebar [data-entry="actors"] .age')?.textContent ?? "")
        return m !== null && Number(m[1]) >= n + 2
      }, first, { timeout: scaled(10_000) })
    } finally { await walk.close() }
  }, scaled(240_000))

  it("at 1440x900: the rate and Pause stand apart by the frame's spacing token", async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await openEvents(walk, 1440)
      const { gap, token } = await walk.page.evaluate((sel) => {
        const rate = document.querySelector(`${sel} .evlive [role=status]`)!.getBoundingClientRect()
        const pause = document.querySelector(`${sel} .evlive button`)!.getBoundingClientRect()
        return { gap: pause.left - rate.right, token: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-5")) }
      }, SECTION)
      assert.isAbove(token, 0, "the spacing token is set")
      assert.isAtLeast(gap, token - 0.5, `the gap between the rate and Pause is ${gap}px, under --space-5 (${token}px)`)
    } finally { await walk.close() }
  }, scaled(240_000))
})
