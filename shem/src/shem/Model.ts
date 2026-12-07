/**
 * Models for harnesses: one model turn as a Shem function.
 *
 * A native harness never calls a model directly: it requests `Model.Turn`,
 * a streaming Shem function, so every model call is a request the actor
 * logs and replays like any other. `Model.languageModel` implements it over
 * Effect AI's `LanguageModel` (any provider); tool calls are returned, not
 * executed (`disableToolCallResolution`), because the harness actor runs
 * tools itself, as requests. `Model.scripted` implements it without a
 * network, for tests.
 *
 * `Entry` is Shem's conversation memory: what a harness keeps in its state.
 * It is converted to an Effect AI prompt only at the model boundary.
 */
import { Cause, Effect, Exit, Layer, Schema, Stream } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import * as LanguageModel from "effect/ai/LanguageModel"
import * as Prompt from "effect/ai/Prompt"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import { define as defineFn, refuseUnknownKeys } from "./internal/function.js"
import { refuseNonObject } from "./internal/options.js"
import type { SignatureOf } from "./internal/function.js"
import { implement as implementFn, intercept } from "./internal/launch.js"
import type { FnAvailable } from "./internal/launch.js"
import * as Budget from "./Budget.js"
import { fromRepresentation } from "./internal/representation.js"
import { takesNothingOf } from "./internal/tools.js"

export const ToolCall = Schema.Struct({ id: Schema.String, name: Schema.String, params: Schema.Unknown })
export type ToolCall = typeof ToolCall.Type
/** A tool as the model sees it: a name, a description, and its parameters'
 *  Schema as a `SchemaRepresentation` (JSON Schema appears only inside
 *  Effect AI, at the model boundary). */
export const ToolSpec = Schema.Struct({ name: Schema.String, description: Schema.String, parameters: Schema.Json })
export type ToolSpec = typeof ToolSpec.Type

/** One entry of a conversation: Shem's memory. */
export const Entry = Schema.Union([
  Schema.Struct({ role: Schema.Literal("user"), text: Schema.String }),
  Schema.Struct({ role: Schema.Literal("assistant"), text: Schema.String, calls: Schema.Array(ToolCall) }),
  Schema.Struct({ role: Schema.Literal("tool"), id: Schema.String, name: Schema.String, result: Schema.Unknown, failed: Schema.Boolean }),
  Schema.Struct({ role: Schema.Literal("summary"), text: Schema.String })
])
export type Entry = typeof Entry.Type

/** One model turn: the reply text, streamed, and the tool calls it asks for. */
export const Turn = defineFn("model.turn", {
  description: "One model turn: the reply text (streamed) and the tool calls it asks for",
  argument: { system: Schema.String, messages: Schema.Array(Entry), tools: Schema.Array(ToolSpec) },
  yields: Schema.String,
  result: { text: Schema.String, calls: Schema.Array(ToolCall) },
  error: Schema.Literals(["model failed", "budget exceeded"])
})
/** What a model turn is asked: the system prompt, the conversation, the tools. */
export type TurnArgument = SignatureOf<typeof Turn>["argument"]
export interface TurnReply { readonly text: string; readonly calls?: ReadonlyArray<ToolCall> }

/** A model without a network: each turn's reply computed from the request,
 *  directly or as an Effect (to simulate a slow or failing model). */
export const scripted = (reply: (argument: TurnArgument) => TurnReply | Effect.Effect<TurnReply, "model failed" | "budget exceeded">) =>
  implementFn(Turn)((argument) => {
    const r = reply(argument)
    return Ch.unwrap(Effect.map(Effect.isEffect(r) ? r : Effect.succeed(r), (t) => Ch.fromIterable((function* () {
      if (t.text) yield t.text
      return { text: t.text, calls: [...(t.calls ?? [])] }
    })())))
  })

/** Shem's memory as an Effect AI prompt. */
export const toPrompt = (system: string, messages: ReadonlyArray<Entry>): Prompt.Prompt => Prompt.make([
  { role: "system", content: system },
  ...messages.map((e): Prompt.MessageEncoded => {
    switch (e.role) {
      case "user": return { role: "user", content: e.text }
      case "summary": return { role: "user", content: `Summary of the conversation so far:\n${e.text}` }
      case "assistant": return {
        role: "assistant",
        content: [...(e.text ? [{ type: "text" as const, text: e.text }] : []),
          ...e.calls.map((c) => ({ type: "tool-call" as const, id: c.id, name: c.name, params: c.params }))]
      }
      case "tool": return { role: "tool", content: [{ type: "tool-result", id: e.id, name: e.name, isFailure: e.failed, result: e.result }] }
    }
  })
])

