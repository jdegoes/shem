// Ticket 189, timing (npm run properties): the web console's live tail at 1 000 events a second holds the 50 ms frame
// budget. The real backend (src/web/server.ts) over a firehose standing in for Shem (test/fixture/firehose.ts), in
// headless Chromium; each run watches 3 s of frames once the stream is flowing. The budget is on the frames' work
// (decision 936): each frame's long-animation-frame entry, the time from its first task to the end of its rendering
// (Chromium reports one for each frame of 50 ms or more, so a frame with none did less); the median over five runs of
// each run's 95th-percentile frame work is under 50 ms. The requestAnimationFrame intervals, the budget's measure
// before (decision 922), are recorded beside it, with a blank page's as the browser's own cadence, but not asserted:
// on CI's macos-15 VM they were 100 to 133 ms, whole multiples of 16.7 ms, a cadence this Mac's Chromium never shows
// even with its CPU slowed 16 times (ticket 397).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser } from "playwright"
import { launch } from "./walk.ts"
import { type Firehose, median, startFirehose } from "../../fixture/firehose.ts"
import { type Running, start } from "../../../src/web/server.ts"

const BUDGET_MS = 50, RUNS = 5

/** In the page: `ms` of frames, each frame's interval (requestAnimationFrame) and the work of each long one
 *  (long-animation-frame entries' durations). `globalThis.burn`, when set, burns that many ms in each frame. */
const watch = (ms: number) => new Promise<{ gaps: Array<number>; work: Array<number> }>((done) => {
  const gaps: Array<number> = [], work: Array<number> = []
  const observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) work.push(e.duration) })
  observer.observe({ type: "long-animation-frame" })
  let last = performance.now()
  const end = last + ms
  const tick = (now: number) => {
    const burn = (globalThis as { burn?: number }).burn ?? 0
    for (const t = performance.now(); performance.now() - t < burn;) { /* (burning) */ }
    gaps.push(now - last)
    last = now
    if (now < end) requestAnimationFrame(tick)
    else setTimeout(() => { observer.disconnect(); done({ gaps, work }) }, 100)
  }
  requestAnimationFrame(tick)
})

/** The 95th percentile of `frames` frames, of which `long` are listed: the rest did under 50 ms of work (no
 *  long-animation-frame entry) and count as 0. Over intervals, every frame is listed. */
const p95 = (long: ReadonlyArray<number>, frames: number) => {
  const all = [...long, ...Array.from({ length: Math.max(0, frames - long.length) }, () => 0)].sort((a, b) => a - b)
  return all[Math.floor(all.length * 0.95)] ?? 0
}
let hose: Firehose, web: Running, browser: Browser
beforeAll(async () => {
  hose = await startFirehose(1000)
  web = await start({ url: hose.url, types: ["counter", "cart"], headers: {}, port: 0 })
  browser = await launch("chromium") // (the budget is Chromium's frames: decisions 922 and 936)
}, 60_000)
afterAll(async () => { await browser?.close(); await web?.close(); await hose?.close() }, 30_000)

describe("timing: the web tail at 1 000 events a second", () => {
  it(`the median of ${RUNS} runs' p95 frame is under ${BUDGET_MS} ms`, async () => {
    const works: Array<number> = [], longs: Array<number> = [], p95s: Array<number> = [], maxes: Array<number> = [], rates: Array<number> = [], sentRates: Array<number> = []
    // (the browser's own cadence: a blank page's frames, and the measure proven to see work, 80 ms burnt a frame)
    const blank = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    assert.include(await blank.evaluate(() => PerformanceObserver.supportedEntryTypes), "long-animation-frame", "Chromium reports long animation frames")
    const idle = await blank.evaluate(watch, 1000)
    await blank.evaluate(() => { (globalThis as { burn?: number }).burn = 80 })
    const burnt = await blank.evaluate(watch, 1000)
    await blank.close()
    assert.isAtLeast(p95(burnt.work, burnt.gaps.length), 50, "the work measure sees a frame that burns 80 ms")
    for (let run = 0; run < RUNS; run++) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      await page.goto(web.url.replace("/?secret=", "/events?secret="))
      await page.getByRole("grid", { name: "Events" }).waitFor({ timeout: 15_000 })
      await page.waitForTimeout(1000)
      const before = Number(await page.getByRole("grid", { name: "Events" }).getAttribute("aria-rowcount")), sentBefore = hose.sent(), t0 = Date.now()
      const { gaps, work } = await page.evaluate(watch, 3000)
      const after = Number(await page.getByRole("grid", { name: "Events" }).getAttribute("aria-rowcount"))
      works.push(p95(work, gaps.length))
      longs.push(work.length)
      p95s.push(p95(gaps, gaps.length))
      maxes.push(Math.max(...gaps))
      rates.push((Math.min(after, 10_000) - before) / 3)
      sentRates.push((hose.sent() - sentBefore) / ((Date.now() - t0) / 1000))
      await page.close()
    }
    const ms = (xs: ReadonlyArray<number>) => xs.map((x) => x.toFixed(1)).join(", ")
    // (a frame work of 0 is one with no long-animation-frame entry: under 50 ms)
    console.log(`[timing] web tail: p95 frame work per run ${ms(works)} ms (median ${median(works).toFixed(1)}; 0 is under 50), long frames ${longs.join(", ")}; ` +
      `p95 frame interval per run ${ms(p95s)} ms (median ${median(p95s).toFixed(1)}), longest ${ms(maxes)} ms; a blank page's p95 interval ${p95(idle.gaps, idle.gaps.length).toFixed(1)} ms; ` +
      `rows added ${rates.map((x) => x.toFixed(0)).join(", ")} a second, of ${sentRates.map((x) => x.toFixed(0)).join(", ")} sent`)
    assert.isAbove(median(rates), 500, "the tail took in the stream (rows a second)")
    assert.isBelow(median(works), BUDGET_MS)
  }, 120_000)
})
