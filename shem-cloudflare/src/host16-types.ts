// Adversarial compile-time checks, pass 16 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 198). Each line marked
// "rejects a correct program" once failed to compile.
import { Schema } from "effect"
import { Actor, Harness, Model } from "shem"
import { host } from "./shem-cloudflare.js"

const model = Model.scripted(() => ({ text: "done" }))

// CF-16a. (Over-tight, decision 197: `DeclaredRequirements` in the rest parameter.)
//         `ExtraRequirements` reads a loop harness's declared requirements through a
//         conditional on the whole implementation
//         (`I extends { "~shem/requirements"?: infer X }`), which defers when a
//         bound tool's id carries a helper's generic definition (the slots'
//         mapped types are then generic): `HostedTogether<…>` does not reduce, and a
//         helper hosting the harness beside the very actor type its tool calls
//         is refused, though the tool's method is the definition's own.
export const hostHarnessWithHelperActorTool = <const N extends `svc.${string}`>(name: N) => {
  const D = Actor.define(name, { methods: { go: { result: Schema.Number } } })
  const d = Actor.implement(D)({ methods: { go: ({ succeed }) => [succeed(1)] } })
  // rejects a correct program: a harness whose tool calls the helper's actor type, hosted with it
  return host({ actors: [Harness.loop({ tools: [Actor.tool(D.methods.go, { to: Actor.idFor(D)() })], workspaceTools: false }), d], functions: model })
}
