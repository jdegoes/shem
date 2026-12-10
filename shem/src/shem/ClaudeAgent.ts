/**
 * The `Harness` definition over the Claude Agent SDK: Claude Code as a
 * library, implementing the same definition as `Harness.loop`. Pick it by
 * hosting it; callers do not change.
 *
 *     const harnesses = ShemProvider.host(ClaudeAgent.harness()).pipe(
 *       Layer.provide(ClaudeAgent.run),
 *       Layer.provide(Layer.merge(ClaudeAgent.layer(query, { allowedTools: ["Read"] }), ClaudeAgent.memorySessions)))
 *
 * The SDK runs its own agent loop (its model calls, its built-in tools, its
 * context) in a separate process, so in Shem it is a side effect behind a
 * function: `ClaudeAgent.Run` is one run, a streaming Shem function that
 * yields the run's events and receives steering while it runs. The harness
 * actor requests it, so a run is a request like any other: logged, keyed,
 * interruptible, re-executed by providers that recover at least once.
 *
 * - **Sessions.** The SDK keeps the conversation (a session on disk). Each
 *   harness actor is one conversation; `Sessions` maps it to the SDK's
 *   session id, so the next prompt resumes it: `memorySessions` keeps them
 *   in this process; `storeSessions` keeps them in the provider's `Store`,
 *   so a restored harness resumes its conversation.
 * - **Steering** joins the run at its next event (a message to the running
 *   session, which the SDK reads after the tool calls in flight).
 * - **Interrupt** interrupts the run, which interrupts the SDK's query.
 * - **Structured output** turns the result's Schema into the SDK's
 *   `outputFormat`; `Harness.structured` decodes it as with any harness.
 * - **Compact** sends `/compact` to the session.
 * - **Tools** are the SDK's (configure them with its options: `allowedTools`,
 *   `mcpServers`, ...). Shem functions reach it as MCP tools: serve them with
 *   `Mcp.serve` and list that server in `mcpServers`.
 *
 * The SDK's files are its working directory (`cwd`), not a Shem workspace:
 * the constructor's `workspace` is kept but not used.
 *
 * Shem does not depend on the SDK: `QueryFunction` is the part of its
 * `query` this adapter uses, so the real one is passed in, and tests pass a
 * fake.
 */
import { Cause, Context, Effect, Exit, Layer, Option, Schema, Scope } from "effect"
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
  set: (c: string, s: string) => Effect.sync(() => store.save(`claude.session/${c}`, s))
})))

/** The SDK this process runs: its `query` and the options every run uses. */
export class Sdk extends Context.Service<Sdk, { readonly query: QueryFunction; readonly options: Options }>()("shem/ClaudeAgent/Sdk") {}
/** The options each run sets itself (the harness's instructions, its session, its result Schema):
 *  `layer` refuses them, and drops them when they come untyped (decision 278). */
const RUN_OWNED = ["systemPrompt", "resume", "forkSession", "outputFormat"] as const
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
  return Layer.succeed(Sdk, { query, options: Object.fromEntries(Object.entries((options ?? {}) as Options).filter(([k]) => !(RUN_OWNED as ReadonlyArray<string>).includes(k))) })
}

// ---------------------------------------------------------------- one run, as a function

/** One run of the SDK: a prompt to its result, in a conversation. */
export const Run = defineFn("claude.run", {
  description: "One Claude Agent SDK run: a prompt to its result, continuing a conversation",
  argument: { conversation: Schema.String, system: Schema.String, prompt: Schema.String, result: Schema.optional(Schema.Json) },
  receives: Schema.String,
  yields: Harness.Event,
  result: Harness.Reply,
  error: Harness.Failure
})
type RunArgument = { readonly conversation: string; readonly system: string; readonly prompt: string; readonly result?: Schema.Json }
type RunResult = Harness.Reply

