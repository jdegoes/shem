/**
 * Adversarial regressions, pass 42: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Harness, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const say = (text: string): ClaudeAgent.SdkMessage => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } })
const envOf = (query: ClaudeAgent.QueryFunction) => ShemProvider.host(ClaudeAgent.harness()).pipe(
  Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.merge(ClaudeAgent.layer(query), ClaudeAgent.memorySessions)),
  Layer.provideMerge(ShemProvider.memory))

// ---------------------------------------------------------------- ADV42-1
// Decision 223 made ClaudeAgent's transcript record "the text the session was given", so its history mirrors
// the SDK session as the native harness's does (a `[steering] ...` user entry for steering a prompt took).
// Steering a prompt takes MID-RUN is forwarded to the session (and counted in `steered`), but the run's
// transcript records only assistant and tool entries: the history lacks what the session was told.
const adv421 = check("ADV42-1 ClaudeAgent: steering a prompt takes mid-run is in its transcript (as the native harness records it)", Effect.gen(function* () {
  const received: Array<string> = []
  const sdk: ClaudeAgent.QueryFunction = ({ prompt }) => {
    const input = prompt[Symbol.asyncIterator]()
    async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
      const first = await input.next()
      if (first.done) return
      received.push(first.value.message.content)
      yield say("thinking")
      await new Promise((resolve) => setTimeout(resolve, 100))
      yield say("working")                                // the harness forwards the steering on this event
      const steer = await input.next()
      if (steer.done) return
      received.push(steer.value.message.content)
      yield say("noted")
      yield { type: "result", subtype: "success", session_id: "s42", num_turns: 2, result: "noted", user_message_uuids: [first.value.uuid, steer.value.uuid] }
    }
    const it = run()
    return { [Symbol.asyncIterator]: () => it, interrupt: async () => undefined }
  }
  const out = yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    let steered = false
    const reply = yield* Ch.runForEach(h.prompt({ text: "go" }), () => steered ? Effect.void : (steered = true, h.steer({ text: "metric" })))
    return { reply, history: yield* h.history() }
  }).pipe(Effect.provide(envOf(sdk))) as Effect.Effect<{ reply: unknown; history: ReadonlyArray<{ readonly role: string; readonly text?: string }> }>)
  assert.ok(received.includes("[steering] metric"), `the SDK received ${JSON.stringify(received)}`)
  assert.ok(out.history.some((e) => e.role === "user" && (e.text ?? "").includes("[steering] metric")), `the history: ${JSON.stringify(out.history)}`)
}) as never)

// ---------------------------------------------------------------- ADV42-2
// A prompt that runs out of turns fails with "turn limit" (guide; `failureOf` maps the SDK's `error_max_turns`).
// But `read` checks for steering still unanswered BEFORE it looks at the result's subtype: an error result
// that answers the prompt while forwarded steering is queued is skipped ("the session goes on"), and the
// SDK's answer to the queued steering (a success, a turn of its own) ends the run: the prompt that hit its
// turn limit succeeds, its failure lost. The native harness fails the prompt whatever steering is queued.
const adv422 = check("ADV42-2 ClaudeAgent: a run that hits its turn limit fails the prompt even with steering queued", Effect.gen(function* () {
  const sdk: ClaudeAgent.QueryFunction = ({ prompt }) => {
    const input = prompt[Symbol.asyncIterator]()
    async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
      const first = await input.next()
      if (first.done) return
      yield say("thinking")
      await new Promise((resolve) => setTimeout(resolve, 100))
      yield say("still thinking")                         // the harness forwards the steering on this event
      const steer = await input.next()
      if (steer.done) return
      // the prompt's turns run out: an error result for it
      yield { type: "result", subtype: "error_max_turns", session_id: "s42b", num_turns: 2, user_message_uuids: [first.value.uuid] }
      // as the SDK in streaming input mode: the queued message gets a turn of its own
      yield say("ok")
      yield { type: "result", subtype: "success", session_id: "s42b", num_turns: 1, result: "ok", user_message_uuids: [steer.value.uuid] }
    }
    const it = run()
    return { [Symbol.asyncIterator]: () => it, interrupt: async () => undefined }
  }
  const exit = yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    let steered = false
    return yield* Effect.exit(Ch.runForEach(h.prompt({ text: "go" }), () => steered ? Effect.void : (steered = true, h.steer({ text: "metric" }))))
  }).pipe(Effect.provide(envOf(sdk))) as Effect.Effect<Exit.Exit<unknown, unknown>>)
  assert.ok(Exit.isFailure(exit) && String(exit.cause).includes("turn limit"), `the prompt ended ${String(Exit.isSuccess(exit) ? JSON.stringify(exit.value) : exit.cause)}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv421
  yield* adv422
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
