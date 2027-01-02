// Ticket 225, system: Deploys in the real `shem console --web` (Playwright, Chromium under npm test), keyboard only,
// each step judged by the walk helper (walk.ts). On the fixture's `shem dev`, named a SQLite connection: Deploys
// reached from the palette and from the sidebar's entry says "no deployments" (SQLite keeps no code versions), with
// SQLite's rollback note and no rollback button; every request the walk records is a GET (no single letter writes:
// each one the frame binds is pressed there). A version's detail over a served deployment list lands with #429.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { consoleKeys } from "../../../src/core/keys.ts"
import { startWebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { PLANTED_STEP_MS, quiet, scaled, type Servers, startWalk, step, STEP_MS, type Walk } from "./walk.ts"

let main: Dev, servers: Servers
beforeAll(async () => {
  main = await startDev({})
  const web = await startWebConsole(main, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "sqlite", url: main.url, types: main.types, production: false, headers: main.headers, provider: "sqlite" }]) }
  })
  servers = { dev: main, web, stop: async () => { await web.stop() } }
}, scaled(180_000))
afterAll(async () => {
  await servers?.stop()
  await main?.stop()
}, scaled(60_000))

const D = copy.deploys
const region = (walk: Walk) => walk.page.locator("section.deploys")
/** Deploys by the palette, as a person reaches it from the list. */
const byPalette = (walk: Walk) => step("Deploys by the palette", async () => {
  await walk.press(":")
  await step("typing deploys", async () => { for (const c of "deploys") await walk.page.keyboard.press(c) }, walk.page)
  await walk.press("Enter")
  await step("Deploys drawn", () => region(walk).waitFor({ timeout: STEP_MS }), walk.page)
}, walk.page, 0)

describe("Deploys, keyboard only, on SQLite", () => {
  // (ticket 548: each wait below is a named step with its own bound, STEP_MS, under the test's 120 s, so a wait that
  //  never returns fails as itself, with the page's state)
  it("no deployments by the palette and by the sidebar; SQLite's rollback note; no rollback; every request a GET", async () => {
    const walk = await startWalk({ servers })
    const page = walk.page
    try {
      await step("open the SQLite connection", () => page.goto(`${servers.web.origin}/?connection=sqlite`, { timeout: STEP_MS }), page)
      await step("the Actors list drawn", () => page.locator('[role="grid"]').first().waitFor({ timeout: STEP_MS }), page)
      await byPalette(walk)
      await quiet(page, "section.deploys")
      assert.strictEqual(new URL(page.url()).pathname, "/deploys")
      // (the drawn state, read before asserting on it)
      const text = await step("read Deploys", () => region(walk).textContent(), page)
      assert.include(text, D.none("SQLite"))
      assert.include(text, "Not on SQLite.")
      assert.strictEqual(await step("count its grid", () => region(walk).locator('[role="grid"]').count(), page), 0, "no list: there are none")
      assert.strictEqual(await step("count rollback", () => page.getByRole("button", { name: /roll ?back/i }).count(), page), 0, "rollback is not offered")
      // (every single letter the frame binds, pressed on Deploys: none writes)
      // (Deploys names no actor, so none opens a dialog; Escape would go back, so none is pressed)
      for (const r of [...consoleKeys.write]) if (/^[a-zA-Z]$/.test(r.key)) {
        const [dialogs, shown] = await step(`the letter ${r.key} on Deploys`, async () => {
          await page.keyboard.press(r.key)
          return [await page.getByRole("dialog").count(), await region(walk).count()] as const
        }, page)
        assert.strictEqual(dialogs, 0, `${r.key} opens no dialog`)
        assert.strictEqual(shown, 1, `${r.key} leaves Deploys shown`)
      }
      // (back to the list, then Deploys by the sidebar's entry)
      await walk.press("Escape")
      await step("back on the Actors list", () => page.locator('section[aria-label="Actors"]').waitFor({ timeout: STEP_MS }), page)
      await step("focus the sidebar's Deploys", () => page.locator('[data-entry="deploys"] a').focus({ timeout: STEP_MS }), page)
      await walk.press("Enter")
      await step("Deploys drawn from the sidebar", () => region(walk).waitFor({ timeout: STEP_MS }), page)
      await quiet(page, "section.deploys")
      assert.include(await step("read Deploys again", () => region(walk).textContent(), page), D.none("SQLite"))
      const s = await step("the walk's state", walk.state, page, 0)
      assert.deepStrictEqual(s.writes, [], "every request a GET")
      assert.deepStrictEqual(s.errors, [])
    } finally {
      await walk.close()
    }
  }, scaled(120_000))

  it("planted: a wait that never returns fails at its step, named, with the page's state, inside its bound (#548)", async () => {
    const walk = await startWalk({ servers })
    try {
      await step("open the SQLite connection", () => walk.page.goto(`${servers.web.origin}/?connection=sqlite`, { timeout: STEP_MS }), walk.page)
      await quiet(walk.page)
      // (a region the page never finishes: quiet waits on it for ever, as the hang's wait may have)
      await walk.page.evaluate(() => { const d = document.createElement("div"); d.setAttribute("aria-busy", "true"); d.setAttribute("aria-label", "planted"); document.body.append(d) })
      const at = Date.now()
      const failed = await step("the planted step", () => quiet(walk.page, "section", PLANTED_STEP_MS), walk.page, 0).then(() => null, (e: Error) => e.message)
      assert.isAtMost(Date.now() - at, scaled(10_000), "failed at its bound, not the test's")
      const secs = String(PLANTED_STEP_MS / 1000).replace(".", "\\.")
      assert.match(failed ?? "", new RegExp(`^the planted step: quiet \\(section\\): still waiting after ${secs} s; page http://[^ ]+: busy regions \\[planted\\]`))
    } finally {
      await walk.close()
    }
    // (ticket 591: the limit covers the walk's launch (LAUNCH_MS), the steps before the planted one (the goto's
    //  STEP_MS and quiet's WAIT_MS) and the planted step's own bound, 122 s; it was 60 s)
  }, scaled(180_000))

  it.todo("a version's detail over a served deployment list: lands with #429")
  // (ticket 475: Shem names no provider until #253, so a plain `shem dev` reads as "not known" and its detail's
  //  provider as "not given"; this is its case once Shem serves it)
  it.todo("a plain shem dev connection names its provider, and Deploys says No deployments (#253)")
})
