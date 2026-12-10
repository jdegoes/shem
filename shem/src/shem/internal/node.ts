/**
 * Actor implementations as trees of child actors.
 *
 * An actor's state is a tree. The root is the actor itself; below it are
 * child actors, each an actor type of its own (state, decide, evolve,
 * outputs) composed in by one of four operators: `one`, `linked`, `many`,
 * `modes`. A child actor plays one of three roles:
 *
 *   invocation  handles one invocation of one of the actor's methods,
 *               for as long as it lasts (its caller is a client or an actor)
 *   request     an invocation the actor made of a function or of another
 *               actor's method, for as long as it lasts
 *   mode        one state of the actor's state machine; entering one mode
 *               ends the others
 *
 * Every turn processes one message; every message is one fact; every output
 * is built by a typed operation. Every value that is stored, logged or sent
 * has a Schema.
 */
import { checkJson, fromJson, toJson } from "./json.js"
import { Schema } from "effect"
import type { ActorId, ArgsAll, ArgumentsOfSigs, TakesAny, Voidish } from "./actor.js"
import { definitionOfId } from "./actor.js"
import type { Definition, Incoming, IsMethod, Outcome, Outgoing, PureSchema, Signature, Token } from "./function.js"
import { isDefinition } from "./function.js"
import { refName } from "./path.js"

// ---------------------------------------------------------------- specs

export type Role = "actor" | "invocation" | "request" | "mode"
/** All of a node type's types in one record, assembled by the constructors. */
export interface Spec {
  readonly role: Role
  readonly sig: Signature     // invocation: the method; request: what is called; mode: its input
  readonly state: unknown
  readonly decision: unknown
  readonly result: unknown    // what `succeed` ends my own invocation with
  readonly error: unknown     // what `fail` ends it with
  readonly emit: unknown      // what `emit` passes on
  readonly uses: unknown      // what I take from my ancestors
  readonly provides: unknown  // what I give my descendants
  readonly serving: unknown   // actor: { [method]: Signature }, methods handled by invocation child actors
  readonly turns: unknown     // actor: { [method]: Signature }, methods handled in one turn
  readonly self: unknown      // actor: its definition (so `self` is typed by it)
}

/** How decisions are stored in the log. */
export interface Codec { readonly encode: (x: unknown) => unknown; readonly decode: (x: unknown) => unknown }
export const schemaCodec = (s: Schema.Top): Codec => ({
  encode: (v: unknown) => toJson(s, v),
  decode: (v: unknown) => fromJson(s, v)
})

/** A node type: decide / evolve / outputs over its own state, with children. */
export interface Def<Sp extends Spec, S extends Slots> {
  readonly _spec?: Sp // phantom
  readonly role: Sp["role"]
  readonly name: string                          // actor: definition name
  readonly target?: Definition<Signature>        // invocation, request: the method or function
  readonly children: S                           // includes invocation slots, by method name
  readonly served: ReadonlyArray<string>         // methods handled by invocation child actors
  readonly turns: Readonly<Record<string, Definition<Signature>>> // methods handled in one turn
  readonly schemas: { readonly state: Schema.Top; readonly result: Schema.Top; readonly error: Schema.Top; readonly emit: Schema.Top }
  readonly decisions: Codec
  // Method syntax (bivariant) on purpose: every node type is then assignable to
  // `AnyDef`. Users never write a Def; the typed configs they write are strict.
  init?(input: never): Sp["state"]
  // (each a method, bivariant as `init` is: a node whose state is never, an invocation of a method taking never that
  // keeps its argument, is still a node, adversarial pass 108)
  readonly startWith?: Partial<Record<string, StartFrom<Sp["state"]>>>
  /** (the machine layer, decision 373) the Schema of the argument a node that declares a state remembers beside it */
  readonly remembers?: Schema.Top
  /** (the machine layer) `startWith` reads the node's argument, not its state */
  readonly startsFromArgument?: true
  provides?(ctx: Ctx<Sp, S>): Sp["provides"]
  decide(ctx: Ctx<Sp, S> & { readonly input: In<Sp, S> }): Sp["decision"] | undefined
  evolve?(state: Sp["state"], decision: Sp["decision"], ctx: Ctx<Sp, S>): Sp["state"]
  outputs?(ctx: Ctx<Sp, S> & { readonly decision: Sp["decision"] } & Ops<Sp, S>): ReadonlyArray<Out>
}
export type AnyDef = Def<any, any>
/** How a linked child starts from its parent's state (a method's parameter: bivariant). */
type StartFrom<V> = { start(state: V): unknown }["start"]
export type SpecOf<C> = C extends Def<infer Sp, any> ? Sp : never

// ---------------------------------------------------------------- composition

export interface One<C extends AnyDef, Req extends boolean> { readonly kind: "one"; readonly def: C; readonly required: Req }
export interface Many<C extends AnyDef> { readonly kind: "many"; readonly def: C }
export interface Modes<Cs extends Record<string, AnyDef>> { readonly kind: "modes"; readonly cases: Cs }
export type Slot = One<AnyDef, boolean> | Many<AnyDef> | Modes<Record<string, AnyDef>>
export type Slots = Readonly<Record<string, Slot>>

/** A child may be a node type, or written inline: a function or method means
 *  "a request to it whose elements go to my `yielded` handler and whose end
 *  goes to my `done` handler"; a Schema (in `modes`) means "a mode whose
 *  state is that Schema, entered with its value". */
// (a mode's Schema is stored with the node: one needing services would fail every turn)
export type ChildInput = AnyDef | Definition<any> | PureSchema
// (one node type, over the whole signature, as `Call.handled` gives since decision 253: a helper generic over a
// signature declares an inline child (decision 263); a definition typed `Fn<A | B>` is refused where it is called,
// as `call`, `request(F)` and `startWith` read a union signature across its members)
export type Norm<C> = C extends Definition<infer Sg> ? RelayDef<Sg> : C extends AnyDef ? C : C extends Schema.Top ? ModeDef<C["Type"]> : never
type RelayDef<Sg extends Signature> = Def<MkSpec<"request", Sg, null, Sg["emits"], Sg["result"], Sg["error"], Sg["emits"], {}, {}>, {}>
type ModeSig<T> = { readonly name: ""; readonly owner: ""; readonly argument: T; readonly result: never; readonly error: never; readonly emits: never; readonly receives: never }
type ModeDef<T> = Def<MkSpec<"mode", ModeSig<T>, T, never, never, never, never, {}, {}>, {}>

const isDef = (x: unknown): x is AnyDef => typeof x === "object" && x !== null && "decide" in x && "role" in x
const norm = (c: ChildInput): AnyDef => (isDef(c) ? c : isDefinition(c) ? relay(c) : modeOf(c as Schema.Top))
type M = { input: { _tag: string; value?: unknown } }
/** A request with no behavior of its own: it passes elements up, and its
 *  callee's ending (result, error, interruption) becomes its own. */
// (the element wrapped as its decision: an undefined element, a void stream's, is an element, not "no decision")
const relay = (d: Definition<Signature>): AnyDef => make("request", {
  target: d, decision: Schema.Struct({ value: d.schemas.emits }), emit: d.schemas.emits,
  decide: ({ input }: M) => (input._tag === "Received" ? { value: input.value } : undefined),
  outputs: ({ decision, emit }: { decision: { value: unknown }; emit: (v: unknown) => Out }) => [emit(decision.value)]
})
// (marked: a mode that only holds data never ends, so a `done` for a slot of only such modes never runs, decision 263)
const inlineModes = new WeakSet<AnyDef>()
const modeOf = (s: Schema.Top): AnyDef => { const d = make("mode", { state: s, init: (x: unknown) => x }); inlineModes.add(d); return d }
/** Whether a node is a mode written inline as a Schema (data only: no handlers, no children, it never ends). */
export const isInlineMode = (d: AnyDef): boolean => inlineModes.has(d)

