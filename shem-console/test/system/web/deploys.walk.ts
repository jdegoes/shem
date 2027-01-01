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
import { quiet, type Servers, startWalk, type Walk } from "./walk.ts"

let main: Dev, servers: Servers
beforeAll(async () => {
  main = await startDev({})
  const web = await startWebConsole(main, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "sqlite", url: main.url, types: main.types, production: false, headers: main.headers, provider: "sqlite" }]) }
  })
  servers = { dev: main, web, stop: async () => { await web.stop() } }
}, 180_000)
afterAll(async () => {
  await servers?.stop()
  await main?.stop()
}, 60_000)

const D = copy.deploys
const region = (walk: Walk) => walk.page.locator("section.deploys")
/** Deploys by the palette, as a person reaches it from the list. */
const byPalette = async (walk: Walk) => {
  await walk.press(":")
  for (const c of "deploys") await walk.page.keyboard.press(c)
  await walk.press("Enter")
  await region(walk).waitFor()
}

describe("Deploys, keyboard only, on SQLite", () => {
  it("no deployments by the palette and by the sidebar; SQLite's rollback note; no rollback; every request a GET", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.goto(`${servers.web.origin}/?connection=sqlite`)
      await walk.page.locator('[role="grid"]').first().waitFor()
      await byPalette(walk)
      await quiet(walk.page, "section.deploys")
      assert.strictEqual(new URL(walk.page.url()).pathname, "/deploys")
      // (the drawn state, read before asserting on it)
      const text = await region(walk).textContent()
      assert.include(text, D.none("SQLite"))
      assert.include(text, "Not on SQLite.")
      assert.strictEqual(await region(walk).locator('[role="grid"]').count(), 0, "no list: there are none")
      assert.strictEqual(await walk.page.getByRole("button", { name: /roll ?back/i }).count(), 0, "rollback is not offered")
      // (every single letter the frame binds, pressed on Deploys: none writes)
      // (Deploys names no actor, so none opens a dialog; Escape would go back, so none is pressed)
      for (const r of [...consoleKeys.write]) if (/^[a-zA-Z]$/.test(r.key)) {
        await walk.page.keyboard.press(r.key)
        assert.strictEqual(await walk.page.getByRole("dialog").count(), 0, `${r.key} opens no dialog`)
        assert.strictEqual(await region(walk).count(), 1, `${r.key} leaves Deploys shown`)
      }
      // (back to the list, then Deploys by the sidebar's entry)
      await walk.press("Escape")
      await walk.page.locator('section[aria-label="Actors"]').waitFor()
      await walk.page.locator('[data-entry="deploys"] a').focus()
      await walk.press("Enter")
      await region(walk).waitFor()
      await quiet(walk.page, "section.deploys")
      assert.include(await region(walk).textContent(), D.none("SQLite"))
      const s = await walk.state()
      assert.deepStrictEqual(s.writes, [], "every request a GET")
      assert.deepStrictEqual(s.errors, [])
    } finally {
      await walk.close()
    }
  }, 120_000)

  it.todo("a version's detail over a served deployment list: lands with #429")
  // (ticket 475: Shem names no provider until #253, so a plain `shem dev` reads as "not known" and its detail's
  //  provider as "not given"; this is its case once Shem serves it)
  it.todo("a plain shem dev connection names its provider, and Deploys says No deployments (#253)")
})
