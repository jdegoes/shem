// Ticket 189, system: the real `shem console --web` in a real browser (Playwright, headless Chromium), keyboard only,
// over a `shem dev` the walk starts: the list, open an actor, its State tab, its Events tab, back. Then the backend's
// refusals: a request without the session secret, and one from a foreign Origin. Each screen is checked with axe
// (decision 916: WCAG 2.1 A and AA rules, no violation) in the dark and the light scheme (decision 922: AA contrast
// in both; ticket 194's tokens), and the page's faces come from the bundle, with no request off loopback.
import AxeBuilder from "@axe-core/playwright"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser, Page } from "playwright"
import { launch, quiet, scaled, trackedPage } from "./walk.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { fontFiles } from "../../../src/web/style.ts"
import { palette, themes } from "../../../src/core/tokens.ts"
import { copy } from "../../../src/core/copy.ts"
import { offered, ON_LIST } from "../../../src/core/hints.ts"

let dev: Dev, web: WebConsole, browser: Browser, page: Page
const requested: Array<string> = []
beforeAll(async () => {
  dev = await startDev({ gated: true })
  web = await startWebConsole(dev)
  browser = await launch()
  page = await trackedPage(browser)
  page.on("request", (r) => { requested.push(r.url()) })
}, scaled(120_000))
afterAll(async () => { await browser?.close(); await web?.stop(); await dev?.stop() }, scaled(30_000))

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`

/** axe's WCAG 2.1 A and AA violations on the page as it is now, in each colour scheme (the tokens' ground in each). */
const accessible = async (where: string) => {
  for (const theme of themes) {
    await page.emulateMedia({ colorScheme: theme })
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), rgb(palette[theme].bg), `${where}: the ${theme} ground`)
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
    assert.deepStrictEqual(violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`), [], `${where} (${theme}): axe`)
  }
  await page.emulateMedia({ colorScheme: null })
}
const carts = () => (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)