/** A child `call` starts: a request (a function's or a method's definition, or a request node). */
// (a mode or an invocation node in a `one` or `many` would never start: `call` takes only requests, `enter` only
// modes slots, `startWith` only linked ones; refused, in the types and when built, as `linked` refuses them)
type RequestInput = Definition<any> | (AnyDef & { readonly role: "request" })
const requestOnly = (what: string, c: ChildInput): AnyDef => {
  const def = norm(c)
  if (def.role !== "request") throw new Error(`Call.${what}: its call is a request (a function's or a method's), started with call; this is ${/^[aeiou]/.test(def.role) ? "an" : "a"} ${def.role}, which would never start`)
  return def
}
/** At most one child actor, started with `call`. */
export const one = <C extends RequestInput>(c: C): One<Norm<C>, false> => ({ kind: "one", def: requestOnly("one", c as ChildInput), required: false }) as never
/** Exactly one child actor, linked: started with its parent (see `startWith`);
 *  if it ends, its parent ends too. */
// (a request only: a linked child is opened, as a request, with its parent; a mode or an invocation node is not)
export const linked = <C extends Definition<any> | (AnyDef & { readonly role: "request" })>(c: C): One<Norm<C>, true> => {
  const def = norm(c as ChildInput)
  if (def.role !== "request") throw new Error(`Call.linked: a linked call is a request (a function's or a method's); this is ${/^[aeiou]/.test(def.role) ? "an" : "a"} ${def.role}`)
  return { kind: "one", def, required: true } as never
}
/** Any number of child actors, keyed by invocation id. */
export const many = <C extends RequestInput>(c: C): Many<Norm<C>> => ({ kind: "many", def: requestOnly("many", c as ChildInput) }) as never
/** (internal) The slot of a method's invocation children, which `Actor.implement` builds: unchecked. */
export const servedSlot = (def: AnyDef): Many<AnyDef> => ({ kind: "many", def }) as never
/** The modes of a state machine: exactly one active at a time, or none; move with `enter`. */
// (each case a mode or a request: an invocation node, entered, would serve no caller)
// (each case under a string literal key, decision 313; not inferred from the check: cases typed as a union of records are
// inferred whole, and checked member by member, which `NoInfer<A | B>` is not)
export const modes = <Cs extends Record<string, Definition<any> | PureSchema | (AnyDef & { readonly role: "mode" | "request" })>>(cases: Cs & LiteralKeysOnly<NoInferU<Cs>, "modes: the case", "give each mode its own key">): Modes<{ [K in keyof Cs]: Norm<Cs[K]> }> => {
  refusePrototypeKey("modes", cases)
  for (const [k, c] of Object.entries(cases)) if (norm(c as ChildInput).role === "invocation") throw new Error(`modes: the case ${k} is a method's machine (an invocation); a mode is a Mode.make, a Schema or a call`)
  // (a case written as its data's Schema is that mode's state, kept as JSON: refused as a handler-written state is, decision 257)
  for (const [k, c] of Object.entries(cases)) if (Schema.isSchema(c)) checkJson(`modes: the case ${k}`, c as Schema.Top)
  const out: Record<string, AnyDef> = {}
  // (as own entries, `__proto__` too: an assignment would set the prototype, decision 265)
  for (const [k, c] of Object.entries(cases)) Object.defineProperty(out, k, { value: norm(c), enumerable: true, writable: true, configurable: true })
  return { kind: "modes", cases: out } as never
}

/** `NoInfer` that a union passes through: TypeScript keeps `NoInfer<A | B>` whole, and a conditional over it read
 *  only the keys every member shares (children typed as a union of records requested nothing, decision 290). */
export type NoInferU<T> = [T][T extends any ? 0 : never]
/** A record's key as the string it names at run time (as a method's, decision 283): `0` is "0", and a string
 *  enum's member its string. */
export type KeyString<K> = K extends string | number ? `${K}` : never
/** Children (or modes' cases) keyed by those strings: a child keyed `Op.Price` is the slot "price". */
// (homomorphic, so optional slots stay optional, and children typed as a union of records are read member by member)
export type Keyed<S> = { [K in keyof S as KeyString<K>]: S[K] }
/** The keys of children (or modes' cases) that are not string literals: a pattern (`` `c${string}` ``,
 *  `` `${number}` ``), `string`, `string & {}`, a number (decision 313). Such keys exist only at run time, so no
 *  check can see what they hold: dynamic fan-out is `Call.many` under one literal key. */
// (each member of children typed as a union of records; records joined by `Object.assign` keep each record's keys,
// a `string` absorbing the literals beside it)
type NonLiteralKeys<S> = S extends unknown ? keyof { [K in keyof S as K extends string ? ({} extends Record<K, 1> ? K : never) : K]: 0 } : never
/** The literal keys whose slot is typed never (records joined by `Object.assign` that both hold the key). */
type NeverSlots<S> = S extends unknown ? keyof { [K in keyof Keyed<S> as [Keyed<S>[K]] extends [never] ? K : never]: 0 } : never
/** Refuses a record whose keys are not all string literals, or that holds a key twice (decision 313): a property it
 *  lacks and cannot give (its value is never) names each key. */
// (a conditional key set, so the handlers' contextual types are kept)
export type LiteralKeysOnly<S, What extends string, Hint extends string> = { readonly [K in NonLiteralMessage<NonLiteralKeys<S>, What, Hint> | NeverSlotMessage<NeverSlots<S>, What> | ProtoMessage<ProtoKeys<S>, What>]: never }
/** The key `__proto__`, which an object literal takes as the record's prototype, not an entry, while TypeScript
 *  types it as one (adversarial pass 121): refused, as a method so named is (decision 265). */
type ProtoKeys<S> = S extends unknown ? Extract<keyof S, "__proto__"> : never
type ProtoMessage<L, What extends string> = [L] extends [never] ? never : `${What} __proto__ names the record's prototype, not an entry (an object literal holds no child under it): give it another key`
// (`string` alone where it is there: a `string` index brings `number` with it; and records chosen by a condition,
// `c ? { g: … } : {}`, infer no record, so their children are `Slots`, keyed by `string`)
type NonLiteralMessage<L, What extends string, Hint extends string> = [L] extends [never] ? never
  : string extends L ? `${What} \`string\` is not a string literal (records chosen by a condition read so: give one record, its slots optional): ${Hint}` : L extends unknown ? `${What} ${ShowKey<L>} is not a string literal: ${Hint}` : never
type NeverSlotMessage<L, What extends string> = [L] extends [never] ? never : L extends string ? `${What} ${L} holds two children (records joined by Object.assign that both hold it): give each its own key` : never
/** A key as the text that wrote it (a pattern in a template would make the message a pattern, not a key). */
type ShowKey<K> = K extends symbol ? "a symbol" : K extends number ? (number extends K ? "`number`" : `${K}`) : K extends string ? ShowTemplate<K> : never
// (character by character, to the pattern's hole: `ca${string}` is "ca" then `string`)
type ShowTemplate<K extends string, Acc extends string = ""> = string extends K ? `\`${Acc}\${string}\`` : `${number}` extends K ? `\`${Acc}\${number}\``
  : K extends `${infer C}${infer R}` ? ShowTemplate<R, `${Acc}${C}`> : "written as a template"
/** A `uses` record's key `__proto__`, refused as a children key is (adversarial pass 121): an object literal takes it
 *  as the record's prototype, so the node used nothing, and read its `provided`'s prototype for the value. */
export type UsesKeys<U> = [Extract<keyof U, "__proto__">] extends [never] ? unknown
  : { readonly "uses: the key __proto__ names the record's prototype, not an entry (an object literal holds nothing under it): give it another key": never }
