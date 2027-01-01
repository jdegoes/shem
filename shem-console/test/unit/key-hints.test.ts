// Ticket 475, unit: the key-hint law (decision 1230), beside the status line's (decision 1190): no key hint is shown
// whose action cannot happen on the screen as it is. Every screen the router has, in the web frame (the terminal's
// are test/system/tui/key-hints.frames.ts), drawn on an empty world, where a list shows nothing: its footer offers no
// key that acts on a row; and on a world with rows, the keys that act on them come back. The rule itself (`offered`)
// over each table the frame draws, with a planted twin that offers every key whatever is shown.
import { assert, describe, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { detailHints } from "../../src/core/actor-screen.ts"
import { Screen } from "../../src/core/console.ts"
import { copy } from "../../src/core/copy.ts"
import { nothingShown, offered, ON_LIST, ON_ROWS, type Shown } from "../../src/core/hints.ts"
import { overviewHints } from "../../src/core/overview.ts"
import { WebConsole } from "../../src/web/views.ts"
import { detail, inWorld, rows, type World } from "./harness.ts"

const K = copy.keys
const keysOf = (table: ReadonlyArray<readonly [string, string]>) => table.map(([k]) => k)

/** The footer's key hints as drawn: each hint's key. */
const hintKeys = (p: any) => Effect.sync((): ReadonlyArray<string> => {
  const list = p.root.all(Locator.attr("aria-label", copy.web.frame.keyHints))[0]
  return list === undefined ? [] : Locator.all(list, Locator.tag("kbd")).map((e: any) => Locator.textOf(e))
})

const drawn = (world: World, start: ReadonlyArray<Screen>) => inWorld(world)(Effect.gen(function*() {
  const p = yield* HtmlPlay.make(WebConsole, { start: start as any, width: 160, height: 40 })
  yield* TestHost.settle
  return yield* hintKeys(p)
})) as Effect.Effect<ReadonlyArray<string>, unknown, never>

const EMPTY: World = { types: ["counter", "cart"], rows: [], events: Stream.never }
const FULL: World = { types: ["counter", "cart"], rows: rows(4), details: [detail("counter", "create:0001", { n: 1 })], events: Stream.never }

/** Each screen the router has: how to start on it, and the keys its footer offers with nothing shown. */
const SCREENS: Record<Screen["_tag"], { readonly start: ReadonlyArray<Screen>; readonly empty: ReadonlyArray<string> }> = {
  Actors: { start: [Screen.Actors({})], empty: [":"] },
  ActorsOfType: { start: [Screen.ActorsOfType({ type: "cart" })], empty: [":"] },
  // (the detail's keys act on the actor shown, its tabs and its command, which it has however it answered)
  Actor: { start: [Screen.Actors({}), Screen.Actor({ type: "counter", key: "create:0001" })], empty: keysOf(detailHints(true)) },
  Events: { start: [Screen.Actors({}), Screen.Events()], empty: ["p", "esc"] },
  Overview: { start: [Screen.Actors({}), Screen.Overview()], empty: ["R", "esc"] },
  // (Connect lists the New connection row beside the connections, the current one among them: each of its keys can act)
  Connect: { start: [Screen.Actors({}), Screen.Connect()], empty: keysOf(K.connect) },
  // (the connection names no provider, so whether it keeps deployments is not known: nothing is listed)
  Deploys: { start: [Screen.Actors({}), Screen.Deploys({})], empty: ["R", "esc"] }
}

describe("the key-hint law, on every screen of the web frame (decision 1230)", () => {
  it("the screens covered are the router's", () => {
    assert.deepStrictEqual(Object.keys(SCREENS).sort(), Object.keys(Screen.cases).sort())
  })

  for (const [name, screen] of Object.entries(SCREENS))
    it.effect(`${name}, nothing shown: only the keys that can happen`, () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* drawn(EMPTY, screen.start), screen.empty)
      }))

  it.effect("Actors with rows: the keys that act on them come back; `n` waits for arrivals", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* drawn(FULL, [Screen.Actors({})]), ["j k", "enter", "g G", ":"])
    }))

  it.effect("a version's detail on Deploys: back, its only key", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* drawn(EMPTY, [Screen.Actors({}), Screen.Deploys({ version: "v1" })]), ["esc"])
    }))
})

/** The rule's twin that ignores what is shown: the law's check must fail on it. */
const plantedOffered = <K extends readonly [string, string]>(keys: ReadonlyArray<K>, _shown: Shown): ReadonlyArray<K> => keys

describe("offered, the rule the frame draws by", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>, Shown, ReadonlyArray<string>, typeof ON_ROWS]> = [
    ["the list, empty", K.list, nothingShown, [":"], ON_LIST],
    ["the list, one row", K.list, { rows: 1 }, ["enter", ":"], ON_LIST],
    ["the list, rows and arrivals", K.list, { rows: 3, fresh: 2 }, keysOf(K.list), ON_LIST],
    ["the tail, empty", K.tail, nothingShown, ["p", "esc"], ON_ROWS],
    ["the tail, paused with rows", K.tailPaused, { rows: 2 }, keysOf(K.tailPaused), ON_ROWS],
    ["Overview, no defect", overviewHints, nothingShown, ["R", "esc"], ON_ROWS],
    ["Deploys, none listed", K.deploys, nothingShown, ["R", "esc"], ON_ROWS],
    ["Deploys, one listed", K.deploys, { rows: 1 }, ["enter", "R", "esc"], ON_ROWS],
    ["the terminal's list, empty", copy.tui.actors.keys, nothingShown, ["/", "c"], ON_LIST],
    ["the terminal's list, one row", copy.tui.actors.keys, { rows: 1 }, ["enter", "/", "space", "c"], ON_LIST]
  ]
  for (const [name, table, shown, want, needs] of cases)
    it(name, () => assert.deepStrictEqual(keysOf(offered(table, shown, needs)), want))

  it("a planted twin that offers every key is caught", () => {
    const caught = cases.filter(([, table, shown, want]) => JSON.stringify(keysOf(plantedOffered(table, shown))) !== JSON.stringify(want))
    assert.isAbove(caught.length, 0)
    assert.include(caught.map(([name]) => name), "Deploys, none listed")
  })
})
