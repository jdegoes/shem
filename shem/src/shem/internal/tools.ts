/**
 * Tools: one descriptor, used everywhere a model is given tools.
 *
 * A tool is a Shem function (its definition is the descriptor: a name, a
 * description, Schemas for its argument, result and error), or an actor's
 * method, `Actor.tool(method, { to })`: bound to an actor id, or left
 * unbound so each harness instance binds it (its constructor's `bindings`).
 * `Actor.tools(D)(id)` gives every method of one actor (a workspace's).
 *
 * The same list serves a loop harness (`Harness.loop({ tools })`) and
 * Effect AI (`Fn.toolkit(...tools)`: a `Toolkit` and the Layer of its
 * handlers). A tool's name must be unique in its list, which the types
 * check. Failures go back to the model (`failureMode: "return"`).
 *
 * A client is a tool once named (decision 345): `Fn.tool(client, { name })`,
 * a composite included, its Schemas its own. Such a tool is client-side, so
 * `Fn.toolkit` and `Mcp.serve` take it; `Harness.loop` does not, since a
 * durable turn calls functions by address (give it a definition, or
 * implement a definition with the client: `Fn.implement(F)(client)`).
 *
 * Streaming functions and methods are not tools: a tool call is one value.
 */
import { Effect } from "effect"
import { Schema, SchemaTransformation } from "effect"
import type { Layer } from "effect"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import { nothingAst, respelled } from "./actor.js"
import { refName } from "./path.js"
import type { Method } from "./actor.js"
import type { Definition, Fn, Signature, SignatureOf } from "./function.js"
import { voidMember } from "./function.js"
import { jsonCodec } from "./json.js"
import type { NotUnion, Streams } from "./forms.js"
import type { ActorAvailableOf, ActorEvidence, ActorWithMethod, FnAvailableOf } from "./launch.js"
import { actorKey, fingerprint, fnClient, ShemProvider } from "./launch.js"
import type { AnyClient } from "./launch.js"
import type { RequirementsOfClient, SignatureOfClient } from "./compose.js"
import { dual } from "effect/Function"

/** The Effect AI tool of a signature. */
// (its parameters as `toolOf` builds them: none as the empty object, an argument whose JSON is no object, a value,
// a list or a union, as `{ value }`, an object as itself)
// (any is no "nothing": its JSON may be anything, so it goes as `{ value }`)
// (a primitive first, branded too: under the intersection test below a branded string reads as never, decision 251)
// (an argument with a void member, not void as a whole, may be left out: its `value` is optional, as `toolOf` builds
// it with `mayBeLeftOut`; `unknown` has no void member there, so it stays required)
type ToolParams<A> = 0 extends 1 & A ? { readonly value: A } : [A] extends [void] ? {} : unknown extends A ? { readonly value: A } : void extends A ? { readonly value?: A } : [A] extends [string | number | boolean | bigint | symbol | null] ? { readonly value: A } : [A] extends [UnionToIntersection<A>] ? ([A] extends [object] ? ([A] extends [ReadonlyArray<unknown>] ? { readonly value: A } : [A] extends [Date] ? { readonly value: A } : A) : { readonly value: A }) : { readonly value: A }
export type ToolOf<Sg extends Signature, Name extends string = Sg["name"]> = Tool.Tool<Name, {
  readonly parameters: Schema.Codec<ToolParams<Sg["argument"]>, unknown>
  readonly success: Schema.Codec<Sg["result"], unknown>
  readonly failure: Schema.Codec<Sg["error"], unknown>
  readonly failureMode: "return"
}>

/** An actor's method as a tool: bound to an actor (`to`), or unbound, for
 *  each harness instance to bind (its `bindings`, by tool name). */
