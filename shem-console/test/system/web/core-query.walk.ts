// Ticket 199, system: the query language on the web, over ticket 330's harness (`test/harness/`, the core's QueryBar
// Logic in a bare page with its field) served by the console's own backend over a gated `shem dev`, in Chromium,
// keyboard only: a query typed, completed with Tab, broken (the error's caret under its token) and fixed, and the
// note that it ran over one page only (no provider serves the filter yet, S10). The same walk runs on the terminal
// (test/system/tui/core-query.frames.ts). The page is checked with axe at each state.
import AxeBuilder from "@axe-core/playwright"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser, Page } from "playwright"
import { launch, scaled } from "./walk.ts"
import { copy } from "../../../src/core/copy.ts"
import type { Running } from "../../../src/web/server.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { startHarness } from "../../harness/server.ts"
import { readFullIn } from "../../harness/read.ts"
import { type BarFacts, QUERY_WALK } from "../core-query.ts"

let dev: Dev, web: Running, browser: Browser, page: Page
beforeAll(async () => {
  dev = await startDev({ gated: true })
  web = await startHarness({ url: dev.url, types: ["counter", "cart"], headers: dev.headers, port: 0 })
  browser = await launch()
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
}, scaled(120_000))
afterAll(async () => { await browser?.close(); await web?.close(); await dev?.stop() }, scaled(30_000))

const accessible = async (where: string) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
  assert.deepStrictEqual(violations.map((v) => `${v.id}: ${v.help}`), [], `${where}: axe`)
}
/** The bar's screen whole (its `data-json`), not the printed text cut at 20 rows (ticket 431). */
const screen = async () => await readFullIn(page, "screen") as BarFacts
const until = async (test: (s: BarFacts) => boolean, what: string) => {
  for (const end = Date.now() + 20_000; Date.now() < end; await page.waitForTimeout(25)) if (test(await screen())) return screen()
  return assert.fail(`never ${what}: ${JSON.stringify(await screen())}`)
}

describe("the query bar on the web, keyboard only", () => {
  it("types, completes and fixes a query; the error points at its token; the one-page note is shown", async () => {
    await page.goto(`${web.url}&logic=QueryBar&types=counter,cart&limit=${QUERY_WALK.limit}`)
    await page.locator('[data-logic="QueryBar"]').waitFor()
    await until((s) => s.where === copy.query.pageOnly(QUERY_WALK.limit), "the one-page note")
    assert.isTrue((await screen()).gold)
    await accessible("the bar, empty")
    await page.locator("[data-input]").focus()
    for (const step of QUERY_WALK.steps) {
      if (step.type !== undefined) await page.keyboard.type(step.type)
      if (step.press === "tab") await page.keyboard.press("Tab")
      if (step.press === "backspace") await page.keyboard.press("Backspace")
      const s = await until((s) => s.text === step.text, `the text ${JSON.stringify(step.text)}`)
      step.check(s)
      if (step.axe === true) await accessible(`the bar at ${JSON.stringify(step.text)}`)
    }
    assert.strictEqual(await page.locator("[data-input]").inputValue(), QUERY_WALK.steps.at(-1)!.text)
    assert.notInclude(await page.content(), dev.token!)
  })
})
