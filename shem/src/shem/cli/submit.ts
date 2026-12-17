/** `shem submit`: an actor's method called; a receipt printed without waiting (for `attach`). */
import { Effect } from "effect"
import { Argument, Command } from "effect/cli"
import { definitionOf, receives } from "./app.js"
import { KEY_FORMS, keyFlag, pathOf, shownTarget, sourceOf, targetOf, textOf } from "./args.js"
import { mistake } from "./errors.js"
import { answer, hintOf, keyedRetry } from "./output.js"
import { root } from "./shared.js"
import { callKey, exchange, whereOf } from "./transport.js"

export const submit = Command.make("submit", {
  target: Argument.String("actor").pipe(Argument.withDescription("the actor's name, then its key and method (a function has no receipts)")),
  rest: Argument.String("key method argument").pipe(Argument.withDescription(`its key (${KEY_FORMS}), its method, and the argument`), Argument.variadic()),
  idempotencyKey: keyFlag
}, ({ target, rest, idempotencyKey }) => Effect.gen(function* () {
  const shared = yield* root
  if (target.startsWith("fn/")) return yield* mistake(`${target}: functions cannot be submitted (receipts are for actors' methods): call it, or trigger it`)
  const { target: t, words } = yield* targetOf("submit", target, rest)
  const source = sourceOf(words)
  if (typeof source === "string") return yield* mistake(source)
  const { key: k, where } = yield* callKey(yield* whereOf(shared), idempotencyKey)
  const m = definitionOf(where, t)
  if (m !== undefined && receives(m))
    return yield* mistake(`${shownTarget(t)} receives elements while it runs: receiving methods cannot be called from the command line yet (call it over HTTP, its body NDJSON)`)
  const body = yield* textOf(source, "the argument")
  return yield* keyedRetry(k, exchange(where, `${pathOf(t)}/receipts`, { body, headers: { "content-type": "application/json", "idempotency-key": k }, keeps: "the call submitted" },
    (r) => answer(where, r, hintOf(where, t))))
})).pipe(Command.withDescription("call an actor's method; print a receipt without waiting (for attach)"))
