/**
 * Harnesses: a general-purpose agent as an actor.
 *
 * `Harness` is one definition (prompt, steer, compact, interrupt, history),
 * with implementations as values, the Effect way: `Harness.loop(...)`
 * runs the agent loop as a Shem actor (this file), and `ClaudeAgent.harness()`
 * runs the Claude Agent SDK behind the same definition; an adapter over any
 * other harness (Pi, Flue) is one more implementation. Pick one by hosting
 * it, and host several side by side under `Harness.named(...)` types.
 *
 * The loop: each `prompt` invocation requests a model step
 * (`Model.Step`), streams its text to the caller, starts every tool call
 * the step returns at once (workspace methods by default, plus Shem
 * functions), and when all have answered takes the next step; it ends when
 * the model answers without tool calls, or, if a result Schema was given,
 * when the model calls `finish` with arguments that decode; it fails when
 * the step budget runs out. Steering (`steer`) is kept by the actor and joins
 * the next step; `interrupt` interrupts open prompts; `compact` summarizes the
 * conversation, which is the actor's state (Shem's memory). Every model and
 * tool call is a request, so the whole loop is logged and replayed.
 *
 * Its children (one per tool) are computed from option values at runtime,
 * which the handler API's static slot types cannot express, so this file is
 * written against the dynamic level (`as never` at the seams); its type
 * (`Loop<Fs>`) is still computed, so its requirements are checked where it runs.
 */
import { Effect, Exit, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import * as Model from "./Model.js"
import { Workspace } from "./Workspace.js"
import { define as defineActor, idSchema } from "./internal/actor.js"
import type { ActorId, NamelessActor } from "./internal/actor.js"
import type { Definition, Fn, Signature, SignatureOf, Token } from "./internal/function.js"
import { isDefinition, refuseUnknownKeys } from "./internal/function.js"
import { isStringArray, refuseNonObject, refuseValue, shown } from "./internal/options.js"
import { implement as implementActor, method } from "./internal/implement.js"
import type { ActorImpl } from "./internal/implement.js"
import type { Client, ClientRequirements } from "./internal/launch.js"
import { fingerprint } from "./internal/launch.js"
import { declaringSpend, type SpendReader } from "./internal/inspect.js"
import { many, one } from "./internal/node.js"
import type { Many, Norm, One } from "./internal/node.js"
import type { AnyTool, KnownAtRuntime, MethodsMissing, MethodTool, NamedTwice, StreamingTool } from "./internal/tools.js"
import { respelled } from "./internal/actor.js"
import { checkTools, isMethodTool, mayBeLeftOut, takesNothingOf, wrapsValue } from "./internal/tools.js"

/** What a prompt streams to its caller. */
export const Event = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("tool"), id: Schema.String, name: Schema.String, params: Schema.Unknown }),
  // what the tool answered, as the model sees it (encoded by the tool's Schemas)
  Schema.Struct({ type: Schema.Literal("result"), id: Schema.String, name: Schema.String, failed: Schema.Boolean, result: Schema.Json })
])
export type Event = typeof Event.Type
/** How a prompt ends: the final text, the steps it took, what it added to the
 *  conversation, and the structured result if one was asked for (encoded). */
export const Reply = Schema.Struct({
  text: Schema.String,
  steps: Schema.Number,
  transcript: Schema.Array(Model.Entry),
  data: Schema.optional(Schema.Unknown),
  /** how far into the harness's steering the prompt read (the harness's bookkeeping) */
  steered: Schema.optionalKey(Schema.Number),
  /** where in the harness's steering the prompt began reading (the harness's bookkeeping: it took
   *  `[from, steered)`; absent, from the start) */
  from: Schema.optionalKey(Schema.Number)
})
export type Reply = typeof Reply.Type
/** How a prompt fails: the model failed, the step limit was reached, or a
 *  spending budget ran out. */
export const Failure = Schema.Literals(["model failed", "step limit", "budget exceeded"])
export type Failure = typeof Failure.Type

const harnessSpec = {
  description: "A general-purpose agent harness",
  make: {
    instructions: Schema.String,
    workspace: Schema.NullOr(idSchema(Workspace)),
    /** The actors this instance's unbound method tools call, by tool name. */
    bindings: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ actor: Schema.String, key: Schema.String })))
  },
  methods: {
    prompt: {
      description: "Run one exchange to completion; optionally ask for a structured result",
      argument: { text: Schema.String, result: Schema.optional(Schema.Json) }, // a SchemaRepresentation
      emits: Event, result: Reply, error: Failure
    },
    steer: { description: "Add guidance; it joins the next model step", argument: { text: Schema.String } },
    compact: { description: "Summarize the conversation", result: Schema.String, error: Schema.Literal("model failed") },
    interrupt: { description: "Stop the exchanges in flight" },
    history: { description: "The conversation so far", result: Schema.Array(Model.Entry) }
  }
} as const
/** A general-purpose agent harness. */
export const Harness = defineActor("harness", harnessSpec)
export type Harness = typeof Harness
/**
 * The harness definition under another actor type's name, for hosting
 * several harnesses side by side (each with its own model, tools and
 * implementation, as functions are provided per hosted type):
 *
 *     const Reviewer = Harness.named("reviewer")
 *     ShemProvider.host(Harness.loop({ as: Reviewer, tools: [Lint] }))
 *       .pipe(Layer.provide(Layer.merge(reviewModel, lint)))
 *     const r = yield* Actor.create(Reviewer)({ instructions, workspace: null })
 */
