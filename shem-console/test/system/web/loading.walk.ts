// Ticket 417, system: the web's loading and connecting frames in a browser, over the fixture and the real
// `shem console --web`. Each case opens the console (its session), then holds the reads it names at the network
// (`page.route`) and loads its page: the words that say what it waits on are drawn, and the region waiting is
// `aria-busy`. Then the reads are let through: the answer replaces the words, and nothing is busy once the page is
// quiet (ticket 411's own signal). test/integration/loading.test.ts has the same frames over TestHost, both hosts.
import { afterAll, beforeAll, describe, it } from "vitest"
import type { Browser, Page } from "playwright"
import { copy } from "../../../src/core/copy.ts"
import { launch, quiet, scaled, type Servers, startServers, trackedPage } from "./walk.ts"

let servers: Servers, browser: Browser
beforeAll(async () => {
  servers = await startServers()
  browser = await launch()
}, scaled(180_000))
afterAll(async () => { await browser?.close(); await servers?.stop() }, scaled(60_000))

const LISTS = /\/connections\/local\/shem\/(counter|cart)\?/
/** How long the walk waits after the page loads before it looks for the frame (ticket 442). */
const LOOK_AFTER_MS = 1500
/** Every read whose answer ends "connecting" (src/core/client.ts's `tracked` and `eventsOpened`): the lists, and the
 *  events stream, whose opening alone says connected (ticket 442). */
const FIRST_READS = /\/connections\/local\/(shem\/(counter|cart)\?|events(\?|$))/
/** The page at `path`, opened in a fresh session with the reads `hold` matches held until `release`. */
const opened = async (path: string, hold: RegExp): Promise<{ readonly page: Page; readonly release: () => void }> => {
  const page = await trackedPage(browser)
  await page.goto(servers.web.url)
  await quiet(page)
  let release!: () => void
  const held = new Promise<void>((go) => { release = go })
  await page.route(hold, async (route) => { await held; await route.continue() })
  await page.goto(`${servers.web.origin}${path}`)
  return { page, release }
}
const keyOf = (type: string) => (JSON.parse(servers.dev.shem(["actors", type, "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key

/** The frame's words and its region busy while held; then the answer, the words gone, and nothing busy. */
const frame = async (path: string, hold: RegExp, words: string, busy: string, answered: string | RegExp) => {
  const { page, release } = await opened(path, hold)
  try {
    // (the walk looks only after a wait, ticket 442: a frame still drawn then is held by the hold, not one that
    //  passed before an unheld read answered, which a fast look would catch only by luck)
    await new Promise((go) => setTimeout(go, LOOK_AFTER_MS))
    await page.getByText(words, { exact: false }).first().waitFor({ timeout: scaled(10_000) })
    await page.locator(`${busy}[aria-busy="true"]`).first().waitFor({ timeout: scaled(10_000) })
    release()
    await quiet(page)
    await page.getByText(answered).first().waitFor({ timeout: scaled(10_000) })
    await page.getByText(words, { exact: false }).waitFor({ state: "detached", timeout: scaled(10_000) })
    await page.locator('[aria-busy="true"]').waitFor({ state: "detached", timeout: scaled(10_000) })
  } finally { release(); await page.context().close() }
}

describe("the web's loading frames in a browser (#417)", () => {
  it("the list held: Loading actors…, its section busy; then the actors", async () => {
    await frame("/?connection=local", LISTS, copy.list.loading, "section", /5 actors/)
  }, scaled(60_000))

  it("the first reads held: ◌ connecting; then ● live", async () => {
    await frame("/?connection=local", FIRST_READS, copy.frame.live.connecting, "section", copy.frame.live.live)
  }, scaled(60_000))

  it("the counts held: the sidebar's entries counting, the sidebar busy; then the counts", async () => {
    await frame("/?connection=local", LISTS, `counter${copy.frame.counting}`, "aside", "counter")
  }, scaled(60_000))

  it("an actor's read held: Loading the actor…, its section busy; then its state", async () => {
    const key = keyOf("cart")
    await frame(`/actors/cart/${encodeURIComponent(key)}?connection=local`, new RegExp(`/connections/local/shem/cart/${encodeURIComponent(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
      copy.detail.loading, "section", /owner-/)
  }, scaled(60_000))

  it("Overview's counts held: Counting actors…; then the counts", async () => {
    await frame("/overview?connection=local", LISTS, copy.overview.types.loading, "aside", copy.overview.types.title)
  }, scaled(60_000))
})
