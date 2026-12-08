// Adversarial compile-time checks, pass 98 (type-only; never run, and not
// bundled): holes an adversarial read found. Each expected error names a
// wrong program that compiles while its hole is open.
import { Duration, Schema } from "effect"
import { Retry } from "@golemcloud/effect-golem"
import { Actor } from "shem"
import type {} from "./shem-golem.js" // its `meta.golem` declarations

// G-98a. Decision 278 refuses Golem's retry policy (`Meta.Function`'s
//        `golem.retry`, shem-golem.ts:58) on a method: an actor's methods run
//        in its agent, never under a function's policy. The same policy on the
//        actor's own `meta` compiles: `ActorSpec.meta` is `Meta.Actor`
//        (shem/src/shem/internal/actor.ts:71), empty where no provider
//        declares actor metadata (Golem declares none), and `Actor.define`
//        infers the spec through a `const` type parameter, so no excess-key
//        check reaches `meta`'s keys (only `ExactMethods` checks a method's).
//        shem-golem.ts reads `meta.golem.retry` only from a function
//        definition (shem-golem.ts:470): the policy is silently ignored.
const transient98 = Retry.NamedPolicy.named("m98-transient", Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3))
export const typeOnly98a = () => {
  // (control: refused on a method, decision 278)
  // @ts-expect-error a method's `meta.golem.retry` is a function's only
  const A = Actor.define("shipper98a", { methods: { ship: { result: Schema.Number, meta: { golem: { retry: transient98 } } } } })
  // @ts-expect-error G-98a an actor's `meta.golem.retry` is not a key of `Meta.Actor`, and is never applied
  const B = Actor.define("shipper98b", { meta: { golem: { retry: transient98 } }, methods: { ship: { result: Schema.Number } } })
  return [A, B]
}
