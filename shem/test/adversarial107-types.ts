// Adversarial compile-time checks, pass 107: type-safety holes the requirements property
// (test/properties/types-requirements.ts) found. Type-only: every check is inside a function never called. A plain
// line that errors is a correct program the types reject.
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, ShemProvider, Call, Mode } from "../src/shem/index.js"

const F107 = Fn.define("f107", { argument: Schema.String, result: Schema.Number })
const G107 = Fn.define("g107", { argument: Schema.String, result: Schema.Number })
const f107 = Fn.implement(F107)((s) => Effect.succeed(s.length))
const Self107 = Actor.define("self107", { methods: { go: { result: Schema.Number } } })
type ManyOf107<X extends Parameters<typeof Call.many>[0]> = ReturnType<typeof Call.many<X>>

// (1: the cases of `Child.modes` typed as a union of records request nothing. `Child.modes` maps its cases with
// `{ [K in keyof Cs]: Norm<Cs[K]> }`, which distributes over the union, giving `Modes<A | B>`; `SlotChild`
// (internal/requirements.ts, and its twin in internal/node.ts) reads a modes slot as `Cs[keyof Cs]`, and `keyof (A | B)` is
// the keys every member shares, here none. So `host` needs neither function, though `Actor.permissions` lists the
// case the run time holds, and its request fails when the mode is entered. Decision 290's fix for children
// (`NoInferU`, read member by member) did not reach the cases. The same reading leaves no `done` or `yielded` entry
// for the slot: a correct handler is refused.)
export const unionModesCases107 = (cases: { x: typeof F107 } | { y: typeof G107 }) => {
  const self = Actor.implement(Self107)({ modes: cases, methods: { go: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the mode entered calls F107 or G107, and no Layer implements them
  const l: Layer.Layer<Actor.AvailableOf<typeof Self107>, never, ShemProvider.ShemProvider> = ShemProvider.host(self)
  return l
}
export const unionModesCasesDone107 = (cases: { x: typeof F107 } | { y: typeof G107 }) => Actor.implement(Self107)({
  modes: cases,
  // rejects a correct program: the mode x ends with F107's result, y with G107's
  on: { response: { x: ({ response }) => Exit.isSuccess(response) ? [] : [], y: ({ response }) => Exit.isSuccess(response) ? [] : [] } },
  methods: { go: ({ succeed }) => [succeed(1)] }
})
// (and what a case `uses` is not checked: the mode x reads `provided.cfg`, which nothing provides, so it is undefined
// when x is entered; the same case alone, `Child.modes({ x: usesCfg107 })`, is refused)
declare const cfg107: Fn.Token<{ readonly k: number }>
const usesCfg107 = Mode.make({ uses: { cfg: cfg107 }, on: { start: ({ provided }) => { provided.cfg.k.toFixed(); return [] } } })
export const unionModesCasesUses107 = (cases: { x: typeof usesCfg107 } | { y: typeof G107 }) =>
  // @ts-expect-error the mode x uses cfg, which the actor does not provide
  Actor.implement(Self107)({ modes: cases, methods: { go: ({ succeed }) => [succeed(1)] } })

// (2: children typed by an interface are refused: `Actor.implement`, `Child.callee`, `Call.handled` and
// `Mode.make` bound their children by `Slots`, `Readonly<Record<string, Slot>>` (internal/node.ts), and an interface
// has no implicit index signature, so `Kids107` is "not assignable to type 'Readonly<Record<string, Slot>>'". The
// same record as a type alias is taken, and the run time reads both alike.)
interface Kids107 { readonly a: ManyOf107<typeof F107> }
export const interfaceChildren107 = (kids: Kids107) =>
  // @ts-expect-error a documented limit (decision 291): children typed by an interface are refused; use a type alias
  Actor.implement(Self107)({ calls: kids, methods: { go: ({ succeed }) => [succeed(1)] } })
export const interfaceChildrenAlias107 = (kids: { readonly a: ManyOf107<typeof F107> }) => {
  // (the same record as a type alias: taken, and it needs F107)
  const self = Actor.implement(Self107)({ calls: kids, methods: { go: ({ succeed }) => [succeed(1)] } })
  const l: Layer.Layer<Actor.AvailableOf<typeof Self107>, never, ShemProvider.ShemProvider> = ShemProvider.host(self).pipe(Layer.provide(f107))
  return l
}

// (3: a request (or mode) node whose children are keyed by a pattern cannot be a child. `Call.one`, `Call.many`
// and `Call.linked` take `AnyDef & { role: "request" }` (`RequestInput`, internal/node.ts), and `Child.modes` a mode
// or request alike; `Def`'s `outputs` is compared with `Ctx<any, any> & Ops<any, any>` both ways (method
// bivariance), and for children keyed by a pattern `Ops`'s `enter` (its `K extends ModeChildren<S>`, `C extends
// SureCases<CasesOf<Keyed<S>[K]>>`) relates in neither direction, so the node is "not assignable to parameter of
// type 'RequestInput'". The same children at the actor or in an invocation child are taken, as is a literal key.)
export const patternRequest107 = (kids: Record<`a${string}`, ManyOf107<typeof F107>>) =>
  // @ts-expect-error a documented limit (decision 291): a request node with pattern-keyed children is no child
  Call.one(Call.handled(Self107.methods.go, { calls: kids }))
export const patternMode107 = (kids: Record<`a${string}`, ManyOf107<typeof F107>>) =>
  // @ts-expect-error a documented limit (decision 291): a mode with pattern-keyed children is no case
  Actor.implement(Self107)({ modes: { k: Mode.make({ calls: kids }) }, methods: { go: ({ succeed }) => [succeed(1)] } })

// (4: `Call.handled` of a choice of definitions (`c ? F : G`) is refused: it takes `d: Definition<Sg>`, and
// TypeScript infers `Sg` from the first member alone (`Definition` is invariant in it), so the second is "not
// assignable to parameter of type 'Definition<Sig<"f107", …>>'". Decision 253 gives `Call.handled` of a definition
// typed as a union one node type (as `Fn.Definition<A | B>` builds), and an inline `Call.one(c ? F : G)` builds.)
export const requestOfChoice107 = (c: boolean) =>
  // rejects a correct program: a request to whichever function the choice names
  Call.handled(c ? F107 : G107, {})
