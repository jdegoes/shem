/**
 * Adversarial checks, pass 128 (the type-safety review's run-time side, under decision 297). A function's Layer
 * (`Fn.implement`, and `Fn.intercept` over one) kept every service it was built with, the idempotency key included,
 * and gave them to each call over the call's own. A Layer built inside a region with a key (`Effect.provide(f)` under
 * `Idempotency.withIdempotencyKey("outer")`) so gave every call the key "outer": the implementation read it in place
 * of its invocation's (G7: "in an implementation: const key = yield* Effect.service(Idempotency.IdempotencyKey)",
 * the guide's Idempotency keys), and `Policy.retry`'s attempts, "each attempt with a key derived from the call's
 * key", all read "outer". Every shape (implementation, wrapping, how it is called, the key it was built under):
 * `properties/build-context.ts`.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Effect, Schedule, Schema } from "effect"
import { Fn, Idempotency, Policy } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

// it answers the key it reads
const Key = Fn.define("adv128key", { result: Schema.String })
const key = Fn.implement(Key)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => String(k)))

await check("ADV128-T1 an implementation whose Layer was built under one key reads the key of the call made with another (it read the build's)", async () => {
  const seen = await Effect.runPromise(Effect.gen(function* () {
    const c = yield* Fn.client(Key)
    return yield* c().pipe(Idempotency.withIdempotencyKey("inner"))
  }).pipe(Effect.provide(key), Idempotency.withIdempotencyKey("outer")))
  if (seen !== "inner") throw new Error(`the implementation read the key ${seen}`)
})

await check("ADV128-T2 the same through Fn.intercept", async () => {
  const seen = await Effect.runPromise(Effect.gen(function* () {
    const c = yield* Fn.client(Key)
    return yield* c().pipe(Idempotency.withIdempotencyKey("inner"))
  }).pipe(Effect.provide(Fn.intercept(Key, (_argument, next) => next)(key)), Idempotency.withIdempotencyKey("outer")))
  if (seen !== "inner") throw new Error(`the implementation read the key ${seen}`)
})

// it fails until its third attempt, and keeps the key of each
const attempts: Array<string> = []
const Flaky = Fn.define("adv128flaky", { result: Schema.String, error: Schema.Literal("again") })
const flaky = Fn.implement(Flaky)(() => Effect.flatMap(Effect.service(Idempotency.IdempotencyKey), (k) => {
  attempts.push(String(k))
  return attempts.length < 3 ? Effect.fail("again" as const) : Effect.succeed(String(k))
}))

await check("ADV128-T3 Policy.retry's attempts each read their own key, derived from the call's, wherever the Layer was built (each read the build's)", async () => {
  await Effect.runPromise(Effect.gen(function* () {
    const c = yield* Fn.client(Flaky)
    return yield* c().pipe(Policy.retry(Schedule.recurs(3)), Idempotency.withIdempotencyKey("base"))
  }).pipe(Effect.provide(flaky), Idempotency.withIdempotencyKey("outer")))
  if (attempts.length !== 3 || attempts[0] !== "base" || new Set(attempts).size !== 3 || attempts.includes("outer"))
    throw new Error(`the attempts read ${JSON.stringify(attempts)}`)
})

if (failed) process.exit(1)
