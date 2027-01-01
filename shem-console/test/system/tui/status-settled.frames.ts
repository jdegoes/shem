// Ticket 451, system (on Bun): the status line's law. Once a screen has settled, no capability on it reads `…`
// ("still asking"): a screen that opens no events stream says nothing about events, and one that opens a stream says
// what it answered. Every screen the router has, at 80×24, through the frames helper; it failed first on Connect.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture, cart: string
beforeAll(async () => {
  fx = await startTuiFixture()
  cart = (JSON.parse(fx.dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
}, 90_000)
afterAll(async () => { await fx?.stop() }, 30_000)

/** Each screen: how to start on it, and the frame that says it is drawn (fit.frames.ts's). */
const SCREENS: Record<Screen["_tag"], { readonly start: () => Screen; readonly drawn: RegExp }> = {
  Actors: { start: () => Screen.Actors({}), drawn: /5 actors/ },
  ActorsOfType: { start: () => Screen.ActorsOfType({ type: "cart" }), drawn: /2 actors/ },
  Actor: { start: () => Screen.Actor({ type: "cart", key: cart }), drawn: /turn \d+[\s\S]*owner-/ },
  Events: { start: () => Screen.Events(), drawn: /Waiting for the first event/ },
  Connect: { start: () => Screen.Connect(), drawn: /Connections are on the web console/ },
  Deploys: { start: () => Screen.Deploys({}), drawn: /Deploys is on the web console/ },
  Overview: { start: () => Screen.Overview(), drawn: /5 actors on local/ }
}

/** A capability on the status line that reads "still asking". */
const ASKING = new RegExp(`\\b(?:events|journal|writes) ${copy.frame.unknown}`)
/** The status line's writes item: the line is drawn. */
const WRITES = new RegExp(`writes (?:${copy.frame.on}|${copy.frame.off})`)
/** How long a screen may take to settle once drawn: a stream asked answers within it. */
const SETTLE_MS = 5_000

test("the screens covered are the router's", () => {
  assert.deepEqual(Object.keys(SCREENS).sort(), Object.keys(Screen.cases).sort())
})

for (const [name, screen] of Object.entries(SCREENS))
  test(`${name} at 80×24: once settled, no capability reads ${copy.frame.unknown}`, async () => {
    const { settled, frame } = await Effect.runPromise(Effect.gen(function*() {
      const connection = name === "Overview" ? { connection: { name: "local", url: fx.dev.url, types: [...fx.dev.types], production: false } } : {}
      const f = yield* mountFrames({ width: 80, height: 24, colour: "256", start: [screen.start()], ...connection })
      let frame = yield* f.until((s) => screen.drawn.test(s) && s.includes("connected") && WRITES.test(s), `${name} drawn, its status line too`)
      // (polled here, not by `until`, which dies: the last frame is the failure's message)
      for (const end = Date.now() + SETTLE_MS; ASKING.test(frame) && Date.now() < end;) {
        yield* Effect.sleep("50 millis")
        frame = yield* f.frame
      }
      return { settled: !ASKING.test(frame), frame }
    }).pipe(Effect.provide(fx.layer), Effect.scoped) as Effect.Effect<{ settled: boolean; frame: string }>)
    assert.ok(settled, `${name}: a capability still reads ${copy.frame.unknown} ${SETTLE_MS} ms after it was drawn:\n${frame}`)
  }, 60_000)
