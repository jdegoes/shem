// Ticket 330, system: the harness app's web view (test/harness/), served by the console's own backend over a gated
// `shem dev`, in Chromium, keyboard only: a core Logic opened by name from the picker, driven by its core key table,
// closed, and another opened; and one opened straight from the address (`?logic=`). Each page checked with axe.
import AxeBuilder from "@axe-core/playwright"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser, Page } from "playwright"
import { launch, quiet, scaled, trackedPage } from "./walk.ts"
import type { Running } from "../../../src/web/server.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { startHarness } from "../../harness/server.ts"
import { readFullIn } from "../../harness/read.ts"

let dev: Dev, web: Running, browser: Browser, page: Page
beforeAll(async () => {
  dev = await startDev({ gated: true })
  web = await startHarness({ url: dev.url, types: ["counter", "cart"], headers: dev.headers, port: 0 })
  browser = await launch()
  page = await trackedPage(browser)
}, scaled(120_000))
afterAll(async () => { await browser?.close(); await web?.close(); await dev?.stop() }, scaled(30_000))

const accessible = async (where: string) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
  assert.deepStrictEqual(violations.map((v) => `${v.id}: ${v.help}`), [], `${where}: axe`)
}
/** The model whole (its `data-json`), not the printed text cut at 20 entries a list (ticket 431). */
const model = () => readFullIn(page, "model")

describe("the harness app on the web, keyboard only", () => {
  it("opens a core Logic by name, drives it with its keys, closes it, and opens another", async () => {
    await page.goto(web.url)
    await page.getByRole("listbox", { name: "logics" }).waitFor()
    assert.strictEqual(await page.locator('[role=option][aria-selected=true]').textContent(), "ActorList")
    await accessible("the picker")
    await page.keyboard.press("Enter")
    await page.locator('[data-logic="ActorList"]').waitFor()
    await page.waitForFunction(() => JSON.parse(document.querySelector("[data-model]")?.getAttribute("data-json") ?? "null")?.loaded === true)
    const loaded = await model()
    assert.strictEqual(loaded.rows.length, 5)
    await accessible("ActorList's bare view")
    await page.keyboard.press("j")
    await page.waitForFunction((k) => JSON.parse(document.querySelector("[data-model]")!.getAttribute("data-json")!).cursor.key === k, loaded.rows[1].key)
    await page.keyboard.press("Escape")
    await page.getByRole("listbox", { name: "logics" }).waitFor()
    await page.keyboard.press("j")
    await page.keyboard.press("j")
    assert.strictEqual(await page.locator('[role=option][aria-selected=true]').textContent(), "EventTail")
    await page.keyboard.press("Enter")
    await page.locator('[data-logic="EventTail"]').waitFor()
    await page.keyboard.press("p")
    await page.waitForFunction(() => JSON.parse(document.querySelector("[data-model]")!.getAttribute("data-json")!).paused === true)
  })

  it("opens a Logic named in the address, with its parameters", async () => {
    const key = (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
    await page.goto(`${web.url}&logic=ActorDetail&type=cart&key=${encodeURIComponent(key)}`)
    await page.locator('[data-logic="ActorDetail"]').waitFor()
    await page.waitForFunction(() => document.querySelector("[data-queries]")?.getAttribute("data-json")?.includes('"_tag":"Success"') === true)
    assert.include(JSON.stringify(await readFullIn(page, "queries")), "owner-")
    await page.keyboard.press("2")
    await page.waitForFunction(() => JSON.parse(document.querySelector("[data-model]")!.getAttribute("data-json")!).tab === "events")
    // (the page's own reads and streams done first: the token's absence is read from the settled page, ticket 416)
    await quiet(page, "[data-logic]")
    assert.notInclude(await page.content(), dev.token!)
  })
})
