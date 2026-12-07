/**
 * Adversarial regressions, pass 14: each check is a bug an adversarial read
 * found (it failed before its fix; decision 196). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Mcp, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV14-1
// Pass 13 (decision 195) made `Workspace.files` refuse the workspace root
// as a file (`fileKey`), and used it in `edit` as well as in `write` and
// `upload`. Editing is not writing over a directory: the sandbox adapters
// (WorkspaceMemory, WorkspaceLocal) read the path first, and a directory
// does not read, so `edit("/")` fails with "not found", as `edit` of any
// missing file does (and as `Workspace.files` answered before pass 13).
// `Workspace.files` now throws in its handler: the turn crashes, and the
// caller (a model's edit tool call included) is interrupted.
const adv141 = check("ADV14-1 Workspace.files answers edit of the workspace root \"not found\", as WorkspaceMemory does", Effect.gen(function* () {
  const run = (impl: Layer.Layer<any, never, any>) => Effect.gen(function* () {
    const w = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    yield* w.write({ path: "a.txt", content: "A" })
    const out: Array<string> = []
    for (const path of ["/", ".", ""]) {
      const e = yield* Effect.exit(w.edit({ path, old: "A", new: "B" }))
      out.push(`edit ${JSON.stringify(path)}: ${Exit.isSuccess(e) ? "ok" : String(e.cause).replace(/\(\d+\)/, "").slice(0, 40)}`)
    }
    return out.join("; ")
  }).pipe(Effect.provide(impl.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<string>
  const memory = yield* run(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)))
  const files = yield* run(ShemProvider.host(Workspace.files))
  assert.equal(files, memory)
}) as never)

// ---------------------------------------------------------------- ADV14-2
// `Mcp.serve` publishes a tool's input schema with its named Schemas under
// `$defs` (Effect AI's McpServer: an `identifier` annotation, or a Schema used
// twice). `Mcp.tools` rebuilds a tool's argument with
// `fromJsonSchemaDocument({ schema: inputSchema, definitions: {} })`, so every
// `$ref` is missing, the rebuild throws, and the argument falls back to
// `Schema.Unknown`. Since pass 13, the native harness offers an argument
// whose JSON is not an object as `{ value }` (`wrapsValue`; Unknown has no
// `type`), so the model is told the tool takes `{ value: unknown }`, and a
// call with the arguments the server actually takes is unwrapped to `null`
// (`paramsOf`): the MCP client refuses it, and the harness hears
// "interrupted". Shem's own server, through Shem's own import, fails.
const Item2 = Schema.Struct({ n: Schema.Number }).annotate({ identifier: "Item" })
const Pick2 = Fn.define("pick142", { description: "Pick an item's number", argument: { item: Item2, other: Item2 }, result: Schema.Number })
const pick2 = Fn.implement(Pick2)(({ item }) => Effect.succeed(item.n))
const adv142 = check("ADV14-2 an MCP tool whose input schema has $defs (as Mcp.serve publishes) works as a native harness's tool through Mcp.tools", Effect.scoped(Effect.gen(function* () {
  const client = yield* McpTest.makeClient(Mcp.serve(Pick2).pipe(Layer.provide(pick2)), { protocols: [McpProtocol.v2025_11_25] })
  const mcp = yield* Mcp.tools(client)
  let offered: unknown
  const model = Model.scripted((a) => {
    offered ??= a.tools.find((t) => t.name === "pick142")?.parameters
    const tool = a.messages.find((m) => m.role === "tool") as { result: unknown } | undefined
    return tool ? { text: `answered ${JSON.stringify(tool.result)}` } : { text: "", calls: [{ id: "c1", name: "pick142", params: { item: { n: 5 }, other: { n: 1 } } }] }
  })
  const reply = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Pick.", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "pick" }))
  }).pipe(Effect.provide(ShemProvider.host(Harness.native({ tools: mcp.definitions, workspaceTools: false }))
    .pipe(Layer.provide(Layer.merge(model, mcp.layer)), Layer.provideMerge(ShemProvider.memory))))
  const fields = (Harness.fromRepresentation(offered as never).ast as { propertySignatures?: ReadonlyArray<{ name: PropertyKey }> }).propertySignatures?.map((p) => String(p.name))
  assert.equal(reply.text, "answered 5", `the model was offered the fields ${JSON.stringify(fields)}`)
})) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv141
  yield* adv142
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
