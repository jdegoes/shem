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
import { boxesOf, overlapsOf, pastOf, scaled, type Servers, startWalk, type Walk } from "./walk.ts"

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
}, scaled(120_000))
afterAll(async () => {
  await dev?.stop()
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
}, scaled(30_000))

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

/** Ticket 448: the lede and the list say the same thing. The saved list holds what the files hold (`inFiles`
 *  connections), and the first run's lede shows only when it is empty (decision 988). */
const ledeProblems = async (walk: Walk, inFiles: number): Promise<ReadonlyArray<string>> => {
  const saved = await walk.page.locator(`ul[aria-label="${C.saved}"] [data-conn]:not([data-conn=""])`).count()
  const lede = await walk.page.locator(".connect .lede").textContent()
  return [
    ...(saved === inFiles ? [] : [`the saved list holds ${saved}, the files ${inFiles}`]),
    ...(lede === (saved === 0 ? C.firstRun : C.lede) ? [] : [`the lede "${lede}" over a saved list of ${saved}`])
  ]
}
const ledeAgrees = async (walk: Walk, inFiles: number, when: string) =>
  assert.deepStrictEqual(await ledeProblems(walk, inFiles), [], `${when}: the lede and the list`)

/** Ticket 448: each connection card's text boxes that meet its swatch (its one `aria-hidden` cell), or why the card has
 *  no single swatch. */
const swatchOverlaps = (walk: Walk) => walk.page.locator(".connect-list .conn-card:not(.new)").evaluateAll((cards) => cards.flatMap((card) => {
  const name = card.getAttribute("data-conn")
  const swatches = card.querySelectorAll(":scope > [aria-hidden=true]")
  if (swatches.length !== 1) return [`${name}: ${swatches.length} swatches`]
  const s = swatches[0]!.getBoundingClientRect()
  return [...card.querySelectorAll(":scope > :not([aria-hidden=true]), :scope > :not([aria-hidden=true]) *")].flatMap((t) => {
    const r = t.getBoundingClientRect()
    const meets = r.width > 0 && r.height > 0 && !(r.right <= s.left + 0.5 || s.right <= r.left + 0.5 || r.bottom <= s.top + 0.5 || s.bottom <= r.top + 0.5)
    return meets ? [`${name}: "${t.textContent}" ${JSON.stringify([r.x, r.y, r.width, r.height])} meets the swatch ${JSON.stringify([s.x, s.y, s.width, s.height])}`] : []
  })
}))

/** Ticket 448: the padding of each card's tags, and of the chip style the top bar's connection is drawn in. */
const paddingOf = (walk: Walk, selector: string) => walk.page.locator(selector).evaluateAll((ns) => ns.map((n) => getComputedStyle(n).padding))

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
      await ledeAgrees(walk, 0, "first run")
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
      await walk.page.locator(".pane-form .tested").waitFor({ timeout: scaled(30_000) })
      assert.match(await walk.page.locator(".pane-form .tested").textContent() ?? "", /^It answers: \d of its routes served$/)
      assert.isAbove(await walk.page.locator(".pane-form .cap").count(), 0, "the map it tested is shown")
      await enter(walk, `.pane-form button:text-is("${C.buttons.save}")`)
      await walk.page.locator('.conns [data-conn="second"]').waitFor({ timeout: scaled(30_000) })
      assert.strictEqual(await cursorCard(walk), "second", "the connection added is picked")
      await ledeAgrees(walk, 1, "one saved")
      // its map: probed, marked so (degraded until #253)
      await walk.page.locator(".pane-map").waitFor({ timeout: scaled(30_000) })
      assert.strictEqual(await walk.page.locator(".pane-map [data-source]").textContent(), C.probed)
      assert.strictEqual(await walk.page.locator(".pane-map .hint").first().textContent(), C.probedWhy)
      assert.include(await walk.page.locator('.pane-map [data-cap="Events"]').textContent(), C.state.on)
      await walk.axe("connect: a map")
      // the cursor moves by name, and back (the keyboard on the list, off the buttons the form left focus near)
      // (ticket 448: two lists now, found and saved; j and k cross from one to the other, so either holds the keys)
      await walk.page.locator(`ul[aria-label="${C.saved}"]`).focus()
      await walk.press("k")
      assert.strictEqual(await cursorCard(walk), "local")
      await walk.press("j")
      assert.strictEqual(await cursorCard(walk), "second")
      // switch: Enter on the connection whose map is shown opens it in this tab
      // (the page loads the connection's link in its place: the key is pressed bare, since a step's judge reads a page
      //  that is going; the page it loads is judged at the next step)
      await Promise.all([walk.page.waitForURL(/connection=second/, { timeout: scaled(30_000) }), walk.page.keyboard.press("Enter")])
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5", null, { timeout: scaled(30_000) })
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
  }, scaled(300_000))
})

describe("Connect's layout", () => {
  // (the two-pane breakpoint is 140 columns of 8px: 1 120px)
  const BREAK = SPLIT_COLUMNS * 8
  let servers: Servers
  beforeAll(async () => {
    servers = await consoleIn(join(dir, "layout"), {
      connections: [{ name: "staging-eu-west-with-a-name-long-enough-to-be-cut", url: dev.url, types: ["counter", "cart"], tokenEnv: TOKEN_ENV, colour: "sage" }]
    })
  }, scaled(120_000))
  afterAll(async () => { await servers?.stop() }, scaled(30_000))

  for (const width of [760, BREAK - 1, BREAK, BREAK + 1, 1200, 1280, 1366, 1440])
    it(`at ${width}px: the cards and their cells never meet the pane, and nothing runs past its card`, async () => {
      const walk = await startWalk({ servers })
      try {
        await walk.page.setViewportSize({ width, height: 800 })
        await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
        await openConnect(walk)
        await walk.page.locator(".pane-map").waitFor({ timeout: scaled(30_000) })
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
          // (ticket 448: no text of a card meets its swatch; the lede agrees with the list; the tags are chips)
          // (all three said together, so each one's failure shows)
          const chip = await paddingOf(walk, ".switcher .conn")
          assert.strictEqual(chip.length, 1, "the top bar's connection chip")
          const tags = await paddingOf(walk, ".conn-card .badge")
          assert.isAtLeast(tags.length, 2, "the cards' tags")
          assert.deepStrictEqual({
            swatch: (await swatchOverlaps(walk)).slice(0, 3),
            lede: await ledeProblems(walk, 1),
            tags: [...new Set(tags)].filter((p) => p !== chip[0]).map((p) => `a tag's padding ${p}, the chip's ${chip[0]}`)
          }, { swatch: [], lede: [], tags: [] }, `at ${width}px, ${pane}: a card's text under its swatch, the lede against the list, or the tags off the chip style`)
        }
      } finally { await walk.close() }
    }, scaled(240_000))
})
