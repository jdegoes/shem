// Ticket 339, system (the real TUI on Bun, per #333): the terminal's frame over #331's fixture, each frame kept to
// the fit rule as it is captured (frames.ts). Actors and an actor's State at 80×24, 120×30 and 140×40; the list and
// the detail side by side at 140 and never below; the breadcrumb after a three-level drill-down (Actors, a type, an
// actor) and back; a resize from 140 to 100 and back, the split leaving and returning; Overview (ticket 344) in the
// frame's rows at each size, one panel, its keys in the header.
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

/** Whether a frame shows two panels side by side: a box's right border against the next one's left. */
const split = (frame: string) => frame.includes("││")
const lines = (frame: string) => frame.split("\n")
const crumbLine = (frame: string) => lines(frame)[2] ?? ""
const quit = `${copy.tui.quit[0]} ${copy.tui.quit[1]}`
/** Enter, as the renderer's own key press, then the frame settled. */
const enter = (f: { readonly app: any }) => Effect.gen(function*() { yield* f.app.pressEnter; yield* f.app.settle }) as Effect.Effect<void>
const run = <A>(body: Effect.Effect<A, any, any>) => Effect.runPromise(body.pipe(Effect.provide(fx.layer), Effect.scoped) as Effect.Effect<A>)

for (const [width, height] of [[80, 24], [120, 30], [140, 40]] as const) {
  test(`at ${width}×${height}: Actors, then an actor's State, in the frame's rows; split only at 140`, async () => {
    const { list, state } = await run(Effect.gen(function*() {
      const f = yield* mountFrames({ width, height, start: [Screen.Actors({})] })
      const list = yield* f.until((s) => s.includes("5 actors") && s.includes("connected"), "the list")
      yield* enter(f)
      const state = yield* f.until((s) => s.includes("State after turn"), "the State tab")
      return { list, state }
    }))
    for (const frame of [list, state]) {
      assert.equal(lines(frame).filter((l) => l.includes(quit)).length, 1, `one key line:\n${frame}`)
      assert.ok(lines(frame)[1]!.includes(quit), "the key line is the header's second row")
      assert.ok(lines(frame)[0]!.includes(copy.product) && lines(frame)[0]!.includes(copy.frame.live.live), "the header's first row: the product and the live word")
      assert.ok(/[┌]/.test(lines(frame)[3]!), "the body under the breadcrumb")
    }
    assert.ok(!split(list), "the list alone")
    assert.equal(split(state), width >= 140, `side by side only at 140 or more:\n${state}`)
    assert.ok(lines(state)[1]!.includes("1-8 tabs"), "the header's keys are the detail's")
  }, 60_000)
}

for (const [width, height] of [[80, 24], [120, 30], [140, 40]] as const) {
  test(`at ${width}×${height}: Overview in the frame's rows, one panel, its keys in the header`, async () => {
    const frame = await run(Effect.gen(function*() {
      const f = yield* mountFrames({ width, height, start: [Screen.Actors({}), Screen.Overview()], connection: { name: "local", url: fx.dev.url, types: [...fx.dev.types], production: false } })
      return yield* f.until((s) => s.includes("5 actors on local") && s.includes("connected"), "Overview")
    }))
    assert.equal(lines(frame).filter((l) => l.includes(quit)).length, 1, `one key line:\n${frame}`)
    assert.ok(lines(frame)[1]!.includes("j k move") && lines(frame)[1]!.includes("enter open"), "the header's keys are Overview's")
    assert.match(crumbLine(frame), /local › Overview\s*$/)
    assert.ok(/[┌]/.test(lines(frame)[3]!), "the body under the breadcrumb")
    assert.ok(!split(frame), "one panel")
  }, 60_000)
}

test("the breadcrumb after a three-level drill-down, and back", async () => {
  const crumbs = await run(Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 40, start: [Screen.Actors({})] })
    const out: Array<string> = []
    out.push(crumbLine(yield* f.until((s) => s.includes("5 actors"), "the list")))
    yield* f.press(":")
    yield* f.type("actors cart")
    yield* enter(f)
    out.push(crumbLine(yield* f.until((s) => s.includes("2 actors"), "the carts")))
    yield* enter(f)
    out.push(crumbLine(yield* f.until((s) => s.includes("State after turn"), "a cart's State")))
    yield* f.app.pressEscape
    yield* f.app.settle
    out.push(crumbLine(yield* f.until((s) => !s.includes("State after turn"), "back to the carts")))
    return out
  }))
  assert.match(crumbs[0]!, /local › Actors\s*$/)
  assert.match(crumbs[1]!, /local › Actors › cart\s*$/)
  assert.match(crumbs[2]!, /local › cart › create:/, "the type, then the actor's key")
  assert.match(crumbs[3]!, /local › Actors › cart\s*$/)
}, 60_000)

test("a resize from 140 to 100 and back: the split leaves and returns, each frame within the fit rule", async () => {
  const frames = await run(Effect.gen(function*() {
    const f = yield* mountFrames({ width: 140, height: 40, start: [Screen.Actors({}), Screen.Actor({ type: "cart", key: cart })] })
    const wide = yield* f.until((s) => s.includes("State after turn") && s.includes("5 actors"), "the split")
    yield* f.resize(100, 40)
    const narrow = yield* f.until((s) => s.includes("State after turn") && !s.includes("5 actors"), "the detail alone")
    yield* f.resize(140, 40)
    const again = yield* f.until((s) => s.includes("State after turn") && s.includes("5 actors"), "the split again")
    return { wide, narrow, again }
  }))
  assert.ok(split(frames.wide) && split(frames.again))
  assert.ok(!split(frames.narrow))
  assert.ok(lines(frames.narrow).every((l) => [...l].length <= 100))
}, 60_000)
