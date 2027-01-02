// Ticket 275, system: live data on the web, over ticket 330's harness (`test/harness/`, the core's LiveView Logic in
// a bare page) served by the console's own backend over a gated `shem dev`, in Chromium: a write made from the CLI
// during the walk reaches the open view (its detail's turn), which says it follows the stream, and a create made
// from the CLI reaches its counts with no R (its `init` on the stream, ticket 404). The
// same walk runs on the terminal (test/system/tui/core-live-data.frames.ts). Checked with axe.
import AxeBuilder from "@axe-core/playwright"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser, Page } from "playwright"
import { launch, quiet, scaled, trackedPage } from "./walk.ts"
import { copy } from "../../../src/core/copy.ts"
import type { Running } from "../../../src/web/server.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { startHarness } from "../../harness/server.ts"
import { type Printed, readFullIn } from "../../harness/read.ts"

let dev: Dev, web: Running, browser: Browser, page: Page
beforeAll(async () => {
  dev = await startDev({ gated: true })
  web = await startHarness({ url: dev.url, types: ["counter", "cart"], headers: dev.headers, port: 0 })
  browser = await launch()
  page = await trackedPage(browser)
}, scaled(120_000))
afterAll(async () => { await browser?.close(); await web?.close(); await dev?.stop() }, scaled(30_000))

/** A printed element's value whole (its `data-json`), not its text cut at 20 entries a list (ticket 431). */
const json = (which: Printed) => readFullIn(page, which)
const until = async (ok: () => Promise<boolean>, what: string) => {
  for (const end = Date.now() + 30_000; Date.now() < end; await page.waitForTimeout(50)) if (await ok().catch(() => false)) return
  assert.fail(`never ${what}: ${await page.locator("[data-logic]").textContent()}`)
}

describe("live data on the web", () => {
  it("a write made from the CLI during the walk reaches the open view", async () => {
    const key = (JSON.parse(dev.shem(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
    const turn = (JSON.parse(dev.shem(["inspect", "counter", key, "--json"])) as { turn: number }).turn
    await page.goto(`${web.url}&logic=LiveView&type=counter&key=${encodeURIComponent(key)}`)
    await page.locator('[data-logic="LiveView"]').waitFor()
    const screen = () => json("screen")
    await until(async () => (await screen()).turn === turn, "the detail read")
    await until(async () => (await screen()).indicator === copy.liveData.streaming, "following the stream")
    await until(async () => (await screen()).counts !== null, "the counts")
    const counters = (await screen()).counts.counter as number
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
    assert.deepStrictEqual(violations.map((v) => `${v.id}: ${v.help}`), [], "axe")
    await dev.shemAsync(["call", "counter", key, "add", "by:=5"])
    await until(async () => (await screen()).turn === turn + 1, "the detail at the CLI's turn")
    // (a create made from the CLI: its `init` on the stream moves the counts, no R pressed, ticket 404)
    await dev.shemAsync(["create", "counter", "start:=7"])
    await until(async () => (await screen()).counts?.counter === counters + 1, "the counts with the CLI's new counter, no R")
    // (the page's own reads done first: the token's absence is read from the settled page, ticket 416)
    await quiet(page, "[data-logic]")
    assert.notInclude(await page.content(), dev.token!)
  })
})
