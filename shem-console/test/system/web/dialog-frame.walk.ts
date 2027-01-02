// Ticket 208, system: the dialog frame in the real `shem console --web`, keyboard only, with the walk's per-step
// assertions (walk.ts) and axe on the open dialog. Today's write the web opens is New actor (`c` on a type's list), an
// invoke: on a local connection it is confirmed by its button, on production by its type typed (decision 1152). It is
// sent once, and Shem's answer said in the frame (its argument is `{}` until #359's field).
// The focus trap: the modal dialog keeps Tab inside it. The stale refresh: the page's clock, held, moved 31 s on puts
// exactly `⚠ as of 31 s ago` on the frame (ticket 483), and `R` reads again, ending it and keeping what was typed. A 501: behind
// #331's capability stub the create answers 501 with its instead, said as unsupported, not refused, and the action
// stays off on that connection when the dialog opens again. Copy as command (`y`): the clipboard holds the printed
// command. The typed count and the typed version have no write the web opens yet (bulk, rollback): the unit suite
// draws them (decision 1155).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Page } from "playwright"
import { copy } from "../../../src/core/copy.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Route, startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { browserName, scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, prod: WebConsole, stub: Stub, stubbed: WebConsole
beforeAll(async () => {
  servers = await startServers({ gated: true, seed: { counters: 0, carts: 0 } })
  prod = await startWebConsole(servers.dev, { args: ["--name", "prod", "--production"] })
  const base = tableOf("shem-sqlite")
  const routes: ReadonlyArray<Route> = [
    { name: "unsupported-create", method: "POST", match: "^/counter$", answer: { status: 501, body: { error: "creates are not served here", unsupported: "create", instead: "golem agent new" } } },
    ...base.routes
  ]
  stub = await startStub({ ...base, id: "dialog-frame-walk", routes }, servers.dev.url, servers.dev.headers)
  stubbed = await startWebConsole({ url: stub.url, token: servers.dev.token })
}, scaled(180_000))
afterAll(async () => { await stubbed?.stop(); await stub?.close(); await prod?.stop(); await servers?.stop() }, scaled(60_000))

