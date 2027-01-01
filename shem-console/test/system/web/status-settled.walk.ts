// Ticket 451, system: the status line's law on the web footer. Once a screen has settled, no capability on it reads
// `…` ("still asking"): a screen that opens no events stream says nothing about events, and one that opens a stream
// says what it answered. Every screen the router has, by its address, in the real `shem console --web`, Chromium.
// The terminal's twin is test/system/tui/status-settled.frames.ts.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { Screen } from "../../../src/core/console.ts"
import { pathOf } from "../../../src/core/routes.ts"
import { type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, walk: Walk, cart: string
beforeAll(async () => {
  servers = await startServers()
  walk = await startWalk({ servers })
  cart = (JSON.parse(servers.dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
}, 120_000)
afterAll(async () => { await walk?.close(); await servers?.stop() }, 30_000)

/** Each screen the router has. */
const SCREENS: Record<Screen["_tag"], () => Screen> = {
  Actors: () => Screen.Actors({}),
  ActorsOfType: () => Screen.ActorsOfType({ type: "cart" }),
  Actor: () => Screen.Actor({ type: "cart", key: cart }),
  Events: () => Screen.Events(),
  Connect: () => Screen.Connect(),
  Deploys: () => Screen.Deploys({}),
  Overview: () => Screen.Overview()
}
const ASKING = new RegExp(`\\b(?:events|journal|writes) ${copy.frame.unknown}`)
const WRITES = new RegExp(`writes (?:${copy.frame.on}|${copy.frame.off})`)
const SETTLE_MS = 5_000

describe("the web footer, once settled", () => {
  it("the screens covered are the router's", () => assert.deepStrictEqual(Object.keys(SCREENS).sort(), Object.keys(Screen.cases).sort()))

  for (const [name, screen] of Object.entries(SCREENS))
    it(`${name}: no capability reads ${copy.frame.unknown}`, async () => {
      await walk.page.goto(`${servers.web.origin}${pathOf(screen())}?connection=local`)
      const footer = walk.page.locator("footer.statusbar")
      await walk.page.waitForFunction((re) => new RegExp(re).test(document.querySelector("footer.statusbar")?.textContent ?? ""), WRITES.source, { timeout: 30_000 })
      let text = await footer.textContent() ?? ""
      for (const end = Date.now() + SETTLE_MS; ASKING.test(text) && Date.now() < end;) {
        await walk.page.waitForTimeout(50)
        text = await footer.textContent() ?? ""
      }
      assert.notMatch(text, ASKING, `${name}: a capability still reads ${copy.frame.unknown} ${SETTLE_MS} ms after the footer was drawn`)
    }, 60_000)
})
