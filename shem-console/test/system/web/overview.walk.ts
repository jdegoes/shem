// Ticket 198, system: Overview in the real `shem console --web` (Playwright, Chromium under npm test), keyboard
// only, each step judged by the walk helper (walk.ts). On each of three connections the console holds: the fixture's
// `shem dev` (counts that match `shem actors`, Restart offered, asked and cancelled), an empty `shem dev` (the empty
// case, with the call that makes an actor), and Golem past 10 000 agents, played by #331's capability stub (its 501
// with `instead`, no count a guess). Each card is opened or read: a type's row opens that type's list; the degraded
// marks (status, checks, version) are said on every connection; the loading case shows while the counts are held.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { startWebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { scaled, type Servers, startWalk, type Walk } from "./walk.ts"

const O = copy.overview
let main: Dev, empty: Dev, golem: Stub, servers: Servers
beforeAll(async () => {
  ;[main, empty] = await Promise.all([startDev({ gated: true }), startDev({ seed: { counters: 0, carts: 0 } })])
  golem = await startStub(tableOf("shem-golem-past-cap"), main.url, main.headers)
  const web = await startWebConsole(main, {
    env: {
      SHEM_CONSOLE_CONNECTIONS: JSON.stringify([
        { name: "empty", url: empty.url, types: empty.types, production: false, headers: empty.headers },
        { name: "golem", url: golem.url, types: main.types, production: false, headers: main.headers }
      ])
    }
  })
  servers = { dev: main, web, stop: async () => { await web.stop() } }
}, scaled(180_000))
afterAll(async () => {
  await servers?.stop()
  await golem?.close()
  await Promise.all([main?.stop(), empty?.stop()])
}, scaled(60_000))

const settle = (walk: Walk) => walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 150))))
const card = (walk: Walk, id: string) => walk.page.locator(`[data-card="${id}"]`)
const counts = (dev: Dev, type: string) => (JSON.parse(dev.shem(["actors", type, "--json"])) as { actors: ReadonlyArray<unknown> }).actors.length
/** Overview by the palette, as a person reaches it from the list. */
const toOverview = async (walk: Walk) => {
  await walk.press(":")
  for (const c of "overview") await walk.page.keyboard.press(c)
  await walk.press("Enter")
  await walk.page.locator('section[aria-label="Overview"]').waitFor()
}
const degraded = async (walk: Walk) => {
  assert.include(await card(walk, "status").textContent(), O.status.notServed)
  assert.include(await card(walk, "checks").textContent(), O.checks.notServed)
  assert.include(await card(walk, "version").textContent(), O.version.notServed)
}

describe("Overview, keyboard only, on each connection", () => {
  it("local: counts match shem actors; a type's row opens its list; Restart asks first and Cancel runs nothing", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await toOverview(walk)
      await walk.page.waitForFunction(() => document.querySelector('[data-type="counter"] .num')?.textContent !== "—")
      assert.strictEqual(new URL(walk.page.url()).pathname, "/overview")
      for (const type of main.types) assert.strictEqual(await walk.page.locator(`[data-type="${type}"] .num`).textContent(), String(counts(main, type)), type)
      await degraded(walk)
      assert.include(await card(walk, "defects").textContent(), O.defects.none)
      // the sidebar marks Overview the screen shown
      assert.strictEqual(await walk.page.locator('[data-entry="overview"] [aria-current="page"]').count(), 1)
      // Restart: asks first; Cancel runs nothing (the walk's judge fails on any write a single key makes)
      await walk.page.getByRole("button", { name: O.restart.button }).focus()
      await walk.press("Enter")
      assert.include(await card(walk, "restart").textContent(), O.restart.confirm("local"))
      assert.include(await card(walk, "restart").textContent(), "shem restart --url")
      await walk.page.getByRole("button", { name: O.restart.cancel }).focus()
      await walk.press("Enter")
      assert.include(await card(walk, "restart").textContent(), O.restart.offer)
      // a type's row: that type's list; back to Overview
      await walk.page.locator('[data-type="cart"] a').focus()
      await walk.press("Enter")
      assert.strictEqual(new URL(walk.page.url()).pathname, "/actors/cart")
      await walk.page.locator('section[aria-label="Actors: cart"]:not([hidden]) [role="grid"]').waitFor()
      await walk.page.goBack()
      await settle(walk)
      await walk.page.locator('section[aria-label="Overview"]').waitFor()
    } finally { await walk.close() }
  }, scaled(240_000))

  it("empty: no actors yet, with the call that makes one; the marks still said", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.goto(`${servers.web.origin}/overview?connection=empty`)
      await walk.page.locator('section[aria-label="Overview"]').waitFor()
      await walk.page.getByText(O.empty("counter")).waitFor()
      assert.strictEqual(await walk.page.getByRole("heading", { name: "0 actors on empty" }).count(), 1)
      for (const type of empty.types) assert.strictEqual(await walk.page.locator(`[data-type="${type}"] .num`).textContent(), "0")
      await degraded(walk)
      await walk.axe("overview: empty")
    } finally { await walk.close() }
  }, scaled(240_000))

  it("golem past 10 000 agents: the 501 with instead said in its card, every count —, the other cards untouched", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.goto(`${servers.web.origin}/overview?connection=golem`)
      await walk.page.locator('section[aria-label="Overview"]').waitFor()
      await card(walk, "types").getByText(/instead: golem agent list/).waitFor()
      for (const type of main.types) assert.strictEqual(await walk.page.locator(`[data-type="${type}"] .num`).textContent(), copy.none)
      assert.strictEqual(await walk.page.getByRole("heading", { name: `${copy.none} actors on golem` }).count(), 1)
      assert.isNull(await walk.page.getByText(/No actors yet/).elementHandle({ timeout: scaled(100) }).catch(() => null), "a refusal is not empty")
      await degraded(walk)
      await walk.axe("overview: golem")
    } finally { await walk.close() }
  }, scaled(240_000))

  it("loading: while the counts are held, the card says it is counting; then the counts", async () => {
    const walk = await startWalk({ servers })
    try {
      let release!: () => void
      const held = new Promise<void>((go) => { release = go })
      await walk.page.route(/\/connections\/local\/shem\/(counter|cart)\?/, async (route) => { await held; await route.continue() })
      await walk.page.goto(`${servers.web.origin}/overview?connection=local`)
      await walk.page.locator('section[aria-label="Overview"]').waitFor()
      assert.include(await card(walk, "types").textContent(), O.types.loading)
      assert.strictEqual(await walk.page.getByRole("heading", { name: `${copy.none} actors on local` }).count(), 1)
      await degraded(walk)
      await walk.axe("overview: loading")
      release()
      await walk.page.waitForFunction(() => document.querySelector('[data-type="counter"] .num')?.textContent === "3")
      assert.notInclude(await card(walk, "types").textContent(), O.types.loading)
    } finally { await walk.close() }
  }, scaled(240_000))
})
