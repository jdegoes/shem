// Ticket 221, system: the Events screen of the real `shem console --web` in a real browser (Playwright; Chromium
// under npm test, Firefox and WebKit under npm run properties), keyboard only, each step judged by the walk helper
// (walk.ts: no page error, no dead control, no history added by Esc, axe on each page). One console over #331's
// gated `shem dev`, with more connections named in `$SHEM_CONSOLE_CONNECTIONS`: a firehose at 500 wires a second
// (test/fixture/firehose.ts), where the tail reaches its cap, pauses on `p` and resumes, and takes a filter on `/`;
// and Golem's form of the app behind #331's capability stub, where the screen shows the unsupported state. Under
// npm run properties (its "web on Cluster" tier, `SHEM_CONSOLE_CLUSTER=1`), a connection to a throwaway Cluster
// server that shem-cluster's harness starts (test/fixture/cluster.ts): no stream, so the screen polls `inspect` and
// a turn the test makes shows as a polled change.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { copy } from "../../../src/core/copy.ts"
import { startStub, type Stub, tableOf } from "../../fixture/capability-stub.ts"
import { type ClusterApp, startCluster } from "../../fixture/cluster.ts"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Firehose, startFirehose } from "../../fixture/firehose.ts"
import { hookMs } from "../../fixture/providers.ts"
import { startDev, type Dev } from "../../fixture/shem-dev.ts"
import { scaled, startWalk, type Walk } from "./walk.ts"

const CLUSTER = process.env.SHEM_CONSOLE_CLUSTER === "1"
let dev: Dev, hose: Firehose, golem: Stub, cluster: ClusterApp | undefined, web: WebConsole
beforeAll(async () => {
  ;[dev, hose] = await Promise.all([startDev({ gated: true }), startFirehose(500)])
  golem = await startStub(tableOf("shem-golem"), dev.url, dev.headers)
  if (CLUSTER) cluster = await startCluster(3)
  const types = ["counter", "cart"]
  web = await startWebConsole(dev, {
    env: {
      SHEM_CONSOLE_CONNECTIONS: JSON.stringify([
        { name: "hose", url: hose.url, types, provider: "sqlite" },
        { name: "golem", url: golem.url, types, provider: "golem" },
        ...(cluster === undefined ? [] : [{ name: "cluster", url: cluster.url, types: cluster.types, provider: "effect-cluster", headers: cluster.headers }])
      ])
    }
  })
}, CLUSTER ? hookMs(180_000) : 180_000)
afterAll(async () => { await web?.stop(); await cluster?.stop(); await golem?.close(); await hose?.close(); await dev?.stop() }, scaled(60_000))

const servers = () => ({ dev, web, stop: async () => {} })
const screen = (walk: Walk) => walk.page.locator('main section[aria-label="Events"]')
const grid = (walk: Walk) => screen(walk).getByRole("grid", { name: "Events" })
const countText = (walk: Walk) => screen(walk).locator(".bar .count").textContent()
const firstRow = (walk: Walk) => grid(walk).locator("tbody tr").first().getAttribute("data-row")
const settle = (walk: Walk, ms = 150) => walk.page.evaluate((ms) => new Promise((go) => requestAnimationFrame(() => setTimeout(go, ms))), ms)
const open = async (walk: Walk, connection: string) => {
  await walk.page.goto(`${web.origin}/events?connection=${connection}`)
  await screen(walk).waitFor()
}

