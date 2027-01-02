// The web walk helper (ticket 332): starts #331's fixture, starts the real `shem console --web` against it, opens the
// printed URL in a browser (Chromium under npm test; Firefox or WebKit when `$SHEM_CONSOLE_BROWSER` names one, under
// npm run properties), and drives it by keys. After every step it applies the mock walk's assertions (walk-judge.ts):
// no page error, no dead control, no dialog parameter left in the URL, no history entry added by Esc or `-`, no
// write from a single-letter key; and axe on each page it reaches (no serious or critical violation).
//
// A dead control is a visible control whose activation changes nothing: no change to the page, no navigation, no
// request. The probe clicks each control not yet proven live in a second page of the same session, opened at the
// walk's address, so the walk's own page is never disturbed.
import AxeBuilder from "@axe-core/playwright"
import { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { type Browser, type BrowserContext, chromium, firefox, type Page, webkit } from "playwright"
import { expect, onTestFailed, onTestFinished } from "vitest"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Dev, type StartOptions, startDev } from "../../fixture/shem-dev.ts"
import { judge, type PageState, isLeavingError } from "./walk-judge.ts"

export type BrowserName = "chromium" | "firefox" | "webkit"
export const browserName = (): BrowserName => (process.env.SHEM_CONSOLE_BROWSER as BrowserName | undefined) ?? "chromium"
export const launch = async (name: BrowserName = browserName()): Promise<Browser> => {
  // ($SHEM_CONSOLE_HEADED=1: a headed browser, whose scrollbars take room where the machine draws them so, as CI's
  //  Macs do; a headless Firefox draws none)
  const browser = await ({ chromium, firefox, webkit })[name].launch({ headless: process.env.SHEM_CONSOLE_HEADED !== "1" })
  return process.env.SHEM_CONSOLE_PLAY_AUDIT === "1" ? audited(browser) : browser
}

// Ticket 416's sweep of the walks (`$SHEM_CONSOLE_PLAY_AUDIT=1`): every page answers each fetch 300 ms late, and a
// one-shot read from a walk file (a Locator's or the page's, which reads once and does not wait for a state) made
// while the page is busy (a region `aria-busy`, a fetch unanswered, a stream not open) is written to
// `$SHEM_CONSOLE_AUDIT_OUT`, with the walk's line. A read through Playwright's `expect` waits for its state, and is
// not one.
const LATE = `(() => {
  const f = window.fetch
  window.fetch = function(...a) { return f.apply(this, a).then((r) => new Promise((go) => setTimeout(() => go(r), 300))) }
})()`
const BUSY = () => {
  const b = (window as unknown as { __walkBusy?: { fetches: number; streams: Set<unknown> } }).__walkBusy
  return b === undefined ? null : { busy: document.querySelector('[aria-busy="true"]') !== null, fetches: b.fetches, streams: b.streams.size }
}
const ONE_SHOT = ["textContent", "innerText", "innerHTML", "count", "isVisible", "isHidden", "isChecked", "isEnabled", "getAttribute", "inputValue", "evaluate", "evaluateAll", "allTextContents", "allInnerTexts", "content", "title"]
const patched = new WeakSet<object>()
// (the read's own caller, the frame above the patched method: a walk file's line, not the helper's or Playwright's)
const caller = () => {
  const frame = (new Error().stack ?? "").split("\n")[3] ?? ""
  return /\.walk\.ts:\d+/.test(frame) ? frame.trim().replace(/^at /, "") : undefined
}
const watchReads = (proto: Record<string, unknown>, pageOf: (self: any) => Page, evaluate: Page["evaluate"]) => {
  if (patched.has(proto)) return
  patched.add(proto)
  for (const m of ONE_SHOT) {
    const real = proto[m]
    if (typeof real !== "function") continue
    proto[m] = async function(this: unknown, ...args: Array<unknown>) {
      const where = caller()
      if (where !== undefined) {
        const state = (await evaluate.call(pageOf(this), BUSY).catch(() => null)) as ReturnType<typeof BUSY> | undefined
        if (state !== null && state !== undefined && (state.busy || state.fetches > 0 || state.streams > 0))
          (await import("node:fs")).appendFileSync(process.env.SHEM_CONSOLE_AUDIT_OUT ?? "/dev/stderr", JSON.stringify({ where, read: m, ...state }) + "\n")
      }
      return real.apply(this, args)
    }
  }
}
const auditPage = async (page: Page) => {
  await page.addInitScript(TRACK)
  await page.addInitScript(LATE)
  const proto = Object.getPrototypeOf(page) as Record<string, unknown>
  const evaluate = (patched.has(proto) ? (proto as any).__realEvaluate : proto.evaluate) as Page["evaluate"]
  if (!patched.has(proto)) (proto as any).__realEvaluate = proto.evaluate
  watchReads(Object.getPrototypeOf(page.locator("body")) as Record<string, unknown>, (l) => l.page(), evaluate)
  watchReads(proto, (p) => p, evaluate)
  return page
}
const auditContext = (context: BrowserContext): BrowserContext => {
  const newPage = context.newPage.bind(context)
  context.newPage = async () => auditPage(await newPage())
  return context
}
const audited = (browser: Browser): Browser => {
  const newContext = browser.newContext.bind(browser), newPage = browser.newPage.bind(browser)
  browser.newContext = async (...a) => auditContext(await newContext(...a))
  browser.newPage = async (...a) => auditPage(await newPage(...a))
  return browser
}

export interface Servers { readonly dev: Dev; readonly web: WebConsole; readonly stop: () => Promise<void> }

