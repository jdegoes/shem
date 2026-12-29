// The Harness definition over the Claude Agent SDK, with a fake `query`
// that behaves as the SDK documents: streaming input, one result per
// response (covering the messages it answered), sessions resumed by id,
// `interrupt()` ending the response with `error_during_execution`.
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Harness, ShemProvider } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("claude-agent")

const ok = (name: string) => console.log(`ok - ${name}`)

// ---- A fake SDK.
const calls: Array<ClaudeAgent.Options> = []
let gate: () => void = () => {}
let interrupted = false
let sessions = 0
const query: ClaudeAgent.QueryFunction = ({ prompt, options = {} }) => {
  calls.push(options)
  const session = (options.resume as string | undefined) ?? `s-${++sessions}`
  let stop: (() => void) | undefined
  const input = prompt[Symbol.asyncIterator]()
  async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
    const say = (text: string): ClaudeAgent.SdkMessage => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } })
    const done = (uuids: ReadonlyArray<string>, extra: object = {}): ClaudeAgent.SdkMessage =>
      ({ type: "result", subtype: "success", session_id: session, num_turns: 1, user_message_uuids: uuids, ...extra }) as ClaudeAgent.SdkMessage
    while (true) {
      const next = await input.next()
      if (next.done) return
      const m = next.value
      const text = m.message.content
      yield { type: "system", subtype: "init" } as ClaudeAgent.SdkMessage
      if (options.outputFormat) { yield done([m.uuid], { result: "", structured_output: { score: 7, verdict: "fine" } }); continue }
      if (text === "/compact") { yield done([m.uuid], { result: "summary of it all" }); continue }
      if (text === "Read it.") {
        yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Reading." }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.md" } }] } }
        yield { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "hello" }] } }
        yield say("It says hello.")
        yield done([m.uuid], { result: "It says hello.", num_turns: 2 })
        continue
      }
      if (text === "Slow.") {
        yield say("thinking")
        await new Promise<void>((resolve) => { gate = resolve })
        yield say("still working")
        const steer = await input.next()                 // the steering joins this response
        const s = steer.done ? "" : steer.value.message.content
        yield say(`heard: ${s}`)
        yield done([m.uuid, ...(steer.done ? [] : [steer.value.uuid])], { result: `heard: ${s}` })
        continue
      }
      if (text === "Hang.") {
        yield say("starting")
        await new Promise<void>((resolve) => { stop = resolve })
        yield { type: "result", subtype: "error_during_execution", session_id: session, num_turns: 1, user_message_uuids: [m.uuid] } as ClaudeAgent.SdkMessage
        continue
      }
      if (text === "Loop.") { yield { type: "result", subtype: "error_max_turns", session_id: session, num_turns: 9, user_message_uuids: [m.uuid] } as ClaudeAgent.SdkMessage; continue }
      yield say(`echo: ${text}`)
      yield done([m.uuid], { result: `echo: ${text}` })
    }
  }
  const it = run()
  return {
    [Symbol.asyncIterator]: () => it,
    interrupt: async () => { interrupted = true; stop?.() }
  }
}

const env = ShemProvider.host(ClaudeAgent.harness()).pipe(
  Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.merge(ClaudeAgent.layer(query, { allowedTools: ["Read"] }), ClaudeAgent.memorySessions)),
  Layer.provideMerge(ShemProvider.memory)
)
// Hosting the harness without `ClaudeAgent.run` does not compile: its requirements are typed.
// @ts-expect-error Fn.Available<"claude.run"> is missing
export const missing: Layer.Layer<unknown, never, never> = ShemProvider.host(ClaudeAgent.harness()).pipe(Layer.provideMerge(ShemProvider.memory))

const collect = <E, A, Env>(ch: Channel.Channel<Harness.Event, E, A, unknown, unknown, unknown, Env>) => Effect.gen(function* () {
  const events: Array<Harness.Event> = []
  const reply = yield* Ch.runForEach(ch, (e) => Effect.sync(() => { events.push(e) }))
  return { events, reply }
})

