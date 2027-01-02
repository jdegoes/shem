// Ticket 433, system: the Actors list of the real `shem console --web` over a `shem dev` with the shop seed
// (test/fixture/shop/app.ts), in a real browser. An order created from the CLI while the list is live waits behind
// "1 new · show" and `n` shows its row; and the sidebar's count for its type follows the same stream the list
// reads, both within the budget decision 1136 set for Events (ticket 432), with no second connection.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { scaled, type Servers, startWalk } from "./walk.ts"

let shop: Dev, web: WebConsole
beforeAll(async () => {
  shop = await startDev({ seed: "shop" })
  web = await startWebConsole(shop)
}, scaled(240_000))
afterAll(async () => { await web?.stop(); await shop?.stop() }, scaled(60_000))

const servers = (): Servers => ({ dev: shop, web, stop: async () => {} })
const GRID = 'main section:not([hidden]) [role="grid"]'
/** The budget decision 1136 sets: a create shows, and is counted in the sidebar, this soon. */
const BUDGET_MS = 2_000
/** Each shop type's count, as `shem actors` gives it. */
const total = () => shop.types.reduce((n, t) => n + (JSON.parse(shop.shem(["actors", t, "--json"])) as { actors: ReadonlyArray<unknown> }).actors.length, 0)

describe("the Actors list's sidebar counts follow its stream over the shop seed (ticket 433)", () => {
  it("at 1440x900: an order created while the list is live waits behind 1 new, and the sidebar counts it, within the budget", async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await walk.page.setViewportSize({ width: 1440, height: 900 })
      await walk.page.goto(`${web.origin}/`)
      // (read once the list holds every actor and the sidebar's counts are read: until then they are "…")
      await walk.page.waitForFunction(([sel, n]) => document.querySelector(sel!)?.getAttribute("aria-rowcount") === n, [GRID, String(total())], { timeout: scaled(30_000) })
      await walk.page.waitForFunction(() => /^\d+$/.test(document.querySelector('aside.sidebar [data-entry="type:order"] .count')?.textContent ?? ""), undefined, { timeout: scaled(30_000) })
      // (the list's arrivals follow the stream once it is open: let it connect before the create)
      await walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 1_000))))
      const count = () => walk.page.locator('aside.sidebar [data-entry="type:order"] .count').textContent()
      const before = Number(await count())
      const t0 = Date.now()
      const id = `o-433-${process.pid}`
      const key = (JSON.parse(await shop.shemAsync(["create", "order", JSON.stringify({ id })])) as { key: string }).key
      const waiting = await walk.page.waitForFunction((want) => document.querySelector("main section:not([hidden]) .banner")?.textContent?.startsWith(want) === true, copy.list.newRows(1), { timeout: BUDGET_MS })
        .then(() => Date.now() - t0, () => null)
      assert.isNotNull(waiting, `"${copy.list.newRows(1)}" for ${key} within ${BUDGET_MS} ms`)
      const counted = await walk.page.waitForFunction((want) => document.querySelector('aside.sidebar [data-entry="type:order"] .count')?.textContent === want, String(before + 1), { timeout: BUDGET_MS })
        .then(() => Date.now() - t0, () => null)
      assert.isNotNull(counted, `the sidebar's order count is ${await count()} ${BUDGET_MS} ms after the create, not ${before + 1} (the list's banner showed at ${waiting} ms)`)
      // `n` shows the new row in the list
      await walk.press("n")
      await walk.page.waitForFunction(([sel, k]) => [...document.querySelectorAll(`${sel} tbody tr`)].some((r) => r.getAttribute("data-row")?.endsWith(k!) === true), [GRID, key], { timeout: scaled(5_000) })
    } finally { await walk.close() }
  }, scaled(240_000))
})
