// Adversarial compile-time checks, pass 114 (a type-safety review, under decision 297): decision 301's refusal and pass
// 113's `ActorWithMethod`, then the client forms, receipts, Http, MCP, tools and providers' `serve`. Type-only: every
// check is inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept, or a correct one they reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Invocation, ShemProvider } from "../src/shem/index.js"

// (1: T1. A receipt is data, rebuilt from its parts (decision 271: "a receipt rebuilt from its parts (stored columns, a
// decoded Struct)"), and `Invocation.attach(D)` types its call by the receipt's own `method`. On memory and SQLite the
// re-attached call was decoded by the method its handle was submitted with, while its form and type came from the
// receipt's: the program below compiles, and `label`, typed as a string, was 7, the count's result ("TypeError:
// label.toUpperCase is not a function"). The provider now attaches a receipt only to an invocation of its own method
// (and actor type); one holding another's handle ends interrupted, as a handle never submitted does
// (internal/local.ts, `LocalSystem.attach`). The run-time oracle, every shape: `properties/receipt-parts.ts` (64
// cases; 48 failed before the fix).)
const R114 = Actor.define("r114", { methods: { count: { result: Schema.Number }, label: { result: Schema.String } } })
const r114 = Actor.implement(R114)({ methods: { count: ({ succeed }) => [succeed(7)], label: ({ succeed }) => [succeed("seven")] } })
export const receiptOfAnotherMethod114 = () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const c = yield* Actor.client(R114)()
  const counted = yield* c.count.submit()
  const stored = { actor: { actor: counted.actor.actor, key: counted.actor.key }, method: "label", handle: counted.handle }
  const receipt = Schema.decodeUnknownSync(Invocation.receiptSchema(R114.methods.label))(stored)
  const label: string = yield* yield* Invocation.attach(R114)(receipt)
  return label.toUpperCase()
})).pipe(Effect.provide(ShemProvider.host(r114).pipe(Layer.provideMerge(ShemProvider.memory)))))

// (Noted, not a bug under 297: a pattern-keyed children record (`` Record<`w${string}`, … > ``) beside a method `wait`
// handled by an invocation child compiles `call("wait", …)` as a call of the pattern's child; at run time the slot
// `wait` is the method's, and the call is a defect ("no actor for p114.wait"). It is decision 300's documented class:
// "`call` with a pattern key the record doesn't hold". Pass 115 refuses it, decision 301's rule extended to such methods:
// `adversarial115-types.ts`.)
const P114 = Actor.define("p114", { methods: { go: { argument: Schema.Number }, wait: { result: Schema.String } } })
const F114 = Actor.define("f114", { methods: { m: { argument: Schema.Number, result: Schema.Number } } })
const pat114 = <S,>(s: S): Record<`w${string}`, S> => ({ wx: s })
// @ts-expect-error the method wait, handled by an invocation child, is covered by a pattern key beside it in children
export const patternBesideMethod114 = () => Actor.implement(P114)({
  children: pat114(Child.one(F114.methods.m)),
  methods: { go: ({ call }) => [call("wait", 1, Actor.upsert(F114)())], wait: Child.invocation(P114.methods.wait, {}) }
})
