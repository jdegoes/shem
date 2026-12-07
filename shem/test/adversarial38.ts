/**
 * Adversarial regressions, pass 38: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Child, Harness, Invocation, Model, ShemProvider } from "../src/shem/index.js"
import * as Ch from "effect/Channel"
import * as LanguageModel from "effect/ai/LanguageModel"
import { Stream } from "effect"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const kind = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"

// ADV38-1 (Cluster) is in code/shem-cluster/test/adversarial38.ts.

// ---------------------------------------------------------------- ADV38-2, ADV38-3
const W2 = Actor.define("w382", { methods: { wait: { result: Schema.Number } } })
const w2 = Actor.implement(W2)({ methods: { wait: Child.invocation(W2.methods.wait, {}) } })
/** A call running when its provider's scope ends: what its caller hears (within 2 seconds). */
const pendingAtStop = (layer: Layer.Layer<any>) => Effect.gen(function* () {
  const fiber = yield* (Effect.gen(function* () {
    const c = yield* Actor.client(W2)()
    const f = yield* Effect.forkDetach(c.wait())
    yield* Effect.sleep("100 millis")
    return f
  }).pipe(Effect.provide(layer)) as Effect.Effect<Fiber.Fiber<unknown, unknown>>)
  const exit = yield* Effect.exit(Effect.timeout(Fiber.join(fiber), "2 seconds"))
  return Exit.isFailure(exit) && String(exit.cause).includes("TimeoutError") ? "still waiting" : kind(exit)
})
const adv382 = check("ADV38-2 memory: a call running when the provider's scope ends is interrupted (README: its running calls are interrupted), not left waiting for ever", Effect.gen(function* () {
  assert.equal(yield* pendingAtStop(ShemProvider.host(w2).pipe(Layer.provideMerge(ShemProvider.memory))), "interrupted")
}) as never)
const adv383 = check("ADV38-3 memory: re-attaching a pending receipt through a provider whose scope has ended is interrupted, as a call through it is, not left waiting for ever", Effect.gen(function* () {
  const { p, receipt } = yield* (Effect.gen(function* () {
    const c = yield* Actor.client(W2)()
    const receipt = yield* c.wait.submit()
    return { p: yield* Effect.context<never>(), receipt }
  }).pipe(Effect.provide(ShemProvider.host(w2).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<any>)
  const exit = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(W2)(receipt), (call: any) => call as Effect.Effect<unknown, unknown>).pipe(Effect.provideContext(p)) as Effect.Effect<unknown, unknown>, "2 seconds"))
  assert.equal(Exit.isFailure(exit) && String(exit.cause).includes("TimeoutError") ? "still waiting" : kind(exit), "interrupted")
}) as never)

// ---------------------------------------------------------------- ADV38-4
// Effect AI reports a provider's mid-stream failure as an `error` part (Response.ErrorPart, "the model
// encountered an error"); the stream itself ends normally.
const erring = (part: unknown) => Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: () => Effect.succeed([]),
  streamText: () => Stream.make({ type: "text-delta", id: "t1", delta: "Partial" } as never, part as never)
}))
const adv384 = check("ADV38-4 Model.languageModel: a turn whose stream reports the model's error (an error part) fails \"model failed\", not a successful prompt with partial text", Effect.gen(function* () {
  const outcome = (part: unknown) => Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const exit = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go" })))
    return Exit.isSuccess(exit) ? `succeeded: ${JSON.stringify((exit.value as Harness.Reply).text)}` : String(exit.cause).includes("model failed") ? "model failed" : kind(exit)
  }).pipe(Effect.provide(ShemProvider.host(Harness.native({ workspaceTools: false, contextFiles: [] })).pipe(
    Layer.provide(Model.languageModel), Layer.provideMerge(ShemProvider.memory), Layer.provide(erring(part)))))
  const errorPart = yield* outcome({ type: "error", error: new Error("overloaded") })
  assert.equal(errorPart, "model failed")
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv382
  yield* adv383
  yield* adv384
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