/** The refusal at every site that takes children. */
export type ChildrenKeys<S> = LiteralKeysOnly<S, "children: the key", "give each child its own key, or use Core.many for any number">
/** A modes slot's cases, member by member: cases typed as a union of records, `modes: c ? { x } : { y }`, hold
 *  either record's (`Cs[keyof Cs]` read only the keys every member shares, so they requested nothing, decision 291). */
export type CaseOf<Cs> = Cs extends unknown ? Cs[keyof Cs] : never
type SlotChild<Sl> = Sl extends One<infer C, any> ? C : Sl extends Many<infer C> ? C : Sl extends Modes<infer Cs> ? CaseOf<Cs> : never
export type ChildSpec<S, K extends keyof S> = SpecOf<SlotChild<S[K]>>
// (a slot the children may hold, `{ ...(cond ? { g: Call.linked(G) } : {}) }`, is linked too)
// (and each member of children typed as a union of records)
// (and a slot typed as a union is linked if any member is: that member may be the one)
export type LinkedChildren<S> = S extends unknown ? { [K in keyof S]-?: true extends IsLinked<NonNullable<S[K]>> ? KeyString<K> : never }[keyof S] : never
type IsLinked<Sl> = Sl extends One<any, true> ? true : false
/** How each linked member of a slot starts, all at once (any may be the one): their start values' intersection. */
// (one linked child, the common case, read directly, so a helper's generic signature decides)
// (and a slot typed as a union with one linked member, `c ? Call.one(G) : Call.linked(G)`, by that member alone)
type StartOfSlot<Sl> = [LinkedMembers<Sl>] extends [One<infer C, true>] ? ([C] extends [UnionToIntersection<C>] ? StartOf<SpecOf<C>["sig"]> : StartsOfMembers<Sl>) : StartsOfMembers<Sl>
type LinkedMembers<Sl> = Sl extends One<any, true> ? Sl : never
// (`All`: every member's argument; a void member, beside one taking an argument, takes any, as `ArgsAll` reads it)
type StartsOfMembers<Sl, All = MemberArguments<Sl>> = (Sl extends One<infer C, true> ? StartOfMember<C, All> : never) extends (x: infer I) => void ? I : never
type MemberArguments<Sl> = Sl extends One<infer C, true> ? (C extends unknown ? ArgumentsOfSigs<SpecOf<C>["sig"]> : never) : never
// (each member of a child typed as a union too, `Call.linked(c ? G : H)`)
type StartOfMember<C, All> = C extends unknown ? (x: StartOf<SpecOf<C>["sig"], All>) => void : never
/** Whether a slot's members, and their children, are one child (`cond ? Call.one(G) : Call.many(G)` is):
 *  one whose members differ may be either, so neither's argument is sure to fit. */
// (a modes slot: one slot, each of its cases one child, `modes: ({ a: c ? G : H })` not)
type OneChild<Sl> = [Sl] extends [Modes<infer Cs>] ? ([Sl] extends [UnionToIntersection<Sl>] ? ([{ [c in keyof Cs]-?: [NonNullable<Cs[c]>] extends [UnionToIntersection<NonNullable<Cs[c]>>] ? never : c }[keyof Cs]] extends [never] ? true : false) : false)
  : [Sl] extends [One<infer C, any>] ? ([C] extends [UnionToIntersection<C>] ? true : false)
  : [Sl] extends [Many<infer C>] ? ([C] extends [UnionToIntersection<C>] ? true : false)
  : [Sl] extends [One<infer C, any> | Many<infer C>] ? ([C] extends [UnionToIntersection<C>] ? true : false) : false
// (a slot typed as a union is unlinked too if any member is: that member's end is a `Done`)
export type UnlinkedChildren<S> = S extends unknown ? { [K in keyof S]-?: true extends IsUnlinked<NonNullable<S[K]>> ? KeyString<K> : never }[keyof S] : never
type IsUnlinked<Sl> = Sl extends One<any, true> ? false : true
/** What `call` starts: an unlinked `one` or a `many` of requests (an invocation node or a mode is not called). */
// (one child only: members that differ, or a child typed as a union, may be either)
// (over `keyof S & string`, which a union of records does not split: a key's slot is then every member's, and a
// key whose slot differs between members, or that one member lacks, is no one child)
// (keyed by the strings the keys name: `call("0", …)` calls the child keyed 0, as at run time)
export type CallableChildren<S> = CallableOf<Keyed<S>>
type CallableOf<S> = { [K in keyof S & string]: S[K] extends One<infer C, false> | Many<infer C> ? (OneChild<S[K]> extends true ? (SpecOf<C>["role"] extends "request" ? K : never) : never) : never }[keyof S & string]
type ModeChildren<S> = ModesOf<Keyed<S>>
type ModesOf<S> = { [K in keyof S & string]: S[K] extends Modes<any> ? (OneChild<S[K]> extends true ? K : never) : never }[keyof S & string]
export type CasesOf<Sl> = Sl extends Modes<infer Cs> ? Keyed<Cs> : never
export type SureCases<Cs> = { [c in keyof Cs]-?: {} extends Pick<Cs, c> ? never : c }[keyof Cs]

// ---------------------------------------------------------------- what a node sees

/** A parent sees its calls as their invocation handles, never their state; its current mode, also by its state
 *  (read-only: the mode stays its only writer). */
type HandleOf<C> = SpecOf<C>["role"] extends "request" ? Outgoing<SpecOf<C>["sig"]> : SpecOf<C>["role"] extends "invocation" ? Incoming<SpecOf<C>["sig"]> : undefined
// (each member of a slot typed as a union, `cond ? Call.one(G) : Call.many(G)`; an optional slot, absent)
export type Children<S> = { readonly [K in keyof S]: SlotHandle<NonNullable<S[K]>> | (undefined extends S[K] ? undefined : never) }
/** What a node's `stopping` handler sees of its children: a linked child's handle may be gone, as the linked child
 *  whose end stops it was removed first (its reason names it). */
export type StoppingChildren<S> = { readonly [K in keyof S]: Children<S>[K] | (true extends IsLinked<NonNullable<S[K]>> ? undefined : never) }
/** What a parent reads of its current mode's state: what a Schema mode holds, a Mode.make's state (or, holding it, its
 *  argument); nothing for a mode that is a call. */
type ModeStateOf<C> = SpecOf<C>["role"] extends "request" ? unknown : { readonly state: SpecOf<C>["state"] }
type SlotHandle<Sl> =
  Sl extends One<infer C, infer Req> ? (Req extends true ? HandleOf<C> : HandleOf<C> | undefined)
  : Sl extends Many<infer C> ? Readonly<Record<string, HandleOf<C>>>
  : Sl extends Modes<infer Cs> ? (Cs extends unknown ? { [c in keyof Cs]: { readonly mode: c; readonly handle: HandleOf<Cs[c]> } & ModeStateOf<Cs[c]> }[keyof Cs] : never) | undefined
  : never
/** An actor sees its open method invocations, by method, as their handles. */
// (an intersection, not a conditional: a helper generic in its actor's name decides it)
export type Serving<Sv> = { readonly [K in keyof Sv]: Readonly<Record<string, Incoming<Sv[K] & Signature>>> }
export interface Ctx<Sp extends Spec, S> {
  readonly state: Sp["state"]
  /** invocation: my handle on the invocation I am handling (none elsewhere) */
  readonly caller: Sp["role"] extends "invocation" ? Incoming<Sp["sig"]> : undefined
  /** request: my handle on the invocation I made (none elsewhere) */
  readonly callee: Sp["role"] extends "request" ? Outgoing<Sp["sig"]> : undefined
  /** the requests and modes I started */
  // (at an actor's root, a linked child that ended is gone and the actor goes on without it: its handle may be absent,
  // decision 258)
  readonly children: Sp["role"] extends "actor" ? StoppingChildren<S> : Children<S>
  /** actor: my open method invocations */
  readonly serving: Serving<Sp["serving"]>
  /** what my ancestors provide */
  readonly provided: Sp["uses"]
  /** requests by name: `request(clockId).wait()`, `request(Price)({ item })`.
   *  The outcome arrives at the child that requests that method or
   *  function; without one, only `.trigger()` is allowed. */
  readonly request: RequestIn<S>
  /** the id of the actor this node belongs to (at the actor itself, typed
   *  by its methods: `request(self).method(...)` messages it) */
  // (at an invocation, named by its method's owner: one of its own methods may be called on it, decision 245)
  readonly self: Sp["role"] extends "actor" ? SelfId<Sp["self"]> : Sp["role"] extends "invocation" ? ActorId<Sp["sig"]["owner"]> : ActorId<string>
}

