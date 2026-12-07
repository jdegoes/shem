/**
 * Adversarial regressions, pass 60: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpServer from "effect/ai/McpServer"
import * as McpTest from "effect/ai/McpTest"
import { Fn, Mcp } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV60-1
// Decision 241's fix regressed `Mcp.serve`'s published `outputSchema`. Every served tool's success Schema is now
// `Schema.Unknown.pipe(Schema.decodeTo(...))` (tools.ts `jsonTextOf`), whose encoded side, what Effect AI's server
// documents (McpServer `toolJsonSchema(tool.successSchema)`), is `Unknown`: no object root, so no `outputSchema`
// at all, even for a Struct result. Before decision 241 an object result kept `Schema.toCodecJson(result)` and
// published its JSON Schema, as `Fn.toolkit` registered with `McpServer.toolkit` still does; an external MCP
// client (one that validates `structuredContent`, or shows the shape to a model) lost the contract.
const Point = Fn.define("adv60point", { argument: { v: Schema.String }, result: Schema.Struct({ a: Schema.String }) })
const pointImpl = Fn.implement(Point)(({ v }: { v: string }) => Effect.succeed({ a: v }))
const outputSchemaOf = (server: Layer.Layer<never, never, any>) => Effect.gen(function* () {
  const client = yield* McpTest.makeClient(server as never, { protocols: [McpProtocol.v2025_11_25] })
  const { tools } = yield* client.listTools()
  return tools[0]!.outputSchema
})
const adv1 = check("ADV60-1 Mcp.serve: a tool whose result is an object publishes its outputSchema (as Fn.toolkit through McpServer.toolkit does)", Effect.scoped(Effect.gen(function* () {
  const tk = Fn.toolkit(Point)
  const viaToolkit = yield* outputSchemaOf(McpServer.toolkit(tk.toolkit as never).pipe(Layer.provide(tk.handlers as never), Layer.provide(pointImpl)) as never)
  const viaServe = yield* outputSchemaOf(Mcp.serve(Point).pipe(Layer.provide(pointImpl)) as never)
  assert.ok(viaToolkit !== undefined, "the baseline publishes one")
  assert.deepEqual(viaServe, viaToolkit)
})) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
