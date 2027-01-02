// Ticket 334, system: parity between the hosts. For each scenario the same fixture state is opened in the real web
// UI (`shem console --web`, Playwright, as #332) and the real TUI (OpenTUI's test renderer on Bun, as #333: run by
// test/system/parity-tui.ts), the facts each shows are extracted, and they are compared: the screen's connection
// and tallies, and each table row's facts (its turn, status words and counts) tied to its actor's key, row by row (the
// terminal's key cut with … where its column is narrow). The flat sets of turns and status words stay as an extra
// check only: two rows that swap a turn or a status keep those sets, so only the rows catch them. A fact on one host
// and not the other fails unless the guide marks it host-only (HOST_ONLY). Planted mismatches, made by an init script
// in the web page, must fail: a tally drawn as 6, two rows' turns swapped, two rows' statuses swapped, and on the
// query bar (#199) an error's caret moved off its token and a matched row's turn changed. Each later UI
// ticket with both hosts adds its scenarios in a named `describe` block.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { spawn, spawnSync } from "node:child_process"
import { join } from "node:path"
import { stateKinds, stateView } from "../../src/core/components.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { statuses } from "../../src/core/tokens.ts"
import { linkOf } from "../../src/core/routes.ts"
import { escapeUntrusted, unsafe } from "../../src/core/untrusted.ts"
import type { Browser } from "playwright"
import { startHarness } from "../harness/server.ts"
import type { Running } from "../../src/web/server.ts"
import { startWebConsole, type WebConsole } from "../fixture/console.ts"
import { type Dev, orderKey, PACKAGE, startDev } from "../fixture/shem-dev.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"

import { QUERY_PAIR, queryDifferences, queryFacts, screenOfFrame } from "./core-query.ts"
import { type Facts, factsOf, matchKey, type RowFacts, rowsFromCells } from "./tui/facts.ts"
import { launch, scaled } from "./web/walk.ts"

/** Facts the guide marks as one host's only (guide, Conventions; Status and glyphs, C41): none among those compared
 *  today; the glyphs differ by host (⑂ and ↪), so the words are compared, never the glyphs. */
export const HOST_ONLY: ReadonlyArray<string> = []

const CONNECTION = new Set(["connected", "connecting", "lost"])

/** What differs on the screen as a whole: the connection, the tallies, and (an extra check, never in place of the
 *  rows) the flat sets of turns and status words and the keys in order. */
