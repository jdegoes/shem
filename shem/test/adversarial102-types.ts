// Adversarial compile-time checks, pass 102: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject.
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

// (1: a linked child keyed by a number (`{ 0: Child.linked(F) }`) needs no `startWith`: `LinkedChildren` maps
// `keyof S & string`, which drops the number key 0, so `StartWithKey` is never and `startWith` is not required.
// At runtime the slot is "0" (`Object.entries`), and the engine's `begin` calls `d.startWith!["0"]!(state)`: a
// TypeError when the actor starts. And the right program, with its `startWith`, is refused as an excess key.
// Since decision 313 a number key is refused; the same child under the string "0" needs its `startWith`.)
export const numericLinked102 = () => {
  const F = Fn.define("f102a", { argument: { n: Schema.Number }, result: Schema.Number })
  const A = Actor.define("a102a", { methods: { go: { result: Schema.Number } } })
  // @ts-expect-error children: the key 0 is not a string literal (decision 313)
  const refused = Actor.implement(A)({ children: { 0: Child.linked(F) }, startWith: { 0: () => ({ n: 1 }) }, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the linked child "0" has no startWith
  const wrong = Actor.implement(A)({ children: { "0": Child.linked(F) }, methods: { go: ({ succeed }) => [succeed(1)] } })
  const right = Actor.implement(A)({
    children: { "0": Child.linked(F) },
    startWith: { 0: () => ({ n: 1 }) },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
  return [refused, wrong, right]
}

// (2: a child or a mode keyed by a number, or by a string enum's member, is named at run time by its string, as a
// method is (decision 283), but the slot types keep the key's own type: `CallableChildren`, `ModeChildren`,
// `DoneChildren` and `enter`'s cases are `keyof S & string`, which drops a number key, and an enum key stays the
// enum type, which the string "price" does not fit. So such a child cannot be called, entered or awaited, though
// `call("0", ...)`, `call("price", ...)` and `enter("mode", "idle", ...)` all run. Since decision 313 a number key
// is refused, so the child and the case are keyed "0" and "1".)
enum Slot102 { Price = "price", Mode = "mode", Idle = "idle" }
export const slotKeys102 = () => {
  const F = Fn.define("f102b", { argument: Schema.Number, result: Schema.String })
  const A = Actor.define("a102b", { methods: { go: { result: Schema.Number } } })
  const numeric = Actor.implement(A)({
    children: { "0": Child.one(F), m: Child.modes({ "1": Schema.Number }) },
    on: {
      start: ({ call, enter }) => [
        call("0", 1),
        enter("m", "1", 3)
      ],
      done: {
        0: () => []
      }
    },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
  const enumKeyed = Actor.implement(A)({
    children: { [Slot102.Price]: Child.one(F), [Slot102.Mode]: Child.modes({ [Slot102.Idle]: Schema.Number }) },
    on: {
      start: ({ call, enter }) => [
        call("price", 1),
        enter(Slot102.Mode, "idle", 1)
      ]
    },
    methods: { go: ({ succeed }) => [succeed(1)] }
  })
  return [numeric, enumKeyed]
}

// (3: a child that shares its name with a method handled by an invocation child is refused (`SharedNames`), but
// compared by key type: a child keyed 1 and a method keyed "1" (or the other way) do not meet in `Extract`, though
// both are the actor's slot "1" at run time, where `Actor.implement` throws. Since decision 313 the child's key is a
// string: a method keyed 1 still meets it.)
export const sharedNumericName102 = () => {
  const F = Fn.define("f102c", { result: Schema.Number })
  const A = Actor.define("a102c", { methods: { 1: { result: Schema.Number } } })
  // @ts-expect-error the child "1" shares its name with the method 1, handled by an invocation child
  const a = Actor.implement(A)({
    children: { "1": Child.one(F) },
    methods: { "1": Child.invocation(A.methods[1], { on: { start: ({ succeed }) => [succeed(1)] } }) }
  })
  // @ts-expect-error the same, spelled the other way
  const b = Actor.implement(A)({
    children: { "1": Child.one(F) },
    methods: { 1: Child.invocation(A.methods[1], { on: { start: ({ succeed }) => [succeed(1)] } }) }
  })
  return [a, b]
}

// (4: every client form lets an argument that takes nothing (void, or undefined: `Voidish`) be left out, but
// `Fn.intercept`'s `call`, the implementation called with an argument of the interceptor's own, is typed
// `(argument: Sg["argument"])`, so for a `Schema.Undefined` argument `call()` is refused. At runtime it calls
// the implementation with undefined, which the argument takes.)
export const interceptCall102 = () => {
  const F = Fn.define("f102d", { argument: Schema.Undefined, result: Schema.Number })
  return Fn.intercept(F, (_argument, _next, call) => call())
}
