// Ticket 458, system: what the actor detail and its neighbours draw in the real `shem console --web` in a real
// browser (Chromium under npm test, Firefox and WebKit under npm run properties), at 1440x900 with the actor list
// open beside the detail and at 760x900 with each screen alone. Each is checked by layout (layout-checks.ts):
//
// 1. the detail title's copy icon stays on the title's line;
// 2. "More" stays on the action buttons' row;
// 3. the list's sort note is on its hidden-columns count's line, or starts at its left edge;
// 4. each part of Invoke's frame has space above it, none touching the one above;
// 5. Invoke's Reason takes no typing where Shem records no reason, or is absent;
// 6. Invoke's answer holds no actor key (the title names the actor);
// 7. on the Invocations tab, the selected toggle reads at least as strongly as the unselected one;
// 8. where a card's title wraps, its caption starts below the title, and no title is cut.
//
// Items 7 and 8 are over 497's played running invocation (#331's capability stub: the cart's real inspect serving
// one, its real calls with that one running, and the receipt it ended).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { Screen } from "../../../src/core/console.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { actorScreen } from "../../../src/core/screen.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, type Table, tableOf } from "../../fixture/capability-stub.ts"
import { answerFitOf, captionFitOf, frameFitOf, headFitOf, noteFitOf, toggleFitOf } from "./layout-checks.ts"
import { scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, stub: Stub, web: WebConsole, played: Servers, cart: string, counters: ReadonlyArray<string>
const RUNNING = "h-running"
beforeAll(async () => {
  servers = await startServers()
  counters = (JSON.parse(await servers.dev.shemAsync(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
  cart = (JSON.parse(await servers.dev.shemAsync(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  const r = await fetch(`${servers.dev.url}/cart/${encodeURIComponent(cart)}/put/receipts`, {
    method: "POST", headers: { "content-type": "application/json", ...servers.dev.headers }, body: JSON.stringify({ sku: "tea", qty: 1 })
  })
  if (r.status !== 202) throw new Error(`submit answered ${r.status}: ${await r.text()}`)
  const real = JSON.parse(await servers.dev.shemAsync(["inspect", "cart", cart, "--json"])) as Record<string, unknown>
  const calls = (JSON.parse(await servers.dev.shemAsync(["calls", "cart", cart, "--state", "all", "--json"])) as { calls: ReadonlyArray<unknown> }).calls
  const path = `/cart/${encodeURIComponent(cart)}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const method = { actor: "cart", key: cart, method: "put" }
  const base = tableOf("shem-sqlite")
  const table: Table = {
    ...base, id: "shem-sqlite-running-fit",
    routes: [
      { name: "inspect", method: "GET", match: `^${path}$`, answer: { status: 200, body: { ...real, serving: [{ handle: RUNNING, method: "put", caller: "external" }] } as never } },
      { name: "calls", method: "GET", match: "^/\\?calls=?(&.*)?$", answer: { status: 200, body: { next: null, calls: [
        ...calls, { kind: "submitted", target: method, handle: RUNNING, status: "running", submitted: new Date().toISOString(), receipt: { actor: { actor: "cart", key: cart }, method: "put", handle: RUNNING } },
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

const LIST = 'main section[aria-label^="Actors"]:not([hidden])'
const TAB = "main section.invocations"
const DIALOG = 'dialog[data-part="invoke"][open]'
const settle = (walk: Walk, ms = 300) => walk.page.evaluate((ms) => new Promise((go) => requestAnimationFrame(() => setTimeout(go, ms))), ms)

const SIZES = [
  { width: 1440, height: 900, list: true, counter: 0 },
  { width: 760, height: 900, list: false, counter: 1 }
] as const

describe("the actor detail's layout (ticket 458)", () => {
  for (const size of SIZES) it(`at ${size.width}x${size.height}${size.list ? " with the list open" : ""}: the title, More, the sort note, Invoke's frame and answer, the Invocations toggle and card heads`, async () => {
    const walk = await startWalk({ servers: played })
    const failed: Array<string> = []
    const gather = (what: string, found: ReadonlyArray<string>) => { for (const f of found) failed.push(`at ${size.width}: ${what}: ${f}`) }
    try {
      await walk.page.setViewportSize({ width: size.width, height: size.height })
      const key = counters[size.counter]!
      // (1, 2) the counter's detail; (3) at 1440, the list beside it
      await walk.page.goto(`${web.origin}${linkOf({ connection: "local", screen: Screen.Actor({ type: "counter", key }) })}`)
      await walk.page.getByText(/State after turn/).first().waitFor()
      await settle(walk)
      if (size.list) assert.isTrue(await walk.page.locator(LIST).isVisible(), `at ${size.width}: the list is open beside the detail`)
      gather("1, 2: the detail head", await headFitOf(walk))
      if (size.list) gather("3: the list beside the detail", await noteFitOf(walk, LIST))
      // (4, 5, 6) Invoke: add 5, reviewed, then run
      await walk.press("c")
      await walk.page.locator(`${DIALOG} [data-key=".by"]`).waitFor()
      await walk.page.keyboard.type("5")
      await walk.press("Enter")
      await walk.page.locator(`${DIALOG} [data-part="frame"]`).waitFor()
      await settle(walk)
      gather("4, 5: Invoke's frame", await frameFitOf(walk))
      await walk.press("Enter")
      await walk.page.locator(`${DIALOG} [data-part="check"]`).waitFor()
      gather("6: Invoke's answer", await answerFitOf(walk, key))
      await walk.press("Escape")
      await walk.page.locator(DIALOG).waitFor({ state: "detached" })
      // (3) at 760, the list alone
      if (!size.list) {
        await walk.page.goto(`${web.origin}${linkOf({ connection: "local", screen: Screen.ActorsOfType({ type: "counter" }) })}`)
        await walk.page.locator(`${LIST} [data-row]`).first().waitFor()
        await settle(walk)
        gather("3: the list", await noteFitOf(walk, LIST))
      }
      // (7, 8) the Invocations tab over the stub, its running invocation shown
      await walk.page.goto(`${web.origin}${linkOf({ connection: "stub", screen: actorScreen("cart", cart, "invocations") })}`)
      await walk.page.locator(`${TAB} .frame-card.shown .seg`).waitFor({ timeout: scaled(20_000) })
      await settle(walk)
      gather("7: the Invocations toggle", await toggleFitOf(walk, TAB))
      gather("8: the Invocations card heads", await captionFitOf(walk, TAB))
      assert.deepStrictEqual(failed, [], failed.join("\n"))
    } finally { await walk.close() }
  }, scaled(240_000))
})