// (the slot as a whole, not member by member: an optional slot, or one that may be linked, awaits nothing for sure)
// (and one child: `Call.one(c ? D.methods.go : D.methods.stop)` may await either, so neither for sure)
type SlotSig<Sl> = [Sl] extends [One<infer C, false> | Many<infer C>] ? (OneChild<Sl> extends true ? (SpecOf<C>["role"] extends "request" ? SpecOf<C>["sig"] : never) : never) : never
/** The child awaiting requests of `Q`: the same signature (another definition of that name is not it). */
// (each test decidable in a generic helper: no `Sg extends Signature`, which narrows, and names compared
// by overlap, which a pattern such as `price.${string}` decides against another name)
// (an optional slot, which may be absent, awaits nothing for sure)
// (over `keyof S & string`, as `CallableChildren`; and not a slot whose signature is a union, which awaits one
// of them at runtime, as `RefFromSlots`)
type SlotFor<S, Q extends Signature> = { [K in keyof S & string]-?: {} extends Pick<S, K> ? never : SlotSig<S[K]> extends infer Sg ? ([Sg] extends [UnionToIntersection<Sg>] ? (Same<Sg, Q> extends true ? K : never) : never) : never }[keyof S & string]
/** Whether some slot declares requests of `Q`, though none surely awaits it (an optional slot, a
 *  linked one, a modes case, a member of a slot typed as a union): its request may be triggered, as an actor's method's
 *  may (it is a requirement all the same, as `RequestsOf` reads every member and case); it was refused, `NotInChildren`. */
// (every child a slot may hold, `SlotChild`, as the requirements read them: a linked child and a modes case were left out,
// so a function only they declare could not be triggered, adversarial pass 110)
// (only a slot holding one definition for sure, `UnitChildren`, and only a definition of one signature: a slot typed as a
// union holds one member at run time, and the host registers only what the tree holds, so a trigger of another member
// went to a function never registered while the types called the program complete; and two definitions of one union
// type pass for each other, decision 380)
type ChildDeclares<C, Q extends Signature> = C extends unknown ? (SpecOf<C>["role"] extends "request" ? Same<SpecOf<C>["sig"], Q> : false) : never
type Declares<S, Q extends Signature> = [Q] extends [UnionToIntersection<Q>] ? (true extends { [K in keyof S]-?: true extends ChildDeclares<UnitChildren<NonNullable<S[K]>>, Q> ? true : never }[keyof S] ? true : false) : false
/** The signatures some slot declares requests of (each member, each case, optional and linked slots too),
 *  where the child is one definition of one signature: a child typed as a union awaits one of them at run time, which
 *  may be another method (decisions 203, 235), so it offers none of them here. */
type DeclaredSigs<S> = { [K in keyof S]-?: RequestSig<UnitChildren<NonNullable<S[K]>>> }[keyof S]
type UnitChildren<Sl> = Sl extends One<infer C, any> | Many<infer C> ? Unit<C> : Sl extends Modes<infer Cs> ? (Cs extends unknown ? { [c in keyof Cs]-?: Unit<NonNullable<Cs[c]>> }[keyof Cs] : never) : never
type Unit<T> = [T] extends [UnionToIntersection<T>] ? T : never
type RequestSig<C> = C extends unknown ? (SpecOf<C>["role"] extends "request" ? Unit<SpecOf<C>["sig"]> : never) : never
type Same<A, B> = [(x: A) => A] extends [(x: B) => B] ? true : false
/** A request whose outcome reaches a child: an output, or `.trigger()` it. */
export type Routed = Out & { readonly trigger: () => Out }
/** A request to another actor that no child awaits: it can only be
 *  triggered (fire and forget; actor calls are not requirements). */
export interface Unrouted { readonly trigger: () => Out }
/** A function request with no child declared for it: not an output. Every
 *  function an actor may call is declared in its children (so its requirements are
 *  known); `.trigger()` on the child's request drops the outcome. */
/** A function request whose function no child declares: the error names it. */
export interface NotInChildren<N extends string> { readonly "declare this function in children, e.g. Core.one(F)": N }
// (a method among a union's members, member by member, as `AcrossArgs` reads it)
type AnyMethod<Sg extends Signature> = true extends (Sg extends unknown ? IsMethod<Sg> : never) ? true : false
type Route<S, Sg extends Signature> =
  string extends keyof S ? (AnyMethod<Sg> extends true ? Unrouted : NotInChildren<Sg["name"]>)   // no children declared
  : [SlotFor<S, Sg>] extends [never] ? (AnyMethod<Sg> extends true ? Unrouted : Declares<S, Sg> extends true ? Unrouted : NotInChildren<Sg["name"]>) : Routed
// (`All`: the arguments of every member the call may be, as the client forms read them, `ArgsAll`)
// (a signature typed as a union, one request node's, read across its members: an argument fitting each)
type Build<S, Sg extends Signature, All = ArgumentsOfSigs<Sg>> = (...argument: [Sg] extends [UnionToIntersection<Sg>] ? ArgsAll<Sg["argument"], All> : ArgsAll<AcrossInput<Sg>, All>) => Route<S, Sg>
type MethodsOfDef<D> = D extends { readonly methods: infer M } ? M : never
// (per member of a union definition's method: a union of builders, whose argument must fit each)
type RefFromDef<S, D> = { readonly [K in keyof MethodsOfDef<D>]: BuildOf<S, MethodsOfDef<D>[K], ArgumentsOf<MethodsOfDef<D>[K]>> }
type BuildOf<S, X, All> = X extends Definition<infer Sg> ? Build<S, Sg, All> : never
type ArgumentsOf<X> = X extends Definition<infer Sg> ? ArgumentsOfSigs<Sg> : never
// (every actor the id may name is the slot's owner: an id typed by a pattern may name one no child awaits)
// (nor a slot whose signature is a union: it awaits one of them at runtime, which may be another method)
// (each method of that owner some slot declares: one awaited for sure is routed, `Route`, as before; one only an optional or
// linked slot, a modes case or a member of a union declares may be triggered, as `request(F)`'s may,
// adversarial pass 110)
type RefFromSlots<S, N> = { readonly [Sg in DeclaredSigs<S> as Sg extends { readonly owner: infer O; readonly name: infer M extends string } ? ([N] extends [O] ? ([O] extends [N] ? M : never) : never) : never]: Build<S, Sg & Signature> }
/** An actor's own id, as the actor itself sees it: typed by its definition. */
type SelfId<D> = D extends { readonly kind: "actor"; readonly name: infer N extends string } ? ActorId<N, D> : ActorId<string>
/** Requests by name, from an actor id (its methods) or a function definition. */
export interface RequestIn<S> {
  // an id that names no actor type (`ActorId<string>`) offers nothing: whose methods would it be?
  // (nor one of several types, `Id<"a"> | Id<"b">`: a child awaits one type's method, not the other's)
  // (an id whose actor name is not its definition's, `{ ...Actor.idFor(A)(), actor: "b" }`, is no id of that
  // definition: its requests would go to b typed as A's, as `Actor.fromId(A)` refuses it)
  <N extends string, D>(id: ActorId<N, D> & IdOfItsDefinition<N, D>): unknown extends D ? RefFromSlots<S, N> : RefFromDef<S, D>
  <Sg extends Signature>(f: Definition<Sg>): AnyMethod<Sg> extends true ? RequestedThroughId<Sg["owner"]> : Build<S, Sg>
}
/** An id typed by a definition names that definition's actor type (else a refusal it cannot meet). */
// (no `infer`, and the name compared as `[N] extends [D["name"]]`: a helper's `Actor.Id<N, typeof d>`, whose
// definition is named `N`, relates as the same type parameter on both sides)
type IdOfItsDefinition<N extends string, D> = unknown extends D ? unknown
  : [N] extends [D["name" & keyof D]] ? unknown : { readonly "this id names another actor type than its definition": D["name" & keyof D] }
