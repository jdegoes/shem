/**
 * Adversarial regressions, pass 17: each check is a bug an adversarial read
 * found (it failed before its fix; decision 199). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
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

// ---------------------------------------------------------------- ADV17-1
// Pass 16's host check (`functionDefinitions`, launch.ts) keeps one
// definition per function name: the last request node visited. An actor
// whose nodes request one name through two definitions (allowed: the
// split-route check is per children map) is checked against the last only,
// so whether a mismatched implementation is refused depends on the order of
// its methods: with the mismatched node first, its request is answered by
// the other definition's implementation (ADV16-4, for actors). The types
// cannot tell: both definitions are implemented in the Layer given, which
// keeps only the last.
const Twin171a = Fn.define("twin171", { argument: Schema.String, result: Schema.String })
const Twin171b = Fn.define("twin171", { argument: Schema.String, result: Schema.String, error: Schema.Literal("nope") })
// both implemented and merged into one Layer (the types see both; the merge keeps the last)
const twins171 = Layer.mergeAll(Fn.implement(Twin171a)((s) => Effect.succeed(`twin a answered ${s}`)), Fn.implement(Twin171b)((s) => Effect.succeed(`twin b answered ${s}`)))
const nested171 = (first: "ask" | "other") => {
  const D = Actor.define(`nested171${first}`, { methods: { ask: { argument: Schema.String, result: Schema.String }, other: { argument: Schema.String } } })
  const ask = Method.implement(D.methods.ask)({
    calls: { f: Call.one(Twin171a) },
    on: { start: ({ argument: state, request }) => [request.f(state)], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "not ok")] } }
  })
  const other = Method.implement(D.methods.other)({
    calls: { g: Call.one(Twin171b) },
    on: { start: ({ argument: state, request }) => [request.g(state)], response: { g: ({ succeed }) => [succeed()] } }
  })
  // (the methods' order is the order the host's check visits them in)
  const impl = Actor.implement(D)({ methods: first === "ask" ? { ask, other } : { other, ask } })
  return Effect.exit(Effect.gen(function* () { const c = Actor.client(D)(); return yield* c.ask("x") })
    .pipe(Effect.provide(ShemProvider.host(impl).pipe(Layer.provide(twins171), Layer.provideMerge(ShemProvider.memory)))))
}
const adv171a = check("ADV17-1a (control) an actor whose last node requests another definition of a function name than the one implemented is refused", Effect.gen(function* () {
  const exit = yield* nested171("other")
  assert.ok(Exit.isFailure(exit), `the request answered ${String(exit)}`)
}))
const adv171b = check("ADV17-1b an actor whose first node requests another definition of a function name than the one implemented is refused", Effect.gen(function* () {
  const exit = yield* nested171("ask")
  assert.ok(Exit.isFailure(exit), `the request answered ${String(exit)}`)
}))

// ---------------------------------------------------------------- ADV17-2
// `Mcp.tools` imports draft-07 schemas with `JsonSchema.fromSchemaDraft07`,
// which resolves only `#/definitions/…` refs. The MCP TypeScript SDK with zod
// v3 (`zod-to-json-schema`, `$refStrategy: "root"`) writes a schema used
// twice, and every recursive one, as a JSON-pointer ref to its first place:
// `{"$ref": "#/properties/x"}`. The import throws on such a ref and the
// argument falls back to any object: the model is offered a tool with no
// fields (as ADV16-2 for patterns).
const echoSource = (inputSchema: unknown): Mcp.ToolSource => ({
  listTools: () => Effect.succeed({ tools: [{ name: "echo", description: "Echo", inputSchema }] }),
  callTool: (r) => Effect.succeed({ content: [{ type: "text", text: JSON.stringify(r.arguments) }], structuredContent: r.arguments })
})
const offeredFields = (inputSchema: unknown) => Effect.gen(function* () {
  const mcp = yield* Mcp.tools(echoSource(inputSchema))
  let offered: unknown
  const model = Model.scripted((a) => {
    offered ??= a.tools.find((t) => t.name === "echo")?.parameters
    return { text: "done" }
  })
  yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Echo.", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "echo" }))
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: mcp.definitions, workspaceTools: false }))
    .pipe(Layer.provide(Layer.merge(model, mcp.layer)), Layer.provideMerge(ShemProvider.memory))))
  return { offered, fields: (Harness.fromRepresentation(offered as never).ast as { propertySignatures?: ReadonlyArray<{ name: PropertyKey }> }).propertySignatures?.map((p) => String(p.name)) }
})
const adv172a = check("ADV17-2a an MCP tool whose (zod v3) input schema reuses a field's schema by a #/properties ref keeps its fields through Mcp.tools", Effect.gen(function* () {
  // what the MCP SDK sends for z.object({ x: Coord, y: Coord }) with const Coord = z.number() (zod v3)
  const { offered, fields } = yield* offeredFields({
    type: "object", properties: { x: { type: "number" }, y: { $ref: "#/properties/x" } }, required: ["x", "y"],
    additionalProperties: false, $schema: "http://json-schema.org/draft-07/schema#"
  })
  assert.deepEqual(fields, ["x", "y"], `the model was offered ${JSON.stringify(offered)}`)
}) as never)
const adv172b = check("ADV17-2b an MCP tool whose (zod v3) input schema is recursive by a #/properties ref keeps its fields through Mcp.tools", Effect.gen(function* () {
  // what the MCP SDK sends for z.object({ c: Cat }) with const Cat = z.lazy(() => z.object({ name: z.string(), subs: z.array(Cat) }))
  const { offered, fields } = yield* offeredFields({
    type: "object",
    properties: { c: { type: "object", properties: { name: { type: "string" }, subs: { type: "array", items: { $ref: "#/properties/c" } } }, required: ["name", "subs"], additionalProperties: false } },
    required: ["c"], additionalProperties: false, $schema: "http://json-schema.org/draft-07/schema#"
  })
  assert.deepEqual(fields, ["c"], `the model was offered ${JSON.stringify(offered)}`)
}) as never)

// Pass 16 also stopped reading `$defs` in a schema that names draft-07 as its
// `$schema`: `JsonSchema.fromSchemaDraft07` resolves `#/definitions/…` only,
// where pass 15 merged `$defs` and `definitions`. Such a schema (draft-07
// `$schema`, named schemas under `$defs`) imported with its fields in pass 15
// and falls back to any object now.
const adv172c = check("ADV17-2c an MCP tool whose draft-07 input schema keeps named schemas under $defs keeps its fields through Mcp.tools", Effect.gen(function* () {
  const { offered, fields } = yield* offeredFields({
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object", properties: { a: { $ref: "#/$defs/A" }, n: { type: "number" } }, required: ["a", "n"], $defs: { A: { type: "string" } }
  })
  assert.deepEqual(fields, ["a", "n"], `the model was offered ${JSON.stringify(offered)}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv171a
  yield* adv171b
  yield* adv172a
  yield* adv172b
  yield* adv172c
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
