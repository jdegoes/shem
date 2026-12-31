// Ticket 414, system: the real `shem console --web` over a `shem dev` with the shop seed (test/fixture/shop/app.ts:
// the incident's orders, payments, inventory and shipments), in a real browser. The fixture gives the console the
// module the dev serves, so the sidebar lists the shop's four types, each with the count `shem actors` gives, and
// one type's list holds its rows. Planted: the same check over a console given the test app (counter and cart)
// finds the shop missing, so the check would see the fixture pass the wrong app.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { APP, type Dev, orderKey, SHOP, startDev } from "../../fixture/shem-dev.ts"
import { type Servers, startWalk, type Walk } from "./walk.ts"

let shop: Dev, web: WebConsole, wrong: WebConsole
beforeAll(async () => {
  shop = await startDev({ seed: "shop" })
  ;[web, wrong] = await Promise.all([startWebConsole(shop), startWebConsole({ ...shop, app: APP })])
}, 240_000)
afterAll(async () => { await web?.stop(); await wrong?.stop(); await shop?.stop() }, 60_000)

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
  await walk.page.waitForFunction(() => document.querySelector('[role="grid"]') !== null || document.querySelector(".placeholder") !== null, undefined, { timeout: 30_000 })
  for (const [type, n] of Object.entries(want)) {
    const entry = sidebar.locator(`[data-entry="type:${type}"]`)
    if (await entry.count() === 0) { out.push(`no sidebar entry for ${type}`); continue }
    const ok = await walk.page.waitForFunction(([sel, w]) => document.querySelector(sel!)?.querySelector(".count")?.textContent === w, [`[data-entry="type:${type}"]`, String(n)], { timeout: 15_000 }).then(() => true, () => false)
    if (!ok) out.push(`${type}: the sidebar's count is ${await entry.locator(".count").textContent()}, not ${n}`)
  }
  await walk.page.goto(`${walk.page.url().split("/").slice(0, 3).join("/")}/actors/order`)
  // (the list shown: the screen's own section, not the full list kept hidden behind it)
  const GRID = 'main section:not([hidden]) [role="grid"]'
  const rows = await walk.page.waitForFunction(([sel, w]) => {
    const n = document.querySelector(sel!)?.getAttribute("aria-rowcount")
    return n === w ? n : false
  }, [GRID, String(want.order)], { timeout: 15_000 }).then((h) => h.jsonValue(), () => walk.page.locator(GRID).first().getAttribute("aria-rowcount").catch(() => null))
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
  }, 240_000)

  it("planted: a console given the test app instead fails the same check", async () => {
    const walk = await startWalk({ servers: serversOf(wrong) })
    try {
      const problems = await shopProblems(walk, counts())
      assert.include(problems.join("\n"), "no sidebar entry for order")
    } finally { await walk.close() }
  }, 240_000)
})