/** The SDK's `outputFormat` for a result Schema given as a representation. */
const outputFormat = (representation: Schema.Json) => {
  const doc = Schema.toJsonSchemaDocument(Harness.fromRepresentation(representation) as Schema.Top as never)
  const schema = Object.keys(doc.definitions).length === 0 ? doc.schema : { ...(doc.schema as object), $defs: doc.definitions }
  return { type: "json_schema", schema }
}
const failureOf = (subtype: string): Harness.Failure =>
  subtype === "error_max_turns" ? "step limit" : subtype === "error_max_budget_usd" ? "budget exceeded" : "model failed"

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
export const run = implementFn(Run)<Sdk | Sessions>((argument) => Ch.fromTransform((upstream: Pull.Pull<string, unknown, unknown>, scope: Scope.Scope) => Effect.gen(function* () {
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
  const input = inbox()
  input.push(a.prompt)
  const q = sdk.query({
    prompt: input.messages(),
    options: { ...sdk.options, systemPrompt: a.system, ...(resume ? { resume } : {}), ...(fork ? { forkSession: true } : {}), ...(a.result === undefined ? {} : { outputFormat: outputFormat(a.result) }) }
  })
  let finished = false
  // Steering: each element the caller sends is a message to the running session.
  // (counting what reached the session: steering that arrives after the run's last event is not taken, and the
  // harness keeps it for the next prompt)
  // (and recorded in the transcript, as the loop harness records the steering it takes)
  const transcript: Array<Model.Entry> = []
  let taken = 0
  yield* Effect.forkIn(Effect.forever(Effect.flatMap(upstream, (text) => Effect.sync(() => { if (input.push(text)) { taken++; transcript.push({ role: "user", text }) } }))).pipe(Effect.ignore), scope)
  // Interrupted before the end: interrupt the query, and let it end.
  yield* Scope.addFinalizer(scope, Effect.suspend(() => finished ? Effect.void : Effect.promise(() => q.interrupt().catch(() => undefined))).pipe(Effect.andThen(Effect.sync(() => input.close()))))

  const messages = q[Symbol.asyncIterator]()
  const names = new Map<string, string>()
  const out: Array<Harness.Event> = []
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
        else if (b.type === "tool_use" && b.id && b.name) { names.set(b.id, b.name); calls.push({ id: b.id, name: b.name, params: b.input }); out.push({ type: "tool", id: b.id, name: b.name, params: b.input }) }
      }
      transcript.push({ role: "assistant", text, calls })
    } else if (m.type === "user" && top) {
      for (const b of content) {
        if (b.type !== "tool_result" || !b.tool_use_id) continue
        const name = names.get(b.tool_use_id) ?? "?"
        transcript.push({ role: "tool", id: b.tool_use_id, name, result: b.content ?? null, failed: b.is_error === true })
        out.push({ type: "result", id: b.tool_use_id, name, failed: b.is_error === true, result: (b.content ?? null) as Schema.Json })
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

  return Effect.gen(function* () {
    while (out.length === 0) {
      if (ended) {
        if (!ended.ok) return yield* Effect.fail(ended.error)
        return yield* Cause.done(ended.result)
      }
      const next = yield* Effect.tryPromise({ try: () => messages.next(), catch: () => "model failed" as const })
      if (next.done) { finished = true; return yield* Effect.fail("model failed" as const) }
      const session = read(next.value)
      if (session !== undefined && !concurrent) yield* sessions.set(a.conversation, session)
    }
    return out.shift()!
  })
}) as never))

// ---------------------------------------------------------------- the harness

// (its steering and compactions kept as the loop harness keeps them: one bookkeeping, internal/bookkeeping.ts)
const RootState = Schema.Struct({
  instructions: Schema.String,
  workspace: Schema.NullOr(idSchema(Workspace)),
  ...bookkeepingFields
})
type RootState = typeof RootState.Type
/** What the harness provides its prompts: its state, and how many prompts are open (this one included). */
type Provided = RootState & { readonly open: number }
// (`sent`: the text the session was given, steering included; `started`: the steering count it took at the start;
// `from`: where in the steering it began (it took `[from, started)` at the start; absent in a state stored before
// pass 88: worked out from `sent`, `fromOf`))
const PromptState = Schema.Struct({ text: Schema.String, seen: Schema.Number, result: Schema.NullOr(Schema.Json), sent: Schema.String, started: Schema.Number, from: Schema.optionalKey(Schema.Number) })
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
  request: { run: (...a: Array<unknown>) => unknown }; send: (to: unknown, value: unknown) => unknown; emit: (e: Harness.Event) => unknown
  succeed: (r: unknown) => unknown; fail: (e: Harness.Failure) => unknown
  calls: { run: unknown }
}
const conversationOf = (self: { actor: string; key: string }) => `${self.actor}/${self.key}`
type Done = { response: Exit.Exit<RunResult, Harness.Failure> }