/** A request to an actor's method names its actor: `request(id).method(...)`, not `request(method)`. */
export interface RequestedThroughId<N extends string> { readonly "a method is requested through an actor id: request(id)": N }

// ---------------------------------------------------------------- the machine layer: requests by call, triggers

/** The slot a machine's `modes` become (one per node; its cases are the modes). */
export const MODES = "~modes"
/** A machine's calls: its slots but the modes'. */
// (member by member: calls typed as a union of records)
export type CallsOf<S> = S extends unknown ? { readonly [K in keyof S as K extends typeof MODES ? never : K]: S[K] } : never
/** `request.<call>(argument, to?, options?)`: start the call declared under that name; its response arrives at
 *  `on.response.<call>`. A method's call names its actor (`to`); a `Call.many`'s takes `{ key }`. */
export type Requests<S> = { readonly [K in CallableChildren<CallsOf<S>>]: Positional<CallArgs<ChildSpec<Keyed<CallsOf<S>>, K & keyof Keyed<CallsOf<S>>>["sig"], CallOptionsOf<Keyed<CallsOf<S>>[K & keyof Keyed<CallsOf<S>>]>>> }
/** A call's arguments as fixed parameters, not a rest tuple: TypeScript calls a union of functions with rest tuples
 *  (`request[k]` for `k: "a" | "v"`) with the fewest arguments any member takes, so `a`'s required argument could be
 *  left out; a union of functions with fixed parameters needs the arguments every member needs (decision 380). */
// (required forms before optional ones: `[A]` also extends `[A?]`)
type Positional<T> =
  [T] extends [readonly []] ? () => Out
  : [T] extends [readonly [infer A]] ? (argument: A) => Out
  : [T] extends [readonly [infer A, infer B]] ? (B extends ActorId<string> ? (argument: A, to: B) => Out : (argument: A, options: B) => Out)
  : [T] extends [readonly [infer A, infer B, infer C]] ? (argument: A, to: B, options: C) => Out
  : [T] extends [readonly [(infer A)?]] ? (argument?: A) => Out
  : [T] extends [readonly [infer A, (infer B)?]] ? (B extends ActorId<string> ? (argument: A, to?: B) => Out : (argument: A, options?: B) => Out)
  : [T] extends [readonly [infer A, infer B, (infer C)?]] ? (argument: A, to: B, options?: C) => Out
  : [T] extends [readonly [(infer A)?, (infer B)?]] ? (argument?: A, options?: B) => Out
  : T extends readonly unknown[] ? (...args: T) => Out : never
/** `trigger.<call>(argument, to?)`: send to the call declared under that name, and hear nothing back. A trigger
 *  names its call as a request does (decision 380): the name fixes both what the types check (its signature, and the
 *  actor's requirements, which read every call) and where the run time sends it (the definition that slot holds), so
 *  the two cannot disagree. (A trigger by definition, `trigger(F)`, was checked by F's type alone: two definitions of
 *  one union type passed for each other, and the run time sent to one no call declared.) */
export type Triggers<S> = { readonly [K in CallableChildren<CallsOf<S>>]: Positional<CallArgs<ChildSpec<Keyed<CallsOf<S>>, K & keyof Keyed<CallsOf<S>>>["sig"]>> }
/** The `request` of a machine with these slots (runtime): a call by its name. */
export const requestsFor = (children: Slots): Requests<any> => new Proxy({}, {
  get: (_, k) => (typeof k === "string" && k !== MODES && Object.hasOwn(children, k) ? (argument: unknown, ...rest: unknown[]) => (ops.call as (c: string, a: unknown, ...r: unknown[]) => Out)(k, argument, ...rest) : undefined)
}) as never
/** The `trigger` of a machine with these slots (runtime): the definition its slot holds, sent and forgotten. */
export const triggersFor = (children: Slots): Triggers<any> => new Proxy({}, {
  get: (_, k) => {
    if (typeof k !== "string" || k === MODES || !Object.hasOwn(children, k)) return undefined
    const sl = children[k] as Slot & { def?: AnyDef }
    return (argument: unknown, to?: ActorId<string>) => {
      const d = sl.kind === "modes" ? undefined : sl.def
      if (!d || d.role !== "request" || !d.target) throw new Error(`trigger.${k}: ${k} is no call that sends (a function's, a method's or a creation)`)
      return out({ _tag: "Trigger", request: { name: d.target.name, owner: d.target.owner, argument, ...(to ? { to } : {}), argumentSchema: d.target.schemas.argument } })
    }
  }
}) as never

/** The `request` of a node with these children (runtime). */
export const requestFor = (children: Slots): RequestIn<any> => ((target: Record<string, unknown>) => {
  const find = (owner: unknown, name: string) => Object.entries(children).find(([, sl]) =>
    sl.kind !== "modes" && !(sl.kind === "one" && sl.required) && sl.def.role === "request" && sl.def.target?.owner === owner && sl.def.target?.name === name)?.[0]
  const build = (owner: string, name: string, to?: ActorId<string>, argumentSchema?: Schema.Top) => (argument?: unknown) => {
    const request = { name, owner, argument, ...(to ? { to } : {}), ...(argumentSchema ? { argumentSchema } : {}) }
    const trigger = () => out({ _tag: "Trigger", request })
    const slot = find(owner, name)
    return slot ? Object.assign(out({ _tag: "Call", child: slot, argument, ...(to ? { to } : {}) }), { trigger }) : { trigger }
  }
  if ("actor" in target && "key" in target) {
    const id = target as unknown as ActorId<string>
    const d = definitionOfId(id)
    const schemaOf = (m: string) => (d?.methods as Record<string, Definition<Signature>> | undefined)?.[m]?.schemas.argument
    return new Proxy({}, { get: (_, m) => (typeof m === "string" ? build(id.actor, m, id, schemaOf(m)) : undefined) })
  }
  return build(target["owner"] as string, target["name"] as string, undefined, (target as unknown as Definition<Signature>).schemas?.argument)
}) as never

// ---------------------------------------------------------------- messages: one per fact

export type StopReason =
  | { readonly kind: "ended" }                          // the other end ended the invocation
  | { readonly kind: "parent" }                         // an ancestor removed me
  | { readonly kind: "child"; readonly child: string }  // a linked child ended
