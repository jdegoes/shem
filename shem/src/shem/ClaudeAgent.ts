/**
 * The `Harness` definition over the Claude Agent SDK: Claude Code as a
 * library, implementing the same definition as `Harness.loop`, with the same
 * options. Pick it by hosting it; callers do not change.
 *
 *     const harnesses = ShemProvider.host(ClaudeAgent.harness({ tools: [Price] })).pipe(
 *       Layer.provide(ClaudeAgent.run),
 *       Layer.provide(Layer.mergeAll(ClaudeAgent.layer(query, { allowedTools: ["Read"] }), ClaudeAgent.memorySessions, price)))
 *
 * The SDK runs its own agent loop (its model calls, its built-in tools, its
 * context) in a separate process, so in Shem it is a side effect behind a
 * function: `ClaudeAgent.Run` is one run, a streaming Shem function that
 * emits the run's events and receives steering and tool answers while it
 * runs. The harness actor requests it, so a run is a request like any
 * other: logged, keyed, interruptible, re-executed by providers that
 * recover at least once.
 *
 * - **Shem tools** are `Harness.loop`'s: the workspace's methods (when the
 *   harness has a workspace; `workspaceTools`), and `tools` (functions,
 *   actors' methods with `to`, unbound methods through the constructor's
 *   `bindings`). Each run lists them to the SDK as an in-process MCP server
 *   (`shem`; their JSON Schemas as the loop gives a model). When the SDK
 *   calls one, the run emits the call, the harness actor requests it as the
 *   loop does (durably, routed and refused alike), and sends the answer back
 *   into the run, which returns it to the SDK as the tool's result.
 * - **Context files and skills** go into the system prompt as the loop's;
 *   `maxSteps` is the SDK's `maxTurns` per run.
 * - **The SDK's own tools** (Read, Bash, ...) stay governed by its options
 *   (`allowedTools`, `tools`, `cwd`, `mcpServers`, ...), and work on its
 *   `cwd`, not the Shem workspace.
 * - **Sessions.** The SDK keeps the conversation (a session on disk). Each
 *   harness actor is one conversation; `Sessions` maps it to the SDK's
 *   session id, so the next prompt resumes it: `memorySessions` keeps them
 *   in this process; `storeSessions` keeps them in the provider's `Store`,
 *   so a restored harness resumes its conversation.
 * - **Steering** joins the run at its next event (a message to the running
 *   session, which the SDK reads after the tool calls in flight).
 * - **Interrupt** interrupts the run, which interrupts the SDK's query (and
 *   answers its Shem tool calls still waiting as interrupted).
 * - **Structured output** turns the result's Schema into the SDK's
 *   `outputFormat`; `Harness.structured` decodes it as with any harness.
 * - **Compact** sends `/compact` to the session.
 *
 * Shem does not depend on the SDK: `QueryFunction` is the part of its
 * `query` this adapter uses, so the real one is passed in, and tests pass a
 * fake; the in-process MCP server is built here, as the part of an MCP
 * server the SDK uses (`connect(transport)`), with no MCP or zod package.
 */
import { Cause, Context, Effect, Exit, Layer, Option, Schema, Scope } from "effect"
import * as Tool from "effect/ai/Tool"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import * as Harness from "./Harness.js"
import * as Model from "./Model.js"
import { Workspace } from "./Workspace.js"
import { idSchema, respelled } from "./internal/actor.js"
import { define as defineFn } from "./internal/function.js"
import { implement as implementActor, method } from "./internal/implement.js"
import type { ActorImpl } from "./internal/implement.js"
import { implement as implementFn, Store } from "./internal/launch.js"
import { one } from "./internal/node.js"
import type { Norm, One } from "./internal/node.js"
import { interruptedAll, bookkeepingFields, endedCompact, endedPrompt, outcomeOf, steered, steeringStart } from "./internal/bookkeeping.js"
import type { Serving } from "./internal/bookkeeping.js"
import type { Token } from "./internal/function.js"
import { refuseNonObject, shown } from "./internal/options.js"
import { takesNothingOf } from "./internal/tools.js"
import type { AnyTool } from "./internal/tools.js"

// ---------------------------------------------------------------- the SDK, structurally

/** A user message sent to a running query (streaming input). */
export interface UserMessage {
  readonly type: "user"
  readonly uuid: `${string}-${string}-${string}-${string}-${string}`   // (as the SDK types it)
  readonly message: { readonly role: "user"; readonly content: string }
  readonly parent_tool_use_id: null
}
/** A content block of an assistant or user message. */
export interface ContentBlock {
  readonly type: string
  readonly text?: string
  readonly id?: string
  readonly name?: string
  readonly input?: unknown
  readonly tool_use_id?: string
  readonly content?: unknown
  readonly is_error?: boolean
}
/** A message a query yields, as far as this adapter reads it: assistant
 *  messages (text, tool calls), user messages (tool results), and the
 *  result; other types are skipped. */
