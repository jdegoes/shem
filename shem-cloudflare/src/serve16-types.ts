// Adversarial compile-time checks, pass 16 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 198). Each line marked
// "rejects a correct program" once failed to compile.
import { Schema } from "effect"
import { Actor, Harness, Model } from "shem"
import { serve } from "./shem-cloudflare.js"

const model = Model.scripted(() => ({ text: "done" }))

// CF-16a. (Over-tight, decision 197: `DeclaredNeeds` in the rest parameter.)
//         `ExtraNeeds` reads a native harness's declared needs through a
//         conditional on the whole implementation
//         (`I extends { "~shem/needs"?: infer X }`), which defers when a
//         bound tool's id carries a helper's generic definition (the slots'
//         mapped types are then generic): `Served<…>` does not reduce, and a
//         helper serving the harness beside the very actor type its tool calls
//         is refused, though the tool's method is the definition's own.
export const serveHarnessWithHelperActorTool = <const N extends `svc.${string}`>(name: N) => {
  const D = Actor.define(name, { methods: { go: { result: Schema.Number } } })
  const d = Actor.implement(D)({ methods: { go: ({ succeed }) => [succeed(1)] } })
  // rejects a correct program: a harness whose tool calls the helper's actor type, served with it
  return serve({ actors: [Harness.native({ tools: [Actor.tool(D.methods.go, { to: Actor.upsert(D)() })], workspaceTools: false }), d], functions: model })
}
