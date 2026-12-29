// `ClaudeAgent.harness` with `Harness.loop`'s options (decision 391: a
// difference between interchangeable implementations is a bug): Shem tools
// (functions, the workspace's methods, actors' methods with `to` or bound per
// instance) reach the SDK as an in-process MCP server, each call made by the
// harness actor as the loop makes it; context files and skills join the
// system prompt; `maxSteps` is the SDK's `maxTurns`. The fake `query` speaks
// to the MCP server it is given as the SDK does (`instance.connect(transport)`,
// then JSON-RPC: initialize, tools/list, tools/call).
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Fn, Harness, Method, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("claude-agent-tools")

const ok = (name: string) => console.log(`ok - ${name}`)

// ---- An MCP client over the server a run lists, as the SDK connects it.
type ToolResult = { readonly content: ReadonlyArray<{ readonly type: string; readonly text: string }>; readonly isError?: boolean }
const connect = async (server: ClaudeAgent.McpServerConfig) => {
  const waiting = new Map<number, (m: { result?: unknown; error?: unknown }) => void>()
  let n = 0
  const transport: ClaudeAgent.McpTransport = {
    start: async () => {},
    send: async (m) => { const r = m as { id: number }; waiting.get(r.id)?.(m as never); waiting.delete(r.id) },
    close: async () => {}
  }
  await server.instance.connect(transport)
  const request = (method: string, params?: unknown) => new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
    const id = ++n
    waiting.set(id, resolve)
    transport.onmessage!({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })
  })
  const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } })
  assert.equal((init.result as { serverInfo: { name: string } }).serverInfo.name, "shem")
  transport.onmessage!({ jsonrpc: "2.0", method: "notifications/initialized" })   // a notification: no answer
  return request
}

// ---- A fake SDK. A prompt `call <json>` calls the Shem tools `[[name, args], ...]` in turn and replies with their
// results; `call+steer <json>` then waits for one more message (steering) and replies with it too.
const runs: Array<{ options: ClaudeAgent.Options; listed?: ReadonlyArray<{ name: string; inputSchema: unknown }> }> = []
const answered: Array<ToolResult> = []
let sessions = 0
const query: ClaudeAgent.QueryFunction = ({ prompt, options = {} }) => {
  const run: (typeof runs)[number] = { options }
  runs.push(run)
  const session = (options.resume as string | undefined) ?? `s-${++sessions}`
  const input = prompt[Symbol.asyncIterator]()
  let stop: (() => void) | undefined
  async function* go(): AsyncGenerator<ClaudeAgent.SdkMessage> {
    const servers = (options.mcpServers ?? {}) as Record<string, ClaudeAgent.McpServerConfig>
    const request = servers.shem ? await connect(servers.shem) : undefined
    if (request) run.listed = ((await request("tools/list")).result as { tools: ReadonlyArray<{ name: string; inputSchema: unknown }> }).tools
    const say = (text: string): ClaudeAgent.SdkMessage => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text }] } })
    while (true) {
      const next = await input.next()
      if (next.done) return
      const m = next.value
      const text = m.message.content
      const script = /^call(\+steer)? (.*)$/s.exec(text.split("\n\n")[0]!)
      if (!script) { yield say(`echo: ${text}`); yield { type: "result", subtype: "success", session_id: session, num_turns: 1, result: `echo: ${text}`, user_message_uuids: [m.uuid] } as ClaudeAgent.SdkMessage; continue }
      const results: Array<string> = []
      let k = 0
      for (const [name, args] of JSON.parse(script[2]!) as Array<[string, unknown]>) {
        const id = `u${++k}`
        yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id, name: `mcp__shem__${name}`, input: args }] } }
        const r = (await request!("tools/call", { name, arguments: args })).result as ToolResult
        answered.push(r)
        yield { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: r.content as never, is_error: r.isError === true }] } }
        results.push(`${r.isError ? "error" : "ok"} ${r.content[0]!.text}`)
      }
      const uuids = [m.uuid]
      if (script[1]) {
        const steer = await Promise.race([input.next(), new Promise<IteratorResult<ClaudeAgent.UserMessage>>((resolve) => { stop = () => resolve({ done: true, value: undefined }) })])
        if (!steer.done) { results.push(`heard ${steer.value.message.content}`); uuids.push(steer.value.uuid) }
      }
      yield say(results.join("; "))
      yield { type: "result", subtype: "success", session_id: session, num_turns: k + 1, result: results.join("; "), user_message_uuids: uuids } as ClaudeAgent.SdkMessage
    }
  }
  const it = go()
  return { [Symbol.asyncIterator]: () => it, interrupt: async () => { stop?.() } }
}
const sdk = Layer.merge(ClaudeAgent.layer(query, { allowedTools: ["Read"], mcpServers: { other: { type: "stdio", command: "other" } } }), ClaudeAgent.memorySessions)