export interface SdkMessage {
  readonly type: "assistant" | "user" | "result" | (string & {})
  readonly parent_tool_use_id?: string | null
  // (or another shape, a string say, for the types this reads nothing of: a permission denied's)
  readonly message?: { readonly content: string | ReadonlyArray<ContentBlock> } | string
  readonly subtype?: string
  /** a result whose turn ended on an API error (its `result` is the error's text) */
  readonly is_error?: boolean
  readonly session_id?: string
  readonly num_turns?: number
  readonly result?: string
  readonly structured_output?: unknown
  readonly user_message_uuids?: ReadonlyArray<string>
  /** what older producers name in place of `user_message_uuids` (one message) */
  readonly user_message_uuid?: string
}
/** A running query: its messages, and how to interrupt it. */
export interface Query extends AsyncIterable<SdkMessage> {
  interrupt(): Promise<unknown>
}
/** The SDK's options, passed through (`model`, `cwd`, `allowedTools`,
 *  `permissionMode`, `mcpServers`, `maxTurns`, ...). */
export type Options = Readonly<Record<string, unknown>>
/** The SDK's `query`, as this adapter calls it. */
export type QueryFunction = (params: { readonly prompt: AsyncIterable<UserMessage>; readonly options?: Options }) => Query

/** Where each harness's conversation is in the SDK: its session id. */
export class Sessions extends Context.Service<Sessions, {
  readonly get: (conversation: string) => Effect.Effect<Option.Option<string>>
  readonly set: (conversation: string, session: string) => Effect.Effect<void>
}>()("shem/ClaudeAgent/Sessions") {}
/** Sessions kept in this process (a durable store resumes across processes). */
export const memorySessions: Layer.Layer<Sessions> = Layer.sync(Sessions, () => {
  const m = new Map<string, string>()
  return { get: (c) => Effect.sync(() => Option.fromUndefinedOr(m.get(c))), set: (c, s) => Effect.sync(() => { m.set(c, s) }) }
})

/** Sessions kept in the provider's `Store` beside the actors' snapshots, so
 *  a harness restored after a restart resumes its SDK conversation. */
export const storeSessions: Layer.Layer<Sessions, never, Store> = Layer.effect(Sessions, Effect.map(Effect.service(Store), (store) => ({
  get: (c: string) => Effect.sync(() => Option.fromUndefinedOr(store.load(`claude.session/${c}`))),
  set: (c: string, s: string) => Effect.orDie(Effect.suspend(() => store.save(`claude.session/${c}`, s)))
})))

/** The SDK this process runs: its `query` and the options every run uses. */
export class Sdk extends Context.Service<Sdk, { readonly query: QueryFunction; readonly options: Options }>()("shem/ClaudeAgent/Sdk") {}
/** The options each run sets itself (the harness's instructions, its session, its result Schema):
 *  `layer` refuses them, and drops them when they come untyped (decision 278). */
// (`maxTurns` too: the harness's `maxSteps`, as `Harness.loop`'s)
const RUN_OWNED = ["systemPrompt", "resume", "forkSession", "outputFormat", "maxTurns"] as const
type RequiredKeys<O> = { [K in keyof O]-?: {} extends Pick<O, K> ? never : K }[keyof O]
/** What a run-owned option set for certain (as in a literal) leaves `layer` requiring, so a program using it
 *  is refused; one only declared optional (as the SDK's `Options` declares them) is let through and dropped.
 *  In the requirements, so union options and helpers generic over their options build (decisions 279, 280). */
export interface RunOwnedOption<K extends string> { readonly "is set by each run, so not an option for ClaudeAgent.layer": K }
export type RunOwned<O> = O extends unknown ? [Extract<RequiredKeys<O>, typeof RUN_OWNED[number]>] extends [never] ? never
  : RunOwnedOption<Extract<RequiredKeys<O>, typeof RUN_OWNED[number]> & string> : never
/** The SDK as a service: pass its `query` and the options every run uses. */
// (options that are no object, a string read as its letters' indexes, and a query that is no function are refused when
// given; null options read as none, adversarial pass 109)
export const layer = <const O extends object = {}>(query: QueryFunction, options?: O): Layer.Layer<Sdk, never, RunOwned<O>> => {
  if (typeof query !== "function") throw new Error(`ClaudeAgent.layer: the query ${shown(query)} is not a function (the SDK's query)`)
  if (options !== null) refuseNonObject("ClaudeAgent.layer", options)
  // (the server named `shem` lists a harness's Shem tools: one of the caller's by that name would be replaced unseen)
  const servers = (options as { readonly mcpServers?: unknown } | null | undefined)?.mcpServers
  if (servers !== null && typeof servers === "object" && Object.hasOwn(servers, SERVER)) throw new Error(`ClaudeAgent.layer: the MCP server name "${SERVER}" is taken by the harness's Shem tools; rename your server`)
  return Layer.succeed(Sdk, { query, options: Object.fromEntries(Object.entries((options ?? {}) as Options).filter(([k]) => !(RUN_OWNED as ReadonlyArray<string>).includes(k))) })
}

// ---------------------------------------------------------------- one run, as a function

/** What a run receives while it runs: steering (a message to the running session), or the answer to one of
 *  its Shem tool calls (`id`, the call's, as the run emitted it). */
