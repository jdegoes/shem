// Ticket 461, system: Invoke in the real `shem console --web`, keyboard only, at 1440 and 760 columns of pixels,
// with the walk's per-step assertions (walk.ts) and axe on the open dialog. `c` on a counter's screen opens add's
// form at once (its one method), its `by` field focused; a value that is no number is refused at Review and
// nothing is sent; a number shows the dialog frame (decision 1151's sentence, `shem call`); Enter sends it once and
// the answer, checked against the result schema, is the counter's new state. The dialog fits the window at both
// widths. Behind #331's capability stub, a Shem answering `?methods` with its listing keeps decision 967's note.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Page } from "playwright"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { scaled, type Servers, startServers, startWalk, type Walk } from "./walk.ts"

let servers: Servers, stub: Stub, stubbed: WebConsole, keys: ReadonlyArray<string>
beforeAll(async () => {
  servers = await startServers({ gated: true })
  keys = (JSON.parse(servers.dev.shem(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
  const base = tableOf("shem-sqlite")
  const listing = await (await fetch(`${servers.dev.url}/counter?limit=50`, { headers: servers.dev.headers })).json()
  stub = await startStub({ ...base, id: "invoke-walk-before-methods", routes: [
    { name: "methods-unserved", method: "GET", match: "^/[^/?]+\\?methods$", answer: { status: 200, body: listing as never } },
    ...base.routes
  ] }, servers.dev.url, servers.dev.headers)
  stubbed = await startWebConsole({ url: stub.url, token: servers.dev.token })
}, scaled(180_000))
afterAll(async () => { await stubbed?.stop(); await stub?.close(); await servers?.stop() }, scaled(60_000))

const on = (web: WebConsole): Servers => ({ dev: servers.dev, web, stop: async () => {} })
const dialog = (p: Page) => p.locator('dialog[data-part="invoke"][open]')
const part = (p: Page, name: string) => dialog(p).locator(`[data-part="${name}"]`)
const state = (key: string) => (JSON.parse(servers.dev.shem(["inspect", "counter", key, "--json"])) as { state: number }).state
const calls = (w: Walk) => w.state().then((s) => s.writes.filter((x) => x.startsWith("POST ") && /\/add$/.test(new URL(x.slice(5)).pathname)))

/** Opens the counter `key`'s screen at `width` pixels and presses `c`. */
const openInvoke = async (w: Walk, web: WebConsole, key: string, width: number) => {
  await w.page.setViewportSize({ width, height: 900 })
  await w.page.goto(`${web.origin}${linkOf({ connection: "local", screen: Screen.Actor({ type: "counter", key }) })}`)
  await w.page.getByText(/State after turn/).first().waitFor()
  await w.press("c")
}

/** The open dialog inside the window: no edge past it, and no scroll sideways. */
const fits = async (p: Page, width: number) => {
  const box = (await dialog(p).boundingBox())!
  assert.isAtLeast(box.x, 0, `the dialog's left edge at ${width}`)
  assert.isAtMost(box.x + box.width, width, `the dialog's right edge at ${width}`)
  assert.isAtMost(await p.evaluate(() => document.documentElement.scrollWidth), width, `no sideways scroll at ${width}`)
}

describe("Invoke, keyboard only", () => {
  for (const [i, width] of [[0, 1440], [1, 760]] as const) {
    it(`at ${width}: c opens add's form, a refused value is said and not sent, a number is called once and checked`, async () => {
      const key = keys[i]!
      const before = state(key)
      const w = await startWalk({ servers: on(servers.web) })
      try {
        await openInvoke(w, servers.web, key, width)
        await dialog(w.page).waitFor()
        const by = dialog(w.page).locator('[data-key=".by"]')
        await by.waitFor()
        assert.isTrue(await by.evaluate((n) => n === document.activeElement), "by has the focus")
        await fits(w.page, width)
        await w.axe(`Invoke's form at ${width}`)
        await w.page.keyboard.type("five")
        await w.press("Enter")
        await part(w.page, "problem").getByText(copy.invoke.form.notNumber).waitFor()
        assert.strictEqual((await calls(w)).length, 0, "nothing sent")
        await by.fill("")
        await w.page.keyboard.type("5")
        await w.press("Enter")
        await part(w.page, "frame").waitFor()
        assert.include(await part(w.page, "command").innerText(), "shem call counter")
        assert.isNotNull(await part(w.page, "unguarded").textContent(), "decision 1151's sentence")
        await fits(w.page, width)
        await w.axe(`Invoke's frame at ${width}`)
        await w.press("Enter")
        const check = part(w.page, "check")
        await check.waitFor()
        assert.strictEqual(await check.getAttribute("data-ok"), "true", await check.innerText())
        assert.include(await part(w.page, "answers").innerText(), copy.dialogFrame.done(String(before + 5)))
        assert.strictEqual((await calls(w)).length, 1, "sent once")
        assert.strictEqual(state(key), before + 5, "the counter moved by 5")
        await w.axe(`Invoke's answer at ${width}`)
        await w.press("Escape")
        await dialog(w.page).waitFor({ state: "detached" })
      } finally { await w.close() }
    }, scaled(180_000))
  }

  it("a Shem that answers ?methods with its listing: c keeps decision 967's note, and no dialog opens", async () => {
    const w = await startWalk({ servers: on(stubbed) })
    try {
      await openInvoke(w, stubbed, keys[2]!, 1440)
      await w.page.getByText(copy.writes.noMethodsOn(1)).first().waitFor()
      assert.strictEqual(await dialog(w.page).count(), 0)
    } finally { await w.close() }
  }, scaled(180_000))
})