const namedDefinition = <const N extends string>(name: N) => defineActor(name, harnessSpec)
// (a harness named "" is no definition, as `Actor.define("")`: its requests would be routed as function requests)
export function named(name: ""): NamelessActor
export function named<const N extends string>(name: N): ReturnType<typeof namedDefinition<N>>
export function named(name: string): ReturnType<typeof namedDefinition<string>> | NamelessActor { return namedDefinition(name) }
/** A harness definition: `Harness`, or one made by `named`. */
export type HarnessDefinition<N extends string = string> = ReturnType<typeof namedDefinition<N>>
/** The definition a harness implementation implements: `as`, refused unless it is a harness definition (`named`'s,
 *  under any name): a lookalike with another method, or a narrower part, would be typed as implemented and is not. */
// (the types read `as` as `HarnessDefinition<N>`, its name only, so a lookalike gives no evidence of its own)
export const harnessDefinitionOf = (where: string, as: HarnessDefinition<any> | undefined): HarnessDefinition<any> => {
  if (as === undefined || as === Harness) return Harness
  if (fingerprint(as as never) !== fingerprint(Harness as never)) throw new Error(`${where}: ${as.name} is not a harness definition (make one with Harness.named)`)
  return as
}

/** The representation of a Schema, as `prompt`'s `result` takes it; and
 *  back (with Effect's built-in checks, such as `Int`). */
export { fromRepresentation, representation } from "./internal/representation.js"
import { fromRepresentation, jsonRepresentation, representation } from "./internal/representation.js"
import { checkJson, fromJson, jsonCodec, toJson } from "./internal/json.js"

/**
 * Ask a harness for structured output: runs one prompt whose result must
 * decode with `schema`, and returns the decoded value with the reply.
 *
 *     const report = yield* Harness.structured(h, Report)("Review contract.md")
 */
// (the client named only by its harness name: a lookalike whose `prompt` takes less than any text is no harness's,
// decision 273)
// (its values cross JSON, the model's finish params decoded through it: a Schema whose values cannot cross it exactly
// is refused when applied, as every definition's part is, `checkJson`; adversarial pass 94)
export const structured = <A, I, N extends string = "harness">(client: Client<HarnessDefinition<N>>, schema: Schema.Codec<A, I>) =>
  (checkJson("Harness.structured: the schema", schema), (text: string): Effect.Effect<{ readonly data: A; readonly reply: Reply }, Failure | Schema.SchemaError, ClientRequirements<HarnessDefinition<N>>> =>
    Effect.gen(function* () {
      // (the Schema of its JSON as Shem writes it, `jsonRepresentation`: what the model is shown and its finish params
      // are checked against is what `jsonCodec(schema)` reads back, `{"$undefined":true}` included; one taking
      // nothing as itself, so the finish tool takes nothing; adversarial pass 100)
      const result = takesNothingOf(schema) ? representation(schema) : jsonRepresentation(schema)
      const reply = (yield* Ch.runDrain((client as unknown as Client<Harness>).prompt({ text, result }))) as Reply
      // `data` is the result encoded (JSON, as the model gave it): decoded through the Schema's JSON form
      const data = yield* Schema.decodeUnknownEffect(jsonCodec(schema) as unknown as Schema.Codec<A, unknown>)(reply.data)
      return { data, reply }
    }) as Effect.Effect<{ readonly data: A; readonly reply: Reply }, Failure | Schema.SchemaError, ClientRequirements<HarnessDefinition<N>>>)

// (a harness root's steering and compaction bookkeeping, shared with `ClaudeAgent.harness`: internal/bookkeeping.ts)
import { interruptedAll, bookkeepingFields, endedCompact, endedPrompt, outcomeOf, steered, steeringStart, summarized } from "./internal/bookkeeping.js"
import type { Serving } from "./internal/bookkeeping.js"

const RootState = Schema.Struct({
  instructions: Schema.String,
  workspace: Schema.NullOr(idSchema(Workspace)),
  bindings: Schema.Record(Schema.String, Schema.Struct({ actor: Schema.String, key: Schema.String })),
  ...bookkeepingFields
})
type RootState = typeof RootState.Type
/** What the harness provides its prompts: its state, and how many prompts are open (this one included). */
type Provided = RootState & { readonly open: number }
const PromptState = Schema.Struct({
  entries: Schema.Array(Model.Entry),
  seen: Schema.Number,
  /** where it began reading steering (it took `[from, seen)`; absent in a state stored before pass 88: worked out
   *  from the steering entries it took, `fromOf`) */
  from: Schema.optionalKey(Schema.Number),
  steps: Schema.Number,
  result: Schema.NullOr(Schema.Json),
  /** the tool calls of the last step, in order, and those still running */
  batch: Schema.Array(Model.ToolCall),
  waiting: Schema.Array(Schema.String),
  answers: Schema.Array(Model.Entry),
  /** where each answer's call is in the batch (ids are the model's, and may repeat) */
  at: Schema.Array(Schema.Number),
  /** context files read from the workspace, added to the system prompt */
  context: Schema.Array(Schema.Struct({ file: Schema.String, text: Schema.String }))
})
type PromptState = typeof PromptState.Type

