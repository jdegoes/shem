/**
 * Adversarial regressions, pass 15: each check is a bug an adversarial read
 * found (it failed before its fix; decision 197). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Mcp, Model, ShemProvider, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV15-1
// A `many` slot's children are keyed by the caller's key, often user data
// (the guide's orchestrator keys one harness per topic). The engine's tree
// is plain objects read by `kids[key]` (engine.ts `get`, `updateAt`), so a
// key naming an Object.prototype member ("constructor", "__proto__") finds
// an inherited value where no child is. When such a request opens in a slot
// that already holds a child, `Opened` takes the inherited value for a busy
// place and removes it (`remove` -> `nodePaths(Object)`): the handler
// crashes, and the caller is interrupted.
const Upper = Fn.define("upper15", { argument: Schema.String, result: Schema.String })
const upper = Fn.implement(Upper)((s) => Effect.succeed(s.toUpperCase()))
const Fan = Actor.define("fan15", { methods: { go: { argument: { topics: Schema.Array(Schema.String) }, result: Schema.Record(Schema.String, Schema.String) } } })
const fan = Actor.implement(Fan)({
  methods: {
    go: Method.implement(Fan.methods.go)({
      state: Schema.Struct({ topics: Schema.Array(Schema.String), answers: Schema.Record(Schema.String, Schema.String) }),
      calls: { up: Call.many(Upper) },
      on: {
        start: ({ argument, request }) => ({ state: { topics: argument.topics, answers: {} }, do: argument.topics.map((t) => request.up(t, { key: t })) }),
        response: {
          up: ({ state, response, key, succeed }) => {
            const answers = { ...state.answers }
            Object.defineProperty(answers, key, { value: Exit.isSuccess(response) ? response.value : "failed", enumerable: true, writable: true, configurable: true })
            const s = { ...state, answers }
            return Object.keys(answers).length === state.topics.length ? { state: s, do: [succeed(answers)] } : { state: s }
          }
        }
      }
    })
  }
})
const fanOut = (topics: ReadonlyArray<string>) => Effect.gen(function* () {
  const f = yield* Actor.create(Fan)()
  return yield* f.go({ topics })
}).pipe(Effect.provide(ShemProvider.host(fan).pipe(Layer.provide(upper), Layer.provideMerge(ShemProvider.memory))))

const adv151a = check("ADV15-1a a many slot's child keyed \"constructor\" opens beside another child", Effect.gen(function* () {
  const r = yield* fanOut(["a", "constructor"])
  assert.equal(JSON.stringify(r), JSON.stringify({ a: "A", constructor: "CONSTRUCTOR" }))
}) as never)
const adv151b = check("ADV15-1b a many slot's child keyed \"__proto__\" opens beside another child", Effect.gen(function* () {
  const r = yield* fanOut(["a", "__proto__"])
  assert.equal(JSON.stringify(r), JSON.stringify(Object.defineProperty({ a: "A" }, "__proto__", { value: "__PROTO__", enumerable: true })))
}) as never)

// ---------------------------------------------------------------- ADV15-2
// Pass 14 made `Mcp.tools` pass a tool's `definitions` (draft-07, as many
// servers write) to the import beside `$defs`, but their refs stay
// `#/definitions/<name>`, which `fromJsonSchemaDocument` refuses (only
// `#/$defs/<name>` resolves). The import throws and the argument falls back
// to any object: the model is offered a tool with no fields.
const echoSource = (inputSchema: unknown): Mcp.ToolSource => ({
  listTools: () => Effect.succeed({ tools: [{ name: "echo", description: "Echo", inputSchema }] }),
  callTool: (r) => Effect.succeed({ content: [{ type: "text", text: JSON.stringify(r.arguments) }], structuredContent: r.arguments })
})
const adv152 = check("ADV15-2 an MCP tool whose input schema uses draft-07 definitions keeps its fields through Mcp.tools", Effect.gen(function* () {
  const mcp = yield* Mcp.tools(echoSource({
    type: "object", properties: { item: { $ref: "#/definitions/Item" } }, required: ["item"],
    definitions: { Item: { type: "object", properties: { n: { type: "number" } }, required: ["n"] } }
  }))
  let offered: unknown
  const model = Model.scripted((a) => {
    offered ??= a.tools.find((t) => t.name === "echo")?.parameters
    const tool = a.messages.find((m) => m.role === "tool") as { result: unknown } | undefined
    return tool ? { text: `answered ${JSON.stringify(tool.result)}` } : { text: "", calls: [{ id: "c1", name: "echo", params: { item: { n: 3 } } }] }
  })
  yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Echo.", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "echo" }))
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: mcp.definitions, workspaceTools: false }))
    .pipe(Layer.provide(Layer.merge(model, mcp.layer)), Layer.provideMerge(ShemProvider.memory))))
  const fields = (Harness.fromRepresentation(offered as never).ast as { propertySignatures?: ReadonlyArray<{ name: PropertyKey }> }).propertySignatures?.map((p) => String(p.name))
  assert.deepEqual(fields, ["item"], `the model was offered ${JSON.stringify(offered)}`)
}) as never)

// ---------------------------------------------------------------- ADV15-3
// On the result side, a server that answers without `structuredContent`
// (most third-party servers answer text) is read as its FIRST text block
// only (`r.content.find(...)`): every later block is dropped silently.
const adv153 = check("ADV15-3 an MCP tool answering several text blocks keeps them all through Mcp.tools", Effect.gen(function* () {
  const source: Mcp.ToolSource = {
    listTools: () => Effect.succeed({ tools: [{ name: "search", description: "Search", inputSchema: { type: "object", properties: {} } }] }),
    callTool: () => Effect.succeed({ content: [{ type: "text", text: "result one" }, { type: "text", text: "result two" }] })
  }
  const mcp = yield* Mcp.tools(source)
  const value = yield* Effect.provide(Effect.suspend(() => { const c = Fn.client(mcp.definitions[0]!); return (c as unknown as (a: unknown) => Effect.Effect<unknown>)({}) }), mcp.layer)
  assert.ok(JSON.stringify(value).includes("result two"), `the call answered ${JSON.stringify(value)}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv151a
  yield* adv151b
  yield* adv152
  yield* adv153
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
