// Ticket 333, system (on Bun): every screen the TUI has (the core router's `Screen` cases), at 80×24, 120×30 and
// 140×40, in 256 colours, 16 colours and NO_COLOR, through the frames helper (each frame kept to the fit rule as it
// is captured), asserted on its facts and its colours: 256 draws by palette index with clay for focus; 16 uses no
// index past 15 and draws focus in reverse video; NO_COLOR draws no palette colour at all, its focus in reverse video,
// its statuses by glyph and word. The layout at 80×24 and 140 columns is kept as a snapshot (the data masked), to be
// reviewed when it changes.
import assert from "node:assert/strict"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { copy } from "../../../src/core/copy.ts"
import type { ColourMode } from "../../../src/core/options.ts"
import { INVERSE } from "./facts.ts"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture, cart: string
beforeAll(async () => {
  fx = await startTuiFixture()
  cart = (JSON.parse(fx.dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
}, 90_000)
afterAll(async () => { await fx?.stop() }, 30_000)

const SIZES = [[80, 24], [120, 30], [140, 40]] as const
const MODES: ReadonlyArray<ColourMode> = ["256", "16", "none"]

/** Each screen: how to start on it, and the frame that says it is drawn. */
const SCREENS: Record<Screen["_tag"], { readonly start: () => Screen; readonly drawn: RegExp }> = {
  Actors: { start: () => Screen.Actors({}), drawn: /5 actors/ },
  ActorsOfType: { start: () => Screen.ActorsOfType({ type: "cart" }), drawn: /2 actors/ },
  Actor: { start: () => Screen.Actor({ type: "cart", key: cart }), drawn: /turn \d+[\s\S]*owner-/ },
  Events: { start: () => Screen.Events(), drawn: /Waiting for the first event/ },
  Connect: { start: () => Screen.Connect(), drawn: /Connections are on the web console/ },
  // (the terminal's Overview, ticket 344: its headline once the counts are read)
  Overview: { start: () => Screen.Overview(), drawn: /5 actors on local/ },
  // (Deploys is the web's until #369, ticket 225: the terminal points there)
  Deploys: { start: () => Screen.Deploys({}), drawn: /Deploys is on the web console/ }
}

/** The layout without its data: keys, owners, times, dates and the state's values masked, each mask as wide as what it hides. Counts and
 *  the keys' digits stay (the seed makes them the same each run), so a wrong count or tab key changes the snapshot
 *  (ticket 339). */
const layout = (frame: string) => {
  const same = (m: string, by: string) => by.padEnd(m.length, by.at(-1)!).slice(0, m.length)
  return frame
    .replace(/(?:create|arg):[^\s│]*/g, (m) => same(m, "#"))
    .replace(/owner-[\w-]+/g, (m) => same(m, "#"))
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, (m) => same(m, "~"))
    .replace(/\d\d:\d\d:\d\d(?:\.\d+)?/g, (m) => same(m, "~"))
    .replace(/(?:just now|\d+ ?(?:s|min|h|d) ago|\d+[smhd] ago)/g, (m) => same(m, "~"))
    // (the fixture's port, which each run picks: ticket 344's Overview shows the connection's URL)
    .replace(/127\.0\.0\.1:\d+/g, (m) => `127.0.0.1:${same(m.slice(10), "#")}`)
    // (the state's values: which cart is first, and so what it holds, is not fixed by the seed)
    .replace(/(": )("[^"\n]*"|[^,\s│]+)/g, (_, colon: string, v: string) => colon + same(v, "~"))
}

/** The Overview's card heading that ends what the panel shows, if one does: the last row drawn in the panel (its
 *  more-below cue aside) a section's heading, with its content cut off below it (ticket 426). */
const headingCutOff = (frame: string): string | undefined => {
  const rows = frame.split("\n").filter((l) => l.startsWith("│")).map((l) => l.slice(1, l.indexOf("│", 1)).trimEnd())
  const drawn = rows.filter((r) => r.trim() !== "" && !r.includes(copy.tui.overview.moreBelow))
  const last = drawn.at(-1)
  return last !== undefined && /^ ─ .+ ─+$/.test(last) ? last.trim() : undefined
}

/** Whether every capability on the status line is known: none still reads `copy.frame.unknown` (ticket 450: the
 *  snapshot was read once on CI before the probe answered, as `events …`). Every screen is held to it: where no
 *  events stream is asked, as on Connect, the line leaves events out (ticket 451, decision 1190). */
const PENDING = ["events", "journal", "writes"].map((k) => `${k} ${copy.frame.unknown}`)
const capabilitiesKnown = (frame: string) => !PENDING.some((p) => frame.includes(p))

/** The frame's key lines: those holding the quit key's hint. A frame has exactly one (ticket 339). */
const keyLines = (frame: string) => frame.split("\n").filter((l) => l.includes(`${copy.tui.quit[0]} ${copy.tui.quit[1]}`))

test("the wait holds a frame whose probe is pending, as CI saw it (ticket 450), and passes it once known", () => {
  const status = (events: string) => `local · events ${events} · journal not served · writes on · updated 12:00`
  assert.equal(capabilitiesKnown(status(copy.frame.unknown)), false)
  assert.equal(capabilitiesKnown(status(copy.frame.on)), true)
  // (planted: a wait without the capability check passes the pending frame, the one the snapshot failed on)
  const planted = (frame: string) => frame.includes("local")
  assert.equal(planted(status(copy.frame.unknown)), true)
})

test("the screens covered are the router's", () => {
  assert.deepEqual(Object.keys(SCREENS).sort(), Object.keys(Screen.cases).sort())
})

for (const [width, height] of SIZES)
  for (const mode of MODES)
    for (const [name, screen] of Object.entries(SCREENS))
      test(`${name} at ${width}×${height} in ${mode === "none" ? "NO_COLOR" : `${mode} colours`}`, async () => {
        const { frame, facts, spans } = await Effect.runPromise(Effect.gen(function*() {
          // (Overview reads the connection's URL and types, as the host's start gives them: ticket 344)
          const connection = name === "Overview" ? { connection: { name: "local", url: fx.dev.url, types: [...fx.dev.types], production: false } } : {}
          const f = yield* mountFrames({ width, height, colour: mode, start: [screen.start()], ...connection })
          const frame = yield* f.until((s) => screen.drawn.test(s) && s.includes("connected") && capabilitiesKnown(s),`${name} drawn`)
          return { frame, facts: yield* f.facts, spans: f.app.setup.captureSpans().lines.flatMap((l: any) => l.spans) as ReadonlyArray<any> }
        }).pipe(Effect.provide(fx.layer), Effect.scoped) as Effect.Effect<{ frame: string; facts: any; spans: ReadonlyArray<any> }>)
        assert.equal(facts.connection, "connected")
        if (name === "Actors") assert.equal(facts.tallies.actors, 5)
        if (name === "Actor") assert.ok(facts.turns.length > 0 && new Set(facts.turns).size === 1 && facts.ids.some((k: string) => cart.startsWith(k.replace(/…$/, ""))), "the actor's key and turn")
        const indexed = spans.filter((s) => s.fg.intent === "indexed").map((s) => s.fg.slot as number)
        const cursor = spans.find((s) => s.text.includes("▸"))
        if (mode === "256") {
          assert.ok(indexed.includes(2), "the connection in sage, by index")
          if (cursor !== undefined) assert.equal(cursor.fg.slot, 173, "focus in clay")
        } else {
          if (mode === "16") assert.deepEqual(indexed.filter((i) => i > 15), [], "no index past the 16 ANSI colours")
          else assert.deepEqual(indexed, [], "NO_COLOR: no palette colour")
          if (cursor !== undefined) assert.ok((cursor.attributes & INVERSE) !== 0, "focus in reverse video")
          assert.match(frame, /● connected/, "the status carried by its glyph and word")
        }
        if (name === "Actors") assert.ok(cursor !== undefined, "the list has its cursor")
        // (ticket 426: no section's heading is the last row shown with its content cut off below it)
        if (name === "Overview") assert.equal(headingCutOff(frame), undefined, `a heading cut off at the panel's foot:\n${frame}`)
        assert.equal(keyLines(frame).length, 1, `one key line:\n${frame}`)
        assert.ok(!frame.includes("esc cancel"), "no second, stale key line")
        if (mode === "256" && height !== 30) expect(layout(frame)).toMatchSnapshot()
      }, 60_000)
