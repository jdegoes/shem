// Ticket 189, timing (npm run properties): the web console's live tail at 1 000 events a second holds the 50 ms frame
// budget. The real backend (src/web/server.ts) over a firehose standing in for Shem (test/fixture/firehose.ts), in
// headless Chromium; each run watches 3 s of frames once the stream is flowing. The budget is on the work the page
// controls (decision 937, amending 936): for each long animation frame (Chromium reports one for each frame of 50 ms
// or more, so a frame with none did less), its scripts before rendering plus its rendering (requestAnimationFrame
// callbacks, style, layout, paint); the median over five runs of each run's 95th-percentile frame work is under
// 50 ms, and so is the main thread's time a frame (Chromium's TaskDuration over the frames drawn). A long frame's
// whole duration and the requestAnimationFrame intervals are logged, not asserted, beside a blank page's interval,
// the machine's own frame floor: on CI's macOS VMs long frames lasted about 96 ms with about 3 ms of the page's work
// in them, the main thread idle, and a blank page drew at 33 to 100 ms (ticket 399). Each run's line also counts
// the tail's row nodes and drawn updates a second, asserted on any machine: the rows stay within the viewport's
// (plus two), and the updates within one a batch.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Browser } from "playwright"
import { launch, scaled } from "./walk.ts"
import { type Firehose, median, startFirehose } from "../../fixture/firehose.ts"
import { type Running, start } from "../../../src/web/server.ts"
import { BATCH_MS } from "../../../src/core/event-tail.ts"

const BUDGET_MS = 50, RUNS = 5

/** One long animation frame, attributed: its duration, the part that blocked input, its scripts' time (and the top
 *  three by duration), and its rendering (rAF callbacks, style, layout, paint) and style-and-layout parts. */
interface Long {
  readonly duration: number; readonly blocking: number; readonly scripts: number; readonly render: number; readonly styleLayout: number
  /** The page's own work in the frame: its scripts before rendering began, and the rendering (decision 937). */
  readonly work: number
  readonly top: ReadonlyArray<string>
}

/** In the page: `ms` of frames. Each frame's interval (requestAnimationFrame), each long one attributed
 *  (long-animation-frame entries), the most tail rows in the DOM at once, and how many times the tail's row count
 *  changed (a model update drawn). `globalThis.burn`, when set, burns that many ms in each frame. */
const watch = (ms: number) => new Promise<{ gaps: Array<number>; longs: Array<Long>; rowNodes: number; rowPx: number; updates: number }>((done) => {
  const gaps: Array<number> = [], longs: Array<Long> = []
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries() as Array<PerformanceEntry & { blockingDuration: number; renderStart: number; styleAndLayoutStart: number; scripts: ReadonlyArray<{ startTime: number; duration: number; invokerType: string; invoker: string; sourceFunctionName: string }> }>) {
      const end = e.startTime + e.duration, render = e.renderStart > 0 ? end - e.renderStart : 0
      // (scripts that ran inside the rendering, requestAnimationFrame callbacks, are already in it)
      const before = e.scripts.filter((x) => e.renderStart <= 0 || x.startTime < e.renderStart).reduce((t, x) => t + x.duration, 0)
      longs.push({
        work: before + render,
        duration: e.duration, blocking: e.blockingDuration, scripts: e.scripts.reduce((t, x) => t + x.duration, 0),
        render, styleLayout: e.styleAndLayoutStart > 0 ? end - e.styleAndLayoutStart : 0,
        top: [...e.scripts].sort((x, y) => y.duration - x.duration).slice(0, 3).map((x) => `${x.invokerType} ${x.invoker} ${x.sourceFunctionName} ${x.duration.toFixed(0)}`)
      })
    }
  })
  observer.observe({ type: "long-animation-frame" })
  // (the tail's grid: the list's stays in the page, hidden, under the tail)
  const grid = document.querySelector('[role="grid"][aria-label="Events"]')
  let updates = 0, rowNodes = 0
  // (a drawn update: one observer callback per task that changed the grid)
  const mutations = new MutationObserver(() => { updates++ })
  if (grid !== null) mutations.observe(grid, { attributes: true, childList: true, characterData: true, subtree: true })
  let last = performance.now()
  const end = last + ms
  const tick = (now: number) => {
    const burn = (globalThis as { burn?: number }).burn ?? 0
    for (const t = performance.now(); performance.now() - t < burn;) { /* (burning) */ }
    gaps.push(now - last)
    last = now
    rowNodes = Math.max(rowNodes, grid?.querySelectorAll("tbody tr").length ?? 0)
    if (now < end) requestAnimationFrame(tick)
    else setTimeout(() => {
      observer.disconnect(); mutations.disconnect()
      done({ gaps, longs, rowNodes, rowPx: (grid?.querySelector("tbody tr") as HTMLElement | null)?.getBoundingClientRect().height ?? 0, updates })
    }, 100)
  }
  requestAnimationFrame(tick)
})

