// Adversarial compile-time checks, pass 9 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 191). The plain line
// below once errored, a correct program the types rejected.
import { Harness, Model } from "shem"
import { host, cleanupFromEnv } from "./shem-golem.js"

// GO-9a. (Over-tight, from decision 190.) `host`'s `actors` go through
//        `OneEach`, whose `NotOneImpl` check is deferred while an
//        implementation's type mentions a type parameter: a generic helper
//        cannot host a loop harness for any harness definition.
const model = Model.scripted(() => ({ text: "done" }))
export const hostHarnessOf = <D extends Harness.HarnessDefinition<any>>(d: D) =>
  // rejects a correct program: hosting a loop harness implementing D
  host({ cleanup: cleanupFromEnv, actors: [Harness.loop({ as: d })], functions: model })