export const RunInput = Schema.Union([
  Schema.Struct({ type: Schema.Literal("steer"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("answer"), id: Schema.String, result: Schema.Json, failed: Schema.Boolean })
])
export type RunInput = typeof RunInput.Type
/** What a run emits: the harness's events, and its Shem tool calls (`call`), which the harness actor makes and
 *  answers (`RunInput`'s `answer`); a call is not shown to the harness's caller (its `tool` event is). */
export const RunEvent = Schema.Union([
  Harness.Event,
  Schema.Struct({ type: Schema.Literal("call"), id: Schema.String, name: Schema.String, params: Schema.Unknown })
])
export type RunEvent = typeof RunEvent.Type
/** One run of the SDK: a prompt to its result, in a conversation; with the Shem tools it may call
 *  (listed to the SDK as an MCP server), and its turn limit. */
export const Run = defineFn("claude.run", {
  description: "One Claude Agent SDK run: a prompt to its result, continuing a conversation",
  argument: {
    conversation: Schema.String, system: Schema.String, prompt: Schema.String, result: Schema.optional(Schema.Json),
    tools: Schema.optional(Schema.Array(Model.ToolSpec)), maxTurns: Schema.optional(Schema.Number)
  },
  receives: RunInput,
  emits: RunEvent,
  result: Harness.Reply,
  error: Harness.Failure
})
type RunArgument = {
  readonly conversation: string; readonly system: string; readonly prompt: string; readonly result?: Schema.Json
  readonly tools?: ReadonlyArray<Model.ToolSpec>; readonly maxTurns?: number
}
type RunResult = Harness.Reply

/** The SDK's `outputFormat` for a result Schema given as a representation. */
const outputFormat = (representation: Schema.Json) => {
  const doc = Schema.toJsonSchemaDocument(Harness.fromRepresentation(representation) as Schema.Top as never)
  const schema = Object.keys(doc.definitions).length === 0 ? doc.schema : { ...(doc.schema as object), $defs: doc.definitions }
  return { type: "json_schema", schema }
}
const failureOf = (subtype: string): Harness.Failure =>
  subtype === "error_max_turns" ? "step limit" : subtype === "error_max_budget_usd" ? "budget exceeded" : "model failed"

// ---------------------------------------------------------------- Shem tools, as an in-process MCP server

/** The name of the MCP server that lists a run's Shem tools (the SDK names them `mcp__shem__<tool>`). */
export const SERVER = "shem"
const PREFIX = `mcp__${SERVER}__`
/** The part of an MCP transport the server uses (the MCP SDK's `Transport`, which the Claude Agent SDK gives an
 *  in-process server's `connect`). */
export interface McpTransport {
  start(): Promise<void>
  send(message: unknown): Promise<void>
  close(): Promise<void>
  onmessage?: ((message: unknown, extra?: unknown) => void) | undefined
  onclose?: (() => void) | undefined
  onerror?: ((error: Error) => void) | undefined
}
/** An in-process MCP server as the SDK's `mcpServers` takes one (`{ type: "sdk", name, instance }`): of the MCP
 *  SDK's `McpServer`, the instance has what the Claude Agent SDK calls, `connect(transport)`. */
export interface McpServerConfig {
  readonly type: "sdk"
  readonly name: string
  readonly instance: { readonly connect: (transport: McpTransport) => Promise<void> }
}
/** A tool's JSON Schema, as `Model.languageModel` gives it to a model (through Effect AI's `Tool`). */
const inputSchemaOf = (t: Model.ToolSpec): unknown => {
  const p = Harness.fromRepresentation(t.parameters) as Schema.Top
  return Tool.getJsonSchema(Tool.dynamic(t.name, { description: t.description, parameters: (takesNothingOf(p) ? Tool.EmptyParams : Schema.toCodecJson(p as never)) as never }) as never)
}
/** An MCP server listing these tools; a call goes to `call`, whose answer is the tool's result: its JSON as text,
 *  `isError` where it failed. It answers `initialize`, `ping`, `tools/list` and `tools/call`. */
// (built here, with no MCP or zod package: the SDK's `createSdkMcpServer` takes zod schemas, and the tools' JSON
// Schemas are given exactly as the loop gives them)
export const mcpServer = (tools: ReadonlyArray<Model.ToolSpec>, call: (name: string, params: unknown) => Promise<{ readonly result: Schema.Json; readonly failed: boolean }>): McpServerConfig => {
  const listed = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: inputSchemaOf(t) }))
  return {
    type: "sdk",
    name: SERVER,
    instance: {
      connect: async (transport) => {
        const reply = (id: unknown, body: object) => { transport.send({ jsonrpc: "2.0", id, ...body }).catch(() => undefined) }
        transport.onmessage = (message) => {
          if (message === null || typeof message !== "object") return
          const { id, method, params } = message as { readonly id?: unknown; readonly method?: unknown; readonly params?: { readonly protocolVersion?: unknown; readonly name?: unknown; readonly arguments?: unknown } }
          // (a notification, or a response: nothing to answer)
          if (typeof method !== "string" || id === undefined || id === null) return
          if (method === "initialize") reply(id, { result: { protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: SERVER, version: "1.0.0" } } })
          else if (method === "ping") reply(id, { result: {} })
          else if (method === "tools/list") reply(id, { result: { tools: listed } })
          else if (method === "tools/call") {
            void call(String(params?.name), params?.arguments ?? {}).then((r) =>
              reply(id, { result: { content: [{ type: "text", text: JSON.stringify(r.result) }], ...(r.failed ? { isError: true } : {}) } }))
          } else reply(id, { error: { code: -32601, message: `Method not found: ${method}` } })
        }
        await transport.start()
      }
    }
  }
}
/** A Shem tool's result as the SDK reports it (the text the server answered): back to its JSON. */
const resultOf = (content: unknown): Schema.Json => {
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.map((b) => (b !== null && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : "")).join("") : undefined
  if (text === undefined) return (content ?? null) as Schema.Json
  try { return JSON.parse(text) as Schema.Json } catch { return text }
}

