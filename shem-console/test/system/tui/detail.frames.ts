// Ticket 347, system (the real TUI on Bun, per #333): the terminal's actor detail over #331's fixture, each frame kept
// to the fit rule as it is captured (frames.ts). A cart opens at 80×24, 120×30 and 140×40: its header as inspected
// (the status, the title, the turn), the tab strip with every digit, State shown. Where the detail has fewer than 120
// columns inside its border (at 80 and 120, and beside the list at 140) the header folds behind `⋯` and More; each
// of `1` to `9` selects its tab, a tab the terminal does not draw yet naming its ticket.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { TERMINAL_LATER } from "../../../src/core/actor-screen.ts"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { GUIDE_TABS } from "../../../src/core/trouble.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture, cart: string
beforeAll(async () => {
  fx = await startTuiFixture()
  cart = (JSON.parse(fx.dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
}, 90_000)
afterAll(async () => { await fx?.stop() }, 30_000)

const run = <A>(body: Effect.Effect<A, any, any>) => Effect.runPromise(body.pipe(Effect.provide(fx.layer), Effect.scoped) as Effect.Effect<A>)
const lines = (frame: string) => frame.split("\n")

for (const [width, height] of [[80, 24], [120, 30], [140, 40]] as const) {
  test(`at ${width}×${height}: the header as inspected, folded, the strip, and each tab by its digit`, async () => {
    const frames = await run(Effect.gen(function*() {
      const f = yield* mountFrames({ width, height, start: [Screen.Actors({}), Screen.Actor({ type: "cart", key: cart })] })
      const state = yield* f.until((s) => s.includes("State after turn") && s.includes("connected"), "the State tab")
      const tabs: Array<readonly [(typeof GUIDE_TABS)[number], string]> = []
      // (State is shown: 2 to 9, then 1 back to it; a digit that changes nothing fails below)
      for (const [i, tab] of [...GUIDE_TABS.entries()].slice(1).concat([[0, "state"]])) {
        yield* f.press(String(i + 1))
        const later = TERMINAL_LATER[tab]
        tabs.push([tab, yield* f.until((s) => new RegExp(`\\[${i + 1}( ${copy.tabs[tab].slice(0, 3)})?`).test(s)
          && (later === undefined || s.includes(`ticket ${later}`)), `${tab} selected`)])
      }
      return { state, tabs, unhandled: f.unhandled }
    }))
    const title = lines(frames.state).find((l) => l.includes(`cart ${cart.slice(0, 8)}`) && l.includes(copy.actor.asInspected)) ?? ""
    assert.ok(title !== "", `the status as inspected beside the title:\n${frames.state}`)
    const head = lines(frames.state).find((l) => /│turn \d/.test(l)) ?? ""
    assert.ok(head.includes("⋯ 2") && head.includes(copy.actor.more), `folded below 120 columns inside the border:\n${frames.state}`)
    const strip = lines(frames.state).find((l) => /\[1/.test(l)) ?? ""
    for (let d = 1; d <= 9; d++) assert.ok(strip.includes(String(d)), `digit ${d} in the strip: ${strip}`)
    // (ticket 528: State's name whole, and each other label its whole name or its digit alone, never a word cut)
    assert.ok(strip.includes(`[1 ${copy.tabs.state}]`), `State whole in the strip at ${width}: ${strip}`)
    for (const [, d, name] of strip.matchAll(/(\d)(?: ([A-Za-z]+))?/g)) {
      const whole = copy.tabs[GUIDE_TABS[Number(d) - 1]!]
      assert.ok(name === undefined || name === whole, `at ${width}: "${name}" is ${whole} cut, in ${strip}`)
    }
    for (const [tab, frame] of frames.tabs) {
      const later = TERMINAL_LATER[tab]
      if (later !== undefined) assert.ok(frame.includes(`ticket ${later}`), `${tab} names ticket ${later}:\n${frame}`)
    }
    assert.deepStrictEqual(frames.unhandled, [], "every digit changed the frame")
  }, 90_000)
}
