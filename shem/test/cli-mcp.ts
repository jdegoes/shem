// `shem mcp` (ticket 62): the application served to coding agents over MCP on stdio. Each session is bin/shem.mjs in a
// process of its own, spoken to as an MCP client does (JSON-RPC lines: initialize, tools/list, tools/call,
// notifications/cancelled): read-only by default (list and describe), the write tools with --allow-writes, results with
// their status and idempotency key, refusals and failures as tool errors, a stream bounded by --max-elements, a
// cancellation that interrupts the call, one in-process Layer for the session, the same tools over --url (to shem
// serve), the start's failures (exit 2, exit 3), and stdout that never carries anything but JSON-RPC.
import assert from "node:assert/strict"
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const app = join(root, "dist", "test", "cli-app.js")
const mcpApp = join(root, "dist", "test", "cli-app-mcp.js")
const broken = join(root, "dist", "test", "cli-app-broken.js")
const dir = tempDir(join(root, ".cli-mcp-test-"))
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const waitFor = async (what: string, test: () => boolean, ms = 15_000) => {
  for (const until = Date.now() + ms; !test(); await sleep(25)) if (Date.now() > until) throw new Error(`${what}: not within ${ms} ms`)
}
/** Every line any session wrote to stdout: each must be a JSON-RPC message (AC 15). */
const everyLine: Array<string> = []

