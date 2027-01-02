// Ticket 206, system: the actor detail's Invocations tab (guide §4.4, C17) in the real `shem console --web` in a real
// browser (Playwright; Chromium under npm test, Firefox and WebKit under npm run properties), keyboard only, each step
// judged by the walk helper (walk.ts). One cart has a receipt submitted to it; the gated app's methods end within
// their turn, so a running invocation is played by #331's capability stub (the cart's real inspect serving one, and
// its real calls with that one running). The footer shows `x` disabled with its reason (#247) and pressing it says
// why; Enter shows the running invocation's sequence, and Enter on its call step opens the cart's History.
//
// Gains: `describe("interrupt")` lands with #216 and #247. Use cases 34, 46 and 47 are run end to end by #269;
// parity with the terminal's (#350) by #334.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { actorScreen } from "../../../src/core/screen.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, type Table, tableOf } from "../../fixture/capability-stub.ts"
import { scaled, type Servers, startServers, startWalk } from "./walk.ts"

let servers: Servers, stub: Stub, web: WebConsole, played: Servers, target: string
const RUNNING = "h-running"
beforeAll(async () => {
  servers = await startServers()
  target = (JSON.parse(await servers.dev.shemAsync(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  const r = await fetch(`${servers.dev.url}/cart/${encodeURIComponent(target)}/put/receipts`, {
    method: "POST", headers: { "content-type": "application/json", connection: "close", ...servers.dev.headers }, body: JSON.stringify({ sku: "tea", qty: 1 })
  })
  if (r.status !== 202) throw new Error(`submit answered ${r.status}: ${await r.text()}`)
  const real = JSON.parse(await servers.dev.shemAsync(["inspect", "cart", target, "--json"])) as Record<string, unknown>
  const calls = (JSON.parse(await servers.dev.shemAsync(["calls", "cart", target, "--state", "all", "--json"])) as { calls: ReadonlyArray<unknown> }).calls
  const path = `/cart/${encodeURIComponent(target)}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const method = { actor: "cart", key: target, method: "put" }
  const base = tableOf("shem-sqlite")
  const table: Table = {
    ...base, id: "shem-sqlite-running",
    routes: [
      { name: "inspect", method: "GET", match: `^${path}$`, answer: { status: 200, body: { ...real, serving: [{ handle: RUNNING, method: "put", caller: "external" }] } as never } },
      { name: "calls", method: "GET", match: "^/\\?calls=?(&.*)?$", answer: { status: 200, body: { next: null, calls: [
        ...calls, { kind: "submitted", target: method, handle: RUNNING, status: "running", submitted: new Date().toISOString(), receipt: { actor: { actor: "cart", key: target }, method: "put", handle: RUNNING } },
        { kind: "open", target: method, handle: RUNNING, status: "running" }
      ] } as never } },
      ...base.routes
    ]
  }
  stub = await startStub(table, servers.dev.url, servers.dev.headers)
  web = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "stub", url: stub.url, types: ["counter", "cart"], provider: "sqlite" }]) }
  })
  played = { dev: servers.dev, web, stop: async () => { await web.stop() } }
}, scaled(180_000))
afterAll(async () => { await web?.stop(); await stub?.close(); await servers?.stop() }, scaled(60_000))

describe("the Invocations tab, keyboard only", () => {
  it("x shows disabled with its reason and says it; Enter, Enter: the call step opens the cart's History", async () => {
    const walk = await startWalk({ servers: played })
    try {
      await walk.page.goto(`${web.origin}${linkOf({ connection: "stub", screen: actorScreen("cart", target, "invocations") })}`)
      await walk.page.locator(`[data-row="${RUNNING}"]`).waitFor({ timeout: scaled(20_000) })
        .catch(async (e) => { throw new Error(`${String(e)}; at ${walk.page.url()}, the page read: ${(await walk.page.locator("main").textContent())?.slice(0, 1500)}`) })
      const off = walk.page.locator('footer.statusbar [data-off="x"]')
      await off.waitFor({ timeout: scaled(10_000) })
      assert.strictEqual(await off.getAttribute("title"), copy.invocations.interruptOff)
      assert.strictEqual(await off.getAttribute("aria-disabled"), "true")
      assert.isTrue(await walk.page.locator('[data-action="interrupt"]').isDisabled(), "the row's Interrupt is disabled")
      await walk.press("x")
      await walk.page.getByText(copy.invocations.interruptOff, { exact: true }).first().waitFor({ timeout: scaled(10_000) })
      assert.isAbove(await walk.page.getByText(copy.invocations.degraded.steps, { exact: true }).count(), 0, "the degraded state said")
      // (Enter shows its sequence with the keys on its steps; Enter on the call step opens the actor it reached)
      await walk.press("Enter")
      await walk.page.locator('[data-step="call"][aria-current="true"]').waitFor({ timeout: scaled(10_000) })
      await walk.press("Enter")
      await walk.page.locator('[role="tabpanel"][data-tab="history"]').waitFor({ timeout: scaled(10_000) })
      assert.strictEqual(await walk.page.getByRole("tab", { selected: true }).textContent(), `2 ${copy.tabs.history}`)
    } finally { await walk.close() }
  }, scaled(240_000))

  describe("interrupt", () => {
    it.todo("x on a running invocation interrupts it from the tab; it ends interrupted (lands with #216 and #247)")
  })
})