/** A queue the SDK reads as its prompt: messages pushed in, until closed. */
const inbox = () => {
  const pending: Array<UserMessage> = []
  let wake: (() => void) | undefined
  let closed = false
  const sent = new Set<string>()
  return {
    sent,
    push: (text: string): boolean => {
      if (closed) return false
      const m: UserMessage = { type: "user", uuid: globalThis.crypto.randomUUID(), message: { role: "user", content: text }, parent_tool_use_id: null }
      sent.add(m.uuid)
      pending.push(m)
      wake?.()
      return true
    },
    close: () => { closed = true; wake?.() },
    messages: async function* (): AsyncGenerator<UserMessage> {
      while (true) {
        const m = pending.shift()
        if (m) yield m
        else if (closed) return
        else { await new Promise<void>((resolve) => { wake = resolve }); wake = undefined }
      }
    }
  }
}

/** How many runs of each conversation are in flight in this process. */
const inFlight = new Map<string, number>()
/** `ClaudeAgent.Run` over the SDK. Needs `Sdk` and `Sessions`. */
export const run = implementFn(Run)<Sdk | Sessions>((argument) => Ch.fromTransform((upstream: Pull.Pull<RunInput, unknown, unknown>, scope: Scope.Scope) => Effect.gen(function* () {
  const a = argument as RunArgument
  const sdk = yield* Sdk
  const sessions = yield* Sessions
  const resume = Option.getOrUndefined(yield* sessions.get(a.conversation))
  // a run of a conversation while another is in flight forks its session if it has one (it sees the
  // conversation so far), and in any case does not replace the conversation's session
  const concurrent = (inFlight.get(a.conversation) ?? 0) > 0
  const fork = concurrent && resume !== undefined
  inFlight.set(a.conversation, (inFlight.get(a.conversation) ?? 0) + 1)
  yield* Scope.addFinalizer(scope, Effect.sync(() => {
    const left = (inFlight.get(a.conversation) ?? 1) - 1
    if (left > 0) inFlight.set(a.conversation, left); else inFlight.delete(a.conversation)
  }))
  const out: Array<RunEvent> = []
  // Shem tools: a call the SDK makes is emitted (`call`), and waits for the harness's answer (`answer`)
  // (none configured: no server, and the run is as without tools)
  const waiting = new Map<string, (answer: { readonly result: Schema.Json; readonly failed: boolean }) => void>()
  // (the server's calls carry no id of the model's: each is matched to the model's tool use of the same name and
  // params, whichever the run sees first, so the harness's events and answers use the model's id, as the loop's do)
  const seen: Array<{ readonly id: string; readonly name: string; readonly params: string }> = []
  const unseen: Array<{ readonly name: string; readonly params: string; readonly raw: unknown; readonly resolve: (answer: { readonly result: Schema.Json; readonly failed: boolean }) => void }> = []
  const sameJson = (v: unknown) => { try { return JSON.stringify(v ?? {}) } catch { return "" } }
  const callOf = (id: string, name: string, params: unknown, resolve: (answer: { readonly result: Schema.Json; readonly failed: boolean }) => void) => {
    waiting.set(id, resolve)
    out.push({ type: "call", id, name, params })
    wake?.()
  }
  /** A Shem tool use the model made: its call, if the server has it already. */
  const used = (id: string, name: string, params: unknown) => {
    const p = sameJson(params), at = unseen.findIndex((u) => u.name === name && u.params === p)
    if (at < 0) { seen.push({ id, name, params: p }); return }
    const [u] = unseen.splice(at, 1)
    callOf(id, name, u!.raw, u!.resolve)
  }
  let over = false
  let wake: (() => void) | undefined
  const server = a.tools !== undefined && a.tools.length > 0 ? mcpServer(a.tools, (name, params) => new Promise((resolve) => {
    // (after the run's end, or its interruption, a call is answered at once: nothing would answer it)
    if (over) return resolve({ result: "interrupted", failed: true })
    const p = sameJson(params), at = seen.findIndex((u) => u.name === name && u.params === p)
    if (at < 0) { unseen.push({ name, params: p, raw: params, resolve }); return }
    const [u] = seen.splice(at, 1)
    callOf(u!.id, name, params, resolve)
  })) : undefined
  const input = inbox()
  input.push(a.prompt)
  const given = sdk.options
  const q = sdk.query({
    prompt: input.messages(),
    options: {
      ...given,
      // (the SDK's own MCP servers and allowed tools kept; the Shem tools' server added, and its tools allowed, as the
      // loop calls its tools without asking)
      ...(server === undefined ? {} : {
        mcpServers: { ...(given.mcpServers !== null && typeof given.mcpServers === "object" ? given.mcpServers : {}), [SERVER]: server },
        allowedTools: [...(Array.isArray(given.allowedTools) ? given.allowedTools : []), `mcp__${SERVER}`]
      }),
      ...(a.maxTurns === undefined ? {} : { maxTurns: a.maxTurns }),
      systemPrompt: a.system, ...(resume ? { resume } : {}), ...(fork ? { forkSession: true } : {}), ...(a.result === undefined ? {} : { outputFormat: outputFormat(a.result) })
    }
  })
  let finished = false
  // Steering: each steering element the caller sends is a message to the running session.
  // (counting what reached the session: steering that arrives after the run's last event is not taken, and the
  // harness keeps it for the next prompt)
  // (and recorded in the transcript, as the loop harness records the steering it takes)
  // A tool answer resolves the call that waits for it (one the run no longer waits for is dropped).
  const transcript: Array<Model.Entry> = []
  let taken = 0
  yield* Effect.forkIn(Effect.forever(Effect.flatMap(upstream, (e) => Effect.sync(() => {
    if (e.type === "steer") { if (input.push(e.text)) { taken++; transcript.push({ role: "user", text: e.text }) } }
    else { const resolve = waiting.get(e.id); waiting.delete(e.id); resolve?.({ result: e.result, failed: e.failed }) }
  }))).pipe(Effect.ignore), scope)
  // Interrupted before the end: interrupt the query, and let it end.
  yield* Scope.addFinalizer(scope, Effect.suspend(() => finished ? Effect.void : Effect.promise(() => q.interrupt().catch(() => undefined))).pipe(Effect.andThen(Effect.sync(() => input.close()))))
  // (first, on any end: the Shem tool calls still waiting are answered as interrupted, so none hangs)
  yield* Scope.addFinalizer(scope, Effect.sync(() => {
    over = true
    for (const resolve of waiting.values()) resolve({ result: "interrupted", failed: true })
    waiting.clear()
    for (const u of unseen.splice(0)) u.resolve({ result: "interrupted", failed: true })
  }))

  const messages = q[Symbol.asyncIterator]()
  const names = new Map<string, string>()
  /** the calls of the Shem tools (by the SDK's tool use id): their results are the JSON the server answered */
  const ours = new Set<string>()
  let ended: { readonly ok: true; readonly result: RunResult } | { readonly ok: false; readonly error: Harness.Failure } | undefined

  const read = (m: SdkMessage) => {
    const body = typeof m.message === "object" ? m.message : undefined
    const content = typeof body?.content === "string" ? [{ type: "text", text: body.content }] : body?.content ?? []
    const top = (m.parent_tool_use_id ?? null) === null       // not a subagent's inner messages
    if (m.type === "assistant" && top) {
      let text = ""
      const calls: Array<Model.ToolCall> = []
      for (const b of content) {
        if (b.type === "text" && b.text) { text += b.text; out.push({ type: "text", text: b.text }) }
        else if (b.type === "tool_use" && b.id && b.name) {
          // (a Shem tool by its own name, as the loop shows it)
          const shem = server !== undefined && b.name.startsWith(PREFIX)
          const name = shem ? b.name.slice(PREFIX.length) : b.name
          if (shem) { ours.add(b.id); used(b.id, name, b.input) }
          // (a Shem tool's events are the harness's, which shows the call once routed and its result once
          // answered, as the loop does: a refused call shows as the loop shows it)
          names.set(b.id, name); calls.push({ id: b.id, name, params: b.input }); if (!shem) out.push({ type: "tool", id: b.id, name, params: b.input })
        }
      }
      transcript.push({ role: "assistant", text, calls })
    } else if (m.type === "user" && top) {
      for (const b of content) {
        if (b.type !== "tool_result" || !b.tool_use_id) continue
        const name = names.get(b.tool_use_id) ?? "?"
        const result = ours.has(b.tool_use_id) ? resultOf(b.content) : (b.content ?? null) as Schema.Json
        transcript.push({ role: "tool", id: b.tool_use_id, name, result, failed: b.is_error === true })
        if (!ours.has(b.tool_use_id)) out.push({ type: "result", id: b.tool_use_id, name, failed: b.is_error === true, result })
      }
    } else if (m.type === "result") {
      // (the messages this result answers: `user_message_uuids`, or an older producer's one `user_message_uuid`;
      // only with neither, everything sent so far)
      for (const u of m.user_message_uuids ?? (m.user_message_uuid !== undefined ? [m.user_message_uuid] : [...input.sent])) input.sent.delete(u)
      // a failed result ends the run, steering queued or not (a failed prompt drops its steering): only a success
      // with steering still to answer lets the session go on
      const failedResult = m.subtype !== "success" || m.is_error === true
      if (input.sent.size > 0 && !failedResult) return
      // (a "success" that reports an API error is a failed turn: its text is the error, not a reply)
      ended = m.subtype === "success" && m.is_error === true ? { ok: false, error: "model failed" }
        : m.subtype === "success"
        ? { ok: true, result: { text: m.result ?? "", steps: m.num_turns ?? 0, transcript, steered: taken, ...(m.structured_output === undefined ? {} : { data: m.structured_output }) } }
        : { ok: false, error: failureOf(m.subtype ?? "") }
      finished = true
      input.close()
      return m.session_id
    }
    return undefined
  }

  /** The SDK's next message; or, with Shem tools, a call made meanwhile (the SDK says nothing while it waits for one,
   *  so a call does not wait for its next message). */
  let pending: Promise<IteratorResult<SdkMessage>> | undefined
  const arrival = (): Promise<IteratorResult<SdkMessage> | "call"> => {
    if (server === undefined) return messages.next()
    if (out.length > 0) return Promise.resolve("call")
    // (listening before asking for the next message: asking runs the SDK, whose tool call may come at once)
    const called = new Promise<"call">((resolve) => { wake = () => resolve("call") })
    const next = pending ??= messages.next()
    if (out.length > 0) wake!()
    // (a message that comes after a call won the race stays `pending`, for the next arrival)
    return Promise.race([next, called])
      .then((r) => { if (r !== "call") pending = undefined; return r })
      .finally(() => { wake = undefined })
  }

  return Effect.gen(function* () {
    while (out.length === 0) {
      if (ended) {
        if (!ended.ok) return yield* Effect.fail(ended.error)
        return yield* Cause.done(ended.result)
      }
      const next = yield* Effect.tryPromise({ try: arrival, catch: () => "model failed" as const })
      if (next === "call") continue
      if (next.done) { finished = true; return yield* Effect.fail("model failed" as const) }
      const session = read(next.value)
      if (session !== undefined && !concurrent) yield* sessions.set(a.conversation, session)
    }
    return out.shift()!
  })
}) as never))

