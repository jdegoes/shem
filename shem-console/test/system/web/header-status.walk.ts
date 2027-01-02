// Ticket 560, system: no connection status pushes the header past the window. In CI run 53210128615 (Intel, Firefox)
// the chip read "✗ lost: the events stream was lost: TypeError: terminated", and at 800px the header's avatar ran to
// 820px. Here a capability stub loses the events stream two ways, each a real loss Node's fetch reports:
// - `garbled`: the stream's request gets no HTTP at all, so it is never answered and the chip says lost at once,
//   that the server did not answer, with Node's HTTPParserError (about 140 characters);
// - `cut`: the stream opens and its socket is closed (CI's own "TypeError: terminated"); since ticket 559 it is
//   asked again, so the chip reads `◌ reconnecting`, then `● connected · not shown HH:MM:SS–HH:MM:SS UTC` when it is
//   heard again, in turn.
// At 800 and 760px, with the header folded behind ⋯, each chip is measured in one snapshot taken while it shows (so
// it cannot change between a wait and a read): the header's furthest right edge and the page's width within the
// window, the chip's mark and word whole and inside it, and its title (the whole status; for the gap, the sentence
// saying what `not shown` means). Then nothing anywhere runs past the viewport (`overflowOf`).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { Screen } from "../../../src/core/screen.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { overflowOf, scaled, type Servers, startServers, startWalk } from "./walk.ts"

const EVENTS = "^/\\?events(&.*)?$"
const LOSSES = ["garbled", "cut"] as const
let servers: Servers
const stubs: Partial<Record<(typeof LOSSES)[number], Stub>> = {}
let web: WebConsole, played: Servers
beforeAll(async () => {
  servers = await startServers()
  const base = tableOf("shem-sqlite")
  for (const loss of LOSSES) {
    stubs[loss] = await startStub({ ...base, id: `shem-sqlite-${loss}`, routes: [{ name: "events", method: "GET", match: EVENTS, answer: loss }, ...base.routes] },
      servers.dev.url, servers.dev.headers)
  }
  web = await startWebConsole(servers.dev, {
    env: { SHEM_CONSOLE_CONNECTIONS: JSON.stringify(LOSSES.map((loss) => ({ name: loss, url: stubs[loss]!.url, types: ["counter", "cart"], provider: "sqlite" }))) }
  })
  played = { dev: servers.dev, web, stop: async () => { await web.stop() } }
}, scaled(180_000))
afterAll(async () => { await web?.stop(); for (const s of Object.values(stubs)) await s?.close(); await servers?.stop() }, scaled(60_000))

const C = copy.connection
/** Each chip: the loss that shows it, the text it starts with, and its word. */
const CHIPS = [
  { name: "lost", loss: "garbled", starts: `${C.lost}: `, word: C.lost },
  { name: "reconnecting", loss: "cut", starts: C.reconnecting, word: C.reconnecting },
  { name: "the gap", loss: "cut", starts: `${C.connected} · `, word: C.connected }
] as const

/** The chip, measured in one synchronous read, once it starts with `starts`; null until then. */
const measure = (starts: string) => {
  const chip = document.querySelector("header .connection")
  const text = chip?.textContent?.trim() ?? ""
  if (chip === null || !text.startsWith(starts)) return null
  const word = chip.querySelector('[data-part="word"]')
  let right = 0
  for (const n of document.querySelectorAll("header.topbar *")) { const r = n.getBoundingClientRect(); if (r.width > 0) right = Math.max(right, r.right) }
  return {
    text, title: chip.getAttribute("title"), word: word?.textContent?.trim() ?? null,
    whole: word !== null && word.scrollWidth <= word.clientWidth + 0.5,
    wordRight: word?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY, chipRight: chip.getBoundingClientRect().right,
    headerRight: right, scrollWidth: document.documentElement.scrollWidth
  }
}

describe("the header with a long connection status", () => {
  for (const chip of CHIPS) for (const width of [800, 760]) it(`at ${width}px, ${chip.name} (${chip.loss}): the header within the window, the chip's mark and word whole, its title`, async () => {
    const walk = await startWalk({ servers: played })
    try {
      await walk.page.setViewportSize({ width, height: 800 })
      await walk.page.goto(`${web.origin}${linkOf({ connection: chip.loss, screen: Screen.Actors({}) })}`)
      await walk.page.locator(".frame.narrow").waitFor({ timeout: scaled(20_000) })
      const handle = await walk.page.waitForFunction(measure, chip.starts, { timeout: scaled(60_000) })
        .catch(async (e) => {
          const seen = stubs[chip.loss]!.requests.map((r) => `${r.route} ${r.method} ${r.path}${r.probe ? " (probe)" : ""}`)
          throw new Error(`${String(e)}; the chip read: ${await walk.page.locator("header .connection").textContent()}; the stub saw: ${seen.join(", ")}`)
        })
      const m = (await handle.jsonValue())!
      assert.isAtMost(m.headerRight, width + 0.5, `the header's furthest right at ${width}px, reading "${m.text}"`)
      assert.isAtMost(m.scrollWidth, width, `the page's width at ${width}px, reading "${m.text}"`)
      assert.strictEqual(m.word, chip.word)
      assert.isTrue(m.whole, "the word is not cut")
      assert.isTrue(m.wordRight <= m.chipRight + 0.5 && m.wordRight <= width, "the word is inside the chip and the window")
      if (chip.name === "lost") {
        assert.isAtLeast(m.text.length, 120, `a long status: ${m.text}`)
        assert.strictEqual(m.title, m.text, "the whole status, in the chip's title")
      } else if (chip.name === "reconnecting") {
        assert.strictEqual(m.title, m.text)
      } else {
        const [, from, to] = /(\d\d:\d\d:\d\d)–(\d\d:\d\d:\d\d)/.exec(m.text) ?? []
        assert.isDefined(from, `the gap's times: ${m.text}`)
        assert.strictEqual(m.text, `${C.connected} · ${C.gap(from!, to!)}`)
        assert.strictEqual(m.title, copy.connection.gapSaid(from!, to!), "the gap's sentence, in the chip's title")
      }
      // (and whatever the chip reads by now, nothing anywhere runs past the viewport)
      const over = await overflowOf(walk.page)
      assert.isAtMost(over.scrollWidth, width, `the page's width at ${width}px; the furthest right: ${over.widest}`)
      assert.strictEqual(over.widest, "none past the viewport")
    } finally { await walk.close() }
  }, scaled(120_000))
})
