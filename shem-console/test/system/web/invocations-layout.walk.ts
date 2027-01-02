// Ticket 497, system: the Invocations tab's layout in the real `shem console --web` in a real browser (Chromium under
// npm test, Firefox and WebKit under npm run properties), over 206's played running invocation (#331's capability
// stub: the cart's real inspect serving one, its real calls with that one running, and the receipt it ended). At
// 1280x800 with the actor list open beside the detail, and at 760x900 with the detail alone:
//
// - no header or cell of the tab's tables is cut (`scrollWidth <= clientWidth`, and each header's text measured
//   against its box, as 439's walk does), and no button in them is clipped;
// - no two of its cards overlap, and nothing in a card runs outside it;
// - every key shown on screen (the detail's header, the tab's buttons, the footer) has one owner;
// - Enter opens the invocation shown and brings its first step into view.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { linkOf } from "../../../src/core/routes.ts"
import { actorScreen } from "../../../src/core/screen.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, type Table, tableOf } from "../../fixture/capability-stub.ts"
import { layoutOf } from "./layout-checks.ts"
import { scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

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
    ...base, id: "shem-sqlite-running-layout",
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

const TAB = 'main section.invocations'
const LIST = 'main section[aria-label^="Actors"]:not([hidden])'
const settle = (walk: Walk, ms = 300) => walk.page.evaluate((ms) => new Promise((go) => requestAnimationFrame(() => setTimeout(go, ms))), ms)

const SIZES = [
  { width: 1280, height: 800, list: true },
  { width: 760, height: 900, list: false }
] as const

describe("the Invocations tab's layout (ticket 497)", () => {
  for (const size of SIZES) it(`at ${size.width}x${size.height}${size.list ? " with the list open" : ""}: nothing cut, no card over another, one owner a key, the sequence in view`, async () => {
    const walk = await startWalk({ servers: played })
    try {
      await walk.page.setViewportSize({ width: size.width, height: size.height })
      await walk.page.goto(`${web.origin}${linkOf({ connection: "stub", screen: actorScreen("cart", target, "invocations") })}`)
      await walk.page.locator(`${TAB} [data-row="${RUNNING}"]`).waitFor({ timeout: scaled(20_000) })
        .catch(async (e) => { throw new Error(`${String(e)}; at ${walk.page.url()}, the page read: ${(await walk.page.locator("main").textContent())?.slice(0, 1500)}`) })
      await walk.page.locator(`${TAB} [data-row]:not([data-row="${RUNNING}"])`).first().waitFor({ timeout: scaled(10_000) })
      await settle(walk)
      if (size.list) assert.isTrue(await walk.page.locator(LIST).isVisible(), `at ${size.width}: the list is open beside the detail`)
      // (each check's failures are gathered, so one run says every one that fails)
      const failed: Array<string> = []
      const gather = (when: string, at: Awaited<ReturnType<typeof layoutOf>>) => {
        if (at.cut.length > 0) failed.push(`${when}: cut: ${at.cut.join("; ")}`)
        if (at.overlap.length > 0) failed.push(`${when}: cards overlap: ${at.overlap.join("; ")}`)
        if (at.overflow.length > 0) failed.push(`${when}: runs outside its card: ${at.overflow.slice(0, 5).join("; ")}`)
        if (at.clash.length > 0) failed.push(`${when}: a key with two owners: ${at.clash.join("; ")}`)
        if (at.toggles.length > 0) failed.push(`${when}: a toggle reads as disabled: ${at.toggles.join("; ")}`)
      }
      gather(`at ${size.width}`, await layoutOf(walk, TAB))
      // (Enter opens the invocation at the cursor: its first step is in view, above the footer, and focused)
      await walk.press("Enter")
      await walk.page.locator(`${TAB} [data-step][aria-current="true"]`).waitFor({ timeout: scaled(10_000) })
      await settle(walk, 600)
      const seen = await walk.page.locator(`${TAB} [data-step]`).first().evaluate((el) => {
        const r = el.getBoundingClientRect()
        const foot = document.querySelector("footer.statusbar")?.getBoundingClientRect().top ?? innerHeight
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), foot: Math.round(foot), focused: document.activeElement === el }
      })
      if (!(seen.top >= 0 && seen.bottom <= seen.foot)) failed.push(`at ${size.width}: the sequence off screen: its first step at ${seen.top}..${seen.bottom}, the footer at ${seen.foot}`)
      if (!seen.focused) failed.push(`at ${size.width}: the first step not focused`)
      gather(`at ${size.width}, the sequence open`, await layoutOf(walk, TAB))
      assert.deepStrictEqual(failed, [], failed.join("\n"))
    } finally { await walk.close() }
  }, scaled(240_000))
})
