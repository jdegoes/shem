// Ticket 332, system: the walk helper proves itself (test/system/web/walk.ts). A clean walk over the real
// `shem console --web` passes; a planted dead control, a page error, an axe violation and a key that writes on its own
// each fail the walk. Each fault is planted in the page by an init script, never in the console's sources.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { overflowOf, type Servers, startServers, startWalk } from "./walk.ts"

let servers: Servers
beforeAll(async () => { servers = await startServers() }, 120_000)
afterAll(async () => { await servers?.stop() }, 30_000)

/** Runs `steps` in a walk with `plant` as its init script; the failure it ends with, or `undefined`. */
const failureOf = async (plant: string | undefined, steps: ReadonlyArray<string>): Promise<string | undefined> => {
  let walk
  try {
    walk = await startWalk({ servers, ...(plant === undefined ? {} : { initScript: plant }) })
    await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
    for (const key of steps) await walk.press(key)
    return undefined
  } catch (e) { return (e as Error).message } finally { await walk?.close() }
}

/** As the console first draws `selector` (default: anything), run `body` (a function's source) in the page: in the
 *  same task as the draw, so no read of the drawn page can come before the plant (ticket 411). */
const whenDrawn = (body: string, selector = "#console > *") => `
  window.addEventListener("DOMContentLoaded", () => {
    const root = document.querySelector("#console")
    // (a page without the console: on Firefox the script also runs in one, and planting there is a page error)
    if (root === null) return
    const there = () => document.querySelector(${JSON.stringify(selector)}) !== null
    if (there()) return (${body})()
    const drawn = new MutationObserver(() => { if (there()) { drawn.disconnect(); (${body})() } })
    drawn.observe(root, { childList: true, subtree: true })
  })`

