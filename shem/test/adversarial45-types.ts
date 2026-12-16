// Adversarial compile-time checks, pass 45: type-safety holes an adversarial read found (decision 227).
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

// 1. Decision 212 put a `Cli.App` under a key only `Cli.app` sets, so a hand-built object, or one spread with
//    other actors, is no application "for the bare type too". But the key, `Cli.appKey`, is exported: an object
//    written under it (or `Cli.app`'s entry respread with other actors) is a bare `Cli.App`, whose Layer is read
//    as providing the provider only, and `Cli.run` of it checks nothing. `shem call` then serves clib45 over a
//    Layer that hosts none of it.
const CliA45 = Actor.define("clia45", { methods: { go: { result: Schema.Number } } })
const CliB45 = Actor.define("clib45", { methods: { go: { result: Schema.Number } } })
declare const envProvider45: Layer.Layer<ShemProvider.ShemProvider>
declare const envCliA45: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"clia45", typeof CliA45>>

export const bareCliAppUnderKey = () => {
  // @ts-expect-error the Layer hosts no clib45 (Cli.app([CliB45], envProvider45) is refused)
  const app: Cli.App = { [Cli.appKey]: { definitions: [CliB45], layer: envProvider45, headers: undefined } }
  const a = Cli.app([CliA45], envCliA45)
  // @ts-expect-error the Layer hosts clia45, not clib45
  const spread: Cli.App = { [Cli.appKey]: { ...a[Cli.appKey], definitions: [CliB45] } }
  return [Cli.run(["call", "clib45", "null", "go"], { app }), spread]
}
