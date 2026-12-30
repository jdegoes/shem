// Ticket 189, timing (npm run properties): the web console's live tail at 1 000 events a second holds the 50 ms frame
// budget. The real backend (src/web/server.ts) over a firehose standing in for Shem (test/fixture/firehose.ts), in
// headless Chromium; each run measures the browser's frames (requestAnimationFrame intervals) for 3 s once the
// stream is flowing; the median over five runs of each run's 95th-percentile frame is under 50 ms.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser } from "playwright"
import { launch } from "./walk.ts"
import { type Firehose, median, startFirehose } from "../../fixture/firehose.ts"
import { type Running, start } from "../../../src/web/server.ts"

const BUDGET_MS = 50, RUNS = 5
let hose: Firehose, web: Running, browser: Browser
beforeAll(async () => {
  hose = await startFirehose(1000)
  web = await start({ url: hose.url, types: ["counter", "cart"], headers: {}, port: 0 })
  browser = await launch("chromium") // (the budget is Chromium's frames: decision 922)
}, 60_000)
afterAll(async () => { await browser?.close(); await web?.close(); await hose?.close() }, 30_000)

describe("timing: the web tail at 1 000 events a second", () => {
  it(`the median of ${RUNS} runs' p95 frame is under ${BUDGET_MS} ms`, async () => {
    const p95s: Array<number> = [], maxes: Array<number> = [], rates: Array<number> = [], sentRates: Array<number> = []
    for (let run = 0; run < RUNS; run++) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      await page.goto(web.url.replace("/?secret=", "/events?secret="))
      await page.getByRole("grid", { name: "Events" }).waitFor({ timeout: 15_000 })
      await page.waitForTimeout(1000)
      const before = Number(await page.getByRole("grid", { name: "Events" }).getAttribute("aria-rowcount")), sentBefore = hose.sent(), t0 = Date.now()
      const frames = await page.evaluate(() => new Promise<Array<number>>((done) => {
        const gaps: Array<number> = []
        let last = performance.now()
        const end = last + 3000
        const tick = (now: number) => { gaps.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else done(gaps) }
        requestAnimationFrame(tick)
      }))
      const after = Number(await page.getByRole("grid", { name: "Events" }).getAttribute("aria-rowcount"))
      const sorted = [...frames].sort((a, b) => a - b)
      p95s.push(sorted[Math.floor(sorted.length * 0.95)]!)
      maxes.push(sorted[sorted.length - 1]!)
      rates.push((Math.min(after, 10_000) - before) / 3)
      sentRates.push((hose.sent() - sentBefore) / ((Date.now() - t0) / 1000))
      await page.close()
    }
    console.log(`[timing] web tail: p95 frame per run ${p95s.map((x) => x.toFixed(1)).join(", ")} ms (median ${median(p95s).toFixed(1)}); longest ${maxes.map((x) => x.toFixed(1)).join(", ")} ms; rows added ${rates.map((x) => x.toFixed(0)).join(", ")} a second, of ${sentRates.map((x) => x.toFixed(0)).join(", ")} sent`)
    assert.isAbove(median(rates), 500, "the tail took in the stream (rows a second)")
    assert.isBelow(median(p95s), BUDGET_MS)
  }, 120_000)
})
