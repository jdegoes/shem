// Adversarial compile-time checks, pass 95: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. Each `@ts-expect-error` is unused while its hole is open.
// (1: `ClaudeAgent.layer(query, options)` types the SDK's options as `Readonly<Record<string, unknown>>`, but
// `ClaudeAgent.run` sets four of them itself on every query, `{ ...sdk.options, systemPrompt: a.system, resume?,
// forkSession?, outputFormat? }`: a `systemPrompt` given here is always replaced by the harness's instructions, an
// `outputFormat` by the prompt's result Schema, and a `resume` or `forkSession` makes every conversation resume or
// fork that one session (or is replaced by the conversation's own). The keys are literal, so the check is
// decidable.)
import { Layer } from "effect"
import { ClaudeAgent } from "../src/shem/index.js"
// (decision 280: the refusal is in the layer's requirements, so each is read as a layer needing nothing)

declare const query95: ClaudeAgent.QueryFunction

export const claudeAgentOverwrittenOptions95 = () => {
  // (control: the SDK's own options, passed through)
  const fine = ClaudeAgent.layer(query95, { cwd: "/repo", allowedTools: ["Read", "Grep"], maxTurns: 8 })
  // @ts-expect-error `systemPrompt` is always replaced by the harness's instructions (ClaudeAgent.run sets it)
  const a: Layer.Layer<ClaudeAgent.Sdk> = ClaudeAgent.layer(query95, { cwd: "/repo", systemPrompt: "Be terse." })
  // @ts-expect-error `resume` is the conversation's session, which `Sessions` keeps (every harness would resume this one)
  const b: Layer.Layer<ClaudeAgent.Sdk> = ClaudeAgent.layer(query95, { resume: "3f1c-session" })
  // @ts-expect-error `forkSession` is set by ClaudeAgent.run for a concurrent run (every run would fork)
  const c: Layer.Layer<ClaudeAgent.Sdk> = ClaudeAgent.layer(query95, { forkSession: true })
  // @ts-expect-error `outputFormat` is the prompt's result Schema (replaced whenever a prompt has one)
  const d: Layer.Layer<ClaudeAgent.Sdk> = ClaudeAgent.layer(query95, { outputFormat: { type: "json_schema", schema: {} } })
  return [fine, a, b, c, d]
}