describe("the walk helper", () => {
  it("a clean walk passes: list, open, both tabs, back", async () => {
    assert.strictEqual(await failureOf(undefined, ["j", "Enter", "2", "1", "Escape"]), undefined)
  }, 120_000)

  it("a planted dead control fails the walk", async () => {
    const plant = whenDrawn(`() => { const b = document.createElement("button"); b.textContent = "Retry everything"; document.body.prepend(b) }`)
    assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: button "Retry everything"/)
  }, 120_000)

  it("a planted dead control fails the walk when every answer reaches the page late (#411)", async () => {
    // (each answer held 300 ms in the page, after the network: the page is still loading while the network is idle,
    // as a loaded runner's is; a probe that read it then found no control yet, or saw a read's answer as a click's)
    const late = `const f = window.fetch; window.fetch = (...a) => f(...a).then((r) => new Promise((go) => setTimeout(() => go(r), 300)))`
    const plant = `${late}\n${whenDrawn(`() => { const b = document.createElement("button"); b.textContent = "Retry everything"; document.body.prepend(b) }`)}`
    assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: button "Retry everything"/)
  }, 120_000)

  it("a dead control the address draws only later is still caught: unreached once is not unreached for good (#549)", async () => {
    // (`j` draws a dead button in the page alone, where a fresh load does not draw it; `k` sets a stored flag, after
    //  which every load draws it: the walk must probe it again, since what a load draws has changed)
    const add = `() => { if (document.querySelector("#planted-dead") === null) { const b = document.createElement("button"); b.id = "planted-dead"; b.textContent = "Retry everything"; document.body.prepend(b) } }`
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "j") (${add})(); if (e.key === "k") localStorage.setItem("planted-dead", "1") })
${whenDrawn(`() => { if (localStorage.getItem("planted-dead") === "1") (${add})() }`)}`
    assert.match(await failureOf(plant, ["j", "k"]) ?? "", /dead controls: button "Retry everything"/)
  }, 120_000)

  it("a page error fails the walk", async () => {
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "j") setTimeout(() => { throw new Error("a planted page error") }) })`
    assert.match(await failureOf(plant, ["j"]) ?? "", /a page error: a planted page error/)
  }, 120_000)

  it("an axe violation fails the walk", async () => {
    const plant = whenDrawn(`() => { const i = document.createElement("img"); i.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw="; i.width = 20; i.height = 20; document.querySelector("main").append(i) }`, "main")
    assert.match(await failureOf(plant, []) ?? "", /axe: image-alt/)
  }, 120_000)

  it("overflowOf names the element that runs past the window, not one its box clips: planted boxes at 800px", async () => {
    // (an 820 px box on the body widens the page; a 900 px one inside a box that clips it does not, and is not named)
    const plant = whenDrawn(`() => {
      const d = document.createElement("div"); d.className = "planted-wide"; d.textContent = "planted wide"; d.style.cssText = "position: absolute; left: 0; top: 0; width: 820px; height: 1px"; document.body.append(d)
      const clip = document.createElement("div"); clip.style.cssText = "position: absolute; left: 0; top: 0; width: 100px; height: 1px; overflow: hidden"
      const c = document.createElement("div"); c.className = "planted-clipped"; c.style.cssText = "width: 900px; height: 1px"; clip.append(c); document.body.append(clip)
    }`)
    const walk = await startWalk({ servers, initScript: plant })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await walk.page.setViewportSize({ width: 800, height: 800 })
      await walk.page.locator(".frame.narrow").waitFor()
      const over = await overflowOf(walk.page)
      assert.isAbove(over.scrollWidth, 800, "the planted box widens the page")
      assert.match(over.widest, /^div\.planted-wide right 820/, "and is the one named, not the clipped one")
      // (with its box and its text, so a red on CI says what it is without a screenshot)
      assert.include(over.widest, '(x 0, y 0, width 820, height 1) text "planted wide"')
    } finally { await walk.close() }
  }, 120_000)

  for (const [name, positioned, named] of [["escapes a clipping box that is not its containing block", false, true], ["is clipped by a clipping box that is its containing block", true, false]] as const) {
    it(`overflowOf: a 900px absolute box ${name}: ${named ? "named" : "not named"}`, async () => {
      // (a positioned wrapper holds a box that clips, ${positioned ? "positioned itself" : "not positioned"}, holding the
      //  absolute 900 px box; only where the clipping box is its containing block does it clip it)
      const plant = whenDrawn(`() => {
        const wrap = document.createElement("div"); wrap.style.cssText = "position: absolute; left: 0; top: 0; width: 100px; height: 1px"
        const clip = document.createElement("div"); clip.style.cssText = "width: 100px; height: 1px; overflow: hidden${positioned ? "; position: relative" : ""}"
        const c = document.createElement("div"); c.className = "planted-abs"; c.style.cssText = "position: absolute; left: 0; top: 0; width: 900px; height: 1px"
        clip.append(c); wrap.append(clip); document.body.append(wrap)
      }`)
      const walk = await startWalk({ servers, initScript: plant })
      try {
        await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
        await walk.page.setViewportSize({ width: 800, height: 800 })
        await walk.page.locator(".frame.narrow").waitFor()
        const over = await overflowOf(walk.page)
        if (named) {
          assert.isAbove(over.scrollWidth, 800, "the absolute box widens the page")
          assert.match(over.widest, /^div\.planted-abs right 900/, "and is named")
        } else assert.deepStrictEqual(over, { scrollWidth: 800, widest: "none past the viewport" })
      } finally { await walk.close() }
    }, 120_000)
  }

  it("overflowOf says none past the viewport where nothing is", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await walk.page.setViewportSize({ width: 800, height: 800 })
      await walk.page.locator(".frame.narrow").waitFor()
      assert.deepStrictEqual(await overflowOf(walk.page), { scrollWidth: 800, widest: "none past the viewport" })
    } finally { await walk.close() }
  }, 120_000)

  it("a key that writes on its own fails the walk", async () => {
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "d") fetch("/shem/counter", { method: "POST", body: "{}" }) })`
    assert.match(await failureOf(plant, ["d"]) ?? "", /d: a single-letter key wrote on its own: POST/)
  }, 120_000)
})
