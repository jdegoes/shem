/**
 * Adversarial regressions, pass 41: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer } from "effect"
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

// ---------------------------------------------------------------- ADV41-1
// "Steering joins the next model turn of each open prompt; given during a prompt's last turn, it joins the
// next prompt's first" (guide). ClaudeAgent's harness forwards steering to the run on each event it yields
// and counts it as seen at once; the run, meanwhile, keeps pulling the SDK: the result that follows the last
// event (as the SDK sends it, right after) ends the run and closes its inbox before the forwarded steering
// reaches it, so `push` drops it. The reply says `steered: 1`, `served` drops it from `steers`, and no prompt
// ever gets it: neither the SDK (a queued message would get a turn of its own) nor the next prompt.
const adv411 = check("ADV41-1 ClaudeAgent: steering forwarded on a run's last event, as its result arrives, is not lost (the SDK answers it, or the next prompt gets it)", Effect.gen(function* () {
  let steered = (): void => {}
  const received: Array<string> = []
  const sdk: ClaudeAgent.QueryFunction = ({ prompt }) => {
    const input = prompt[Symbol.asyncIterator]()
    async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
      const first = await input.next()
      if (first.done) return
      received.push(first.value.message.content)
      yield say("thinking")
      if (received.length === 1) await new Promise<void>((resolve) => { steered = resolve })
      yield say("done")                                   // the last event: the harness forwards the steering on it
      yield { type: "result", subtype: "success", session_id: "s41", num_turns: 1, result: "done", user_message_uuids: [first.value.uuid] }
      // as the SDK: a message queued meanwhile gets a turn of its own
      const next = await Promise.race([input.next(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 200))])
      if (next !== null && !next.done) {
        received.push(next.value.message.content)
        yield say("ack")
        yield { type: "result", subtype: "success", session_id: "s41", num_turns: 1, result: "ack", user_message_uuids: [next.value.uuid] }
      }
    }
    const it = run()
    return { [Symbol.asyncIterator]: () => it, interrupt: async () => undefined }
  }
  yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const running = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "go" })))
    yield* Effect.sleep(50)
    yield* h.steer({ text: "metric" })
    steered()
    yield* Fiber.join(running)
    yield* Ch.runDrain(h.prompt({ text: "second" }))
  }).pipe(Effect.provide(envOf(sdk))) as Effect.Effect<void>)
  // the steering reached the SDK: as a message of the first run, or in the second prompt's text
  assert.ok(received.some((m) => m.includes("[steering] metric")), `the SDK received ${JSON.stringify(received)}`)
}) as never)

// ---------------------------------------------------------------- ADV41-2
// ClaudeAgent's "history is a mirror of the SDK's session" (guide), and the native harness records steering a
// prompt took in its transcript (a `[steering] ...` user entry), so `history` holds it. ClaudeAgent starts a
// prompt with the steering it takes joined to the text it sends the SDK, but records only the bare prompt text
// in the transcript: the history lacks what the session was told.
const adv412 = check("ADV41-2 ClaudeAgent: steering a prompt takes at its start is in its transcript (the history mirrors what the SDK session was sent)", Effect.gen(function* () {
  const sent: Array<string> = []
  const sdk: ClaudeAgent.QueryFunction = ({ prompt }) => {
    const input = prompt[Symbol.asyncIterator]()
    async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
      const first = await input.next()
      if (first.done) return
      sent.push(first.value.message.content)
      yield say("ok")
      yield { type: "result", subtype: "success", session_id: "s41b", num_turns: 1, result: "ok", user_message_uuids: [first.value.uuid] }
    }
    const it = run()
    return { [Symbol.asyncIterator]: () => it, interrupt: async () => undefined }
  }
  const history = yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    yield* h.steer({ text: "metric" })
    yield* Ch.runDrain(h.prompt({ text: "go" }))
    return yield* h.history()
  }).pipe(Effect.provide(envOf(sdk))) as Effect.Effect<ReadonlyArray<{ readonly role: string; readonly text?: string }>>)
  assert.ok(sent[0]!.includes("[steering] metric"), "the SDK was sent the steering")
  assert.ok(history.some((e) => e.role === "user" && (e.text ?? "").includes("[steering] metric")), `the history: ${JSON.stringify(history)}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv411
  yield* adv412
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