// ---------------------------------------------------------------- the harness

// (its steering and compactions kept as the loop harness keeps them: one bookkeeping, internal/bookkeeping.ts)
// (`bindings`: the constructor's, as the loop harness keeps them; absent in a state stored before them)
const RootState = Schema.Struct({
  instructions: Schema.String,
  workspace: Schema.NullOr(idSchema(Workspace)),
  bindings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ actor: Schema.String, key: Schema.String }))),
  ...bookkeepingFields
})
type RootState = typeof RootState.Type
/** What the harness provides its prompts: its state, and how many prompts are open (this one included). */
type Provided = RootState & { readonly open: number }
// (`sent`: the text the session was given, steering included; `started`: the steering count it took at the start;
// `from`: where in the steering it began (it took `[from, started)` at the start; absent in a state stored before
// pass 88: worked out from `sent`, `fromOf`))
// (`context`, `waiting`: the context files read, and the reads still to answer before the run starts; `calls`: how many
// Shem tool calls the prompt made, which keys each (`tool:<n>`); `pending`: those still running, with the run's id
// and the tool's name; each absent in a state stored before them)
const PromptState = Schema.Struct({
  text: Schema.String, seen: Schema.Number, result: Schema.NullOr(Schema.Json), sent: Schema.String, started: Schema.Number, from: Schema.optionalKey(Schema.Number),
  context: Schema.optionalKey(Schema.Array(Schema.Struct({ file: Schema.String, text: Schema.String }))),
  waiting: Schema.optionalKey(Schema.Array(Schema.String)),
  calls: Schema.optionalKey(Schema.Number),
  pending: Schema.optionalKey(Schema.Array(Schema.Struct({ key: Schema.String, id: Schema.String, name: Schema.String })))
})
type PromptState = typeof PromptState.Type
/** Where a prompt began reading steering: its `from`, or, in a state stored before pass 88 (none), worked out from what
 *  its session was given at the start: `started` less the steering joined to its text in `sent` (read against the
 *  harness's steering, which is not dropped while the prompt is open; else by counting the joined parts). A prompt
 *  that started while others ran began past the steering given so far, not at 0. */
