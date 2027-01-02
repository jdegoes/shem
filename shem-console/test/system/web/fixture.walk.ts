// Ticket 331, system: the real `shem console --web` opens on each form of the fixture, in Chromium, keyboard only:
// the open variant, the gated one (the backend holds its token), and the capability stub playing an older Shem with
// no events stream, where the list still works and the tail says the route is missing.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser } from "playwright"
import { launch, quiet, scaled, trackedPage } from "./walk.ts"
import { type Stub, startStub, tableOf } from "../../fixture/capability-stub.ts"
import { startWebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { printLogOnFailure } from "../../fixture/vitest-log.ts"

let open: Dev, gated: Dev, stub: Stub, browser: Browser
beforeAll(async () => {
  ;[open, gated] = await Promise.all([startDev(), startDev({ gated: true })])
  stub = await startStub(tableOf("shem-before-events"), gated.url, gated.headers)
  browser = await launch()
}, scaled(180_000))
afterAll(async () => { await browser?.close(); await stub?.close(); await open?.stop(); await gated?.stop() }, scaled(30_000))
printLogOnFailure(() => [open, gated])

const walk = async (target: { url: string; token: string | undefined }, events: RegExp) => {
  const web = await startWebConsole(target)
  const page = await trackedPage(browser, {})
  try {
    await page.goto(web.url)
    await page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
    await page.keyboard.press(":")
    await page.keyboard.type("events")
    await page.keyboard.press("Enter")
    await page.getByText(events).first().waitFor({ timeout: scaled(10_000) })
    // (the page's own reads and streams done first: the token's absence is read from the settled page, ticket 416)
    await quiet(page)
    return await page.content()
  } finally { await page.close(); await web.stop() }
}

describe("shem console --web on each form of the fixture", () => {
  it("the open variant", async () => { await walk(open, /Waiting for the first event|invoke|end/) })
  it("the gated variant, its token held by the backend", async () => {
    const html = await walk(gated, /Waiting for the first event|invoke|end/)
    assert.notInclude(html, gated.token!)
  })
  it("the stub playing an older Shem: the list works, the tail names the missing route", async () => {
    await walk({ url: stub.url, token: gated.token }, /no route for this path/)
  })
})
