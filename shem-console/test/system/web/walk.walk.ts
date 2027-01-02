// Ticket 332, system: the walk helper proves itself (test/system/web/walk.ts). A clean walk over the real
// `shem console --web` passes; a planted dead control, a page error, an axe violation and a key that writes on its own
// each fail the walk. Each fault is planted in the page by an init script, never in the console's sources.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { PACKAGE } from "../../fixture/shem-dev.ts"
import { overflowOf, PLANT_CLOSING_MS, PLANT_TWO_WALKS_MS, scaled, type Servers, startServers, startWalk } from "./walk.ts"

let servers: Servers
beforeAll(async () => { servers = await startServers() }, scaled(120_000))
afterAll(async () => { await servers?.stop() }, scaled(30_000))

/** Runs `steps` in a walk with `plant` as its init script; the failure it ends with, or `undefined`. */
const failureOf = async (plant: string | undefined, steps: ReadonlyArray<string>, more: { readonly notJudged?: string; readonly selfChanging?: string } = {}): Promise<string | undefined> => {
  let walk
  try {
    walk = await startWalk({ servers, ...more, ...(plant === undefined ? {} : { initScript: plant }) })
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
  }, scaled(120_000))

  it("a planted dead control fails the walk", async () => {
    const plant = whenDrawn(`() => { const b = document.createElement("button"); b.textContent = "Retry everything"; document.body.prepend(b) }`)
    assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: button "Retry everything"/)
  }, scaled(120_000))

  it("a planted dead control fails the walk when every answer reaches the page late (#411)", async () => {
    // (each answer held 300 ms in the page, after the network: the page is still loading while the network is idle,
    // as a loaded runner's is; a probe that read it then found no control yet, or saw a read's answer as a click's)
    const late = `const f = window.fetch; window.fetch = (...a) => f(...a).then((r) => new Promise((go) => setTimeout(() => go(r), 300)))`
    const plant = `${late}\n${whenDrawn(`() => { const b = document.createElement("button"); b.textContent = "Retry everything"; document.body.prepend(b) }`)}`
    assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: button "Retry everything"/)
  }, scaled(120_000))

  it("a dead control the address draws only later is still caught: unreached once is not unreached for good (#549)", async () => {
    // (`j` draws a dead button in the page alone, where a fresh load does not draw it; `k` sets a stored flag, after
    //  which every load draws it: the walk must probe it again, since what a load draws has changed)
    const add = `() => { if (document.querySelector("#planted-dead") === null) { const b = document.createElement("button"); b.id = "planted-dead"; b.textContent = "Retry everything"; document.body.prepend(b) } }`
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "j") (${add})(); if (e.key === "k") localStorage.setItem("planted-dead", "1") })
${whenDrawn(`() => { if (localStorage.getItem("planted-dead") === "1") (${add})() }`)}`
    assert.match(await failureOf(plant, ["j", "k"]) ?? "", /dead controls: button "Retry everything"/)
  }, scaled(120_000))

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
  }, scaled(120_000))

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
  }, scaled(120_000))

  it("a failed case keeps its walks' traces in its folder: one that times out while its walk closes, one of two walks (#572, #588)", () => {
    // (the two failing cases run in a child vitest of their own, with the artifacts on and in a folder of its own, so
    //  nothing of them, their settings or a body run past its bound, reaches another case)
    const dir = mkdtempSync(join(tmpdir(), "walk-artifacts-"))
    try {
      const run = spawnSync(process.execPath, [join(PACKAGE, "node_modules", "vitest", "vitest.mjs"), "run", "--project", "web", "test/system/web/artifacts-plant.walk.ts"], {
        cwd: PACKAGE, encoding: "utf8", timeout: scaled(120_000 + 30_000) + PLANT_CLOSING_MS + PLANT_TWO_WALKS_MS,
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", SHEM_CONSOLE_PLANT_ARTIFACTS: "1", SHEM_CONSOLE_WALK_ARTIFACTS: "1", SHEM_CONSOLE_WALK_ARTIFACTS_DIR: dir, SHEM_CONSOLE_WALK_TRACE: "all" }
      })
      const out = `${run.stdout}\n${run.stderr}`
      assert.strictEqual(run.status, 1, `the plant's two cases fail, by design:\n${out.slice(-3000)}`)
      // (the exit is the plants' own: its two cases failed, and nothing else ran or failed)
      assert.match(out, /Tests\s+2 failed \(2\)/, `the child ran the two planted cases and both failed:\n${out.slice(-3000)}`)
      // (ticket 615: why each planted case failed, not only that it did: the first by its own 10 s bound, the second by
      //  its own throw. The child's words for each, and its walks' lines, are printed, so a run's log shows the cause)
      const why = (name: string) => {
        const lines = out.split("\n"), at = lines.findIndex((l) => new RegExp(`FAIL .*artifacts-plant\\.walk\\.ts > .* > ${name}`).test(l))
        return at < 0 ? undefined : lines.slice(at + 1).find((l) => l.trim() !== "")?.trim()
      }
      const closingWhy = why("a case that times out while its walk closes"), twoWhy = why("a case of two walks")
      console.log(`[artifacts plant] the timed-out case: ${closingWhy}; the case of two walks: ${twoWhy}\n${out.split("\n").filter((l) => l.startsWith("[walk]")).join("\n")}`)
      assert.match(closingWhy ?? "", new RegExp(`Test timed out in ${PLANT_CLOSING_MS}ms`), `the timed-out case failed by its own ${PLANT_CLOSING_MS} ms bound (PLANT_CLOSING_MS):\n${out.slice(-3000)}`)
      assert.notMatch(twoWhy ?? "", /timed out/, `the case of two walks ran past its ${PLANT_TWO_WALKS_MS} ms bound (PLANT_TWO_WALKS_MS), so its files say nothing of 588: ${twoWhy}`)
      assert.match(twoWhy ?? "", /the case fails after both walks closed/, `the case of two walks failed by its own throw, after both walks closed:\n${out.slice(-3000)}`)
      assert.notMatch(out, /ENOENT/, "no failure handler throws on its own bookkeeping")
      const names = readdirSync(dir).sort()
      assert.deepStrictEqual(names.filter((n) => n.includes(".pending-")), [], `left pending: ${names.join(", ")}`)
      const folder = (part: string) => names.find((n) => n.includes(part) && !n.endsWith(".zip"))
      const timedOut = folder("times-out-while-its-walk-closes"), two = folder("two-walks")
      assert.ok(timedOut !== undefined && two !== undefined, `the cases' folders: ${names.join(", ")}`)
      assert.include(readdirSync(join(dir, timedOut)), "trace.zip", "#572: the timed-out case's trace is in its folder")
      assert.deepStrictEqual(readdirSync(join(dir, two)).sort(), ["failed-2.png", "failed.png", "trace-2.zip", "trace.zip"], "#588: both walks' files")
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, scaled(120_000 + 60_000) + PLANT_CLOSING_MS + PLANT_TWO_WALKS_MS)

  // (#589: a control that changes nothing in 400 ms gets a second look before it is dead. Each plant draws its
  //  controls as the console first draws, so a fresh load draws them too, and the probe clicks them there)
  const drawn = (body: string) => whenDrawn(`() => { const d = document.createElement("div"); d.id = "planted-589"; (${body})(d); document.body.prepend(d) }`)
  const later = `(d) => { const b = document.createElement("button"); b.textContent = "Later"; b.onclick = () => setTimeout(() => { const p = document.createElement("p"); p.textContent = "done"; d.append(p) }, 1000); d.append(b) }`
  const nothing = `(d) => { const b = document.createElement("button"); b.textContent = "Nothing"; d.append(b) }`

  it("a control whose effect comes 1 s after its click is live (#589)", async () => {
    assert.strictEqual(await failureOf(drawn(later), ["j"]), undefined)
  }, scaled(120_000))

  it("a page that changes by itself while the second look watches: not judged, a failure unless the case opts in (#589)", async () => {
    // ("Nothing" changes nothing but a stored flag; once it is set, every load ticks a counter outside any live region)
    const plant = drawn(`(d) => {
      const b = document.createElement("button"); b.textContent = "Nothing"; b.onclick = () => localStorage.setItem("planted-tick", "1"); d.append(b)
      if (localStorage.getItem("planted-tick") === "1") { const t = document.createElement("span"); d.append(t); let n = 0; setInterval(() => { t.textContent = String(++n) }, 300) }
    }`)
    const failed = await failureOf(plant, ["j"]) ?? ""
    assert.match(failed, /not judged.*button "Nothing" \(by itself, the page changed span/)
    // (the counter is not in a live region: the walk names it, for the page to mark)
    assert.match(failed, /change by themselves outside every live region \(mark them\): span/)
    assert.match(await failureOf(plant, ["j"], { notJudged: "the plant's counter ticks by itself" }) ?? "", /\(mark them\): span/)
    const why = "the plant's counter ticks by itself"
    assert.strictEqual(await failureOf(plant, ["j"], { notJudged: why, selfChanging: why }), undefined)
  }, scaled(180_000))

  it("a marked region that changes by itself: a control whose effect comes 1 s later outside it is live, and a dead one is dead (#589)", async () => {
    const ticking = `(d) => { const r = document.createElement("div"); r.setAttribute("data-live-region", ""); d.append(r); let n = 0; setInterval(() => { r.textContent = String(++n) }, 200) }`
    assert.strictEqual(await failureOf(drawn(`(d) => { (${ticking})(d); (${later})(d) }`), ["j"]), undefined)
    const failed = await failureOf(drawn(`(d) => { (${ticking})(d); (${later})(d); (${nothing})(d) }`), ["j"]) ?? ""
    assert.match(failed, /dead controls: button "Nothing"/)
    assert.notMatch(failed, /Later/)
  }, scaled(180_000))

  it("a timer quiet while the second look watches, ticking in its click window, proves nothing: a dead control beside it is dead (#589)", async () => {
    // (the timer starts 2.5 s after each load: after the 2 s no-click watch, inside the click window)
    const plant = drawn(`(d) => {
      const t = document.createElement("span"); t.setAttribute("role", "timer"); d.append(t)
      setTimeout(() => { let n = 0; setInterval(() => { t.textContent = String(++n) }, 200) }, 2500)
      ;(${nothing})(d)
    }`)
    assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: button "Nothing"/)
  }, scaled(120_000))

  it("a click that asks to leave before it settles: the probe's next load waits for that navigation, and neither cuts the other (#589)", async () => {
    // (the page is busy until it assigns the address, as the console's connection switch is until its answer, so
    //  quiet returns as the next document begins to load; its address keeps the walk's connection)
    const plant = drawn(`(d) => {
      const b = document.createElement("button"); b.textContent = "Switch"
      b.onclick = () => {
        d.setAttribute("aria-busy", "true")
        setTimeout(() => { const u = new URL(location.href); u.searchParams.set("planted", String(Date.now())); location.assign(u.href); d.removeAttribute("aria-busy") }, 300)
      }
      d.append(b)
    }`)
    assert.strictEqual(await failureOf(plant, ["j", "k", "j"]), undefined)
  }, scaled(180_000))

  it("a click that asks for no navigation: the probe's navigation step is at most one read, and waits for nothing (#589)", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await walk.press("j")
      // (the test app's links navigate, and their steps wait; every other step is one read, or none on a page just
      //  opened. Its time is printed, not judged: a fixed 100 ms failed on CI's Intel Firefox at 115 ms, a slow read
      //  and no wait, run 53270300205)
      const { none } = walk.navigationSteps()
      assert.isAbove(none.length, 0)
      console.log(`[walk] navigation steps with none: ${none.length}, slowest ${Math.round(Math.max(...none.map((s) => s.ms)))} ms`)
      assert.deepStrictEqual(none.filter((s) => s.waits > 0 || s.reads > 1).map((s) => `${s.reads} reads, ${s.waits} waits`), [], "a step the page asked no navigation of waited")
    } finally { await walk.close() }
  }, scaled(120_000))

  it("a click that asks to leave just after it settles: the probe's next load and that navigation (#589, the late form)", async () => {
    // (the page clears its busy mark, then assigns the address 150 ms later: after quiet returns, as the probe's next
    //  load begins)
    const plant = drawn(`(d) => {
      const b = document.createElement("button"); b.textContent = "Switch"
      b.onclick = () => {
        d.setAttribute("aria-busy", "true")
        setTimeout(() => { d.removeAttribute("aria-busy"); setTimeout(() => { const u = new URL(location.href); u.searchParams.set("planted", String(Date.now())); location.assign(u.href) }, 150) }, 300)
      }
      d.append(b)
    }`)
    assert.strictEqual(await failureOf(plant, ["j", "k", "j"]), undefined)
  }, scaled(180_000))

  it("a control whose only effect is a title change is dead: a tooltip is not on the page (#589)", async () => {
    const plant = drawn(`(d) => { const b = document.createElement("button"); b.textContent = "Retitle"; b.onclick = () => { b.title = String(Date.now()) }; d.append(b) }`)
    assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: button "Retitle"/)
  }, scaled(120_000))

  it("a control whose only effect is a role=status message, with no request and no navigation, is live (#589)", async () => {
    const plant = drawn(`(d) => {
      const s = document.createElement("div"); s.setAttribute("role", "status"); d.append(s)
      const b = document.createElement("button"); b.textContent = "Copy link"; b.onclick = () => { s.textContent = "copied" }; d.append(b)
    }`)
    assert.strictEqual(await failureOf(plant, ["j"]), undefined)
  }, scaled(120_000))

  it("a page error fails the walk", async () => {
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "j") setTimeout(() => { throw new Error("a planted page error") }) })`
    assert.match(await failureOf(plant, ["j"]) ?? "", /a page error: a planted page error/)
  }, scaled(120_000))

  it("an axe violation fails the walk", async () => {
    const plant = whenDrawn(`() => { const i = document.createElement("img"); i.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw="; i.width = 20; i.height = 20; document.querySelector("main").append(i) }`, "main")
    assert.match(await failureOf(plant, []) ?? "", /axe: image-alt/)
  }, scaled(120_000))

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
  }, scaled(120_000))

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
    }, scaled(120_000))
  }

  it("overflowOf says none past the viewport where nothing is", async () => {
    const walk = await startWalk({ servers })
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await walk.page.setViewportSize({ width: 800, height: 800 })
      await walk.page.locator(".frame.narrow").waitFor()
      assert.deepStrictEqual(await overflowOf(walk.page), { scrollWidth: 800, widest: "none past the viewport" })
    } finally { await walk.close() }
  }, scaled(120_000))

  it("a key that writes on its own fails the walk", async () => {
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "d") fetch("/shem/counter", { method: "POST", body: "{}" }) })`
    assert.match(await failureOf(plant, ["d"]) ?? "", /d: a single-letter key wrote on its own: POST/)
  }, scaled(120_000))
})
