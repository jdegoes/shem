// Adversarial compile-time checks, pass 121 (a type-safety review, under decision 297): a key written `__proto__`.
// Type-only: every check is inside a function never called. A plain line that errors is a correct program the types
// reject; a `@ts-expect-error` line, a wrong program they accept. (The run time's backstop, and the runs that showed
// the hole, are in adversarial121-proto.ts.)
import { Schema } from "effect"
import { Actor, Child, Fn } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

// (1: T1. In an object literal, a key written `__proto__` (`{ __proto__: Child.one(G) }`) sets the record's
// prototype and holds no entry, but TypeScript types it as an entry. Children so written compiled: the types counted
// the child and its function as a need, `call("__proto__", 1)` and `done.__proto__` type-checked. At run time the
// host never saw the need (its function had "no implementation"), or, with the function needed elsewhere, the call
// went out through the prototype and its `done` never ran: the invocation hung. At `Actor.implement` the record's
// spread dropped the child altogether. The same held for a `Child.modes` case so written, and for a method so
// written in `Actor.define`, which was dropped silently (decision 265 refuses a method named `__proto__` only as an
// own key): `client.__proto__()` typed as a call crashed. `LiteralKeysOnly` in internal/node.ts now refuses the key
// `__proto__` at every site that takes children (and modes' cases), and `Actor.define`'s types refuse a method so
// named. TypeScript types `{ ["__proto__"]: x }` (an own entry) alike, so that spelling is refused too: give the
// child another key. Every shape: `properties/types-slots.ts`, `literal-only` (both spellings × 7 sites).)
const G121 = Fn.define("g121", { argument: Schema.Number, result: Schema.Number })
const D121 = Actor.define("d121", { methods: { go: { result: Schema.Number } } })
// @ts-expect-error refused: a key __proto__ at the actor
export const atActor121 = () => Actor.implement(D121)({
  children: { __proto__: Child.one(G121) },
  methods: { go: ({ succeed }) => [succeed(1)] }
})
export const atInvocation121 = () => Actor.implement(D121)({
  // @ts-expect-error refused: in an invocation child, where `call` and `done` read it as a child
  methods: { go: Child.invocation(D121.methods.go, {
    children: { __proto__: Child.one(G121) },
    on: { start: ({ call }) => [call("__proto__", 1)], done: { __proto__: ({ input, succeed }) => input.ok ? [succeed(input.result)] : [] } } }) }
})
// @ts-expect-error refused: in a request node
export const atRequest121 = () => Child.request(G121, { children: { __proto__: Child.one(G121) } })
// @ts-expect-error refused: in a mode node
export const atMode121 = () => Child.mode({ children: { __proto__: Child.many(G121) } })
// @ts-expect-error refused: in Core.request
export const atCoreRequest121 = () => Core.request(G121, { children: { __proto__: Child.one(G121) } })
// @ts-expect-error refused: in Core.invocation
export const atCoreInvocation121 = () => Core.invocation(D121.methods.go, { children: { __proto__: Child.one(G121) } })
// @ts-expect-error refused: a modes case
export const atModes121 = () => Child.modes({ __proto__: Child.mode({ result: Schema.String }), idle: Schema.Null })
// @ts-expect-error refused: computed, it is an entry, but TypeScript types it alike (an over-refusal, by design)
export const computed121 = () => Child.request(G121, { children: { ["__proto__"]: Child.one(G121) } })
// accepted: any other key
export const other121 = () => Child.request(G121, { children: { proto: Child.one(G121) } })
// @ts-expect-error refused: a method written __proto__ (decision 265), which the literal dropped
export const method121 = () => Actor.define("m121", { methods: { __proto__: { result: Schema.Number }, other: { result: Schema.Number } } })
// accepted: a method named like another Object member
export const constructor121 = () => Actor.define("c121", { methods: { constructor: { result: Schema.Number } } })

// (2: T1, the same class. A `uses` record written `{ __proto__: token }` used nothing at run time, while the types had
// the node use a value under `__proto__`, asked its ancestors to provide it (`provides: () => ({ __proto__: … })`,
// which lost it too) and typed `scope.__proto__` as that value: the child read its scope's prototype, and
// `scope.__proto__.k`, typed number, was undefined. `UsesKeys` in internal/node.ts refuses the key at
// `Child.invocation`, `Child.request`, `Child.mode`, `Core.request` and `Core.invocation`. Every shape:
// `properties/types-slots.ts`, `scopes` (the key it is used under × slot × provides × site).)
const cfg121: Fn.Token<{ readonly k: number }> = {}
// @ts-expect-error refused: a uses key __proto__ in a mode node
export const usesMode121 = () => Child.mode({ uses: { __proto__: cfg121 }, on: { start: ({ scope }) => { void scope; return [] } } })
// @ts-expect-error refused: in a request node
export const usesRequest121 = () => Child.request(G121, { uses: { __proto__: cfg121 } })
// @ts-expect-error refused: in Core.request
export const usesCore121 = () => Core.request(G121, { uses: { __proto__: cfg121 } })
// accepted: any other key
export const usesOther121 = () => Child.request(G121, { uses: { cfg: cfg121 } })