type ElementOf<Sp extends Spec> = Sp["role"] extends "request" ? Sp["sig"]["emits"] : Sp["role"] extends "invocation" ? Sp["sig"]["receives"] : never
// (per member of children typed as a union of records: a key one member has yields as that member's slot)
type YieldedIn<S> = S extends unknown ? YieldedOf<Keyed<S>> : never
type YieldedOf<S> = { [K in keyof S & string]: { readonly _tag: "Yielded"; readonly child: K; readonly key: string; readonly value: ChildSpec<S, K>["emit"] } }[keyof S & string]
/** The keys of each member of children typed as a union of records. */
export type MemberKeys<S> = S extends unknown ? KeyString<keyof S> : never
// (from the slot's unlinked members only: a linked member's end ends me, it is no `Done`)
// (per member of children typed as a union of records, as `YieldedIn`: a key one member has ends as its slot)
type DoneIn<S> = string extends keyof S ? DoneOf<S> : S extends unknown ? DoneOf<S> : never
type DoneOf<S> = DoneBy<Keyed<S>, UnlinkedChildren<S>>
type DoneBy<KS, U extends string> = { [K in U]: { readonly _tag: "Done"; readonly child: K; readonly key: string } & Outcome<UnlinkedSpec<KS[Extract<K, keyof KS>]>["result"], UnlinkedSpec<KS[Extract<K, keyof KS>]>["error"]> }[U]
type UnlinkedSpec<Sl> = SpecOf<SlotChild<Exclude<NonNullable<Sl>, One<any, true>>>>
type EndedIn<Sv> = { [K in keyof Sv & string]: { readonly _tag: "Ended"; readonly method: K; readonly key: string } & (Sv[K] extends Signature ? Outcome<Sv[K]["result"], Sv[K]["error"]> : never) }[keyof Sv & string]
type InvokedIn<Mt> = { [K in keyof Mt & string]: { readonly _tag: "Invoked"; readonly method: K; readonly key: string; readonly argument: Mt[K] extends Signature ? Mt[K]["argument"] : never; readonly caller: Incoming<Mt[K] extends Signature ? Mt[K] : never> } }[keyof Mt & string]
/**
 * What a turn processes: an actor's message (a one-turn method invoked) or a
 * **signal**, a fact the runtime tells a node about itself and its children
 * (cf. Akka Typed's signals). Names from cold reads (decision 128).
 */
export type Signal<Sp extends Spec, S> =
  | { readonly _tag: "Start" }                                    // I started, with my linked children
  | { readonly _tag: "Received"; readonly value: ElementOf<Sp> }  // an element arrived on my own invocation
  | YieldedIn<S>                                                  // a child yielded an element (or emitted)
  | DoneIn<S>                                                     // an unlinked child ended: result, error or interruption
  | EndedIn<Sp["serving"]>                                        // actor: an invocation of my method ended
  | { readonly _tag: "Stopping"; readonly reason: StopReason }    // I am being removed: my last turn
export type In<Sp extends Spec, S> =
  | Signal<Sp, S>
  | InvokedIn<Sp["turns"]>                                        // actor: a one-turn method was invoked (a message)

// ---------------------------------------------------------------- outputs

declare const OUT: unique symbol
export type RawOut =
  | { readonly _tag: "Send"; readonly to: { readonly id: string }; readonly value: unknown; readonly toCaller?: boolean }
  | { readonly _tag: "Emit"; readonly value: unknown }
  | { readonly _tag: "End"; readonly handle?: { readonly id: string }; readonly exit: { readonly _tag: "Success"; readonly value: unknown } | { readonly _tag: "Failure"; readonly error: unknown } }
  | { readonly _tag: "Interrupt"; readonly handle: { readonly id: string } }
  | { readonly _tag: "Call"; readonly child: string; readonly argument: unknown; readonly to?: ActorId<string>; readonly key?: string }
  | { readonly _tag: "Trigger"; readonly request: { readonly name: string; readonly owner: string; readonly argument: unknown; readonly to?: ActorId<string>; readonly argumentSchema?: Schema.Top } }
  | { readonly _tag: "Enter"; readonly child: string; readonly mode: string; readonly argument: unknown; readonly to?: ActorId<string> }
  // (a one-turn method's: its invocation stays open, parked, as an invocation child that handles nothing would hold it)
  | { readonly _tag: "Park" }
/** An output. Opaque: only the operations build one, so every output is typed. */
export type Out = RawOut & { readonly [OUT]: true }

// (unconditional, so a helper generic in the value type passes its value; `[x: never]` takes none, and
// `[x: void]` may be left out)
type Optional<T> = [result: T]
/** A request to an actor's method names the actor; a request to a function does not. */
// (the id's definition, where it has one, has this method with this signature: an actor name typed by a pattern,
// `a14.${string}`, names a family of actor types, and an id of another one in it fitted `ActorId<a14.${string}>`, so
// the request went to that type, decoded as this one's result (the audit of decision 380). Structural, not a
// condition on the name, so a helper generic over the name passes its own id: decision 384)
// (an id without a definition is taken when the actor name is finite, a literal or a union of them, which says the
// type; for a name generic in a helper, the condition waits, and an id fitting both branches, one with the helper's
// definition, is taken)
type Target<Sg extends Signature> = IsMethod<Sg> extends true ? [to: FiniteName<Sg["owner"]> extends true ? ActorId<Sg["owner"]> : ActorId<Sg["owner"], HasMethod<Sg>>] : []
type HasMethod<Sg extends Signature> = { readonly methods: { readonly [K in Sg["name"]]: Definition<Sg> } }
type FiniteName<N> = {} extends Record<N & string, 0> ? false : true
/** How a request is started: `key` names it in a `Call.many` (for example a
 *  tool call's id), so its outcome can be matched; the runtime picks one otherwise. */
export interface CallOptions { readonly key?: string; readonly actor?: never }
// (a child, or a mode, named by a key typed as a union may be any of them: its argument fits every member, a void
// member taking any, and is left out only if every member takes none, as `ArgsAll` reads a union's call)
// (`O`: the options, `{ key }`, only for a `Call.many` slot, which keys its requests by them: a `Call.one` request is
// keyed "" and a mode by its name, so neither takes them)
export type CallArgs<Sg extends Signature, O extends ReadonlyArray<unknown> = []> = [Sg] extends [UnionToIntersection<Sg>] ? OneCallArgs<Sg, O> : AcrossArgs<Sg, O>
/** The options a slot's `call` takes: a key, for a `Call.many` only. */
export type CallOptionsOf<Sl> = [Sl] extends [Many<any>] ? [options?: CallOptions] : []
type Intersect<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
type MemberInput<Sg extends Signature, All> = Voidish<All> extends true ? Sg["argument"] : TakesAny<Sg["argument"]> extends true ? unknown : Sg["argument"]
// (each member's input boxed, `[A] & [B]`, then read: an input typed as a union, `number | undefined`, was split into
// its own members and intersected, `number & undefined`, so a choice of definitions taking it took nothing, pass 108;
// a member taking never still vanishes, decision 244's limit)
type AcrossInput<Sg extends Signature, All = ArgumentsOfSigs<Sg>> = Intersect<Sg extends unknown ? Boxed<MemberInput<Sg, All>> : never> extends infer I extends readonly [unknown] ? I[0] : never
type Boxed<T> = [T] extends [never] ? never : [T]
// (a method among them, member by member: then every member names its actor, a function's "" meeting none)
type AcrossArgs<Sg extends Signature, O extends ReadonlyArray<unknown> = [], In = AcrossInput<Sg>> = true extends (Sg extends unknown ? IsMethod<Sg> : never)
  ? [input: In, to: ActorId<Intersect<Sg extends unknown ? Sg["owner"] : never> & string>, ...options: O]
  : Voidish<ArgumentsOfSigs<Sg>> extends true ? [input?: In, ...options: O] : [input: In, ...options: O]
type OneCallArgs<Sg extends Signature, O extends ReadonlyArray<unknown> = []> = Voidish<Sg["argument"]> extends true
  ? (IsMethod<Sg> extends true ? [input: Sg["argument"], ...to: Target<Sg>, ...options: O] : [input?: Sg["argument"], ...options: O])   // a function taking nothing is called without it
  : [input: Sg["argument"], ...to: Target<Sg>, ...options: O]
// (no options: `enter` takes `(child, mode, argument, to)`, and a mode's request is keyed by the mode)
export type EnterArgs<C> = [C] extends [UnionToIntersection<C>]
  ? (SpecOf<C>["role"] extends "request" ? CallArgs<SpecOf<C>["sig"]> : ModeArgs<SpecOf<C>["sig"]["argument"]>)
  : AcrossArgs<SpecOf<C>["sig"]>