export interface MethodTool<Sg extends Signature = Signature, N extends string = string, Bound extends boolean = boolean, D = unknown> {
  readonly _tag: "MethodTool"
  readonly name: N
  readonly method: Method<Sg>
  readonly to?: { readonly actor: string; readonly key: string }
  /** whether it names its actor (`to`), as a type: `Fn.toolkit` takes only bound ones */
  readonly bound?: Bound
  /** the definition its actor id names, as a type (so `Fn.toolkit` needs that very actor type) */
  readonly definition?: D
}
/** A tool: a function's definition, or an actor's method. */
export type AnyTool = Fn<any> | MethodTool<any, any, boolean>
/** A client named as a tool (`Fn.tool`): a signature `Sg`, the name `N`, and its calls' requirements `R`. */
export interface ClientTool<Sg extends Signature = Signature, N extends string = string, R = unknown> {
  readonly _tag: "ClientTool"
  readonly name: N
  readonly description?: string | undefined
  readonly client: AnyClient
  readonly "~signature"?: Sg
  readonly "~requirements"?: () => R
}
/** What `Fn.toolkit` and `Mcp.serve` take: tools, named clients included. */
export type ToolkitTool = AnyTool | ClientTool<any, any, any>
export const isClientTool = (t: unknown): t is ClientTool => typeof t === "object" && t !== null && (t as { _tag?: string })._tag === "ClientTool"
type ClientToolOptions<N extends string> = { readonly name: N; readonly description?: string | undefined }
/**
 * A client as a tool, under a name (a model's tools are a namespace): `Fn.tool(quote, { name: "quote" })`. Its
 * Schemas are the client's; its description is the one given, else the client's. A client that streams is refused.
 */
export const tool: {
  <C extends AnyClient, const N extends string>(client: C, options: ClientToolOptions<N>): ClientTool<SignatureOfClient<C>, N, RequirementsOfClient<C>>
  <const N extends string>(options: ClientToolOptions<N>): <C extends AnyClient>(client: C) => ClientTool<SignatureOfClient<C>, N, RequirementsOfClient<C>>
} = dual(2, (client: AnyClient, options: ClientToolOptions<string>): ClientTool => {
  if (typeof client !== "function" || typeof (client as { schemas?: unknown }).schemas !== "object")
    throw new Error(`Fn.tool: not a client${(client as { kind?: string })?.kind === "function" ? " (a function's definition is a tool as it is)" : ""}`)
  if (typeof options?.name !== "string" || options.name === "") throw new Error("Fn.tool: give the tool a { name }")
  const d = options.description ?? client.description
  return { _tag: "ClientTool", name: options.name, client, ...(d !== undefined ? { description: d } : {}) }
}) as never
/** The name a tool goes by. */
export type ToolName<T> = T extends MethodTool<any, infer N, any> ? N : T extends ClientTool<any, infer N, any> ? N : T extends Definition<infer Sg> ? Sg["name"] : never
/** The first name used twice in a list of tools (never if none is). */
export type DuplicateName<Ts extends ReadonlyArray<unknown>, Seen extends ReadonlyArray<unknown> = []> =
  Ts extends readonly [infer H, ...infer R] ? (ClashesAny<ToolName<H>, Seen> extends true ? ToolName<H> : DuplicateName<R, [...Seen, ToolName<H>]>) : never
export type Clash<X, E> = [X & E] extends [never] ? false : OneLiteral<X> extends true ? (OneLiteral<E> extends true ? true : false) : false
export type ClashesAny<X, Seen extends ReadonlyArray<unknown>> = Seen extends readonly [infer E, ...infer R] ? (Clash<X, E> extends true ? true : ClashesAny<X, R>) : false
type LiteralName<H> = OneLiteral<ToolName<H>> extends true ? ToolName<H> : never
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
/** Whether a name is one string literal (not `string`, a `${string}` pattern, or a union). */
export type OneLiteral<T> = [T] extends [string] ? ({} extends Record<T, 1> ? false : [T] extends [UnionToIntersection<T>] ? true : false) : false
/** A tool name used twice, as a requirement no Layer provides (in results, not arguments: a generic
 *  helper's names are not known there). */
export type NamedTwice<Ts extends ReadonlyArray<unknown>> = DuplicateName<Ts> extends infer X ? ([X] extends [never] ? never : { readonly "a tool name is used twice": X }) : never
/** For each bound method tool, its id's definition lacking the tool's method (a requirement no Layer provides). */
export type MethodsMissing<Ts extends ReadonlyArray<unknown>> = Extract<Ts[number], MethodTool<any, any, any, any>> extends infer T
  ? (T extends MethodTool<infer Sg, any, any, infer D> ? (unknown extends D ? never : NoSuchMethod<D, Sg>) : never) : never
/** Only calls that are one value can be tools. */
export type Unary<T> = T extends MethodTool<infer Sg, any, any> ? OneValue<Sg, T>
  : T extends Definition<infer Sg> ? OneValue<Sg, T> : never
