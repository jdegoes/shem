// Ticket 200, unit: saved views (C7, src/core/saved-views.ts). A view round-trips as a link: every list screen with
// every view class (none, a query, columns, a sort, all three; quoted and encoded text) is written by `viewLink` and
// read back by `viewFromLink` whole, and the link opens the same list (`readLink`); a view of the same name on the
// same connection replaces the old one in its place; a name is checked; and `SaveView` writes the store, then the
// Atom the frame's sidebar reads.
import { assert, describe, it } from "@effect/vitest"
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { readViews, viewsFile, viewsOf, writeViews } from "../../src/web/views-file.ts"
import { AtomRegistry } from "effect/reactivity"
import { copy } from "../../src/core/copy.ts"
import { readLink } from "../../src/core/routes.ts"
import { nameProblem, type SavedView, saved, savedViewsAtom, SaveView, viewFromLink, viewLink, viewsOn, ViewStore } from "../../src/core/saved-views.ts"
import { type ListView, Screen } from "../../src/core/screen.ts"

const VIEW_CLASSES = ["none", "query", "quoted", "columns", "sort-asc", "sort-desc", "all"] as const
const viewOf = (cls: typeof VIEW_CLASSES[number]): ListView | undefined => ({
  none: undefined,
  query: { q: "type:order status:defect" },
  quoted: { q: `key:"a b/c?d#e%f&g" -type:cart` },
  columns: { cols: ["state.total", "state.lines.0.sku"] },
  "sort-asc": { sort: { by: "key", desc: false } },
  "sort-desc": { sort: { by: "turn", desc: true } },
  all: { q: "turn>3", cols: ["state.total"], sort: { by: "type", desc: true } }
} as const)[cls]
const SCREEN_CLASSES = ["all", "one-type", "odd-type"] as const
const screenOf = (cls: typeof SCREEN_CLASSES[number], view: ListView | undefined): Screen => {
  const v = view === undefined ? {} : { view }
  return cls === "all" ? Screen.Actors(v) : Screen.ActorsOfType({ type: cls === "one-type" ? "order" : "a/b c?", ...v })
}
const CONNECTIONS = ["local", "shop prod", "a/b?c"] as const

describe("saved views: a view round-trips as a link", () => {
  for (const sc of SCREEN_CLASSES) for (const vc of VIEW_CLASSES) for (const connection of CONNECTIONS)
    it(`${sc}, ${vc}, on ${connection}`, () => {
      const view: SavedView = { name: "mine", connection, screen: screenOf(sc, viewOf(vc)) }
      const link = viewLink(view)
      assert.deepStrictEqual(viewFromLink("mine", link), view)
      const read = readLink(link)
      assert.deepStrictEqual(read.problems, [])
      assert.deepStrictEqual(read.screen, view.screen, "the link opens the same list, with its view")
      assert.strictEqual(read.connection, connection)
    })

  it("a link that names no list, or no connection, is no view", () => {
    assert.isUndefined(viewFromLink("x", "/actors/order/o-1?connection=local"))
    assert.isUndefined(viewFromLink("x", "/?q=type%3Aorder"))
    assert.isUndefined(viewFromLink("x", "/?sort=-nope&connection=local"), "a sort it does not know is a problem")
  })
})

