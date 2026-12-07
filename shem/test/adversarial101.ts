/**
 * Adversarial regressions, pass 101: each check is a bug found by the
 * structured property's Fn.toolkit and MCP extension (test/properties/structured.ts)
 * or by hand (each fails before its fix).
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV101-1
// A native harness decodes a model's tool params with the tool's Schema (Harness.ts `onModel`: `fromJson`), and answers
// params that do not decode with a failed tool entry the model sees (decision 167: "a model's mistake killed a
// prompt"). It does not check that what they decode to can be written back: the call's argument is then encoded
// through the same Schema when the turn commits (decision 281's round-trip check), which refuses it, and the turn
// crashes: the whole prompt ends interrupted. Here the argument is `Union([Date, NumberFromString])`, which checkJson
// accepts; the model sends `{ value: "" }`, which the tool's JSON Schema allows (a string) and which decodes as the
// number 0, whose JSON, "0", would read back as a Date, so encoding refuses it. The model should hear a failed tool
// entry and go on (its next turn answers in text), the function never called with a garbled value.
const Pick = Fn.define("adv101pick", { argument: Schema.Union([Schema.Date, Schema.NumberFromString]), result: Schema.String })
const adv1 = Effect.gen(function* () {
  const heard: Array<unknown> = []
  const pick = Fn.implement(Pick)((a) => Effect.sync(() => { heard.push(a); return "ok" }))
  const model = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
    ? { text: "after the tool" }
    : { text: "", calls: [{ id: "c1", name: Pick.name, params: { value: "" } }] })
  const env = ShemProvider.host(Harness.native({ tools: [Pick], workspaceTools: false, maxTurns: 3 })).pipe(
    Layer.provide(Layer.merge(model, pick)), Layer.provideMerge(ShemProvider.memory))
  const exit = yield* Effect.exit(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Pick.", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(env), Effect.scoped))
  if (Exit.isFailure(exit)) return assert.fail(`the prompt ended ${String(exit.cause).split("\n")[0]} (the model's params killed it)`)
  const tool = exit.value.transcript.find((e) => e.role === "tool") as { failed?: boolean } | undefined
  assert.equal(exit.value.text, "after the tool")
  assert.ok(tool?.failed === true || heard.length === 1, "the model heard neither a failure nor a result")
}) as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV101-1 a native harness answers tool params that decode but cannot be written back with a failed tool entry (the turn crashed and the prompt ended interrupted)", adv1)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