/** Options of the loop harness. */
export interface LoopOptions<Ts extends ReadonlyArray<AnyTool>, D extends HarnessDefinition<any> = Harness> {
  /** The harness definition it implements (default `Harness`; `Harness.named(...)` for another). */
  readonly as?: D
  /** Tools besides the workspace's methods: Shem functions, and actors'
   *  methods (`Actor.tool(Approver.methods.approve, { to })`, or unbound, for
   *  each instance's `bindings`). A call to a method tool is a request to
   *  that actor, which may take as long as it likes (a human approval).
   *  Names are unique (the types check). */
  // (as given, so a helper forwarding its list builds: a streaming tool is refused in the result, decision 251)
  readonly tools?: Ts
  /** The workspace's methods as tools (default: all); exclude some, or none. */
  readonly workspaceTools?: boolean | { readonly exclude: ReadonlyArray<keyof typeof Workspace.methods> }
  /** Files read from the workspace before the first step and added to the
   *  system prompt when present (default: `["AGENTS.md"]`). */
  readonly contextFiles?: ReadonlyArray<string>
  /** Skills: listed in the system prompt by name and description; the model
   *  reads a skill's file from the workspace when it needs it (progressive
   *  disclosure, as Flue's skills). */
  readonly skills?: ReadonlyArray<Skill>
  /** The most model steps one prompt may take (default 16). */
  readonly maxSteps?: number
}
/** A skill: what it is for, and where its instructions live in the workspace. */
export interface Skill { readonly name: string; readonly description: string; readonly path: string }

/**
 * `loop`'s options, checked when given: a key it does not read (a misspelled one in a variable, adversarial pass
 * 102), and a value of another type, which was read as something else (a string of context files letter by letter, a
 * `workspaceTools` of `"yes"` as every tool, an `exclude` naming no workspace method as nothing excluded) or died
 * later with a TypeError naming no option (adversarial pass 109). null reads as not given, as undefined does.
 */
// (exported, internal: `ClaudeAgent.harness` takes the same options and checks them alike, under its own name)
export const checkLoop = (options: unknown, where = "Harness.loop"): void => {
  refuseNonObject(where, options)
  refuseUnknownKeys(where, options, ["tools", "workspaceTools", "contextFiles", "skills", "maxSteps", "as"])
  const o = (options ?? {}) as Record<string, unknown>
  const given = (k: string) => o[k] !== undefined && o[k] !== null
  // (each a function's definition or a method tool: a creation, `Actor.create(D)`, is a function definition that is itself
  // callable, a function value, which the types take as a tool and the harness runs; refused here as "an array",
  // adversarial pass 122)
  if (given("tools")) refuseValue(where, "tools", o.tools, (v) => Array.isArray(v) && v.every((t) => isDefinition(t) || isMethodTool(t)), "a list of tools (function definitions, Actor.tool's)")
  if (given("contextFiles")) refuseValue(where, "contextFiles", o.contextFiles, isStringArray, "a list of file paths")
  if (given("skills")) refuseValue(where, "skills", o.skills, (v) => Array.isArray(v) && v.every((k) =>
    k !== null && typeof k === "object" && ["name", "description", "path"].every((f) => typeof (k as Record<string, unknown>)[f] === "string")), "a list of skills ({ name, description, path }, each a string)")
  if (given("as")) refuseValue(where, "as", o.as, (v) => v !== null && typeof v === "object" && (v as { kind?: unknown }).kind === "actor", "a harness definition (Harness.named's)")
  const ws = o.workspaceTools
  if (!given("workspaceTools") || typeof ws === "boolean") return
  if (typeof ws !== "object" || Array.isArray(ws)) throw new Error(`${where}: workspaceTools ${shown(ws)} is not true, false or { exclude: [...] }`)
  refuseUnknownKeys(`${where}: workspaceTools`, ws, ["exclude"])
  const exclude = (ws as { exclude?: unknown }).exclude
  const names = Object.values(Workspace.methods as Record<string, { readonly name: string }>).map((m) => m.name)
  if (!Array.isArray(exclude)) throw new Error(`${where}: workspaceTools' exclude ${shown(exclude)} is not a list of the workspace's methods (${names.join(", ")})`)
  const unknown = exclude.filter((x) => typeof x !== "string" || !names.includes(x))
  if (unknown.length > 0) throw new Error(`${where}: workspaceTools' exclude names ${unknown.map(shown).join(", ")}, not a method of the workspace (${names.join(", ")})`)
}

/** A tool typed `any` (a list of `Fn.AnyTool`) stands for a function known only at runtime, as an MCP
 *  tool does (an `any` request would absorb every other requirement, the model's included). */
// (`unknown extends Sg` holds of any alone, and decides on a helper's generic signature, which `0 extends 1 & Sg` does not)
type KnownTool<T> = unknown extends T ? Fn<Signature> : T extends Definition<infer Sg> ? (unknown extends Sg ? Fn<Signature> : T) : T
/** A method tool typed by `any` (a list of `Fn.AnyTool`): it says nothing of its actor, so no slot. */
// (or known only at runtime, as `Fn.MethodTool`'s `Signature`: a kindless request would read as a function's)
type AnySig<T> = T extends MethodTool<infer Sg, any, any> ? KnownAtRuntime<Sg> : false
/** The loop harness's requests, as a type, so its requirements (the model and its
 *  function tools) are computed like any actor's. */
type FunctionTools<Ts extends ReadonlyArray<AnyTool>> = Exclude<Ts[number], MethodTool<any, any, any>>
// (a union of lists, `c ? [Lint] : []`, read list by list: its slots a union of records, read per member, decision 251)
type LoopSlots<Ts extends ReadonlyArray<AnyTool>> = Ts extends unknown ? { readonly model: One<Norm<typeof Model.Step>, false> } & ToolSlotsOf<Ts> : never
/** A harness's requests to its tools, as a type (internal: `ClaudeAgent.harness` makes the same requests, so its
 *  requirements are the loop's less the model). */
