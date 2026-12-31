// Ticket 197, system: Connect in the real `shem console --web` in a real browser (Playwright; Chromium under npm
// test), keyboard only, every step judged by the walk helper (walk.ts). A first run finds the local Shem and opens
// the form; a connection is added (its token's variable, never its token), tested, and switched to; an actor of it
// shows the note the project file pins on its type (`web-51`); the map is marked "probed" (degraded until #253).
// And at 760, 1119, 1120, 1121, 1200, 1280, 1366 and 1440 px, Connect's cards and their cells never meet the pane
// beside (or below) them, and nothing runs past its own card. Use cases 29 and 38 run end to end with #269; parity
// with the terminal's Connect (#343) is #334's.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { SPLIT_COLUMNS } from "../../../src/core/frame.ts"
import { startWebConsole } from "../../fixture/console.ts"
import { type Dev, startDev } from "../../fixture/shem-dev.ts"
import { boxesOf, overlapsOf, pastOf, type Servers, startWalk, type Walk } from "./walk.ts"

const C = copy.connect
const TOKEN_ENV = "SHEM_CONSOLE_WALK_TOKEN"
const NOTE = "counters reset at midnight: see the runbook"

let dev: Dev, dir: string
/** A console over `dev` in a project whose file pins a note on counters, its user's file in `home` (written first
 *  when `saved` is given). */
const consoleIn = async (home: string, saved?: unknown): Promise<Servers> => {
  mkdirSync(home, { recursive: true })
  if (saved !== undefined) writeFileSync(join(home, "console.json"), JSON.stringify(saved))
  const web = await startWebConsole(dev, { cwd: dir, env: { SHEM_CONSOLE_HOME: home, [TOKEN_ENV]: dev.token! } })
  return { dev, web, stop: () => web.stop() }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "shem-console-connect-walk-"))
  mkdirSync(join(dir, ".shem"))
  writeFileSync(join(dir, ".shem", "console.json"), JSON.stringify({ notes: [{ target: { type: "counter" }, text: NOTE, by: "ops" }] }))
  dev = await startDev({ gated: true })
}, 120_000)
afterAll(async () => {
  await dev?.stop()
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
}, 30_000)

const settle = (walk: Walk) => walk.page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 150))))
const path = (walk: Walk) => { const u = new URL(walk.page.url()); return `${u.pathname}${u.search}` }
/** Connect, opened from the palette: `:connect`, Enter. */
const openConnect = async (walk: Walk) => {
  await walk.press(":")
  await walk.page.keyboard.type("connect")
  await walk.press("Enter")
  await walk.page.locator("section.connect").waitFor()
}
/** A control reached by the keyboard: focused, then Enter. */
const enter = async (walk: Walk, selector: string) => { await walk.page.locator(selector).first().focus(); await walk.press("Enter") }
/** A field typed in: focused, its text typed. */
const typeIn = async (walk: Walk, name: string, text: string) => {
  await walk.page.locator(`.connect input[name="${name}"]`).focus()
  await walk.page.keyboard.type(text)
  await settle(walk)
}
const cursorCard = (walk: Walk) => walk.page.locator(".conns [aria-selected=true]").getAttribute("data-conn")