interface Result { readonly isError?: boolean; readonly structuredContent?: Record<string, unknown>; readonly content: ReadonlyArray<{ type: string; text: string }> }
interface Tool { readonly name: string; readonly annotations?: { readonly readOnlyHint?: boolean } }
/** A `shem mcp` process and an MCP client's side of it. */
class Session {
  readonly child: ChildProcess
  out = ""
  err = ""
  readonly ended: Promise<number>
  private next = 1
  private readonly waiting = new Map<number, (m: Record<string, unknown>) => void>()
  constructor(args: ReadonlyArray<string>, readonly mark = join(dir, `mark-${Math.random().toString(36).slice(2)}`)) {
    this.child = spawn(process.execPath, [bin, "mcp", ...args], { cwd: root, env: { PATH: process.env.PATH ?? "", SHEM_MCP_MARK: mark } })
    let rest = ""
    this.child.stdout!.on("data", (b) => {
      this.out += b
      const lines = (rest + b).split("\n")
      rest = lines.pop() ?? ""
      for (const l of lines) {
        everyLine.push(l)
        const m = JSON.parse(l) as Record<string, unknown>
        if (typeof m.id === "number") this.waiting.get(m.id)?.(m)
      }
    })
    this.child.stderr!.on("data", (b) => { this.err += b })
    this.ended = new Promise((done) => this.child.on("close", (code, signal) => done(code ?? (signal === null ? -1 : 128))))
  }
  send(message: Record<string, unknown>) { this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`) }
  /** A request, its id, and its answer (or none: a cancelled request). */
  start(method: string, params?: unknown): { readonly id: number; readonly answer: Promise<Record<string, unknown>> } {
    const id = this.next++
    const answer = new Promise<Record<string, unknown>>((done) => this.waiting.set(id, done))
    this.send({ id, method, ...(params === undefined ? {} : { params }) })
    return { id, answer }
  }
  async request(method: string, params?: unknown): Promise<Record<string, unknown>> {
    const { answer } = this.start(method, params)
    const timeout = sleep(30_000).then(() => { throw new Error(`${method}: no answer within 30 s (stderr ${this.err})`) })
    return Promise.race([answer, timeout])
  }
  async initialize() {
    const r = await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cli-mcp-test", version: "1" } })
    assert.ok(r.result !== undefined, `initialize: ${JSON.stringify(r)}`)
    this.send({ method: "notifications/initialized" })
    return this
  }
  async tools(): Promise<ReadonlyArray<Tool>> { return ((await this.request("tools/list")).result as { tools: ReadonlyArray<Tool> }).tools }
  async call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
    const r = await this.request("tools/call", { name, arguments: args })
    assert.ok(r.result !== undefined, `tools/call ${name}: ${JSON.stringify(r)}`)
    const result = r.result as Result
    // (the text content holds the same JSON, compact)
    assert.deepEqual(JSON.parse(result.content[0]!.text), result.structuredContent, `${name}: the text content is the structured content`)
    return result
  }
  /** stdin closed, as a client closes: its exit code. */
  async close(): Promise<number> { this.child.stdin!.end(); return this.ended }
  marks(): ReadonlyArray<string> { return existsSync(this.mark) ? readFileSync(this.mark, "utf8").split("\n").filter((l) => l !== "") : [] }
}
const started = (args: ReadonlyArray<string>) => new Session(args).initialize()
/** A tool's answer: done, with this structured content (an `idempotencyKey` of any value). */
const answers = (r: Result, want: Record<string, unknown>, what: string) => {
  assert.equal(r.isError, false, `${what}: done (${JSON.stringify(r.structuredContent)})`)
  const got = { ...r.structuredContent }
  if ("idempotencyKey" in want) { assert.equal(typeof got.idempotencyKey, "string", `${what}: an idempotency key`); got.idempotencyKey = want.idempotencyKey }
  assert.deepEqual(got, want, what)
}
const fails = (r: Result, status: number | undefined, pattern: Record<string, RegExp | unknown>, what: string) => {
  assert.equal(r.isError, true, `${what}: a tool error (${JSON.stringify(r.structuredContent)})`)
  assert.equal(r.structuredContent?.status, status, `${what}: status`)
  for (const [k, v] of Object.entries(pattern))
    if (v instanceof RegExp) assert.match(String(r.structuredContent?.[k]), v, `${what}: ${k}`)
    else assert.deepEqual(r.structuredContent?.[k], v, `${what}: ${k}`)
}
const K = "any key"

const main = async () => {
  // ---------------------------------------------------------------- MCP1 read-only by default; seven tools with --allow-writes
  const ro = await started(["--app", app])
  const roTools = await ro.tools()
  assert.deepEqual(roTools.map((t) => [t.name, t.annotations?.readOnlyHint]), [["list", true], ["describe", true]], "read-only: list and describe, readOnlyHint")
  assert.match(ro.err, /^shem: mcp: 2 actors, 5 functions, read-only \(give --allow-writes to call\)\n/, "the start line")
  const refusedCall = await ro.call("call", { actor: "counter", key: { start: 0 }, method: "add", argument: { by: 2 } })
  assert.equal(refusedCall.isError, true, "a write by name, without --allow-writes: a tool error")
  assert.match(String(refusedCall.structuredContent?.error), /--allow-writes/, "naming the flag")
  assert.equal(await ro.close(), 0, "stdin closed: exit 0")
  const rw = await started(["--app", app, "--allow-writes"])
  const rwTools = await rw.tools()
  assert.deepEqual(rwTools.map((t) => [t.name, t.annotations?.readOnlyHint]),
    [["list", true], ["describe", true], ["call", false], ["trigger", false], ["create", false], ["submit", false], ["attach", false]], "--allow-writes: all seven")
  ok("MCP1 shem mcp lists list and describe, readOnlyHint, by default, and a write called by name answers a tool error naming --allow-writes; with --allow-writes all seven tools")

  // ---------------------------------------------------------------- MCP2 calls: a method, a function, a stream, a receiving method
  answers(await rw.call("call", { actor: "counter", key: { start: 0 }, method: "add", argument: { by: 2 } }), { status: 200, result: 2, idempotencyKey: K }, "counter add")
  answers(await rw.call("call", { function: "greet", argument: { name: "Ada" } }), { status: 200, result: "Hello, Ada!", idempotencyKey: K }, "fn greet")
  answers(await rw.call("call", { function: "countdown", argument: { from: 3 } }), { status: 200, elements: [3, 2, 1], result: "liftoff", idempotencyKey: K }, "fn countdown: its elements and result")
  answers(await rw.call("call", { actor: "counter", key: { start: 0 }, method: "feed", elements: [1, 2, 0] }), { status: 200, result: 3, idempotencyKey: K }, "counter feed with elements")
  answers(await rw.call("call", { function: "whose", idempotencyKey: "k-1" }), { status: 200, result: "k-1", idempotencyKey: "k-1" }, "an idempotency key given is the call's")
  answers(await rw.call("call", { actor: "ticker", key: null, method: "count", argument: { to: 1 } }), { status: 200, elements: [1], result: "done", idempotencyKey: K }, "a singleton's key, null")
  ok("MCP2 call answers {status: 200, result, idempotencyKey} for a method and a function, a stream's elements and result, a receiving method's elements sent, and the idempotency key given")

  // ---------------------------------------------------------------- MCP3 one session, one application: create then call; submit then attach; trigger
  const created = await rw.call("create", { actor: "counter", argument: { start: 40 } })
  assert.equal(created.isError, false)
  const id = created.structuredContent?.key as string
  assert.match(id, /^create:/, "create answers {status, key}")
  assert.equal(created.structuredContent?.status, 200)
  answers(await rw.call("call", { actor: "counter", id, method: "next" }), { status: 200, result: 41, idempotencyKey: K }, "the created actor, called by its id: it outlived the tool call")
  answers(await rw.call("call", { actor: "counter", id, method: "next" }), { status: 200, result: 42, idempotencyKey: K }, "and again")
  const submitted = await rw.call("submit", { actor: "counter", key: { start: 10 }, method: "next" })
  assert.equal(submitted.isError, false, JSON.stringify(submitted.structuredContent))
  assert.equal(submitted.structuredContent?.status, 202)
  assert.equal(typeof (submitted.structuredContent?.receipt as { handle?: unknown }).handle, "string", "submit answers the receipt")
  answers(await rw.call("attach", { receipt: submitted.structuredContent?.receipt }), { status: 200, result: 11 }, "attach with its receipt answers the result")
  const at = new Date(Date.now() + 60_000).toISOString()
  answers(await rw.call("trigger", { actor: "counter", key: { start: 0 }, method: "reset", at }), { status: 202, at, idempotencyKey: K }, "trigger at a time: 202, at echoed")
  answers(await rw.call("trigger", { function: "double", argument: 2 }), { status: 202, idempotencyKey: K }, "trigger now: 202")
  fails(await rw.call("trigger", { function: "countdown", argument: { from: 2 } }), 400, { error: /streams, so it cannot be triggered/ }, "a stream cannot be triggered")
  fails(await rw.call("trigger", { function: "double", at: "tomorrow" }), 400, { error: /not an RFC 3339 date-time/ }, "a bad at")
  fails(await rw.call("submit", { function: "greet" }), 400, { error: /functions cannot be submitted/ }, "a function has no receipts")
  ok("MCP3 one session on memory: create then call with its id (the actor outlives the tool call); submit then attach with its receipt; trigger answers 202 (at echoed); streams and functions refused where they cannot go")

  // ---------------------------------------------------------------- MCP4 refusals and failures: tool errors with the wire's status
  fails(await rw.call("call", { actor: "counter", key: { start: 0 }, id: "create:x", method: "next" }), 400, { error: /not both/ }, "key and id")
  fails(await rw.call("call", { actor: "counter", method: "next" }), 400, { error: /needs its key/ }, "neither key nor id")
  fails(await rw.call("call", { function: "greet", actor: "counter" }), 400, { error: /not both/ }, "a function and an actor")
  fails(await rw.call("call", { actor: "counter", key: { start: 0 }, method: "next", elements: [1] }), 400, { error: /counter next does not receive elements/ }, "elements for a method that does not receive")
  fails(await rw.call("call", { function: "greet", nosuch: 1 }), 400, { error: /does not fit call's/ }, "an input field the tool does not have")
  fails(await rw.call("call", { actor: "countr", key: { start: 0 }, method: "next" }), 404, { error: 'no actor "countr"', hint: /did you mean counter\?/ }, "no such actor")
  fails(await rw.call("call", { actor: "counter", key: { start: 0 }, method: "nxt" }), 404, { hint: /counter has: .*did you mean next\?/ }, "no such method")
  fails(await rw.call("call", { function: "gret" }), 404, { hint: /did you mean fn\/greet\?/ }, "no such function")
  const invalid = await rw.call("call", { function: "greet", argument: { name: 1 } })
  fails(invalid, 400, {}, "an argument its Schema refuses")
  assert.ok(Array.isArray(invalid.structuredContent?.issues), `with the wire's issues: ${JSON.stringify(invalid.structuredContent)}`)
  const failed = await rw.call("call", { actor: "counter", key: { start: 0 }, method: "fail" })
  fails(failed, 422, { error: "nope" }, "a method that fails")
  assert.equal(typeof failed.structuredContent?.idempotencyKey, "string", "a failure carries the key too")
  assert.equal(await rw.close(), 0)
  const more = await started(["--app", mcpApp, "--allow-writes"])
  fails(await more.call("call", { function: "crash" }), 500, { defect: /./ }, "a defect")
  ok("MCP4 key and id both or neither, a function with an actor, elements where none are received, an unknown field: 400 in Shem's words; no such actor, method or function: 404 with the hint; a failure 422 with its error; a defect 500")

  // ---------------------------------------------------------------- MCP5 a stream bounded by --max-elements; a cancellation interrupts the call
  const bounded = await started(["--app", mcpApp, "--allow-writes", "--max-elements", "2"])
  answers(await bounded.call("call", { actor: "ticker", key: null, method: "count", argument: { to: 5 } }), { status: 200, elements: [1, 2], truncated: true, idempotencyKey: K }, "two elements, truncated")
  answers(await bounded.call("call", { actor: "ticker", key: null, method: "count", argument: { to: 2 } }), { status: 200, elements: [1, 2], result: "done", idempotencyKey: K }, "a stream within the bound is whole")
  assert.equal(await bounded.close(), 0)
  const hanging = more.start("tools/call", { name: "call", arguments: { function: "hang" } })
  await waitFor("the call running", () => more.marks().includes("hang started"))
  more.send({ method: "notifications/cancelled", params: { requestId: hanging.id, reason: "the test" } })
  await waitFor("the call interrupted", () => more.marks().includes("hang interrupted"))
  answers(await more.call("call", { function: "greet", argument: { name: "again" } }), { status: 200, result: "Hello, again!", idempotencyKey: K }, "the server keeps serving")
  ok("MCP5 --max-elements 2: two elements and truncated: true; a stream within it whole; a client's cancellation interrupts the running call, and the server keeps serving")

  // ---------------------------------------------------------------- MCP6 stdin closed: exit 0, the Layer's scope closed; without --allow-writes nothing runs
  assert.ok(!more.marks().includes("scope closed"), "the Layer lives while the server does")
  assert.equal(await more.close(), 0, "stdin closed: exit 0")
  assert.ok(more.marks().includes("scope closed"), "and the Layer's scope closed")
  const gated = await started(["--app", mcpApp])
  fails(await gated.call("call", { function: "hang" }), undefined, { error: /--allow-writes/ }, "a write without the flag")
  await sleep(200)
  assert.deepEqual(gated.marks(), [], "nothing ran")
  assert.equal(await gated.close(), 0)
  assert.deepEqual(gated.marks(), ["scope closed"])
  const signalled = await started(["--app", mcpApp])
  signalled.child.kill("SIGINT")
  assert.equal(await signalled.ended, 130, "a signal: exit 130")
  assert.deepEqual(signalled.marks(), ["scope closed"], "its scope closed too")
  ok("MCP6 closing stdin exits 0 and closes the Layer's scope, which lives as long as the server; a signal exits 130; without --allow-writes a write runs nothing")

  // ---------------------------------------------------------------- MCP7 over --url (shem serve): no module, no list; a dead url
  const ports = join(dir, "ports.json")
  const serve = spawn(process.execPath, [bin, "serve", "--app", mcpApp, "--port", "0", "--ports-file", ports], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
  const served = new Promise<number>((done) => serve.on("close", (code) => done(code ?? -1)))
  await waitFor("shem serve listening", () => existsSync(ports), 30_000)
  const url = (JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url
  const remote = await started(["--url", url, "--allow-writes"])
  assert.deepEqual((await remote.tools()).map((t) => t.name), ["call", "trigger", "create", "submit", "attach"], "no module: list and describe are not offered")
  assert.match(remote.err, /^shem: mcp: http:\/\/127\.0\.0\.1:\d+, no module: list and describe are not offered \(a deployment has no route that lists its API; give --app for them\), writes allowed/, "the start line says why")
  answers(await remote.call("call", { actor: "counter", key: { start: 0 }, method: "add", argument: { by: 2 } }), { status: 200, result: 2, idempotencyKey: K }, "a call over --url")
  answers(await remote.call("call", { function: "countdown", argument: { from: 2 } }), { status: 200, elements: [2, 1], result: "liftoff", idempotencyKey: K }, "a stream over --url")
  answers(await remote.call("call", { actor: "counter", key: { start: 0 }, method: "feed", elements: [4, 0] }), { status: 200, elements: [], result: 4, idempotencyKey: K }, "elements over --url (no module: the stream's elements listed)")
  fails(await remote.call("call", { actor: "counter", key: { start: 0 }, method: "fail" }), 422, { error: "nope" }, "a failure over --url")
  fails(await remote.call("call", { actor: "countr", key: { start: 0 }, method: "next" }), 404, { error: 'no actor "countr"' }, "a 404 over --url, no module to hint")
  const made = await remote.call("create", { actor: "counter", argument: { start: 7 } })
  answers(await remote.call("call", { actor: "counter", id: made.structuredContent?.key, method: "next" }), { status: 200, result: 8, idempotencyKey: K }, "create then call over --url")
  const receipt = await remote.call("submit", { actor: "counter", key: { start: 1 }, method: "next" })
  answers(await remote.call("attach", { receipt: receipt.structuredContent?.receipt }), { status: 200, result: 2 }, "submit then attach over --url")
  fails(await remote.call("trigger", { function: "countdown", argument: { from: 2 } }), 400, { error: /streams, so it cannot be triggered.*the call sent was stopped/ }, "a stream triggered without the module: stopped")
  assert.equal(await remote.close(), 0)
  const withModule = await started(["--url", url, "--app", mcpApp])
  assert.deepEqual((await withModule.tools()).map((t) => t.name), ["list", "describe"], "over --url with a module: list and describe")
  assert.equal(await withModule.close(), 0)
  serve.kill("SIGTERM")
  assert.equal(await served, 0)
  const dead = await started(["--url", url, "--allow-writes"])
  fails(await dead.call("call", { function: "greet", argument: { name: "x" } }), undefined, { unreachable: /^cannot reach http:\/\/127\.0\.0\.1:\d+/ }, "a dead --url: unreachable")
  assert.equal((await dead.tools()).length, 5, "the server keeps running")
  assert.equal(await dead.close(), 0)
  ok("MCP7 over --url without a module, list and describe are not offered and the start line says why; calls, streams, elements, failures, create and submit answer as in process; a dead --url answers unreachable and the server keeps running")

  // ---------------------------------------------------------------- MCP8 list and describe
  const reader = await started(["--app", app])
  const listed = await reader.call("list")
  assert.deepEqual(((listed.structuredContent?.actors ?? []) as ReadonlyArray<{ name: string }>).map((a) => a.name), ["counter", "ticker"], "list: the actors")
  assert.equal(((listed.structuredContent?.functions ?? []) as ReadonlyArray<unknown>).length, 5, "and the functions")
  answers(await reader.call("list", { target: "fn/greet" }), { name: "greet", argument: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: true }, result: { type: "string" } }, "list fn/greet")
  const described = await reader.call("describe", { target: "counter", method: "add" })
  assert.equal(described.isError, false)
  assert.deepEqual([described.structuredContent?.kind, described.structuredContent?.actor, described.structuredContent?.name], ["method", "counter", "add"], "describe counter add")
  assert.deepEqual((described.structuredContent?.commands as { call: string }).call, `shem call counter '{"start":0}' add '{"by":0}'`, "with the line that calls it")
  assert.equal(((await reader.call("describe", { target: "counter" })).structuredContent?.methods as ReadonlyArray<unknown>).length, 5, "describe an actor: every method")
  fails(await reader.call("describe", { target: "countr" }), 404, { hint: /did you mean counter\?/ }, "describe no such actor")
  assert.equal(await reader.close(), 0)
  ok("MCP8 list answers as shem list --json (everything, an actor, a function), describe as shem describe --json; no such target: 404 with the hint")

  // ---------------------------------------------------------------- MCP9 the start's failures; stdout only ever JSON-RPC
  const run = (args: ReadonlyArray<string>) => new Promise<{ code: number; out: string; err: string }>((done) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
    let out = "", err = ""
    child.stdout.on("data", (b) => { out += b })
    child.stderr.on("data", (b) => { err += b })
    child.stdin.end()
    child.on("close", (code) => done({ code: code ?? -1, out, err }))
  })
  const failing = await run(["mcp", "--app", broken])
  assert.deepEqual([failing.code, failing.out], [3, ""], `a Layer that fails: exit 3, nothing on stdout (${failing.err})`)
  assert.match(failing.err, /^shem: the application did not start: the database is not there\n$/, "one shem: line")
  const none = await run(["mcp"])
  assert.deepEqual([none.code, none.out], [2, ""], "no module and no --url: exit 2")
  assert.match(none.err, /no application module/)
  for (const args of [["--max-elements", "0"], ["--idempotency-key", "k"], ["--at", "2026-12-24T09:00:00Z"]]) {
    const r = await run(["mcp", "--app", app, ...args])
    assert.deepEqual([r.code, r.out], [2, ""], `${args.join(" ")}: exit 2 (${r.err})`)
  }
  // (--json, every command's (ticket 79): its own lines as JSON, stdout still only JSON-RPC)
  const asJson = await run(["mcp", "--app", app, "--json"])
  assert.deepEqual([asJson.code, asJson.out], [0, ""], `--json: exit 0 (${asJson.err})`)
  assert.deepEqual(asJson.err.trim().split("\n").map((l) => (JSON.parse(l) as { kind: string }).kind), ["step", "note"], "--json: the start line and memory's note as JSON")
  const empty = await run(["mcp", "--app", app])
  assert.deepEqual([empty.code, empty.out], [0, ""], "stdin closed at once: exit 0, nothing on stdout")
  assert.ok(everyLine.length > 50, "the sessions wrote")
  for (const l of everyLine) assert.equal((JSON.parse(l) as { jsonrpc?: string }).jsonrpc, "2.0", `stdout carries only JSON-RPC: ${l.slice(0, 200)}`)
  ok("MCP9 a Layer that fails: one shem: line, exit 3, before any MCP message; no module and no --url, --max-elements 0, --idempotency-key or --at: exit 2 (--json: its lines as JSON); over every session stdout carried only JSON-RPC")
}

void main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
