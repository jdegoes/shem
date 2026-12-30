// Ticket 190, unit: the core's domain Schemas (src/core/domain.ts, and the route, connection and write Schemas beside
// it). Each decodes what it encodes, for a value of every equivalence class its generator names (ticket 330's
// generators, decision 916), first by enumeration and then through `Story.check`: a Logic that is handed each value
// as a message, which `Story.check` encodes and decodes with the message Schema, must hold it unchanged. The
// budget is short under `npm test` and full under `npm run properties` (`SHEM_CONSOLE_FULL=1`).
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Story } from "effect/ui/testing"
import { ActorMode, endTagOf } from "../../src/core/domain.ts"
import {
  actorPages, actorRefs, arbitrary, cancelleds, connections, coverage, createds, details, ends, enumerate, errors, events, type Gen,
  missing, receipts, refsOn, routes, scopes, timerCancelleds, timerRefs, turnValues, writes
} from "./generators.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const GENS = [
  actorRefs, refsOn, turnValues, events, details, actorPages, ends, receipts, timerRefs, createds, cancelleds, timerCancelleds,
  connections, routes, writes, errors, scopes
] as unknown as ReadonlyArray<Gen<string, any>>

const roundTrip = (gen: Gen<string, any>, value: unknown) => {
  const schema = gen.schema as Schema.Codec<any, any>
  const encoded = Schema.encodeSync(schema)(value)
  // (through JSON, as the value crosses the wire or a link)
  const back = Schema.decodeUnknownSync(schema)(JSON.parse(JSON.stringify(encoded)))
  assert.deepStrictEqual(Schema.encodeSync(schema)(back), encoded, `${gen.name}: ${JSON.stringify(encoded)}`)
  return back
}

describe("the domain Schemas round-trip", () => {
  const breadth = FULL ? 60 : 6
  for (const gen of GENS)
    it(`${gen.name}: every class, ${breadth} seeds each, decodes what it encodes`, () => {
      assert.isDefined(gen.schema, `${gen.name} names its Schema`)
      const values = enumerate(gen, breadth)
      coverage(gen, values)
      for (const v of values) {
        const back = roundTrip(gen, v)
        assert.strictEqual(gen.classOf(back), gen.classOf(v), `${gen.name}: the class survives`)
      }
    })

  it("a mode nests to any depth and back", () => {
    let mode: ActorMode = { name: "m0", state: null }
    for (let i = 1; i < 12; i++) mode = { name: `m${i}`, state: { depth: i }, mode }
    assert.deepStrictEqual(Schema.decodeUnknownSync(ActorMode)(JSON.parse(JSON.stringify(Schema.encodeSync(ActorMode)(mode)))), mode)
  })

  it("an end is exactly one of its tags, and endTagOf names it", () => {
    for (const e of enumerate(ends, 4)) assert.strictEqual(endTagOf(e), Object.keys(e)[0])
    assert.throws(() => Schema.decodeUnknownSync(ends.schema!)({ interrupted: false }))
    assert.throws(() => Schema.decodeUnknownSync(turnValues.schema!)(-1))
    assert.throws(() => Schema.decodeUnknownSync(turnValues.schema!)(1.5))
  })
})

// (a Logic that keeps every domain value it is handed: Story.check's messages carry them through their Schema)
const Value = Schema.Struct({ gen: Schema.String, value: Schema.Json })
const EchoMessage = UiSchema.TaggedEnum({ Handed: { gen: Schema.String, encoded: Schema.Json } })
const EchoLogic = Component.define({
  name: "DomainEcho",
  props: Schema.Struct({}),
  model: Schema.Struct({ last: Schema.NullOr(Value), count: Schema.Number }),
  message: EchoMessage
}).logic({
  init: () => ({ last: null, count: 0 }),
  update: ($, m) => ({ last: { gen: m.gen, value: m.encoded }, count: $.model.count + 1 })
})

describe("the domain Schemas through Story.check", () => {
  const runs = FULL ? 4000 : 300
  it.live(`each generator's values survive a story, every class reached (${runs} runs)`, () =>
    Effect.gen(function*() {
      const seen = new Map<string, Array<unknown>>()
      const byName = new Map(GENS.map((g) => [g.name, g]))
      const each = GENS.map((gen) => {
        const values: Array<unknown> = []
        seen.set(gen.name, values)
        return Arbitrary.map(arbitrary(gen, values), (v) =>
          EchoMessage.Handed({ gen: gen.name, encoded: Schema.encodeSync(gen.schema as Schema.Codec<any, any>)(v) as Schema.Json }))
      })
      // (a generator, then one of its values: each generator equally likely)
      const handed = Arbitrary.flatMap(Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: each.length - 1 }))), (i) => each[i]!)
      yield* Story.check(EchoLogic, {}, {
        runs, seed: 190,
        messages: handed,
        invariant: ({ model }) => {
          if (model.last === null) return true
          const gen = byName.get(model.last.gen)!
          const value = Schema.decodeUnknownSync(gen.schema as Schema.Codec<any, any>)(model.last.value)
          return JSON.stringify(Schema.encodeSync(gen.schema as Schema.Codec<any, any>)(value)) === JSON.stringify(model.last.value)
        }
      })
      // (every generator reached, and at the full budget every class of each)
      for (const gen of GENS) {
        const values = seen.get(gen.name)!
        assert.isAbove(values.length, 0, `${gen.name} reached the story`)
        if (FULL) assert.deepStrictEqual(missing(gen, values), [], `${gen.name}: every class reached`)
      }
    }))
})