/** The fixture and the console's backend over it; `stop` ends both (their PIDs and descendants). */
/** The page's sideways overflow: its `scrollWidth`, and of the elements whose right edge runs past the viewport, the
 *  one that runs furthest (the last in the document's order among equals, so the deepest), by its tag, classes, right
 *  edge, box and text (cut to 80 characters), or "none past the viewport". An element a box clips (overflow other than visible, below the root) adds
 *  nothing to the page's width, so it is never named. A box clips what lies in its flow, and an absolutely positioned
 *  element only where that box is its containing block or holds it; a fixed one only under a transform, filter or
 *  contain (ticket 549). */
export const overflowOf = (page: Page): Promise<{ readonly scrollWidth: number; readonly widest: string }> => page.evaluate(() => {
  const root = (a: Element | null) => a === null || a === document.body || a === document.documentElement
  const contains = (s: CSSStyleDeclaration) => s.transform !== "none" || s.filter !== "none" || /paint|layout|strict|content/.test(s.contain)
  /** The box whose overflow can clip `n`: its parent in the flow; for an absolute element, its containing block; for
   *  a fixed one, the nearest ancestor with a transform, filter or contain, else none. */
  const holder = (n: Element): Element | null => {
    const position = getComputedStyle(n).position
    if (position !== "absolute" && position !== "fixed") return n.parentElement
    for (let a = n.parentElement; !root(a); a = a!.parentElement) {
      const s = getComputedStyle(a!)
      if (contains(s) || (position === "absolute" && s.position !== "static")) return a
    }
    return null
  }
  const clipped = (n: Element): boolean => {
    const a = holder(n)
    if (root(a)) return false
    return getComputedStyle(a!).overflowX !== "visible" || clipped(a!)
  }
  const edge = document.documentElement.clientWidth
  let widest = "none past the viewport", right = edge
  for (const n of Array.from(document.querySelectorAll("body *"))) {
    const r = n.getBoundingClientRect()
    if (r.width > 0 && r.right > edge && r.right >= right && !clipped(n)) {
      right = r.right
      const px = (v: number) => Math.round(v * 10) / 10
      const text = (n.textContent ?? "").replace(/\s+/g, " ").trim()
      widest = `${n.tagName.toLowerCase()}${n.className && typeof n.className === "string" ? `.${n.className.trim().split(/\s+/).join(".")}` : ""} right ${px(r.right)}` +
        ` (x ${px(r.x)}, y ${px(r.y)}, width ${px(r.width)}, height ${px(r.height)}) text "${text.length > 80 ? `${text.slice(0, 79)}…` : text}"`
    }
  }
  return { scrollWidth: document.documentElement.scrollWidth, widest }
})

export const startServers = async (options: StartOptions = { gated: true }): Promise<Servers> => {
  const dev = await startDev(options)
  let web: WebConsole
  try { web = await startWebConsole(dev) } catch (e) { await dev.stop(); throw e }
  return { dev, web, stop: async () => { await web.stop(); await dev.stop() } }
}

/** `fn` over fresh servers, both stopped however `fn` ends. */
export const withServers = async <A>(options: StartOptions, fn: (s: Servers) => Promise<A>): Promise<A> => {
  const s = await startServers(options)
  try { return await fn(s) } finally { await s.stop() }
}

/** A walk step's bound (ticket 548, its Log): under a walk's 120 s test limit, so a step that never returns fails as
 *  itself, named, with the page's state, not as the test's timeout. Each is 20× the step's slowest time at background
 *  priority (`taskpolicy -c background`, about 3 to 5× faster than the Intel runner), and at most half the test
 *  limit. STEP_MS for a short step (settle: 1.2 s at most on Firefox so; a key: 0.5 s); WAIT_MS for the waits on the
 *  page's own work (quiet, a dead-control probe, the console drawn) and for axe. The probe's and quiet's slowest
 *  (about 20 s, Firefox) do not fit 20× under it, on purpose: they are a cost bug (tickets 549 and 555). */
export const STEP_MS = 30_000
export const WAIT_MS = 60_000
/** The second look's click window (ticket 589): for a control that changed nothing in 400 ms, how long the page is
 *  watched after the click, ending at the first change that counts. A browser timeout, like STEP_MS and WAIT_MS
 *  (ticket 591 scales them). 10 s: ten times the 1 s late effect the walk's plant makes, for a runner that far
 *  slower, and a third of a step's bound. */
export const SECOND_LOOK_MS = 10_000
/** The second look's no-click watch (ticket 589): how long the page is watched, the whole time, for what it changes
 *  by itself, before the click. A browser timeout too (ticket 591). 2 s: twice the status bar's age's tick, once it
 *  ticks, and a fifth of the click window, so a second look costs about 2 s more than its click. A self-change with a
 *  longer lull (the age reads "just now" for 5 s) is not waited out: its region is marked (SELF_CHANGING). */
export const QUIET_WATCH_MS = 2_000
/** The artifacts plant's two-walk case's bound (ticket 615, artifacts-plant.walk.ts): two startWalk and close pairs on
 *  the slowest runner. A stated margin until ticket 591's factor lands: 180 s, 36x the two walks locally (about 5 s
 *  with their traces, at background priority), against the Intel runner's roughly 5x (ticket 591) and up to 20x
 *  (ticket 589's Problem); it was 60 s, 12x.
 *  `$SHEM_CONSOLE_PLANT_TWO_WALKS_MS` sets it: a seam for the parent case's reading of a timeout there. */
export const PLANT_TWO_WALKS_MS = Number(process.env.SHEM_CONSOLE_PLANT_TWO_WALKS_MS ?? "") || 180_000
const AXE_MS = WAIT_MS

/** Where the page is, for a stuck step's message: its address, what holds it busy, and the focus. Bounded too, as
 *  a page that is stuck may not answer. */
