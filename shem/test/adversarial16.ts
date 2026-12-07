/**
 * Adversarial regressions, pass 16: each check is a bug an adversarial read
 * found (it failed before its fix; decision 198). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Child, Fn, Harness, Mcp, Model, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV16-1
// Pass 15 made the engine read children as own entries, but host.ts still
// indexes its routes by a path's second element: `crashed` reads
// `this.incoming[p[1]]?.path[0]`, and at the actor's root `p[1]` is a child's
// key (the caller's data). For a key "constructor", `this.incoming[key]` is
// Object itself, `.path` is undefined, and `crashed` throws: the child the
// crashed turn was about is never removed (as it is for any other key), so
// it stays in the tree for ever.
const Up16 = Fn.define("up16", { argument: Schema.String, result: Schema.String })
const up16 = Fn.implement(Up16)((s) => Effect.succeed(s.toUpperCase()))
const Crashy = Actor.define("crashy16", { methods: {
  go: { argument: Schema.String },
  count: { result: Schema.Number }
} })
const crashy = Actor.implement(Crashy)({
  children: { up: Child.many(Up16) },
  methods: {
    go: ({ argument, call }) => [call("up", argument, { key: argument })],
    count: ({ children, succeed }) => [succeed(Object.keys(children.up).length)]
  },
  on: { done: { up: () => { throw new Error("the done handler crashes") } } }
})
const leftAfterCrash = (key: string) => Effect.gen(function* () {
  const c = yield* Actor.create(Crashy)()
  yield* c.go(key)
  yield* Effect.sleep("50 millis")
  return yield* c.count()
}).pipe(Effect.provide(ShemProvider.host(crashy).pipe(Layer.provide(up16), Layer.provideMerge(ShemProvider.memory))))

const adv161a = check("ADV16-1a (control) a root child keyed \"a\" whose done handler crashes is removed", Effect.gen(function* () {
  assert.equal(yield* leftAfterCrash("a"), 0)
}) as never)
const adv161b = check("ADV16-1b a root child keyed \"constructor\" whose done handler crashes is removed", Effect.gen(function* () {
  assert.equal(yield* leftAfterCrash("constructor"), 0, "the child keyed constructor is still in the tree")
}) as never)

// ---------------------------------------------------------------- ADV16-2
// `Mcp.tools` imports a tool's input schema with
// `SchemaRepresentation.fromJsonSchemaDocument` and its default options,
// which refuse any `pattern` ("Patterns may block validation and are
// disabled"). The import throws, and the argument falls back to any object:
// the model is offered a tool with no fields. A `pattern` is common in MCP
// servers' schemas (zod's `.regex()`, pydantic's `pattern=`).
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
  }).pipe(Effect.provide(ShemProvider.host(Harness.native({ tools: mcp.definitions, workspaceTools: false }))
    .pipe(Layer.provide(Layer.merge(model, mcp.layer)), Layer.provideMerge(ShemProvider.memory))))
  return { offered, fields: (Harness.fromRepresentation(offered as never).ast as { propertySignatures?: ReadonlyArray<{ name: PropertyKey }> }).propertySignatures?.map((p) => String(p.name)) }
})
const adv162 = check("ADV16-2 an MCP tool whose input schema has a pattern keeps its fields through Mcp.tools", Effect.gen(function* () {
  const { offered, fields } = yield* offeredFields({
    type: "object", properties: { slug: { type: "string", pattern: "^[a-z]+$" }, n: { type: "number" } }, required: ["slug", "n"]
  })
  assert.deepEqual(fields, ["slug", "n"], `the model was offered ${JSON.stringify(offered)}`)
}) as never)

// ---------------------------------------------------------------- ADV16-3
// Pass 15 read draft-07's `#/definitions/…` refs, but the schema is still
// imported as draft 2020-12, where draft-07's tuple form (`items: [a, b]`,
// `prefixItems` in 2020-12) is not a tuple: the import keeps an array of
// anything, silently. Effect has the conversion (`JsonSchema.fromSchemaDraft07`).
const adv163 = check("ADV16-3 an MCP tool whose draft-07 input schema has a tuple keeps its element types through Mcp.tools", Effect.gen(function* () {
  const mcp = yield* Mcp.tools(echoSource({
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object", properties: { point: { type: "array", items: [{ type: "number" }, { type: "number" }], minItems: 2, maxItems: 2 } }, required: ["point"]
  }))
  const argument = mcp.definitions[0]!.schemas.argument as Schema.Top
  assert.equal(Schema.is(argument as never)({ point: ["x", "y"] }), false, "a point of two strings decodes as the tool's argument")
}) as never)

// ---------------------------------------------------------------- ADV16-4
// (From the type pass, decision 198.) Two definitions of one function name
// merged into one Layer leave the last, typed as both: a client of the first
// got the second's answer ("one" for a number). Refused when called.
const Twin1 = Fn.define("twin164", { result: Schema.Number })
const Twin2 = Fn.define("twin164", { result: Schema.String })
const adv164 = check("ADV16-4 a client of one definition does not run another definition's implementation of its name", Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.flatMap(Fn.client(Twin1), (c) => c()).pipe(
    Effect.provide(Layer.mergeAll(Fn.implement(Twin1)(() => Effect.succeed(1)), Fn.implement(Twin2)(() => Effect.succeed("one"))))))
  assert.ok(Exit.isFailure(exit), `the client answered ${String(exit)}`)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv161a
  yield* adv161b
  yield* adv162
  yield* adv163
  yield* adv164
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