export type ToolSlots<Ts extends ReadonlyArray<AnyTool>> = Ts extends unknown ? ToolSlotsOf<Ts> : never
type ToolSlotsOf<Ts extends ReadonlyArray<AnyTool>> =
  // (keyed by place in the list, not by name: a generic helper's names are not known, and keys must reduce;
  // a list whose length is not known, an array or a spread, has its function tools under one key)
  // (by part: a tool typed as a union of a function and a method tool has both slots)
  { readonly [K in keyof Ts & `${number}` as [Exclude<Ts[K], MethodTool<any, any, any>>] extends [never] ? never : `fn:${K}`]: Many<Norm<KnownTool<Exclude<Ts[K], MethodTool<any, any, any>>>>> } &
  (number extends Ts["length"] ? { readonly "fn:*": Many<Norm<KnownTool<FunctionTools<Ts>>>> } : {}) &
  // method tools, as requests to their actors' methods (so the actor types it calls are known: Cloudflare's host)
  // (keyed by place too: a tool named by a helper's generic name keys nothing that reduces otherwise)
  { readonly [K in keyof Ts & `${number}` as [Extract<Ts[K], MethodTool<any, any, any>>] extends [never] ? never : AnySig<Extract<Ts[K], MethodTool<any, any, any>>> extends false ? `tool:${K}` : never]: Many<Norm<Extract<Ts[K], MethodTool<any, any, any>>["method"]>> } &
  (number extends Ts["length"] ? { readonly [T in Extract<Ts[number], MethodTool<any, any, any>> as AnySig<T> extends false ? "tool:*" : never]: Many<Norm<T["method"]>> } : {})
export type Loop<Ts extends ReadonlyArray<AnyTool>, D extends HarnessDefinition<any> = Harness> = ActorImpl<D, typeof RootState, LoopSlots<Ts>, unknown>
  // its tools' checks, as requirements no Layer provides: a name used twice, a bound tool whose id's definition lacks its method
  & { readonly "~shem/requirements"?: ToolChecks<Ts> }
/** A harness's tools' checks, as requirements no Layer provides (internal: shared with `ClaudeAgent.harness`). */
export type ToolChecks<Ts extends ReadonlyArray<AnyTool>> = NamedTwice<Ts> | MethodsMissing<Ts> | StreamingTool<Ts>

/** A tool as the model sees it: its parameters' JSON as Shem reads it (`jsonRepresentation`), as a representation. */
// (an argument whose JSON is not an object goes as `{ value }`: models want an object root, as MCP servers do)
// (the JSON Schema a model is given then describes what the argument's JSON is, `{"$undefined":true}` where an
// undefined is so written, not Effect's own JSON of its type; one taking nothing stays itself: no parameters)
// (`json`: the argument is a Schema of JSON already, a result's rebuilt from its `jsonRepresentation`, whose own
// representation is its JSON: written again through Shem's JSON, its exact forms would be built anew)
const spec = (name: string, description: string, argument: Schema.Top, json = false): Model.ToolSpec => {
  // (its `value` optional where the argument may be left out, as the types let a call leave it out: decision 255)
  const params = wrapsValue(argument) ? Schema.Struct({ value: mayBeLeftOut(argument) ? Schema.optionalKey(argument) : argument }) : argument
  return { name, description, parameters: takesNothingOf(argument) || json ? representation(params) : jsonRepresentation(params) }
}
/** A call's params as the argument's JSON (unwrapped from `{ value }` where the spec wrapped it). */
const paramsOf = (argument: Schema.Top, params: unknown): unknown => wrapsValue(argument) ? (params as { value?: unknown } | null)?.value ?? null : params
/** A tool call's params as its argument's JSON, or `LEFT_OUT` where its `value` is missing and the argument may be left out. */
const LEFT_OUT: unique symbol = Symbol("left out")
const toolParamsOf = (argument: Schema.Top, params: unknown): unknown => {
  if (!wrapsValue(argument)) return params
  const p = params as { value?: unknown } | null
  return p !== null && typeof p === "object" && Object.hasOwn(p, "value") ? p.value ?? null : mayBeLeftOut(argument) ? LEFT_OUT : null
}
const FINISH = "finish"
/** How steering appears to the model. */
const STEERING = "[steering] "
/** Where a prompt began reading steering: its `from`, or, in a state stored before pass 88 (none), worked out from
 *  what it took: `seen` less the steering entries its steps added (after its own text). A prompt that started while
 *  others ran began past the steering given so far, not at 0 (read as 0, its reply marked steering it never had). */
const fromOf = (s: { readonly from?: number; readonly seen: number; readonly entries: ReadonlyArray<Model.Entry> }): number =>
  s.from ?? Math.max(0, s.seen - s.entries.slice(1).filter((e) => e.role === "user" && e.text.startsWith(STEERING)).length)
/** The system prompt: the instructions, each context file, the skills. */
// (exported, internal: `ClaudeAgent.harness`'s system prompt is built alike)
export const systemOf = (instructions: string, context: ReadonlyArray<{ readonly file: string; readonly text: string }>, skills: ReadonlyArray<Skill>): string =>
  [instructions, ...context.map((c) => `\n\n# ${c.file}\n\n${c.text}`),
    ...(skills.length === 0 ? [] : ["\n\n# Skills\n\nRead a skill's file before using it.\n", ...skills.map((k) => `\n- ${k.name}: ${k.description} (${k.path})`)])].join("")

// ---------------------------------------------------------------- a harness's tools (internal, shared with ClaudeAgent.harness)

/** Where a tool's call goes: the workspace, a function (null), an actor, or the instance's binding; its slot, and
 *  the Schemas that encode what it answers. Internal. */
export interface ToolRoute {
  readonly slot: string
  readonly to: "workspace" | "bound" | { readonly actor: string; readonly key: string } | null
  readonly schemas: Definition<Signature>["schemas"]
  readonly owner?: string
}
/** A harness's tools as `loop`'s options configure them, checked as `loop` checks them (under `where`'s name).
 *  Internal: `ClaudeAgent.harness` takes the same options, so a configuration means the same to both. */
