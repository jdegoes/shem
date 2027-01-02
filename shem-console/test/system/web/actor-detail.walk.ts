// Ticket 202, system: the actor detail (C12) of the real `shem console --web` in a real browser (Playwright; Chromium
// under npm test, Firefox and WebKit under npm run properties), keyboard only, each step judged by the walk helper
// (walk.ts: no page error, no dead control, no history added by Esc, axe on each page). One cart's inspect is
// answered by #331's capability stub from a table recorded from its real inspect, with a timer ten minutes late (the
// gated app's timers fire on time, so nothing else shows that trouble); every other route goes on to `shem dev`. From
// each list the frame draws (all actors, the cart type's, the Events tail) the actor opens at its trouble, the Timers
// tab with that timer focused; its status reads "as inspected" (#250); and Esc goes back to the list it came from.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, type Table, tableOf } from "../../fixture/capability-stub.ts"
import { scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, stub: Stub, web: WebConsole, troubled: Servers, target: string
beforeAll(async () => {
  servers = await startServers()
  target = (JSON.parse(await servers.dev.shemAsync(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  const real = JSON.parse(await servers.dev.shemAsync(["inspect", "cart", target, "--json"])) as Record<string, unknown>
  const path = `/cart/${encodeURIComponent(target)}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const base = tableOf("shem-sqlite")
  const table: Table = {
    ...base, id: "shem-sqlite-late-timer",
    routes: [
      { name: "inspect", method: "GET", match: `^${path}$`, answer: { status: 200, body: { ...real, timers: [{ at: new Date(Date.now() - 600_000).toISOString(), wire: "call", method: "remind", timer: "t-late" }] } as never } },
      ...base.routes
    ]
  }
  stub = await startStub(table, servers.dev.url, servers.dev.headers)
  web = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "stub", url: stub.url, types: ["counter", "cart"], provider: "sqlite" }]) }
  })
  troubled = { dev: servers.dev, web, stop: async () => { await web.stop() } }
}, scaled(180_000))
afterAll(async () => { await web?.stop(); await stub?.close(); await servers?.stop() }, scaled(60_000))

const F = copy.web.frame
const path = (walk: Walk) => { const u = new URL(walk.page.url()); return `${u.pathname}${u.search}` }
const sidebar = (walk: Walk) => walk.page.getByRole("complementary", { name: F.sidebar })
const follow = async (walk: Walk, link: ReturnType<Walk["page"]["locator"]>) => { await link.focus(); await walk.press("Enter") }
const rows = (walk: Walk, n: number) =>
  walk.page.waitForFunction((want) => document.querySelector('main section:not([hidden]) [role="grid"]')?.getAttribute("aria-rowcount") === String(want), n)
/** The cursor moved down to the shown grid's row that names the target, then Enter. */
const openTarget = async (walk: Walk) => {
  const ids = await walk.page.locator('main section:not([hidden]) [role="grid"] [data-row]').evaluateAll((ns) => ns.map((n) => `${n.getAttribute("data-row") ?? ""} ${n.textContent ?? ""}`))
  const at = ids.findIndex((id) => id.includes(target))
  assert.isAtLeast(at, 0, `the target's row among ${ids.join(", ")}`)
  await walk.press("g")
  for (let i = 0; i < at; i++) await walk.press("j")
  await walk.press("Enter")
}
/** The detail as it opened: at Timers, the late timer focused, the band naming it, the status as inspected. */
const atTrouble = async (walk: Walk, from: string) => {
  const panel = walk.page.locator('[role="tabpanel"][data-tab="timers"]')
  await panel.waitFor({ timeout: scaled(20_000) })
  assert.include(await panel.locator('[aria-current="true"]').textContent(), "t-late", `${from}: the late timer focused`)
  assert.strictEqual(await walk.page.locator('[data-trouble="overdue-timer"]').count(), 1, `${from}: the band`)
  assert.include(await walk.page.locator(".detail-status").textContent(), copy.actor.asInspected, `${from}: the status as inspected`)
  assert.strictEqual(await walk.page.getByRole("tab", { selected: true }).textContent(), `5 ${copy.tabs.timers}1`, `${from}: the Timers tab, its count`)
}

describe("the actor detail, keyboard only: opened from each list at its trouble", () => {
  it("all actors, the cart type, the Events tail: Timers at the late timer, as inspected, and Esc back", async () => {
    const walk = await startWalk({ servers: troubled })
    try {
      // all actors, on the stub's connection
      await walk.page.goto(`${web.origin}/?connection=stub`)
      await rows(walk, 5)
      const home = path(walk)
      await openTarget(walk)
      await atTrouble(walk, "all actors")
      await walk.press("Escape")
      assert.strictEqual(path(walk), home, "Esc: back to all actors")
      // the cart type's list
      await follow(walk, sidebar(walk).locator('[data-entry="type:cart"] a'))
      await rows(walk, 2)
      const carts = path(walk)
      await openTarget(walk)
      await atTrouble(walk, "the cart type")
      await walk.press("Escape")
      assert.strictEqual(path(walk), carts, "Esc: back to the cart type")
      // the Events tail: a turn of the target's made once it is open, then its row opened
      const streaming = walk.page.waitForResponse((r) => new URL(r.url()).pathname === "/connections/stub/events")
      await follow(walk, sidebar(walk).locator('[data-entry="events"] a'))
      await streaming
      const events = path(walk)
      await servers.dev.post(`/cart/${encodeURIComponent(target)}/put`, { sku: "tea", qty: 1 })
      await walk.page.locator('main section:not([hidden]) [role="grid"] [data-row]').first().waitFor({ timeout: scaled(10_000) })
      await openTarget(walk)
      await atTrouble(walk, "the Events tail")
      await walk.press("Escape")
      assert.strictEqual(path(walk), events, "Esc: back to the Events tail")
    } finally { await walk.close() }
  }, scaled(240_000))
})