// ---- Tools: functions, an actor's method with `to`, a method bound per instance.
const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number })
const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length))
let release: (() => void) | undefined
const Slow = Fn.define("slow", { description: "Wait to be released", result: Schema.String })
const slow = Fn.implement(Slow)(() => Effect.as(Effect.promise(() => new Promise<void>((resolve) => { release = resolve })), "released"))
let hangs = 0
const Hang = Fn.define("hang", { description: "Never answers", result: Schema.String })
const hang = Fn.implement(Hang)(() => Effect.andThen(Effect.sync(() => { hangs++ }), Effect.never))
const Ledger = Actor.define("ledger391", { methods: { double: { description: "Double a number", argument: { n: Schema.Number }, result: Schema.Number } } })
const ledger = Actor.implement(Ledger)({ methods: { double: ({ argument, succeed }) => [succeed(argument.n * 2)] } })
const Approver = Actor.define("approver391", { methods: { approve: { description: "Approve a spend", argument: { amount: Schema.Number }, result: Schema.Boolean } } })
const approver = Actor.implement(Approver)({ methods: { approve: ({ argument, succeed }) => [succeed(argument.amount < 100)] } })
const Other = Actor.define("other391", { methods: { approve: { argument: { amount: Schema.Number }, result: Schema.Boolean } } })
const other = Actor.implement(Other)({ methods: { approve: Method.implement(Other.methods.approve)({}) } })

const workspaces = ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer))
const host = <L extends Layer.Layer<any, never, any>>(harnesses: L) => Layer.mergeAll(harnesses, workspaces, ShemProvider.host(ledger, approver, other)).pipe(Layer.provideMerge(ShemProvider.memory))

const collect = <E, A, Env>(ch: Channel.Channel<Harness.Event, E, A, unknown, unknown, unknown, Env>) => Effect.gen(function* () {
  const events: Array<Harness.Event> = []
  const exit = yield* Effect.exit(Ch.runForEach(ch, (e) => Effect.sync(() => { events.push(e) })))
  return { events, exit }
})
const replyOf = <A, E>(exit: Exit.Exit<A, E>): A => { if (!Exit.isSuccess(exit)) throw new Error(`the prompt failed: ${String(exit)}`); return exit.value }
const last = () => runs[runs.length - 1]!
const callText = (calls: ReadonlyArray<[string, unknown]>) => `call ${JSON.stringify(calls)}`

