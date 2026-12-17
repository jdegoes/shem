/** What `call` and `trigger` share: a call's target, argument and headers, sent, and its answer written. */
import { Effect, Option } from "effect"
import { definitionOf, receives, streams } from "./app.js"
import { pathOf, shownTarget, sourceOf, targetOf, textOf } from "./args.js"
import { mistake } from "./errors.js"
import { answer, hintOf, keyedRetry } from "./output.js"
import { root } from "./shared.js"
import { callKey, exchange, whereOf } from "./transport.js"

/** A call or trigger: its target, argument and headers, sent, and its answer written. */
export const sendCall = (verb: "call" | "trigger", target: string, rest: ReadonlyArray<string>, key: Option.Option<string>, at: Option.Option<Date>) => Effect.gen(function* () {
  const shared = yield* root
  const { target: t, words } = yield* targetOf(verb, target, rest)
  const source = sourceOf(words)
  if (typeof source === "string") return yield* mistake(source)
  const { key: k, where } = yield* callKey(yield* whereOf(shared), key)
  const m = definitionOf(where, t)
  if (m !== undefined && receives(m))
    return yield* mistake(`${shownTarget(t)} receives elements while it runs: receiving methods cannot be called from the command line yet (call it over HTTP, its body NDJSON)`)
  if (verb === "trigger" && m !== undefined && streams(m))
    return yield* mistake(`${shownTarget(t)} streams, so it cannot be triggered (its elements need a caller): call it instead`)
  const body = yield* textOf(source, "the argument")
  const headers: Record<string, string> = { "content-type": "application/json", "idempotency-key": k,
    ...(verb === "trigger" ? { prefer: "respond-async" } : {}), ...(Option.isSome(at) ? { "trigger-at": at.value.toISOString() } : {}) }
  return yield* keyedRetry(k, exchange(where, pathOf(t), { body, headers, ...(verb === "trigger" ? { keeps: "a call triggered" } : {}) },
    (r) => answer(where, r, hintOf(where, t), verb === "trigger" ? t : undefined)))
})