/** A mode's argument; one that takes nothing may be left out. */
// (a never argument is one no entry can give: no `[]` for it, as a mode taking nothing is undefined, decision 244)
type ModeArgs<A> = Voidish<A> extends true ? [argument?: A] : [argument: A]
/** `emit` where nothing is emitted cannot be called (its one argument is never). */
type EmitArgs<T> = [value: T]
type FailArgs<E> = [error: E]
/** A handle widened (to `Signature`, or a union of methods') says nothing certain of what it takes: refused. */
// (decided on the whole signature, which a helper generic in a name reduces, not on the name: a handle widened to
// `Signature`, or one of a union of signatures, takes nothing)
type Known<Q extends Signature, Args extends ReadonlyArray<unknown>> = [Signature] extends [Q] ? [never] : [Q] extends [UnionToIntersection<Q>] ? Args : [never]
/** A handle's name is one literal (not `string`, a pattern, or a union of several methods'). */
type OneMethod<T> = [T] extends [string] ? ({} extends Record<T, 1> ? false : [T] extends [UnionToIntersection<T>] ? true : false) : false
export interface Ops<Sp extends Spec, S> {
  /** emit an element: to my caller (invocation), or to my parent */
  emit(...value: EmitArgs<Sp["emit"]>): Out
  /** end my own invocation with its result */
  succeed(...result: Sp["role"] extends "actor" ? [never] : Optional<Sp["result"]>): Out   // the actor itself has no invocation to end
  /** end my own invocation with an error (only if it declares one) */
  fail(...error: FailArgs<Sp["error"]>): Out
  /** send an element to an invocation I (or an ancestor) made */
  send<Q extends Signature>(to: Outgoing<Q>, ...element: Known<Q, [element: Q["receives"]]>): Out
  /** emit an element on another invocation I serve (or an ancestor's) */
  emitFor<Q extends Signature>(to: Incoming<Q>, ...element: Known<Q, [element: Q["emits"]]>): Out
  /** end another invocation I serve, with its result */
  succeedFor<Q extends Signature>(to: Incoming<Q>, ...result: Known<Q, Optional<Q["result"]>>): Out
  /** end another invocation I serve, with an error */
  failFor<Q extends Signature>(to: Incoming<Q>, ...error: Known<Q, FailArgs<Q["error"]>>): Out
  /** interrupt another invocation: one I made, or one I serve */
  interrupt(handle: Outgoing<any> | Incoming<any>): Out
  /** start a child request: invoke its function (or an actor's method) with this input */
  call<K extends CallableChildren<S>>(child: K, ...args: CallArgs<ChildSpec<Keyed<S>, K>["sig"], CallOptionsOf<Keyed<S>[K]>>): Out
  /** move a `modes` child to a mode, with that mode's input */
  // (only a case surely there: one that may be absent, `...(c ? { b } : {})`, is no mode to enter)
  enter<K extends ModeChildren<S>, C extends SureCases<CasesOf<Keyed<S>[K]>> & string>(child: K, mode: C, ...args: EnterArgs<CasesOf<Keyed<S>[K]>[C]>): Out
}
const out = (o: RawOut): Out => o as Out
/** A one-turn method's `park()`: its invocation stays open (see `TurnOps`). */
export const parkOut = (): Out => out({ _tag: "Park" })
export const ops: Ops<any, any> = {
  emit: (...v: unknown[]) => out({ _tag: "Emit", value: v[0] }),
  succeed: (...v: unknown[]) => out({ _tag: "End", exit: { _tag: "Success", value: v[0] } }),
  fail: (error: unknown) => out({ _tag: "End", exit: { _tag: "Failure", error } }),
  // (which side sends: to a request I made, or on an invocation I serve; on a call to my own actor
  // the two share one handle)
  send: (to: { id: string }, value: unknown) => out({ _tag: "Send", to, value, toCaller: false }),
  emitFor: (to: { id: string }, value: unknown) => out({ _tag: "Send", to, value, toCaller: true }),
  succeedFor: (handle: { id: string }, ...v: unknown[]) => out({ _tag: "End", handle, exit: { _tag: "Success", value: v[0] } }),
  failFor: (handle: { id: string }, error: unknown) => out({ _tag: "End", handle, exit: { _tag: "Failure", error } }),
  interrupt: (handle: { id: string }) => out({ _tag: "Interrupt", handle }),
  call: (child: string, argument: unknown, ...rest: Array<unknown>) => {
    const to = rest.find((r): r is ActorId<string> => typeof r === "object" && r !== null && "actor" in r)
    const options = rest.find((r): r is CallOptions => typeof r === "object" && r !== null && !("actor" in r))
    return out({ _tag: "Call", child, argument, ...(to ? { to } : {}), ...(options?.key !== undefined ? { key: options.key } : {}) })
  },
  enter: (child: string, mode: string, argument?: unknown, to?: ActorId<string>) => out({ _tag: "Enter", child, mode, argument, ...(to ? { to } : {}) })
} as Ops<any, any>

// ---------------------------------------------------------------- definition-site checks

// Checks depend only on types fixed before any function is read (children
// and `uses`), as mapped types with conditional key sets: a conditional that
// mentioned an inferred type would force TypeScript to fix it early.
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
// (none where no children are declared: `Slots` itself, whose slot's child is `any`)
export type UsedBy<S> = string extends keyof S ? {}
  // (each member of children typed as a union of records: what any of them uses, any of them may be there)
  // (`-?`: an optional slot, which may be there, uses what it uses: its `undefined` would collapse the intersection)
  // (flattened key by key, `as`: a record's index signature and a literal key beside it both kept, decision 266)
  : UnionToIntersection<S extends unknown ? { [K in keyof S]-?: ChildSpec<S, K>["uses"] }[keyof S] : never> extends infer N ? { [K in keyof N as K]: N[K] } : never
// (by key alone, so a helper generic in a token's value type reduces: whether my value fits my children's is in my
// result, `UsesOf`, adversarial pass 82)
type Lacking<U, N> = Exclude<keyof N, keyof U>
/** What a node must provide: exactly what its children use and it lacks. */
export type MustProvide<S, U> = PickKeys<UsedBy<S>, Lacking<U, UsedBy<S>>>
/** `Pick`, by each property and index signature of `T` (`Pick` maps over the keys, where a record's `string` absorbs
 *  a literal key beside it: the literal's narrower value was lost, decision 266). */
type PickKeys<T, K> = { [P in keyof T as P extends K ? P : never]: T[P] }
/** What a node uses, as its parent reads it: its own `uses`, each key it passes on to its children also needing
 *  what they need of it (a value that fits me but not a child, provided above, is refused where it is provided). */
// (an intersection, no conditional on the value types: it reduces for a helper's generic token)
// (both ways: a node's record-keyed `uses` passes on its child's literal key, which its parent must then give, decision 266)
export type UsesOf<U, S> = U & PickKeys<UsedBy<S>, Extract<keyof UsedBy<S>, keyof U>>
  // (and a child's requirement of a key the node passes on, read by index, which sees a record-typed need too, decision 267)
  & { readonly [P in keyof U as P extends keyof UsedBy<S> ? P : never]: UsedBy<S>[P & keyof UsedBy<S>] }
type StartWithKey<S> = [LinkedChildren<S>] extends [never] ? never : [Refused<S>] extends [never] ? "startWith" : never
// (children refused by decision 313, or holding a key twice, take any `startWith`, so that refusal is the one error)
type LooseStartKey<S> = [Refused<S>] extends [never] ? never : "startWith"
type Refused<S> = NonLiteralKeys<S> | NeverSlots<S>
// (the key set through an alias parameter, so it reduces for a helper's generic inline modes, decision 264)
type ProvidesKey<S, U> = NoneOr<keyof MustProvide<S, U>, "provides">
type NoneOr<X, K> = [X] extends [never] ? never : K
/** How a linked child starts, from my state: its input, and the actor it
 *  calls if it is a request to an actor's method. */
