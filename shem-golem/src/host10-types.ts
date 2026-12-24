// Adversarial compile-time checks, pass 10 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 192). Each line
// marked "rejects a correct program" once failed to compile.
import { Harness, Model, Workspace } from "shem"
import { host, cleanupFromEnv } from "./shem-golem.js"

// GO-10a. (Over-tight, decision 191.) `TwiceHosted<As>` sits in `host`'s
//        rest parameter (`HostedTogether<…>`), deferred while an implementation's
//        name is generic: a generic helper hosting a named harness beside
//        its workspace (the guide's pairing; `host` accepts it since
//        decision 191, adversarial9-types.ts 2) is refused. One
//        implementation alone passes.
const model = Model.scripted(() => ({ text: "done" }))
export const hostNamedWithWorkspace = <const N extends `reviewer.${string}`>(name: N) =>
  // rejects a correct program: a named harness and the workspace, side by side
  host({ cleanup: cleanupFromEnv, actors: [Harness.loop({ as: Harness.named(name) }), Workspace.files], functions: model })