export interface HarnessTools {
  readonly definition: HarnessDefinition<any>
  readonly maxSteps: number
  readonly contextFiles: ReadonlyArray<string>
  readonly skills: ReadonlyArray<Skill>
  readonly tools: ReadonlyMap<string, ToolRoute>
  /** the workspace's methods as tools (offered only when the harness has a workspace), and the others */
  readonly wsSpecs: ReadonlyArray<Model.ToolSpec>
  readonly otherSpecs: ReadonlyArray<Model.ToolSpec>
  /** the slots of the tool calls and of the context reads (`readCtx`) */
  readonly calls: Readonly<Record<string, unknown>>
  readonly readCtx: string
}
export const harnessTools = (where: string, options: LoopOptions<ReadonlyArray<AnyTool>, HarnessDefinition<any>>): HarnessTools => {
  // (a key it does not read, a misspelled one in a variable, is refused, not ignored: adversarial pass 102)
  checkLoop(options, where)
  const definition: HarnessDefinition<any> = harnessDefinitionOf(where, options.as ?? undefined)
  const maxSteps = options.maxSteps ?? 16
  // a step limit is a whole count of at least one (NaN set none; decision 280)
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error(`${where}: maxSteps ${maxSteps} is not a step limit`)
  const excluded = new Set<string>(typeof options.workspaceTools === "object" && options.workspaceTools !== null ? options.workspaceTools.exclude as ReadonlyArray<string> : [])
  const wsMethods = options.workspaceTools === false ? [] :
    Object.values(Workspace.methods as Record<string, Definition<Signature>>).filter((m) => !excluded.has(m.name))
  const given = (options.tools ?? []) as ReadonlyArray<AnyTool>
  const fns = given.filter((t) => !isMethodTool(t)) as ReadonlyArray<Definition<Signature>>
  const actorTools = given.filter(isMethodTool)
  // a tool call is one value, and a method names its actor (checked as Fn.toolkit checks them)
  checkTools(where, given)
  const contextFiles = options.contextFiles ?? ["AGENTS.md"]
  const skills = options.skills ?? []
  // a tool name means one tool: a function or actor tool named like a workspace method (an MCP
  // server's "read", say) or like another tool is refused here, not discovered as a hung prompt
  // (and none takes `finish`, the harness's own tool for a structured result)
  const names = [FINISH, ...wsMethods.map((m) => m.name), ...fns.map((f) => f.name), ...actorTools.map((t) => t.name)]
  const twice = names.filter((n, i) => names.indexOf(n) !== i)
  if (twice.length > 0) throw new Error(`${where}: tool name${twice.length > 1 ? "s" : ""} ${[...new Set(twice)].map((n) => `"${n}"`).join(", ")} used twice; exclude the workspace's (workspaceTools: { exclude: [...] }) or rename the tool`)
  // each tool's Schemas encode what it answers into the transcript (JSON, as the model sees it)
  // where a tool's call goes: the workspace, a function (null), an actor, or this instance's binding
  const tools = new Map<string, ToolRoute>([
    ...wsMethods.map((m) => [m.name, { slot: `ws:${m.name}`, to: "workspace" as const, schemas: m.schemas }] as const),
    ...fns.map((f) => [f.name, { slot: `fn:${f.name}`, to: null, schemas: f.schemas }] as const),
    ...actorTools.map((t) => [t.name, { slot: `actor:${t.name}`, to: t.to ?? ("bound" as const), schemas: t.method.schemas, owner: t.method.owner }] as const)
  ])
  const wsSpecs = wsMethods.map((d) => spec(d.name, d.description ?? d.name, d.schemas.argument))
  const otherSpecs = [...fns.map((d) => spec(d.name, d.description ?? d.name, d.schemas.argument)),
    ...actorTools.map((t) => spec(t.name, t.method.description ?? t.name, t.method.schemas.argument))]
  const calls: Record<string, unknown> = {}
  for (const m of wsMethods) calls[`ws:${m.name}`] = many(m as never)
  for (const f of fns) calls[`fn:${f.name}`] = many(f as never)
  for (const t of actorTools) calls[`actor:${t.name}`] = many(t.method as never)
  // reading context files uses the workspace's read method
  const readCtx = !wsMethods.some((m) => m.name === "read") && contextFiles.length > 0 ? "ctx:read" : "ws:read"
  if (readCtx === "ctx:read") calls["ctx:read"] = many(Workspace.methods.read as never)
  return { definition, maxSteps, contextFiles, skills, tools, wsSpecs, otherSpecs, calls, readCtx }
}

/** What a harness does with a model's tool call: request it (on `slot`, of `to` where it goes to an actor), or answer
 *  the model at once that it failed (`decoded`: its params were valid, so the loop shows the call). Internal. */
export type Routed =
  | { readonly ok: true; readonly slot: string; readonly params: unknown; readonly to: { readonly actor: string; readonly key: string } | null }
  | { readonly ok: false; readonly decoded: boolean; readonly result: string }
/** Where a tool call goes, as `loop` routes it: an unknown tool (a workspace method without a workspace), params that
 *  do not decode, a method tool this instance did not bind or bound to another type's actor answer failed. Internal. */
