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
import { type Browser, type BrowserContext, chromium, firefox, type Page, webkit } from "playwright"
import { startWebConsole, type WebConsole } from "../../fixture/console.ts"
import { type Dev, type StartOptions, startDev } from "../../fixture/shem-dev.ts"
import { judge, type PageState } from "./walk-judge.ts"

export type BrowserName = "chromium" | "firefox" | "webkit"
export const browserName = (): BrowserName => (process.env.SHEM_CONSOLE_BROWSER as BrowserName | undefined) ?? "chromium"
export const launch = (name: BrowserName = browserName()): Promise<Browser> => ({ chromium, firefox, webkit })[name].launch()

export interface Servers { readonly dev: Dev; readonly web: WebConsole; readonly stop: () => Promise<void> }

/** The fixture and the console's backend over it; `stop` ends both (their PIDs and descendants). */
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

/** A step's wait for the page to settle: a frame, then a short quiet spell. */
const settle = async (page: Page) => {
  await page.evaluate(() => new Promise((go) => requestAnimationFrame(() => setTimeout(go, 120))))
}

/** In every page of a walk's session, before the console's own scripts: the fetches whose answers have not fully
 *  arrived and the event streams not yet open, counted where the page makes them (ticket 411). */
const TRACK = `(() => {
  const busy = { fetches: 0, streams: new Set() }
  Object.defineProperty(window, "__walkBusy", { value: busy })
  const fetch0 = window.fetch
  window.fetch = function(...args) {
    busy.fetches++
    let done = false
    const end = () => { if (!done) { done = true; busy.fetches-- } }
    return fetch0.apply(this, args).then((r) => { r.clone().arrayBuffer().then(end, end); return r }, (e) => { end(); throw e })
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

/** A page's wait for its own work to be done (ticket 411): the console drawn, no region of it `aria-busy` (a read the
 *  page is waiting on: the list's, the counts', the actor's), every fetch answered in full, every event stream open,
 *  and then a frame and a task in which nothing changed on the page. A probe read before this saw the page mid-load:
 *  its reads' answers, arriving inside a click's window, made a dead control look live. The busy regions are the
 *  page's own word for it: between one read's answer and the next read the network is idle, and the page is not. */
const quiet = (page: Page) => page.evaluate(() => new Promise<void>((go) => {
  const busy = (window as unknown as { __walkBusy: { fetches: number; streams: Set<unknown> } }).__walkBusy
  const idle = () => document.querySelector("#console > *") !== null && document.querySelector('[aria-busy="true"]') === null &&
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
}))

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

/** Whether clicking control `i` of `page` changes the page, navigates, or sends a request, within 400 ms. */
const isLive = async (page: Page, i: number) => {
  let requested = false
  const onRequest = () => { requested = true }
  page.on("request", onRequest)
  const before = page.url()
  const mutated = await page.evaluate(([sel, n]) => new Promise<boolean>((go) => {
    const el = document.querySelectorAll(sel as string)[n as number] as HTMLElement | undefined
    if (el === undefined) return go(true)
    const seen = new MutationObserver(() => { seen.disconnect(); go(true) })
    seen.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    el.click()
    setTimeout(() => { seen.disconnect(); go(false) }, 400)
  }), [CONTROLS, i] as const).catch(() => true)
  page.off("request", onRequest)
  return mutated || requested || page.url() !== before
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
  readonly servers?: Servers
}

/** Starts the servers (unless given), opens the console's printed URL, and returns the walk. */
export const startWalk = async (options: WalkOptions = {}): Promise<Walk> => {
  const servers = options.servers ?? await startServers(options.dev)
  const browser = await launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.addInitScript(TRACK)
  if (options.initScript !== undefined) await context.addInitScript(options.initScript)
  const page = await context.newPage()
  const errors: Array<string> = [], writes: Array<string> = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => { if (r.method() !== "GET" && r.method() !== "HEAD") writes.push(`${r.method()} ${r.url()}`) })
  const proven = new Set<string>()
  const axed = new Set<string>()

  const dead = async (): Promise<ReadonlyArray<string>> => {
    const found = (await controlsOf(page)).filter((c) => !proven.has(c.sig))
    if (found.length === 0) return []
    const out: Array<string> = []
    for (const c of found) {
      if (c.hash) { out.push(c.sig); continue }
      const probe = await context.newPage()
      try {
        await probe.goto(page.url())
        await quiet(probe)
        const there = (await controlsOf(probe)).find((x) => x.sig === c.sig)
        if (there === undefined) continue // (this control is not reached by the address alone: left for a later step)
        if (await isLive(probe, there.i)) proven.add(c.sig)
        else out.push(c.sig)
      } finally { await probe.close() }
    }
    return out
  }
  const state = async (): Promise<PageState> => ({
    url: page.url(),
    history: await page.evaluate(() => history.length),
    errors: [...errors],
    dead: await dead(),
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

  await page.goto(servers.web.url)
  await page.locator("#console > *").first().waitFor()
  await settle(page)
  let last = await state()
  if (last.errors.length > 0 || last.dead.length > 0) throw new Error(`on load: ${judge("load", { ...last, errors: [] }, last).join("; ")}`)
  await axeIfNew()

  const press = async (key: string) => {
    const before = last
    await page.keyboard.press(key)
    await settle(page)
    const after = await state()
    last = after
    const failures = judge(key, before, after)
    if (failures.length > 0) throw new Error(failures.join("\n"))
    await axeIfNew()
  }
  return {
    servers, browser, context, page, press, state, axe,
    close: async () => { await browser.close(); if (options.servers === undefined) await servers.stop() }
  }
}
