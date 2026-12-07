// Adversarial compile-time checks, pass 87: type-safety holes an adversarial read found (decision 270).
// Type-only: every check is inside a function never called. Each line marked "rejects a correct program" fails to
// compile while the hole is open.
// (1: `Invocation.attach(D)` infers one signature `Sg` from its receipt (`AttachReceipt` in internal/launch.ts), so a
// receipt of one of several methods (`Receipt<A> | Receipt<B>`, as a conditional submit or a union of
// `receiptSchema`s decodes) infers the first member's and is refused, though the runtime attaches by the receipt's
// own method name; the message form (`MessageClient`) reads a union of messages member by member.)
import { Effect, Schema } from "effect"
import { Actor, Invocation } from "../src/shem/index.js"

const Desk87 = Actor.define("desk87", { methods: { count: { result: Schema.Number }, label: { result: Schema.String, error: Schema.Literal("bad") } } })

// 1. A receipt of one of two methods of one actor type, re-attached
export const unionReceipt87 = (c: Actor.Client<typeof Desk87>, either: boolean, json: unknown) => Effect.gen(function* () {
  const r = either ? yield* c.count.submit() : yield* c.label.submit()
  // rejects a correct program: the receipt is of count or of label, both Desk87's; attaching gives one of their calls
  const call = yield* Invocation.attach(Desk87)(r)
  const Receipts = Schema.Union([Invocation.receiptSchema(Desk87.methods.count), Invocation.receiptSchema(Desk87.methods.label)])
  // rejects a correct program: a stored receipt decoded as one of the two methods'
  const again = yield* Invocation.attach(Desk87)(Schema.decodeUnknownSync(Receipts)(json))
  return [call, again]
})