describe("the Events screen, keyboard only", () => {
  it("the tail at its cap, the rate, pause and resume, and a filter", async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await open(walk, "hose")
      // (the cap: 1 000 kept, of more than 1 000 in the last minute, at 500 a second)
      await walk.page.waitForFunction(() => /^showing 1 000 of [\d ]+ in the last minute \(cap\)$/.test(document.querySelector('main section[aria-label="Events"] .bar .count')?.textContent ?? ""), null, { timeout: scaled(30_000) })
      assert.strictEqual(await grid(walk).getAttribute("aria-rowcount"), "1000")
      const inWindow = Number(/of ([\d ]+) in/.exec((await countText(walk))!)![1]!.replace(/ /g, ""))
      assert.isAbove(inWindow, 1000)
      const live = (await screen(walk).locator(".evlive [role=status]").textContent())!
      const rate = Number(/· ([\d ]+) wires\/s$/.exec(live)?.[1]?.replace(/ /g, "") ?? NaN)
      assert.isAbove(rate, 100, live)
      assert.isAtMost(rate, 700, live)
      assert.isAtMost(await grid(walk).locator("tbody tr").count(), 120, "only the viewport's rows mounted")
      await walk.axe("Events at its cap")
      // pause: p holds the rows; what arrives is counted
      await walk.press("p")
      assert.include(await screen(walk).locator(".evlive [role=status]").textContent(), copy.live.paused)
      const top = await firstRow(walk)
      await settle(walk, 600)
      assert.strictEqual(await firstRow(walk), top, "the rows do not move while paused")
      assert.match((await screen(walk).locator(".bar .banner").textContent())!, /^[\d ]+ new since$/)
      assert.strictEqual(await screen(walk).getByRole("button", { name: /Resume/ }).count(), 1)
      // resume: p again releases them, newest first
      await walk.press("p")
      await walk.page.waitForFunction((top) => document.querySelector('main section[aria-label="Events"] [role="grid"] tbody tr')?.getAttribute("data-row") !== top, top)
      assert.strictEqual(await screen(walk).locator(".bar .banner").count(), 0)
      assert.include(await screen(walk).locator(".evlive [role=status]").textContent(), copy.live.live)
      // a filter: `/` focuses it, typed, Enter gives the keys back (as the Actors list's query); only ends are shown
      await walk.press("/")
      assert.strictEqual(await walk.page.evaluate(() => document.activeElement?.getAttribute("aria-label")), copy.web.events.filter)
      await walk.page.keyboard.type("wire:end")
      await walk.press("Enter")
      await settle(walk)
      assert.notStrictEqual(await walk.page.evaluate(() => document.activeElement?.getAttribute("aria-label")), copy.web.events.filter, "the keys given back")
      const wires = await grid(walk).locator("tbody tr td:nth-child(3)").allTextContents()
      assert.isAbove(wires.length, 0)
      assert.deepStrictEqual([...new Set(wires)], ["end"])
      assert.match((await screen(walk).locator(".qbar .count").textContent())!, /^[\d ]+ match$/)
    } finally { await walk.close() }
  }, scaled(120_000))

  it("Golem: the unsupported state, never an empty table", async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await open(walk, "golem")
      const region = screen(walk).getByRole("region", { name: copy.events.unsupported.golem.title })
      await region.waitFor({ timeout: scaled(30_000) })
      assert.include(await region.textContent(), copy.events.unsupported.golem.text)
      assert.strictEqual(await grid(walk).count(), 0, "no table")
      assert.strictEqual(await screen(walk).getByText(copy.tail.waiting).count(), 0, "no waiting line")
      await walk.axe("Events on Golem")
      await walk.press("p")
      assert.strictEqual(await region.count(), 1, "p changes nothing there")
    } finally { await walk.close() }
  }, scaled(120_000))
})

describe.runIf(CLUSTER)("the Events screen on a Cluster server (shem-cluster's harness)", () => {
  it("no stream: it polls inspect, and a turn made shows as a polled change", async () => {
    const walk = await startWalk({ servers: servers() })
    try {
      await open(walk, "cluster")
      const note = screen(walk).getByRole("note")
      await note.waitFor({ timeout: scaled(30_000) })
      assert.match((await note.textContent())!, /^Events are not served by Cluster Cluster has no event stream: the console reads changes by polling inspect of 3 actors, every 5 s\.$/)
      const key = cluster!.keys[0]!
      // (a call each second until a poll shows it: the first poll is the baseline, the next one sees the change)
      for (let i = 0; ; i++) {
        if (i === 30) assert.fail("no polled change after 30 calls")
        const r = await fetch(`${cluster!.url}/counter/${encodeURIComponent(key)}/add`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ by: 1 }) })
        assert.strictEqual(r.status, 200, await r.text())
        await settle(walk, 1000)
        const rows = await grid(walk).locator("tbody tr").allTextContents().catch(() => [] as Array<string>)
        if (rows.some((t) => t.includes(`counter ${key}`) && t.includes("polled") && /turn \d+ → \d+/.test(t))) break
      }
      await walk.axe("Events on Cluster")
    } finally { await walk.close() }
  }, scaled(180_000))
})
