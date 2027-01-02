// Ticket 190, system: deep links on the web, over ticket 330's harness (`test/harness/`, the core's Console Logic in
// a bare page) served by the console's own backend over a gated `shem dev`, in Chromium. Each link, given as the
// page's address, lands on the view state and the connection it names, the same as on the terminal
// (test/system/tui/core-routes.frames.ts, which opens the same links); a link naming no connection here opens
// nothing of it. Each page is checked with axe.
import AxeBuilder from "@axe-core/playwright"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser, Page } from "playwright"
import { launch, scaled } from "./walk.ts"
import type { Running } from "../../../src/web/server.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { startHarness } from "../../harness/server.ts"
import { readFullIn } from "../../harness/read.ts"
import { LINKS } from "../core-routes.ts"

let dev: Dev, web: Running, browser: Browser, page: Page
beforeAll(async () => {
  dev = await startDev({ gated: true })
  web = await startHarness({ url: dev.url, types: ["counter", "cart"], headers: dev.headers, port: 0 })
  browser = await launch()
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
}, scaled(120_000))
afterAll(async () => { await browser?.close(); await web?.close(); await dev?.stop() }, scaled(30_000))

describe("deep links on the web", () => {
  for (const link of LINKS)
    it(`the link ${link.name} lands on its view state and connection`, async () => {
      await page.goto(`${web.url}&logic=Console&names=${encodeURIComponent(link.names)}&path=${encodeURIComponent(link.link)}`)
      await page.locator('[data-logic="Console"]').waitFor()
      // (the model whole, not the printed text cut at 20 entries a list, ticket 431)
      const model = await readFullIn(page, "model") as Record<string, unknown>
      for (const [field, value] of Object.entries(link.expect)) assert.deepStrictEqual(model[field], value, `${link.name}: ${field}`)
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
      assert.deepStrictEqual(violations.map((v) => `${v.id}: ${v.help}`), [], `${link.name}: axe`)
      assert.notInclude(await page.content(), dev.token!)
    })
})
