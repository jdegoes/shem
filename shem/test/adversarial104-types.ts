// Adversarial compile-time checks, pass 104: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

// (1: children typed by a template-literal pattern (`Record<`p${number}`, …>`, its names partly known, and not
// refused as `Record<string, Slot>` is) end as their own key at run time: child "p1" ending runs `done.p1` with its
// outcome. But the handler's `input` is `never`: the `done` / `yielded` tables map over the pattern, contextual
// typing instantiates `K` with the property's name, "p1", and `By<…, "child", KeyString<K>>` (internal/implement.ts)
// extracts the members whose `child` is "p1", which the input's `child: `p${number}`` is not.)
// Since decision 313 such a record is refused where it is given.
export const patternKeys104 = () => {
  const Ticks = Fn.define("ticks104a", { argument: Schema.Number, yields: Schema.String, result: Schema.Number })
  const A = Actor.define("a104a", { methods: { go: { result: Schema.Number } } })
  const kids: Record<`p${number}`, ReturnType<typeof Child.many<typeof Ticks>>> = { p1: Child.many(Ticks) }
  // @ts-expect-error children: the key `p${number}` is not a string literal (decision 313)
  return Actor.implement(A)({ children: kids, methods: { go: ({ succeed }) => [succeed(1)] } })
}

// (2: a child keyed by a numeric constant or a numeric enum's member (`[k]`, `[N.P]`) is the slot "0" at run time,
// and `client(F)` routes to it (decision 286); but its `done` / `yielded` handler written under the same computed
// key has no contextual type (`input` is implicitly any): the tables map over the keys' strings ("0"), and a
// computed name typed `0` or `N.P`, a number, is not assignable to "0", so TypeScript finds no property for it.
// Written as `0:` it builds; at run time all three are "0".)
// Since decision 313 a number key is refused, under a constant or a numeric enum's member alike.
enum N104 { Price, Ticks }
export const numericKeys104 = () => {
  const Price = Fn.define("price104b", { argument: Schema.Number, result: Schema.Number })
  const Ticks = Fn.define("ticks104b", { argument: Schema.Number, yields: Schema.String, result: Schema.Number })
  const A = Actor.define("a104b", { methods: { go: { result: Schema.Number } } })
  const k = 0
  // @ts-expect-error children: the key 0 is not a string literal
  const byConstant = Actor.implement(A)({ children: { [k]: Child.one(Price) }, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error children: the key 0 is not a string literal
  const byEnum = Actor.implement(A)({ children: { [N104.Price]: Child.one(Price), [N104.Ticks]: Child.one(Ticks) }, methods: { go: ({ succeed }) => [succeed(1)] } })
  const inInvocation = Actor.implement(A)({
    methods: {
      // @ts-expect-error children: the key 0 is not a string literal
      go: Child.invocation(A.methods.go, { children: { [N104.Price]: Child.one(Price) } })
    }
  })
  return [byConstant, byEnum, inInvocation]
}
