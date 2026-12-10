// Adversarial compile-time checks, pass 120 (a type-safety review, under decision 297): a `done` handler for children
// keyed by `string`. Type-only: every check is inside a function never called. A plain line that errors is a correct
// program the types reject; a `@ts-expect-error` line, a wrong program they accept.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Schema } from "effect"
import { Actor, Fn, Call, Method, Mode } from "../src/shem/index.js"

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
// (since decision 373 modes are the machine's own `modes` table, keyed by string literals, and each mode that can end
// has its own `on.response.<mode>`: a mode written as a Schema has none, at the actor, in a method's machine, a handled
// call and a mode alike; the same programs under children keyed by `string` are gone with the `Child.modes` slot)
const cases120 = { a: Schema.Number, b: Schema.String }
export const actor120 = () => Actor.implement(D120)({
  modes: cases120, methods: { go: ({ succeed }) => [succeed("x")] },
  // @ts-expect-error refused: the mode a is a Schema, which never ends
  on: { response: { a: () => [] } }
})
export const invocation120 = () => Actor.implement(D120)({
  methods: { go: Method.implement(D120.methods.go)({
    modes: cases120,
    // @ts-expect-error refused: in a method's machine
    on: { start: ({ succeed }) => [succeed("y")], response: { a: () => [] } } }) }
})
export const request120 = () => Call.handled(G120, { modes: cases120,
  // @ts-expect-error refused: in a handled call
  on: { response: { a: () => [] } } })
export const mode120 = () => Mode.make({ modes: cases120,
  // @ts-expect-error refused: in a mode
  on: { response: { a: () => [] } } })
// (controls: a mode written as Mode.make beside a Schema ends, and is offered its response; a `one` and a `many` under
// `string` are refused, as any children so keyed)
export const mixed120 = () => Actor.implement(D120)({
  modes: { a: Schema.Number, b: Mode.make({}) }, methods: { go: ({ succeed }) => [succeed("x")] },
  on: { response: { b: () => [] } }
})
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const one120 = () => Actor.implement(D120)({ calls: patS120(Call.one(G120)), methods: { go: ({ succeed }) => [succeed("x")] }, on: { response: { x1: () => [] } } })
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const many120 = () => Mode.make({ calls: patSE120(Call.many(G120)), on: { response: { x1: () => [] } } })
