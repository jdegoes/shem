// `shem mcp` (ticket 62): the application served to coding agents over MCP on stdio. Each session is bin/shem.mjs in a
// process of its own, spoken to as an MCP client does (JSON-RPC lines: initialize, tools/list, tools/call,
// notifications/cancelled): read-only by default (list and describe), the write tools with --allow-writes, results with
// their status and idempotency key, refusals and failures as tool errors, a stream bounded by --max-elements, a
// cancellation that interrupts the call, one in-process Layer for the session, the same tools over --url (to shem
// serve), the start's failures (exit 2, exit 3), and stdout that never carries anything but JSON-RPC.
import assert from "node:assert/strict"
import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("cli-mcp")

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const app = join(root, "dist", "test", "cli-app.js")
const mcpApp = join(root, "dist", "test", "cli-app-mcp.js")
const broken = join(root, "dist", "test", "cli-app-broken.js")
const defects = join(root, "dist", "test", "cli-app-defect.js")
const dir = tempDir(join(root, ".cli-mcp-test-"))
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const waitFor = async (what: string, test: () => boolean, ms = 15_000) => {
  for (const until = Date.now() + ms; !test(); await sleep(25)) if (Date.now() > until) throw new Error(`${what}: not within ${ms} ms`)
}
/** Every line any session wrote to stdout: each must be a JSON-RPC message (AC 15). */
const everyLine: Array<string> = []
/** A stdout line read as JSON, or undefined if it is none: a line that is not JSON-RPC is kept (`everyLine`) for the
 *  checks that stdout carries only JSON-RPC to refuse in their own words (MCP9, MCP14), not thrown where it arrives. */
const parsed = (l: string): Record<string, unknown> | undefined => { try { const v = JSON.parse(l) as unknown; return typeof v === "object" && v !== null ? v as Record<string, unknown> : undefined } catch { return undefined } }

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
        const m = parsed(l)
        if (m !== undefined && typeof m.id === "number") this.waiting.get(m.id)?.(m)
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

/** MCP14, which runs alone under SHEM_MCP_ONLY (its mutants' runs, test/end-status-mutants.mjs). */
const mcp14 = async () => {
  // ---------------------------------------------------------------- MCP14 a crash under shem mcp: its log is stderr's
  // (decision 636: an actor's handler that throws and a function whose implementation dies each end their call
  // interrupted and are logged on the host; under shem mcp stdout is the protocol's, so the log is a shem: line on
  // stderr, and every stdout line, checked as it arrives, is a JSON-RPC message)
  const crashing = await started(["--app", defects, "--allow-writes"])
  const before = everyLine.length
  fails(await crashing.call("call", { actor: "bomb", key: null, method: "explode" }), 409, { interrupted: true }, "an actor's handler that throws")
  fails(await crashing.call("call", { function: "crash" }), 409, { interrupted: true }, "a function that dies")
  answers(await crashing.call("call", { function: "chatty" }), { status: 200, result: "ok", idempotencyKey: K }, "a function that logs")
  assert.equal(await crashing.close(), 0)
  assert.ok(everyLine.length - before >= 3, "its answers came on stdout")
  for (const l of everyLine.slice(before)) assert.equal(parsed(l)?.jsonrpc, "2.0", `stdout: a JSON-RPC message: ${l}`)
  for (const said of [/^shem: error: .*explode on purpose/m, /^shem: error: crash: a defect; its call ends interrupted: .*crash on purpose/m, /^shem: info: chatty logs/m])
    assert.match(crashing.err, said, "the log on stderr, a shem: line")
  ok("MCP14 under shem mcp an actor's handler that throws and a function that dies each answer 409 interrupted, their defects logged as shem: lines on stderr, and an application's own log too; stdout carries only JSON-RPC messages (decision 636)")
}
/** `SHEM_MCP_ONLY=<check>[,<check>]`: only those checks, each of which runs alone with no other check's assertions; a
 *  check that cannot is refused by name. */
const only = process.env.SHEM_MCP_ONLY?.split(",")
const alone: Record<string, () => Promise<void>> = { MCP14: mcp14 }

