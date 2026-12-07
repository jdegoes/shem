/**
 * Budgets: a capability for spending limited resources (model tokens,
 * money, calls), held by implementations through Effect's context. Each
 * provider supplies it as deeply as it can: Golem's quota tokens (reserve,
 * commit, split, merge, passed between agents), counters here.
 *
 *     const budget = yield* Budget.Budget
 *     yield* budget.spend("llm-tokens", 1200)   // fails with BudgetExceeded
 */
import { Context, Data, Effect, Layer, Option } from "effect"

export class BudgetExceeded extends Data.TaggedError("BudgetExceeded")<{
  readonly resource: string
  readonly requested: number
  /** What was left, if the provider can tell. */
  readonly remaining: Option.Option<number>
}> {}

export interface BudgetService {
  /** Spend `amount` of `resource`, or fail without spending. */
  readonly spend: (resource: string, amount: number) => Effect.Effect<void, BudgetExceeded>
  /** What is left of `resource`: `Some(Infinity)` if it has no limit,
   *  `None` if the provider cannot tell (Golem's quotas have no read). */
  readonly remaining: (resource: string) => Effect.Effect<Option.Option<number>>
}
export class Budget extends Context.Service<Budget, BudgetService>()("shem/Budget") {}

/** Budgets kept in memory, with these limits (resources not listed are unlimited). */
export const memory = (limits: Readonly<Record<string, number>>): Layer.Layer<Budget> => Layer.sync(Budget, () => {
  // a limit is a finite count, never negative, as an amount is (NaN placed none; decision 278)
  for (const [resource, n] of Object.entries(limits))
    if (!Number.isFinite(n) || n < 0) throw new Error(`Budget.memory: ${n} of ${resource} is not a limit`)
  const left = new Map(Object.entries(limits))
  return {
    spend: (resource, amount) => Effect.suspend(() => {
      // an amount is a finite count, never negative: anything else is a defect (as Golem's quota tokens refuse it)
      if (!Number.isFinite(amount) || amount < 0) return Effect.die(new Error(`Budget.spend: ${amount} of ${resource} is not an amount`))
      const r = left.get(resource)
      if (r === undefined) return Effect.void
      if (amount > r) return Effect.fail(new BudgetExceeded({ resource, requested: amount, remaining: Option.some(r) }))
      left.set(resource, r - amount)
      return Effect.void
    }),
    remaining: (resource) => Effect.sync(() => Option.some(left.get(resource) ?? Infinity))
  }
})