/** A signature known only at runtime (an MCP tool's) is checked there instead. */
type OneValue<Sg extends Signature, T> = KnownAtRuntime<Sg> extends true ? T : Streams<Sg> extends true ? never : T
/** A signature known only at runtime (an MCP tool's: no kind, or `any`), checked when the list is built. */
export type KnownAtRuntime<Sg> = unknown extends Sg ? true : Sg extends { readonly kind?: infer K } ? (unknown extends K ? true : false) : true

/**
 * An actor's method as a tool: `Actor.tool(Approver.methods.approve, { to: approverId })`,
 * or with no `to`, bound by each harness instance (`bindings: { approve: id }`).
 */
/** An id's definition without this very method (the tool's): a requirement no Layer provides. */
type NoSuchMethod<D, Sg extends Signature> = D extends { readonly methods: infer M }
  ? (Sg["name"] extends keyof M ? (SameSig<SignatureOf<M[Sg["name"]]>, Sg> extends true ? never : MethodDiffers<Sg["name"]>) : MethodDiffers<Sg["name"]>) : never
type SameSig<A, B> = [(x: A) => A] extends [(x: B) => B] ? true : false
export interface MethodDiffers<N extends string> { readonly "the id names a definition whose method is not the tool's": N }
/** A tool's name: the one given, or (where it may be undefined) the method's, as at runtime. */
type NameOr<N, M> = N extends string ? N : M
/** What `Actor.tool` takes: the actor its method is bound to, and the name it goes by (each may be left out). */
export interface MethodToolOptions<Owner extends string = string> { readonly to?: ActorId<Owner, any> | undefined; readonly name?: string | undefined }
// (one signature, the result read from the options' type, so every form an object may take is read as the runtime
// reads it, `options.to ? bound : unbound` and `options.name ?? method.name`: overloads by shape leaked, a variable's
// extra optional key escaping the excess-key check, adversarial pass 82)
/** The tool's name: a name surely given as it is, one that may be left out as `NameOr`, none as the method's. */
// (each member of a union of options read on its own, `c ? { to } : { name }`, decision 266)
type NameOf<O, M extends string> = O extends unknown ? NameOf1<O, M> : never
type NameOf1<O, M extends string> = "name" extends keyof O ? (O extends { readonly name: infer N extends string } ? N : NameOr<O["name" & keyof O], M>) : M
/** Whether the tool is bound: surely when `to` is a required key that is never undefined, never when it is absent or
 *  typed undefined, else possibly. */
type BoundOf<O> = O extends unknown ? BoundOf1<O> : never
type BoundOf1<O> = "to" extends keyof O ? ([O["to" & keyof O]] extends [undefined] ? false
  : O extends { readonly to: infer T } ? (undefined extends T ? boolean : true) : boolean) : false
/** The definition the id names, as a type (unknown where there is no id). */
type DOf<O> = O extends unknown ? DOf1<O> : never
type DOf1<O> = "to" extends keyof O ? (NonNullable<O["to" & keyof O]> extends ActorId<any, infer D> ? D : unknown) : unknown
/** The options' keys `Actor.tool` reads, any other (a misspelled `to`) as never: refused. */
type KnownKeys<O> = { readonly [K in keyof O]: K extends keyof MethodToolOptions ? O[K] : never }
// (three signatures, decision 266: none given; options inferred whole from a required parameter, `O & KnownKeys<O>`,
// so a union, `c ? { to } : { name }`, or options that may be undefined, a helper's `options?`, are read member by
// member, as the runtime reads each (an optional parameter's `| undefined`, or a homomorphic mapped type alone,
// infers O from one member: the other was refused, or read wrongly, bound and named); and a helper's generic
// options, which do not fit `KnownKeys` of themselves, through the mapped type alone, read by their constraint)
export function methodTool<Sg extends Signature>(method: Method<Sg>): MethodTool<Sg, Sg["name"], false, unknown>
export function methodTool<Sg extends Signature, const O extends MethodToolOptions<Sg["owner"]> | undefined>(method: Method<Sg>,
  options: O & NoInfer<KnownKeys<O>>): MethodTool<Sg, NameOf<O, Sg["name"]>, BoundOf<O>, DOf<O>>
