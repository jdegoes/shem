// Adversarial compile-time checks, pass 95 (type-only; never run, and not
// bundled): holes an adversarial read found. Each expected error names a
// wrong program that compiles while its hole is open.
import { Duration, Schema } from "effect"
import { Retry } from "@golemcloud/effect-golem"
import { Actor, Fn } from "shem"
import type {} from "./shem-golem.js" // its `meta.golem` declarations

// G-95a. `shem-golem` declares `golem.retry` on `Meta.Signature`, which is
//        the metadata of a function *or a method* (shem/src/shem/Meta.ts),
//        so an actor method's definition takes a Golem retry policy. Only a
//        function's runs under it (`f?.definition.meta?.golem?.retry`, in the
//        worker agent, shem-golem.ts:469); an actor method's invocation never
//        reads it, so the policy is silently ignored.
const transient95 = Retry.NamedPolicy.named("m95-transient", Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3))
export const typeOnly95a = () => {
  // fine: a function's retry policy, which Golem applies
  const F = Fn.define("price95", {
    argument: { item: Schema.String }, result: Schema.Number,
    meta: { golem: { retry: transient95 } }
  })
  // @ts-expect-error G-95a a method's `meta.golem.retry` is never applied (only a function's calls run under it)
  const D = Actor.define("shipper95", {
    methods: {
      ship: {
        argument: { item: Schema.String }, result: Schema.Number,
        meta: { golem: { retry: transient95 } }
      }
    }
  })
  return [F, D]
}