export const screenDifferences = (web: Facts, tui: Facts): ReadonlyArray<string> => {
  const out: Array<string> = []
  const same = (what: string, a: unknown, b: unknown) => {
    if (HOST_ONLY.includes(what)) return
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${what}: web ${JSON.stringify(a)}, terminal ${JSON.stringify(b)}`)
  }
  same("connection", web.connection, tui.connection)
  same("tally of actors", web.tallies.actors, tui.tallies.actors)
  same("tally shown", web.tallies.showing, tui.tallies.showing)
  same("turns", [...new Set(web.turns)].sort(), [...new Set(tui.turns)].sort())
  same("status words", web.statuses.filter((w) => !CONNECTION.has(w)).sort(), tui.statuses.filter((w) => !CONNECTION.has(w)).sort())
  const webIds = [...new Set(web.ids)], tuiIds = [...new Set(tui.ids)]
  if (webIds.length !== tuiIds.length) out.push(`keys: web ${webIds.length}, terminal ${tuiIds.length}`)
  else for (const [i, t] of tuiIds.entries()) if (!webIds[i]!.startsWith(t.replace(/…$/, ""))) out.push(`key ${i}: web ${webIds[i]}, terminal ${t}`)
  return out
}

/** What differs row by row: each actor's rows, keyed by its key. A terminal key cut with … binds to a web key only
 *  when it prefixes exactly that one, past the part it shares with every other key on the screen (`matchKey`); a cut
 *  that could be two actors fails, naming both. */
export const rowDifferences = (web: Facts, tui: Facts): ReadonlyArray<string> => {
  const out: Array<string> = []
  const matched = new Set<string>()
  const show = (rows: ReadonlyArray<RowFacts>) => JSON.stringify(rows)
  const candidates = Object.keys(web.rows), screen = [...new Set([...candidates, ...web.ids])]
  for (const [shown, rows] of Object.entries(tui.rows)) {
    const m = matchKey(shown, candidates, screen)
    if (m._tag === "None") { out.push(`row ${shown}: in the terminal, not on the web`); continue }
    if (m._tag === "Ambiguous") { out.push(`row ${shown}: ambiguous, the cut key prefixes ${m.keys.join(" and ")}`); continue }
    if (m._tag === "TooShort") { out.push(`row ${shown}: cut too short, ${m.has} of the ${m.needs} characters that tell ${m.key} from ${m.against}`); continue }
    matched.add(m.key)
    if (show(web.rows[m.key]!) !== show(rows)) out.push(`row ${m.key}: web ${show(web.rows[m.key]!)}, terminal ${show(rows)}`)
  }
  for (const k of candidates) if (!matched.has(k) && !out.some((o) => o.includes(k))) out.push(`row ${k}: on the web, not in the terminal`)
  return out
}

/** Everything that differs: the screen's facts and its rows'. */
export const differences = (web: Facts, tui: Facts): ReadonlyArray<string> => [...screenDifferences(web, tui), ...rowDifferences(web, tui)]

/** The web's facts, from the page's text and its tables' cells: its connection anywhere in the header, its rows
 *  from each table row's cells under the table's own column labels. */
const webFacts = (page: { readonly text: string; readonly tables: ReadonlyArray<{ columns: Array<string>; cells: Array<Array<string>> }> }): Facts => {
  // (the frame's live indicator, #195, is a header fact the terminal draws with its frame, #339; its parity is
  //  compared there, so its word is not read here as the screen's status word)
  const facts = factsOf(`\n${page.text.replace(/^[●○◐] (?:live|paused|stale)$/m, "")}`)
  const connection = /\b(connected|connecting|lost(?::[^\n]*)?)\b/.exec(page.text)?.[1] ?? null
  const rows = Object.assign({}, ...page.tables.map((t) => rowsFromCells(t.columns, t.cells)))
  return { ...facts, connection, rows }
}

interface Scenario {
  readonly name: string
  /** The console's path (the web's address, the terminal's `[path]`). */
  readonly path: () => string
  /** The text that says each host has drawn it. */
  readonly drawn: RegExp
}

let dev: Dev, web: WebConsole, harness: Running, browser: Browser, cart: string
let shop: Dev, shopWeb: WebConsole
beforeAll(async () => {
  ;[dev, shop] = await Promise.all([startDev({ gated: true }), startDev({ seed: "shop" })])
  ;[web, shopWeb] = await Promise.all([startWebConsole(dev), startWebConsole(shop)])
  // (the counters' turns made to differ, so a swap of two rows' turns is a change: 2, 3 and 4)
  const counters = (JSON.parse(dev.shem(["actors", "counter", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors.map((a) => a.key)
  for (const [i, key] of counters.entries()) for (let n = 0; n < i; n++) await dev.post(`/counter/${encodeURIComponent(key)}/add`, { by: 1 })
  harness = await startHarness({ url: dev.url, types: dev.types, headers: dev.headers, port: 0 })
  browser = await launch()
  cart = (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
}, scaled(180_000))
afterAll(async () => {
  await browser?.close(); await harness?.close(); await web?.stop(); await shopWeb?.stop(); await dev?.stop(); await shop?.stop()
}, scaled(30_000))
printLogOnFailure(() => [dev, web, shop, shopWeb])

const BUN = process.env.SHEM_CONSOLE_BUN ?? "bun"

interface Ask {
  readonly path: string
  readonly until: RegExp
  readonly harness?: { name: string; params: Record<string, string> }
  readonly on?: Dev
  readonly width?: number
  readonly ready?: { readonly file: string; readonly when: RegExp }
  readonly argv?: { readonly words: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>>; readonly home: string }
  readonly gallery?: { readonly page: string }
  readonly steps?: ReadonlyArray<{ readonly press?: string; readonly type?: string; readonly until?: string }>
}
const argsOf = (ask: Ask) => {
  const d = ask.on ?? dev
  return [join(PACKAGE, "test", "system", "parity-tui.ts"), JSON.stringify({
    url: d.url, headers: d.headers, types: d.types, path: ask.path, until: ask.until.source, width: ask.width ?? 140, height: ask.width === 80 ? 24 : 40,
    ...(ask.harness === undefined ? {} : { harness: ask.harness }),
    ...(ask.ready === undefined ? {} : { ready: { file: ask.ready.file, when: ask.ready.when.source } }),
    ...(ask.argv === undefined ? {} : { argv: ask.argv }),
    ...(ask.gallery === undefined ? {} : { gallery: ask.gallery }),
    ...(ask.steps === undefined ? {} : { steps: ask.steps })
  })]
}
const parsed = (status: number | null, stdout: string, stderr: string) => {
  if (status !== 0) throw new Error(`the terminal side failed (${status}):\n${stderr}`)
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as { text: string; facts: Facts }
}

/** The terminal's frame and facts for an ask (test/system/parity-tui.ts on Bun). */
const terminal = (ask: Ask) => {
  const r = spawnSync(BUN, argsOf(ask), { cwd: PACKAGE, encoding: "utf8", timeout: scaled(60_000) })
  return parsed(r.status, r.stdout, r.stderr)
}

/** The same, running while the test acts: resolves with the frame once the terminal side ends. */
const terminalLater = (ask: Ask) => new Promise<{ text: string; facts: Facts }>((done, fail) => {
  const child = spawn(BUN, argsOf(ask), { cwd: PACKAGE })
  let out = "", err = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { err += b })
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000)
  child.on("exit", (code) => { clearTimeout(timer); try { done(parsed(code, out, err)) } catch (e) { fail(e) } })
})

const until = async (test: () => boolean, what: string, ms = 30_000) => {
  for (const end = Date.now() + ms; !test();) {
    if (Date.now() > end) throw new Error(`never ${what}`)
    await new Promise((go) => setTimeout(go, 50))
  }
}

/** A page of the web console: its text, and each shown table (the list stays mounted, hidden, under a screen)'s column labels and rows' cells. */
// (an actor opened beside its list, the web frame's split, #195: the screen is the actor's, so the list beside it is
//  not read; the terminal's frame, #339, draws its own layout, and its parity is compared there)
// (the web detail's header status, ticket 202, is compared again since the terminal's header draws it too, #347)
const read = (page: import("playwright").Page) => page.evaluate(() => ({
  text: [...(document.getElementById("console")?.children ?? [])].length === 0 ? "" : (() => {
    const root = document.getElementById("console")!
    const hidden = [...root.querySelectorAll("main.split > section:not(.pane)")] as Array<HTMLElement>
    const was = hidden.map((h) => h.style.display)
    for (const h of hidden) h.style.display = "none"
    try { return root.innerText } finally { hidden.forEach((h, i) => { h.style.display = was[i]! }) }
  })(),
  tables: [...document.querySelectorAll("table")].filter((t) => t.closest("[hidden]") === null && t.closest("main.split > section:not(.pane)") === null).map((t) => ({
    columns: [...t.querySelectorAll("thead th")].map((th) => (th as HTMLElement).innerText.trim()),
    cells: [...t.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => (td as HTMLElement).innerText.trim()))
  }))
}))

/** The web page once `drawn` shows, after opening `urls` in turn (the session's URL, then the screen's); `plant`
 *  runs in the page first; `meanwhile` runs once `ready` shows, before waiting for `drawn`. */
const webPage = async (urls: ReadonlyArray<string>, drawn: RegExp, plant?: string, act?: { ready: RegExp; meanwhile: () => Promise<void> }) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  try {
    if (plant !== undefined) await context.addInitScript(plant)
    const page = await context.newPage()
    for (const url of urls) await page.goto(url)
    const shows = (re: RegExp) => page.waitForFunction((src) => new RegExp(src).test(document.getElementById("console")?.innerText ?? ""), re.source, { timeout: scaled(20_000) })
    if (act !== undefined) { await shows(act.ready); await act.meanwhile() }
    await shows(drawn)
    await page.waitForTimeout(300)
    return await read(page)
  } finally { await context.close() }
}
const webText = async (urls: ReadonlyArray<string>, drawn: RegExp, plant?: string) => (await webPage(urls, drawn, plant)).text

/** A planted fault: once the page's grid has `ready` rows, swap two rows' cells in `column` (the first two whose
 *  cells differ), once. */
const swapPlant = (column: string, ready: number) => `
  const swap = () => {
    // (the table shown: a list kept hidden behind the view, as the Actors list behind the tail, is not drawn)
    const t = [...document.querySelectorAll("table")].find((x) => x.offsetParent !== null) ?? null; if (t === null || t.dataset.planted === "1") return
    const i = [...t.querySelectorAll("thead th")].findIndex((th) => th.innerText.trim() === ${JSON.stringify(column)})
    const rows = [...t.querySelectorAll("tbody tr")].filter((tr) => /\\S/.test(tr.children[i]?.innerText ?? "") && tr.children[i].innerText.trim() !== "—")
    if (i < 0 || rows.length < ${ready}) return
    for (let a = 0; a < rows.length; a++) for (let b = a + 1; b < rows.length; b++) {
      const x = rows[a].children[i], y = rows[b].children[i]
      if (x.innerText.trim() !== y.innerText.trim()) { const v = x.textContent; x.textContent = y.textContent; y.textContent = v; t.dataset.planted = "1"; return }
    }
  }
  new MutationObserver(swap).observe(document, { subtree: true, childList: true, characterData: true })`

/** The terminal's width for an actor's facts beside the web's: below 140 it shows the actor alone, as the web's page
 *  shows it at a deep link; at 140 the list stands beside it (ticket 339), whose facts the web does not draw there. */
const ONE_VIEW = 120

const SCENARIOS: ReadonlyArray<Scenario> = [
  { name: "the actor list", path: () => "/", drawn: /5 actors[\s\S]*connected|connected[\s\S]*5 actors/ },
  { name: "an actor's State tab", path: () => `/actors/cart/${encodeURIComponent(cart)}`, drawn: /owner-[\s\S]*connected|connected[\s\S]*owner-/ },
  { name: "the live tail", path: () => "/events", drawn: /Waiting for the first event[\s\S]*connected|connected[\s\S]*Waiting for the first event/ }
]

describe("parity: the first slice (#189)", () => {
  for (const s of SCENARIOS)
    it(`${s.name}: the same facts on both hosts`, async () => {
      const tui = terminal({ path: s.path(), until: s.drawn, ...(s.path().startsWith("/actors/") ? { width: ONE_VIEW } : {}) })
      const page = await webPage([web.url, `${web.origin}${s.path()}`], s.drawn)
      const w = webFacts(page)
      assert.deepStrictEqual(differences(w, tui.facts), [], `web:\n${page.text}\n\nterminal:\n${tui.text}`)
      if (s.name === "the actor list") assert.strictEqual(Object.keys(w.rows).length, 5, "every row read, by its key")
      assert.strictEqual(w.connection, "connected")
    }, scaled(120_000))

  it("a planted mismatch fails: a tally drawn differently on the web", async () => {
    const plant = `new MutationObserver(() => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n !== null; n = w.nextNode()) if (/\\b5 actors\\b/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace("5 actors", "6 actors")
    }).observe(document, { subtree: true, childList: true, characterData: true })`
    const s = SCENARIOS[0]!
    const tui = terminal({ path: s.path(), until: s.drawn })
    const w = webFacts(await webPage([web.url], /6 actors/, plant))
    const found = differences(w, tui.facts)
    assert.deepStrictEqual(found, ["tally of actors: web 6, terminal 5"])
  }, scaled(120_000))

  it("a planted mismatch fails the rows and not the screen's sets: two rows' turns swapped", async () => {
    const s = SCENARIOS[0]!
    const tui = terminal({ path: s.path(), until: s.drawn })
    const w = webFacts(await webPage([web.url], s.drawn, swapPlant("TURN", 5)))
    assert.deepStrictEqual(screenDifferences(w, tui.facts), [], "the flat sets cannot see a swap")
    const rows = rowDifferences(w, tui.facts)
    assert.strictEqual(rows.length, 2, rows.join("\n"))
    for (const r of rows) assert.match(r, /^row create:.*"turn":\d.*terminal.*"turn":\d/)
  }, scaled(120_000))
})

describe("parity: deep links (#190)", () => {
  // (the same link on both hosts: the web's address, the terminal's argument; each lands on the actor's Events tab,
  // on the connection the link names, with the connection's name first in the breadcrumb)
  const WAITING = /Waiting for the first event[\s\S]*connected|connected[\s\S]*Waiting for the first event/
  it("an actor's Events tab, by its link: the same facts on both hosts", async () => {
    const link = linkOf({ connection: "local", screen: Screen.Actor({ type: "cart", key: cart, tab: "events" }) })
    const tui = terminal({ path: link, until: WAITING, width: ONE_VIEW })
    const page = await webPage([web.url, `${web.origin}${link}`], WAITING)
    assert.deepStrictEqual(differences(webFacts(page), tui.facts), [], `web:\n${page.text}\n\nterminal:\n${tui.text}`)
    for (const text of [page.text, tui.text]) {
      assert.match(text, /\blocal\b/, "the connection's name in the breadcrumb")
      assert.notMatch(text, /owner-/, "the Events tab, not the State tab")
    }
  }, scaled(120_000))
})

describe("parity: the terminal host's start (#336)", () => {
  // (the terminal opened as `shem console` opens it: its words through the host's own start, src/tui/main.ts's
  // startFrom, with the token named by --token-env; the web at the same link)
  it("a deep link from argv, with --token-env: the same facts as the web's address", async () => {
    const home = mkdtempSync(join(tmpdir(), "shem-console-parity-host-"))
    try {
      const link = linkOf({ connection: "fixture", screen: Screen.Actor({ type: "cart", key: cart }) })
      const token = /^Bearer (.+)$/.exec(dev.headers.authorization ?? "")?.[1]
      const words = ["--url", dev.url, "--types", dev.types.join(","), "--name", "fixture", ...(token === undefined ? [] : ["--token-env", "SHEM_TOKEN"]), link]
      const drawn = /owner-[\s\S]*connected|connected[\s\S]*owner-/
      const tui = terminal({ path: link, until: drawn, width: ONE_VIEW, argv: { words, env: token === undefined ? {} : { SHEM_TOKEN: token }, home } })
      const page = await webPage([web.url, `${web.origin}${linkOf({ connection: "local", screen: Screen.Actor({ type: "cart", key: cart }) })}`], drawn)
      assert.deepStrictEqual(differences(webFacts(page), tui.facts), [], `web:\n${page.text}\n\nterminal:\n${tui.text}`)
      assert.match(tui.text, /\bfixture\b/, "the terminal on the connection its --name gave")
      if (token !== undefined) assert.notInclude(tui.text, token)
    } finally { rmSync(home, { recursive: true, force: true }) }
  }, scaled(120_000))
})

describe("parity: the component gallery (#338)", () => {
  // (the terminal's gallery draws its table from the component's model over the same live rows the web's list
  // shows: each actor's row facts, its turn and its status words, are the same on both; the web's own gallery is
  // #194's, and joins here when it lands)
  it("the gallery's table: every actor's row the same as the web list's", async () => {
    const tui = terminal({ path: "/", until: /create:/, gallery: { page: copy.components.gallery.pages.data } })
    const page = await webPage([web.url], /5 actors[\s\S]*connected|connected[\s\S]*5 actors/)
    const w = webFacts(page)
    assert.strictEqual(Object.keys(tui.facts.rows).length, 5, `every row read, by its key:\n${tui.text}`)
    assert.deepStrictEqual(rowDifferences(w, tui.facts), [], `web:\n${page.text}\n\nterminal:\n${tui.text}`)
  }, scaled(120_000))

  it("the gallery's chips and states: each status's glyph and word, as the core's model gives them", () => {
    const tui = terminal({ path: "/", until: /Status chips/, gallery: { page: copy.components.gallery.pages.status } })
    for (const s of Object.values(statuses)) assert.include(tui.text, `${s.terminal} ${s.word}`)
    for (const k of stateKinds) assert.include(tui.text, stateView(k, copy.components.gallery.stateDetail[k]).text.slice(0, 20), k)
  }, scaled(120_000))
})

describe("parity: the frame (#339)", () => {
  // (the terminal at 140 columns, its list and the detail side by side, against the web's frame at the same link:
  // the same facts, and the breadcrumb's parts, the connection's name first, on both)
  it("an actor opened beside the list: the same facts and breadcrumb on both hosts", async () => {
    const link = linkOf({ connection: "local", screen: Screen.Actor({ type: "cart", key: cart }) })
    const drawn = /owner-[\s\S]*connected|connected[\s\S]*owner-/
    const tui = terminal({ path: link, until: drawn, width: 140 })
    const page = await webPage([web.url, `${web.origin}${link}`], drawn)
    assert.include(tui.text, "││", `the terminal's split:\n${tui.text}`)
    // (the terminal's frame holds the web's actor and the list beside it: the web's facts are a part of its)
    const w = webFacts(page), t = tui.facts
    assert.strictEqual(t.connection, w.connection)
    for (const id of w.ids) assert.isTrue(t.ids.some((k) => [k, id].map((x) => x.replace(/…$/, "")).every((x, _, [a, b]) => a!.startsWith(b!) || b!.startsWith(a!))), `${id} on the terminal:\n${tui.text}`)
    for (const turn of w.turns) assert.include(t.turns, turn)
    for (const text of [page.text, tui.text]) for (const part of ["local", "cart", cart.slice(0, 12)]) assert.include(text, part)
  }, scaled(120_000))
})

