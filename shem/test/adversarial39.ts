/**
 * Adversarial regressions, pass 39: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Stream } from "effect"
import * as Ch from "effect/Channel"
import * as LanguageModel from "effect/ai/LanguageModel"
import * as Response from "effect/ai/Response"
import { Actor, ClaudeAgent, Harness, Model, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const kind = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"

// ---------------------------------------------------------------- ADV39-1
// The Claude Agent SDK ends a turn that hit an API error with a result message of subtype "success" and
// `is_error: true`, its `result` the error text (sdk.d.ts, SDKResultMessage: "subtype "success" carries the
// final assistant text in result — or, with is_error true, the error text when the turn ended on an API
// error"). ClaudeAgent.run reads only the subtype, so the prompt succeeds with the error text as its reply.
const apiError: ClaudeAgent.QueryFunction = ({ prompt }) => {
  const input = prompt[Symbol.asyncIterator]()
  async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
    const next = await input.next()
    if (next.done) return
    yield { type: "result", subtype: "success", is_error: true, session_id: "s-err", num_turns: 1, result: "API Error: 529 overloaded", user_message_uuids: [next.value.uuid] } as ClaudeAgent.SdkMessage
  }
  const it = run()
  return { [Symbol.asyncIterator]: () => it, interrupt: async () => undefined }
}
const adv391 = check("ADV39-1 ClaudeAgent: an SDK result reporting an API error (subtype \"success\", is_error true) fails the prompt \"model failed\", not a success whose reply is the error text", Effect.gen(function* () {
  const env = ShemProvider.host(ClaudeAgent.harness()).pipe(
    Layer.provide(ClaudeAgent.run),
    Layer.provide(Layer.merge(ClaudeAgent.layer(apiError), ClaudeAgent.memorySessions)),
    Layer.provideMerge(ShemProvider.memory))
  const outcome = yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const exit = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go" })))
    return Exit.isSuccess(exit) ? `succeeded: ${JSON.stringify((exit.value as Harness.Reply).text)}` : String(exit.cause).includes("model failed") ? "model failed" : kind(exit)
  }).pipe(Effect.provide(env)) as Effect.Effect<string>)
  assert.equal(outcome, "model failed")
}) as never)

// ---------------------------------------------------------------- ADV39-2
// Effect AI's finish part carries the reason generation ended; "error" is "the model encountered an error"
// (Response.ts FinishReason). Decision 220 made an `error` part fail the turn; a stream that reports the
// error as its finish reason (no error part) still succeeds with the partial text before it.
const finishing = (reason: string) => Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: () => Effect.succeed([]),
  streamText: () => Stream.make(
    { type: "text-delta", id: "t1", delta: "Partial" } as never,
    { type: "finish", reason, usage: new Response.Usage({ inputTokens: { total: 1 }, outputTokens: { total: 1 } }) } as never)
}))
const adv392 = check("ADV39-2 Model.languageModel: a turn whose stream finishes with reason \"error\" fails \"model failed\" (as an error part does, decision 220), not a success with partial text", Effect.gen(function* () {
  const outcome = (reason: string) => Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const exit = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go" })))
    return Exit.isSuccess(exit) ? `succeeded: ${JSON.stringify((exit.value as Harness.Reply).text)}` : String(exit.cause).includes("model failed") ? "model failed" : kind(exit)
  }).pipe(Effect.provide(ShemProvider.host(Harness.native({ workspaceTools: false, contextFiles: [] })).pipe(
    Layer.provide(Model.languageModel), Layer.provideMerge(ShemProvider.memory), Layer.provide(finishing(reason)))))
  // (a normal finish still succeeds)
  assert.deepEqual({ stop: yield* outcome("stop"), error: yield* outcome("error") }, { stop: "succeeded: \"Partial\"", error: "model failed" })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv391
  yield* adv392
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
