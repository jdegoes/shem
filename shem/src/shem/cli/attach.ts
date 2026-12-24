/** `shem attach`: a submitted call waited for, by its receipt; its result printed. A receipt whose record is not kept
 *  (never submitted, or past its retention, ticket 32) answers 404 with `ReceiptNotFound`, printed, exit 2 (`exitOf`). */
import { Effect } from "effect"
import { Argument, Command } from "effect/cli"
import { pathOf, sourceOf, type Target, textOf } from "./args.js"
import { mistake } from "./errors.js"
import { answer, hintOf } from "./output.js"
import { root } from "./shared.js"
import { exchangeAttach, whereOf } from "./transport.js"

export const attach = Command.make("attach", {
  receipt: Argument.String("receipt").pipe(Argument.withDescription("a receipt as submit prints it: JSON, @file or @- (stdin)"))
}, ({ receipt }) => Effect.gen(function* () {
  const shared = yield* root
  const source = sourceOf([receipt])
  if (typeof source === "string" || source._tag === "Pairs" || source._tag === "None") return yield* mistake(`a receipt is JSON, @file or @-: ${JSON.stringify(receipt)}`)
  const text = (yield* textOf(source, "the receipt"))!
  const r = JSON.parse(text) as { actor?: { actor?: unknown; key?: unknown }; method?: unknown; handle?: unknown }
  if (r === null || typeof r !== "object" || typeof r.actor?.actor !== "string" || typeof r.actor.key !== "string" || typeof r.method !== "string" || typeof r.handle !== "string")
    return yield* mistake(`not a receipt ({"actor":{"actor":...,"key":...},"method":...,"handle":...}): ${text.slice(0, 200)}`)
  const t: Target = { _tag: "Method", actor: r.actor.actor, key: r.actor.key, method: r.method }
  const where = yield* whereOf(shared)
  // (attached again while the application answers "still running", decision 517)
  return yield* exchangeAttach(where, `${pathOf(t)}/receipts/${encodeURIComponent(r.handle)}`, { headers: { "content-type": "application/json" } },
    (res) => answer(where, res, hintOf(where, t)))
})).pipe(Command.withDescription("wait for a submitted call; print the result"))