// (a method taking nothing starts with `{ to }` alone, as `call` leaves its argument out)
export type StartOf<Sg extends Signature, All = ArgumentsOfSigs<Sg>> = [Sg] extends [UnionToIntersection<Sg>] ? OneStartOf<Sg, All> : AcrossStartOf<Sg>
// (a signature typed as a union, one request node's, read across its members, as `call` reads it)
type AcrossStartOf<Sg extends Signature> = true extends (Sg extends unknown ? IsMethod<Sg> : never)
  ? { readonly to: ActorId<Intersect<Sg extends unknown ? Sg["owner"] : never> & string> } & (Voidish<ArgumentsOfSigs<Sg>> extends true ? { readonly argument?: AcrossInput<Sg> } : { readonly argument: AcrossInput<Sg> })
  : AcrossInput<Sg>
type OneStartOf<Sg extends Signature, All = ArgumentsOfSigs<Sg>> = IsMethod<Sg> extends true
  ? ({ readonly to: ActorId<Sg["owner"]> } & (Voidish<All> extends true ? { readonly argument?: Sg["argument"] } : { readonly argument: TakesAny<Sg["argument"]> extends true ? unknown : Sg["argument"] }))
  : Voidish<All> extends true ? Sg["argument"] : TakesAny<Sg["argument"]> extends true ? unknown : Sg["argument"]
/** `startWith`: one per linked child; required iff there are linked children. */
// (each linked child's slot read from the members that hold it, as `LinkedChildren` reads its keys)
export type StartWithField<S, V> = { readonly [K in StartWithKey<S>]: { readonly [J in LinkedChildren<S>]: (state: V) => StartOfSlot<NonNullable<SlotIn<S, J>>> } } & { readonly [K in LooseStartKey<S>]?: unknown }
type SlotIn<S, J> = S extends unknown ? (J extends keyof Keyed<S> ? Keyed<S>[J] : never) : never
/** `provides`: exactly what my children use and I lack; required iff anything. */
export type ProvidesField<C extends Spec, S, U> = { readonly [K in ProvidesKey<S, U>]: (ctx: Ctx<C, S>) => MustProvide<S, U> }

// ---------------------------------------------------------------- building nodes

export type TypeOf<X, D = never> = X extends Schema.Top ? X["Type"] : D
export type MkSpec<R extends Role, Sg extends Signature, V, D, X, Er, Em, U, P, Sv = {}, Tn = {}, Me = unknown> = {
  readonly role: R; readonly sig: Sg; readonly state: V; readonly decision: D
  readonly result: X; readonly error: Er; readonly emit: Em
  readonly uses: U; readonly provides: P; readonly serving: Sv; readonly turns: Tn; readonly self: Me
}

/** Build a runtime node from a config (shared by every constructor). */
/** A request's signature, as JSON Schemas (two definitions of one name compared by what they mean). */
const printOf = (t: Definition<Signature>): string =>
  [t.schemas.argument, t.schemas.result, t.schemas.error, t.schemas.emits, t.schemas.receives].map((x) => JSON.stringify(meaning(Schema.toJsonSchemaDocument(x as never) as never))).join("|")
/**
 * A JSON Schema document as what it means (as the types compare): references inlined, annotations
 * dropped where a schema stands (not property names: a field may be called `description`), keys and
 * `required` sorted, and the members of `enum`, `anyOf` and `oneOf` as sets.
 */
const meaning = (doc: { readonly schema: unknown; readonly definitions?: Readonly<Record<string, unknown>> }): unknown => {
  const defs = doc.definitions ?? {}
  const inlining = new Set<string>()
  const node = (j: unknown): unknown => {
    if (Array.isArray(j)) return j.map(node)
    if (j === null || typeof j !== "object") return j
    const o = j as Record<string, unknown>
    if (typeof o["$ref"] === "string") {
      const name = refName(o["$ref"])
      if (inlining.has(name)) return { $ref: name }   // a recursive schema: named, once inlined
      inlining.add(name); const r = node(defs[name]); inlining.delete(name)
      return r
    }
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(o).sort()) {
      if (ANNOTATIONS.has(k)) continue
      const v = o[k]
      out[k] = NAMED.has(k) && v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((n) => [n, node((v as Record<string, unknown>)[n])]))
        : k === "required" && Array.isArray(v) ? [...v].sort()
        : SETS.has(k) && Array.isArray(v) ? v.map((m) => JSON.stringify(node(m))).sort()
        : node(v)
    }
    return out
  }
  return node(doc.schema)
}
/** Keys whose values are schemas by name (the names are data: kept). */
const NAMED = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"])
/** Keys whose members are a set (their order means nothing). */
const SETS = new Set(["enum", "anyOf", "oneOf"])
const ANNOTATIONS = new Set(["description", "title", "examples", "default", "$comment", "documentation"])
/** Requests are routed to a child by owner and name: two children awaiting one of them with different
 *  signatures would split what the types (routing by signature) and the runtime say, so they are refused. */
const refuseSplitRoutes = (children: Slots | undefined): void => {
  const seen = new Map<string, Definition<Signature>>()
  for (const [k, sl] of Object.entries(children ?? {})) {
    if (sl.kind === "modes" || (sl.kind === "one" && sl.required) || sl.def.role !== "request" || !sl.def.target) continue
    const t = sl.def.target, at = `${t.owner}/${t.name}`, before = seen.get(at)
    if (before && before !== t && printOf(before) !== printOf(t))
      throw new Error(`the child ${k} awaits ${t.owner === "" ? t.name : `${t.owner}.${t.name}`} with another signature than a child before it: requests are routed by name, so one child per signature of a name`)
    seen.set(at, t)
  }
}
/** A record written with a key `__proto__` in an object literal (`{ __proto__: Call.one(G) }`) holds no such entry:
 *  the literal sets its prototype, while TypeScript types the key as an entry (children, modes' cases and methods
 *  alike), so a child the types count, and request for, would be lost or half there. Refused (adversarial pass 121;
 *  the types refuse the key too). */
export const refusePrototypeKey = (where: string, record: unknown): void => {
  if (record === null || typeof record !== "object") return
  const proto = Object.getPrototypeOf(record)
  if (proto !== Object.prototype && proto !== null)
    throw new Error(`${where}: the record's prototype is set (a key written __proto__ in an object literal sets it, and holds no entry): give that entry another key`)
}
export const make = (role: Role, cfg: Record<string, any>): AnyDef => {
  const { state, decision, result, error, emit, decisions, children, served, turns, target, name, ...rest } = cfg
  refusePrototypeKey("children", children)
  refusePrototypeKey("uses", rest["uses"])
  refuseSplitRoutes(children)
  // (a result, error or emit Schema given inline is checked as a definition's part is: a replay
  // would garble a value its JSON cannot carry, decisions 257 and 276; a mode's argument too, as every part a Schema is
  // given at is, adversarial pass 102)
  for (const [k, sc] of [["result", result], ["error", error], ["emit", emit], ["argument", rest["argument"]]] as const)
    if (Schema.isSchema(sc)) checkJson(`a ${role === "mode" ? "Mode.make" : `${role} node`}: the ${k}`, sc as Schema.Top)
  const t = target as Definition<Signature> | undefined
  return {
    role,
    name: name ?? "",
    ...(t ? { target: t } : {}),
    children: children ?? {},
    served: served ?? [],
    turns: turns ?? {},
    schemas: {
      state: state ?? Schema.Null,
      result: result ?? t?.schemas.result ?? (role === "mode" ? Schema.Void : Schema.Never),   // a mode without a result ends with none
      error: error ?? t?.schemas.error ?? Schema.Never,
      emit: emit ?? (role === "invocation" ? t?.schemas.emits : undefined) ?? Schema.Never
    },
    decisions: decisions ?? schemaCodec(decision ?? Schema.Never),
    decide: () => undefined,
    ...rest
  } as AnyDef
}
