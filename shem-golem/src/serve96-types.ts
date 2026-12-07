// Adversarial compile-time checks, pass 96 (type-only; never run, and not
// bundled): holes an adversarial read found. Each expected error names a
// wrong program that compiles while its hole is open.
import { Duration, Schema } from "effect"
import { Retry } from "@golemcloud/effect-golem"
import { Actor } from "shem"
import type {} from "./shem-golem.js" // its `meta.golem` declarations

// G-96a. Decision 278's `ExactMethods` (shem/src/shem/internal/actor.ts:79)
//        checks a method's `meta` only when `M[K] extends { readonly meta:
//        infer X }`, read on the method spec as a whole, not distributed: a
//        method spec that is a union (a conditional, or a helper that adds
//        `meta` only when given a policy) does not extend it, so a Golem
//        retry policy, a function's only, passes on a method and is never
//        applied (shem-golem.ts:470 reads only a function's).
const transient96 = Retry.NamedPolicy.named("m96-transient", Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3))
declare const retrying96: boolean
const signature96 = (retry?: Retry.NamedPolicyInput) => ({ result: Schema.Number, ...(retry ? { meta: { golem: { retry } } } : {}) })
export const typeOnly96a = () => {
  // @ts-expect-error G-96a a method's `meta.golem.retry`, from a helper, is never applied
  const A = Actor.define("shipper96a", { methods: { ship: signature96(transient96) } })
  // @ts-expect-error G-96a a method's `meta.golem.retry`, in a conditional spec, is never applied
  const B = Actor.define("shipper96b", { methods: { ship: retrying96 ? { result: Schema.Number, meta: { golem: { retry: transient96 } } } : { result: Schema.Number } } })
  return [A, B]
}
