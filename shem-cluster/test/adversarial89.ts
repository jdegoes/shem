/**
 * Adversarial regressions, pass 89, on Effect Cluster (the Cluster check of code/shem/test/adversarial89.ts's
 * ADV89-1): each check is a bug an adversarial read found (it failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import { Actor, Harness, Model, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV89-1
// A failed prompt marks every steering index taken (`Harness.servedPrompt`: `from` is 0 for a failure), those given
// before it started too: P1 is in its one (last) turn when `s1` arrives; P2 starts while P1 runs (past `s1`) and
// fails; P1 ends last and `s1` is dropped, so no model turn ever sees it. Cluster runs the same harness.
const turns1: Array<{ readonly prompt: string | undefined; readonly steering: ReadonlyArray<string> }> = []
const model1 = Model.scripted((a) => {
  const last = a.messages.filter((m) => m.role === "user" && !m.text.startsWith("[steering]")).at(-1)
  const prompt = last && last.role === "user" ? last.text : undefined
  turns1.push({ prompt, steering: a.messages.flatMap((m) => m.role === "user" && m.text.startsWith("[steering]") ? [m.text] : []) })
  if (prompt === "P2") return Effect.fail("model failed" as const)
  return Effect.as(Effect.sleep(prompt === "P1" ? "600 millis" : "1 millis"), { text: prompt ?? "" })
})
const adv1 = check("ADV89-1 Cluster: a failed prompt does not drop steering given before it started", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const p1 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P1" })))
  yield* Effect.sleep("200 millis")
  yield* h.steer({ text: "s1" })
  yield* Effect.sleep("50 millis")
  const p2 = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "P2" })))
  assert.ok(Exit.isFailure(p2), "P2 fails")
  yield* Fiber.join(p1)
  assert.deepEqual(turns1.find((t) => t.prompt === "P1")?.steering, [], `P1's one turn saw no steering: ${JSON.stringify(turns1)}`)
  yield* Ch.runDrain(h.prompt({ text: "P3" }))
  const given = turns1.filter((t) => t.steering.includes("[steering] s1")).length
  assert.ok(given >= 1, `no model turn saw the steering s1: ${JSON.stringify(turns1)}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.native()).pipe(Layer.provide(model1), Layer.provideMerge(ShemCluster.provider),
  Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