const fromOf = (s: PromptState, steers: ReadonlyArray<string>): number => {
  if (s.from !== undefined) return s.from
  const joined = (from: number) => [s.text, ...steers.slice(from, s.started).map((t) => `[steering] ${t}`)].join("\n\n")
  if (s.started <= steers.length) for (let from = s.started; from >= 0; from--) if (joined(from) === s.sent) return from
  const rest = s.sent.startsWith(s.text) ? s.sent.slice(s.text.length) : ""
  return Math.max(0, s.started - rest.split("\n\n[steering] ").length + 1)
}

type Ctx = {
  state: PromptState; provided: { harness: Provided }; self: { actor: string; key: string }
  request: Record<string, (...a: Array<unknown>) => unknown>; send: (to: unknown, value: RunInput) => unknown; emit: (e: Harness.Event) => unknown
  succeed: (r: unknown) => unknown; fail: (e: Harness.Failure) => unknown
  calls: { run: unknown }
}
const conversationOf = (self: { actor: string; key: string }) => `${self.actor}/${self.key}`
type Done = { response: Exit.Exit<RunResult, Harness.Failure> }

/** The harness over the SDK. Needs `ClaudeAgent.Run` available, and its function tools, as `Harness.loop` does.
 *  Its options are `Harness.loop`'s, checked alike: `as` names the harness definition it implements (default
 *  `Harness.Harness`); `tools`, `workspaceTools`, `contextFiles`, `skills` and `maxSteps` (the SDK's `maxTurns` per
 *  run) mean what they mean to the loop. */
