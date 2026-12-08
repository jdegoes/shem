// Adversarial compile-time checks, pass 45 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 227). Each `@ts-expect-error` names a
// wrong program that compiles.
import { Layer } from "effect"
import { Budget, Fn, Model } from "shem"
import { budget } from "./shem-golem.js"

// G-45. `budget` is typed `Layer<Budget>`, needing nothing, but its `spend` runs `Quota.acquireQuotaToken`,
//       `reserve` and `commit` (`Effect<…, QuotaClient>`) in a context captured with `Effect.context<never>()`:
//       the need for Golem's `QuotaClient` is erased. Provided off Golem (a memory provider, a test), it
//       compiles, and every spend dies for want of that service.
export const budgetOffGolem = () => {
  // @ts-expect-error budget needs Golem's QuotaClient
  const b: Layer.Layer<Budget.Budget> = budget
  const steps = Model.scripted(() => ({ text: "" })).pipe(Model.withBudget({ resource: "llm-steps", perStep: 1 }), Layer.provide(budget))
  // @ts-expect-error the steps spend through Golem's QuotaClient, which nothing here provides
  const t: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof Model.Step>>> = steps
  return [b, t]
}
