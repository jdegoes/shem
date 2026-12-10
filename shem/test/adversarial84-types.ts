// Adversarial compile-time checks, pass 84: type-safety holes an adversarial read found, to become regressions.
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that
// compiles; each line marked "rejects a correct program" fails to compile.
// (1: `UsesOf` drops a child's index-signature need for a literal key its parent passes on, `PickKeys` in node.ts;
// 2: a `uses` keyed by a template-literal index signature infers no keys, `NodeConfig`'s `uses` in implement.ts)
import { Schema } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"

const F84 = Fn.define("f84", { argument: { n: Schema.Number }, result: Schema.Number })
const Go84 = Actor.define("go84", { methods: { go: { result: Schema.Number } } })
declare const text84: Fn.Token<string>

// 1. A child whose `uses` is a record reads every key as its value type (here a number), but its parent node, which
//    uses `cfg` as a string, passes `cfg` on: `UsesOf` picks the child's need for `cfg` with `PickKeys`, which keeps
//    only keys of the child's type that extend "cfg", and an index signature's `string` does not, so the requirement is
//    dropped and the string provided above reaches a child that reads it as a number.
export const recordChildUses84 = (rec: Record<string, Fn.Token<number>>) => {
  const child = Call.handled(F84, { uses: rec, on: { start: ({ provided }) => { const n: number = provided["cfg"]; return [n].length > 1 ? [] : [] } } })
  const go = Method.implement(Go84.methods.go)({ uses: { cfg: text84 }, calls: { m: Call.one(child) }, provides: () => ({}), on: { start: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the child reads cfg as a number: the string "x" provided reaches it
  return Actor.implement(Go84)({ provides: () => ({ cfg: "x" }), methods: { go } })
}

// 2. A `uses` keyed by a template-literal index signature (`cfg${string}`) is inferred as using nothing (`U` is `{}`:
//    reverse inference through `{ [K in keyof U]: Token<U[K]> }` drops such an index signature, where a `string` one
//    is kept), so the node's own `provided` offers none of the keys it declares.
//    (Decision 267: a documented limit, in the guide; the example stays as a comment.)
// export const templateUses84 = (rec: { readonly [k: `cfg${string}`]: Fn.Token<string> }) =>
//   Call.handled(F84, { uses: rec, on: { start: ({ provided }) => { const s: string = provided.cfgA; return s === "" ? [] : [] } } })
// (a `string` index signature is read as the node uses it)
export const recordUses84 = (rec: Record<string, Fn.Token<string>>) =>
  Call.handled(F84, { uses: rec, on: { start: ({ provided }) => { const s: string = provided.cfgA; return s === "" ? [] : [] } } })
