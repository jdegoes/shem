// Adversarial compile-time checks, pass 88: type-safety holes an adversarial read found (decision 271).
// Type-only: every check is inside a function never called. Each line marked "rejects a correct program" fails to
// compile while the hole is open; each `@ts-expect-error` is unused while it is open.
// (1: `Invocation.attach(D)`'s result (`AttachReceipt` in internal/launch.ts) reads the receipt's signature from its
// optional `_sig` alone (`R extends Receipt<infer Sg>`), though the parameter takes a receipt without one: a receipt
// rebuilt from its stored parts (`{ actor, method, handle }`, as a Struct of `Actor.idSchema` and a method literal
// decodes it) infers `Signature`, whose name indexes no method, so the call is `never`: it cannot be run, and it
// passes for anything. The runtime attaches by the receipt's own `method`.)
import { Effect, Schema } from "effect"
import { Actor, Invocation } from "../src/shem/index.js"

const Desk88 = Actor.define("desk88", { methods: { count: { result: Schema.Number }, label: { result: Schema.String, error: Schema.Literal("bad") } } })

// 1. A receipt rebuilt from its parts, re-attached
export const rebuiltReceipt88 = (id: Actor.Id<"desk88">, handle: string, json: unknown) => Effect.gen(function* () {
  const call = yield* Invocation.attach(Desk88)({ actor: id, method: "count", handle })
  // rejects a correct program: the call is count's, an Effect of a number
  const n: number = yield* call
  // @ts-expect-error the call is count's, an Effect, not a string
  const wrong: string = yield* Invocation.attach(Desk88)({ actor: id, method: "count", handle })
  const Stored = Schema.Struct({ actor: Actor.idSchema(Desk88), method: Schema.Literal("label"), handle: Schema.String })
  const again = yield* Invocation.attach(Desk88)(Schema.decodeUnknownSync(Stored)(json))
  // @ts-expect-error the call is label's, which may fail with "bad", not count's (an Effect that cannot fail)
  const asCount: Effect.Effect<number> = again
  return [n, wrong, asCount]
})