const pageNote = async (page: Page): Promise<string> => {
  const read = page.evaluate(() => {
    const b = (window as unknown as { __walkBusy?: { fetches: number; streams: Set<unknown> } }).__walkBusy
    const busy = [...document.querySelectorAll('[aria-busy="true"]')].map((e) => e.getAttribute("aria-label") ?? e.tagName.toLowerCase())
    const f = document.activeElement
    return `busy regions [${busy.join(", ")}], fetches ${b?.fetches ?? "?"}, streams opening ${b?.streams.size ?? "?"}, focus ${f === null ? "none" : `${f.tagName.toLowerCase()}${f.id === "" ? "" : `#${f.id}`} "${(f.getAttribute("aria-label") ?? f.textContent ?? "").trim().slice(0, 40)}"`}`
  })
  const note = await Promise.race([read.catch((e: Error) => `its state unread (${e.message.split("\n")[0]})`), new Promise<string>((go) => setTimeout(() => go("its state unread: the page did not answer in 2 s"), 2_000))])
  return `page ${page.url()}: ${note}`
}

/** Runs one walk step, `name`, bounded by `ms` (ticket 548): past it, the step fails naming itself and the page's
 *  state; a step that fails inside says which step it was in. Steps nest, so a message reads outer to inner. `ms` 0:
 *  a step of steps (a load, a press, a state read with its probes), named but bounded only by its parts, as it may
 *  run many of them in a row. */
export const step = async <A>(name: string, run: () => Promise<A>, page?: Page, ms: number = STEP_MS): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const over = new Promise<never>((_, fail) => {
    if (ms > 0) timer = setTimeout(() => {
      void (page === undefined ? Promise.resolve("") : pageNote(page).then((n) => `; ${n}`))
        .then((n) => fail(new Error(`${name}: still waiting after ${ms / 1000} s${n}`)))
    }, ms)
  })
  const at = Date.now()
  try {
    const out = await Promise.race([run(), over])
    // (the measure of the bounds: $SHEM_CONSOLE_STEP_TIMES names a file each bounded step's time is appended to)
    if (ms > 0 && process.env.SHEM_CONSOLE_STEP_TIMES !== undefined)
      (await import("node:fs")).appendFileSync(process.env.SHEM_CONSOLE_STEP_TIMES,
        JSON.stringify({ name, ms: Date.now() - at, file: expect.getState().testPath?.split("/").pop() }) + "\n")
    return out
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (message.startsWith(`${name}: `)) throw e
    const out = new Error(`${name}: ${message}`)
    if (e instanceof Error && e.stack !== undefined) out.stack = `${out.message}\n${e.stack.split("\n").slice(1).join("\n")}`
    throw out
  } finally {
    clearTimeout(timer)
  }
}

/** A step's wait for the page to settle: a frame, then a short quiet spell. */
const settle = (page: Page) =>
  step("settle", () => page.evaluate(() => new Promise<void>((go) => requestAnimationFrame(() => setTimeout(go, 120)))), page)

/** In every page of a walk's session, before the console's own scripts: the fetches whose answers have not fully
 *  arrived and the event streams not yet open, counted where the page makes them (ticket 411). A stream followed over
 *  fetch (the harness's, straight to Shem) counts until it answers, as an EventSource until it opens (ticket 416). */
const TRACK = `(() => {
  if (window.__walkBusy !== undefined) return
  const busy = { fetches: 0, streams: new Set(), leaving: false }
  Object.defineProperty(window, "__walkBusy", { value: busy })
  // (ticket 589: the page has asked to leave, a location assign or a link, and its next document may not have begun
  //  loading yet; a probe's reload waits for it rather than cut it, or be cut by it)
  addEventListener("beforeunload", () => { busy.leaving = true })
  const fetch0 = window.fetch
  window.fetch = function(...args) {
    busy.fetches++
    let done = false
    const end = () => { if (!done) { done = true; busy.fetches-- } }
    // (a followed stream over fetch, ndjson or server-sent events, is open once it answers: its body never ends)
    const streamed = (r) => /ndjson|event-stream/.test(r.headers.get("content-type") ?? "")
    return fetch0.apply(this, args).then((r) => { if (streamed(r)) end(); else r.clone().arrayBuffer().then(end, end); return r }, (e) => { end(); throw e })
  }
  const Source = window.EventSource
  window.EventSource = class extends Source {
    constructor(...args) {
      super(...args)
      busy.streams.add(this)
      const opened = () => busy.streams.delete(this)
      this.addEventListener("open", opened)
      this.addEventListener("error", opened)
    }
  }
})()`

/** A page's wait for its own work to be done (ticket 411): the console (or `drawn`) drawn, no region of it `aria-busy` (a read the
 *  page is waiting on: the list's, the counts', the actor's), every fetch answered in full, every event stream open,
 *  and then a frame and a task in which nothing changed on the page. A probe read before this saw the page mid-load:
 *  its reads' answers, arriving inside a click's window, made a dead control look live. The busy regions are the
 *  page's own word for it: between one read's answer and the next read the network is idle, and the page is not. */
export const quiet = (page: Page, drawn = "#console > *", ms: number = WAIT_MS) => step(`quiet (${drawn})`, () => page.evaluate((drawn) => new Promise<void>((go) => {
  const busy = (window as unknown as { __walkBusy: { fetches: number; streams: Set<unknown> } }).__walkBusy
  const idle = () => document.querySelector(drawn) !== null && document.querySelector('[aria-busy="true"]') === null &&
    busy.fetches === 0 && busy.streams.size === 0
  const check = (): unknown => {
    if (!idle()) return setTimeout(check, 10)
    let changed = false
    const seen = new MutationObserver(() => { changed = true })
    seen.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    requestAnimationFrame(() => setTimeout(() => {
      seen.disconnect()
      if (changed || !idle()) check()
      else go()
    }))
  }
  check()
}), drawn), page, ms)