// (the definition is the one `as` gives, or `Harness`, as the loop harness's; its requests typed as the loop's tool
// requests, so a function tool not provided is a requirement no Layer gives, as with the loop)
type ClaudeHarness<Ts extends ReadonlyArray<AnyTool>, D extends Harness.HarnessDefinition<any>> =
  ActorImpl<D, typeof RootState, { readonly run: One<Norm<typeof Run>, false> } & Harness.ToolSlots<Ts>, unknown>
  & { readonly "~shem/requirements"?: Harness.ToolChecks<Ts> }
export function harness<const Ts extends ReadonlyArray<AnyTool> = []>(options?: Harness.LoopOptions<Ts, Harness.Harness> & { readonly as?: Harness.Harness }): ClaudeHarness<Ts, Harness.Harness>
// (typed by `HarnessDefinition<N>`, not `as`'s own type, as `Harness.loop`: a lookalike gives no evidence)
export function harness<const Ts extends ReadonlyArray<AnyTool> = [], N extends string = string>(options: Harness.LoopOptions<Ts, Harness.HarnessDefinition<N>> & { readonly as: Harness.HarnessDefinition<N> }): ClaudeHarness<Ts, Harness.HarnessDefinition<N>>
export function harness(options: Harness.LoopOptions<ReadonlyArray<AnyTool>, Harness.HarnessDefinition<any>> = {}): unknown {
  // (checked as the loop checks its options, under this name: a configuration means the same to both)
  const { definition, maxSteps, contextFiles, skills, tools, wsSpecs, otherSpecs, calls: toolCalls, readCtx } = Harness.harnessTools("ClaudeAgent.harness", options)
  const uses = { harness: {} as Token<Provided> }
  /** New steering since this prompt last looked: sent to the running session. */
  const steer = (c: Ctx) => {
    const fresh = c.provided.harness.steers.slice(c.state.seen)
    if (fresh.length === 0 || !c.calls.run) return { state: c.state, do: [] as Array<unknown> }
    return { state: { ...c.state, seen: c.provided.harness.steers.length }, do: fresh.map((t) => c.send(c.calls.run, { type: "steer", text: `[steering] ${t}` })) }
  }
  /** The run of a prompt: its text, the system prompt (with its context files and skills), the Shem tools (the
   *  workspace's only when the harness has one), its turn limit. */
  const runOf = (c: Ctx, s: PromptState) => {
    const specs = c.provided.harness.workspace === null ? otherSpecs : [...wsSpecs, ...otherSpecs]
    return c.request["run"]!({
      conversation: conversationOf(c.self), system: Harness.systemOf(c.provided.harness.instructions, s.context ?? [], skills), prompt: s.sent,
      ...(s.result === null ? {} : { result: s.result }), ...(specs.length === 0 ? {} : { tools: specs }), maxTurns: maxSteps
    })
  }
  /** A context file answered (or is missing): when all have, the run starts. */
  const onContext = (c: Ctx & { key: string; response: Exit.Exit<unknown, unknown> }) => {
    if (!(c.state.waiting ?? []).includes(c.key)) return undefined
    const file = c.key.slice("ctx:".length)
    // (in the order `contextFiles` lists them, whichever read answers first, as the loop's)
    const at = (f: string) => contextFiles.indexOf(f)
    const context = Exit.isSuccess(c.response) ? [...(c.state.context ?? []), { file, text: String(c.response.value) }].sort((x, y) => at(x.file) - at(y.file)) : c.state.context ?? []
    const s: PromptState = { ...c.state, waiting: (c.state.waiting ?? []).filter((k) => k !== c.key), context }
    return s.waiting!.length > 0 ? { state: s } : { state: s, do: [runOf(c, s)] }
  }
  /** A Shem tool call answered: the answer goes back into the run, encoded as the loop encodes it. */
  const onTool = (c: Ctx & { key: string; response: Exit.Exit<unknown, unknown> }) => {
    if (c.key.startsWith("ctx:")) return onContext(c)
    const call = (c.state.pending ?? []).find((p) => p.key === c.key)
    if (!call) return undefined
    const { result, failed } = Harness.answerOf(tools, call.name, c.response)
    // (new steering joins the session with the answer: the SDK's own event for a Shem tool's result is not the harness's)
    const st = steer({ ...c, state: { ...c.state, pending: (c.state.pending ?? []).filter((p) => p.key !== c.key) } } as never)
    const event = c.emit({ type: "result", id: call.id, name: call.name, failed, result })
    return { state: st.state, do: c.calls.run ? [event, c.send(c.calls.run, { type: "answer", id: call.id, result, failed }), ...st.do] : [event] }
  }
  const response: Record<string, unknown> = {
    run: (c: Ctx & Done) => Exit.isSuccess(c.response)
      // (the transcript records what the session was given; `steered` counts what reached it, so steering
      // that came too late stays for the next prompt)
      ? [c.succeed({ text: c.response.value.text, steps: c.response.value.steps, transcript: [{ role: "user", text: c.state.sent }, ...c.response.value.transcript], ...(c.response.value.data === undefined ? {} : { data: c.response.value.data }), steered: c.state.started + (c.response.value.steered ?? 0), from: fromOf(c.state, c.provided.harness.steers) })]
      : [c.fail(Option.getOrUndefined(Exit.findErrorOption(c.response)) ?? "model failed")]
  }
  for (const slot of Object.keys(toolCalls)) response[slot] = onTool
  const prompt = method(definition.methods.prompt as never)({
    state: PromptState as never,
    uses,
    calls: { run: one(Run), ...toolCalls },
    on: {
      start: (c: Ctx & { argument: { text: string; result?: Schema.Json } }) => {
        // steering some prompt already took is not given again
        const steers = c.provided.harness.steers, from = steeringStart(c.provided.harness)
        const { text: asked, result } = c.argument
        const text = [asked, ...steers.slice(from).map((s) => `[steering] ${s}`)].join("\n\n")
        const state: PromptState = { text: asked, result: result ?? null, seen: steers.length, sent: text, started: steers.length, from }
        // Read context files from the workspace first, if there is one (as the loop does before its first step).
        const workspace = c.provided.harness.workspace
        if (workspace === null || contextFiles.length === 0) return { state, do: [runOf(c, state)] }
        return { state: { ...state, waiting: contextFiles.map((f) => `ctx:${f}`), context: [] }, do: contextFiles.map((f) => c.request[readCtx]!({ path: f }, workspace, { key: `ctx:${f}` })) }
      },
      emitted: {
        run: (c: Ctx & { element: RunEvent }) => {
          const s = steer(c)
          const e = c.element
          if (e.type !== "call") return { state: s.state, do: [c.emit(e), ...s.do] }
          // A Shem tool call: made by this actor, routed as the loop routes it (refused calls answered at once)
          const routed = Harness.routeCall(tools, e, c.provided.harness)
          // (shown as the loop shows it: an unknown tool or invalid params answered unseen, a missing or wrong binding
          // after the call is shown, with no result event)
          const refuse = (routed: { readonly result: string }) => c.send(c.calls.run, { type: "answer", id: e.id, result: routed.result, failed: true })
          if (!routed.ok && !routed.decoded) return { state: s.state, do: [refuse(routed), ...s.do] }
          const shown = c.emit({ type: "tool", id: e.id, name: e.name, params: e.params })
          if (!routed.ok) return { state: s.state, do: [shown, refuse(routed), ...s.do] }
          const n = s.state.calls ?? 0, key = `tool:${n}`
          const state: PromptState = { ...s.state, calls: n + 1, pending: [...(s.state.pending ?? []), { key, id: e.id, name: e.name }] }
          const request = routed.to ? c.request[routed.slot]!(routed.params, routed.to, { key }) : c.request[routed.slot]!(routed.params, { key })
          return { state, do: [shown, request, ...s.do] }
        }
      },
      response
    }
  } as never)
  const compact = method(definition.methods.compact as never)({
    uses,
    calls: { run: one(Run) },
    on: {
      start: (c: Ctx) => [c.request.run({ conversation: conversationOf(c.self), system: c.provided.harness.instructions, prompt: "/compact" })],
      response: { run: (c: Ctx & Done) => [Exit.isSuccess(c.response) ? c.succeed(c.response.value.text) : c.fail("model failed")] }
    }
  } as never)

  return implementActor(definition)({
    state: RootState,
    // what prompts read: the state, and how many prompts are open (a prompt that starts while others
    // run starts after the steering given so far: theirs, which they may have taken)
    provides: ({ state, serving }: { state: RootState; serving: { prompt: Record<string, unknown> } }) => ({ harness: { ...state, open: Object.keys(serving.prompt).length } }),
    methods: {
      prompt,
      compact,
      steer: ({ state, argument, serving }: { state: RootState; argument: { text: string }; serving: Serving }) => ({ state: steered(state, argument.text, serving) }),
      interrupt: ({ state, serving, interrupt }: { state: RootState; serving: Serving; interrupt: (h: unknown) => unknown }) =>
        ({ state: interruptedAll(state, serving), do: Object.values(serving.prompt).map((h) => interrupt(h)) }),
      history: ({ state, succeed }: { state: RootState; succeed: (r: unknown) => unknown }) => [succeed(state.history)]
    },
    on: {
      start: ({ argument: { instructions, workspace, bindings } }: { argument: { instructions: string; workspace: RootState["workspace"]; bindings?: RootState["bindings"] } }) =>
        ({ state: { instructions, workspace: workspace === null ? null : { actor: workspace.actor, key: respelled(undefined, workspace.key) }, bindings: bindings ?? {}, history: [], steers: [] } }),
      ended: {
        // as the loop harness: steering is dropped up to where prompts read it once none is open,
        // and what a compaction did not see is kept after its summary
        prompt: ({ state, key, outcome, serving }: { state: RootState; key: string; outcome: Exit.Exit<Harness.Reply, unknown>; serving: Serving }) =>
          ({ state: endedPrompt(state, outcomeOf(key, outcome), serving) }),
        compact: ({ state, key, outcome, serving }: { state: RootState; key: string; outcome: Exit.Exit<string, unknown>; serving: Serving }) =>
          ({ state: endedCompact(state, outcomeOf(key, outcome), serving) })
      }
    }
  } as never) as never
}
