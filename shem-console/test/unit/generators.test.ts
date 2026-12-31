// Ticket 330, unit: the domain generators (generators.ts). Each enumerates every equivalence class (decision 916);
// each generated value decodes with its Schema; the coverage check fails on a generator that drops a class (the
// mutants below, kept in this file); and the outcome generator reaches every outcome class through `Story.check`,
// each outcome settling `LoadActors` as the real Command, over a client answering so, would.
import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { Story } from "effect/ui/testing"
import { ActorListLogic, ActorListMessage, LoadActors } from "../../src/core/actor-list.ts"
import {
  actorRefs, arbitrary, commandResults, coverage, details, dropping, enumerate, events, type Gen, missing, OUTCOME_CLASSES,
  type Outcome, outcomes, pages, resultsArbitrary, statuses, turns
} from "./generators.ts"
import { rows, worldLayer } from "./harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const ALL = [actorRefs, statuses, turns, events, details, pages, outcomes] as unknown as ReadonlyArray<Gen<string, any>>

describe("the domain generators", () => {
  for (const gen of ALL)
    it(`${gen.name}: every class enumerated, and each value decodes`, () => {
      const values = enumerate(gen, 6)
      coverage(gen, values)
      for (const cls of gen.classes) for (let seed = 0; seed < 20; seed++)
        assert.strictEqual(gen.classOf(gen.of(cls, seed)), cls, `${gen.name}: ${cls} at seed ${seed}`)
      if (gen.schema !== undefined) for (const v of values) Schema.decodeUnknownSync(gen.schema as any)(Schema.encodeSync(gen.schema as any)(v))
    })

  it("the coverage check fails on a generator that drops a class (a mutant of each)", () => {
    for (const gen of ALL) {
      const [first, second] = gen.classes
      const mutant = dropping(gen, first!, second!)
      assert.deepStrictEqual(missing(mutant, enumerate(mutant, 6)), [first!])
      assert.throws(() => coverage(mutant, enumerate(mutant, 6)), new RegExp(`${first} were never generated`))
    }
  })

  const runs = FULL ? 600 : 40
  it.live(`the outcome generator reaches every outcome class through Story.check (${runs} runs)`, () =>
    Effect.gen(function*() {
      // (each outcome's result, from the real LoadActors over a client answering with that outcome)
      const run = (outcome: Outcome) =>
        Effect.gen(function*() { return yield* ((yield* LoadActors) as any)({}) as Effect.Effect<ActorListMessage> }).pipe(
          Effect.provide(worldLayer({ types: ["counter", "cart"], rows: rows(4), outcome: () => outcome, slowMs: 5 })), Effect.scoped) as Effect.Effect<ActorListMessage>
      const results = yield* commandResults(run)
      const tag = (o: Outcome) => (results.get(o) as { _tag?: string } | undefined)?._tag
      assert.strictEqual(tag("success"), "LoadedActors")
      assert.strictEqual(tag("slow"), "LoadedActors")
      for (const o of ["unreachable", "refused", "unsupported", "not-found", "bad-answer"] as const) assert.strictEqual(tag(o), "FailedLoad", o)
      assert.strictEqual(tag("interrupted"), undefined, "an interrupted Command delivers nothing")
      const seen: Array<Outcome> = []
      yield* Story.check(ActorListLogic, { active: false, rows: 20, width: 100 }, {
        runs, seed: 330,
        // (a reload issues LoadActors again, so a story settles it several times)
        messages: Arbitrary.Constant(ActorListMessage.RequestedLoad()),
        commands: [[LoadActors, { success: resultsArbitrary(results, seen) as any }]],
        invariant: ({ model }) => model.error === null || model.loaded
      })
      assert.deepStrictEqual(missing(outcomes, seen), [], "every outcome class reached the Logic")
      assert.deepStrictEqual([...new Set(seen)].sort(), [...OUTCOME_CLASSES].sort())
    }))

  it("arbitrary records what it makes, for a coverage check after a run", () => {
    const seen: Array<unknown> = []
    assert.isDefined(arbitrary(events, seen as any))
  })
})
