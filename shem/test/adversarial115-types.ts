// Adversarial compile-time checks, pass 115 (a type-safety review, under decision 297): decision 303's noted case, then
// a linked child under a pattern key. Type-only: every check is inside a function never called. A plain line that errors is a correct program the types reject; a
// `@ts-expect-error` line, a wrong program they accept, or a correct one they reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, ShemProvider } from "../src/shem/index.js"

// (1: noted, not a bug under 297; decision 303's cheap fix. A method handled by an invocation child is one of the
// actor's slots, so a pattern key of the children that covers its name is refused as decision 301 refuses a covered
// literal child: `call("wait", …)` typed as the pattern's child, and at run time the slot `wait` was the method's ("no
// actor for p115.wait"). The rule, every shape: `properties/types-slots.ts`, `methods`.)
const P115 = Actor.define("p115", { methods: { go: { argument: Schema.Number }, wait: { result: Schema.String }, 0: {} } })
const F115 = Actor.define("f115", { methods: { m: { argument: Schema.Number, result: Schema.Number } } })
const patW = <S,>(s: S): Record<`w${string}`, S> => ({ wx: s })
const patS = <S,>(s: S): Record<string, S> => ({ x: s })
const patN = <S,>(s: S): Record<number, S> => ({ 1: s })
const either = <A, B>(a: A, b: B): A | B => [a, b][0]!
// @ts-expect-error the method wait, handled by an invocation child, is covered by a pattern key beside it in children
export const patternBesideMethod115 = () => Actor.implement(P115)({
  children: patW(Child.one(F115.methods.m)),
  methods: { go: ({ call }) => [call("wait", 1, Actor.upsert(F115)())], wait: Child.invocation(P115.methods.wait, {}), 0: () => [] }
})
// @ts-expect-error the method wait is covered by `string`
export const stringBesideMethod115 = () => Actor.implement(P115)({
  children: patS(Child.one(F115.methods.m)),
  methods: { go: () => [], wait: Child.invocation(P115.methods.wait, {}), 0: () => [] }
})
// @ts-expect-error the method 0 is covered by a number index
export const numberBesideMethod115 = () => Actor.implement(P115)({
  children: patN(Child.one(F115.methods.m)),
  methods: { go: () => [], wait: () => [], 0: Child.invocation(P115.methods[0], {}) }
})
// @ts-expect-error one member of the children's union covers wait
export const unionBesideMethod115 = () => Actor.implement(P115)({
  children: either({ k: Child.one(F115.methods.m) }, patW(Child.one(F115.methods.m))),
  methods: { go: () => [], wait: Child.invocation(P115.methods.wait, {}), 0: () => [] }
})
// (controls before decision 313, which refuses them too: a method handled in one turn is no slot; a pattern that does
// not cover the name)
// @ts-expect-error children: the key `w${string}` is not a string literal (decision 313)
export const oneTurnBesidePattern115 = () => Actor.implement(P115)({
  children: patW(Child.one(F115.methods.m)),
  methods: { go: ({ call }) => [call("wait", 1, Actor.upsert(F115)())], wait: ({ succeed }) => [succeed("w")], 0: () => [] }
})
// @ts-expect-error children: the key `w${string}` is not a string literal (decision 313)
export const uncoveredBesidePattern115 = () => Actor.implement(P115)({
  children: patW(Child.one(F115.methods.m)),
  methods: { go: () => [], wait: () => [], 0: Child.invocation(P115.methods[0], {}) }
})

// (2: T1. "The compiler rejects: a missing `startWith` for a linked child" (the guide, Checked at compile time). Under a
// pattern key the types saw only the pattern, whose index signature `startWith: {}` fits, so the program below compiled
// with no `startWith` entry for the child `ca` the record holds; hosted on memory, the actor's start crashed ("a handler
// crashed: TypeError: d.startWith[name] is not a function") and its linked child never started. The keys a pattern
// record holds are known only at run time, so the types cannot ask for their entries: decision 306 refuses a linked
// child under a pattern key in the types, as decision 301 refuses a covered literal; the node built without its entry
// is still refused when built ("the linked child ca has no startWith entry", internal/node.ts, `make`), a backstop.
// Every shape: `properties/types-slots.ts`, `starts`.)
const Y115 = Actor.define("y115", { methods: { s: { argument: Schema.Number, result: Schema.Number } } })
const y115 = Actor.implement(Y115)({ methods: { s: ({ argument, succeed }) => [succeed(argument + 1)] } })
const patC = <S,>(s: S): Record<`c${string}`, S> => ({ ca: s })
const D115 = Actor.define("d115", { methods: { go: { result: Schema.String } } })
export const linkedUnderPattern115 = () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  // @ts-expect-error refused (decision 313): the linked child under the pattern key `c${string}` cannot have its startWith checked
  const d115 = Actor.implement(D115)({ children: patC(Child.linked(Y115.methods.s)), startWith: {}, methods: { go: ({ succeed }) => [succeed("went")] } })
  const c = yield* Actor.client(D115)().pipe(Effect.provide(ShemProvider.host(d115, y115).pipe(Layer.provideMerge(ShemProvider.memory))))
  return yield* c.go()
})))
// (with the held key's entry too: the types cannot tell it is the key the record holds)
// @ts-expect-error refused (decision 313): the linked child under the pattern key `c${string}` cannot have its startWith checked
export const linkedUnderPatternStarted115 = () => Actor.implement(D115)({
  children: patC(Child.linked(Y115.methods.s)),
  startWith: { ca: () => ({ to: Actor.upsert(Y115)(), argument: 1 }) },
  methods: { go: ({ succeed }) => [succeed("went")] }
})
// (a number index, `string`, and one member of a union of records)
// @ts-expect-error refused (decision 313): the linked child under the pattern key `number`
export const linkedUnderNumber115 = () => Actor.implement(D115)({ children: patN(Child.linked(Y115.methods.s)), methods: { go: ({ succeed }) => [succeed("went")] } })
// @ts-expect-error refused (decision 313): the linked child under the pattern key `string`
export const linkedUnderString115 = () => Actor.implement(D115)({ children: patS(Child.linked(Y115.methods.s)), methods: { go: ({ succeed }) => [succeed("went")] } })
// @ts-expect-error refused (decision 313): one member of the union holds a linked child under `c${string}`
export const linkedUnderUnion115 = () => Actor.implement(D115)({ children: either({ k: Child.one(Y115.methods.s) }, patC(Child.linked(Y115.methods.s))), methods: { go: ({ succeed }) => [succeed("went")] } })
// (controls before decision 313, which refuses them too: a linked child at a literal key beside a pattern of another
// kind; a pattern of a non-linked child)
// @ts-expect-error children: the key `c${string}` is not a string literal (decision 313)
export const linkedBesidePattern115 = () => Actor.implement(D115)({
  children: Object.assign({ k: Child.linked(Y115.methods.s) }, patC(Child.one(Y115.methods.s))),
  startWith: { k: () => ({ to: Actor.upsert(Y115)(), argument: 1 }) },
  methods: { go: ({ succeed }) => [succeed("went")] }
})
// @ts-expect-error children: the key `c${string}` is not a string literal (decision 313)
export const oneUnderPattern115 = () => Actor.implement(D115)({ children: patC(Child.one(Y115.methods.s)), methods: { go: ({ succeed }) => [succeed("went")] } })
