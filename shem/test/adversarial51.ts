/**
 * Adversarial regressions, pass 51: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Layer, Option } from "effect"
import * as Ch from "effect/Channel"
import { Budget, Fn, Model } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "8 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
/** How a call ended: its typed errors and whether it died (a defect). */
const ending = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "success"
  : { errors: e.cause.reasons.filter(Cause.isFailReason).map((r) => r.error), died: e.cause.reasons.some(Cause.isDieReason) }

// ---------------------------------------------------------------- ADV51-1
// `Model.withBudget`: "a refused spend fails the turn with "budget exceeded"". A spend that is not refused but
// dies (a defect: `Budget.memory`'s "not an amount", Golem's `budget` turning a `QuotaHostError` into a defect on
// purpose) is turned into that typed failure too: Model.ts `withBudget` runs `Effect.exit(budget.spend(...))` and
// answers `Ch.fail("budget exceeded")` for every non-success exit, so a broken quota service or a misconfigured
// `perTurn` reads as an exhausted budget (a harness prompt fails "budget exceeded", nothing is reported as a defect).
const adv1 = check("ADV51-1 Model.withBudget: a spend that dies (a defect, not a refusal) is a defect of the turn, not \"budget exceeded\"", Effect.gen(function* () {
  // a Budget whose quota service is broken: spend dies (as Golem's `budget` makes a QuotaHostError die)
  const broken = Layer.succeed(Budget.Budget, {
    spend: () => Effect.die(new Error("quota host unreachable")),
    remaining: () => Effect.succeed(Option.none())
  })
  const model = Model.scripted(() => ({ text: "hi" })).pipe(Model.withBudget({ resource: "turns", perTurn: 1 }), Layer.provide(broken))
  const exit = yield* (Effect.gen(function* () {
    const turn = yield* Fn.client(Model.Turn)
    return yield* Effect.exit(Ch.runDrain(turn({ system: "", messages: [], tools: [] })))
  }).pipe(Effect.provide(model)) as Effect.Effect<Exit.Exit<unknown, unknown>>)
  assert.deepEqual(ending(exit), { errors: [], died: true })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
