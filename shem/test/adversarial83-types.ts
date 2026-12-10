// Adversarial compile-time checks, pass 83: type-safety holes an adversarial read found, to become regressions.
// Type-only: every check is inside a function never called. Each `@ts-expect-error` names a wrong program that
// compiles; each line marked "rejects a correct program" fails to compile.
// (1: `Actor.tool`'s one signature, decision 265, infers its options from one member of a union; 2: `UsesOf` drops a
// child's need when the node's `uses` is keyed by an index signature)
import { Layer, Schema } from "effect"
import { Actor, Fn, Call, Method } from "../src/shem/index.js"

const Approver83 = Actor.define("approver83", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Boolean } } })
type Approver83Id = Actor.Id<"approver83", typeof Approver83>

// 1. Options that are one of two forms (bound, or renamed) are what the runtime reads (`options.to ? … : …`,
//    `options.name ?? method.name`), and the overloads before decision 265 took them (their catch-all), but the mapped
//    options parameter infers O from the union's first member, so the other member is refused.
export const conditionalOptions83 = (c: boolean, id: Approver83Id) =>
  // rejects a correct program: either form is an option Actor.tool takes
  Actor.tool(Approver83.methods.approve, c ? { to: id } : { name: "check" })
export const unionOptions83 = (options: { readonly to: Approver83Id } | { readonly name: "check" }) =>
  // rejects a correct program: either member is an option Actor.tool takes
  Actor.tool(Approver83.methods.approve, options)

// (and how such options read: each member as the runtime reads it, so the name may be either and the tool possibly bound)
export const unionReading83 = (c: boolean, id: Approver83Id) => {
  const t = Actor.tool(Approver83.methods.approve, c ? { to: id } : { name: "check" })
  // @ts-expect-error the tool is named "check" when the second form is taken
  const n: "approve" = t.name
  return n
}
// a union whose first member fits the whole union: O was inferred from that member, the tool typed as named for it
export const unionFirstFits83 = (options: { readonly to: Approver83Id } | { readonly to: Approver83Id; readonly name: "check" }) => {
  // @ts-expect-error the tool is named "check" when the second member is given
  const n: "approve" = Actor.tool(Approver83.methods.approve, options).name
  return n
}
// options that may be undefined (a helper's `options?`): the optional parameter's `| undefined` inferred O from the
// object alone, so the tool was typed surely bound and named, though without options it is unbound and the method's
// (possibly bound, Fn.toolkit takes it, refused when built if not, decision 263)
type NotBound83<N extends string> = { readonly "Fn.toolkit's method tools are bound (Actor.tool(method, { to }))": N }
export const maybeOptions83 = (options?: { readonly to: Approver83Id; readonly name: "check" }) => {
  const t = Actor.tool(Approver83.methods.approve, options)
  // @ts-expect-error without options the tool is named "approve"
  const n: "check" = t.name
  // @ts-expect-error without options the tool is unbound: possibly bound, as decision 263 types it
  const b: true | undefined = t.bound
  return [n, b]
}
// (and the forms the signatures keep: a misspelled key in a variable, or in one member of a union, is refused)
export const misspelledVariable83 = (id: Approver83Id) => {
  const options = { to: id, nmae: "check" }
  // @ts-expect-error "nmae" is not an option
  return Actor.tool(Approver83.methods.approve, options)
}
export const misspelledMember83 = (c: boolean, id: Approver83Id) => {
  const options = c ? { to: id, nmae: "check" } : { name: "other" }
  // @ts-expect-error "nmae" is not an option
  return Actor.tool(Approver83.methods.approve, options)
}
// a helper generic over options bound by its constraint stays surely bound, so Fn.toolkit takes it
export const genericBound83 = <O extends { readonly to: Approver83Id }>(options: O) => {
  const { handlers } = Fn.toolkit(Actor.tool(Approver83.methods.approve, options))
  const bound: [Extract<Layer.Services<typeof handlers>, NotBound83<string>>] extends [never] ? true : false = true
  return bound
}
export const noOptions83 = () => {
  const t = Actor.tool(Approver83.methods.approve, undefined)
  const n: "approve" = t.name
  const b: false | undefined = t.bound
  return [n, b, Actor.tool(Approver83.methods.approve).name satisfies "approve"]
}

// 2. A node whose `uses` is a record (`keyof U` is `string`) passes on whatever its children need, `Lacking` reading
//    by key, but `UsesOf` picks the children's requirements by `Extract<keyof U, keyof UsedBy<S>>`, which is never for
//    `string`: the child's narrower need is dropped, so a value it does not take is provided to it.
const F83 = Fn.define("f83", { argument: { n: Schema.Number }, result: Schema.Number })
const Go83 = Actor.define("go83", { methods: { go: { result: Schema.Number } } })
declare const exact83: Fn.Token<"a">
const requiresExact83 = Call.handled(F83, { uses: { cfg: exact83 }, on: { start: () => [] } })
export const recordUses83 = (uses: Record<string, Fn.Token<string>>) => {
  const go = Method.implement(Go83.methods.go)({ uses, calls: { m: Call.one(requiresExact83) }, on: { start: ({ succeed }) => [succeed(1)] } })
  // @ts-expect-error the child needs cfg to be "a": the string "x" provided reaches it
  Actor.implement(Go83)({ provides: () => ({ cfg: "x" }), methods: { go } })
  // (what fits both builds)
  return Actor.implement(Go83)({ provides: () => ({ cfg: "a" as const }), methods: { go } })
}
// the same through a node in between: its parent must give the child's "a"
export const recordUsesBetween83 = (uses: Record<string, Fn.Token<string>>) => {
  const mid = Call.handled(F83, { uses, calls: { r: Call.one(requiresExact83) }, on: { start: () => [] } })
  // @ts-expect-error the grandchild needs cfg to be "a"
  Method.implement(Go83.methods.go)({ calls: { m: Call.one(mid) }, provides: () => ({ cfg: "x" }), on: { start: ({ succeed }) => [succeed(1)] } })
  return Method.implement(Go83.methods.go)({ calls: { m: Call.one(mid) }, provides: () => ({ cfg: "a" as const }), on: { start: ({ succeed }) => [succeed(1)] } })
}
