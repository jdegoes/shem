// Ticket 475, system (on Bun): the key-hint law in the terminal (decision 1230), beside the status line's (decision
// 1190). No key hint is shown whose action cannot happen on the screen as it is. Every screen the router has, at
// 80×24, through the frames helper, over a `shem dev` app with no actors, where each list shows nothing: the key line
// offers no key that acts on a row; Connect and Deploys, which point to the web here, offer back alone. The web's twin
// is test/system/web/key-hints.walk.ts.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { nothingShown, offered, ON_LIST, ON_ROWS } from "../../../src/core/hints.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture
beforeAll(async () => { fx = await startTuiFixture({ gated: true, seed: { counters: 0, carts: 0 } }) }, 90_000)
afterAll(async () => { await fx?.stop() }, 30_000)

type Table = ReadonlyArray<readonly [string, string]>
const hint = ([k, label]: readonly [string, string]) => `${k} ${label}`
/** The hints a screen may draw, and those it must not with nothing shown: each table's, less what `offered` keeps. */
const dead = (table: Table, needs: typeof ON_ROWS): Table => {
  const kept = offered(table, nothingShown, needs)
  return table.filter((h) => !kept.includes(h))
}

/** Each screen: how to start on it, the frame that says it is drawn, the hints it must not draw, and one it must. */
const SCREENS: Record<Screen["_tag"], { readonly start: () => Screen; readonly drawn: RegExp; readonly not: Table; readonly has: string }> = {
  Actors: { start: () => Screen.Actors({}), drawn: /0 actors|No actors/, not: dead(copy.tui.actors.keys, ON_LIST), has: hint(copy.tui.actors.keys[2]) },
  ActorsOfType: { start: () => Screen.ActorsOfType({ type: "cart" }), drawn: /0 actors|No actors/, not: dead(copy.tui.actors.keys, ON_LIST), has: hint(copy.tui.actors.keys[2]) },
  // (no such actor: its keys act on the detail shown, whatever it says)
  Actor: { start: () => Screen.Actor({ type: "cart", key: "create:none" }), drawn: /cart/, not: [], has: "esc" },
  Events: { start: () => Screen.Events(), drawn: /Waiting for the first event/, not: dead(copy.keys.tail, ON_ROWS), has: hint(copy.keys.tail[0]) },
  Connect: { start: () => Screen.Connect(), drawn: /Connections are on the web console/, not: copy.tui.actors.keys, has: hint(copy.keys.back[0]) },
  Overview: { start: () => Screen.Overview(), drawn: /on local/, not: [], has: hint(copy.tui.overview.keys[0]) },
  Deploys: { start: () => Screen.Deploys({}), drawn: /Deploys is on the web console/, not: copy.tui.actors.keys, has: hint(copy.keys.back[0]) }
}

const WRITES = new RegExp(`writes (?:${copy.frame.on}|${copy.frame.off})`)

test("the screens covered are the router's", () => {
  assert.deepEqual(Object.keys(SCREENS).sort(), Object.keys(Screen.cases).sort())
})

for (const [name, screen] of Object.entries(SCREENS))
  test(`${name} at 80×24, nothing shown: no key whose action cannot happen`, async () => {
    const frame = await Effect.runPromise(Effect.gen(function*() {
      const connection = name === "Overview" ? { connection: { name: "local", url: fx.dev.url, types: [...fx.dev.types], production: false } } : {}
      const f = yield* mountFrames({ width: 80, height: 24, colour: "256", start: [screen.start()], ...connection })
      let frame = yield* f.until((s) => screen.drawn.test(s) && s.includes("connected") && WRITES.test(s), `${name} drawn, its status line too`)
      // (what a list shows is told once it has read: the frame is read once it has held for a second)
      for (let held = 0, end = Date.now() + 10_000; held < 4 && Date.now() < end;) {
        yield* Effect.sleep("250 millis")
        const now = yield* f.frame
        held = now === frame ? held + 1 : 0
        frame = now
      }
      return frame
    }).pipe(Effect.provide(fx.layer), Effect.scoped) as Effect.Effect<string>)
    // (the key line is the frame's second)
    const keys = frame.split("\n")[1] ?? ""
    for (const h of screen.not) assert.ok(!keys.includes(hint(h)), `${name}: the key line offers "${hint(h)}", which cannot happen:\n${frame}`)
    assert.ok(keys.includes(screen.has), `${name}: the key line lacks "${screen.has}":\n${frame}`)
  }, 60_000)
