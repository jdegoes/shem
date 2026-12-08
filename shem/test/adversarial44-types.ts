// Adversarial compile-time checks, pass 44: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"

// 1. `Actor.tools(D)(id, { exclude })` (decision 225) checks that the exclude list as a whole is not a union, but not
//    that each element is one literal: a tuple whose element is a union (`[c ? "approve" : "decide"]`, or `[x]` with
//    `x: "approve" | "decide"`) excludes one method at runtime, yet both in the types. The list types no tool, so the
//    handlers do not need approver44's evidence, while at runtime one tool calls it.
const Approver44 = Actor.define("approver44", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })
type Approver44Method = keyof typeof Approver44.methods

export const excludedByConditionalElement = (readOnly: boolean) => {
  const { handlers } = Fn.toolkit(...Actor.tools(Approver44)(Actor.idFor(Approver44)(), { exclude: [readOnly ? "decide" : "approve"] }))
  // @ts-expect-error the handlers call approver44 (one tool stays), so they need its evidence
  const layer: Layer.Layer<never, never, ShemProvider.ShemProvider> = handlers
  return layer
}

export const excludedByUnionElement = (hidden: Approver44Method) => {
  const { handlers } = Fn.toolkit(...Actor.tools(Approver44)(Actor.idFor(Approver44)(), { exclude: [hidden] }))
  // @ts-expect-error the handlers call approver44 (one tool stays), so they need its evidence
  const layer: Layer.Layer<never, never, ShemProvider.ShemProvider> = handlers
  return layer
}

// (a helper forwarding its exclude list, `const`-inferred, keeps the hole)
const approverTools44 = <const Ex extends ReadonlyArray<Approver44Method>>(exclude: Ex) =>
  Actor.tools(Approver44)(Actor.idFor(Approver44)(), { exclude })
export const excludedThroughHelper = (readOnly: boolean) => {
  const { handlers } = Fn.toolkit(...approverTools44([readOnly ? "decide" : "approve"]))
  // @ts-expect-error the handlers call approver44 (one tool stays), so they need its evidence
  const layer: Layer.Layer<never, never, ShemProvider.ShemProvider> = handlers
  return layer
}

// (control, not a hole: a literal element excludes in the types as at runtime; `decide` stays, and its requirement)
export const excludedByLiteral = () => {
  const { handlers } = Fn.toolkit(...Actor.tools(Approver44)(Actor.idFor(Approver44)(), { exclude: ["approve"] as const }))
  // @ts-expect-error the handlers call approver44 (decide), so they need its evidence
  const layer: Layer.Layer<never, never, ShemProvider.ShemProvider> = handlers
  return layer
}