const main = async () => {
  if (only !== undefined) {
    for (const id of only) {
      const run = alone[id]
      if (run === undefined) throw new Error(`SHEM_MCP_ONLY: ${id} does not run alone (only ${Object.keys(alone).join(", ")} do)`)
      await run()
    }
    return
  }
  // ---------------------------------------------------------------- MCP1 read-only by default; seven tools with --allow-writes
  const ro = await started(["--app", app])
  const roTools = await ro.tools()
  assert.deepEqual(roTools.map((t) => [t.name, t.annotations?.readOnlyHint]), [["list", true], ["describe", true], ["actors", true], ["methods", true], ["inspect", true], ["calls", true], ["events", true]], "read-only: list, describe, actors, methods, inspect, calls and events, readOnlyHint")
  assert.match(ro.err, /^shem: mcp: 2 actors, 5 functions, read-only \(give --allow-writes to call\)\n/, "the start line")
  const refusedCall = await ro.call("call", { actor: "counter", key: { start: 0 }, method: "add", argument: { by: 2 } })
  assert.equal(refusedCall.isError, true, "a write by name, without --allow-writes: a tool error")
  assert.match(String(refusedCall.structuredContent?.error), /--allow-writes/, "naming the flag")
  assert.equal(await ro.close(), 0, "stdin closed: exit 0")
  const rw = await started(["--app", app, "--allow-writes"])
  const rwTools = await rw.tools()
  assert.deepEqual(rwTools.map((t) => [t.name, t.annotations?.readOnlyHint]),
    [["list", true], ["describe", true], ["actors", true], ["methods", true], ["inspect", true], ["calls", true], ["events", true], ["call", false], ["trigger", false], ["create", false], ["submit", false], ["attach", false]], "--allow-writes: all twelve")
  ok("MCP1 shem mcp lists list, describe, actors, methods, inspect, calls and events, readOnlyHint, by default, and a write called by name answers a tool error naming --allow-writes; with --allow-writes all twelve tools")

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
  const timed = await rw.call("trigger", { actor: "counter", key: { start: 0 }, method: "reset", at })
  const timer = timed.structuredContent?.timer as { timer?: unknown } | undefined
  assert.ok(typeof timer?.timer === "string" && timer.timer.startsWith("t-"), `trigger at a time answers the timer's reference: ${JSON.stringify(timed.structuredContent)}`)
  answers(timed, { status: 202, at, idempotencyKey: K, timer: { actor: { actor: "counter", key: 'arg:{"start":0}' }, method: "reset", timer: timer!.timer } }, "trigger at a time: 202, at echoed, its timer")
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
  // (a crashed implementation's call ends interrupted, its defect logged on the host, decision 636)
  fails(await more.call("call", { function: "crash" }), 409, { interrupted: true }, "a crash")
  ok("MCP4 key and id both or neither, a function with an actor, elements where none are received, an unknown field: 400 in Shem's words; no such actor, method or function: 404 with the hint; a failure 422 with its error; a crash 409 interrupted (decision 636)")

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
  assert.deepEqual((await remote.tools()).map((t) => t.name), ["actors", "methods", "inspect", "calls", "events", "call", "trigger", "create", "submit", "attach"], "no module: list and describe are not offered")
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
  assert.deepEqual((await withModule.tools()).map((t) => t.name), ["list", "describe", "actors", "methods", "inspect", "calls", "events"], "over --url with a module: list, describe, actors, methods, inspect, calls and events")
  assert.equal(await withModule.close(), 0)
  serve.kill("SIGTERM")
  assert.equal(await served, 0)
  const dead = await started(["--url", url, "--allow-writes"])
  fails(await dead.call("call", { function: "greet", argument: { name: "x" } }), undefined, { unreachable: /^cannot reach http:\/\/127\.0\.0\.1:\d+/ }, "a dead --url: unreachable")
  assert.equal((await dead.tools()).length, 10, "the server keeps running")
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
  for (const l of everyLine) assert.equal(parsed(l)?.jsonrpc, "2.0", `stdout carries only JSON-RPC: ${l.slice(0, 200)}`)
  // ---------------------------------------------------------------- MCP10 the actors tool (ticket 65)
  const lister = await started(["--app", app, "--allow-writes"])
  const createdKey = (await lister.call("create", { actor: "counter", argument: { start: 3 } })).structuredContent?.key as string
  await lister.call("call", { actor: "counter", key: { start: 0 }, method: "next" })
  const keys = [createdKey, 'arg:{"start":0}'].sort()
  const listedAll = await lister.call("actors", { actor: "counter" })
  assert.equal(listedAll.isError, false, JSON.stringify(listedAll.structuredContent))
  const { actors: listedActors, ...rest0 } = listedAll.structuredContent as { actors: Array<{ key: string; created: string; active: string; turn: number }> }
  assert.deepEqual(rest0, { status: 200, actor: "counter", next: null })
  assert.deepEqual(listedActors.map((a) => a.key), keys, "actors counter: both, in key order")
  for (const a of listedActors) assert.ok(a.created <= a.active && typeof a.turn === "number", `${a.key}: created, active, turn`)
  const page = await lister.call("actors", { actor: "counter", limit: 1 })
  assert.deepEqual([page.isError, (page.structuredContent?.actors as Array<{ key: string }>).map((a) => a.key), page.structuredContent?.next], [false, [keys[0]], keys[0]], "a page of one, next its key")
  const rest = await lister.call("actors", { actor: "counter", after: keys[0] })
  assert.deepEqual((rest.structuredContent?.actors as Array<{ key: string }>).map((a) => a.key), [keys[1]], "after it, the rest")
  fails(await lister.call("actors", { actor: "fn/greet" }), 400, { error: /functions have no instances/ }, "fn/greet")
  fails(await lister.call("actors", { actor: "counter", limit: 0 }), 400, { error: /out of range/ }, "limit 0")
  fails(await lister.call("actors", { actor: "countr" }), 404, { hint: /did you mean counter/ }, "an unknown type, with the module's hint")
  // (MCP11, the inspect tool: by key and by id, the same document twice; refusals in Shem's words)
  const inspected = await lister.call("inspect", { actor: "counter", key: { start: 0 } })
  assert.equal(inspected.isError, false, JSON.stringify(inspected.structuredContent))
  const { turn: inspectedTurn, ...inspectedRest } = inspected.structuredContent as { turn: number }
  assert.equal(typeof inspectedTurn, "number")
  assert.deepEqual(inspectedRest, { status: 200, actor: "counter", key: 'arg:{"start":0}', readable: true, state: 1, mode: null, calls: [], serving: [], timers: [], outbox: [] }, "inspect counter {start:0}: its state after next")
  assert.deepEqual((await lister.call("inspect", { actor: "counter", id: 'arg:{"start":0}' })).structuredContent, inspected.structuredContent, "by id, the same; inspecting changed nothing")
  assert.equal((await lister.call("inspect", { actor: "counter", id: createdKey })).structuredContent?.state, 3, "a created counter by its id")
  fails(await lister.call("inspect", { actor: "counter", key: { start: 9 } }), 404, { error: 'no actor "counter" with key "arg:{\\"start\\":9}"' }, "a key never created: 404")
  fails(await lister.call("inspect", { actor: "fn/greet", key: null }), 400, { error: /functions have no instances/ }, "fn/greet")
  fails(await lister.call("inspect", { actor: "counter" }), 400, { error: /needs its key/ }, "no key")
  fails(await lister.call("inspect", { actor: "counter", key: null, id: "arg:" }), 400, { error: /not both/ }, "key and id")
  fails(await lister.call("inspect", { actor: "countr", key: null }), 404, { hint: /did you mean counter/ }, "an unknown type, with the module's hint")
  assert.deepEqual(((await lister.call("actors", { actor: "counter" })).structuredContent?.actors as Array<{ key: string }>).map((a) => a.key), keys, "inspecting {start:9} made no actor")
  // (MCP12, the calls tool (ticket 67): a receipt, ended; a call at a time, pending; refusals in Shem's words)
  const kept = (await lister.call("submit", { actor: "counter", key: { start: 0 }, method: "next" })).structuredContent?.receipt as { handle: string }
  await lister.call("attach", { receipt: kept })
  const due = "2099-01-01T00:00:00.000Z"
  await lister.call("trigger", { actor: "counter", key: { start: 0 }, method: "reset", at: due })
  const ended = await lister.call("calls", { state: "ended" })
  assert.equal(ended.isError, false, JSON.stringify(ended.structuredContent))
  const endedCalls = ended.structuredContent?.calls as Array<{ kind: string; handle: string; status: string; end?: string; receipt?: unknown }>
  assert.deepEqual(endedCalls.map((c) => [c.kind, c.handle, c.status, c.end]), [["submitted", kept.handle, "ended", "result"]], "calls ended: the receipt, its end a result")
  assert.deepEqual(endedCalls[0]!.receipt, kept, "with its receipt, as submit answered it")
  // (an actor's timed calls, with its actor and key: a wider listing leaves them out and says so, decision 391)
  const wide = await lister.call("calls", { actor: "counter", kinds: ["timed"] })
  assert.deepEqual([wide.structuredContent?.calls, wide.structuredContent?.actorTimers], [[], "an actor's timed calls are listed one actor at a time: give actor and key"], "calls counter timed, no key: none, and why")
  const pendingCalls = await lister.call("calls", { actor: "counter", key: { start: 0 }, kinds: ["timed"] })
  assert.deepEqual((pendingCalls.structuredContent?.calls as Array<{ kind: string; at: string; target: unknown }>).map((c) => [c.kind, c.at, c.target]),
    [["timed", due, { actor: "counter", key: 'arg:{"start":0}', method: "reset" }]], "calls counter timed: the reset due in 2099")
  assert.equal(pendingCalls.structuredContent?.status, 200)
  assert.deepEqual((await lister.call("calls", { actor: "counter", key: { start: 0 }, kinds: ["timed"] })).structuredContent, pendingCalls.structuredContent, "listing again: the same")
  fails(await lister.call("calls", { function: "double", key: null }), 400, { error: /not both/ }, "function and key")
  fails(await lister.call("calls", { state: "ended", kinds: ["timed"] }), 400, { error: /ended/ }, "ended timed calls")
  fails(await lister.call("calls", { kinds: ["open"] }), 400, { error: /open/ }, "open without a key")
  fails(await lister.call("calls", { actor: "countr" }), 404, { hint: /did you mean counter/ }, "an unknown type, with the module's hint")
  // (MCP13, the events tool (ticket 68): what arrives within the wait, from the call made meanwhile; refusals)
  const following = lister.call("events", { actor: "counter", key: { start: 0 }, wait: 10, limit: 2 })
  await sleep(500)
  answers(await lister.call("call", { actor: "counter", key: { start: 0 }, method: "next" }), { status: 200, result: 3, idempotencyKey: "" }, "a call while following")
  const followed = await following
  assert.equal(followed.isError, false, JSON.stringify(followed.structuredContent))
  const seen = followed.structuredContent?.events as Array<{ actor: string; key: string; wire: string; method?: string; handle?: string; end?: string }>
  assert.deepEqual(seen.map((e) => [e.actor, e.key, e.wire, e.method ?? null, e.end ?? null]), [["counter", 'arg:{"start":0}', "invoke", "next", null], ["counter", 'arg:{"start":0}', "end", null, "result"]], "the call's invoke and end")
  assert.equal(seen[0]!.handle, seen[1]!.handle)
  assert.ok((followed.structuredContent?.waited as number) < 10, "back once the limit is reached")
  const quiet = await lister.call("events", { actor: "ticker", wait: 0.5 })
  assert.deepEqual([quiet.isError, quiet.structuredContent?.status, quiet.structuredContent?.events], [false, 200, []], "nothing within the wait")
  fails(await lister.call("events", { actor: "fn/greet" }), 400, { error: /function/ }, "events fn/greet")
  fails(await lister.call("events", { key: null }), 400, { error: /needs its actor/ }, "a key without its actor")
  fails(await lister.call("events", { wait: 0 }), 400, { error: /wait/ }, "wait 0")
  fails(await lister.call("events", { limit: 0 }), 400, { error: /limit/ }, "limit 0")
  fails(await lister.call("events", { actor: "countr" }), 404, { hint: /did you mean counter/ }, "events of an unknown type, with the module's hint")
  assert.equal(await lister.close(), 0)
  const closedPorts = join(dir, "closed-ports.json")
  const closed = spawn(process.execPath, [bin, "serve", "--app", mcpApp, "--port", "0", "--ports-file", closedPorts, "--no-inspect"], { cwd: root, env: { PATH: process.env.PATH ?? "" } })
  const closedEnd = new Promise<number>((done) => closed.on("close", (code) => done(code ?? -1)))
  await waitFor("shem serve --no-inspect listening", () => existsSync(closedPorts), 30_000)
  const off = await started(["--url", (JSON.parse(readFileSync(closedPorts, "utf8")) as { url: string }).url])
  fails(await off.call("actors", { actor: "counter" }), 403, { error: "inspection is not enabled on this server", hint: /inspection is off on this server/ }, "inspection off: 403")
  fails(await off.call("inspect", { actor: "counter", key: { start: 0 } }), 403, { error: "inspection is not enabled on this server", hint: /inspection is off on this server/ }, "inspect, inspection off: 403")
  fails(await off.call("calls", {}), 403, { error: "inspection is not enabled on this server", hint: /inspection is off on this server/ }, "calls, inspection off: 403")
  fails(await off.call("events", {}), 403, { error: "inspection is not enabled on this server", hint: /inspection is off on this server/ }, "events, inspection off: 403")
  assert.equal(await off.close(), 0)
  closed.kill("SIGTERM")
  assert.equal(await closedEnd, 0)
  const stand = createServer((req, res) => {
    const unsupported = (req.url ?? "").startsWith("/u/")
    res.writeHead(unsupported ? 501 : 401, { "content-type": "application/json", "cache-control": "no-store" })
      .end(JSON.stringify(unsupported ? { error: "cannot list here", unsupported: "actors", instead: "golem agent list" } : { error: "the request is not verified" }))
  })
  await new Promise<void>((go) => stand.listen(0, "127.0.0.1", go))
  const standUrl = `http://127.0.0.1:${(stand.address() as AddressInfo).port}`
  const refusedSession = await started(["--url", standUrl])
  fails(await refusedSession.call("actors", { actor: "counter" }), 401, { error: "the request is not verified" }, "a refused credential: 401")
  assert.equal(await refusedSession.close(), 0)
  const unsupportedSession = await started(["--url", `${standUrl}/u`])
  fails(await unsupportedSession.call("actors", { actor: "counter" }), 501, { unsupported: "actors", instead: "golem agent list" }, "a provider that cannot list: 501")
  assert.equal(await unsupportedSession.close(), 0)
  stand.close()
  ok("MCP13 the events tool (read-only) answers the events that arrived within its wait (a call's invoke and end, back once limit is reached; none within the wait: an empty list); fn/, a key without its actor, a bad wait or limit and an unknown type refused; inspection off a tool error 403 saying so")
  ok("MCP12 the calls tool (read-only) lists a submitted call ended with its receipt and a call at a time pending with its due time, the same twice; function with key, ended timed calls, open without a key and an unknown type refused; inspection off a tool error 403 saying so")
  ok("MCP11 the inspect tool (read-only) shows one actor by key or id (its state, mode, calls, serving, timers, outbox, turn), the same twice; a key never created 404 and made no actor; fn/, no key, key and id, an unknown type refused; inspection off a tool error 403 saying so")
  ok("MCP10 the actors tool (read-only) lists an actor type's live actors in key order with created, active and turn, paged by limit and after; fn/, a bad limit and an unknown type are refused; over --url a router with inspection off is a tool error 403 saying so, a refused credential 401, a provider that cannot list 501 with unsupported and instead")

  await mcp14()

  ok("MCP9 a Layer that fails: one shem: line, exit 3, before any MCP message; no module and no --url, --max-elements 0, --idempotency-key or --at: exit 2 (--json: its lines as JSON); over every session stdout carried only JSON-RPC")
}

void main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
