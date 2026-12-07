// Adversarial compile-time checks, pass 10 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 192). Each line
// marked "rejects a correct program" once failed to compile.
import { Harness, Model, Workspace } from "shem"
import { serve } from "./shem-cloudflare.js"

// CF-10a. (Over-tight, decision 191.) `ServedTwice<As>` sits in `serve`'s
//        rest parameter (`Served<…>`), deferred while an implementation's
//        name is generic: a generic helper serving a named harness beside
//        its workspace (the guide's pairing; `host` accepts it since
//        decision 191, adversarial9-types.ts 2) is refused. One
//        implementation alone passes.
const model = Model.scripted(() => ({ text: "done" }))
export const serveNamedWithWorkspace = <const N extends `reviewer.${string}`>(name: N) =>
  // rejects a correct program: a named harness and the workspace, side by side
  serve({ actors: [Harness.native({ as: Harness.named(name) }), Workspace.files], functions: model })