/** Shem's answer to a create, as the frame says it: done, or its error (the argument `{}` until #359). */
const ANSWERED = /^(✓ ok · \{"key":"create:|✗ error: )/

const on = (web: WebConsole): Servers => ({ dev: servers.dev, web, stop: async () => {} })
const dialog = (p: Page) => p.locator("dialog.dlg[open]")
const inDialog = (p: Page) => p.evaluate(() => document.activeElement?.closest("dialog[open]") !== null)
const part = (p: Page, name: string) => dialog(p).locator(`[data-part="${name}"]`)
const posts = (w: Walk) => w.state().then((s) => s.writes.filter((x) => x.startsWith("POST ") && /\/(counter|cart)$/.test(new URL(x.slice(5)).pathname)))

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
}

// (New actor opens on a type's empty list, so each test writes to a type still empty: the 501 creates nothing in
//  counter, local then creates a counter, and production a cart)
describe("the dialog frame, keyboard only", () => {
  it("a 501 behind the capability stub: unsupported, not refused, with its instead; the action stays off on the connection", async () => {
    const w = await startWalk({ servers: on(stubbed) })
    try {
      await openCreate(w, "counter")
      await w.press("Enter")
      const answer = part(w.page, "answer")
      await answer.getByText(/unsupported/).waitFor()
      assert.notInclude(await answer.innerText(), "Refused")
      assert.include(await answer.innerText(), copy.dialogFrame.instead("golem agent new"))
      assert.strictEqual(stub.requests.filter((r) => r.method === "POST" && r.path === "/counter").length, 1, "sent once")
      await w.press("Escape")
      await dialog(w.page).waitFor({ state: "detached" })
      await openCreate(w, "counter")
      await dialog(w.page).getByText(copy.dialogFrame.disabled).waitFor()
      assert.strictEqual(await part(w.page, "run").count(), 0, "no run where the provider answered 501")
      await w.axe("the dialog frame, an unsupported write")
      await w.press("Escape")
    } finally { await w.close() }
  }, scaled(180_000))

  it("the walk probes a dialog's controls once, not after every key: 14 Tabs in the create dialog (#549)", async () => {
    // (a fresh load of the address never opens the dialog, so its controls are unreached there; the walk remembers that
    //  while nothing a load depends on changes, where it loaded a probe page for each after every key, ~700 ms a key)
    const w = await startWalk({ servers })
    try {
      await openCreate(w, "counter")
      const before = w.probes()
      for (let i = 0; i < 14; i++) await w.press("Tab")
      assert.isAtMost(w.probes() - before, 3, "probe pages loaded over 14 Tabs: at most one for each of the dialog's controls")
      await w.press("Escape")
    } finally { await w.close() }
  }, scaled(180_000))

  it("local: the button confirms; the focus stays in the dialog; y copies the command; Esc closes; Enter sends once", async () => {
    const w = await startWalk({ servers })
    try {
      if (browserName() === "chromium") await w.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: servers.web.origin })
      await openCreate(w, "counter")
      await w.axe("the dialog frame, local")
      assert.isTrue(await inDialog(w.page), "the first focus is in the dialog")
      assert.strictEqual(await w.page.evaluate(() => document.activeElement?.getAttribute("data-part")), "run", "the run button, a button confirmation")
      assert.strictEqual(await dialog(w.page).locator('[data-part="confirm"]').count(), 0, "no typed field on local")
      // (the focus trap: Tab and Shift-Tab walk the dialog's controls and never leave it)
      for (let i = 0; i < 14; i++) { await w.press(i % 5 === 4 ? "Shift+Tab" : "Tab"); assert.isTrue(await inDialog(w.page), `Tab ${i + 1}`) }
      assert.include(await part(w.page, "mcp").innerText(), copy.dialogFrame.mcp)
      const command = await part(w.page, "command").innerText()
      assert.match(command, /^shem create counter /)
      // (y copies the command, from the dialog's frame of keys: a field does not have the focus here)
      await w.page.locator('dialog.dlg [data-part="run"]').focus()
      await w.press("y")
      await dialog(w.page).getByText(copy.dialogFrame.copied).waitFor()
      if (browserName() === "chromium") assert.strictEqual(await w.page.evaluate(() => navigator.clipboard.readText()), command)
      await w.press("Escape")
      await dialog(w.page).waitFor({ state: "detached" })
      assert.deepStrictEqual(await posts(w), [], "Esc wrote nothing")
      // (again, and Enter runs: one create, answered in the frame. New actor's argument field is #359's, so the
      //  argument is `{}`, which the counter's constructor refuses: Shem's answer is said in the frame, as an error)
      await openCreate(w, "counter")
      await w.press("Enter")
      await part(w.page, "answer").getByText(ANSWERED).waitFor()
      assert.strictEqual((await posts(w)).length, 1, "one create")
      await w.press("Enter")
      assert.strictEqual((await posts(w)).length, 1, "the frame does not send twice")
      await w.press("Escape")
      await dialog(w.page).waitFor({ state: "detached" })
    } finally { await w.close() }
  }, scaled(180_000))

  it("production: the type typed confirms; nothing is sent before it matches; the stale note, and R keeps what was typed", async () => {
    // (the page's clock is held at t0 from before it loads, so the view reads at t0: its age is the clock's move alone)
    const t0 = Date.now()
    const w = await startWalk({ servers: on(prod), fixedTime: t0 })
    try {
      await openCreate(w, "cart")
      await w.axe("the dialog frame, production")
      assert.strictEqual(await w.page.evaluate(() => document.activeElement?.getAttribute("data-part")), "confirm", "the typed field has the focus")
      assert.include(await dialog(w.page).locator(".dlg-confirm .dlg-label").textContent() ?? "", copy.dialogFrame.confirm.key("cart"))
      assert.isTrue(await part(w.page, "run").isDisabled())
      await w.page.keyboard.type("ca")
      await w.press("Enter")
      assert.deepStrictEqual(await posts(w), [], "a word not yet typed sends nothing")
      // (the clock 31 s on: the view is stale; R, from the run button, reads again and keeps the word typed so far)
      await w.page.clock.setFixedTime(t0 + 31_000)
      await part(w.page, "stale").waitFor()
      assert.include(await part(w.page, "stale").innerText(), copy.dialogFrame.stale(copy.dialogFrame.age(31_000)))
      await w.page.locator('dialog.dlg button:has-text("Close")').focus()
      await w.press("R")
      await part(w.page, "stale").waitFor({ state: "detached" })
      assert.strictEqual(await part(w.page, "confirm").inputValue(), "ca", "R kept what was typed")
      await part(w.page, "confirm").focus()
      await w.page.keyboard.type("rt")
      assert.isFalse(await part(w.page, "run").isDisabled())
      await w.press("Enter")
      await part(w.page, "answer").getByText(ANSWERED).waitFor()
      assert.strictEqual((await posts(w)).length, 1)
      await w.press("Escape")
    } finally { await w.close() }
  }, scaled(180_000))
})
