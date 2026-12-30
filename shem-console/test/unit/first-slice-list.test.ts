// Ticket 189, unit: the actor list's Logic as a Story. Rows arrive; the cursor holds on its actor while "N new ·
// show" waits; showing them keeps it there. `Story.check` over generated actor pages (every page class of
// harness.ts, coverage checked): a short budget under npm test, the full one under npm run properties.
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { Story } from "effect/ui/testing"
import { ActorListLogic, ActorListMessage, cursorIndex, LoadActors, reduce } from "../../src/core/actor-list.ts"
import { listScreen } from "../../src/core/screens.ts"
import { PAGE_CLASSES, pageOf, row } from "./harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const props = { active: false, rows: 20, width: 100 }
const Seed = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }))
const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()

describe("first slice: the actor list", () => {
  it.effect("loads every type's actors, newest activity first, the cursor on the first", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, props)
      s.expectExact(LoadActors)
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: [row("counter", "create:a", t(1)), row("cart", "create:b", t(5))] }))
      assert.deepStrictEqual(s.model.rows.map((r) => r.key), ["create:b", "create:a"])
      assert.deepStrictEqual(s.model.cursor, { type: "cart", key: "create:b" })
      assert.strictEqual(listScreen(s.model, Date.UTC(2026, 11, 30, 10, 6)).table.rows[0]!.selected, true)
    }))

  it.effect("rows arrive behind N new · show while the cursor holds, and showing them keeps it on its actor", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, props)
      s.expectExact(LoadActors)
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: [row("counter", "create:a", t(3)), row("counter", "create:b", t(2)), row("counter", "create:c", t(1))] }))
      s.send(ActorListMessage.MovedCursor({ by: 1 }))
      assert.deepStrictEqual(s.model.cursor, { type: "counter", key: "create:b" })
      // two actors created meanwhile, newer than every row shown
      s.send(ActorListMessage.ArrivedActors({ rows: [row("counter", "create:new1", t(9)), row("cart", "create:new2", t(9))] }))
      assert.deepStrictEqual(s.model.rows.map((r) => r.key), ["create:a", "create:b", "create:c"], "the rows shown do not move")
      assert.deepStrictEqual(s.model.cursor, { type: "counter", key: "create:b" }, "the cursor holds")
      assert.strictEqual(listScreen(s.model, 0).banner, "2 new · show")
      // the same actor heard again is not counted twice
      s.send(ActorListMessage.ArrivedActors({ rows: [row("counter", "create:new1", t(9))] }))
      assert.strictEqual(s.model.pending.length, 2)
      s.send(ActorListMessage.RequestedShowNew())
      assert.strictEqual(listScreen(s.model, 0).banner, null)
      assert.strictEqual(s.model.rows.length, 5)
      assert.deepStrictEqual(s.model.cursor, { type: "counter", key: "create:b" }, "still on its actor")
      assert.strictEqual(s.model.rows[cursorIndex(s.model)]!.key, "create:b")
    }))

  it.effect("Enter tells the parent which actor to open", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, props)
      s.expectExact(LoadActors)
      s.resolve(LoadActors, ActorListMessage.LoadedActors({ rows: [row("counter", "create:a", t(3)), row("cart", "create:b", t(2))] }))
      s.send(ActorListMessage.MovedToEdge({ edge: "last" })).send(ActorListMessage.RequestedOpen())
      s.emitted({ _tag: "Opened", type: "cart", key: "create:b" })
    }))

  it.effect("a failed load says so", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ActorListLogic, props)
      s.expectExact(LoadActors)
      s.resolve(LoadActors, ActorListMessage.FailedLoad({ message: "http://x: connection refused" }))
      assert.strictEqual(listScreen(s.model, 0).placeholder, "✗ http://x: connection refused")
    }))

  // ---------------------------------------------------------------- Story.check over generated actor pages
  const runs = FULL ? 2000 : 60
  const seen = new Set<string>()
  const pages = Arbitrary.map(Arbitrary.schema(Schema.Tuple([Schema.Literals(PAGE_CLASSES), Seed])), ([cls, seed]) => {
    seen.add(cls)
    return ActorListMessage.LoadedActors({ rows: pageOf(cls, seed) })
  })
  it.effect(`Story.check: the cursor stays on an actor shown and arrivals never move it (${runs} runs)`, () =>
    Story.check(ActorListLogic, props, {
      runs,
      seed: 189,
      messages: (model) => ArbitraryMessages(model),
      commands: [[LoadActors, { success: pages }]],
      transition: ({ before, message, after }) => {
        if (message._tag === "ArrivedActors" && before.loaded) {
          assert.deepStrictEqual(after.rows, before.rows, "arrivals leave the rows shown")
          assert.deepStrictEqual(after.cursor, before.cursor, "arrivals leave the cursor")
        }
        if (message._tag === "RequestedShowNew" && before.cursor !== null)
          assert.deepStrictEqual(after.cursor, before.cursor, "showing new rows keeps the cursor's actor")
      },
      invariant: ({ model }) => {
        const ids = model.rows.map((r) => `${r.type}/${r.key}`)
        const pending = new Set(model.pending.map((r) => `${r.type}/${r.key}`))
        if (model.cursor !== null && model.rows.length > 0)
          assert.isTrue(ids.includes(`${model.cursor.type}/${model.cursor.key}`), "the cursor is on a row shown")
        for (const id of ids) assert.isFalse(pending.has(id), "a row is shown or pending, never both")
        assert.strictEqual(pending.size, model.pending.length, "no actor pending twice")
      }
    }).pipe(Effect.andThen(Effect.sync(() => {
      // (coverage: every page class was produced)
      for (const cls of PAGE_CLASSES) assert.isTrue(seen.has(cls), `the page class ${cls} was never generated`)
    }))))

  it("reduce is the Logic's update (a pure function both hosts share)", () => {
    const m = reduce({ rows: [], pending: [], cursor: null, loaded: false, error: null, viewport: 3 }, ActorListMessage.ChangedViewport({ rows: 7 }))
    assert.strictEqual(m.viewport, 7)
  })
})

/** The messages a user and the stream send, by class: arrivals (of each page class), moves, edges, show, open. */
const ArbitraryMessages = (_model: unknown) =>
  Arbitrary.map(Arbitrary.schema(Schema.Tuple([
    Schema.Literals(["arrive", "move", "edge", "show", "open"]),
    Schema.Literals(PAGE_CLASSES),
    Schema.Int.check(Schema.isBetween({ minimum: -3, maximum: 3 }))
  ])), ([kind, cls, n]) =>
    kind === "arrive" ? ActorListMessage.ArrivedActors({ rows: pageOf(cls, n + 3) })
      : kind === "move" ? ActorListMessage.MovedCursor({ by: n })
      : kind === "edge" ? ActorListMessage.MovedToEdge({ edge: n < 0 ? "first" : "last" })
      : kind === "show" ? ActorListMessage.RequestedShowNew()
      : ActorListMessage.MovedCursor({ by: 0 }))