describe("parity: the actor detail's header and tab strip (#347)", () => {
  // (the same deep link on both hosts, at a tab the terminal does not draw yet: the status word as inspected, the
  //  turn, and the strip, each tab's digit and label in order, the one selected and its count; the terminal at 120
  //  columns, where its labels are whole)
  /** The strip as `digit label[ count]`, the selected one marked `*`, from the terminal's bracketed line. */
  const tuiStrip = (text: string) => {
    const line = text.split("\n").find((l) => /\[\d [A-Z]/.test(l)) ?? ""
    return [...line.matchAll(/(\[)?(\d) ([A-Z][a-z]+)( \d+)?\]?/g)].map((m) => `${m[1] === "[" ? "*" : ""}${m[2]} ${m[3]}${m[4] ?? ""}`)
  }
  it("a cart at Timers, by its link: the same status, turn and strip on both hosts", async () => {
    const link = linkOf({ connection: "local", screen: Screen.Actor({ type: "cart", key: cart, at: "timers" }) })
    const tui = terminal({ path: link, until: /ticket 351/, width: ONE_VIEW })
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    try {
      const page = await context.newPage()
      await page.goto(web.url)
      await page.goto(`${web.origin}${link}`)
      await page.locator('[role="tab"][aria-selected="true"][data-tab="timers"]').waitFor({ timeout: scaled(20_000) })
      const webStrip = await page.locator('[role="tab"]').evaluateAll((tabs) => tabs.map((t) =>
        `${t.getAttribute("aria-selected") === "true" ? "*" : ""}${(t as HTMLElement).innerText.replace(/\s+/g, " ").trim()}`))
      assert.deepStrictEqual(tuiStrip(tui.text), webStrip, `terminal:\n${tui.text}`)
      const w = webFacts(await read(page))
      assert.deepStrictEqual(screenDifferences(w, tui.facts), [], `terminal:\n${tui.text}`)
      // (the actor's status words, not the connection's badge, which each host draws in its own chrome)
      const words = w.statuses.filter((x) => !CONNECTION.has(x))
      assert.isTrue(words.length > 0 && words.every((x) => tui.facts.statuses.includes(x)), `the status words: web ${w.statuses}, terminal ${tui.facts.statuses}`)
    } finally { await context.close() }
  }, scaled(120_000))
})

describe("parity: the command line's facts (#340)", () => {
  // (the terminal's last row carries the web status bar's facts, from the same model, `statusBarOf`: the connection
  // and what it serves, and the last update)
  it("the connection and what it serves, and the last update: the same words on both hosts", async () => {
    const link = linkOf({ connection: "local", screen: Screen.ActorsOfType({ type: "cart" }) })
    const drawn = /owner-|create:[\s\S]*connected|connected[\s\S]*create:/
    const tui = terminal({ path: link, until: /events on[\s\S]*updated/, width: 140 })
    const page = await webPage([web.url, `${web.origin}${link}`], drawn)
    const facts = /local · events \w+ · journal [^·\n]+? · writes \w+/
    const t = facts.exec(tui.text.split("\n").filter((l) => l.trim() !== "").at(-1) ?? "")
    const w = facts.exec(page.text)
    assert.isNotNull(t, `the terminal's last row:\n${tui.text}`)
    assert.isNotNull(w, `the web's status bar:\n${page.text}`)
    assert.strictEqual(t![0].trim(), w![0].trim())
    for (const text of [page.text, tui.text]) assert.match(text, /updated /)
  }, scaled(120_000))
})

describe("parity: Invoke (#461)", () => {
  // (Invoke on two fresh orders of the shop, one a host, each from the same first line: the same methods in the same
  // order with what each takes, the same form fields, and the same answer and check, from the one core screen)
  it("an order's methods, add's form and its answer: the same on both hosts", async () => {
    // (an order starts at its first call: each gets the same first line)
    const fresh = async (id: string) => {
      await shop.post(`/order/${encodeURIComponent(orderKey(id))}/add`, { sku: "jam", qty: 1, price: "2.00" })
      return orderKey(id)
    }
    const [tuiKey, webKey] = [await fresh(`parity-tui-${Date.now()}`), await fresh(`parity-web-${Date.now()}`)]
    const at = (key: string) => linkOf({ connection: "local", screen: Screen.Actor({ type: "order", key }) })
    const checked = `${copy.invoke.check.result}|${copy.invoke.check.notResult("").slice(0, 20)}`
    const field = (text: string) => [{ press: "RETURN" }, { type: text }, { press: "RETURN" }]
    const tui = terminal({
      path: at(tuiKey), until: /State after turn/, on: shop, width: ONE_VIEW,
      steps: [
        { press: "c" }, { until: "▸ add[\\s\\S]*pay" }, { press: "RETURN" }, { until: "sku" },
        ...field("tea"), { press: "ARROW_DOWN" }, ...field("2"), { press: "ARROW_DOWN" }, ...field("1.50"),
        { until: "price\\s+1\\.50" }, { press: "ARROW_DOWN" }, { press: "RETURN" }, { until: "shem call order" },
        { press: "RETURN" }, { until: checked }
      ]
    })
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
    let web: { methods: ReadonlyArray<string>; takes: ReadonlyArray<string>; fields: ReadonlyArray<string>; text: string }
    try {
      const page = await context.newPage()
      await page.goto(shopWeb.url)
      await page.goto(`${shopWeb.origin}${at(webKey)}`)
      await page.getByText(/State after turn|turn/).first().waitFor()
      await page.keyboard.press("c")
      const dialog = page.locator('dialog[data-part="invoke"]')
      await dialog.locator("[data-method]").first().waitFor()
      const methods = await dialog.locator("[data-method]").evaluateAll((ns) => ns.map((n) => n.getAttribute("data-method")!))
      const takes = await dialog.locator("[data-method] .dlg-hint").allTextContents()
      await dialog.locator('[data-method="add"]').click()
      const fields = await dialog.locator("[data-row] .dlg-label").allTextContents()
      await dialog.locator('[data-key=".sku"]').fill("tea")
      await dialog.locator('[data-key=".qty"]').fill("2")
      await dialog.locator('[data-key=".price"]').fill("1.50")
      await dialog.locator('[data-part="review"]').click()
      await dialog.locator('[data-part="run"]').click()
      await dialog.locator('[data-part="check"]').waitFor()
      web = { methods, takes, fields, text: await dialog.innerText() }
    } finally { await context.close() }
    const t = tui.text.replace(/[│┌┐└┘─▸]/g, " ")
    // (the methods, in order, each with what it takes)
    const shown = web.methods.map((m, i) => new RegExp(`\\b${m}\\s+${web.takes[i]}`).test(t))
    assert.deepStrictEqual(shown, web.methods.map(() => true), `the methods ${web.methods.join(", ")} (${web.takes.join(", ")}):\n${tui.text}`)
    const where = web.methods.map((m) => t.search(new RegExp(`\\b${m}\\s+\\S`)))
    assert.deepStrictEqual(where, [...where].sort((a, b) => a - b), `in the same order (${web.methods.join(", ")}):\n${tui.text}`)
    assert.deepStrictEqual(web.fields.map((f) => f.trim()), ["sku", "qty", "price"])
    for (const f of web.fields) assert.match(t, new RegExp(`\\b${f.trim()}\\b`), `the field ${f} on the terminal`)
    // (the answer and its check: the same words on both hosts)
    const answer = (s: string) => /✓ ok · \S+/.exec(s)?.[0]
    assert.isDefined(answer(web.text), web.text)
    assert.strictEqual(answer(t), answer(web.text), `the answer:\nweb:\n${web.text}\n\nterminal:\n${tui.text}`)
    const check = (s: string) => new RegExp(checked).exec(s)?.[0]
    assert.strictEqual(check(t), check(web.text), "the check")
  }, scaled(180_000))
})

describe("parity: Overview (#198, #344)", () => {
  // (the terminal's Overview and the web's, at the same link, from the one core screen: the headline, each type's
  // count and each card's note the same words on both hosts)
  it("the headline, By type and the degraded cards: the same on both hosts", async () => {
    const link = linkOf({ connection: "local", screen: Screen.Overview() })
    const drawn = /\d+ actors on local/
    const tui = terminal({ path: link, until: /\d+ actors on local[\s\S]*connected|connected[\s\S]*\d+ actors on local/, width: 140 })
    const page = await webPage([web.url, `${web.origin}${link}`], drawn)
    const flat = (text: string) => text.replace(/[│┌┐└┘─▸]/g, " ").replace(/\s+/g, " ")
    const t = flat(tui.text), w = flat(page.text)
    assert.strictEqual(drawn.exec(t)?.[0], drawn.exec(w)?.[0], "the headline")
    for (const type of dev.types) {
      const count = (text: string) => new RegExp(`\\b${type} ?(\\d+|${copy.none})\\b`).exec(text)?.[1]
      assert.isDefined(count(t), `${type} on the terminal:\n${tui.text}`)
      assert.strictEqual(count(t), count(w), type)
    }
    for (const note of [copy.overview.status.notServed, copy.overview.checks.notServed, copy.overview.version.notServed]) {
      assert.include(t, note, "the terminal")
      assert.include(w, note, "the web")
    }
  }, scaled(120_000))
})

describe("parity: the Actors list (#345)", () => {
  // (the terminal's list and the web's at the same link on the shop, from the one core screen: a query's count and
  // where it ran, and a malformed query's error line, the same words on both hosts)
  const flat = (text: string) => text.replace(/[│┌┐└┘─▸▌]/g, " ").replace(/\s+/g, " ")
  const both = async (q: string, drawn: RegExp) => {
    const link = linkOf({ connection: "local", screen: Screen.Actors({ view: { q } }) })
    const tui = terminal({ path: link, until: new RegExp(`${drawn.source}[\\s\\S]*connected|connected[\\s\\S]*${drawn.source}`), on: shop, width: 140 })
    const page = await webPage([shopWeb.url, `${shopWeb.origin}${link}`], drawn)
    return { t: flat(tui.text), w: flat(page.text), frame: tui.text, text: page.text }
  }
  it("a query: the same count, and the same note on where it ran, on both hosts", async () => {
    const { t, w, frame, text } = await both("type:order", /\d+ match/)
    const count = (s: string) => /\b(\d+) match\b/.exec(s)?.[1]
    const where = (s: string) => /filtered here, over all (\d+) loaded/.exec(s)?.[1]
    assert.isDefined(count(t), frame)
    assert.strictEqual(count(t), count(w), `the count:\nweb:\n${text}\n\nterminal:\n${frame}`)
    assert.isDefined(where(t), frame)
    assert.strictEqual(where(t), where(w), "where the query ran")
  }, scaled(120_000))
  it("a malformed query: the same error line, and the query before it still run, on both hosts", async () => {
    const q = "type:order turn>>4"
    const { t, w, frame, text } = await both(q, new RegExp(copy.query.lastValid))
    // (the error's column and the first words of its message: the terminal wraps a long line at its panel's edge)
    const error = (s: string) => /column \d+: \S+ \S+ \S+/.exec(s)?.[0]
    assert.include(t, copy.query.lastValid, frame)
    assert.include(w, copy.query.lastValid, text)
    assert.isDefined(error(t), frame)
    assert.strictEqual(error(t), error(w), `the error line:\nweb:\n${text}\n\nterminal:\n${frame}`)
  }, scaled(120_000))
})

describe("parity: untrusted text (#337)", () => {
  // (an order whose id carries a C1 CSI, a bidi override and an OSC title, on both hosts at its State tab: the same
  // facts once the web's are read through the terminal's escape, and nothing raw in the terminal's frame; the web's
  // own rule for drawing such text is #193's, and its assertions join here when it lands)
  const HOSTILE = "o-7\u009b2J\u202eexe\u202c\x1b]0;t\x07"
  it("a hostile order's State tab: the web's facts, escaped, are the terminal's", async () => {
    const key = orderKey(HOSTILE)
    await shop.post(`/order/${encodeURIComponent(key)}/add`, { sku: "tea", qty: 1, price: "1.50" })
    const link = linkOf({ connection: "local", screen: Screen.Actor({ type: "order", key }) })
    const drawn = /State after turn[\s\S]*connected|connected[\s\S]*State after turn/
    const tui = terminal({ path: link, until: drawn, on: shop, width: ONE_VIEW })
    const page = await webPage([shopWeb.url, `${shopWeb.origin}${link}`], drawn)
    const escaped = JSON.parse(JSON.stringify(webFacts(page)), (_, v) => (typeof v === "string" ? escapeUntrusted(v) : v)) as Facts
    assert.deepStrictEqual(differences(escaped, tui.facts), [], `web:\n${page.text}\n\nterminal:\n${tui.text}`)
    assert.isFalse(unsafe(tui.text), "nothing raw in the terminal's frame")
    assert.include(tui.text, escapeUntrusted("\u009b2J\u202eexe"), "the value drawn escaped")
  }, scaled(120_000))
})

describe("parity: the tail's ends, on the shop (#189, #331)", () => {
  const WAITING = /Waiting for the first event[\s\S]*connected|connected[\s\S]*Waiting for the first event/
  /** Both ends drawn: o-51000's add ends ok, o-50117's pay (its total "") ends interrupted, a defect. */
  const ENDS = /✓ ok[\s\S]*interrupted|interrupted[\s\S]*✓ ok/
  /** Both hosts on the tail at once; the calls made once both wait for the first event. */
  const both = async (plant?: string) => {
    const dir = mkdtempSync(join(tmpdir(), "shem-console-parity-"))
    try {
      const file = join(dir, "ready")
      const tui = terminalLater({ path: "/events", until: ENDS, on: shop, ready: { file, when: WAITING } })
      const page = await webPage([shopWeb.url, `${shopWeb.origin}/events`], ENDS, plant, {
        ready: WAITING,
        meanwhile: async () => {
          await until(() => existsSync(file), "the terminal's tail")
          await shop.post(`/order/${encodeURIComponent(orderKey("o-51000"))}/add`, { sku: "tea", qty: 1, price: "1.50" })
          await fetch(`${shop.url}/order/${encodeURIComponent(orderKey("o-50117"))}/pay`, { method: "POST", headers: { "content-type": "application/json", ...shop.headers }, body: "{}" })
        }
      })
      return { web: webFacts(page), tui: await tui, text: page.text }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  it("each row's end, by its actor: the same on both hosts", async () => {
    const { web: w, tui, text } = await both()
    assert.deepStrictEqual(differences(w, tui.facts), [], `web:\n${text}\n\nterminal:\n${tui.text}`)
    const ends = Object.values(w.rows).flat().flatMap((r) => r.statuses)
    assert.includeMembers(ends, ["ok", "interrupted"])
  }, scaled(120_000))

  it("a planted mismatch fails the rows and not the screen's sets: two rows' statuses swapped", async () => {
    const { web: w, tui } = await both(swapPlant("END", 2))
    assert.deepStrictEqual(screenDifferences(w, tui.facts), [], "the flat sets cannot see a swap")
    const rows = rowDifferences(w, tui.facts)
    assert.strictEqual(rows.length, 2, rows.join("\n"))
    assert.isTrue(rows.some((r) => /o-50117/.test(r)) && rows.some((r) => /o-51000/.test(r)), rows.join("\n"))
  }, scaled(120_000))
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
    }, scaled(120_000))
})

describe("parity: a cut key binds to one actor only (#189)", () => {
  // The list's KEY column is at most 40 wide (ACTOR_WANTS) at any width, so the terminal cuts a key at 39 characters
  // and an …: at 80 columns and at 140 alike. Two carts whose keys share their first 20 characters are told apart
  // before the cut, at both widths; two that share their first 53 are cut inside the shared part at every width, so
  // no width clears it, and parity must fail, naming both keys.
  const pair = (owner: (i: number) => string) => [1, 2].map((i) => `arg:${JSON.stringify({ owner: owner(i) })}`)
  // (long enough that the column cuts them: the near pair differs at its 21st character, the twins at their 54th)
  const NEAR = pair((i) => `pairs-${i}-and-then-the-same-long-tail-for-both`), TWINS = pair((i) => `parity-owner-with-a-long-shared-prefix-${i}`)
  let near: Dev, twins: Dev, nearWeb: WebConsole, twinsWeb: WebConsole
  beforeAll(async () => {
    ;[near, twins] = await Promise.all([startDev({ seed: { counters: 0, carts: 0 } }), startDev({ seed: { counters: 0, carts: 0 } })])
    for (const [d, keys] of [[near, NEAR], [twins, TWINS]] as const)
      for (const key of keys) await d.post(`/cart/${encodeURIComponent(key)}/put`, { sku: "tea", qty: 1 })
    ;[nearWeb, twinsWeb] = await Promise.all([startWebConsole(near), startWebConsole(twins)])
  }, scaled(180_000))
  afterAll(async () => { await nearWeb?.stop(); await twinsWeb?.stop(); await near?.stop(); await twins?.stop() }, scaled(30_000))

  assert.strictEqual(NEAR[0]!.slice(0, 20), NEAR[1]!.slice(0, 20))
  assert.notStrictEqual(NEAR[0]![20], NEAR[1]![20])
  assert.isAbove(NEAR[0]!.length, 40)
  assert.strictEqual(TWINS[0]!.slice(0, 53), TWINS[1]!.slice(0, 53))
  const DRAWN = /2 actors[\s\S]*connected|connected[\s\S]*2 actors/

  for (const width of [80, 140])
    it(`two keys sharing their first 20 characters: told apart at ${width} columns`, async () => {
      const tui = terminal({ path: "/", until: DRAWN, on: near, width })
      const w = webFacts(await webPage([nearWeb.url], DRAWN))
      assert.isTrue(Object.keys(tui.facts.rows).every((k) => k.endsWith("…")), `the terminal cuts both keys: ${Object.keys(tui.facts.rows)}`)
      assert.deepStrictEqual(differences(w, tui.facts), [])
    }, scaled(120_000))

  for (const width of [80, 140])
    it(`two keys sharing their first 53 characters: ambiguous at ${width} columns, both named`, async () => {
      const tui = terminal({ path: "/", until: DRAWN, on: twins, width })
      const w = webFacts(await webPage([twinsWeb.url], DRAWN))
      // (both rows are drawn with the same cut key, so the terminal's facts hold it once, with both rows under it)
      const shown = Object.keys(tui.facts.rows)
      assert.strictEqual(shown.length, 1, shown.join(", "))
      assert.strictEqual(tui.facts.rows[shown[0]!]!.length, 2)
      const rows = rowDifferences(w, tui.facts)
      assert.strictEqual(rows.length, 1, rows.join("\n"))
      assert.match(rows[0]!, /ambiguous, the cut key prefixes/)
      for (const k of TWINS) assert.include(rows[0]!, k)
    }, scaled(120_000))
})

describe("parity: the query language (#199)", () => {
  // (the harness's QueryBar, as #199's walk opens it on each host (test/system/core-query.ts), at each query of
  // QUERY_PAIR over the same fixture: the rows it matched, each by its actor's key, the error and the caret under its
  // token, the count, the one-page note and the placeholder, the same on both hosts)
  const ON_PAGE = /where: "/, WEB_ON_PAGE = /"where": "/
  const params = (q: string) => ({ types: dev.types.join(","), limit: String(QUERY_PAIR.limit), q })
  const both = async (q: string, plant?: string) => {
    const tui = terminal({ path: "/", until: ON_PAGE, harness: { name: "QueryBar", params: params(q) } })
    const query = Object.entries(params(q)).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join("")
    const text = await webText([`${harness.url}&logic=QueryBar${query}`], WEB_ON_PAGE, plant)
    const screen = JSON.parse(/\{[\s\S]*?\n\}/.exec(text)![0]) as Record<string, unknown>
    return { web: queryFacts(screen), tui: queryFacts(screenOfFrame(tui.text)), text, frame: tui.text }
  }
  /** A planted fault in the web's screen: each time it is drawn, `fix` rewrites its text (only when that changes it). */
  const screenPlant = (fix: string) => `
    new MutationObserver(() => {
      const pre = document.querySelector("[data-screen]"); if (pre === null) return
      const w = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n !== null; n = w.nextNode()) { const v = (${fix})(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v }
    }).observe(document, { subtree: true, childList: true, characterData: true })`

  it("a query that matches: the same rows, by their actors' keys, and the one-page note on both hosts", async () => {
    const { web: w, tui, text, frame } = await both(QUERY_PAIR.matches)
    assert.deepStrictEqual(queryDifferences(w, tui), [], `web:\n${text}\n\nterminal:\n${frame}`)
    assert.isAbove(Object.keys(w.rows).length, 0, text)
    for (const [key, row] of Object.entries(w.rows)) assert.match(`${key} ${row}`, /^create:\S+ counter turn [1-9]\d*$/)
    assert.strictEqual(w.where, copy.query.pageOnly(QUERY_PAIR.limit))
    assert.strictEqual(w.count, copy.query.count(Object.keys(w.rows).length))
    assert.isNull(w.error)
  }, scaled(120_000))

  it("a query that matches nothing: no rows and the same placeholder on both hosts", async () => {
    const { web: w, tui, text, frame } = await both(QUERY_PAIR.none)
    assert.deepStrictEqual(queryDifferences(w, tui), [], `web:\n${text}\n\nterminal:\n${frame}`)
    assert.deepStrictEqual(w.rows, {})
    assert.strictEqual(w.placeholder, copy.query.empty)
    assert.strictEqual(w.where, copy.query.pageOnly(QUERY_PAIR.limit))
  }, scaled(120_000))

  it("a malformed query: the same error, its caret under the same token, on both hosts", async () => {
    const { web: w, tui, text, frame } = await both(QUERY_PAIR.broken)
    assert.deepStrictEqual(queryDifferences(w, tui), [], `web:\n${text}\n\nterminal:\n${frame}`)
    assert.strictEqual(w.error?.line, copy.query.error.at(QUERY_PAIR.broken.length, copy.query.error.number("turn", "x")))
    assert.strictEqual(w.error?.caret, `${" ".repeat(QUERY_PAIR.broken.length - 1)}^`, "the caret under x")
    assert.strictEqual(w.count, copy.query.lastValid)
    assert.strictEqual(w.where, copy.query.pageOnly(QUERY_PAIR.limit))
  }, scaled(120_000))

  it("a planted mismatch fails: the web's caret moved off its token", async () => {
    const { web: w, tui } = await both(QUERY_PAIR.broken, screenPlant(`(t) => t.replace(/("caret": ")( +)\\^/, "$1^")`))
    const found = queryDifferences(w, tui)
    assert.strictEqual(found.length, 1, found.join("\n"))
    assert.match(found[0]!, /^error's token: web "\^", terminal " +\^"$/)
  }, scaled(120_000))

  it("a planted mismatch fails: a matched row's turn drawn differently on the web", async () => {
    const { web: w, tui } = await both(QUERY_PAIR.matches, screenPlant(`(t) => t.replace(/("rows": \\[\\n[^\\n]* )(\\d+)(")/, (_, a, n, b) => a + "999" + b)`))
    const found = queryDifferences(w, tui)
    assert.strictEqual(found.length, 1, found.join("\n"))
    assert.match(found[0]!, /^row create:\S+: web "counter turn 999", terminal "counter turn \d+"$/)
  }, scaled(120_000))
})
