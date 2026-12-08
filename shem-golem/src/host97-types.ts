// Adversarial compile-time checks, pass 97 (type-only; never run, and not
// bundled): holes an adversarial read found. Each expected error names a
// wrong program that compiles while its hole is open.
import { Duration, Schema } from "effect"
import { Retry } from "@golemcloud/effect-golem"
import { Actor } from "shem"
import type {} from "./shem-golem.js" // its `meta.golem` declarations

// The guide's own declaration (shem/src/shem/README.md:65), beside Golem's
// `Meta.Function` one (shem-golem.ts:58): both under the key `golem`.
declare module "shem/meta" {
  interface Signature { readonly golem?: { readonly retries?: number } }
}

// G-97a. Decision 279's `ExactMeta` (shem/src/shem/internal/actor.ts:82)
//        compares a method's `meta` keys with `Meta.Signature`'s at the top
//        level only. When `Meta.Signature` and `Meta.Function` share a key
//        (a provider's namespace, `golem`), a function's-only part under it
//        passes on a method: Golem's retry policy, never applied to a method
//        (shem-golem.ts reads only a function's).
const transient97 = Retry.NamedPolicy.named("m97-transient", Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3))
export const typeOnly97a = () => {
  // @ts-expect-error G-97a a method's `meta.golem.retry`, beside a signature's `golem` key, is never applied
  const A = Actor.define("shipper97a", { methods: { ship: { result: Schema.Number, meta: { golem: { retries: 3, retry: transient97 } } } } })
  return [A]
}