/** A page of its own context with the walk's tracking (TRACK) in it, for a walk that is not `startWalk`'s, so that
 *  `quiet` can wait on it (ticket 416). */
export const trackedPage = async (browser: Browser, options: Parameters<Browser["newContext"]>[0] = { viewport: { width: 1280, height: 800 } }): Promise<Page> => {
  const context = await browser.newContext(options)
  await context.addInitScript(TRACK)
  return context.newPage()
}

const CONTROLS = 'button, a[href], [role="button"], [role="tab"], [role="link"], [role="menuitem"], input[type="submit"]'

/** The visible, enabled controls of a page that are not the current choice, by a signature (role and name). */
const controlsOf = (page: Page) => page.evaluate((sel) => [...document.querySelectorAll(sel)].flatMap((el, i) => {
  const h = el as HTMLElement
  const r = h.getBoundingClientRect()
  if (r.width === 0 || r.height === 0 || h.closest("[hidden]") !== null || h.hasAttribute("disabled")) return []
  if (h.getAttribute("aria-selected") === "true" || h.getAttribute("aria-current") !== null) return []
  if (h.tagName === "A" && (h.getAttribute("href") === "#" || h.getAttribute("href") === "")) return [{ i, sig: `${h.tagName} "${h.textContent?.trim()}" (a "#" link)`, hash: true }]
  return [{ i, sig: `${h.getAttribute("role") ?? h.tagName.toLowerCase()} "${(h.getAttribute("aria-label") ?? h.textContent ?? "").trim().slice(0, 40)}"`, hash: false }]
}), CONTROLS)

/** The regions that update by themselves (ticket 589): the page's own live-region semantics, where they match, and
 *  `data-live-region` where they do not. A change in one is not, alone, a click's effect in the 400 ms look. */
export const LIVE_REGIONS = '[aria-live]:not([aria-live="off"]), [role="log"], [role="status"], [role="alert"], [role="timer"], [role="marquee"], [data-live-region]'
/** The live regions that only ever change by themselves (ticket 589): a clock, a ticker, and the marked ones. A change
 *  in one is never a click's effect, in either look, even when the no-click watch happened to see it quiet (the
 *  status bar's age reads "just now" for 5 s before it ticks each second). The others (log, status, alert) carry
 *  messages too, so a change in one the watch saw quiet is a click's effect. */
export const SELF_CHANGING = '[role="timer"], [role="marquee"], [data-live-region]'

/** What one look at `page` saw, for `ms` at most. With no `click` it is the no-click watch: it runs the whole time and
 *  records what changed by itself, outside every live region (`outside`), the live regions (`regions`), and whether a
 *  request went out. With `click`, control `click` is clicked as the look begins and it ends at the first change that
 *  counts (`changed`): one outside every live region, unless `quiet.outside` says the page changes there by itself
 *  (then it is `noisy`), or one in a live region not in `quiet.regions` ("all" for the fast look: no live region
 *  counts). A request ends it too, unless `quiet.requested`. */
const look = async (page: Page, ms: number, click: number | undefined, quiet: { readonly regions: ReadonlyArray<number> | "all"; readonly outside: boolean; readonly requested: boolean }) => {
  let requested = false, wake = () => {}
  const urls: Array<string> = []
  const before = page.url()
  const asked = new Promise<void>((go) => { wake = go })
  const onRequest = (q: { url(): string }) => {
    requested = true
    if (urls.length < 4) urls.push(new URL(q.url()).pathname)
    if (click !== undefined && !quiet.requested) wake()
  }
  page.on("request", onRequest)
  const seen = page.evaluate(([ctl, live, self, n, ms, busy, busyOutside]) => new Promise<{ changed: boolean; regions: Array<number>; outside: boolean; noisy: boolean; unmarked: Array<string>; by: string }>((go) => {
    const regions = [...document.querySelectorAll(live as string)]
    const clocks = new Set(regions.flatMap((e, i) => e.matches(self as string) ? [i] : []))
    const regionOf = (node: Node) => {
      const el = node.nodeType === 1 ? node as Element : node.parentElement
      const r = el?.closest(live as string)
      return r === null || r === undefined ? -1 : regions.indexOf(r)
    }
    const changed = new Set<number>(), unmarked = new Set<string>()
    // (an element as a selector a reader finds in src: its tag, its id or data-part, and its first class)
    const name = (node: Node) => {
      const el = node.nodeType === 1 ? node as Element : node.parentElement
      if (el === null) return "#text"
      const part = el.getAttribute("data-part")
      return el.tagName.toLowerCase() + (el.id !== "" ? `#${el.id}` : "") + (part !== null ? `[data-part="${part}"]` : "") + (el.classList.length > 0 ? `.${el.classList[0]}` : "")
    }
    let outside = false, noisy = false, by = ""
    const done = (c: boolean) => { watch.disconnect(); clearTimeout(timer); go({ changed: c, regions: [...changed], outside, noisy, unmarked: [...unmarked].slice(0, 8), by }) }
    const watch = new MutationObserver((ms) => {
      for (const m of ms) {
        // (a tooltip is not on the page: the live word's title is the age, and ticks with it)
        if (m.type === "attributes" && m.attributeName === "title") continue
        const r = regionOf(m.target)
        if (r < 0) { outside = true; if (n === null) unmarked.add(name(m.target)) }
        else changed.add(r)
        if (n === null) continue
        if (r < 0) { if (busyOutside) noisy = true; else { by = name(m.target); return done(true) } }
        else if (busy !== "all" && !(busy as Array<number>).includes(r) && !clocks.has(r)) { by = `${name(regions[r]!)} (a live region)`; return done(true) }
      }
    })
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    const timer = setTimeout(() => done(false), ms as number)
    if (n !== null) {
      const el = document.querySelectorAll(ctl as string)[n as number] as HTMLElement | undefined
      if (el === undefined) return done(true)
      el.click()
    }
  }), [CONTROLS, LIVE_REGIONS, SELF_CHANGING, click ?? null, ms, quiet.regions, quiet.outside] as const)
  // (a navigation ends the document: the look reads as changed)
  const r = await Promise.race([seen, asked.then(() => undefined)]).catch(() => ({ changed: true, regions: [], outside: true, noisy: false, unmarked: [] as Array<string>, by: "" }))
  page.off("request", onRequest)
  return { changed: r?.changed ?? false, regions: r?.regions ?? [], outside: r?.outside ?? false, noisy: r?.noisy ?? false, unmarked: r?.unmarked ?? [], by: r?.by ?? "", requested, urls, navigated: page.url() !== before }
}