const tools = Effect.gen(function* () {
  // CT1. A function tool: listed with its JSON Schema, called by the harness actor, its result the tool's.
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Be brief.", workspace: null })
  const { events, exit } = yield* collect(h.prompt({ text: callText([["price", { item: "tea" }]]) }))
  const reply = replyOf(exit)
  assert.equal(reply.text, "ok 3")
  assert.deepEqual(events.map((e) => e.type === "text" ? "text" : `${e.type}:${e.name}`), ["tool:price", "result:price", "text"])
  assert.deepEqual(events.find((e) => e.type === "result"), { type: "result", id: "u1", name: "price", failed: false, result: 3 })
  assert.deepEqual(reply.transcript.find((e) => e.role === "tool"), { role: "tool", id: "u1", name: "price", result: 3, failed: false })
  // only the tools that apply: no workspace, so none of its methods
  assert.deepEqual(last().listed!.map((t) => t.name), ["price", "slow", "hang", "ledger", "approve"])
  assert.deepEqual(last().listed![0]!.inputSchema, { type: "object", properties: { item: { type: "string" } }, required: ["item"], additionalProperties: true })
  // the SDK's own servers and allowed tools kept, the Shem server added and allowed
  assert.deepEqual(Object.keys(last().options.mcpServers as object), ["other", "shem"])
  assert.deepEqual(last().options.allowedTools, ["Read", "mcp__shem"])
  ok("CT1 a function tool: listed to the SDK over MCP, called by the harness, its result the SDK's tool result")

  // CT2. An actor tool with `to`: a request to that actor.
  assert.equal(replyOf((yield* collect(h.prompt({ text: callText([["ledger", { n: 21 }]]) }))).exit).text, "ok 42")
  ok("CT2 an actor's method with `to` goes to that actor")

  // CT3. A method tool bound per instance; not bound, or bound to another type's actor, the SDK hears so.
  const bound = yield* Actor.create(Harness.Harness)({ instructions: "Spend.", workspace: null, bindings: { approve: Actor.idFor(Approver)() } })
  assert.equal(replyOf((yield* collect(bound.prompt({ text: callText([["approve", { amount: 5 }], ["approve", { amount: 500 }]]) }))).exit).text, "ok true; ok false")
  assert.match(replyOf((yield* collect(h.prompt({ text: callText([["approve", { amount: 5 }]]) }))).exit).text, /^error "the tool approve is not bound for this harness/)
  const wrong = yield* Actor.create(Harness.Harness)({ instructions: "Spend.", workspace: null, bindings: { approve: Actor.idFor(Other)() } })
  assert.match(replyOf((yield* collect(wrong.prompt({ text: callText([["approve", { amount: 5 }]]) }))).exit).text, /bound to an actor of type other391, not approver391/)
  ok("CT3 an unbound method tool goes to the instance's binding; not bound or bound to another type, refused as the loop refuses")

  // CT4. Invalid params, and an unknown tool (a workspace method without a workspace), answer failed.
  const bad = replyOf((yield* collect(h.prompt({ text: callText([["price", { item: 5 }], ["read", { path: "a" }]]) }))).exit)
  assert.match(bad.text, /^error "invalid arguments for price: .*; error "unknown tool read"$/)
  assert.deepEqual(bad.transcript.filter((e) => e.role === "tool").map((e) => e.role === "tool" && e.failed), [true, true])
  // and shown as the loop shows them: no event for an unknown tool or invalid params; a missing binding shows the
  // call, with no result event
  const badEvents = (yield* collect(h.prompt({ text: callText([["price", { item: 5 }], ["read", { path: "a" }]]) }))).events
  assert.deepEqual(badEvents.map((e) => e.type), ["text"])
  const unbound = (yield* collect(h.prompt({ text: callText([["approve", { amount: 5 }]]) }))).events
  assert.deepEqual(unbound.map((e) => e.type === "text" ? "text" : `${e.type}:${e.name}:${e.id}`), ["tool:approve:u1", "text"])
  ok("CT4 invalid params and unknown tools answer failed, with the loop's events")

  // CT5. Steering while a Shem tool call runs joins the session after it.
  const steered = yield* Effect.forkChild(collect(h.prompt({ text: `call+steer ${JSON.stringify([["slow", {}]])}` })))
  const before = answered.length
  for (let i = 0; i < 500 && release === undefined; i++) yield* Effect.sleep(2)
  assert.ok(release !== undefined, "the control: the slow tool call had not started in 1 s")
  yield* h.steer({ text: "use metric units" })
  yield* Effect.sleep(20)
  release!()
  const s = replyOf((yield* Fiber.join(steered)).exit)
  assert.equal(s.text, `ok "released"; heard [steering] use metric units`)
  assert.equal(answered.length, before + 1)
  assert.ok(s.transcript.some((e) => e.role === "user" && e.text === "[steering] use metric units"))
  ok("CT5 steering joins the running session while a tool call runs")

  // CT6. Interrupted while a Shem tool call is pending: the prompt ends interrupted, and the SDK's call is answered
  // (as interrupted), not left hanging.
  const n = answered.length
  const hanging = yield* Effect.forkChild(collect(h.prompt({ text: callText([["hang", {}]]) })))
  for (let i = 0; i < 500 && hangs === 0; i++) yield* Effect.sleep(2)
  assert.equal(hangs, 1)
  yield* h.interrupt()
  const interrupted = yield* Fiber.join(hanging)
  assert.ok(Exit.isFailure(interrupted.exit) && Exit.hasInterrupts(interrupted.exit))
  for (let i = 0; i < 500 && answered.length === n; i++) yield* Effect.sleep(2)
  assert.deepEqual(answered[n], { content: [{ type: "text", text: `"interrupted"` }], isError: true })
  ok("CT6 interrupted while a tool call is pending: the MCP call is answered, not left hanging")
}).pipe(Effect.provide(host(ShemProvider.host(ClaudeAgent.harness({ tools: [Price, Slow, Hang, Actor.tool(Ledger.methods.double, { to: Actor.idFor(Ledger)(), name: "ledger" }), Actor.tool(Approver.methods.approve)] })).pipe(
  Layer.provide(ClaudeAgent.run), Layer.provide(Layer.mergeAll(sdk, price, slow, hang))))))

const workspace = Effect.gen(function* () {
  // CT7. The workspace's methods: listed when the harness has a workspace, called on it.
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "repo" })
  yield* ws.upload({ files: { "README.md": "# Demo\n", "AGENTS.md": "Be kind.", "skills/review.md": "Review well." } })
  const h = yield* Actor.create(Harness.Harness)({ instructions: "You fix files.", workspace: Actor.idOf(ws) })
  const reply = replyOf((yield* collect(h.prompt({ text: callText([["read", { path: "README.md" }], ["write", { path: "NEW.md", content: "new" }]]) }))).exit)
  assert.equal(reply.text, `ok "# Demo\\n"; ok null`)
  assert.equal(yield* ws.read({ path: "NEW.md" }), "new")
  assert.ok(["read", "write", "list"].every((t) => last().listed!.some((l) => l.name === t)))
  ok("CT7 the workspace's methods go to the harness's workspace")

  // CT8. Context files (read from the workspace first) and skills are in the system prompt; maxSteps is maxTurns.
  const system = last().options.systemPrompt as string
  assert.ok(system.startsWith("You fix files.\n\n# AGENTS.md\n\nBe kind."), system)
  assert.ok(system.includes("# Skills") && system.includes("- review: Review code (skills/review.md)"), system)
  assert.equal(last().options.maxTurns, 5)
  ok("CT8 context files and skills join the system prompt; maxSteps is the SDK's maxTurns")
}).pipe(Effect.provide(host(ShemProvider.host(ClaudeAgent.harness({ skills: [{ name: "review", description: "Review code", path: "skills/review.md" }], maxSteps: 5 })).pipe(
  Layer.provide(ClaudeAgent.run), Layer.provide(sdk)))))

