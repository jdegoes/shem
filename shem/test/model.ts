// Model.languageModel over Effect AI: a fake LanguageModel provider (built
// with LanguageModel.make) streams text deltas and a tool call; one turn
// through Model.Turn, then a whole native harness exchange on it.
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import * as Ch from "effect/Channel"
import * as LanguageModel from "effect/ai/LanguageModel"
import { Actor, Fn, Harness, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const seen: string[] = []
const fake = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: () => Effect.succeed([]),
  streamText: (options) => {
    const prompt = JSON.stringify(options.prompt)
    seen.push(`tools:${options.tools.map((t) => t.name).join(",")}`)
    return prompt.includes("tool-result")
      ? Stream.make({ type: "text-delta", id: "t2", delta: "All " } as never, { type: "text-delta", id: "t2", delta: "done." } as never)
      : Stream.make({ type: "text-delta", id: "t1", delta: "Reading" } as never, { type: "tool-call", id: "c1", name: "read", params: { path: "a.txt" } } as never)
  }
}))

const program = Effect.gen(function* () {
  // M1. One turn: deltas are elements, the tool call is in the result.
  const turn = yield* Fn.client(Model.Turn)
  const deltas: string[] = []
  const r = yield* (Ch.runForEach(turn({ system: "s", messages: [{ role: "user", text: "hi" }], tools: [{ name: "read", description: "Read", parameters: Harness.representation(Schema.Struct({ path: Schema.String })) }] }) as never,
    (d: string) => Effect.sync(() => { deltas.push(d) })) as Effect.Effect<{ text: string; calls: ReadonlyArray<Model.ToolCall> }>)
  assert.deepEqual([deltas, r.text, r.calls.map((c) => [c.name, c.params])], [["Reading"], "Reading", [["read", { path: "a.txt" }]]])
  ok("M1 Model.Turn over Effect AI: deltas streamed, tool calls returned, not executed")

  // M2. A native harness on it: the tool runs in the workspace; the model sees the result.
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "m" })
  yield* ws.upload({ files: { "a.txt": "hello" } })
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Be useful.", workspace: Actor.idOf(ws) })
  const exit = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "Read a.txt" })))
  assert.ok(Exit.isSuccess(exit))
  const reply = exit.value
  assert.equal(reply.text, "All done.")
  assert.deepEqual(reply.transcript.filter((e) => e.role === "tool").map((e) => e.role === "tool" ? e.result : null), ["hello"])
  assert.ok(seen.some((s) => s.includes("read") && s.includes("exec")))
  ok("M2 a native harness over Effect AI's LanguageModel, with workspace tools")
})

const env = Layer.mergeAll(
  Model.languageModel,
  ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
  ShemProvider.host(Harness.native()).pipe(Layer.provide(Model.languageModel))
).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(fake))

Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })
