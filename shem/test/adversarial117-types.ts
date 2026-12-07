// Adversarial compile-time checks, pass 117 (a type-safety review, under decision 297): a linked child under a pattern
// key, hidden by the number index's two spellings. Type-only: every check is inside a function never called. A plain
// line that errors is a correct program the types reject; a `@ts-expect-error` line, a wrong program they accept, or a
// correct one they reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Schema } from "effect"
import { Actor, Child } from "../src/shem/index.js"

// (1: T1. "The compiler rejects: … a linked child under a pattern key" (the guide, Checked at compile time; decision
// 306), and "Where the two slots differ in kind (a linked and an unlinked child, a `one` and a `many`) the slot is
// never, and the types refuse the record where it is given" (the guide, on records joined by `Object.assign`). A number
// index and a `` `${number}` `` pattern name the same keys at run time. Joined, the number index's record first, an
// unlinked child under `number` and a linked one under `` `${number}` `` compiled with no `startWith`, and
// `Actor.implement` threw when it built them ("the linked child 3 has no startWith entry", the backstop in
// internal/node.ts, `make`). `Keyed` respells both keys as `` `${number}` ``, and the two collapsed into one key whose
// slot read as the number index's unlinked child alone; the record read by the pattern itself gives never.
// `LinkedPatternKeys` now reads the record's own keys too. Every shape: `properties/types-slots.ts`, `starts`, the
// `${number}` pattern and records of a related pattern, joined in both orders.)
const Y117 = Actor.define("y117", { methods: { s: { argument: Schema.Number, result: Schema.Number } } })
const D117 = Actor.define("d117", { methods: { go: { result: Schema.String } } })
const patN = <S,>(s: S): Record<number, S> => ({ 1: s })
const patT = <S,>(s: S): Record<`${number}`, S> => ({ 3: s })
// @ts-expect-error refused (decision 313): a linked child under `${number}` beside an unlinked number index
export const numberThenTemplate117 = () => Actor.implement(D117)({ children: Object.assign(patN(Child.one(Y117.methods.s)), patT(Child.linked(Y117.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313): the same beside a many
export const manyThenTemplate117 = () => Actor.implement(D117)({ children: Object.assign(patN(Child.many(Y117.methods.s)), patT(Child.linked(Y117.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313): three records joined
export const threeJoined117 = () => Actor.implement(D117)({ children: Object.assign(patN(Child.one(Y117.methods.s)), patN(Child.one(Y117.methods.s)), patT(Child.linked(Y117.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused (decision 313), at a node too
export const atRequest117 = () => Child.request(Y117.methods.s, { children: Object.assign(patN(Child.one(Y117.methods.s)), patT(Child.linked(Y117.methods.s))) })
// @ts-expect-error refused (decision 313), in an invocation child
export const atInvocation117 = () => Actor.implement(D117)({ methods: { go: Child.invocation(D117.methods.go, { children: Object.assign(patN(Child.one(Y117.methods.s)), patT(Child.linked(Y117.methods.s))) }) } })
// (and, the guide's refusal of slots that differ in kind: a `one` under one spelling and a `many` under the other)
// @ts-expect-error refused (decision 313): the slot reads as never
export const oneThenMany117 = () => Actor.implement(D117)({ children: Object.assign(patN(Child.one(Y117.methods.s)), patT(Child.many(Y117.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })

// (controls: unlinked children under both spellings; a linked literal beside them)
// @ts-expect-error children: the key `${number}` is not a string literal (decision 313)
export const unlinkedSpellings117 = () => Actor.implement(D117)({ children: Object.assign(patN(Child.one(Y117.methods.s)), patT(Child.one(Y117.methods.s))), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error children: the key `${number}` is not a string literal (decision 313)
export const linkedBeside117 = () => Actor.implement(D117)({
  children: Object.assign({ k: Child.linked(Y117.methods.s) }, patN(Child.one(Y117.methods.s)), patT(Child.one(Y117.methods.s))),
  startWith: { k: () => ({ to: Actor.upsert(Y117)(), argument: 1 }) },
  methods: { go: ({ succeed }) => [succeed("x")] }
})