const plain = Effect.gen(function* () {
  // CT9. No Shem tool: no server, the SDK's options as given; the default step limit is the loop's (16).
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Be brief.", workspace: null })
  assert.equal(replyOf((yield* collect(h.prompt({ text: "Hello." }))).exit).text, "echo: Hello.")
  assert.deepEqual(Object.keys(last().options.mcpServers as object), ["other"])
  assert.deepEqual([last().options.allowedTools, last().options.maxTurns, last().listed], [["Read"], 16, undefined])
  // its options are the loop's, refused alike under its own name
  assert.throws(() => ClaudeAgent.harness({ tool: [] } as never), /ClaudeAgent\.harness: .*tool/)
  assert.throws(() => ClaudeAgent.harness({ maxSteps: 0 }), /ClaudeAgent\.harness: maxSteps 0 is not a step limit/)
  assert.throws(() => ClaudeAgent.harness({ tools: [Fn.define("read", { argument: { path: Schema.String }, result: Schema.String })] }), /ClaudeAgent\.harness: tool name "read" used twice/)
  assert.throws(() => ClaudeAgent.harness({ contextFiles: "AGENTS.md" as never }), /ClaudeAgent\.harness: contextFiles/)
  assert.throws(() => ClaudeAgent.layer(query, { mcpServers: { shem: { type: "stdio", command: "x" } } }), /MCP server name "shem" is taken/)
  ok("CT9 without Shem tools a run is as before; the options are checked as the loop checks them")
}).pipe(Effect.provide(host(ShemProvider.host(ClaudeAgent.harness({ workspaceTools: false })).pipe(Layer.provide(ClaudeAgent.run), Layer.provide(sdk)))))

Effect.runPromise(Effect.scoped(Effect.andThen(tools, Effect.andThen(workspace, plain)))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
