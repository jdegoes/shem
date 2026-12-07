// Adversarial compile-time checks, pass 16 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 198). Each line marked
// "rejects a correct program" once failed to compile.
import { Schema } from "effect"
import { Actor, Harness, Model } from "shem"
import { serve } from "./shem-golem.js"

const model = Model.scripted(() => ({ text: "done" }))

// G-16a. (Over-tight, decision 194: `DeclaredNeeds` in the rest parameter;
//        the same as CF-16a.) `ExtraNeeds` defers for a native harness whose
//        bound tool's id carries a helper's generic definition, so
//        `Served<DeclaredNeeds<As>>` does not reduce and the helper's `serve`
//        is refused, though the tool's method is the definition's own.
export const serveHarnessWithHelperActorTool = <const N extends `svc.${string}`>(name: N) => {
  const D = Actor.define(name, { methods: { go: { result: Schema.Number } } })
  const d = Actor.implement(D)({ methods: { go: ({ succeed }) => [succeed(1)] } })
  // rejects a correct program: a harness whose tool calls the helper's actor type, served with it
  return serve({ actors: [Harness.native({ tools: [Actor.tool(D.methods.go, { to: Actor.upsert(D)() })], workspaceTools: false }), d], functions: model })
}
