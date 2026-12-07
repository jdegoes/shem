// Adversarial compile-time checks, pass 103 (type-only; never run). Each expected error names a wrong program that
// compiles while its hole is open.
// (an implementation relabelled with another definition, `Object.assign({}, a, { definition: B })`, is no
// implementation of either: decision 285 made `ShemProvider.host` refuse it in its types (`Relabelled`, a
// requirement no Layer provides), but `serve` does not check it: it reads the served actor types, and the evidence
// it provides, from the brand (A) while the object names B, and only `isImplementation` refuses it when called.)
import { Schema } from "effect"
import { Actor } from "shem"
import { serve } from "./shem-cluster.js"

const A103 = Actor.define("a103cluster", { methods: { o: { argument: Schema.Number, result: Schema.Number } } })
const B103 = Actor.define("b103cluster", { methods: { o: { argument: Schema.Number, result: Schema.String } } })
const a103 = Actor.implement(A103)({ methods: { o: (cx) => [cx.succeed(cx.argument)] } })

export const relabelled103 = () =>
  // @ts-expect-error a relabelled implementation implements neither definition
  serve({ actors: [Object.assign({}, a103, { definition: B103 })], sqlite: "shem103.db", runner: { port: 34103 } })