export function methodTool<Sg extends Signature, const O extends MethodToolOptions<Sg["owner"]>>(method: Method<Sg>,
  options: KnownKeys<O>): MethodTool<Sg, NameOf<O, Sg["name"]>, BoundOf<O>, DOf<O>>
export function methodTool(method: Method<Signature>, options: { readonly to?: ActorId<string, unknown>; readonly name?: string } | undefined = {}): MethodTool {
  if ((method as { kind?: string }).kind !== "method") throw new Error(`Actor.tool: ${method.name} is not an actor's method (a function is a tool as it is)`)
  return { _tag: "MethodTool", name: options.name ?? method.name, method, ...(options.to ? { to: { actor: options.to.actor, key: respelled(undefined, options.to.key) } } : {}) }
}

// (and of a tuple, each element that is one name: `[c ? "a" : "b"]` excludes one of them, so neither surely)
type SurelyExcluded<Ex extends ReadonlyArray<string>> = [Ex] extends [UnionToIntersection<Ex>]
  ? (number extends Ex["length"] ? never : { [K in keyof Ex]: [Ex[K]] extends [UnionToIntersection<Ex[K]>] ? Ex[K] : never }[number])
  : never
type MethodToolsOf<D extends ActorDefinitionBase<any, any, any>, Ex extends string> = {
  readonly [K in Exclude<keyof D["methods"] & string, Ex>]: Streams<SignatureOf<D["methods"][K]>> extends true ? never : MethodTool<SignatureOf<D["methods"][K]>, K, true, D>
}[Exclude<keyof D["methods"] & string, Ex>]
/** Every method of one actor as tools bound to it (streaming ones left out):
 *  `Actor.tools(Workspace)(wsId, { exclude: ["upload"] })`. */
// (none for a definition typed as a union, as `Actor.fromId`)
// (only what a tuple surely holds is excluded in the types: a list typed as an array, or a union of lists, may
// exclude none at runtime, so every tool, and its actor's requirement, stays)
export const methodTools = <D extends ActorDefinitionBase<any, any, any>>(d: D): NotUnion<D, <const Ex extends ReadonlyArray<keyof D["methods"] & string> = []>(to: ActorId<D["name"], unknown>, options?: { readonly exclude?: Ex }) => ReadonlyArray<MethodToolsOf<D, SurelyExcluded<Ex>>>> =>
  ((to: ActorId<string, unknown>, options?: { readonly exclude?: ReadonlyArray<string> }) => {
    const excluded = new Set<string>(options?.exclude ?? [])
    return Object.values(d.methods as Record<string, Definition<Signature>>)
      .filter((m) => !excluded.has(m.name) && m.schemas.yields.ast._tag === "Never" && m.schemas.receives.ast._tag === "Never")
      .map((m) => methodTool(m as never, { to: to as never }))
  }) as never

/** What every list of tools must be, checked when it is used (the types check
 *  literal lists; a spread, or a list built at runtime, is checked here): each
 *  a function or a method tool, and none streaming (a tool call is one value). */
export const checkTools = (where: string, tools: ReadonlyArray<ToolkitTool>): void => {
  for (const t0 of tools) {
    if (isClientTool(t0)) {
      if (where === "Harness.loop") throw new Error(`Harness.loop: the tool ${t0.name} is a client; a durable turn calls functions by address, so give a definition (implement a definition with the client: Fn.implement(F)(client))`)
      if (t0.client.schemas.yields.ast._tag !== "Never" || t0.client.schemas.receives.ast._tag !== "Never")
        throw new Error(`${where}: ${t0.name} streams; a streaming function or method cannot be a tool (a tool call is one value)`)
      continue
    }
    const t = t0
    const d = isMethodTool(t) ? t.method : t as Definition<Signature>
    if (!isMethodTool(t) && (t as { kind?: string }).kind !== "function")
      throw new Error(`${where}: ${d.name} is an actor's method; it is a tool through Actor.tool(method, { to })`)
    if (d.schemas.yields.ast._tag !== "Never" || d.schemas.receives.ast._tag !== "Never")
      throw new Error(`${where}: ${isMethodTool(t) ? t.name : d.name} streams; a streaming function or method cannot be a tool (a tool call is one value)`)
  }
}
/** The Effect AI tool of a descriptor. */
export const isMethodTool = (t: unknown): t is MethodTool => typeof t === "object" && t !== null && (t as { _tag?: string })._tag === "MethodTool"
const definitionOf = (t: ToolkitTool): Definition<Signature> => isMethodTool(t) ? t.method
  : isClientTool(t) ? { name: t.name, description: t.description, schemas: t.client.schemas } as unknown as Definition<Signature>
  : t as Definition<Signature>
