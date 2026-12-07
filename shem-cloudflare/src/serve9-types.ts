// Adversarial compile-time checks, pass 9 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 191). The plain line
// below once errored, a correct program the types rejected.
import { Harness, Model } from "shem"
import { serve } from "./shem-cloudflare.js"

// CF-9a. (Over-tight, from decision 190.) `serve`'s `actors` go through
//        `OneEach`, whose `NotOneImpl` check is deferred while an
//        implementation's type mentions a type parameter: a generic helper
//        cannot serve a native harness for any harness definition.
const model = Model.scripted(() => ({ text: "done" }))
export const serveHarnessOf = <D extends Harness.HarnessDefinition<any>>(d: D) =>
  // rejects a correct program: serving a native harness implementing D
  serve({ actors: [Harness.native({ as: d })], functions: model })
