// Adversarial compile-time checks, pass 96: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Schema } from "effect"
import { Actor, ClaudeAgent, Fn } from "../src/shem/index.js"
import type * as Meta from "../src/shem/Meta.js"

// (1: decision 278's `ExactMethods` reads a method's `meta` as `M[K] extends { readonly meta: infer X }`
// and requires it to be `Exact<X, Meta.Signature>`, which is `X & {...}`: an `undefined` in X is
// intersected away, so a method whose `meta` is `undefined`, or may be (a variable typed
// `Meta.Signature | undefined`, `flag ? {...} : undefined`), is refused, though `SignatureSpec`
// takes it and `Actor.define` skips a missing meta at run time. `Fn.define` takes the same.)
declare const sig96: Meta.Signature | undefined
export const methodMetaUndefined96 = () => {
  // (control: a function's meta may be undefined)
  const F = Fn.define("f96", { result: Schema.Number, meta: sig96 })
  // rejects a correct program: a method's meta given as undefined
  const A = Actor.define("a96", { methods: { ship: { result: Schema.Number, meta: undefined } } })
  // rejects a correct program: a method's meta that may be undefined
  const B = Actor.define("b96", { methods: { ship: { result: Schema.Number, meta: sig96 } } })
  return [F, A, B]
}

// (2: decision 278's `ClaudeAgent.LayerOptions` is `Options & { systemPrompt?: never; resume?: never;
// forkSession?: never; outputFormat?: never }`. Options typed as the SDK types them (its `Options`, every
// key optional, `systemPrompt` among them) are refused even when they set none of the four, though
// `layer` drops those keys at run time anyway. The SDK's `Options`, in part, as
// @anthropic-ai/claude-agent-sdk 0.3.334 declares it (a `type`; Shem does not depend on the SDK):)
type SdkOptions96 = {
  cwd?: string
  maxTurns?: number
  allowedTools?: string[]
  systemPrompt?: string | string[] | { type: "preset"; preset: "claude_code"; append?: string }
  resume?: string
  forkSession?: boolean
}
declare const query96: ClaudeAgent.QueryFunction
export const claudeAgentSdkOptions96 = () => {
  const options: SdkOptions96 = { cwd: "/repo", maxTurns: 8 }
  // rejects a correct program: the SDK's own options type, with none of the keys a run sets
  const a = ClaudeAgent.layer(query96, options)
  return [a]
}