describe("Connect, keyboard only", () => {
  it("first run, add a connection, test it, switch to it, a pinned note, the probed mark", async () => {
    const home = join(dir, "first-run")
    const servers = await consoleIn(home)
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await openConnect(walk)
      assert.match(path(walk), /^\/connect\?connection=local$/, "Connect's link")
      // first run: nothing saved; the local Shem found; the form open
      assert.strictEqual(await walk.page.locator(".connect .lede").textContent(), C.firstRun)
      assert.include(await walk.page.locator(".connect .found").textContent(), C.found("local", new URL(dev.url).host))
      await walk.page.getByRole("region", { name: C.form.title }).waitFor()
      await walk.axe("connect: first run")
      // add a connection: the same server under another name, its token in a variable the backend reads
      await typeIn(walk, "url", dev.url)
      await typeIn(walk, "types", "counter, cart")
      await typeIn(walk, "tokenEnv", TOKEN_ENV)
      await typeIn(walk, "name", "second")
      // test it: what it answers
      await enter(walk, `.pane-form button:text-is("${C.buttons.test}")`)
      await walk.page.locator(".pane-form .tested").waitFor({ timeout: 30_000 })
      assert.match(await walk.page.locator(".pane-form .tested").textContent() ?? "", /^It answers: \d of its routes served$/)
      assert.isAbove(await walk.page.locator(".pane-form .cap").count(), 0, "the map it tested is shown")
      await enter(walk, `.pane-form button:text-is("${C.buttons.save}")`)
      await walk.page.locator('.conns [data-conn="second"]').waitFor({ timeout: 30_000 })
      assert.strictEqual(await cursorCard(walk), "second", "the connection added is picked")
      // its map: probed, marked so (degraded until #253)
      await walk.page.locator(".pane-map").waitFor({ timeout: 30_000 })
      assert.strictEqual(await walk.page.locator(".pane-map [data-source]").textContent(), C.probed)
      assert.strictEqual(await walk.page.locator(".pane-map .hint").first().textContent(), C.probedWhy)
      assert.include(await walk.page.locator('.pane-map [data-cap="Events"]').textContent(), C.state.on)
      await walk.axe("connect: a map")
      // the cursor moves by name, and back (the keyboard on the list, off the buttons the form left focus near)
      await walk.page.locator(".conns").focus()
      await walk.press("k")
      assert.strictEqual(await cursorCard(walk), "local")
      await walk.press("j")
      assert.strictEqual(await cursorCard(walk), "second")
      // switch: Enter on the connection whose map is shown opens it in this tab
      // (the page loads the connection's link in its place: the key is pressed bare, since a step's judge reads a page
      //  that is going; the page it loads is judged at the next step)
      await Promise.all([walk.page.waitForURL(/connection=second/, { timeout: 30_000 }), walk.page.keyboard.press("Enter")])
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5", null, { timeout: 30_000 })
      assert.match(path(walk), /^\/\?connection=second$/)
      assert.include(await walk.page.locator(".switcher .conn .name").textContent(), "second")
      // a pinned note (web-51): an actor of the type it is pinned on shows it in its header (the counters' list first)
      await walk.press(":")
      await walk.page.keyboard.type("actors counter")
      await walk.press("Enter")
      await walk.page.waitForFunction(() => document.querySelector('section[aria-label="Actors: counter"] [role="grid"]')?.getAttribute("aria-rowcount") === "3")
      await walk.press("Enter")
      const note = walk.page.locator(".note-pin")
      await note.first().waitFor()
      assert.include(await note.first().textContent(), NOTE)
      assert.strictEqual(await note.first().getAttribute("title"), copy.notes.kept)
      await walk.axe("an actor's pinned note")
    } finally { await walk.close(); await servers.stop() }
  }, 300_000)
})

describe("Connect's layout", () => {
  // (the two-pane breakpoint is 140 columns of 8px: 1 120px)
  const BREAK = SPLIT_COLUMNS * 8
  let servers: Servers
  beforeAll(async () => {
    servers = await consoleIn(join(dir, "layout"), {
      connections: [{ name: "staging-eu-west-with-a-name-long-enough-to-be-cut", url: dev.url, types: ["counter", "cart"], tokenEnv: TOKEN_ENV, colour: "sage" }]
    })
  }, 120_000)
  afterAll(async () => { await servers?.stop() }, 30_000)

  for (const width of [760, BREAK - 1, BREAK, BREAK + 1, 1200, 1280, 1366, 1440])
    it(`at ${width}px: the cards and their cells never meet the pane, and nothing runs past its card`, async () => {
      const walk = await startWalk({ servers })
      try {
        await walk.page.setViewportSize({ width, height: 800 })
        await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
        await openConnect(walk)
        await walk.page.locator(".pane-map").waitFor({ timeout: 30_000 })
        for (const pane of ["map", "form"] as const) {
          if (pane === "form") { await walk.press("n"); await walk.page.locator(".pane-form").waitFor() }
          await settle(walk)
          const cards = await boxesOf(walk.page, ".connect-list .card")
          assert.isAtLeast(cards.length, 3, "the two connections and New connection")
          const cardParts = await boxesOf(walk.page, ".connect-list .card, .connect-list .card *")
          const paneCard = await boxesOf(walk.page, ".connect-pane > .card")
          assert.strictEqual(paneCard.length, 1, `the ${pane} pane`)
          const paneParts = await boxesOf(walk.page, ".connect-pane > .card, .connect-pane > .card *")
          const overlaps = overlapsOf(cardParts, paneParts)
          assert.deepStrictEqual(overlaps.slice(0, 3), [], `at ${width}px, ${pane}: ${overlaps.length} overlaps of the cards and the pane`)
          // (each card's cells inside it, and the pane's inside the pane: nothing clipped by running past its side)
          for (const card of cards) {
            const inside = cardParts.filter((p) => p.y >= card.y - 0.5 && p.y + p.h <= card.y + card.h + 0.5)
            assert.deepStrictEqual(pastOf(inside, card).slice(0, 3), [], `at ${width}px: a card's cell past its card`)
          }
          assert.deepStrictEqual(pastOf(paneParts, paneCard[0]!).slice(0, 3), [], `at ${width}px: the ${pane} pane's part past it`)
          // (and the screen itself never wider than its column: no sideways scroll, no part cut at the edge)
          const wide = await walk.page.locator("section.connect").evaluate((n) => n.scrollWidth - n.clientWidth)
          assert.isAtMost(wide, 0, `at ${width}px: Connect scrolls sideways`)
          const main = (await boxesOf(walk.page, "main"))[0]!
          assert.deepStrictEqual(pastOf([...cards, paneCard[0]!], main).slice(0, 3), [], `at ${width}px: a card past the content`)
        }
      } finally { await walk.close() }
    }, 240_000)
})