/**
 * `Model.Turn` over Effect AI's `LanguageModel` (any provider): text deltas
 * become elements, tool calls are collected into the result, not executed.
 */
export const languageModel = implementFn(Turn)((argument) => {
  const a = argument
  // the tools' parameters as JSON (the harness reads a call's params through each tool's Schema, and
  // answers the model what does not decode), and their validation deferred to it (an unknown tool too)
  // (a tool taking nothing has the empty object for its parameters, as providers expect an object root)
  const toolkit = Toolkit.make(...a.tools.map((t) => {
    const p = fromRepresentation(t.parameters) as Schema.Top
    const none = takesNothingOf(p)
    return Tool.dynamic(t.name, { description: t.description, parameters: (none ? Tool.EmptyParams : Schema.toCodecJson(p as never)) as never })
  }))
  const stream = LanguageModel.streamText({ prompt: toPrompt(a.system, a.messages), toolkit, disableToolCallResolution: true, toolCallValidation: "deferred" } as never) as unknown as
    Stream.Stream<{ readonly type: string; readonly delta?: string; readonly id?: string; readonly name?: string; readonly params?: unknown }, unknown, LanguageModel.LanguageModel>
  return Ch.fromPull(Effect.gen(function* () {
    const pull = yield* Stream.toPull(stream)
    let text = ""
    const calls: Array<ToolCall> = []
    const pending: Array<string> = []
    return Effect.gen(function* () {
      while (pending.length === 0) {
        const exit = yield* Effect.exit(pull)
        if (Exit.isFailure(exit)) {
          const done = Cause.isDone ? exit.cause.reasons.some((r) => r._tag === "Fail" && Cause.isDone((r as { error: unknown }).error)) : false
          if (done) return yield* Cause.done({ text, calls })
          return yield* Effect.fail("model failed" as const)
        }
        for (const part of exit.value) {
          if (part.type === "text-delta" && part.delta) { text += part.delta; pending.push(part.delta) }
          else if (part.type === "tool-call") calls.push({ id: part.id!, name: part.name!, params: part.params })
          // the model reporting its own error mid-stream: the turn fails, not a success with what came before
          else if (part.type === "error") return yield* Effect.fail("model failed" as const)
          // (so does a finish whose reason is the model's error)
          else if (part.type === "finish" && (part as { reason?: string }).reason === "error") return yield* Effect.fail("model failed" as const)
        }
      }
      return pending.shift()!
    })
  }) as never) as unknown as Channel.Channel<string, "model failed", { text: string; calls: Array<ToolCall> }, unknown, unknown, unknown, LanguageModel.LanguageModel>
})

/**
 * Spend from a budget before each model turn: an interceptor around
 * whichever `Model.Turn` implementation it is given (`Fn.intercept`), so a
 * refused spend fails the turn with `"budget exceeded"` (a native harness
 * fails its prompt so) and the implementation is not called.
 *
 *     Model.languageModel.pipe(Model.withBudget({ resource: "llm-turns", perTurn: 1 }),
 *       Layer.provide(Budget.memory({ "llm-turns": 20 })))
 */
export const withBudget = (options: { readonly resource: string; readonly perTurn: number }) => {
  // (a key it does not read is refused, and so is an amount that is no count, when applied: a misspelled `resource`
  // spent nothing, adversarial pass 102)
  if (options === undefined) throw new Error("Model.withBudget: the options are not an object")
  refuseNonObject("Model.withBudget", options)
  refuseUnknownKeys("Model.withBudget", options, ["resource", "perTurn"])
  if (typeof options.resource !== "string") throw new Error(`Model.withBudget: the resource ${String(options.resource)} is not a resource's name`)
  if (typeof options.perTurn !== "number" || !Number.isFinite(options.perTurn) || options.perTurn < 0) throw new Error(`Model.withBudget: perTurn ${String(options.perTurn)} is not an amount (a finite count, never negative)`)
  return <A, E, R>(implementation: Layer.Layer<A | FnAvailable<typeof Turn.name, SignatureOf<typeof Turn>>, E, R>) =>
    Layer.unwrap(Effect.map(Effect.service(Budget.Budget), (budget) => intercept(Turn, (_argument, next) =>
      // (only a refused spend fails the turn so; a spend that dies is a defect of the turn, as it is)
      Ch.unwrap(budget.spend(options.resource, options.perTurn).pipe(
        Effect.as(next),
        Effect.catchTag("BudgetExceeded", () => Effect.succeed(Ch.fail("budget exceeded" as const))))))(implementation)))
}
