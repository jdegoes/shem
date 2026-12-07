// Adversarial compile-time checks, pass 97: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { ClaudeAgent } from "../src/shem/index.js"

// (1: decision 279's `ClaudeAgent.layer` types its options as `LayerOptions<O>` (`O & { [K in run-owned keys
// O requires]: ... }`), so `O` is inferred through that intersection. Options held in a variable typed as a
// union (one set per environment) infer `O` as one member, and the whole union is then refused, though it sets
// no run-owned key; a helper generic over the options is refused too (`O` is not assignable to
// `LayerOptions<O>`, which reads `O` through a conditional in the parameter). Before decision 278 both built.)
declare const query97: ClaudeAgent.QueryFunction
declare const production97: boolean
export const claudeAgentUnionOptions97 = () => {
  const options = production97 ? { cwd: "/srv/app", maxTurns: 20 } : { cwd: "." }
  // rejects a correct program: options chosen per environment, with none of the keys a run sets
  const a = ClaudeAgent.layer(query97, options)
  // rejects a correct program: a helper generic over the options
  const helper = <O extends { readonly cwd?: string; readonly maxTurns?: number }>(o: O) => ClaudeAgent.layer(query97, o)
  return [a, helper]
}

// (2: `ClaudeAgent.layer` bounds its options by `Options`, `Readonly<Record<string, unknown>>`: a value typed
// by an interface has no index signature, so it is refused, though it sets no run-owned key.)
interface AgentConfig97 { readonly cwd: string; readonly maxTurns: number }
export const claudeAgentInterfaceOptions97 = () => {
  const config: AgentConfig97 = { cwd: "/repo", maxTurns: 8 }
  // rejects a correct program: options typed by an interface
  const a = ClaudeAgent.layer(query97, config)
  return [a]
}
