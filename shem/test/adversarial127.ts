/**
 * Adversarial regressions, pass 127 (runtime). A struct with renamed keys (`Schema.encodeKeys`) whose fields include
 * several JSON strings (`Schema.fromJsonString`) of different contents: the JSON form a model is shown (a structured
 * result, a tool's parameters) gave every JSON string the first one's content, so the harness refused the model's
 * exact JSON for good (`Harness.structured` failed with "turn limit") and a tool taking such an argument was never
 * run. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 8).join("\n  ")}`) }
})

const Meta = Schema.fromJsonString(Schema.Struct({ n: Schema.Number }))
const Note = Schema.fromJsonString(Schema.String)
const reports = {
  "one key renamed": Schema.Struct({ meta: Meta, note: Note }).pipe(Schema.encodeKeys({ meta: "Meta" })),
  "keys swapped": Schema.Struct({ meta: Meta, note: Note }).pipe(Schema.encodeKeys({ meta: "note", note: "meta" })),
  "a key renamed to an integer": Schema.Struct({ meta: Meta, note: Note }).pipe(Schema.encodeKeys({ note: "7" }))
} as const
const value = { meta: { n: 1 }, note: "hi" }

// ADV127-1: Harness.structured, its model sending exactly the result's JSON (what the finish tool shows)
const structured = (label: keyof typeof reports) => structuredOf(label, reports[label])
const structuredOf = <S extends Schema.Codec<typeof value, unknown>>(label: string, Report: S) => Effect.gen(function* () {
  const json = Schema.encodeSync(Schema.toCodecJson(Report))(value)
  const model = Model.scripted(() => ({ text: "", calls: [{ id: "f", name: "finish", params: json }] }))
  const env = ShemProvider.host(Harness.native({ maxTurns: 2 })).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))
  const got = yield* Effect.scoped(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* Harness.structured(h, Report)("go")
  }).pipe(Effect.provide(env)))
  if (JSON.stringify(got.data) !== JSON.stringify(value)) throw new Error(`${label}: decoded ${JSON.stringify(got.data)}`)
})

// ADV127-2: a native harness's tool whose argument is such a struct, called with exactly its JSON
const Record127 = Fn.define("adv127.record", { argument: reports["one key renamed"], result: Schema.String })
const tool = (heard: Array<unknown>) => Fn.implement(Record127)((a) => Effect.sync(() => { heard.push(a); return "recorded" }))
const toolCall = Effect.gen(function* () {
  const heard: Array<unknown> = []
  const json = Schema.encodeSync(Schema.toCodecJson(reports["one key renamed"]))(value)
  const model = Model.scripted((a) => a.messages.some((m) => m.role === "tool") ? { text: "done" } : { text: "", calls: [{ id: "c", name: "adv127.record", params: json }] })
  const env = ShemProvider.host(Harness.native({ tools: [Record127] })).pipe(Layer.provide(Layer.merge(model, tool(heard))), Layer.provideMerge(ShemProvider.memory))
  const reply = yield* Effect.scoped(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(env)))
  const answer = reply.transcript.find((e) => e.role === "tool")
  if (answer === undefined || answer.role !== "tool" || answer.failed) throw new Error(`the tool call was answered as failed: ${JSON.stringify(answer)}`)
  if (heard.length !== 1 || JSON.stringify(heard[0]) !== JSON.stringify(value)) throw new Error(`the tool heard ${JSON.stringify(heard)}`)
})

await Effect.runPromise(Effect.gen(function* () {
  for (const label of Object.keys(reports) as Array<keyof typeof reports>)
    yield* check(`ADV127-1 Harness.structured with renamed keys beside two JSON strings (${label}) reads the model's exact JSON back`, structured(label))
  // (a tool's parameters are read another way: this passed before the fix too, and is kept as its parity check)
  yield* check("ADV127-2 a native harness's tool whose argument has renamed keys beside two JSON strings runs with the model's exact JSON", toolCall)
}))
if (failed) process.exitCode = 1