/** Whether a definition takes nothing (its tool's parameters are then the empty object models send). */
// (a union of void and undefined too, as its type reads it: nothing)
export { nothingAst }
/** Whether an argument takes nothing: void or undefined, or a union of them (as its type reads it). */
export const takesNothingOf = (argument: Schema.Top): boolean => nothingAst(argument.ast as never)
/** Whether an argument may be left out (sent as no body): one taking nothing, or with a void member, as the types
 *  let a call leave it out (decision 255). */
export const mayBeLeftOut = (argument: Schema.Top): boolean => takesNothingOf(argument) || voidMember(argument.ast as never)
const takesNothing = (d: Definition<Signature>) => takesNothingOf(d.schemas.argument)
/** Whether an argument's JSON is not an object (a String, a Union, an Array): as a tool's parameters it
 *  goes as `{ value }`, models and MCP servers requiring an object root. */
export const wrapsValue = (argument: Schema.Top): boolean => {
  // (one taking nothing, a union of void and undefined too, is not wrapped: `takesNothingOf`)
  if (takesNothingOf(argument)) return false
  const doc = Schema.toJsonSchemaDocument(jsonCodec(argument) as never) as { readonly schema: { readonly type?: unknown; readonly $ref?: string }; readonly definitions?: Record<string, { readonly type?: unknown }> }
  const root = typeof doc.schema.$ref === "string" ? doc.definitions?.[refName(doc.schema.$ref)] : doc.schema
  return root?.type !== "object"
}
// a tool's Schemas as JSON (what models and MCP clients send and read: a Date as its ISO text), and an
// argument of none as the empty object (an MCP server requires an object root)
// (`jsonText`, for an MCP server: a result whose JSON is a string goes as its JSON text, quoted, since Effect AI's
// server sends a string as the text itself, which an importer reads as JSON: "123" would come back a number)
// (by the value, as the server unquotes it: any result that encodes to a string, whatever its Schema's shape)
const jsonTextOf = (s: Schema.Top): Schema.Top => Schema.Unknown.pipe(Schema.decodeTo(jsonCodec(s) as never, SchemaTransformation.transform({
  decode: (e: unknown) => typeof e === "string" ? JSON.parse(e) : e,
  encode: (j: unknown) => typeof j === "string" ? JSON.stringify(j) : j
}) as never)) as never
const toolOf = (t: ToolkitTool, jsonText = false) => {
  const d = definitionOf(t)
  return Tool.make(isMethodTool(t) || isClientTool(t) ? t.name : d.name, {
    ...(d.description ? { description: d.description } : {}),
    parameters: (takesNothing(d) ? Tool.EmptyParams
      // (an argument that may be left out, as the types let a call leave it out, has its `value` optional: decision 255)
      : wrapsValue(d.schemas.argument) ? Schema.Struct({ value: mayBeLeftOut(d.schemas.argument) ? Schema.optionalKey(jsonCodec(d.schemas.argument)) : jsonCodec(d.schemas.argument) })
      : jsonCodec(d.schemas.argument)) as never,
    // (an object result never encodes to a string: it keeps its Schema, whose JSON Schema the server publishes)
    success: (jsonText && wrapsValue(d.schemas.result) ? jsonTextOf(d.schemas.result) : jsonCodec(d.schemas.result)) as never,
    failure: jsonCodec(d.schemas.error) as never,
    failureMode: "return"
  })
}
type SigOfTool<T> = T extends MethodTool<infer Sg, any, any> ? Sg : T extends ClientTool<infer Sg, any, any> ? Sg : T extends Definition<infer Sg> ? Sg : never
// (each of a tuple's tools, but not one typed as a union, whose other member the toolkit does not hold; an
// array's, as `Actor.tools` gives, by its element type: every method it names, less those excluded)
type ToolsOf<Ts extends ReadonlyArray<ToolkitTool>> = number extends Ts["length"]
  ? { readonly [T in Ts[number] as OneLiteral<ToolName<T>> extends true ? ToolName<T> : never]: ToolOf<SigOfTool<T>, ToolName<T>> }
  // (nor one whose name is a union of literals, `x ? "a" : "b"`, which it has one of, nor `string`, which
  // would type every name: either is known only at runtime)
  : { readonly [K in keyof Ts & `${number}` as [Ts[K]] extends [UnionToIntersection<Ts[K]>] ? (OneLiteral<ToolName<Ts[K]>> extends true ? ToolName<Ts[K]> : never) : never]: ToolOf<SigOfTool<Ts[K]>, ToolName<Ts[K]>> }
