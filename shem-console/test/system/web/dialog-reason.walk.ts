// Ticket 517, system: the write dialog frame's Reason and its first focus, in the real `shem console --web` in a real
// browser (Chromium under npm test, Firefox and WebKit under npm run properties). Each write dialog the web opens today
// is New actor (`c` on a type's empty list), drawn three ways: on a local connection (its Run button), on production
// (its type typed) and behind #331's capability stub once the create answered 501 (no Run, only Close); and 207's
// Interrupt, a named dialog (`Dialog.names`), on a harness's Agent tab behind the stub. In each, on open:
//
// - Reason takes no typing, or is absent, where Shem records no reason (the frame's note says so; decision 1261);
// - the focused control is one that acts: an enabled button, or the typed-confirmation field;
// - for Interrupt, which cannot be undone, that control is not its Run, so Enter on open runs nothing.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Page } from "playwright"
import { copy } from "../../../src/core/copy.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { actorScreen } from "../../../src/core/screen.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Route, startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, prod: WebConsole, stub: Stub, stubbed: WebConsole, harness: Stub, agents: WebConsole
const SUPPORT = "s-1"
beforeAll(async () => {
  servers = await startServers({ gated: true, seed: { counters: 0, carts: 0 } })
  prod = await startWebConsole(servers.dev, { args: ["--name", "prod", "--production"] })
  const base = tableOf("shem-sqlite")
  const routes: ReadonlyArray<Route> = [
    { name: "unsupported-create", method: "POST", match: "^/counter$", answer: { status: 501, body: { error: "creates are not served here", unsupported: "create", instead: "golem agent new" } } },
    ...base.routes
  ]
  stub = await startStub({ ...base, id: "dialog-reason-walk", routes }, servers.dev.url, servers.dev.headers)
  stubbed = await startWebConsole({ url: stub.url, token: servers.dev.token })
  // (207's named dialog: a `support` harness with a prompt running, whose Agent tab's `x` opens Interrupt)
  harness = await startStub({ ...base, id: "dialog-reason-harness", routes: [
    { name: "inspect", method: "GET", match: `^/support/${SUPPORT}$`, answer: { status: 200, body: {
      actor: "support", key: SUPPORT, turn: 7, readable: true, mode: null, timers: [], outbox: [],
      state: { instructions: "Help the customer.", workspace: null, bindings: {}, steers: [], history: [{ role: "user", text: "Where is my order?" }] },
      calls: [{ slot: "tool", key: "c2", target: "fn/escalate", handle: "r-9" }],
      serving: [{ handle: "p-running", method: "prompt", caller: "external" }]
    } as never } },
    ...base.routes
  ] }, servers.dev.url, servers.dev.headers)
  agents = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "stub", url: harness.url, types: ["counter", "cart", "support"], provider: "sqlite" }]) }
  })
}, scaled(180_000))
afterAll(async () => {
  await agents?.stop(); await harness?.close(); await stubbed?.stop(); await stub?.close(); await prod?.stop(); await servers?.stop()
}, scaled(60_000))

const on = (web: WebConsole): Servers => ({ dev: servers.dev, web, stop: async () => {} })
const dialog = (p: Page) => p.locator("dialog.dlg[open]")
const settle = (w: Walk, ms = 300) => w.page.evaluate((ms) => new Promise((go) => requestAnimationFrame(() => setTimeout(go, ms))), ms)

/** Opens `type`'s list, empty, and New actor on it. */
const openCreate = async (w: Walk, type: string) => {
  const list = w.page.locator(`section[aria-label="Actors: ${type}"]:not([hidden])`)
  if (!(await list.count())) {
    await w.press(":")
    await w.page.keyboard.type(`actors ${type}`)
    await w.press("Enter")
    await list.waitFor()
    await w.page.waitForFunction((t) => document.querySelector(`section[aria-label="Actors: ${t}"]:not([aria-busy])`) !== null, type)
  }
  await w.press("c")
  await dialog(w.page).waitFor()
  await settle(w)
}

