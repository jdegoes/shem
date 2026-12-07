// Adversarial compile-time checks, pass 99: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Schema } from "effect"
import { Actor } from "../src/shem/index.js"

// Metadata an application declares on every signature, as the guide's example does: once `Meta.Signature`
// has a key, it is a weak type (every key optional).
declare module "../src/shem/Meta.js" {
  interface Signature {
    readonly retry99?: { readonly retries?: number }
  }
}

// (1: an actor spec written in a variable, one of whose methods' `meta` fails `Meta.Signature` only by
// TypeScript's weak-type rule (a misspelled key inside a namespace, `retires` for `retries`, or a key
// `Meta.Signature` does not declare), does not satisfy `S extends ActorSpec`, so `Actor.define`'s `S` falls
// back to the constraint `ActorSpec`; the spec is then checked against `Readonly<Record<string, SignatureSpec>>`,
// a relation through an index signature that skips the weak-type rule, so the call compiles. The definition
// comes out as `ActorDefinition<N, void, Readonly<Record<string, SignatureSpec>>>`: the misspelling is accepted,
// `ExactMeta` never sees the spec, and every method name, argument and result is lost (any method name
// type-checks, and each takes and returns void). The same spec written inline, or a function's spec in a
// variable, is refused.)
export const specVariableFallsBackToConstraint99 = () => {
  const misspelled = {
    methods: { m: { argument: Schema.String, result: Schema.Number, meta: { retry99: { retires: 3 } } } }
  }
  // @ts-expect-error a misspelled key in a method's meta ("retires" is not a key of retry99)
  const A = Actor.define("a99", misspelled)
  const undeclared = {
    methods: { m: { argument: Schema.String, result: Schema.Number, meta: { retyr99: { retries: 3 } } } }
  }
  // @ts-expect-error a key Meta.Signature does not declare in a method's meta ("retyr99")
  const B = Actor.define("b99", undeclared)
  return [A, B]
}
