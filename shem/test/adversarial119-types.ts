// Adversarial compile-time checks, pass 119 (a type-safety review, under decision 297): children keyed by `string`
// whose child `uses` a value. Type-only: every check is inside a function never called. A plain line that errors is a
// correct program the types reject; a `@ts-expect-error` line, a wrong program they accept, or a correct one they
// reject at a documented limit.
// (Since decision 313 a children record's keys are string literals: each record below keyed by a pattern, a number or
// `string` is refused where it is given, whatever else it holds; these regressions now check that refusal.)
import { Effect, Schema } from "effect"
import { Actor, Child, Fn, TestRuntime } from "../src/shem/index.js"

// (1: T1. The guide, Checked at compile time, lists among the refusals "a `uses` that the child's ancestors do
// not provide". Children keyed by `string` (`Record<string, Child.one(R)>`, a pattern the guide names beside
// `` `c${string}` `` and a number index) whose child `R` uses `cfg` compiled with no `provides`, at the actor and in
// an invocation child alike, and a `provides` given was refused as an unknown key. On `TestRuntime` the child then
// read `provided.cfg`, typed `{ readonly k: number }`, as undefined: `provided.cfg.k` threw. `UsedBy` in internal/node.ts
// read children keyed by `string` as using nothing (it stood for children not declared, `Slots` itself); it now reads
// the index slot's child's `uses`, and nothing only for `Slots`, whose child is `any`. A pattern key, a number index
// and a literal key were refused already. Every shape: `properties/types-slots.ts`, `provided` (144 programs; 16 holes
// and 16 over-refusals against the old types, none after). Since decision 313 every such record is refused where it
// is given, with or without `provides`.)
const G119 = Fn.define("g119", { argument: Schema.Number, result: Schema.Number })
const D119 = Actor.define("d119", { methods: { go: { result: Schema.String } } })
const cfg119: Fn.Token<{ readonly k: number }> = {}
const usesR119 = Child.caller(G119, { uses: { cfg: cfg119 }, on: { start: ({ provided }) => { provided.cfg.k.toFixed(); return [] } } })
const usesM119 = Child.mode({ uses: { cfg: cfg119 }, on: { start: ({ provided }) => { provided.cfg.k.toFixed(); return [] } } })
const patS119 = <S,>(s: S): Record<string, S> => ({ x1: s })
const patSE119 = <S,>(s: S): Record<string & {}, S> => ({ x1: s })
// @ts-expect-error refused: the child under `string` uses cfg, which the actor does not provide
export const unprovided119 = () => Actor.implement(D119)({ children: patS119(Child.one(usesR119)), methods: { go: ({ call, succeed }) => [call("x1", 1), succeed("x")] } })
// @ts-expect-error refused: a `many` slot
export const unprovidedMany119 = () => Actor.implement(D119)({ children: patS119(Child.many(usesR119)), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused: a modes case
export const unprovidedModes119 = () => Actor.implement(D119)({ children: patS119(Child.modes({ a: usesM119 })), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused: under `string & {}`
export const unprovidedBranded119 = () => Actor.implement(D119)({ children: patSE119(Child.one(usesR119)), methods: { go: ({ succeed }) => [succeed("x")] } })
// @ts-expect-error refused: in an invocation child
export const unprovidedInvocation119 = () => Actor.implement(D119)({ methods: { go: Child.callee(D119.methods.go, { children: patS119(Child.one(usesR119)) }) } })
// @ts-expect-error refused: cfg provided at another type
export const wrongType119 = () => Actor.implement(D119)({ children: patS119(Child.one(usesR119)), provides: () => ({ cfg: { k: "1" } }), methods: { go: ({ succeed }) => [succeed("x")] } })
// (controls: provided, at the actor and in an invocation child, which runs with `provided.cfg` as given; a `string`
// record of a child using nothing, and no children at all, need no `provides`)
export const provided119 = () => {
  // @ts-expect-error children: the key `string` is not a string literal (decision 313)
  const d = Actor.implement(D119)({ children: patS119(Child.one(usesR119)), provides: () => ({ cfg: { k: 1 } }), methods: { go: ({ call, succeed }) => [call("x1", 1), succeed("x")] } })
  const rt = new TestRuntime().register(d).provide(G119, (n) => ({ ok: true, result: n }))
  return rt.messageClient(D119, rt.create(D119)())(Actor.messages(D119).go())
}
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const providedInvocation119 = () => Actor.implement(D119)({ methods: { go: Child.callee(D119.methods.go, { children: patS119(Child.many(usesR119)), provides: () => ({ cfg: { k: 1 } }), on: { start: ({ call }) => [call("x1", 1)] } }) } })
// @ts-expect-error children: the key `string` is not a string literal (decision 313)
export const usingNothing119 = () => Actor.implement(D119)({ children: patS119(Child.one(G119)), methods: { go: ({ succeed }) => [succeed("x")] } })
export const noChildren119 = () => Actor.implement(D119)({ methods: { go: ({ succeed }) => [succeed("x")] } })
void Effect
