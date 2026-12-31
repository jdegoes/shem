// Ticket 333, system (on Bun): the frames helper proves itself (test/system/tui/frames.ts). It mounts the real TUI
// over the fixture and captures frames that keep the fit rule; a frame wider than its size fails (planted: the
// renderer grown behind the helper's back, so the console draws past the size the helper holds it to); a key the
// frame does not handle is reported, one it handles is not.
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { Effect } from "effect"
import { mountFrames, startTuiFixture, type TuiFixture } from "./frames.ts"

let fx: TuiFixture
beforeAll(async () => { fx = await startTuiFixture() }, 90_000)
afterAll(async () => { await fx?.stop() }, 30_000)

const run = <A>(e: Effect.Effect<A, unknown, any>) => Effect.runPromise(e.pipe(Effect.provide(fx.layer), Effect.scoped) as Effect.Effect<A>)

test("a frame within its size passes, with its facts", async () => {
  const facts = await run(Effect.gen(function*() {
    const f = yield* mountFrames({ width: 80, height: 24 })
    yield* f.until((s) => s.includes("5 actors"), "the list")
    return yield* f.facts
  }))
  assert.equal(facts.connection, "connected")
  assert.equal(facts.tallies.actors, 5)
  assert.equal(facts.ids.length, 5)
})

test("a frame wider than its size fails", async () => {
  const failure = await run(Effect.gen(function*() {
    const f = yield* mountFrames({ width: 80, height: 24 })
    yield* f.until((s) => s.includes("5 actors"), "the list")
    // (the planted fault: the renderer is 100 wide, the helper still holds the frame to 80)
    yield* f.app.resize(100, 24)
    return yield* Effect.exit(f.frame)
  }))
  assert.equal(failure._tag, "Failure")
  assert.match(String((failure as any).cause), /past the width 80/)
})

test("a key the frame does not handle is reported; one it handles is not", async () => {
  const unhandled = await run(Effect.gen(function*() {
    const f = yield* mountFrames({ width: 80, height: 24 })
    yield* f.until((s) => s.includes("5 actors"), "the list")
    yield* f.press("j")
    // (`x` is a write key since ticket 340: `w` and `z` are bound nowhere)
    yield* f.press("w")
    yield* f.press("G", { shift: true })
    yield* f.press("z")
    return [...f.unhandled]
  }))
  assert.deepEqual(unhandled, ["w", "z"])
})
