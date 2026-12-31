// Ticket 330, unit: the harness itself. A core Logic mounted (in its bare view, test/harness/) over a world stated
// in data renders that world; a Message updates it; a Command reaches the test Layer (its calls recorded); and each
// call's outcome comes from the world: a typed failure reaches the Logic as the Command reports it, and a slow
// answer arrives late.
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Locator } from "effect/ui/testing"
import { ActorListMessage } from "../../src/core/actor-list.ts"
import { readFull, readPrinted } from "../harness/read.ts"
import { type Call, detail, inWorld, mount, row } from "./harness.ts"

const t = (m: number) => new Date(Date.UTC(2026, 11, 30, 10, m)).toISOString()
/** The model, whole, as a test reads it (ticket 431): not the printed text, whose lists are cut at 20. */
const model = (play: { root: { query: (l: any) => any } }) => readFull(play, "model")

describe("the unit harness", () => {
  it.live("a Logic mounted over a world in data renders it; a Message updates it; its Command reaches the Layer", () => {
    const calls: Array<Call> = []
    const world = { types: ["counter", "cart"], rows: [row("counter", "create:a", t(1)), row("cart", "create:b", t(5))], calls }
    return inWorld(world)(Effect.gen(function*() {
      const play = yield* mount("ActorList")
      yield* play.expect(Locator.text(/create:b/)).toExist()
      assert.deepStrictEqual(model(play).rows.map((r: any) => r.key), ["create:b", "create:a"])
      assert.deepStrictEqual(calls.filter((c) => c.op === "actors").map((c) => c.op === "actors" ? c.type : ""), ["counter", "cart"], "LoadActors read each type")
      play.root.send(ActorListMessage.MovedCursor({ by: 1 }))
      yield* play.expect(Locator.text(/"cursor": \{\s*"type": "counter"/)).toExist()
      assert.deepStrictEqual(model(play).cursor, { type: "counter", key: "create:a" })
      play.root.send(ActorListMessage.RequestedLoad())
      for (let i = 0; i < 100 && calls.filter((c) => c.op === "actors").length < 4; i++) yield* Effect.sleep("10 millis")
      assert.strictEqual(calls.filter((c) => c.op === "actors").length, 4, "the reload reached the Layer")
    }))
  })

  it.effect("a typed failure from the world reaches the Logic as the Command reports it", () =>
    inWorld({ types: ["counter"], rows: [row("counter", "create:a", t(1))], outcome: () => "refused" })(Effect.gen(function*() {
      const play = yield* mount("ActorList")
      yield* play.expect(Locator.text(/not authorized/)).toExist()
      assert.strictEqual(model(play).error, "not authorized")
    })))

  it.live("a slow answer arrives late, and a query's outcome is the world's too", () =>
    inWorld({ types: ["cart"], rows: [row("cart", "create:b", t(5))], details: [detail("cart", "create:b", { owner: "ana" }, 4)], outcome: (c) => c.op === "inspect" ? "slow" : "success", slowMs: 150 })(Effect.gen(function*() {
      const play = yield* mount("ActorDetail", { type: "cart", key: "create:b" })
      assert.notMatch(play.root.text(), /"owner": "ana"/, "not yet")
      yield* Effect.sleep("400 millis")
      yield* play.expect(Locator.text(/"owner": "ana"/)).toExist()
    })))

  // (ticket 431, planted: 25 rows, the 25th read back. The printed text cuts its lists at 20 for a person, so the
  //  old path, reading the text, meets "… 5 more" where the 25th row is; the full path reads it)
  it.effect("a test reads a model's 25th row whole; the printed text still cuts at 20", () => {
    const keys = Array.from({ length: 25 }, (_, i) => `create:${String(i).padStart(2, "0")}`)
    // (newest first: the key with the oldest activity, create:00, is the 25th row)
    const world = { types: ["counter"], rows: keys.map((k, i) => row("counter", k, t(i))) }
    return inWorld(world)(Effect.gen(function*() {
      const play = yield* mount("ActorList")
      yield* play.expect(Locator.text(/create:24/)).toExist()
      const twentyFifth = (m: any) => m?.rows?.[24]?.key
      assert.strictEqual(model(play).rows.length, 25, "the full path: every row")
      assert.strictEqual(twentyFifth(model(play)), "create:00", "the full path reads the 25th row")
      const printed = readPrinted(play, "model")
      assert.notStrictEqual(twentyFifth(printed), "create:00", "the old cut path does not")
      assert.strictEqual(printed.rows.length, 21, "the printed text: 20 rows and the cut")
      assert.strictEqual(printed.rows[20], "… 5 more", "the printed text still cuts at 20")
    }))
  })
})