describe("shem console --web, keyboard only", () => {
  it("list, open, State, Events, back", async () => {
    await page.goto(web.url)
    assert.notInclude(page.url(), "secret", "the address bar drops the secret after the first load")
    const grid = page.getByRole("grid", { name: "Actors" })
    await grid.waitFor()
    await page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
    // the cursor starts on the newest: walk to a cart with j
    const target = carts()[0]!
    for (let i = 0; i < 5; i++) {
      const selected = await page.locator('[aria-selected="true"][data-row]').textContent()
      if (selected?.includes(target.slice(0, 20))) break
      await page.keyboard.press("j")
    }
    assert.include(await page.locator('[aria-selected="true"][data-row]').textContent(), target.slice(0, 20))
    // the kit's faces, from the bundle
    // (each face loaded, and waited for, by name: `document.fonts.ready` waits only for loads already started, and
    // resolved before Inter's had under load on this Mac, ticket 396)
    const loaded = await page.evaluate(async () => {
      const families = ["Inter Variable", "JetBrains Mono Variable", "Instrument Serif"]
      const faces = await Promise.all(families.map((f) => document.fonts.load(`14px "${f}"`)))
      return families.map((f, i) => faces[i]!.some((face) => face.status === "loaded") && document.fonts.check(`14px "${f}"`))
    })
    assert.deepStrictEqual(loaded, [true, true, true], "the bundled faces load")
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector("table.grid td")!).fontFamily.includes("JetBrains Mono")), true)
    // the status bar's key hints are the kit's key caps (axe checks them below, in both themes)
    const caps = await page.locator("footer .kh kbd").evaluateAll((ks) => ks.map((k) => {
      const c = getComputedStyle(k)
      return { key: k.textContent, mono: c.fontFamily.includes("JetBrains Mono"), edge: c.borderBottomWidth, label: k.parentElement!.textContent!.slice(k.textContent!.length) }
    }))
    // (ticket 475: the keys that can happen on five rows with no arrival waiting, so no `n`)
    assert.deepStrictEqual(caps.map((c) => [c.key, c.label]), offered(copy.keys.list, { rows: 5 }, ON_LIST).map(([k, l]) => [k, l]))
    for (const c of caps) assert.deepStrictEqual([c.mono, c.edge], [true, "2px"], `the key cap ${c.key}`)
    await accessible("the list")
    await page.keyboard.press("Enter")
    await page.getByRole("heading", { name: new RegExp(`cart ${target}`) }).waitFor()
    assert.strictEqual(await page.getByRole("tab", { name: "1 State" }).getAttribute("aria-selected"), "true")
    assert.isFalse(await page.locator("section[hidden]").isVisible(), "the list it opened from stays mounted, unseen")
    // the headline: the type's name in the display face, the key, an identifier, in mono
    const faces = await page.locator("h2.title").evaluate((t) => [".type", ".id"].map((c) => getComputedStyle(t.querySelector(c)!).fontFamily))
    assert.include(faces[0], "Instrument Serif")
    assert.include(faces[1], "JetBrains Mono")
    assert.deepStrictEqual(await page.locator("footer .kh kbd").allTextContents(), copy.keys.actor.map(([k]) => k), "the detail's keys")
    await page.getByText(/"owner": "owner-/).waitFor()
    await accessible("the State tab")
    // (the tab opens the actor's own stream: the turn below is made once its answer has begun)
    // (the tab's server-sent stream, ticket 191)
    const streaming = page.waitForResponse((r) => new URL(r.url()).pathname === "/connections/local/events")
    await page.keyboard.press("9")
    assert.strictEqual(await page.getByRole("tab", { name: "9 Events" }).getAttribute("aria-selected"), "true")
    // a turn made now reaches the actor's tail
    await streaming
    await dev.post(`/cart/${encodeURIComponent(target)}/put`, { sku: "tea", qty: 1 })
    await page.getByRole("grid", { name: "Events" }).getByText("put").first().waitFor({ timeout: scaled(10_000) })
    await accessible("the Events tab")
    await page.keyboard.press("1")
    assert.strictEqual(await page.getByRole("tab", { name: "1 State" }).getAttribute("aria-selected"), "true")
    await page.getByText(/"sku": "tea"/).waitFor({ timeout: scaled(10_000) })
    await page.keyboard.press("Escape")
    await page.getByRole("heading").waitFor({ state: "detached" })
    await grid.waitFor()
    assert.include(await page.locator('[aria-selected="true"][data-row]').textContent(), target.slice(0, 20), "the cursor where it was")
    // (the page's own reads and streams done first: an absence read mid-load proves nothing, ticket 416)
    await quiet(page)
    const html = await page.content()
    assert.notInclude(html, dev.token!, "the page never carries the token")
    const off = requested.filter((u) => new URL(u).origin !== web.origin)
    assert.deepStrictEqual(off, [], "no request leaves the console's own server")
    for (const f of fontFiles.filter((f) => f.face !== "serif" || f.style === "normal"))
      assert.isTrue(requested.some((u) => u.endsWith(`/fonts/${f.file}`)), `the page loaded ${f.file} from the bundle`)
  })

  it("the backend refuses a request without the session secret, or from a foreign Origin", async () => {
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`)).status, 401)
    assert.strictEqual((await fetch(`${web.origin}/`)).status, 401)
    const cookies = await page.context().cookies(web.origin)
    const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ")
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`, { headers: { cookie } })).status, 200, "with the session")
    assert.strictEqual((await fetch(`${web.origin}/shem/counter`, { headers: { cookie, origin: "http://evil.example" } })).status, 403)
    // and a page on another origin cannot read it from the browser either
    const other = await browser.newPage()
    await other.goto("about:blank")
    const status = await other.evaluate(async (u) => { try { return (await fetch(u, { credentials: "include" })).status } catch { return -1 } }, `${web.origin}/shem/counter`)
    assert.notStrictEqual(status, 200)
    await other.close()
  })
})
