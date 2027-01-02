// Ticket 191, system: the real `shem console --web` (the `shem` CLI as a user runs it) over two gated `shem dev`s, the
// second given in `$SHEM_CONSOLE_CONNECTIONS`, in a real browser (Playwright). It opens the printed URL: the secret
// leaves the address after the first load, the session is an HttpOnly cookie the page cannot read, and neither token
// is in the page, its storage or any request it makes. Then two windows on the two connections each show their own
// data: their own list, their own name in the breadcrumb, and their own live tail over the backend's server-sent
// stream.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser, BrowserContext, Page } from "playwright"
import { copy } from "../../../src/core/copy.ts"
import { launch, scaled } from "./walk.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"

let local: Dev, b: Dev, web: WebConsole, browser: Browser, context: BrowserContext
const requested: Array<string> = []
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
beforeAll(async () => {
  ;[local, b] = await Promise.all([startDev({ gated: true }), startDev({ gated: true, seed: { counters: 1, carts: 0 } })])
  web = await startWebConsole(local, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify([{ name: "b", url: b.url, types: ["counter", "cart"], headers: b.headers }]) }
  })
  browser = await launch()
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  context.on("request", (r) => { requested.push(`${r.method()} ${r.url()} ${JSON.stringify(r.headers())}`) })
}, scaled(180_000))
afterAll(async () => { await browser?.close(); await web?.stop(); await local?.stop(); await b?.stop() }, scaled(60_000))

const rows = (page: Page, n: number) =>
  page.waitForFunction((want) => document.querySelector('[role="grid"][aria-label="Actors"]')?.getAttribute("aria-rowcount") === want, String(n), { timeout: scaled(20_000) })
const keysOf = (dev: Dev, type: string) => (JSON.parse(dev.shem(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((x) => x.key)

describe("shem console --web: the backend from the browser", () => {
  it("opens the printed URL: the secret leaves the address, the session is a cookie the page cannot read", async () => {
    const page = await context.newPage()
    const secret = new URL(web.url).searchParams.get("secret")!
    await page.goto(web.url)
    await rows(page, 5)
    assert.notInclude(page.url(), "secret", "the address after the first load")
    assert.notInclude(page.url(), secret)
    const cookies = await context.cookies(web.origin)
    assert.strictEqual(cookies.length, 1)
    assert.match(cookies[0]!.name, /^shem_console_[0-9a-f]{8}$/)
    assert.deepStrictEqual([cookies[0]!.httpOnly, cookies[0]!.sameSite], [true, "Strict"])
    const stored = await page.evaluate(() => ({
      cookie: document.cookie, local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }), history: history.length
    }))
    assert.deepStrictEqual({ cookie: stored.cookie, local: stored.local, session: stored.session }, { cookie: "", local: "{}", session: "{}" }, "nothing the page can read holds the session")
    const html = await page.content()
    for (const s of [local.token!, b.token!, secret]) {
      assert.notInclude(html, s)
      assert.notInclude(JSON.stringify(stored), s)
    }
    await page.close()
  })

  it("two windows on two connections show their own data", async () => {
    const one = await context.newPage(), two = await context.newPage()
    await one.goto(`${web.origin}/?connection=local`)
    await two.goto(`${web.origin}/?connection=b`)
    await rows(one, 5)
    await rows(two, 1)
    const crumb = (p: Page) => p.getByRole("navigation", { name: "breadcrumb" }).textContent()
    assert.include(await crumb(one), "local")
    assert.include(await crumb(two), "b")
    const text = async (p: Page) => (await p.locator("#console").textContent()) ?? ""
    for (const key of keysOf(b, "counter")) assert.notInclude(await text(one), key.slice(0, 20), "b's counter is not in local's window")
    for (const key of keysOf(local, "cart")) assert.notInclude(await text(two), key.slice(0, 20), "local's carts are not in b's window")

    // (each window's live tail, over the backend's server-sent stream, shows its own connection's calls only)
    await one.goto(`${web.origin}/events?connection=local`)
    await two.goto(`${web.origin}/events?connection=b`)
    const tail = (p: Page) => p.locator(`[role="grid"][aria-label="${copy.screens.events}"]`)
    const fed = [[one, local, keysOf(local, "counter")[0]!], [two, b, keysOf(b, "counter")[0]!]] as const
    for (const [page, dev, key] of fed)
      for (const end = Date.now() + 30_000; (await tail(page).getByText("add").count()) === 0; await sleep(500)) {
        if (Date.now() > end) assert.fail(`${dev.url}'s call never reached its window`)
        await dev.post(`/counter/${encodeURIComponent(key)}/add`, { by: 1 })
      }
    await sleep(1000)
    const [, , localKey] = fed[0], [, , bKey] = fed[1]
    assert.include(await tail(one).textContent(), localKey.slice(0, 12), "local's window shows local's call")
    assert.include(await tail(two).textContent(), bKey.slice(0, 12), "b's window shows b's call")
    assert.notInclude(await tail(one).textContent(), bKey.slice(0, 12), "local's window saw none of b's calls")
    assert.notInclude(await tail(two).textContent(), localKey.slice(0, 12), "b's window saw none of local's calls")
    assert.isTrue(requested.some((r) => r.startsWith(`GET ${web.origin}/connections/b/events`)), "b's window followed b's stream")
    for (const r of requested) for (const s of [local.token!, b.token!]) assert.notInclude(r, s, "no request the page makes carries a token")
    await one.close(); await two.close()
  })
})

// (the gain, with #266's job service: a notification from another connection, web-301)
describe("notification", () => { it.todo("a job on another connection notifies this window (web-301, lands with #266)") })