/** Whether clicking control `i` of `page` changes the page outside its live regions, navigates, or sends a request,
 *  within 400 ms (the fast look; ticket 589 adds the second one for a control that does none of these). */
const isLive = async (page: Page, i: number) => {
  // (no live region counts here: a change only there is left for the second look, which judges it)
  const r = await look(page, 400, i, { regions: "all", outside: false, requested: false })
  return r.changed || r.requested || r.navigated
}

/** A box on the page, in CSS pixels. */
export interface Box { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/** The boxes of every element `selector` matches that is shown: laid out, not under `[hidden]`, and not empty. */
export const boxesOf = (page: Page, selector: string): Promise<ReadonlyArray<Box>> => page.locator(selector).evaluateAll((ns) => ns
  .filter((n) => (n as HTMLElement).offsetParent !== null && n.closest("[hidden]") === null)
  .map((n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
  .filter((r) => r.w > 0 && r.h > 0))

/** Whether two boxes overlap by more than half a pixel. */
export const meets = (a: Box, b: Box): boolean =>
  !(a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5)

/** Every pair of `list` and `other` that overlaps, written for an assertion's message. */
export const overlapsOf = (list: ReadonlyArray<Box>, other: ReadonlyArray<Box>): ReadonlyArray<string> =>
  list.flatMap((l) => other.filter((d) => meets(l, d)).map((d) => `${JSON.stringify(l)} under ${JSON.stringify(d)}`))

/** The boxes of `inner` that run past `outer` on either side (clipped, or drawn out of it). */
export const pastOf = (inner: ReadonlyArray<Box>, outer: Box): ReadonlyArray<Box> =>
  inner.filter((c) => c.x < outer.x - 0.5 || c.x + c.w > outer.x + outer.w + 0.5)

export interface Walk {
  readonly servers: Servers
  readonly browser: Browser
  readonly context: BrowserContext
  readonly page: Page
  /** Presses `key`, waits for the page to settle, and fails (throws) on anything the per-step assertions find. */
  readonly press: (key: string) => Promise<void>
  /** How many probe pages the dead-control check has loaded so far (ticket 549): each a load of the probe page. */
  readonly probes: () => number
  /** How many pages the dead-control check has opened for its probes (ticket 572): one a read that probes. */
  readonly probePages: () => number
  /** Ticket 589: the probe's navigation step's times so far, in ms: `waited` where the page had asked to leave, `none`
   *  where it had not (one read each). */
  readonly navigationSteps: () => { readonly waited: ReadonlyArray<number>; readonly none: ReadonlyArray<{ readonly ms: number; readonly reads: number; readonly waits: number }> }
  /** The page's state as the assertions read it. */
  readonly state: () => Promise<PageState>
  /** Runs axe on the page as it is now; fails on a serious or critical violation. */
  readonly axe: (where: string) => Promise<void>
  readonly close: () => Promise<void>
}

export interface WalkOptions {
  readonly dev?: StartOptions
  /** Runs before the console's page loads, in every page of the walk's session (a test plants a fault here). */
  readonly initScript?: string
  /** Holds the page's clock (Date.now, new Date) at this time from before it loads, with Playwright's clock; timers
   *  keep running. A test moves it with `page.clock.setFixedTime`, so an age the page shows is exact (ticket 483). */
  readonly fixedTime?: number
  readonly servers?: Servers
  /** Test-only (ticket 572): `close` waits this long after writing its trace, so a case can time out while it closes. */
  readonly holdCloseMs?: number
  /** Ticket 589: that a control the second look cannot judge (the page changed by itself while it watched, only in
   *  live regions after the click) does not fail this walk, and why. Without it, "not judged" fails the walk. */
  readonly notJudged?: string
  /** Ticket 589: that elements the page changes by itself, outside every live region, do not fail this walk, and
   *  why. Without it, the second look's watch fails the walk for each one it sees: a real page marks them. */
  readonly selfChanging?: string
}

/** Starts the servers (unless given), opens the console's printed URL, and returns the walk. */
/** Where a failed walk leaves its screenshot and trace (ticket 549): `test-results/walks/<file>-<case>/`, under CI or
 *  `$SHEM_CONSOLE_WALK_ARTIFACTS=1`; off otherwise, so local runs pay nothing. Every walk keeps a Playwright trace
 *  then (it cost 6% of the Firefox tier, 249 s against 264 s); `$SHEM_CONSOLE_WALK_TRACE` overrides it: `none`, or
 *  the walk files to trace, comma separated. `$SHEM_CONSOLE_WALK_ARTIFACTS_DIR` moves the folder (ticket 572's plant). */
export const ARTIFACTS = process.env.SHEM_CONSOLE_WALK_ARTIFACTS_DIR ?? join(fileURLToPath(new URL("../../../", import.meta.url)), "test-results", "walks")
const artifactsOn = () => process.env.SHEM_CONSOLE_WALK_ARTIFACTS === "1" || (process.env.CI !== undefined && process.env.CI !== "" && process.env.SHEM_CONSOLE_WALK_ARTIFACTS !== "0")
const traced = (file: string) => {
  const names = process.env.SHEM_CONSOLE_WALK_TRACE
  return names === undefined || names === "all" || names.split(",").map((n) => n.trim()).includes(file)
}
/** The test running now, as a folder name: its file and its name, each kept to letters, digits and dashes. */
const caseFolder = () => {
  const st = expect.getState()
  const slug = (v: string) => v.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80)
  return { file: basename(st.testPath ?? "walk"), dir: join(ARTIFACTS, `${slug(basename(st.testPath ?? "walk"))}-${slug(st.currentTestName ?? "case")}`) }
}

/** How many walks each case's folder has had started in it (ticket 588). */
const walksIn = new Map<string, number>()

export const startWalk = async (options: WalkOptions = {}): Promise<Walk> => {
  const began = performance.now()
  const servers = options.servers ?? await startServers(options.dev)
  const browser = await launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  // (ticket 549: a failed walk leaves a screenshot at its failing read, and in the traced files a trace from its start)
  // (a walk started in a hook, with no test running, keeps nothing: no test of its own can be seen to fail)
  const artifacts = artifactsOn() && expect.getState().currentTestName !== undefined
    ? { ...caseFolder(), shot: undefined as Buffer | undefined, trace: undefined as string | undefined, open: true, closing: undefined as Promise<void> | undefined, n: 0 } : undefined
  // (ticket 588: a case may start several walks; each keeps its own files, the first as failed.png and trace.zip, the
  //  next as failed-2.png and trace-2.zip, and its own pending trace, so no walk's close overwrites another's)
  if (artifacts !== undefined) artifacts.n = walksIn.set(artifacts.dir, (walksIn.get(artifacts.dir) ?? 0) + 1).get(artifacts.dir)!
  const named = (base: string, ext: string) => artifacts === undefined || artifacts.n <= 1 ? `${base}.${ext}` : `${base}-${artifacts.n}.${ext}`
  const tracing = artifacts !== undefined && traced(artifacts.file)
  if (tracing) await context.tracing.start({ screenshots: true, snapshots: true })
  await context.addInitScript(TRACK)
  if (options.initScript !== undefined) await context.addInitScript(options.initScript)
  if (options.fixedTime !== undefined) await context.clock.setFixedTime(options.fixedTime)
  const page = await context.newPage()
  const errors: Array<string> = [], writes: Array<string> = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => { if (r.method() !== "GET" && r.method() !== "HEAD") writes.push(`${r.method()} ${r.url()}`) })
  const proven = new Set<string>()
  const axed = new Set<string>()

  let loads = 0, sent = 0, keys = 0, secondLooks = 0, notJudgedCount = 0, secondLookMs = 0, leaves = 0
  // (ticket 589: the navigation step's times, for a probe whose page asked to leave and for one whose page did not)
  // (ticket 589's follow-up: each navigation step that asked for none, by what it did: its reads of the page and its
  //  waits, and its time, which is printed, never judged)
  const left_: Array<number> = [], stayed: Array<{ readonly ms: number; readonly reads: number; readonly waits: number }> = []
  context.on("request", (r) => { if (r.method() !== "GET" && r.method() !== "HEAD") sent++ })
  // (ticket 549: a control a fresh load of the address does not draw, a dialog's, is remembered with what that load
  //  depends on: the address, the writes sent from any page of the walk, localStorage and the cookie, which the probe
  //  page shares; not sessionStorage or `window.name`, which the probe page, one tab for a read's loads (ticket 572),
  //  has cleared before each load, and not the history stack, as no probe uses the browser's back. Until one changes, it is not probed
  //  again after every key.
  //  A server that changes with no write from the walk, by a timer or another caller, is seen at the next change)
  const unreached = new Map<string, string>()
  const loadKey = async () => `${page.url()}\n${sent}\n${await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), document.cookie]))}`
  // (ticket 572: one probe page for each read that probes, closed after it, as a new page for each probe was. Each probe
  //  is a fresh load of that page. The read's first load finds every control a fresh load does not draw, with no load
  //  of its own; each control it does draw is clicked in a load of its own, as a click may leave the page changed in a
  //  way no fingerprint sees, a script's variable. After a click the page is let settle first: a live click's document
  //  may still navigate after the 400 ms that proved it live (a connection switch's late `location` assign), and a
  //  load begun before it would be cut by it. `quiet` waits until the fetches are answered, so a fetch's navigation
  //  has begun and the next load supersedes it. A timer a click sets to navigate later than that would still cut
  //  the next load; the walk then fails, loudly, with the navigation named. So the real load is never retried)
  let probePages = 0
  // (what a tab keeps across its loads and a new page did not have: a probe's click must not reach the next probe.
  //  effect/ui's BrowserRouter keeps scroll positions in sessionStorage; with them kept, probe loads were cut)
  const forget = (probe: Page) => probe.evaluate(() => { try { sessionStorage.clear() } catch {} window.name = "" }).catch(() => undefined)
  // (ticket 589: a click's navigation, asked for before the click settled, is waited for before the next load, so
  //  neither load cuts the other. Bounded as a step; the load after it is never retried, decision 1294)
  //  It is one read when the page asked for none: it never waits toward WAIT_MS for a load that will not come)
  const left = (probe: Page) => step("the dead-control probe's click's navigation", async () => {
    const t0 = performance.now()
    let reads = 0, waits = 0
    const read = <A>(f: () => Promise<A>) => { reads++; return f() }, wait = <A>(f: () => Promise<A>) => { waits++; return f() }
    const none = async () => {
      // (`$SHEM_CONSOLE_PLANT_NONE_WAIT=1`, ticket 589's follow-up: the step waits where the page asked for no
      //  navigation, as a regression would, for walk.walk.ts's case to fail on)
      if (process.env.SHEM_CONSOLE_PLANT_NONE_WAIT === "1") await wait(() => probe.evaluate(() => new Promise<void>((go) => setTimeout(go, 10))))
      stayed.push({ ms: performance.now() - t0, reads, waits })
    }
    // (a page just opened has had no click; on Firefox a read of it can fail, which reads as leaving below)
    if (probe.url() === "about:blank") return none()
    const leaving = await read(() => probe.evaluate(() => (window as unknown as { __walkBusy?: { leaving: boolean } }).__walkBusy?.leaving === true))
      .catch((e: unknown) => { const m = e instanceof Error ? e.message : String(e); if (isLeavingError(m)) return true; throw e })
    if (!leaving) return none()
    leaves++
    await wait(() => probe.waitForFunction(() => {
      const b = (window as unknown as { __walkBusy?: { leaving: boolean } }).__walkBusy
      return b !== undefined && !b.leaving && document.readyState === "complete"
    }, undefined, { timeout: WAIT_MS, polling: 50 }))
    await wait(() => quiet(probe))
    left_.push(performance.now() - t0)
  }, probe, WAIT_MS)
  const load = async (probe: Page) => {
    await left(probe)
    await forget(probe)
    loads++
    await step("the dead-control probe's load", async () => {
      await probe.goto(page.url())
      await quiet(probe)
    }, probe, WAIT_MS)
  }
  const dead = async (): Promise<{ readonly dead: ReadonlyArray<string>; readonly unjudged: ReadonlyArray<string>; readonly unmarked: ReadonlyArray<string> }> => {
    const unmarked = new Set<string>()
    const found = (await controlsOf(page)).filter((c) => !proven.has(c.sig))
    if (found.length === 0) return { dead: [], unjudged: [], unmarked: [] }
    const key = await loadKey()
    const out: Array<string> = [], unjudged: Array<string> = []
    const asked = found.filter((c) => {
      if (c.hash) { out.push(c.sig); return false }
      return unreached.get(c.sig) !== key
    })
    if (asked.length === 0) return { dead: out, unjudged, unmarked: [] }
    const probe = await context.newPage()
    probePages++
    try {
      await load(probe)
      let fresh = true
      // (what a fresh load draws: a control it does not is not reached by the address alone, left for a later step)
      const drawn = new Set((await controlsOf(probe)).map((x) => x.sig))
      for (const c of asked) {
        if (!drawn.has(c.sig)) { unreached.set(c.sig, key); continue }
        if (!fresh) await load(probe)
        fresh = false
        const live = await step(`the dead-control probe of ${c.sig}`, async () => {
          const there = (await controlsOf(probe)).find((x) => x.sig === c.sig)
          return there === undefined ? undefined : isLive(probe, there.i)
        }, probe, WAIT_MS)
        // (the click's document settled: what it started, a fetch and the navigation after it, is begun before the next load)
        await step("the dead-control probe's click settled", () => quiet(probe).catch(() => undefined), probe, WAIT_MS)
        if (live === undefined) { unreached.set(c.sig, key); continue } // (drawn by one load, not this one: left for later)
        if (live) { proven.add(c.sig); continue }
        // (ticket 589: nothing in 400 ms is not yet dead. A second look, on a fresh load: the page watched with no click,
        //  for QUIET_WATCH_MS, then clicked, for SECOND_LOOK_MS at most, ending at the first change that counts)
        secondLooks++
        const t0 = performance.now()
        await load(probe)
        let seen: { readonly unmarked: ReadonlyArray<string>; readonly urls: ReadonlyArray<string> } = { unmarked: [], urls: [] }
        const verdict = await step(`the dead-control probe's second look at ${c.sig}`, async () => {
          const still = await look(probe, QUIET_WATCH_MS, undefined, { regions: [], outside: false, requested: false })
          seen = still
          if (still.navigated) return "not judged" as const
          const there = (await controlsOf(probe)).find((x) => x.sig === c.sig)
          if (there === undefined) return undefined
          const after = await look(probe, SECOND_LOOK_MS, there.i, still)
          if (after.changed || (after.requested && !still.requested) || after.navigated) {
            // (what proved it, printed: a failed case shows it, a passed one keeps it quiet)
            console.log(`[walk] second look: ${c.sig} live, by ${after.navigated ? "a navigation" : after.changed ? after.by : `a request to ${after.urls.join(", ")}`}`)
            return "live" as const
          }
          // (a live region that changes by itself is marked as such: its changes are no one's effect. A change outside
          //  every live region, or a request, that the page also makes by itself leaves the click not judged)
          return after.noisy || (after.requested && still.requested) ? "not judged" as const : "dead" as const
        }, probe, QUIET_WATCH_MS + SECOND_LOOK_MS + WAIT_MS)
        await step("the dead-control probe's click settled", () => quiet(probe).catch(() => undefined), probe, WAIT_MS)
        secondLookMs += performance.now() - t0
        // (what the page changed by itself outside every live region: a real page marks it, unless the case says why not)
        if (seen.unmarked.length > 0 && options.selfChanging === undefined) for (const u of seen.unmarked) unmarked.add(u)
        if (verdict === undefined) { unreached.set(c.sig, key); continue }
        if (verdict === "live") proven.add(c.sig)
        else if (verdict === "dead") out.push(c.sig)
        else {
          notJudgedCount++
          if (options.notJudged === undefined) unjudged.push(`${c.sig} (by itself, the page changed ${seen.unmarked.join(", ") || "no element outside its live regions"} and asked ${seen.urls.join(", ") || "nothing"})`)
        }
      }
    } finally { await probe.close() }
    return { dead: out, unjudged, unmarked: [...unmarked] }
  }
  const state = async (): Promise<PageState> => ({
    url: page.url(),
    history: await page.evaluate(() => history.length),
    errors: [...errors],
    ...await dead(),
    dialogOpen: await page.evaluate(() => document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]') !== null),
    writes: [...writes]
  })
  const axe = async (where: string) => {
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
    const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical")
    if (bad.length > 0) throw new Error(`${where}: axe: ${bad.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`).join("; ")}`)
  }
  /** axe once per page reached: a page is its address and its main heading or landmark. */
  const axeIfNew = async () => {
    const sig = `${new URL(page.url()).pathname} ${await page.evaluate(() => (document.querySelector("h1, h2, [role=grid], [role=listbox]")?.getAttribute("aria-label") ?? document.querySelector("h1, h2")?.textContent ?? "").slice(0, 60))}`
    if (axed.has(sig)) return
    axed.add(sig)
    await axe(sig)
  }

  let last = await step("load", async () => {
    await page.goto(servers.web.url)
    await step("the console drawn", () => page.locator("#console > *").first().waitFor({ timeout: WAIT_MS }), page, WAIT_MS)
    await settle(page)
    const first = await step("state", state, page, 0)
    if (first.errors.length > 0 || first.dead.length > 0 || (first.unjudged?.length ?? 0) > 0 || (first.unmarked?.length ?? 0) > 0) throw new Error(`on load: ${judge("load", { ...first, errors: [] }, first).join("; ")}`)
    await step("axe", axeIfNew, page, AXE_MS)
    return first
  }, page, 0)

  // (each press a step of its own, and each of its parts: so a press that never returns names the part it is in)
  const press = (key: string) => step(`press ${key}`, async () => {
    const before = last
    keys++
    await step("the key", () => page.keyboard.press(key), page)
    await settle(page)
    const after = await step("state", state, page, 0)
    last = after
    const failures = judge(key, before, after)
    if (failures.length > 0) throw new Error(failures.join("\n"))
    await step("axe", axeIfNew, page, AXE_MS)
  }, page, 0)
  if (artifacts !== undefined) {
    // (a failure seen while the page is still open, as a timeout is, is drawn now; after close, from what close kept)
    try { onTestFailed(async () => {
      mkdirSync(artifacts.dir, { recursive: true })
      // (ticket 572: a case that times out while its walk closes waits for close to keep what it keeps, then moves it
      //  in; before, it found the page still open, could stop no trace, and left `.pending-trace.zip` beside the folder)
      if (artifacts.closing !== undefined) await artifacts.closing.catch(() => undefined)
      if (artifacts.open) {
        await page.screenshot({ path: join(artifacts.dir, named("failed", "png")) }).catch(() => undefined)
        if (tracing) await context.tracing.stop({ path: join(artifacts.dir, named("trace", "zip")) }).catch(() => undefined)
        return
      }
      if (artifacts.shot !== undefined) writeFileSync(join(artifacts.dir, named("failed", "png")), artifacts.shot)
      if (artifacts.trace !== undefined) renameSync(artifacts.trace, join(artifacts.dir, named("trace", "zip")))
    }); onTestFinished(({ task }) => { if (task.result?.state !== "fail" && artifacts.trace !== undefined) rmSync(artifacts.trace, { force: true }) }) } catch {}
  }
  return {
    servers, browser, context, page, press, state, axe, probes: () => loads, probePages: () => probePages,
    navigationSteps: () => ({ waited: [...left_], none: [...stayed] }),
    close: async () => {
      // (ticket 572: each walk's probe loads and pages against its keys and its time, so a walk's probe cost is read
      //  from any run's log)
      // (`$SHEM_CONSOLE_WALK_PROBES`: a file each case's line is appended to, as vitest keeps a passed test's log quiet)
      const line = `[walk] probe loads ${loads}, probe pages ${probePages}, keys ${keys}, second looks ${secondLooks} (${Math.round(secondLookMs)} ms), not judged ${notJudgedCount}, clicks' navigations waited ${leaves} (${Math.round(left_.reduce((a, b) => a + b, 0))} ms), steps over 100 ms with none ${stayed.filter((s) => s.ms > 100).length} (slowest ${Math.round(Math.max(0, ...stayed.map((s) => s.ms)))} ms), ${Math.round(performance.now() - began)} ms: ${basename(expect.getState().testPath ?? "walk")} > ${expect.getState().currentTestName ?? "(hook)"}`
      console.log(line)
      if (process.env.SHEM_CONSOLE_WALK_PROBES) appendFileSync(process.env.SHEM_CONSOLE_WALK_PROBES, `${line}\n`)
      if (artifacts !== undefined) {
        // (kept in case the test turns out failed: the screenshot in memory, the trace beside the case's folder)
        const keep = async () => {
          artifacts.shot = await page.screenshot().catch(() => undefined)
          if (tracing) {
            mkdirSync(ARTIFACTS, { recursive: true })
            artifacts.trace = `${artifacts.dir}.pending-${named("trace", "zip")}`
            await context.tracing.stop({ path: artifacts.trace }).catch(() => { artifacts.trace = undefined })
          }
          // (the hold sits where a slow trace write does: after the trace is written, before close says it's kept)
          if (options.holdCloseMs !== undefined) await new Promise((go) => setTimeout(go, options.holdCloseMs))
          artifacts.open = false
        }
        artifacts.closing = keep()
        await artifacts.closing
      }
      await browser.close(); if (options.servers === undefined) await servers.stop()
    }
  }
}

