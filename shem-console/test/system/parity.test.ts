// Ticket 334, system: parity between the hosts. For each scenario the same fixture state is opened in the real web
// UI (`shem console --web`, Playwright, as #332) and the real TUI (OpenTUI's test renderer on Bun, as #333: run by
// test/system/parity-tui.ts), the facts each shows are extracted, and they are compared: the connection, the tallies,
// the actors' keys (the terminal's cut with … where its column is narrow), the turns and the status words. A fact on
// one host and not the other fails unless the guide marks it host-only (HOST_ONLY). A planted mismatch (a tally drawn
// differently on the web, by an init script in the page) must fail. Each later UI ticket with both hosts adds its
// scenarios in a named `describe` block.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import type { Browser } from "playwright"
import { startHarness } from "../harness/server.ts"
import type { Running } from "../../src/web/server.ts"
import { startWebConsole, type WebConsole } from "../fixture/console.ts"
import { type Dev, PACKAGE, startDev } from "../fixture/shem-dev.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"
import { type Facts, factsOf } from "./tui/facts.ts"
import { launch } from "./web/walk.ts"

/** Facts the guide marks as one host's only (guide, Conventions; Status and glyphs, C41): none among those compared
 *  today; the glyphs differ by host (⑂ and ↪), so the words are compared, never the glyphs. */
export const HOST_ONLY: ReadonlyArray<string> = []

const CONNECTION = new Set(["connected", "connecting", "lost"])

