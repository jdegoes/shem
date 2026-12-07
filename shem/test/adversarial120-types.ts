// Adversarial compile-time checks, pass 120 (a type-safety review, under decision 297): a `done` handler for children
// keyed by `string`. Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject; a `@ts-expect-error` line, a wrong program they accept.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"

// (1: T1. Decision 263: "`done` for a modes slot whose every mode is an inline Schema (which never ends) is not
// offered, and refused when built." Children keyed by `string` (`Record<string, Child.modes({ a: Schema.Number })>`)
// were offered `done` for every key, at the actor, in an invocation child, a request node and a mode node alike, and
// the build then threw "on.done.x1 would never run". `DoneChildren` in internal/implement.ts read any `string`-keyed
// record as children not declared (`Slots` itself) and offered every key; it now reads the index slot, as `UsedByIndex`
// does, and offers none where that slot is such a modes slot. A literal key and a pattern key were refused already.
// Every shape: `properties/types-slots.ts`, `dones` (120 programs; 8 holes against the old types, none after).)
const G120 = Fn.define("g120", { argument: Schema.Number, result: Schema.Number })
const D120 = Actor.define("d120", { methods: { go: { result: Schema.String } } })
const patS120 = <S,>(s: S): Record<string, S> => ({ x1: s })
const patSE120 = <S,>(s: S): Record<string & {}, S> => ({ x1: s })
const inline120 = () => Child.modes({ a: Schema.Number, b: Schema.String })
export const actor120 = () => Actor.implement(D120)({
  children: patS120(inline120()), methods: { go: ({ succeed }) => [succeed("x")] },
  // @ts-expect-error refused: every mode of x1 is a Schema, which never ends
  on: { done: { x1: () => [] } }
})
export const branded120 = () => Actor.implement(D120)({
  children: patSE120(inline120()), methods: { go: ({ succeed }) => [succeed("x")] },
  // @ts-expect-error refused: under `string & {}`
  on: { done: { x1: () => [] } }
})
export const invocation120 = () => Actor.implement(D120)({
  methods: { go: Child.invocation(D120.methods.go, {
    children: patS120(inline120()),
    // @ts-expect-error refused: in an invocation child
    on: { start: ({ succeed }) => [succeed("y")], done: { x1: () => [] } } }) }
})
// @ts-expect-error refused: in a request node
export const request120 = () => Child.request(G120, { children: patS120(inline120()), on: { done: { x1: () => [] } } })
// @ts-expect-error refused: in a mode node
export const mode120 = () => Child.mode({ children: patS120(inline120()), on: { done: { x1: () => [] } } })
// (controls: a modes slot with a mode node beside a Schema, a `one` and a `many` under `string` are offered `done`, and
// build; children not declared are offered every key)
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const mixed120 = () => Actor.implement(D120)({
  children: patS120(Child.modes({ a: Schema.Number, b: Child.mode({}) })), methods: { go: ({ succeed }) => [succeed("x")] },
  on: { done: { x1: () => [] } }
})
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const one120 = () => Actor.implement(D120)({ children: patS120(Child.one(G120)), methods: { go: ({ succeed }) => [succeed("x")] }, on: { done: { x1: () => [] } } })
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const many120 = () => Child.mode({ children: patSE120(Child.many(G120)), on: { done: { x1: () => [] } } })
