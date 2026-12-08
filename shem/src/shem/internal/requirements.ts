/**
 * What an actor may request, computed from its implementation's types: the
 * functions it calls and the actors it creates, through every child actor,
 * mode and invocation child, transitively. Calls to other actors' methods
 * need no handler (the provider routes them by actor id).
 */
import type { ActorId } from "./actor.js"
import type { Signature } from "./function.js"
import type { CaseOf, Def, Many, Modes, One } from "./node.js"
import type { ActorImpl } from "./implement.js"

/** `any` children (an invocation child typed from context, with none of its
 *  own) contribute nothing. */
type IsAny<T> = 0 extends 1 & T ? true : false
// (each member of children typed as a union of records, `cond ? { g: … } : {}`: either may be the one)
type ChildDefs<S> = IsAny<S> extends true ? never : string extends keyof S ? never : S extends unknown ? { [K in keyof S]: SlotChild<S[K]> }[keyof S] : never
// (each member of a slot typed as a union, `cond ? Child.one(F) : Child.many(F)`: either may be the one)
type SlotChild<Sl> = Sl extends One<infer C, any> ? C : Sl extends Many<infer C> ? C : Sl extends Modes<infer Cs> ? CaseOf<Cs> : never
/** What lies deeper than the types read, as a request no Layer provides (rather than nothing needed). */
interface TooDeep { readonly kind: "function"; readonly owner: ""; readonly name: "children nest deeper than Shem's types read (12 levels): flatten them"; readonly argument: unknown; readonly result: unknown; readonly error: unknown; readonly yields: unknown; readonly receives: unknown }

/** The signatures a node and its descendants request. */
export type RequestsOf<C, Depth extends unknown[] = []> = Depth["length"] extends 12 ? (C extends Def<any, any> ? TooDeep : never)
  : C extends Def<infer Sp, infer S>
    ? (Sp["role"] extends "request" ? Sp["sig"] : never) | RequestsOf<ChildDefs<S>, [...Depth, unknown]> | (IsAny<C> extends true ? never : UnknownChildrenOf<S>)
    : never

// (the invocation children among each method's implementation, which may be a union: `cond ? child : turn`)
export type MethodDefs<MI> = { [K in keyof MI]: Extract<MI[K], Def<any, any>> }[keyof MI]

/** Function requests: the owner is "" and the name is not a creation. */
/** Function requests: the owner is "" and the name is neither a creation nor a
 *  core capability (`shem.`: timers and the like, which every provider supplies). */
export type FunctionRequirements<Sg> = Sg extends unknown ? (IsFunctionRequirement<Sg> extends true ? Sg : never) : never
// (told by the signature's kind, a literal every definition fixes: a test on names would not decide when
// a helper's names are generic)
// (a signature known only at runtime, an MCP tool's, has no kind: a function if its owner may be "")
type IsFunctionRequirement<Sg> = Sg extends { readonly kind?: infer K; readonly owner: infer O }
  ? (unknown extends K ? ("" extends O ? true : false) : [K] extends ["function" | undefined] ? ("function" extends K ? true : false) : false) : false
/** Creation requests: the actor definitions created. */
// (only a signature whose kind says so: `Actor.create` always sets it, a hand-written one never does)
export type CreationRequirements<Sg> = Sg extends { readonly kind?: infer K; readonly result: infer R } ? (unknown extends K ? never : [K] extends ["create" | undefined] ? ("create" extends K ? (R extends ActorId<any, infer D> ? D : never) : never) : never) : never

// (the parts read structurally: matching `ActorImpl<any, …>` would compare the handlers' contexts)
// (an implementation typed without its children, `Actor.AnyImplementation<D>` as an annotation, has requests
// not known: a requirement no Layer provides, not none; as a bound, `I` keeps the implementation's type)
// (and one without the `_methods` key, `Omit<…, "_methods">`: its methods' requests are not known either)
export type AllRequests<I> = I extends { readonly role: "actor"; readonly children: infer S; readonly _methods?: infer MI }
  ? ("_methods" extends keyof I ? RequestsOf<ChildDefs<S> | MethodDefs<MI>> | UnknownChildrenOf<S> : UnknownRequests)
  : I extends { readonly role: "actor" } ? UnknownRequests : never
interface UnknownRequests { readonly kind: "function"; readonly owner: ""; readonly name: "this implementation's requests are not known: keep its type (a bound, <I extends Actor.AnyImplementation<D>>, not an annotation)"; readonly argument: unknown; readonly result: unknown; readonly error: unknown; readonly yields: unknown; readonly receives: unknown }
// (children whose names are not known, an implementation annotated with `Slots` for its children (a record given
// with keys that are not literals is refused where it is given, decision 313): what they request is not known
// either, so a requirement no Layer provides)
type UnknownChildrenOf<S> = IsAny<S> extends true ? never : string extends keyof S ? UnknownChildren : never
interface UnknownChildren { readonly kind: "function"; readonly owner: ""; readonly name: "the children's names are not known (a conditional record?): give one record of slots"; readonly argument: unknown; readonly result: unknown; readonly error: unknown; readonly yields: unknown; readonly receives: unknown }
