// Adversarial compile-time checks, pass 116 (a type-safety review, under decision 297): a linked child hidden by a slot
// typed never. Type-only: every check is inside a function never called. A plain line that errors is a correct program
// the types reject; a `@ts-expect-error` line, a wrong program they accept, or a correct one they reject at a
// documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Schema } from "effect"
import { Actor, Child } from "../src/shem/index.js"

// (1: T1. "The compiler rejects: … a linked child under a pattern key" (the guide, Checked at compile time; decision
// 306). The guide joins a pattern-keyed record with other children by `Object.assign`, which TypeScript types as the
// records' intersection. Joined with an unlinked record under the same pattern, under `string`, or under a pattern
// that covers it (`` `ca${string}` `` inside `` `c${string}` ``), the linked child's slot read as `One<…, false> &
// One<…, true>`, which TypeScript reduces to never; `IsLinked<never>` is never, so decision 306's refusal did not see
// it, and indexing the key set by the narrower pattern intersected the broader one's entry into it. The programs
// compiled with no `startWith`, and `Actor.implement` threw when it built them ("the linked child cab has no
// startWith entry", the backstop in internal/node.ts, `make`). `LinkedPatternKeys` now filters keys with `as` and
// counts a pattern's slot typed never as one that may hold a linked child. Every shape: `properties/types-slots.ts`,
// `starts`, its record's type.)
const Y116 = Actor.define("y116", { methods: { s: { argument: Schema.Number, result: Schema.Number } } })
const D116 = Actor.define("d116", { methods: { go: { result: Schema.String } } })
const patC = <S,>(s: S): Record<`c${string}`, S> => ({ cx: s })
const patCA = <S,>(s: S): Record<`ca${string}`, S> => ({ cab: s })
const patS = <S,>(s: S): Record<string, S> => ({ sx: s })
const patN = <S,>(s: S): Record<number, S> => ({ 1: s })
const patN2 = <S,>(s: S): Record<number, S> => ({ 2: s })
// @ts-expect-error refused (decision 313): beside an unlinked record of the same pattern, the linked child's slot is never
export const samePattern116 = () => Actor.implement(D116)({ children: Object.assign(patC(Child.one(Y116.methods.s)), patC(Child.linked(Y116.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313): under a pattern an unlinked record's broader pattern covers
export const narrowerPattern116 = () => Actor.implement(D116)({ children: Object.assign(patC(Child.one(Y116.methods.s)), patCA(Child.linked(Y116.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313): the same, the linked record given first
export const narrowerFirst116 = () => Actor.implement(D116)({ children: Object.assign(patCA(Child.linked(Y116.methods.s)), patC(Child.one(Y116.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313): beside an unlinked `string` record
export const besideString116 = () => Actor.implement(D116)({ children: Object.assign(patS(Child.one(Y116.methods.s)), patC(Child.linked(Y116.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313): a number index beside an unlinked number index
export const besideNumber116 = () => Actor.implement(D116)({ children: Object.assign(patN(Child.one(Y116.methods.s)), patN2(Child.linked(Y116.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313), at a node too
export const atRequest116 = () => Child.request(Y116.methods.s, { children: Object.assign(patC(Child.one(Y116.methods.s)), patCA(Child.linked(Y116.methods.s))) })

// (2: noted, not a bug under 297: TypeScript's own typing of `Object.assign`, whose intersection claims the overwritten
// key holds both children. Two records joined that both hold `k`, an unlinked and a linked child: `k` read as never,
// so no `startWith` was asked for, and `Actor.implement` threw when it built the program. Refused now, cheaply, as a
// key holding two children of slots that differ in kind (`NeverSlots`); the guide asks for a key of each child's own.)
// @ts-expect-error refused: the key k holds two children
export const overwritten116 = () => Actor.implement(D116)({ children: Object.assign({ k: Child.one(Y116.methods.s) }, { k: Child.linked(Y116.methods.s) }), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused: the key k holds two children, a `one` and a `many`
export const overwrittenMany116 = () => Actor.implement(D116)({ children: Object.assign({ k: Child.one(Y116.methods.s) }, { k: Child.many(Y116.methods.s) }), methods: { go: ({ succeed }) => [succeed("x")] } })

// (controls: unlinked records under overlapping patterns; a linked literal beside a pattern; disjoint literal keys)
// @ts-expect-error children: the key `ca${string}` is not a string literal (decision 313)
export const unlinkedPatterns116 = () => Actor.implement(D116)({ children: Object.assign(patC(Child.one(Y116.methods.s)), patCA(Child.one(Y116.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error children: the key `c${string}` is not a string literal (decision 313)
export const linkedBesidePattern116 = () => Actor.implement(D116)({
  children: Object.assign({ k: Child.linked(Y116.methods.s) }, patC(Child.one(Y116.methods.s))),
  startWith: { k: () => ({ to: Actor.upsert(Y116)(), argument: 1 }) },
  methods: { go: ({ succeed }) => [succeed("x")] }
})
export const disjointKeys116 = () => Actor.implement(D116)({
  children: Object.assign({ k: Child.one(Y116.methods.s) }, { j: Child.linked(Y116.methods.s) }),
  startWith: { j: () => ({ to: Actor.upsert(Y116)(), argument: 1 }) },
  methods: { go: ({ succeed }) => [succeed("x")] }
})
