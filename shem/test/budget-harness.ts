// A native harness under a budget: each model turn spends from it
// (`Model.withBudget`), and a refused spend fails the prompt with
// "budget exceeded".
import assert from "node:assert/strict"
import { Effect, Exit, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Budget, Harness, Model, ShemProvider } from "../src/shem/index.js"

const model = Model.scripted((a) => ({ text: `turn for ${a.messages.length}` })).pipe(
  Model.withBudget({ resource: "turns", perTurn: 1 }),
  Layer.provide(Budget.memory({ turns: 1 })))
const env = ShemProvider.host(Harness.native()).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))

Effect.runPromise(Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Answer.", workspace: null })
  assert.equal((yield* Ch.runDrain(h.prompt({ text: "one" }))).text, "turn for 1")
  const second = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "two" })))
  assert.ok(Exit.isFailure(second) && JSON.stringify(second.cause).includes("budget exceeded"))
  console.log("ok - B1 a harness under a budget fails with 'budget exceeded' when it runs out")
}).pipe(Effect.provide(env))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
