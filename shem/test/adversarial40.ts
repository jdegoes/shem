/**
 * Adversarial regressions, pass 40: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Fn, Harness, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV40-1
// The SDK's result echoes the sends its turn answered in `user_message_uuids`, "absent ... from older producers
// (fall back to user_message_uuid)" (sdk.d.ts, SDKResultError.user_message_uuids; SDKResultSuccess has both).
// ClaudeAgent.run falls back to *every* send so far instead, so a result that names only the prompt
// (`user_message_uuid`) while steering waits in the queue ends the run: the SDK's next turn, which answers
// the steering, is never read, and the prompt's reply is the earlier turn's.
// Two handshakes, so the order does not hang on timing: the test steers only once the SDK is waiting
// (`waiting`), and the SDK goes on only once the steering is sent (`steered`), however late either comes.
let steered = (): void => {}
let steeredP = Promise.resolve()
let waiting = (): void => {}
let waitingP = Promise.resolve()
const olderProducer: ClaudeAgent.QueryFunction = ({ prompt }) => {
  const input = prompt[Symbol.asyncIterator]()
  async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
    const first = await input.next()
    if (first.done) return
    const say = (text: string): ClaudeAgent.SdkMessage => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } })
    yield say("thinking")
    waiting()
    await steeredP
    yield say("still thinking")                        // the harness forwards the steering on this event
    const steer = await input.next()                   // queued: a turn of its own follows
    if (steer.done) return
    yield say("first answer")
    yield { type: "result", subtype: "success", session_id: "s-old", num_turns: 1, result: "first answer", user_message_uuid: first.value.uuid } as ClaudeAgent.SdkMessage
    yield say(`answer to ${steer.value.message.content}`)
    yield { type: "result", subtype: "success", session_id: "s-old", num_turns: 1, result: `answer to ${steer.value.message.content}`, user_message_uuid: steer.value.uuid } as ClaudeAgent.SdkMessage
  }
  const it = run()
  return { [Symbol.asyncIterator]: () => it, interrupt: async () => undefined }
}
const adv401 = check("ADV40-1 ClaudeAgent: a result naming only `user_message_uuid` (no `user_message_uuids`) answers that send alone; queued steering keeps the run going to its own result", Effect.gen(function* () {
  const env = ShemProvider.host(ClaudeAgent.harness()).pipe(
    Layer.provide(ClaudeAgent.run),
    Layer.provide(Layer.merge(ClaudeAgent.layer(olderProducer), ClaudeAgent.memorySessions)),
    Layer.provideMerge(ShemProvider.memory))
  steeredP = new Promise<void>((resolve) => { steered = resolve })
  waitingP = new Promise<void>((resolve) => { waiting = resolve })
  const text = yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const running = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "go" })))
    yield* Effect.promise(() => waitingP)
    yield* h.steer({ text: "metric" })
    steered()
    return (yield* Fiber.join(running) as Effect.Effect<Harness.Reply, unknown>).text
  }).pipe(Effect.provide(env)) as Effect.Effect<string>)
  assert.equal(text, "answer to [steering] metric")
}) as never)

// ---------------------------------------------------------------- ADV40-2
// The loop harness answers every tool call of a step before the next one (settle), as providers
// require: an assistant tool call with no tool result after it is refused by the Anthropic and OpenAI APIs
// (a 400: "tool_use ids were found without tool_result blocks"). The `finish` call of a structured prompt is
// the exception: (a) a finish that does not match its Schema is answered, but the step's other calls are
// neither run nor answered, so the very next model step of the prompt carries a dangling call; (b) a finish
// that matches ends the prompt with that call unanswered in the transcript, which joins the history, so every
// later prompt sends it. Checked here as the provider would: each call in what the model is sent has its result.
const Echo = Fn.define("echo", { description: "Echo", argument: { text: Schema.String }, result: Schema.String })
const echo = Fn.implement(Echo)(({ text }) => Effect.succeed(text))
const dangling = (messages: ReadonlyArray<Model.Entry>): Array<string> => {
  const answered = new Set(messages.flatMap((m) => m.role === "tool" ? [m.id] : []))
  return messages.flatMap((m) => m.role === "assistant" ? m.calls.filter((c) => !answered.has(c.id)).map((c) => `${c.name}#${c.id}`) : [])
}
const harnessWith = (reply: (a: Model.StepArgument, n: number) => Model.StepReply) => {
  let n = 0
  const unanswered: Array<string> = []
  const model = Model.scripted((a) => { unanswered.push(...dangling(a.messages)); return reply(a, n++) })
  const env = ShemProvider.host(Harness.loop({ tools: [Echo], workspaceTools: false, contextFiles: [] })).pipe(
    Layer.provide(Layer.merge(model, echo)), Layer.provideMerge(ShemProvider.memory))
  return { env, unanswered }
}
const Verdict = Schema.Struct({ score: Schema.Number })
const adv402a = check("ADV40-2a Harness.loop: a `finish` that does not match its Schema leaves no other call of its step unanswered (the retry step's messages answer every call)", Effect.gen(function* () {
  const { env, unanswered } = harnessWith((_a, n) => n === 0
    ? { text: "", calls: [{ id: "c1", name: "echo", params: { text: "hi" } }, { id: "c2", name: "finish", params: { score: "high" } }] }
    : { text: "", calls: [{ id: "c3", name: "finish", params: { score: 1 } }] })
  yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    yield* Harness.structured(h, Verdict)("judge")
  }).pipe(Effect.provide(env)) as Effect.Effect<void>)
  assert.deepEqual(unanswered, [])
}) as never)
const adv402b = check("ADV40-2b Harness.loop: a structured prompt's `finish` call does not stay unanswered in the history the next prompt sends", Effect.gen(function* () {
  const { env, unanswered } = harnessWith((a) => a.tools.some((t) => t.name === "finish")
    ? { text: "", calls: [{ id: "f1", name: "finish", params: { score: 1 } }] }
    : { text: "fine" })
  yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    yield* Harness.structured(h, Verdict)("judge")
    yield* Ch.runDrain(h.prompt({ text: "and now?" }))
  }).pipe(Effect.provide(env)) as Effect.Effect<void>)
  assert.deepEqual(unanswered, [])
}) as never)

// ---------------------------------------------------------------- ADV40-3
// A listing has "the directory's names ... the same rules as the other adapters" (WorkspaceMemory.ts). The
// in-memory adapter lists by running `ls -1A` and splitting its output on newlines, so a name holding a
// newline (a legal file name; WorkspaceLocal and Workspace.files list it whole) comes back as two names that
// do not exist.
const adv403 = check("ADV40-3 WorkspaceMemory: a file whose name holds a newline is listed as one name (as WorkspaceLocal lists it), not split in two", Effect.gen(function* () {
  const names = yield* (Effect.gen(function* () {
    const ws = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    yield* ws.write({ path: "a\nb", content: "x" })
    yield* ws.write({ path: "c", content: "x" })
    return yield* ws.list({ path: "" })
  }).pipe(Effect.provide(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<ReadonlyArray<string>>)
  assert.deepEqual(names, ["a\nb", "c"])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv401
  yield* adv402a
  yield* adv402b
  yield* adv403
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