/** The harness over the SDK. Needs `ClaudeAgent.Run` available. `as`
 *  names the harness definition it implements (default `Harness.Harness`). */
// (the definition is the one `as` gives, or `Harness`, as the loop harness's)
type ClaudeHarness<D extends Harness.HarnessDefinition<any>> = ActorImpl<D, typeof RootState, { readonly run: One<Norm<typeof Run>, false> }, unknown>
export function harness(options?: { readonly as?: Harness.Harness }): ClaudeHarness<Harness.Harness>
// (typed by `HarnessDefinition<N>`, not `as`'s own type, as `Harness.loop`: a lookalike gives no evidence)
export function harness<N extends string>(options: { readonly as: Harness.HarnessDefinition<N> }): ClaudeHarness<Harness.HarnessDefinition<N>>
export function harness(options: { readonly as?: Harness.HarnessDefinition<any> } = {}): unknown {
  const definition: Harness.HarnessDefinition<any> = Harness.harnessDefinitionOf("ClaudeAgent.harness", options.as)
  const uses = { harness: {} as Token<Provided> }
  /** New steering since this prompt last looked: sent to the running session. */
  const steer = (c: Ctx) => {
    const fresh = c.provided.harness.steers.slice(c.state.seen)
    if (fresh.length === 0 || !c.calls.run) return { state: c.state, do: [] as Array<unknown> }
    return { state: { ...c.state, seen: c.provided.harness.steers.length }, do: fresh.map((t) => c.send(c.calls.run, `[steering] ${t}`)) }
  }
  const prompt = method(definition.methods.prompt as never)({
    state: PromptState as never,
    uses,
    calls: { run: one(Run) },
    on: {
      start: (c: Ctx & { argument: { text: string; result?: Schema.Json } }) => {
        // steering some prompt already took is not given again
        const steers = c.provided.harness.steers, from = steeringStart(c.provided.harness)
        const { text: asked, result } = c.argument
        const text = [asked, ...steers.slice(from).map((s) => `[steering] ${s}`)].join("\n\n")
        const run = { conversation: conversationOf(c.self), system: c.provided.harness.instructions, prompt: text, ...(result === undefined ? {} : { result }) }
        return { state: { text: asked, result: result ?? null, seen: steers.length, sent: text, started: steers.length, from }, do: [c.request.run(run)] }
      },
      emitted: {
        run: (c: Ctx & { element: Harness.Event }) => {
          const s = steer(c)
          return { state: s.state, do: [c.emit(c.element), ...s.do] }
        }
      },
      response: {
        run: (c: Ctx & Done) => Exit.isSuccess(c.response)
          // (the transcript records what the session was given; `steered` counts what reached it, so steering
          // that came too late stays for the next prompt)
          ? [c.succeed({ text: c.response.value.text, steps: c.response.value.steps, transcript: [{ role: "user", text: c.state.sent }, ...c.response.value.transcript], ...(c.response.value.data === undefined ? {} : { data: c.response.value.data }), steered: c.state.started + (c.response.value.steered ?? 0), from: fromOf(c.state, c.provided.harness.steers) })]
          : [c.fail(Option.getOrUndefined(Exit.findErrorOption(c.response)) ?? "model failed")]
      }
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
      start: ({ argument: { instructions, workspace } }: { argument: { instructions: string; workspace: RootState["workspace"] } }) =>
        ({ state: { instructions, workspace: workspace === null ? null : { actor: workspace.actor, key: respelled(undefined, workspace.key) }, history: [], steers: [] } }),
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
