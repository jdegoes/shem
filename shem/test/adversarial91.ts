/**
 * Adversarial regressions, pass 91: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema } from "effect"
import * as McpClient from "effect/ai/McpClient"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import { Actor, Mcp, ShemProvider, Workspace, Method } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"
import { fromJson, toJson } from "../src/shem/internal/json.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const root = mkdtempSync(join(tmpdir(), "shem-adv91-"))
const onMemory = ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer), Layer.provideMerge(ShemProvider.memory))
const onLocal = (dir: string) => ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer(join(root, dir))), Layer.provideMerge(ShemProvider.memory))

// ---------------------------------------------------------------- ADV91-1
// WorkspaceLocal kills an interrupted command (its README), and WorkspaceRemote says interrupting a call "interrupts
// the operation (a command is killed)". WorkspaceMemory runs a command with `Effect.promise(() => shell.exec(...))`
// and never passes just-bash its AbortSignal (`exec(command, { signal })`, which just-bash honours: "execution
// aborted", code 124): an interrupted `exec` keeps running in the background and its writes land afterwards. Here an
// exec of `sleep 1; echo late > late.txt` is interrupted after 200 ms; 1.5 s later `late.txt` must not exist (it
// does not on WorkspaceLocal: the control).
const adv1 = (env: Layer.Layer<any, never, never>) => Effect.gen(function* () {
  const ws = Actor.client(Workspace.Workspace)({ name: `k-${Date.now()}` })
  const e = yield* Effect.exit(Effect.timeout(ws.exec({ command: "sleep 1; echo late > late.txt" }), "200 millis"))
  assert.ok(Exit.isFailure(e), "the exec was cut off by its timeout")
  yield* Effect.sleep("1500 millis")
  const late = yield* Effect.exit(ws.read({ path: "late.txt" }))
  assert.ok(Exit.isFailure(late), `the interrupted command still ran to its end: late.txt holds ${Exit.isSuccess(late) ? JSON.stringify(late.value) : ""}`)
}).pipe(Effect.provide(env), Effect.scoped) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV91-2
// WorkspaceLocal writes a file with `fs.writeFile(full, content)` (WorkspaceLocal.ts, `write`), which truncates the
// file and then writes it in chunks; reads are not serialized with edits (only edits are, `serialized`). So a `read`
// that runs while a `write` (or an `edit`, or an `upload`) of the same file is in flight sees a torn file: empty, or a
// prefix of the new content, a text the file never held. Workspace.files and WorkspaceMemory answer the old text or
// the new one. Here a 4 MB file is rewritten eight times (all a's, all b's) while it is read 40 times; every read must
// be one of the two texts.
const A = "a".repeat(4_000_000), B = "b".repeat(4_000_000)
const adv2 = (env: Layer.Layer<any, never, never>) => Effect.gen(function* () {
  const ws = Actor.client(Workspace.Workspace)({ name: `t-${Date.now()}` })
  yield* ws.write({ path: "f", content: A })
  const torn: Array<number> = []
  const writer = Effect.forEach([B, A, B, A, B, A, B, A], (content) => ws.write({ path: "f", content }), { discard: true })
  const reader = Effect.forEach(Array.from({ length: 40 }, (_, i) => i), () =>
    Effect.map(ws.read({ path: "f" }), (t) => { if (t !== A && t !== B) torn.push(t.length) }), { discard: true })
  yield* Effect.all([writer, reader], { concurrency: 2 })
  assert.deepEqual(torn, [], `reads saw torn files of these lengths (neither text, ${A.length} characters): ${JSON.stringify(torn.slice(0, 12))}`)
}).pipe(Effect.provide(env), Effect.scoped) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV91-3
// Mcp.ts's `ToolSource` says "Effect AI's `McpClient` and `McpTest` clients fit". Effect AI's real client
// (`effect/ai/McpClient`, 4.1.2) does not: its `listTools()` answers the tools as an array (every page, followed by
// cursor), not `{ tools }`, and its `callTool` takes `{ tool, arguments }` (the discovered descriptor), not
// `{ name, arguments }`. So `Mcp.tools(client)` (and `Mcp.register`) over a connected McpClient dies with "Cannot read
// properties of undefined (reading 'map')" (it was also a type error, which the tests hid with `as never`); only
// McpTest's raw RPC client worked. Here an McpClient over Streamable HTTP reaches a minimal in-process MCP server (a
// fetch handler answering initialize, tools/list and tools/call); its one tool must import and answer a call.
const fakeServer = async (_url: unknown, init?: RequestInit): Promise<Response> => {
  const raw = init?.body
  const m = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw as Uint8Array)) as { id?: number; method: string; params?: { arguments?: unknown } }
  const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "s1" } })
  if (m.method === "initialize") return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } })
  if (m.id === undefined) return new Response(null, { status: 202 })
  if (m.method === "tools/list") return reply({ tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] })
  if (m.method === "tools/call") return reply({ content: [{ type: "text", text: JSON.stringify(m.params?.arguments) }] })
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no such method" } }), { status: 200, headers: { "content-type": "application/json" } })
}
const mcpClient = McpClient.layerHttp({ name: "adv91", version: "1", protocol: McpProtocol.v2025_11_25, url: "http://fake/mcp" })
  .pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fakeServer as typeof fetch)))
const adv3 = Effect.gen(function* () {
  const client = yield* McpClient.McpClient
  const mcp = yield* Mcp.tools(client)
  assert.deepEqual(mcp.definitions.map((d) => d.name), ["echo"])
  const answer = yield* Effect.provide(Effect.gen(function* () {
    const { fnKey } = yield* Effect.promise(() => import("../src/shem/internal/launch.js"))
    const svc = (yield* Effect.service(fnKey("echo"))) as unknown as { call: (a: unknown) => Effect.Effect<unknown, unknown> }
    return yield* svc.call({ text: "hi" })
  }), mcp.layer as Layer.Layer<never>)
  assert.deepEqual(answer, { text: "hi" })
}).pipe(Effect.provide(mcpClient), Effect.scoped) as Effect.Effect<void, unknown, never>

// ADV91-2 (the fix's own guarantees): an atomic write (a temporary file beside the target, renamed over it) must
// replace a link's target, not the link; keep an existing file's mode (an executable script stays one); never show
// its temporary file in a listing; and leave none behind when it fails (a write over a directory).
const adv2b = Effect.gen(function* () {
  const ws = Actor.client(Workspace.Workspace)({ name: `l-${Date.now()}` })
  yield* ws.write({ path: "real.txt", content: "old" })
  assert.equal((yield* ws.exec({ command: "ln -s real.txt link.txt && printf 'echo hi' > s.sh && chmod 755 s.sh && mkdir d" })).code, 0)
  yield* ws.write({ path: "link.txt", content: "new" })
  assert.equal(yield* ws.read({ path: "real.txt" }), "new", "the write through a link replaces the file it names")
  assert.equal((yield* ws.exec({ command: "test -L link.txt" })).code, 0, "the link is still a link")
  yield* ws.edit({ path: "s.sh", old: "hi", new: "there" })
  assert.equal((yield* ws.exec({ command: "test -x s.sh" })).code, 0, "an edited executable keeps its mode")
  assert.ok(Exit.isFailure(yield* Effect.exit(ws.write({ path: "d", content: "x" }))), "a write over a directory fails")
  assert.deepEqual(yield* ws.list({ path: "" }), ["d", "link.txt", "real.txt", "s.sh"], "no temporary file is listed or left behind")
  assert.equal((yield* ws.exec({ command: "ls -A | grep -c shem-write || true" })).stdout.trim(), "0", "no temporary file is left on disk")
}).pipe(Effect.provide(onLocal("ws3")), Effect.scoped) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV91-4
// Decision 257: a state is kept as its Schema's JSON, so one whose values cannot cross JSON exactly (a union with
// null, undefined and a record, whose `{"$undefined": true}` reads back as undefined) is refused when the node is
// built: `Child.callee` refuses it (`compile` runs `checkJson`). The foundation's `Core.callee` and
// `Core.caller` build through `make`, and `Child.modes` builds a case written as its data's Schema through `make`
// too (`modeOf`), so none of them checked: such a state was taken, and a snapshot restored it garbled. Each must be
// refused when built.
const Bad = Schema.Union([Schema.Null, Schema.Undefined, Schema.Record(Schema.String, Schema.Unknown)])
const Holder = Actor.define("holder91", { methods: { hold: { argument: { v: Schema.Number }, result: Schema.Number } } })
const adv4 = Effect.sync(() => {
  // (the garbling itself: a record value read back from its JSON as undefined; since adversarial pass 98, `toJson`
  // checks the round trip and refuses to write it, a defect, rather than garble it)
  let garbled: unknown = "refused"
  try { garbled = fromJson(Bad, JSON.parse(JSON.stringify(toJson(Bad, { $undefined: true })))) } catch (e) { assert.match(String(e), /cannot cross JSON exactly/) }
  assert.ok(garbled === undefined || garbled === "refused", `read back as ${String(garbled)}`)
  assert.throws(() => Method.implement(Holder.methods.hold)({ state: Bad, on: { start: () => ({ state: null }),} } as never), /the state/, "control: Method.implement refuses it")
  const built: Array<string> = []
  const attempt = (name: string, f: () => unknown) => { try { f(); built.push(name) } catch { /* refused */ } }
  attempt("Core.callee", () => Core.callee(Holder.methods.hold, { state: Bad, init: () => null } as never))
  attempt("Core.caller", () => Core.caller(Holder.methods.hold, { state: Bad, init: () => null } as never))
  attempt("modes", () => (Actor.implement(Holder) as any)({ modes: { data: Bad }, methods: { hold: ({ succeed }: any) => [succeed(1)] } }))
  assert.deepEqual(built, [], `these took a state that cannot cross JSON: ${built.join(", ")}`)
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV91-1 (control) WorkspaceLocal: an interrupted exec is killed, its later writes never land", adv1(onLocal("ws1")))
  yield* check("ADV91-1 WorkspaceMemory: an interrupted exec is killed, its later writes never land", adv1(onMemory))
  yield* check("ADV91-2 (control) WorkspaceMemory: a read concurrent with writes sees the old text or the new", adv2(onMemory))
  yield* check("ADV91-2 WorkspaceLocal: a read concurrent with writes sees the old text or the new, never a torn file", adv2(onLocal("ws2")))
  yield* check("ADV91-2 WorkspaceLocal: an atomic write replaces a link's target, keeps a file's mode, and lists or leaves no temporary file", adv2b)
  yield* check("ADV91-4 Core.callee, Core.caller and a mode refuse a state that cannot cross JSON (decision 257)", adv4)
  yield* check("ADV91-3 Mcp.tools imports the tools of Effect AI's McpClient (as its ToolSource says it fits)", adv3)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
