// Ticket 332, system: the walk helper proves itself (test/system/web/walk.ts). A clean walk over the real
// `shem console --web` passes; a planted dead control, a page error, an axe violation and a key that writes on its own
// each fail the walk. Each fault is planted in the page by an init script, never in the console's sources.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { PACKAGE } from "../../fixture/shem-dev.ts"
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

  it("controls a fresh load does not draw cost one probe load a read, all in one probe page (#572)", async () => {
    // (`j` draws five buttons in the page alone, where a fresh load does not draw them: a fresh load finds all five
    //  missing at once, not one load each, and no probe opens a page of its own)
    const five = `window.addEventListener("keydown", (e) => {
      if (e.key !== "j" || document.querySelector("#planted-five") !== null) return
      const d = document.createElement("div"); d.id = "planted-five"
      for (let n = 0; n < 5; n++) { const b = document.createElement("button"); b.textContent = "Step " + n; b.onclick = () => b.setAttribute("data-hit", "1"); d.append(b) }
      document.body.prepend(d)
    })`
    const cost = async (plant: string | undefined) => {
      const walk = await startWalk({ servers, ...(plant === undefined ? {} : { initScript: plant }) })
      try {
        await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
        let opened = 0
        walk.context.on("page", () => { opened++ })
        const before = walk.probes()
        await walk.press("j")
        return { loads: walk.probes() - before, opened }
      } finally { await walk.close() }
    }
    const clean = await cost(undefined), planted = await cost(five)
    assert.isAtMost(planted.loads, clean.loads + 1, `five controls no load draws cost ${planted.loads - clean.loads} probe loads beyond the clean walk's ${clean.loads}`)
    assert.isAtMost(planted.opened, 1, `the probes of one key opened ${planted.opened} pages`)
  }, 120_000)

  it("a probe after one that set sessionStorage and window.name sees neither (#572)", async () => {
    // (one probe page is one tab: what "Mark" leaves in it must not make "Check", live in a fresh tab, read as dead)
    const plant = whenDrawn(`() => {
      const d = document.createElement("div")
      const mark = document.createElement("button"); mark.textContent = "Mark"
      mark.onclick = () => { sessionStorage.setItem("planted-mark", "1"); window.name = "planted-mark"; mark.setAttribute("data-hit", "1") }
      const check = document.createElement("button"); check.textContent = "Check"
      check.onclick = () => { if (sessionStorage.getItem("planted-mark") === null && window.name !== "planted-mark") check.setAttribute("data-hit", "1") }
      d.append(mark, check); document.body.prepend(d)
    }`)
    assert.strictEqual(await failureOf(plant, ["j"]), undefined)
  }, 120_000)

  it("a failed case keeps its walks' traces in its folder: one that times out while its walk closes, one of two walks (#572, #588)", () => {
    // (the two failing cases run in a child vitest of their own, with the artifacts on and in a folder of its own, so
    //  nothing of them, their settings or a body run past its bound, reaches another case)
    const dir = mkdtempSync(join(tmpdir(), "walk-artifacts-"))
    try {
      const run = spawnSync(process.execPath, [join(PACKAGE, "node_modules", "vitest", "vitest.mjs"), "run", "--project", "web", "test/system/web/artifacts-plant.walk.ts"], {
        cwd: PACKAGE, encoding: "utf8", timeout: 150_000,
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", SHEM_CONSOLE_PLANT_ARTIFACTS: "1", SHEM_CONSOLE_WALK_ARTIFACTS: "1", SHEM_CONSOLE_WALK_ARTIFACTS_DIR: dir, SHEM_CONSOLE_WALK_TRACE: "all" }
      })
      const out = `${run.stdout}\n${run.stderr}`
      assert.strictEqual(run.status, 1, `the plant's two cases fail, by design:\n${out.slice(-3000)}`)
      // (the exit is the plants' own: its two cases failed, and nothing else ran or failed)
      assert.match(out, /Tests\s+2 failed \(2\)/, `the child ran the two planted cases and both failed:\n${out.slice(-3000)}`)
      for (const name of ["a case that times out while its walk closes", "a case of two walks"])
        assert.match(out, new RegExp(`FAIL .*artifacts-plant\\.walk\\.ts > .* > ${name}`), `${name}: failed`)
      assert.notMatch(out, /ENOENT/, "no failure handler throws on its own bookkeeping")
      const names = readdirSync(dir).sort()
      assert.deepStrictEqual(names.filter((n) => n.includes(".pending-")), [], `left pending: ${names.join(", ")}`)
      const folder = (part: string) => names.find((n) => n.includes(part) && !n.endsWith(".zip"))
      const timedOut = folder("times-out-while-its-walk-closes"), two = folder("two-walks")
      assert.ok(timedOut !== undefined && two !== undefined, `the cases' folders: ${names.join(", ")}`)
      assert.include(readdirSync(join(dir, timedOut)), "trace.zip", "#572: the timed-out case's trace is in its folder")
      assert.deepStrictEqual(readdirSync(join(dir, two)).sort(), ["failed-2.png", "failed.png", "trace-2.zip", "trace.zip"], "#588: both walks' files")
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 180_000)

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