type FunctionsOf<Ts extends ReadonlyArray<ToolkitTool>> = Exclude<Ts[number], MethodTool<any, any, any> | ClientTool<any, any, any>>
/** The actor types method tools call (Effect code reaching an actor needs it available, as `Actor.fromId` does). */
type ToolActors<Ts extends ReadonlyArray<ToolkitTool>> = Extract<Ts[number], MethodTool<any, any, any, any>> extends infer T
  // (a definition without the tool's method is a requirement no Layer provides: in the requirements, not
  // in Actor.tool's arguments, so a generic helper's tool, whose definition is not known, still builds)
  // (a method known only at runtime, `Fn.MethodTool`'s `Signature`, names no actor type: checked when built)
  ? (T extends MethodTool<infer Sg, any, any, infer D> ? (unknown extends D ? (KnownAtRuntime<Sg> extends true ? never : ActorWithMethod<Sg["owner"], Sg["name"], Sg>) : ActorAvailableOf<D> | NoSuchMethod<D, Sg>) : never) : never
/** Each function tool's evidence, element by element (an `any` signature would swallow a union). */
type FnRequirementsOf<Ts extends ReadonlyArray<ToolkitTool>> = (FunctionsOf<Ts> extends infer F ? (F extends Definition<infer Sg> ? FnAvailableOf<Sg> : never) : never)
  | (Extract<Ts[number], ClientTool<any, any, any>> extends infer T ? (T extends ClientTool<any, any, infer R> ? R : never) : never)
/** What is not a tool, as a requirement no Layer provides (in the result, not the arguments, so a
 *  helper forwarding its list builds): a streaming function or method, an unbound method tool. */
export type NotATool<Ts extends ReadonlyArray<unknown>> = StreamingTool<Ts> | (Ts[number] extends infer T
  ? (T extends unknown ? (StreamsAsTool<T> extends true ? never
    : T extends MethodTool<any, any, infer B> ? (true extends B ? never : { readonly "Fn.toolkit's method tools are bound (Actor.tool(method, { to }))": ToolName<T> }) : never) : never) : never)
/** A streaming function or method among tools, as a requirement no Layer provides (a call as a tool is one value). */
export type StreamingTool<Ts extends ReadonlyArray<unknown>> = Ts[number] extends infer T
  ? (T extends unknown ? (StreamsAsTool<T> extends true ? { readonly "a streaming function or method is not a tool (a call is one value)": ToolName<T> } : never) : never) : never
/** Whether a tool streams (by its parts, decided on a generic name; one known only at runtime, an MCP
 *  tool's, is checked when the list is built). */
type StreamsAsTool<T> = (T extends MethodTool<infer Sg, any, any> ? Sg : T extends ClientTool<infer Sg, any, any> ? Sg : T extends Definition<infer Sg> ? Sg : never) extends infer Sg
  ? (KnownAtRuntime<Sg> extends true ? false : Sg extends { readonly yields: infer Y; readonly receives: infer R } ? ([Y] extends [never] ? ([R] extends [never] ? false : true) : true) : false) : false
/** `Fn.toolkit` calls a method tool's actor itself, so each must name it. */
type BoundOnly<T> = T extends MethodTool<any, any, infer B> ? (B extends true ? T : never) : T

/**
 * An Effect AI toolkit of these tools, and the Layer of its handlers: a
 * function's calls its client (so the Layer requires `Fn.Available` for
 * each), a method tool's calls its actor (it must be bound: `to`).
 */
