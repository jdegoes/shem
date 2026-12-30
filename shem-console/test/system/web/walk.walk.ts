// Ticket 332, system: the walk helper proves itself (test/system/web/walk.ts). A clean walk over the real
// `shem console --web` passes; a planted dead control, a page error, an axe violation and a key that writes on its own
// each fail the walk. Each fault is planted in the page by an init script, never in the console's sources.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { type Servers, startServers, startWalk } from "./walk.ts"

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

/** Once the console has drawn, run `body` (a function's source) in the page. */
const whenDrawn = (body: string) => `
  window.addEventListener("DOMContentLoaded", () => {
    const go = () => document.querySelector("#console > *") ? (${body})() : setTimeout(go, 20)
    go()
  })`

describe("the walk helper", () => {
  it("a clean walk passes: list, open, both tabs, back", async () => {
    assert.strictEqual(await failureOf(undefined, ["j", "Enter", "2", "1", "Escape"]), undefined)
  }, 120_000)

  it("a planted dead control fails the walk", async () => {
    const plant = whenDrawn(`() => { const b = document.createElement("button"); b.textContent = "Retry everything"; document.body.prepend(b) }`)
    assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: button "Retry everything"/)
  }, 120_000)

  it("a page error fails the walk", async () => {
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "j") setTimeout(() => { throw new Error("a planted page error") }) })`
    assert.match(await failureOf(plant, ["j"]) ?? "", /a page error: a planted page error/)
  }, 120_000)

  it("an axe violation fails the walk", async () => {
    const plant = whenDrawn(`() => { const i = document.createElement("img"); i.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw="; i.width = 20; i.height = 20; document.querySelector("main").append(i) }`)
    assert.match(await failureOf(plant, []) ?? "", /axe: image-alt/)
  }, 120_000)

  it("a key that writes on its own fails the walk", async () => {
    const plant = `window.addEventListener("keydown", (e) => { if (e.key === "d") fetch("/shem/counter", { method: "POST", body: "{}" }) })`
    assert.match(await failureOf(plant, ["d"]) ?? "", /d: a single-letter key wrote on its own: POST/)
  }, 120_000)
})