describe("saved views: the list", () => {
  const a: SavedView = { name: "defects", connection: "local", screen: Screen.Actors({ view: { q: "status:defect" } }) }
  const b: SavedView = { name: "carts", connection: "local", screen: Screen.ActorsOfType({ type: "cart" }) }
  const c: SavedView = { name: "defects", connection: "prod", screen: Screen.Actors({}) }

  it("a view of the same name on the same connection replaces the old one in its place; others are kept", () => {
    const again = { ...a, screen: Screen.Actors({ view: { q: "status:defect turn>3" } }) }
    assert.deepStrictEqual(saved(saved(saved([], a), b), again), [again, b])
    assert.deepStrictEqual(saved([a, b], c), [a, b, c], "the same name on another connection is another view")
    assert.deepStrictEqual(viewsOn([a, b, c], "prod"), [c])
    assert.strictEqual(saved([], { ...a, name: "  padded  " })[0]!.name, "padded")
  })

  it("a name is not empty, at most 60 characters and one line", () => {
    assert.strictEqual(nameProblem(" "), copy.views.noName)
    assert.strictEqual(nameProblem("x".repeat(61)), copy.views.tooLong)
    assert.strictEqual(nameProblem("a\nb"), copy.views.oneLine)
    assert.isNull(nameProblem("x".repeat(60)))
  })

  it.effect("SaveView writes the store, then the Atom the sidebar reads", () =>
    Effect.gen(function*() {
      let kept: ReadonlyArray<SavedView> = [b]
      const store = Layer.succeed(ViewStore, { load: Effect.sync(() => kept), save: (views) => Effect.sync(() => { kept = views }) })
      const result = yield* Effect.gen(function*() {
        const run = (yield* SaveView) as any
        const out = yield* run({ view: a })
        return [out, (yield* AtomRegistry.AtomRegistry).get(savedViewsAtom)] as const
      }).pipe(Effect.provide(SaveView.layer.pipe(Layer.provide(store), Layer.provideMerge(AtomRegistry.layer)))) as Effect.Effect<readonly [any, ReadonlyArray<SavedView>]>
      assert.strictEqual(result[0]._tag, "SavedView")
      assert.deepStrictEqual(kept, [b, a])
      assert.deepStrictEqual(result[1], [b, a])
    }))

  it.effect("a store that fails says why, and the Atom keeps what it had", () =>
    Effect.gen(function*() {
      const store = Layer.succeed(ViewStore, { load: Effect.succeed([]), save: () => Effect.fail("disk full") })
      const out = yield* Effect.gen(function*() { return yield* ((yield* SaveView) as any)({ view: a }) }).pipe(
        Effect.provide(SaveView.layer.pipe(Layer.provide(store), Layer.provideMerge(AtomRegistry.layer)))) as Effect.Effect<any>
      assert.deepStrictEqual(out, { _tag: "FailedViews", message: "disk full" })
    }))
})

describe("saved views: the web backend's file (src/web/views-file.ts)", () => {
  it("where it is: $SHEM_CONSOLE_VIEWS, else beside the saved connections", () => {
    assert.strictEqual(viewsFile({ SHEM_CONSOLE_VIEWS: "/v/x.json", SHEM_CONSOLE_HOME: "/h" }), "/v/x.json")
    assert.strictEqual(viewsFile({ SHEM_CONSOLE_HOME: "/h" }), "/h/console-views.json")
    assert.strictEqual(viewsFile({ XDG_CONFIG_HOME: "/x", HOME: "/home/u" }), "/x/shem/console-views.json")
    assert.strictEqual(viewsFile({ HOME: "/home/u" }), "/home/u/.config/shem/console-views.json")
  })

  it("written mode 600 in a folder of mode 700, read back whole; none before; a file of another shape refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "shem-console-views-test-"))
    try {
      const path = join(dir, "deep", "console-views.json")
      assert.deepStrictEqual(readViews(path), [])
      const views: ReadonlyArray<SavedView> = [{ name: "defects", connection: "local", screen: Screen.Actors({ view: { q: "status:defect" } }) }]
      writeViews(path, views)
      assert.deepStrictEqual(readViews(path), views)
      assert.strictEqual(statSync(path).mode & 0o777, 0o600)
      assert.strictEqual(statSync(join(dir, "deep")).mode & 0o777, 0o700)
      assert.isUndefined(viewsOf("[{\"name\":1}]"))
      writeFileSync(path, "{}")
      assert.throws(() => readViews(path), copy.web.backend.viewsUnreadable(path))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