/** What differs between the web's facts and the terminal's; empty when they agree. */
export const differences = (web: Facts, tui: Facts): ReadonlyArray<string> => {
  const out: Array<string> = []
  const same = (what: string, a: unknown, b: unknown) => {
    if (HOST_ONLY.includes(what)) return
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${what}: web ${JSON.stringify(a)}, terminal ${JSON.stringify(b)}`)
  }
  same("connection", web.connection, tui.connection)
  same("tally of actors", web.tallies.actors, tui.tallies.actors)
  same("tally shown", web.tallies.showing, tui.tallies.showing)
  same("turns", [...new Set(web.turns)], [...new Set(tui.turns)])
  same("status words", web.statuses.filter((w) => !CONNECTION.has(w)).sort(), tui.statuses.filter((w) => !CONNECTION.has(w)).sort())
  const webIds = [...new Set(web.ids)], tuiIds = [...new Set(tui.ids)]
  if (webIds.length !== tuiIds.length) out.push(`keys: web ${webIds.length}, terminal ${tuiIds.length}`)
  else for (const [i, t] of tuiIds.entries()) if (!webIds[i]!.startsWith(t.replace(/…$/, ""))) out.push(`key ${i}: web ${webIds[i]}, terminal ${t}`)
  return out
}

/** The web's facts, from the page's text: its connection anywhere in the header, the rest as the terminal's. */
const webFacts = (text: string): Facts => {
  const facts = factsOf(`\n${text}`)
  const connection = /\b(connected|connecting|lost(?::[^\n]*)?)\b/.exec(text)?.[1] ?? null
  return { ...facts, connection }
}

interface Scenario {
  readonly name: string
  /** The console's path (the web's address, the terminal's `[path]`). */
  readonly path: () => string
  /** The text that says each host has drawn it. */
  readonly drawn: RegExp
}

let dev: Dev, web: WebConsole, harness: Running, browser: Browser, cart: string
beforeAll(async () => {
  dev = await startDev({ gated: true })
  web = await startWebConsole(dev)
  harness = await startHarness({ url: dev.url, types: dev.types, headers: dev.headers, port: 0 })
  browser = await launch()
  cart = (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
}, 180_000)
afterAll(async () => { await browser?.close(); await harness?.close(); await web?.stop(); await dev?.stop() }, 30_000)
printLogOnFailure(() => [dev, web])

const BUN = process.env.SHEM_CONSOLE_BUN ?? "bun"

/** The terminal's frame and facts for an ask (test/system/parity-tui.ts on Bun). */
const terminal = (ask: { path: string; until: RegExp; harness?: { name: string; params: Record<string, string> } }) => {
  const r = spawnSync(BUN, [join(PACKAGE, "test", "system", "parity-tui.ts"), JSON.stringify({
    url: dev.url, headers: dev.headers, types: dev.types, path: ask.path, until: ask.until.source, width: 140, height: 40,
    ...(ask.harness === undefined ? {} : { harness: ask.harness })
  })], { cwd: PACKAGE, encoding: "utf8", timeout: 60_000 })
  if (r.status !== 0) throw new Error(`the terminal side failed (${r.status ?? r.signal}):\n${r.stderr}`)
  return JSON.parse(r.stdout.trim().split("\n").at(-1)!) as { text: string; facts: Facts }
}

/** The web's text once `drawn` shows, after opening `urls` in turn (the session's URL, then the screen's); `plant`
 *  runs in the page first. */
const webText = async (urls: ReadonlyArray<string>, drawn: RegExp, plant?: string) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  try {
    if (plant !== undefined) await context.addInitScript(plant)
    const page = await context.newPage()
    for (const url of urls) await page.goto(url)
    await page.waitForFunction((src) => new RegExp(src).test(document.getElementById("console")?.innerText ?? ""), drawn.source, { timeout: 20_000 })
    return await page.locator("#console").innerText()
  } finally { await context.close() }
}

const SCENARIOS: ReadonlyArray<Scenario> = [
  { name: "the actor list", path: () => "/", drawn: /5 actors[\s\S]*connected|connected[\s\S]*5 actors/ },
  { name: "an actor's State tab", path: () => `/actors/cart/${encodeURIComponent(cart)}`, drawn: /owner-[\s\S]*connected|connected[\s\S]*owner-/ },
  { name: "the live tail", path: () => "/events", drawn: /Waiting for the first event[\s\S]*connected|connected[\s\S]*Waiting for the first event/ }
]

describe("parity: the first slice (#189)", () => {
  for (const s of SCENARIOS)
    it(`${s.name}: the same facts on both hosts`, async () => {
      const tui = terminal({ path: s.path(), until: s.drawn })
      const page = await webText([web.url, `${web.origin}${s.path()}`], s.drawn)
      const w = webFacts(page)
      assert.deepStrictEqual(differences(w, tui.facts), [], `web:\n${page}\n\nterminal:\n${tui.text}`)
      assert.strictEqual(w.connection, "connected")
    }, 120_000)

  it("a planted mismatch fails: a tally drawn differently on the web", async () => {
    const plant = `new MutationObserver(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n !== null; n = w.nextNode()) if (/\\b5 actors\\b/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace("5 actors", "6 actors")
    }).observe(document, { subtree: true, childList: true, characterData: true })`
    const s = SCENARIOS[0]!
    const tui = terminal({ path: s.path(), until: s.drawn })
    const w = webFacts(await webText([web.url], /6 actors/, plant))
    const found = differences(w, tui.facts)
    assert.deepStrictEqual(found, ["tally of actors: web 6, terminal 5"])
  }, 120_000)
})

describe("parity: the harness views (#330)", () => {
  /** A bare view's fields: the web's pretty JSON model, the terminal's `key: JSON` lines (those cut to the width
   *  are left out: the terminal shows them only in part). */
  const webFields = (text: string) => JSON.parse(/\{[\s\S]*?\n\}/.exec(text)![0]) as Record<string, unknown>
  const tuiFields = (text: string) => Object.fromEntries(text.split("\n").map((l) => /^([A-Za-z]\w*): (.*?)\s*$/.exec(l)).filter((m) => m !== null && !m[2]!.endsWith("…")).map((m) => [m![1]!, JSON.parse(m![2]!)]))

  for (const name of ["ActorList", "EventTail"] as const)
    it(`${name}: the same model fields on both hosts`, async () => {
      const drawn = name === "ActorList" ? /loaded/ : /paused/
      const tui = terminal({ path: "/", until: name === "ActorList" ? /loaded: true/ : /paused: false/, harness: { name, params: {} } })
      const page = await webText([`${harness.url}&logic=${name}`], name === "ActorList" ? /"loaded": true/ : drawn)
      const w = webFields(page), t = tuiFields(tui.text)
      assert.isAbove(Object.keys(t).length, 1, tui.text)
      for (const [k, v] of Object.entries(t)) {
        if (k === "now" || k === "ordered") continue
        assert.deepStrictEqual(v, w[k], `${name}.${k}`)
      }
      assert.deepStrictEqual(Object.keys(w).filter((k) => !(k in t) && !tui.text.includes(`${k}: `)), [], "every field on both hosts")
    }, 120_000)
})
