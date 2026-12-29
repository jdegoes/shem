// MCP both ways through Effect AI: Shem functions served as MCP tools, and
// an MCP server's tools imported as registered Shem functions. Also: function
// implementations run in spans named after their functions.
import assert from "node:assert/strict"
import { Effect, Layer, Schema } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Mcp, Model, ShemProvider } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("mcp")

const ok = (name: string) => console.log(`ok - ${name}`)

const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number })
const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length))
const Probe = Fn.define("probe", { result: Schema.String })
const probe = Fn.implement(Probe)(() => Effect.map(Effect.currentSpan, (s) => s.name).pipe(Effect.orDie))

const program = Effect.scoped(Effect.gen(function* () {
  // M1. Serve: Shem functions as MCP tools.
  const client = yield* McpTest.makeClient(Mcp.serve(Price).pipe(Layer.provide(price)), { protocols: [McpProtocol.v2025_11_25] })
  const { tools } = yield* client.listTools()
  assert.deepEqual(tools.map((t) => [t.name, t.description]), [["price", "Price an item"]])
  const called = yield* client.callTool({ name: "price", arguments: { item: "tea" } })
  assert.equal(JSON.stringify(called).includes("3"), true)
  ok("MC1 Shem functions served as MCP tools (Effect AI's McpServer)")

  // M2. Import: the server's tools become registered functions of another provider.
  yield* Effect.gen(function* () {
    const names = yield* Mcp.register(client)
    assert.deepEqual(names, ["price"])
    const registry = yield* ShemProvider.registry
    assert.deepEqual(registry.functions.map((f) => f.name), ["price"])
    assert.equal(yield* registry.call("price", { item: "coffee" }), 6)
  }).pipe(Effect.provide(ShemProvider.memory))
  ok("MC2 an MCP server's tools imported as registered Shem functions")

  // M4. An MCP server's tools in a loop harness: definitions and their Layer.
  const mcp = yield* Mcp.tools(client)
  const model = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
    ? { text: `costs ${(a.messages.find((m) => m.role === "tool") as { result: unknown }).result}` }
    : { text: "", calls: [{ id: "p1", name: "price", params: { item: "matcha" } }] })
  const reply = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Price things.", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "What does matcha cost?" }))
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: mcp.definitions, workspaceTools: false }))
    .pipe(Layer.provide(Layer.merge(model, mcp.layer)), Layer.provideMerge(ShemProvider.memory))))
  assert.equal(reply.text, "costs 6")
  ok("MC4 an MCP server's tools as a loop harness's tools")

  // M3. Spans: a function's implementation runs in a span named after it.
  assert.equal(yield* Fn.client(Probe)().pipe(Effect.provide(probe)), "probe")
  ok("MC3 function implementations run in spans named after their functions")
}))
Effect.runPromise(program).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
