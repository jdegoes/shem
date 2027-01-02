// The runner's factor for the browser tests' timeouts (ticket 591, decision 1209). On CI (`$SHEM_CONSOLE_CALIBRATE=1`,
// set in code/.github/workflows/console.yml), before the build, test/run.mjs times a fixed in-browser benchmark in
// each browser its tiers walk in: the median of RUNS runs, after one not counted, against the same benchmark's median
// on the reference machine (REFERENCE), gives a factor clamped to 1 to 8. The runner prints it, and gives it to that
// browser's tiers as `$SHEM_CONSOLE_FACTOR`, which test/system/web/bounds.ts's `scaled` multiplies every browser
// timeout by. Anywhere else (a local run, or no browser tier) the factor is 1, and no benchmark runs, so local
// bounds stay as written. test/unit/browser-timeouts.test.ts holds the factor on planted benchmark times.
import { chromium, firefox, webkit } from "playwright"

/** The benchmark's median on the reference runner, in ms, per browser: CI's Ubuntu x64 jobs (ubuntu-24.04), which
 *  pass with today's limits, so that runner's factor is 1 by definition and a slower one's is how much slower it
 *  is. Provisional until the first CI run prints that runner's medians (ticket 591's follow-up commit): these are
 *  the machine the bounds were set on (ticket 548), at background priority under the suite lock with its load
 *  average near 40, the median of five medians of five runs each (ticket 591's Log). */
export const REFERENCE = { chromium: 861, firefox: 1093, webkit: 488 }
export const RUNS = 5
export const MIN_FACTOR = 1, MAX_FACTOR = 8

/** One run of the benchmark: 60 round trips, each drawing a 200-row, 6-column table into the page and reading its
 *  layout, as a walk's steps do (a call into the page, the DOM redrawn, a read of what it drew). */
const once = async (page) => {
  const started = performance.now()
  for (let i = 0; i < 60; i++) await page.evaluate((i) => {
    const main = document.querySelector("main")
    main.replaceChildren()
    const table = document.createElement("table")
    for (let r = 0; r < 200; r++) { const tr = table.insertRow(); for (let c = 0; c < 6; c++) tr.insertCell().textContent = `${i}:${r}:${c}` }
    main.append(table)
    return main.getBoundingClientRect().height + table.querySelectorAll("td").length
  }, i)
  return Math.round(performance.now() - started)
}

/** The benchmark's times, in ms: `runs` runs in `browser`, after one not counted (the browser's first page warms). */
export const benchmark = async (browser, runs = RUNS) => {
  const b = await ({ chromium, firefox, webkit })[browser].launch({ headless: true })
  try {
    const page = await b.newPage({ viewport: { width: 1280, height: 800 } })
    await page.setContent("<!doctype html><html><body><main></main></body></html>")
    await once(page)
    const times = []
    for (let i = 0; i < runs; i++) times.push(await once(page))
    return times
  } finally { await b.close() }
}

export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** The factor for a median against the reference's: their ratio, to two places, clamped to 1 to 8. */
export const factorOf = (med, reference) => Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, Math.round((med / reference) * 100) / 100))

/** The factor for `browser`'s tiers, with the line the runner prints: 1, with no benchmark, unless
 *  `$SHEM_CONSOLE_CALIBRATE` is 1; then the benchmark's (`time`, the real one unless a test plants one). */
export const calibrate = async (browser, { env = process.env, time = benchmark } = {}) => {
  if (env.SHEM_CONSOLE_CALIBRATE !== "1")
    return { browser, factor: 1, line: `factor 1 for ${browser}: not calibrated ($SHEM_CONSOLE_CALIBRATE is not 1), so every browser timeout is as written` }
  const reference = REFERENCE[browser]
  if (!(reference > 0)) throw new Error(`no reference time for ${browser} (test/calibrate.mjs's REFERENCE)`)
  const times = await time(browser, RUNS), med = median(times), factor = factorOf(med, reference)
  return {
    browser, factor, times, median: med, reference,
    line: `factor ${factor} for ${browser}: the benchmark's median ${med} ms (${times.join(", ")} ms) against the reference's ${reference} ms, clamped to ${MIN_FACTOR} to ${MAX_FACTOR}`
  }
}

/** The environment a browser tier runs with, for its factor. */
export const envOf = (factor) => ({ SHEM_CONSOLE_FACTOR: String(factor) })
