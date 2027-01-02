// Ticket 475, system: the key-hint law on the web footer (decision 1230), beside the status line's (decision 1190).
// No key hint is shown whose action cannot happen on the screen as it is. Every screen the router has, by its address,
// in the real `shem console --web` (Chromium) over a `shem dev` app with no actors, where each list shows nothing:
// the footer offers only what can happen there, and on an empty Deploys only `R` and `esc`. The terminal's twin is
// test/system/tui/key-hints.frames.ts; the unit cases are test/unit/key-hints.test.ts. The detail's Invocations tab
// (ticket 206) is covered here too, the web's only until #350.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { detailHints } from "../../../src/core/actor-screen.ts"
import { Screen } from "../../../src/core/console.ts"
import { actorScreen } from "../../../src/core/screen.ts"
import { copy } from "../../../src/core/copy.ts"
import { linkOf, pathOf } from "../../../src/core/routes.ts"
import { scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, walk: Walk
beforeAll(async () => {
  servers = await startServers({ gated: true, seed: { counters: 0, carts: 0 } })
  walk = await startWalk({ servers })
}, scaled(120_000))
afterAll(async () => { await walk?.close(); await servers?.stop() }, scaled(30_000))

const keysOf = (table: ReadonlyArray<readonly [string, string]>) => table.map(([k]) => k)

/** Each screen the router has, and the keys its footer offers on an app with no actors. */
const SCREENS: Record<Screen["_tag"], { readonly screen: Screen; readonly keys: ReadonlyArray<string> }> = {
  Actors: { screen: Screen.Actors({}), keys: [":"] },
  ActorsOfType: { screen: Screen.ActorsOfType({ type: "cart" }), keys: [":"] },
  // (no such actor: the detail says so, and its keys act on what it shows, its tabs and its command)
  Actor: { screen: Screen.Actor({ type: "cart", key: "create:none" }), keys: keysOf(detailHints(true)) },
  Events: { screen: Screen.Events(), keys: ["p", "esc"] },
  Overview: { screen: Screen.Overview(), keys: ["R", "esc"] },
  Connect: { screen: Screen.Connect(), keys: keysOf(copy.keys.connect) },
  // (`shem dev` names no provider until #253, so nothing is listed)
  Deploys: { screen: Screen.Deploys({}), keys: ["R", "esc"] }
}

/** The actor detail's tabs with keys of their own, the web's (ticket 206): the Invocations tab's, on an actor that is
 *  not there, offer none of its own (nothing to move over, open, time or interrupt), only the detail's. */
const TABS = {
  "Actor, Invocations": { screen: actorScreen("cart", "create:none", "invocations"), keys: keysOf(detailHints(true)) }
}

/** The footer's hints once the screen has settled: each one's key. */
const hintsOf = async (w: Walk) => {
  await w.page.locator(`footer.statusbar ul[aria-label="${copy.web.frame.keyHints}"]`).waitFor()
  // (what a list shows is told once it has read: the hints are read once they have held for a second, the events
  //  stream keeping the network busy)
  const read = () => w.page.locator(`footer.statusbar ul[aria-label="${copy.web.frame.keyHints}"] kbd`).allTextContents()
  let last = await read(), held = 0
  for (const end = Date.now() + 10_000; held < 4 && Date.now() < end;) {
    await w.page.waitForTimeout(250)
    const now = await read()
    held = JSON.stringify(now) === JSON.stringify(last) ? held + 1 : 0
    last = now
  }
  return last
}

describe("the web footer offers only what can happen", () => {
  it("the screens covered are the router's", () => assert.deepStrictEqual(Object.keys(SCREENS).sort(), Object.keys(Screen.cases).sort()))

  for (const [name, { screen, keys }] of [...Object.entries(SCREENS), ...Object.entries(TABS)])
    it(`${name}, nothing shown: ${keys.join(", ")}`, async () => {
      // (a link keeps the tab a path drops)
      await walk.page.goto(`${servers.web.origin}${name in TABS ? linkOf({ connection: "local", screen }) : `${pathOf(screen)}?connection=local`}`)
      assert.deepStrictEqual(await hintsOf(walk), keys)
    }, scaled(60_000))
})
