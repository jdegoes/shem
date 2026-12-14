/**
 * Adversarial regressions, pass 11: each check is a bug an adversarial read
 * found (it failed before its fix; decision 193). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import * as LanguageModel from "effect/ai/LanguageModel"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Fn, Harness, Model, ShemProvider, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV11-1
// An unbound method tool is bound per instance through the constructor's
// `bindings`, a record by tool name; one this instance did not bind
// answers the model "not bound" (Harness.ts `onModel`). The lookup is
// `c.provided.harness.bindings[call.name]`, a plain object's property, so a
// tool named like an Object.prototype member ("toString", "constructor",
// "valueOf") finds the prototype's function: `bound.key` is undefined,
// `respelled(undefined, undefined)` throws, the turn crashes, and the
// prompt ends interrupted instead of the model hearing "not bound".
const Approver1 = Actor.define("approver111", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Boolean } } })
const model1 = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
  ? { text: "done" }
  : { text: "", calls: [{ id: "c1", name: "toString", params: { what: "x" } }] })
const adv111 = check("ADV11-1 an unbound method tool named like an Object member, not bound here, answers the model 'not bound'", Effect.gen(function* () {
  const loop = Harness.loop({ tools: [Actor.tool(Approver1.methods.approve, { name: "toString" })], workspaceTools: false, contextFiles: [] })
  const exit = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null, bindings: {} })
    return yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go" })))
  }).pipe(Effect.provide(ShemProvider.host(loop).pipe(Layer.provide(model1), Layer.provideMerge(ShemProvider.memory))))
  assert.ok(Exit.isSuccess(exit), `the prompt did not finish: ${String(exit)}`)
  const tool = exit.value.transcript.find((e) => e.role === "tool") as { result: unknown } | undefined
  assert.match(String(tool?.result), /not bound/)
}) as never)

// ---------------------------------------------------------------- ADV11-2
// ClaudeAgent.ts `run`: "a second run of a conversation while one is in
// flight forks its session (it sees the conversation so far and does not
// replace it)". In-flight runs are a Set keyed by conversation, and a run
// forks only when a session is already stored (`fork = inFlight.has(c) &&
// resume !== undefined`). A harness's first prompt has no session until its
// result, so a second prompt meanwhile does not fork: it stores its own
// session as the conversation's (replacing it), and its finalizer deletes
// the conversation from `inFlight` while the first run is still going. A
// third prompt, while the first still runs, is then not a fork either: it
// resumes the second's session as if it were the conversation.
const calls2: Array<ClaudeAgent.Options> = []
let release2: () => void = () => {}
let sessions2 = 0
const query2: ClaudeAgent.QueryFunction = ({ prompt, options = {} }) => {
  calls2.push(options)
  const session = (options.resume as string | undefined) ?? `s-${++sessions2}`
  const input = prompt[Symbol.asyncIterator]()
  async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
    while (true) {
      const next = await input.next()
      if (next.done) return
      const text = next.value.message.content
      yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: `on ${text}` }] } }
      if (text === "Wait.") await new Promise<void>((resolve) => { release2 = resolve })
      yield { type: "result", subtype: "success", session_id: session, num_turns: 1, result: `echo: ${text}`, user_message_uuids: [next.value.uuid] } as ClaudeAgent.SdkMessage
    }
  }
  const it = run()
  return { [Symbol.asyncIterator]: () => it, interrupt: async () => { release2() } }
}
const adv112 = check("ADV11-2 ClaudeAgent: prompts while a fresh harness's first prompt runs fork, and do not take over its session", Effect.gen(function* () {
  const env = ShemProvider.host(ClaudeAgent.harness()).pipe(
    Layer.provide(ClaudeAgent.run),
    Layer.provide(Layer.merge(ClaudeAgent.layer(query2), ClaudeAgent.memorySessions)),
    Layer.provideMerge(ShemProvider.memory))
  yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const first = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "Wait." })))
    for (let i = 0; i < 200 && calls2.length === 0; i++) yield* Effect.sleep(2)
    assert.equal(calls2.length, 1, "the control: the first prompt's model call had not started in 400 ms")
    yield* Ch.runDrain(h.prompt({ text: "Second." }))     // while the first runs
    yield* Ch.runDrain(h.prompt({ text: "Third." }))      // the first still runs
    release2()
    yield* Fiber.join(first)
    assert.equal(calls2.length, 3)
    // the third run is concurrent with the first: a fork, not a resumption of the second's session as the conversation
    assert.ok(calls2[2]!.forkSession === true || calls2[2]!.resume === undefined,
      `the third prompt, while the first ran, resumed ${String(calls2[2]!.resume)} without forking`)
  }).pipe(Effect.provide(env))
}) as never)

// ---------------------------------------------------------------- ADV11-3
// A prompt's result arrives as the `finish` tool's params: JSON, as the
// model writes it (the tool's parameters reach the model as the Schema's
// JSON form), and the Reply's `data` is "the structured result ... (encoded)".
// But `onModel` checks the params with `Schema.decodeUnknownExit` of the
// rebuilt Schema (its type side, not its JSON codec, as tool arguments are
// read with `fromJson`), and `Harness.structured` decodes `data` the same
// way. A Schema whose JSON form differs from its type (a `Date`, read from
// an ISO string) never accepts what the model can send: every finish is
// answered "does not match", until the step limit.
const When3 = Schema.Struct({ when: Schema.Date })
const model3 = Model.scripted(() => ({ text: "", calls: [{ id: "f", name: "finish", params: { when: "2026-01-02T03:04:05.000Z" } }] }))
const adv113 = check("ADV11-3 Harness.structured with a Date field accepts the model's JSON finish and decodes it", Effect.gen(function* () {
  const exit = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* Effect.exit(Harness.structured(h, When3)("When?"))
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ workspaceTools: false, contextFiles: [], maxSteps: 3 })).pipe(Layer.provide(model3), Layer.provideMerge(ShemProvider.memory))))
  assert.ok(Exit.isSuccess(exit), `structured failed: ${String(exit).slice(0, 300)}`)
  assert.ok(exit.value.data.when instanceof Date && exit.value.data.when.getTime() === Date.UTC(2026, 0, 2, 3, 4, 5))
}) as never)

// ---------------------------------------------------------------- ADV11-4
// The loop harness checks a step's tool calls itself (Harness.ts
// `onModel`): an unknown tool, or params that do not decode, is answered to
// the model ("unknown tool ...", "invalid arguments for ..."), and params
// are read as JSON through the tool's Schema (`fromJson`). But
// `Model.languageModel` hands Effect AI a toolkit of `Tool.dynamic` tools
// whose parameters are the rebuilt Schemas' type side
// (`fromRepresentation(t.parameters)`), so Effect AI validates every tool
// call first: a call to a tool not in the step, params of the wrong type,
// and any params whose JSON form differs from their type (a `Date` sent as
// an ISO string: "Expected a valid Date") fail the stream's decoding, and the
// whole prompt fails "model failed". The harness's handling never runs on
// the production model (Model.scripted, which the tests use, skips Effect AI).
const At4 = Fn.define("at114", { argument: { when: Schema.Date }, result: Schema.String })
const at4 = Fn.implement(At4)(({ when }) => Effect.succeed(when.toISOString()))
const step4 = (call: { name: string; params: unknown }) => Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: () => Effect.succeed([]),
  streamText: (options) => JSON.stringify(options.prompt).includes("tool-result")
    ? Stream.make({ type: "text-delta", id: "t2", delta: "ok" } as never)
    : Stream.make({ type: "tool-call", id: "c1", ...call } as never)
}))
const adv114 = check("ADV11-4 Model.languageModel leaves a step's tool calls to the harness: unknown tools, bad params and JSON-form params", Effect.gen(function* () {
  const cases = [
    { what: "a tool taking a Date, its ISO string", call: { name: "at114", params: { when: "2026-01-02T03:04:05.000Z" } }, expect: /^2026-01-02T03:04:05\.000Z$/ },
    { what: "a tool the step does not have", call: { name: "nope", params: {} }, expect: /unknown tool/ },
    { what: "params of the wrong type", call: { name: "at114", params: { when: 5 } }, expect: /invalid arguments/ }
  ]
  const wrong: Array<string> = []
  for (const c of cases) {
    const exit = yield* Effect.gen(function* () {
      const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
      return yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go" })))
    }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [At4], workspaceTools: false, contextFiles: [], maxSteps: 3 })).pipe(
      Layer.provide(Layer.merge(Model.languageModel, at4)), Layer.provideMerge(ShemProvider.memory), Layer.provide(step4(c.call)))))
    const tool = Exit.isSuccess(exit) ? exit.value.transcript.find((e) => e.role === "tool") as { result: unknown } | undefined : undefined
    if (!c.expect.test(String(tool?.result))) wrong.push(`${c.what}: ${Exit.isSuccess(exit) ? `the model heard ${JSON.stringify(tool?.result)}` : `the prompt ended ${String(exit.cause).slice(0, 80)}`}`)
  }
  assert.deepEqual(wrong, [])
}) as never)

// ---------------------------------------------------------------- ADV11-5
// (From the type pass, decision 193.) Requests are routed to a child by owner
// and name: two children awaiting one name with different signatures would
// split what the types (by signature) and the runtime (by name) say. Refused
// when the node is built.
const Split1 = Fn.define("split115", { argument: { a: Schema.String }, result: Schema.Number })
const Split2 = Fn.define("split115", { argument: { b: Schema.Number }, result: Schema.Number })
const SplitRoot = Actor.define("splitroot115", { methods: { go: {} } })
const adv115 = check("ADV11-5 two children awaiting one name with different signatures are refused when built", Effect.sync(() => {
  assert.throws(() => Actor.implement(SplitRoot)({ methods: { go: Method.implement(SplitRoot.methods.go)({ calls: { a: Call.one(Split1), b: Call.one(Split2) } }) } }), /another signature/)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv111
  yield* adv112
  yield* adv113
  yield* adv114
  yield* adv115
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
