// Adversarial compile-time checks, pass 11 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 193). Each line marked
// "rejects a correct program" once failed to compile.
import { Effect, Layer, Schema } from "effect"
import { Fn, Harness, Model, Workspace } from "shem"
import { serve } from "./shem-cloudflare.js"

const model = Model.scripted(() => ({ text: "done" }))

// CF-11a. (Incomplete, decision 192.) `ServedTwice<As>` moved to `serve`'s
//         result, but it still defers on a generic name beside any other
//         implementation (`TwiceNamed`'s `NameIfOne<H>`, then
//         `"workspace" extends Seen`), so the result is the deferred
//         conditional, which has neither `ShemActor` nor `worker`:
//         serve10-types.ts CF-10a only checks that the call compiles.
export const serveNamedWithWorkspaceUsed = <const N extends `reviewer.${string}`>(name: N) => {
  // rejects a correct program: a named harness and the workspace, the Worker exported
  const { ShemActor, worker } = serve({ actors: [Harness.native({ as: Harness.named(name) }), Workspace.files], functions: model })
  return { ShemActor, worker }
}

// CF-11b. `serve`'s rest parameter `Served<ActorsNeeded<As> | ActorTypesCalled<As>>`
//         reads the implementations' types through conditionals in an
//         argument (decision 191's principle), so it defers for a native
//         harness whose function tool a generic helper defines, and the call
//         with no extra argument is refused though nothing is missing.
export const serveHarnessWithDefined = <const N extends `tool.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // rejects a correct program: the harness, its tool and the model implemented
  return serve({ actors: [Harness.native({ tools: [F], workspaceTools: false })], functions: Fn.implement(F)(({ x }) => Effect.succeed(x)).pipe(Layer.merge(model)) })
}