/** The 95th percentile of `frames` frames, of which `long` are listed: the rest did under 50 ms of work (no
 *  long-animation-frame entry) and count as 0. Over intervals, every frame is listed. */
const p95 = (long: ReadonlyArray<number>, frames: number) => {
  const all = [...long, ...Array.from({ length: Math.max(0, frames - long.length) }, () => 0)].sort((a, b) => a - b)
  return all[Math.floor(all.length * 0.95)] ?? 0
}
/** The scripts that took the most time over `long`, summed by invoker, the top five. */
const topScripts = (long: ReadonlyArray<Long>) => {
  const by = new Map<string, number>()
  for (const l of long) for (const t of l.top) { const i = t.lastIndexOf(" "); by.set(t.slice(0, i), (by.get(t.slice(0, i)) ?? 0) + Number(t.slice(i + 1))) }
  return [...by].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`)
}
let hose: Firehose, web: Running, browser: Browser
beforeAll(async () => {
  hose = await startFirehose(1000)
  web = await start({ url: hose.url, types: ["counter", "cart"], headers: {}, port: 0 })
  browser = await launch("chromium") // (the budget is Chromium's frames: decisions 922 and 936)
}, scaled(60_000))
afterAll(async () => { await browser?.close(); await web?.close(); await hose?.close() }, scaled(30_000))

describe("timing: the web tail at 1 000 events a second", () => {
  it(`the median of ${RUNS} runs' p95 frame is under ${BUDGET_MS} ms`, async () => {
    const rowNodesMax: Array<number> = [], viewportRowsAll: Array<number> = [], updateRates: Array<number> = [], frameRates: Array<number> = []
    const durations: Array<number> = [], busyPerFrame: Array<number> = []
    const works: Array<number> = [], longs: Array<number> = [], p95s: Array<number> = [], maxes: Array<number> = [], rates: Array<number> = [], sentRates: Array<number> = []
    // (the browser's own cadence: a blank page's frames, and the measure proven to see work, 80 ms burnt a frame)
    const blank = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    assert.include(await blank.evaluate(() => PerformanceObserver.supportedEntryTypes), "long-animation-frame", "Chromium reports long animation frames")
    const idle = await blank.evaluate(watch, 1000)
    await blank.evaluate(() => { (globalThis as { burn?: number }).burn = 80 })
    const burnt = await blank.evaluate(watch, 1000)
    await blank.close()
    assert.isAtLeast(p95(burnt.longs.map((l) => l.work), burnt.gaps.length), 50, "the work measure sees a frame that burns 80 ms")
    for (let run = 0; run < RUNS; run++) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      await page.goto(web.url.replace("/?secret=", "/events?secret="))
      await page.getByRole("grid", { name: "Events" }).waitFor({ timeout: scaled(15_000) })
      await page.waitForTimeout(1000)
      // (the wires taken in: the grid's data-received, as its rows stop at the Events screen's cap, ticket 221)
      const before = Number(await page.getByRole("grid", { name: "Events" }).getAttribute("data-received")), sentBefore = hose.sent(), t0 = Date.now()
      // (the main thread's time in the window, by kind, from Chromium's own counters)
      const cdp = await page.context().newCDPSession(page)
      await cdp.send("Performance.enable")
      const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
      const m0 = await metrics()
      const { gaps, longs: long, rowNodes, rowPx, updates } = await page.evaluate(watch, 3000)
      const m1 = await metrics()
      const after = Number(await page.getByRole("grid", { name: "Events" }).getAttribute("data-received"))
      const work = long.map((l) => l.work), duration = long.map((l) => l.duration)
      works.push(p95(work, gaps.length)); durations.push(p95(duration, gaps.length))
      longs.push(work.length)
      const spent = (k: string) => (((m1[k] ?? 0) - (m0[k] ?? 0)) * 1000).toFixed(0)
      const med = (xs: ReadonlyArray<number>) => xs.length === 0 ? "-" : median(xs).toFixed(1)
      const viewportRows = rowPx > 0 ? Math.ceil(800 / rowPx) : 0
      console.log(`[timing] web tail run ${run + 1}: ${gaps.length} frames, ${long.length} long; long frames' median work ${med(work)}, duration ${med(duration)}, blocking ${med(long.map((l) => l.blocking))}, ` +
        `scripts ${med(long.map((l) => l.scripts))}, rendering ${med(long.map((l) => l.render))}, style and layout ${med(long.map((l) => l.styleLayout))} ms; ` +
        `main thread over 3 s: tasks ${spent("TaskDuration")}, script ${spent("ScriptDuration")}, layout ${spent("LayoutDuration")}, style ${spent("RecalcStyleDuration")} ms; ` +
        `row nodes at most ${rowNodes} (viewport ${viewportRows} rows of ${rowPx} px); ${(updates / 3).toFixed(1)} updates a second; top scripts ${JSON.stringify(topScripts(long))}`)
      const busy = ((m1.TaskDuration ?? 0) - (m0.TaskDuration ?? 0)) * 1000
      busyPerFrame.push(busy / Math.max(1, gaps.length))
      rowNodesMax.push(rowNodes); viewportRowsAll.push(viewportRows); updateRates.push(updates / 3); frameRates.push(gaps.length / 3)
      await cdp.detach()
      p95s.push(p95(gaps, gaps.length))
      maxes.push(Math.max(...gaps))
      rates.push((Math.min(after, 10_000) - before) / 3)
      sentRates.push((hose.sent() - sentBefore) / ((Date.now() - t0) / 1000))
      await page.close()
    }
    const ms = (xs: ReadonlyArray<number>) => xs.map((x) => x.toFixed(1)).join(", ")
    // (a frame work of 0 is one with no long-animation-frame entry: under 50 ms)
    console.log(`[timing] web tail: p95 frame work per run ${ms(works)} ms (median ${median(works).toFixed(1)}; 0 is under 50), long frames ${longs.join(", ")}; ` +
      `main thread busy per frame ${ms(busyPerFrame)} ms; p95 long-frame duration per run ${ms(durations)} ms (median ${median(durations).toFixed(1)}); ` +
      `p95 frame interval per run ${ms(p95s)} ms (median ${median(p95s).toFixed(1)}), longest ${ms(maxes)} ms; a blank page's p95 interval ${p95(idle.gaps, idle.gaps.length).toFixed(1)} ms; ` +
      `rows added ${rates.map((x) => x.toFixed(0)).join(", ")} a second, of ${sentRates.map((x) => x.toFixed(0)).join(", ")} sent`)
    assert.isAbove(median(rates), 500, "the tail took in the stream (rows a second)")
    // (the tail stays virtualised and coalesced on any machine: no more row nodes than the viewport shows, plus two,
    // and no more model updates a second than one a batch, BATCH_MS apart)
    for (const [i, n] of rowNodesMax.entries()) assert.isAtMost(n, viewportRowsAll[i]! + 2, `run ${i + 1}: row nodes beyond the viewport's`)
    // (one model update a batch, BATCH_MS apart, is the coalescing the tail promises; the display's frame rate is
    // no bound: the batches keep their own clock, so where a VM draws 16 to 18 frames a second, 18 to 19 updates a
    // second is still one a batch, and the frames drawn are logged beside it (CI runs 52873521398 and 52876664670))
    for (const [i, u] of updateRates.entries()) assert.isAtMost(u, (1000 / BATCH_MS) * 1.1, `run ${i + 1}: model updates a second, beside ${frameRates[i]!.toFixed(1)} frames drawn`)
    assert.isBelow(median(works), BUDGET_MS, "the page's own work in a frame")
    assert.isBelow(median(busyPerFrame), BUDGET_MS, "the main thread's time a frame")
  }, scaled(120_000))
})
