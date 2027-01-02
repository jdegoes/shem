// Ticket 332, system: every screen the core's router knows (the `Screen` cases of src/core/console.ts) is reached by
// a key from another screen in the real `shem console --web`, keyboard only, with the walk's per-step assertions on
// each step; and every Logic of the harness app (#330) is reached by keys from its picker. A screen the router gains
// fails here until its detector and keys are added below.
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import type { Page } from "playwright"
import { Screen } from "../../../src/core/console.ts"
import { NAMES } from "../../harness/logics.ts"
import { startHarness } from "../../harness/server.ts"
import type { Running } from "../../../src/web/server.ts"
import { launch, scaled, type Servers, startServers, startWalk } from "./walk.ts"

let servers: Servers, harness: Running
beforeAll(async () => {
  servers = await startServers()
  harness = await startHarness({ url: servers.dev.url, types: servers.dev.types, headers: servers.dev.headers, port: 0 })
}, scaled(120_000))
afterAll(async () => { await harness?.close(); await servers?.stop() }, scaled(30_000))

/** How a walk sees that each screen is shown. */
const DETECT: Record<Screen["_tag"], (page: Page) => Promise<boolean>> = {
  Actors: async (p) => (await p.locator('section[aria-label="Actors"]:not([hidden]) [role="grid"]').count()) === 1,
  ActorsOfType: async (p) => (await p.locator('section[aria-label="Actors: cart"]:not([hidden]) [role="grid"]').count()) === 1,
  Actor: async (p) => (await p.locator('[role="tablist"]').count()) === 1,
  Overview: async (p) => (await p.locator('section[aria-label="Overview"]').count()) === 1,
  Events: async (p) => (await p.locator('[role="grid"][aria-label="Events"]').count()) === 1 || (await p.getByText(/Waiting for the first event/).count()) > 0,
  Connect: async (p) => (await p.locator('section[aria-label="Connections"]').count()) === 1,
  Deploys: async (p) => (await p.locator('section.deploys').count()) === 1
}

describe("reach: every screen by a key", () => {
  it("the detectors cover every screen the router knows", () => {
    assert.deepStrictEqual(Object.keys(DETECT).sort(), Object.keys(Screen.cases).sort())
  })

  it("Actors, then an actor by Enter, back by Escape, Events and one type's actors by the palette", async () => {
    const walk = await startWalk({ servers })
    const reached = new Set<string>()
    const look = async () => { for (const [tag, on] of Object.entries(DETECT)) if (await on(walk.page)) reached.add(tag) }
    try {
      await walk.page.waitForFunction(() => document.querySelector('[role="grid"]')?.getAttribute("aria-rowcount") === "5")
      await look()
      for (const key of ["Enter", "Escape", ":", "e", "v", "e", "n", "t", "s", "Enter", ":", ..."actors cart".split(""), "Enter", ":", ..."overview".split(""), "Enter", ":", ..."deploys".split(""), "Enter", ":", ..."connect".split(""), "Enter"]) {
        // (letters typed into the palette's field are text, not keys: only the walk's own steps are judged)
        if (/^[a-z ]$/.test(key)) await walk.page.keyboard.press(key === " " ? "Space" : key)
        else await walk.press(key)
        await look()
      }
    } finally { await walk.close() }
    assert.deepStrictEqual([...reached].sort(), Object.keys(Screen.cases).sort())
  }, scaled(120_000))

  it("every Logic of the harness app, from its picker", async () => {
    const browser = await launch()
    try {
      const page = await browser.newPage()
      const reached: Array<string> = []
      for (const [i, name] of NAMES.entries()) {
        await page.goto(harness.url)
        await page.getByRole("listbox", { name: "logics" }).waitFor()
        for (let k = 0; k < i; k++) await page.keyboard.press("j")
        await page.keyboard.press("Enter")
        await page.locator(`[data-logic="${name}"]`).waitFor()
        reached.push(name)
      }
      assert.deepStrictEqual(reached, [...NAMES])
    } finally { await browser.close() }
  }, scaled(120_000))
})