/** Whether the toolkit being built is an MCP server's (its tools are made as it is called). */
let jsonTextResults = false
/** `toolkit` for an MCP server: a string result as its JSON text (see `toolOf`). */
export const toolkitForMcp = (...tools: ReadonlyArray<ToolkitTool>): { readonly toolkit: unknown; readonly handlers: unknown } => {
  jsonTextResults = true
  try { return toolkit(...(tools as [])) } finally { jsonTextResults = false }
}
export const toolkit = <const Ts extends ReadonlyArray<ToolkitTool>>(...tools: Ts): {
  readonly toolkit: Toolkit.Toolkit<ToolsOf<Ts>>
  readonly handlers: Layer.Layer<Tool.HandlersFor<ToolsOf<Ts>>, never, FnRequirementsOf<Ts> | ToolActors<Ts> | NamedTwice<Ts> | NotATool<Ts> | ([Extract<Ts[number], MethodTool<any, any, any>>] extends [never] ? never : ShemProvider)>
} => {
  const list = tools as unknown as ReadonlyArray<ToolkitTool>
  checkTools("Fn.toolkit", list)
  for (const t of list) if (isMethodTool(t) && !t.to) throw new Error(`Fn.toolkit: the method tool ${t.name} is not bound to an actor (Actor.tool(method, { to }))`)
  // the types check literal lists; a spread (Actor.tools(...)) is checked here
  const names = list.map((t) => isMethodTool(t) || isClientTool(t) ? t.name : (t as Definition<Signature>).name)
  const twice = names.filter((n, i) => names.indexOf(n) !== i)
  if (twice.length > 0) throw new Error(`Fn.toolkit: tool name${twice.length > 1 ? "s" : ""} ${[...new Set(twice)].map((n) => `"${n}"`).join(", ")} used twice`)
  const tk = Toolkit.make(...list.map((t) => toolOf(t, jsonTextResults))) as unknown as Toolkit.Toolkit<any>
  const handlers = tk.toLayer(Effect.gen(function* () {
    // (no prototype: a tool named `__proto__` is an entry like any other, decision 265)
    const hs: Record<string, (p: unknown) => Effect.Effect<unknown, unknown>> = Object.create(null)
    for (const t of list) {
      if (isClientTool(t)) {
        const c = t.client as unknown as (a: unknown) => Effect.Effect<unknown, unknown>
        const none = takesNothingOf(t.client.schemas.argument), wrapped = wrapsValue(t.client.schemas.argument)
        hs[t.name] = (p) => c(none ? undefined : wrapped ? (p as { value?: unknown }).value : p)
      } else if (isMethodTool(t)) {
        const provider = yield* ShemProvider
        // the evidence: hosted here, or resolved elsewhere, from a definition whose method this is
        const evidence = (yield* actorKey(t.to!.actor)).definition
        // the id respelled through that definition, as every way in respells it
        const to = { actor: t.to!.actor, key: respelled(evidence, t.to!.key) } as ActorId<string>
        const hosted = evidence.methods[t.method.name] as Definition<Signature> | undefined
        if (!hosted || (hosted !== t.method && fingerprint(hosted as never) !== fingerprint(t.method as never)))
          return yield* Effect.die(new Error(`Fn.toolkit: the ${to.actor} available here has no method ${t.method.name} like the tool's`))
        // a minimal definition of the one method, enough to address the actor
        const d = { kind: "actor", name: to.actor, methods: { [t.method.name]: t.method } } as unknown as ActorDefinitionBase<any, any, any>
        const none = takesNothing(t.method as Definition<Signature>), wrapped = wrapsValue(t.method.schemas.argument)
        hs[t.name] = (p0) => { const p = none ? undefined : wrapped ? (p0 as { value?: unknown }).value : p0; return Effect.flatMap(provider.start(to.actor, { id: to }), (started) =>
          (provider.client(d, started) as unknown as (m: unknown) => Effect.Effect<unknown, unknown>)({ _tag: t.method.name, argument: p })) }
      } else {
        const c = fnClient(t as Fn<Signature>) as unknown as (a: unknown) => Effect.Effect<unknown, unknown>
        const none = takesNothing(t as Definition<Signature>), wrapped = wrapsValue((t as Definition<Signature>).schemas.argument)
        hs[(t as Definition<Signature>).name] = (p) => c(none ? undefined : wrapped ? (p as { value?: unknown }).value : p)
      }
    }
    return hs as never
  }) as never)
  return { toolkit: tk as never, handlers: handlers as never }
}