/** What fails in the open dialog: Reason taking typing, and a first focus on a control that does nothing. */
const faults = async (w: Walk, what: string) => {
  const out: Array<string> = []
  const reason = dialog(w.page).locator('input[data-part="reason"]')
  if (await reason.count() > 0) {
    const off = await reason.evaluate((el: HTMLInputElement) => el.disabled || el.readOnly)
    if (!off) {
      // (typed into as a user would: the focus put on it, a letter pressed)
      await reason.focus()
      await w.page.keyboard.type("x")
      const value = await reason.inputValue()
      if (value !== "") out.push(`${what}: Reason takes typing ("${value}")`)
      await reason.fill("")
    }
  }
  return out
}
const focusFault = (p: Page, what: string) => p.evaluate((what) => {
  const el = document.activeElement
  const say = el === null ? "nothing" : `${el.tagName.toLowerCase()}${el.getAttribute("data-part") === null ? "" : `[data-part=${el.getAttribute("data-part")}]`} "${(el.textContent ?? "").trim().slice(0, 20)}"`
  const autofocus = [...document.querySelectorAll("dialog[open] [autofocus]")].map((a) => `${a.tagName.toLowerCase()} "${(a.textContent ?? "").trim().slice(0, 20)}"`).join(", ") || "none"
  if (el === null || el.closest("dialog[open]") === null) return [`${what}: the focus on open is outside the dialog (${say}; autofocus: ${autofocus})`]
  const acts = (el instanceof HTMLButtonElement && !el.disabled) || (el instanceof HTMLInputElement && el.getAttribute("data-part") === "confirm")
  return acts ? [] : [`${what}: the focus on open is on ${say}, which does nothing`]
}, what)

describe("the write dialog's Reason and first focus (ticket 517)", () => {
  it("local, production, a 501 and Interrupt: Reason takes no typing, and the focus on open is on a control that acts, never an irreversible Run", async () => {
    const failed: Array<string> = []
    const check = async (w: Walk, what: string) => {
      failed.push(...await focusFault(w.page, what))
      failed.push(...await faults(w, what))
    }
    const local = await startWalk({ servers })
    try {
      await openCreate(local, "counter")
      await check(local, "local")
      await local.press("Escape")
      await dialog(local.page).waitFor({ state: "detached" })
    } finally { await local.close() }
    const production = await startWalk({ servers: on(prod) })
    try {
      await openCreate(production, "cart")
      await check(production, "production")
      await production.press("Escape")
      await dialog(production.page).waitFor({ state: "detached" })
    } finally { await production.close() }
    const unsupported = await startWalk({ servers: on(stubbed) })
    try {
      await openCreate(unsupported, "counter")
      await unsupported.press("Enter")
      await dialog(unsupported.page).locator('[data-part="answer"]').getByText(/unsupported/).waitFor()
      await unsupported.press("Escape")
      await dialog(unsupported.page).waitFor({ state: "detached" })
      await openCreate(unsupported, "counter")
      assert.strictEqual(await dialog(unsupported.page).locator('[data-part="run"]').count(), 0, "no Run where the provider answered 501")
      await check(unsupported, "a 501")
      await unsupported.press("Escape")
    } finally { await unsupported.close() }
    // (a named dialog, 207's Interrupt: the frame draws its names in place of the write's own)
    const named = await startWalk({ servers: on(agents) })
    try {
      await named.page.goto(`${agents.origin}${linkOf({ connection: "stub", screen: actorScreen("support", SUPPORT, "agent") })}`)
      await named.page.locator("main [data-entry]").first().waitFor({ timeout: scaled(20_000) })
      await named.press("x")
      await named.page.getByRole("dialog", { name: copy.tabs207.dialog.title("support", SUPPORT) }).waitFor({ timeout: scaled(10_000) })
      await settle(named)
      // (it cannot be undone: Enter on open must not run it, so the first focus is not its Run; read before `check`
      //  puts the focus on Reason to type into it)
      const onRun = await named.page.evaluate(() => document.activeElement?.getAttribute("data-part") === "run")
      if (onRun) failed.push("Interrupt: an irreversible write opens with the focus on its Run, so Enter runs it")
      await check(named, "Interrupt")
      await named.press("Escape")
    } finally { await named.close() }
    assert.deepStrictEqual(failed, [], failed.join("\n"))
  }, scaled(240_000))
})