export const routeCall = (tools: ReadonlyMap<string, ToolRoute>, call: { readonly name: string; readonly params?: unknown },
  harness: { readonly workspace: { readonly actor: string; readonly key: string } | null; readonly bindings?: Readonly<Record<string, { readonly actor: string; readonly key: string }>> | undefined }): Routed => {
  const found = tools.get(call.name)
  const tool = found?.to === "workspace" && harness.workspace === null ? undefined : found
  if (!tool) return { ok: false, decoded: false, result: `unknown tool ${call.name}` }
  // the model's params are JSON: decoded by the tool's Schema, or the model hears what was wrong
  let params: unknown
  const none = takesNothingOf(tool.schemas.argument)   // models send {} for no arguments
  // (and written back through it, as the call's argument is when the turn commits: params that decode to a value its
  // JSON cannot carry exactly, decision 281's round-trip refusal, are the model's mistake too, not a crash of the
  // turn that ended the prompt; adversarial pass 101)
  try {
    const raw = none ? LEFT_OUT : toolParamsOf(tool.schemas.argument, call.params ?? null)
    params = raw === LEFT_OUT ? undefined : fromJson(tool.schemas.argument, raw)
    if (raw !== LEFT_OUT) toJson(tool.schemas.argument, params)
  } catch (e) { return { ok: false, decoded: false, result: `invalid arguments for ${call.name}: ${String(e)}` } }
  // (its own entry only: a tool named `toString` is not bound by Object's)
  const bindings = harness.bindings ?? {}
  const bound = tool.to === "bound" && Object.hasOwn(bindings, call.name) ? bindings[call.name] : undefined
  // a binding is constructor data (it may come over HTTP): its key is respelled canonically
  const to = tool.to === "workspace" ? harness.workspace : tool.to === "bound" ? (bound ? { actor: bound.actor, key: respelled(undefined, bound.key) } : null) : tool.to
  // a method tool this instance did not bind: the model hears so
  if (tool.to === "bound" && to === null) return { ok: false, decoded: true, result: `the tool ${call.name} is not bound for this harness (its constructor's bindings)` }
  // a binding names an actor of the tool's method's type: another type's same-named method is not the tool (decision 254)
  if (tool.to === "bound" && to !== null && tool.owner !== undefined && to.actor !== tool.owner) return { ok: false, decoded: true, result: `the tool ${call.name} is bound to an actor of type ${to.actor}, not ${tool.owner} (its constructor's bindings)` }
  return { ok: true, slot: tool.slot, params, to }
}
/** What a tool call answered, as the model sees it: encoded by the tool's Schemas ("interrupted" for an
 *  interruption). Internal. */
export const answerOf = (tools: ReadonlyMap<string, ToolRoute>, name: string, response: Exit.Exit<unknown, unknown>): { readonly result: Schema.Json; readonly failed: boolean } => {
  const sc = tools.get(name)!.schemas
  const error = Exit.findErrorOption(response)
  const result = Exit.isSuccess(response) ? toJson(sc.result, response.value) ?? null : Option.isSome(error) ? toJson(sc.error, error.value) : "interrupted"
  return { result: result as Schema.Json, failed: !Exit.isSuccess(response) }
}

/** A loop harness's spend as `inspect` reads it from its snapshot (ticket 513): each prompt it serves, by its handle,
 *  and the model steps its state has counted (`steps`, which `maxSteps` bounds), against `maxSteps`. A prompt still
 *  reading its context files has taken none. Internal. */
export const spendOf = (maxSteps: number): SpendReader => (node, incoming) => ({
  unit: "steps",
  limit: maxSteps,
  prompts: Object.entries(incoming).filter(([, i]) => i.path[0] === "prompt").map(([handle, i]) => {
    const kids = node.children !== null && typeof node.children === "object" && Object.hasOwn(node.children, "prompt") ? node.children["prompt"]! : {}
    const child = Object.hasOwn(kids, i.path[1] ?? "") ? kids[i.path[1]!] : undefined
    const steps = (child?.state as { steps?: unknown } | undefined)?.steps
    return { handle, steps: typeof steps === "number" ? steps : 0 }
  })
})

/** The loop harness: the agent loop as a Shem actor. It requires `Model.Step`
 *  and its function tools available; workspace methods go to the workspace
 *  named in the constructor. */