const program = Effect.gen(function* () {
  // CA1. A prompt: events stream, the reply carries the transcript; the next prompt resumes the session.
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Be brief.", workspace: null })
  const { events, reply } = yield* collect(h.prompt({ text: "Read it." }))
  assert.deepEqual(events.map((e) => e.type), ["text", "tool", "result", "text"])
  assert.deepEqual([reply.text, reply.steps, reply.transcript.length], ["It says hello.", 2, 4])
  assert.deepEqual([calls[0]!.systemPrompt, calls[0]!.allowedTools, calls[0]!.resume], ["Be brief.", ["Read"], undefined])
  assert.equal((yield* collect(h.prompt({ text: "Again." }))).reply.text, "echo: Again.")
  assert.equal(calls[1]!.resume, "s-1")
  assert.equal((yield* h.history()).length, 6)
  ok("CA1 a prompt runs the SDK; the next prompt resumes its session")

  // CA2. Structured output: the result's Schema becomes the SDK's outputFormat.
  const Verdict = Schema.Struct({ score: Schema.Int, verdict: Schema.NonEmptyString })
  const { data } = yield* Harness.structured(h, Verdict)("Judge.")
  assert.deepEqual(data, { score: 7, verdict: "fine" })
  const format = calls[calls.length - 1]!.outputFormat as { type: string; schema: { required: Array<string> } }
  assert.deepEqual([format.type, format.schema.required], ["json_schema", ["score", "verdict"]])
  ok("CA2 structured output through the SDK's outputFormat")

  // CA3. Steering joins the running session.
  const slow = yield* Effect.forkChild(collect(h.prompt({ text: "Slow." })))
  for (let i = 0; i < 200 && calls.length < 4; i++) yield* Effect.sleep(2)
  assert.ok(calls.length >= 4, "the control: the Slow prompt's query had not started in 400 ms, so the steering would not reach a running session")
  yield* Effect.sleep(10)
  yield* h.steer({ text: "use metric units" })
  gate()
  assert.equal((yield* Fiber.join(slow)).reply.text, "heard: [steering] use metric units")
  ok("CA3 steering reaches the running session")

  // CA4. Interrupt interrupts the run, which interrupts the query.
  const hang = yield* Effect.forkChild(collect(h.prompt({ text: "Hang." })))
  for (let i = 0; i < 200 && calls.length < 5; i++) yield* Effect.sleep(2)
  yield* Effect.sleep(10)
  yield* h.interrupt()
  const exit = yield* Fiber.await(hang)
  assert.ok(Exit.isFailure(exit) && Exit.hasInterrupts(exit))
  for (let i = 0; i < 200 && !interrupted; i++) yield* Effect.sleep(2)
  assert.equal(interrupted, true)
  ok("CA4 interrupt interrupts the SDK's query")

  // CA5. A run that hits the SDK's turn limit fails with the harness's failure.
  const failed = yield* Effect.exit(collect(h.prompt({ text: "Loop." })))
  assert.ok(Exit.isFailure(failed) && JSON.stringify(failed.cause).includes("step limit"))
  ok("CA5 the SDK's limits are the harness's failures")

  // CA6. Compact sends /compact; the summary becomes the history.
  assert.equal(yield* h.compact(), "summary of it all")
  assert.deepEqual(yield* h.history(), [{ role: "summary", text: "summary of it all" }])
  ok("CA6 compact")

  // CA8. Concurrent prompts: a second run while one is in flight forks the session.
  const before = calls.length
  const long = yield* Effect.forkChild(collect(h.prompt({ text: "Hang." })))
  for (let i = 0; i < 200 && calls.length === before; i++) yield* Effect.sleep(2)
  assert.equal((yield* collect(h.prompt({ text: "Meanwhile." }))).reply.text, "echo: Meanwhile.")
  assert.deepEqual([calls[before]!.forkSession, calls[before + 1]!.forkSession], [undefined, true])
  yield* h.interrupt()
  yield* Fiber.await(long)
  ok("CA8 a prompt while another runs forks the SDK session")

  // CA7. Sessions in the provider's Store: a harness restored after a restart resumes its SDK session.
  const store = yield* Effect.map(Layer.build(ShemProvider.memoryStore), (ctx) => Layer.succeedContext(ctx))
  const boot = ShemProvider.host(ClaudeAgent.harness()).pipe(
    Layer.provide(ClaudeAgent.run),
    Layer.provide(Layer.merge(ClaudeAgent.layer(query), ClaudeAgent.storeSessions)),
    Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
  const id = yield* Effect.gen(function* () {
    const h1 = yield* Actor.create(Harness.Harness)({ instructions: "Remember.", workspace: null })
    yield* collect(h1.prompt({ text: "One." }))
    return Actor.idOf(h1)
  }).pipe(Effect.provide(boot))
  const first = calls[calls.length - 1]!
  yield* Effect.gen(function* () {
    const h2 = Actor.fromId(Harness.Harness)(id)
    assert.equal((yield* collect(h2.prompt({ text: "Two." }))).reply.text, "echo: Two.")
  }).pipe(Effect.provide(boot))
  assert.deepEqual([first.resume, typeof calls[calls.length - 1]!.resume], [undefined, "string"])
  ok("CA7 a restored harness resumes its SDK session (storeSessions)")
})
Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(env))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
