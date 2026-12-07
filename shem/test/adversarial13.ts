/**
 * Adversarial regressions, pass 13: each check is a bug an adversarial read
 * found (it failed before its fix; decision 195). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import { Actor, Child, Fn, Mcp, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV13-1
// Pass 12 (decision 194) gave `Tool.EmptyParams` to a function taking
// nothing, because Effect AI's McpServer requires an object root. A function
// whose argument is any other non-object Schema (the guide: `argument` is "a
// Schema, named fields, or omitted"; here `Schema.String`; a Union or an
// Array alike) still becomes `parameters: Schema.toCodecJson(argument)`
// (tools.ts `toolOf`), whose JSON Schema is `{"type":"string"}`: the whole
// `Mcp.serve` Layer dies when built, taking every other tool with it. The
// native harness takes the same function as a tool.
const Echo1 = Fn.define("echo131", { argument: Schema.String, result: Schema.String })
const echo1 = Fn.implement(Echo1)((s) => Effect.succeed(`<${s}>`))
const adv131 = check("ADV13-1 Mcp.serve serves a function whose argument is not an object (a String)", Effect.scoped(Effect.gen(function* () {
  const made = yield* Effect.exit(McpTest.makeClient(Mcp.serve(Echo1).pipe(Layer.provide(echo1)), { protocols: [McpProtocol.v2025_11_25] }))
  assert.ok(Exit.isSuccess(made), `the MCP server did not start: ${Exit.isFailure(made) ? String(made.cause).slice(0, 300) : ""}`)
})) as never)

// ---------------------------------------------------------------- ADV13-2
// Pass 12 made `refuseSplitRoutes` (node.ts) compare two children's
// signatures by "meaning": `meaning` drops every object key named like an
// annotation (`description`, `title`, `default`, `examples`, ...) at every
// level, so it also drops a *property* of that name from `properties`. Two
// signatures whose field `description` is a String in one and a Number in
// the other compare equal, and the split route (one name, two signatures;
// the runtime routes by name) is no longer refused. (Before pass 12 it was.)
const Desc2a = Fn.define("same132", { argument: { a: Schema.String, description: Schema.String }, result: Schema.Number })
const Desc2b = Fn.define("same132", { argument: { a: Schema.String, description: Schema.Number }, result: Schema.Number })
const Root2 = Actor.define("root132", { methods: { go: {}, again: {} } })
const adv132 = check("ADV13-2 two children whose signatures differ in a field named `description` are refused as split routes", Effect.sync(() => {
  let refused = false
  try { Actor.implement(Root2)({ methods: { go: Child.invocation(Root2.methods.go, { children: { a: Child.one(Desc2a), b: Child.many(Desc2b) } }), again: () => [] } }) }
  catch { refused = true }
  assert.ok(refused, "not refused: a String field and a Number field compared equal")
}))

// ---------------------------------------------------------------- ADV13-3
// The other way: `printOf` compares `Schema.toJsonSchemaDocument`, whose
// `identifier` annotation becomes a `$ref` into `definitions`, and whose
// unions and literals keep their declared order (`anyOf`, `enum`). The types
// accept each program below (one signature: an identifier is an annotation,
// `"x" | "y"` is `"y" | "x"`), but the runtime refuses them as "another
// signature", as ADV12-4 did for descriptions and field order.
const Id3a = Fn.define("same133", { argument: { a: Schema.String.annotate({ identifier: "Item" }) }, result: Schema.Number })
const Id3b = Fn.define("same133", { argument: { a: Schema.String }, result: Schema.Number })
const Lit3a = Fn.define("lit133", { argument: { a: Schema.Literals(["x", "y"]) }, result: Schema.Number })
const Lit3b = Fn.define("lit133", { argument: { a: Schema.Literals(["y", "x"]) }, result: Schema.Number })
const Un3a = Fn.define("un133", { argument: { a: Schema.Union([Schema.String, Schema.Number]) }, result: Schema.Number })
const Un3b = Fn.define("un133", { argument: { a: Schema.Union([Schema.Number, Schema.String]) }, result: Schema.Number })
const Root3 = Actor.define("root133", { methods: { go: {}, again: {} } })
const adv133 = check("ADV13-3 two children of one signature (an identifier, a literal or union order apart) are not refused as split routes", Effect.sync(() => {
  const wrong: Array<string> = []
  try { Actor.implement(Root3)({ methods: { go: Child.invocation(Root3.methods.go, { children: { a: Child.one(Id3a), b: Child.many(Id3b) } }), again: () => [] } }) }
  catch (e) { wrong.push(`identifier: ${String(e).slice(0, 90)}`) }
  try { Actor.implement(Root3)({ methods: { go: Child.invocation(Root3.methods.go, { children: { a: Child.one(Lit3a), b: Child.many(Lit3b) } }), again: () => [] } }) }
  catch (e) { wrong.push(`literals: ${String(e).slice(0, 90)}`) }
  try { Actor.implement(Root3)({ methods: { go: Child.invocation(Root3.methods.go, { children: { a: Child.one(Un3a), b: Child.many(Un3b) } }), again: () => [] } }) }
  catch (e) { wrong.push(`union: ${String(e).slice(0, 90)}`) }
  assert.deepEqual(wrong, [])
}))

// ---------------------------------------------------------------- ADV13-4
// "Every implementation follows the same rules." Pass 12 made WorkspaceMemory
// refuse writing over a directory, as WorkspaceLocal does; the workspace
// itself is one (writing `/`, `""` or `.` is a defect there). `Workspace.files`
// normalizes such a path to the key "" and stores a file there: the write
// succeeds, `read(".")` answers it, and every root listing gains a nameless
// entry "". (Not the documented "a file and a directory may share a name":
// the workspace's root is not a name.)
const adv134 = check("ADV13-4 Workspace.files refuses writing the workspace root, as WorkspaceMemory does", Effect.gen(function* () {
  const run = (impl: Layer.Layer<any, never, any>) => Effect.gen(function* () {
    const w = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    yield* w.write({ path: "a.txt", content: "A" })
    const root = yield* Effect.exit(w.write({ path: "/", content: "x" }))
    const listed = yield* w.list({ path: "" })
    const read = yield* Effect.exit(w.read({ path: "." }))
    return `write /: ${root._tag}; list "": ${JSON.stringify(listed)}; read .: ${read._tag}`
  }).pipe(Effect.provide(impl.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<string>
  const memory = yield* run(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)))
  const files = yield* run(ShemProvider.host(Workspace.files))
  assert.equal(files, memory)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv131
  yield* adv132
  yield* adv133
  yield* adv134
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