// (the definition is the one `as` gives, or `Harness`: a type argument naming another, without `as`, would
// claim a definition the implementation does not have)
export function loop<const Ts extends ReadonlyArray<AnyTool> = []>(options?: LoopOptions<Ts, Harness> & { readonly as?: Harness }): Loop<Ts, Harness>
// (typed by `HarnessDefinition<N>`, not `as`'s own type: a lookalike, with another method or a narrower part, fits
// the bound structurally, and would be typed, and give evidence, as implemented)
export function loop<const Ts extends ReadonlyArray<AnyTool> = [], N extends string = string>(options: LoopOptions<Ts, HarnessDefinition<N>> & { readonly as: HarnessDefinition<N> }): Loop<Ts, HarnessDefinition<N>>   // N from `as`
export function loop(options: LoopOptions<ReadonlyArray<AnyTool>, HarnessDefinition<any>> = {}): unknown {
  // (a key it does not read, a misspelled one in a variable, is refused, not ignored: adversarial pass 102)
  const { definition, maxSteps, contextFiles, skills, tools, wsSpecs, otherSpecs, calls: toolCalls, readCtx } = harnessTools("Harness.loop", options)
  const calls: Record<string, unknown> = { model: one(Model.Step), ...toolCalls }

  type Ctx = { state: PromptState; provided: { harness: Provided }; request: Record<string, (...a: Array<unknown>) => unknown>; emit: (e: Event) => unknown; succeed: (r: Reply) => unknown; fail: (e: Failure) => unknown }
  /** The tools of a step: workspace methods only if there is a workspace; `finish` if a result is asked for. */
  const stepSpecs = (s: PromptState, workspace: RootState["workspace"]) => {
    const specs = workspace === null ? otherSpecs : [...wsSpecs, ...otherSpecs]
    return s.result === null ? specs : [...specs, spec(FINISH, "Call when done, with the final result", fromRepresentation(s.result), true)]
  }
  /** The next model step, taking any new steering; or the budget's end. */
  const nextStep = (s: PromptState, c: Ctx, extra: ReadonlyArray<Model.Entry> = []) => {
    if (s.steps >= maxSteps) return { state: s, do: [c.fail("step limit")] }
    const steering = c.provided.harness.steers.slice(s.seen).map((text): Model.Entry => ({ role: "user", text: `${STEERING}${text}` }))
    const state: PromptState = { ...s, entries: [...s.entries, ...extra, ...steering], seen: c.provided.harness.steers.length, steps: s.steps + 1, batch: [], waiting: [], answers: [], at: [] }
    return { state, do: [c.request["model"]!({ system: systemOf(c.provided.harness.instructions, state.context, skills), messages: [...c.provided.harness.history, ...state.entries], tools: stepSpecs(state, c.provided.harness.workspace) })] }
  }
  const failed = (call: Model.ToolCall, result: unknown): Model.Entry => ({ role: "tool", id: call.id, name: call.name, result, failed: true })
  /** All tool answers are in: add them in call order, then take the next step. */
  const settle = (s: PromptState, c: Ctx) => {
    const ordered = s.batch.map((_, i) => s.answers[s.at.indexOf(i)]!).filter(Boolean)
    return nextStep({ ...s, entries: [...s.entries, ...ordered] }, c)
  }

  const onModel = (c: Ctx & { response: Exit.Exit<{ text: string; calls: ReadonlyArray<Model.ToolCall> }, string> }) => {
    if (!Exit.isSuccess(c.response)) return [c.fail(Option.getOrUndefined(Exit.findErrorOption(c.response)) === "budget exceeded" ? "budget exceeded" : "model failed")]
    const r = c.response.value
    const s: PromptState = { ...c.state, entries: [...c.state.entries, { role: "assistant", text: r.text, calls: [...r.calls] }] }
    const finish = s.result === null ? undefined : r.calls.find((x) => x.name === FINISH)
    if (finish) {
      // the model's params are JSON: read through the result Schema's JSON form (a Date comes as its ISO text)
      let mismatch: string | undefined
      // (a result taking nothing: its finish tool takes the empty object, and the result is null, JSON's nothing)
      const resultSchema = fromRepresentation(s.result!) as Schema.Top, data = takesNothingOf(resultSchema) ? null : paramsOf(resultSchema, finish.params)
      try { fromJson(resultSchema, data) } catch (e) { mismatch = String(e) }
      // every call of the step is answered before the history goes on (a model API refuses a call left without
      // its result): the step's other calls are not run, beside a finish
      const others = r.calls.filter((x) => x !== finish).map((x) => failed(x, `not run: the step called ${FINISH}`))
      if (mismatch === undefined) {
        const entries = [...s.entries, { role: "tool", id: finish.id, name: FINISH, result: data as Schema.Json, failed: false } as Model.Entry, ...others]
        return { state: { ...s, entries }, do: [c.succeed({ text: r.text, steps: s.steps, transcript: entries, data, steered: s.seen, from: fromOf(s) })] }
      }
      return nextStep(s, c, [failed(finish, `the result does not match its Schema: ${mismatch}`), ...others])
    }
    if (r.calls.length === 0) {
      if (s.result === null) return { state: s, do: [c.succeed({ text: r.text, steps: s.steps, transcript: s.entries, steered: s.seen, from: fromOf(s) })] }
      return nextStep(s, c, [{ role: "user", text: `Call the ${FINISH} tool with the result.` }])
    }
    // Start every tool call at once; unknown tools answer at once.
    const out: Array<unknown> = []
    const answers: Array<Model.Entry> = []
    const at: Array<number> = []
    const waiting: Array<string> = []
    const answer = (i: number, entry: Model.Entry) => { answers.push(entry); at.push(i) }
    // each call keyed by its place in the batch, `tool:<n>` (the ids are the model's: they may repeat,
    // and must not land among the context reads' `ctx:` keys)
    for (const [i, call] of r.calls.entries()) {
      // (routed as `routeCall` routes it, `ClaudeAgent.harness` too: an unknown tool or invalid params answer
      // before the call is shown; a missing or wrong binding after)
      const routed = routeCall(tools, call, c.provided.harness)
      if (!routed.ok && !routed.decoded) { answer(i, failed(call, routed.result)); continue }
      out.push(c.emit({ type: "tool", id: call.id, name: call.name, params: call.params }))
      if (!routed.ok) { answer(i, failed(call, routed.result)); continue }
      out.push(routed.to ? c.request[routed.slot]!(routed.params, routed.to, { key: `tool:${i}` }) : c.request[routed.slot]!(routed.params, { key: `tool:${i}` }))
      waiting.push(`tool:${i}`)
    }
    const next: PromptState = { ...s, batch: [...r.calls], waiting, answers, at }
    return waiting.length === 0 ? settle(next, c) : { state: next, do: out }
  }
  const onTool = (c: Ctx & { key: string; response: Exit.Exit<unknown, unknown> }) => {
    if (!c.key.startsWith("tool:")) return onContext(c)
    const i = Number(c.key.slice("tool:".length))
    const call = c.state.batch[i]
    if (!call || !c.state.waiting.includes(c.key)) return undefined
    const { result, failed: no } = answerOf(tools, call.name, c.response)
    const answer: Model.Entry = { role: "tool", id: call.id, name: call.name, result, failed: no }
    const s: PromptState = { ...c.state, waiting: c.state.waiting.filter((k) => k !== c.key), answers: [...c.state.answers, answer], at: [...c.state.at, i] }
    const event = c.emit({ type: "result", id: call.id, name: call.name, failed: no, result })
    if (s.waiting.length > 0) return { state: s, do: [event] }
    const next = settle(s, c)
    return { state: next.state, do: [event, ...next.do] }
  }
  /** A context file answered (or is missing): when all have, take the first step. */
  const onContext = (c: Ctx & { key: string; response: Exit.Exit<unknown, unknown> }) => {
    if (!c.state.waiting.includes(c.key)) return undefined
    const file = c.key.slice("ctx:".length)
    // (in the order `contextFiles` lists them, whichever read answers first: one system prompt per harness)
    const at = (f: string) => contextFiles.indexOf(f)
    const context = Exit.isSuccess(c.response) ? [...c.state.context, { file, text: String(c.response.value) }].sort((a, b) => at(a.file) - at(b.file)) : c.state.context
    const s: PromptState = { ...c.state, waiting: c.state.waiting.filter((k) => k !== c.key), context }
    return s.waiting.length > 0 ? { state: s } : nextStep(s, c)
  }
  const response: Record<string, unknown> = { model: onModel }
  if (readCtx === "ctx:read") response["ctx:read"] = onContext
  for (const t of tools.values()) response[t.slot] = onTool
  const uses = { harness: {} as Token<Provided> }

  const prompt = method(definition.methods.prompt as never)({
    state: PromptState as never,
    uses,
    calls,
    on: {
      start: (c0: Ctx & { argument: { text: string; result?: Schema.Json } }) => {
        // steering some prompt already took is not given again: start where the reading stands
        const at = steeringStart(c0.provided.harness)
        const { text, result } = c0.argument
        const first: PromptState = { entries: [{ role: "user", text }], seen: at, from: at, steps: 0, result: result ?? null, batch: [], waiting: [], answers: [], at: [], context: [] } as never
        const c = { ...c0, state: first }
        // Read context files from the workspace first, if there is one.
        if (c.provided.harness.workspace === null || contextFiles.length === 0) return nextStep(c.state, c)
        const pending = contextFiles.map((f) => `ctx:${f}`)
        return { state: { ...c.state, waiting: pending }, do: contextFiles.map((f) => c.request[readCtx]!({ path: f }, c.provided.harness.workspace, { key: `ctx:${f}` })) }
      },
      emitted: { model: ({ element, emit }: { element: string; emit: Ctx["emit"] }) => [emit({ type: "text", text: element })] },
      response
    }
  } as never)
  const compact = method(definition.methods.compact as never)({
    uses,
    calls: { model: one(Model.Step) },
    on: {
      start: ({ provided, request }: Ctx) => [request["model"]!({ system: "Summarize this conversation so far, keeping every fact needed to continue it.", messages: summarized(provided.harness), tools: [] })],
      response: { model: ({ response, succeed, fail }: { response: Exit.Exit<{ text: string }, unknown>; succeed: (s: string) => unknown; fail: Ctx["fail"] }) => [Exit.isSuccess(response) ? succeed(response.value.text) : fail("model failed")] }
    }
  } as never)

  // (what inspect shows of its spend: each running prompt's model steps, against maxSteps, ticket 513)
  return declaringSpend(implementActor(definition)({
    state: RootState,
    // what prompts read: the state, and how many prompts are open (a prompt that starts while others
    // run starts after the steering given so far: theirs, which they may have taken)
    provides: ({ state, serving }: { state: RootState; serving: { prompt: Record<string, unknown> } }) => ({ harness: { ...state, open: Object.keys(serving.prompt).length } }),
    methods: {
      prompt,
      compact,
      // (the root's view is taken first: a prompt that started since its last turn is recorded where it began)
      steer: ({ state, argument, serving }: { state: RootState; argument: { text: string }; serving: Serving }) => ({ state: steered(state, argument.text, serving) }),
      // the open prompts end, interrupted (removed by their parent: no `ended` turn), so their steering goes here
      interrupt: ({ state, serving, interrupt }: { state: RootState; serving: Serving; interrupt: (h: unknown) => unknown }) =>
        ({ state: interruptedAll(state, serving), do: Object.values(serving.prompt).map((h) => interrupt(h)) }),
      history: ({ state, succeed }: { state: RootState; succeed: (r: unknown) => unknown }) => [succeed(state.history)]
    },
    on: {
      start: ({ argument: { instructions, workspace, bindings } }: { argument: { instructions: string; workspace: RootState["workspace"]; bindings?: RootState["bindings"] } }) =>
        ({ state: { instructions, workspace: workspace === null ? null : { actor: workspace.actor, key: respelled(undefined, workspace.key) }, bindings: bindings ?? {}, history: [], steers: [] } }),
      ended: {
        // steering is dropped once no prompt is open (each open prompt keeps its place in it), but
        // only what the ended prompt took: steering given during its last step joins the next prompt's
        // first step (a failed prompt's steering, from its recorded start, goes with it)
        prompt: ({ state, key, outcome, serving }: { state: RootState; key: string; outcome: Exit.Exit<Reply, unknown>; serving: Serving }) =>
          ({ state: endedPrompt(state, outcomeOf(key, outcome), serving) }),
        // (each compaction keeps after its summary what prompts added while it ran, its own list: decision 185)
        compact: ({ state, key, outcome, serving }: { state: RootState; key: string; outcome: Exit.Exit<string, unknown>; serving: Serving }) =>
          ({ state: endedCompact(state, outcomeOf(key, outcome), serving) })
      }
    }
  } as never) as object, spendOf(maxSteps)) as never
}
