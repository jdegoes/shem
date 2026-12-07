/**
 * Adversarial regressions, pass 12: each check is a bug an adversarial read
 * found (it failed before its fix; decision 194). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import * as LanguageModel from "effect/ai/LanguageModel"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import { Actor, Child, Fn, Http, Mcp, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV12-1
// Pass 11 (decision 193) made `Model.languageModel` give Effect AI the tools'
// JSON parameters, because a model (and an MCP client) sends JSON. The other
// way Shem functions become Effect AI tools was left as it was: `Fn.toolkit`
// (tools.ts `toolOf`), which `Mcp.serve` also uses, passes the argument's
// type side (`parameters: d.schemas.argument`). Effect AI decodes a call's
// params with `Schema.decodeUnknownEffect(tool.parametersSchema)`, so a field
// whose JSON form differs from its type (a `Date`, sent as the ISO string the
// published JSON Schema asks for: `{"type":"string"}`) never decodes: every
// call is refused "Expected a valid Date", over MCP and through Effect AI's
// tool resolution alike.
const At1 = Fn.define("at121", { argument: { when: Schema.Date }, result: Schema.String })
const at1 = Fn.implement(At1)(({ when }) => Effect.succeed(when.toISOString()))
const ISO = "2026-01-02T03:04:05.000Z"
const adv121 = check("ADV12-1 Fn.toolkit and Mcp.serve read a tool call's JSON params (a Date as its ISO string)", Effect.scoped(Effect.gen(function* () {
  const wrong: Array<string> = []
  // over MCP: the client sends what the tool's inputSchema describes
  const client = yield* McpTest.makeClient(Mcp.serve(At1).pipe(Layer.provide(at1)), { protocols: [McpProtocol.v2025_11_25] })
  const called = yield* client.callTool({ name: "at121", arguments: { when: ISO } })
  if (called.isError || !JSON.stringify(called).includes(ISO)) wrong.push(`Mcp.serve answered ${JSON.stringify(called).slice(0, 160)}`)
  // through Effect AI's tool resolution: the model's call, as a provider returns it
  const tk = Fn.toolkit(At1)
  const model = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: () => Effect.succeed([{ type: "tool-call", id: "c1", name: "at121", params: { when: ISO } }] as never),
    streamText: () => Stream.empty as never
  }))
  const r = yield* (LanguageModel.generateText({ prompt: "when?", toolkit: tk.toolkit }).pipe(
    Effect.provide(Layer.mergeAll(model, tk.handlers.pipe(Layer.provide(at1), Layer.provide(ShemProvider.memory))))) as unknown as Effect.Effect<LanguageModel.GenerateTextResponse<any>>)
  if (!JSON.stringify(r.toolResults).includes(`"result":"${ISO}"`)) wrong.push(`Fn.toolkit's tool answered ${JSON.stringify(r.toolResults).slice(0, 200)}`)
  assert.deepEqual(wrong, [])
})) as never)

// ---------------------------------------------------------------- ADV12-2
// A function that takes no argument (`Fn.define("now", { result })`, whose
// argument Schema is `Void`) is a tool like any other: the guide lists
// `Mcp.serve(...)` for Shem functions, and the native harness takes it
// ("models send {} for no arguments"). But `toolOf` passes `Void` as the
// tool's parameters, whose JSON Schema is `{"type":"null"}`; Effect AI's
// McpServer requires an object root (`Tool.EmptyParams` for none), so the
// whole `Mcp.serve` Layer dies when built, taking every other tool with it.
// (Fn.toolkit and Model.languageModel hand a provider the same
// `{"type":"null"}` input schema; that providers refuse it is not checked here.)
const Now2 = Fn.define("now122", { result: Schema.String })
const now2 = Fn.implement(Now2)(() => Effect.succeed("noon"))
const adv122 = check("ADV12-2 Mcp.serve serves a function taking no argument (called with {})", Effect.scoped(Effect.gen(function* () {
  const made = yield* Effect.exit(McpTest.makeClient(Mcp.serve(Now2).pipe(Layer.provide(now2)), { protocols: [McpProtocol.v2025_11_25] }))
  assert.ok(Exit.isSuccess(made), `the MCP server did not start: ${Exit.isFailure(made) ? String(made.cause).slice(0, 200) : ""}`)
  const called = yield* made.value.callTool({ name: "now122", arguments: {} })
  assert.ok(!called.isError && JSON.stringify(called).includes("noon"), JSON.stringify(called))
})) as never)

// ---------------------------------------------------------------- ADV12-3
// The guide: "Every implementation follows the same rules". WorkspaceLocal
// refuses to write a file where a directory is (EISDIR) or under a file
// (ENOTDIR): the call is a defect and nothing changes. WorkspaceMemory's
// `writeFile` runs `mkdir -p` on the parent (whose failure it ignores) and
// then just-bash's `writeFile`, which accepts both: writing `d` over the
// directory `d` succeeds and the directory vanishes from listings
// (`list d` is empty) while `d/b.txt` still reads; writing `f/g` under the
// file `f` succeeds too. The memory workspace (Flue's virtual sandbox, the
// one tests use) thus accepts writes a real directory refuses.
const adv123 = check("ADV12-3 WorkspaceMemory refuses writing over a directory or under a file, as WorkspaceLocal does", Effect.gen(function* () {
  const run = (adapter: Layer.Layer<any>) => Effect.gen(function* () {
    const w = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    yield* w.write({ path: "d/b.txt", content: "B" })
    yield* w.write({ path: "f", content: "F" })
    const over = yield* Effect.exit(w.write({ path: "d", content: "x" }))
    const under = yield* Effect.exit(w.write({ path: "f/g", content: "G" }))
    const listed = yield* w.list({ path: "d" })
    return `write d over a directory: ${over._tag}; write f/g under a file: ${under._tag}; list d: ${JSON.stringify(listed)}`
  }).pipe(Effect.provide(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(adapter), Layer.provideMerge(ShemProvider.memory))))
  const local = yield* run(WorkspaceLocal.layer(mkdtempSync(join(tmpdir(), "shem-adv12-"))))
  const memory = yield* run(WorkspaceMemory.layer)
  assert.equal(memory, local)
}) as never)

// ---------------------------------------------------------------- ADV12-4
// Decision 193 refuses, when a node is built (node.ts `refuseSplitRoutes`),
// two children awaiting one name with different signatures, comparing
// distinct definitions by their Schemas' JSON Schema text. The types compare
// signatures by what they mean (decision 188: "a description or a spelling no
// longer matters"), and they accept the program below; but the JSON Schema
// text carries descriptions and property order, so two definitions of one
// signature (a field described differently, or declared in another order:
// the same object type) are refused at runtime as "another signature".
const Desc1 = Fn.define("same124", { argument: { a: Schema.String.annotate({ description: "the item" }) }, result: Schema.Number })
const Desc2 = Fn.define("same124", { argument: { a: Schema.String }, result: Schema.Number })
const Order1 = Fn.define("order124", { argument: { a: Schema.String, b: Schema.Number }, result: Schema.Number })
const Order2 = Fn.define("order124", { argument: { b: Schema.Number, a: Schema.String }, result: Schema.Number })
const Root4 = Actor.define("root124", { methods: { go: {}, again: {} } })
const adv124 = check("ADV12-4 two children of one signature (a description, a field order apart) are not refused as split routes", Effect.sync(() => {
  const wrong: Array<string> = []
  try { Actor.implement(Root4)({ methods: { go: Child.invocation(Root4.methods.go, { children: { a: Child.one(Desc1), b: Child.many(Desc2) } }), again: () => [] } }) }
  catch (e) { wrong.push(`described: ${String(e).slice(0, 120)}`) }
  try { Actor.implement(Root4)({ methods: { go: Child.invocation(Root4.methods.go, { children: { a: Child.one(Order1), b: Child.many(Order2) } }), again: () => [] } }) }
  catch (e) { wrong.push(`reordered: ${String(e).slice(0, 120)}`) }
  assert.deepEqual(wrong, [])
}))

// ---------------------------------------------------------------- ADV12-5
// `Http.mounted(prefix)`: "requests under `prefix` reach `handle` with the
// prefix taken off". For the root, "/" (or ""), the base is "/" and the
// test is `pathname.startsWith(base + "/")`, that is "//": every request but
// one for "/" itself is answered 404 "not under /".
const adv125 = check("ADV12-5 Http.mounted(\"/\") passes every request through", Effect.promise(async () => {
  const handle = Http.mounted("/")(async (r) => new Response(new URL(r.url).pathname))
  const r = await handle(new Request("http://shem/counter/upsert%3A/next", { method: "POST" }))
  return [r.status, await r.text()] as const
}).pipe(Effect.map(([status, text]) => { assert.equal(status, 200, text); assert.equal(text, "/counter/upsert%3A/next") })) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv121
  yield* adv122
  yield* adv123
  yield* adv124
  yield* adv125
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
