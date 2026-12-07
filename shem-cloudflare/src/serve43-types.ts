// Adversarial compile-time checks, pass 43 (type-only; never run, and not bundled). Each `@ts-expect-error`
// names a wrong program that compiles: `Actor.tools(D)(id, { exclude })` with a list typed by a union of
// method names types no tool, so the harness calls an actor type `serve` does not require served.
import { Schema } from "effect"
import { Actor, Harness, Model } from "shem"
import { serve } from "./shem-cloudflare.js"

const Approver43 = Actor.define("approver43cf", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })
const model43 = Model.scripted(() => ({ text: "ok" }))

export const literal = () => {
  const tools = Actor.tools(Approver43)(Actor.upsert(Approver43)())
  // @ts-expect-error (already refused) approver43cf is called by the harness's tools, and not served here
  return serve({ actors: [Harness.native({ tools, workspaceTools: false })], functions: model43 })
}
export const excludedByList = (readOnly: boolean) => {
  const hidden: ReadonlyArray<"approve" | "decide"> = readOnly ? ["decide"] : []
  const tools = Actor.tools(Approver43)(Actor.upsert(Approver43)(), { exclude: hidden })
  // @ts-expect-error approver43cf is called by the harness's tools (`approve` at least), and not served here
  return serve({ actors: [Harness.native({ tools, workspaceTools: false })], functions: model43 })
}
