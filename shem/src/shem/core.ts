/**
 * The foundation: node types written directly as decide / evolve / effects,
 * with a Schema for every decision. The handler API (implement.ts) compiles
 * to this; use it when an actor's decisions should be domain values in the
 * log rather than handler steps.
 */
import { Schema } from "effect"
import type { Method } from "./internal/actor.js"
import type { Definition, PureSchema, Signature, Token } from "./internal/function.js"
import type { ChildrenKeys, UsesKeys, Ctx, Def, In, MkSpec, UsesOf, Ops, Out, ProvidesField, Slots, StartWithField, TypeOf } from "./internal/node.js"
import { make } from "./internal/node.js"
import { checkJson } from "./internal/json.js"
import type { InitField } from "./internal/implement.js"
export { one, linked, many, modes } from "./internal/node.js"
export { engine } from "./internal/engine.js"
export type { ActorIn, ActorOut, Engine, NodeState, Op, Path } from "./internal/engine.js"

type V0<ST> = TypeOf<ST, null>
type Cx<R extends "invocation" | "request" | "mode", Sg extends Signature, ST, X, Er, Em, U> = MkSpec<R, Sg, V0<ST>, unknown, X, Er, Em, U, unknown>
// (a decision is never `undefined`: `decide`'s undefined means none, so a Schema admitting it would drop decisions;
// refused when the node is built, as a check on a generic Schema could not decide it)
// (and a state is kept as its Schema's JSON: one whose values cannot cross JSON exactly is refused, as the handler
// API's `Child.invocation` and `Child.request` refuse it, decision 257)
const decisionChecked = <A extends { readonly decision?: unknown; readonly state?: unknown }>(where: string, cfg: A): A => {
  const ds = cfg.decision as Schema.Top | undefined
  if (ds !== undefined && Schema.is(ds as never)(undefined)) throw new Error("Core: a decision's Schema may not admit undefined (decide's undefined means no decision)")
  if (Schema.isSchema(cfg.state)) checkJson(`${where}: the state`, cfg.state as Schema.Top)
  // (a decision is logged as its Schema's JSON and replayed from it: one whose values cannot cross JSON exactly is
  // refused, as the state is; a replay read it back garbled, adversarial pass 92)
  if (ds !== undefined) checkJson(`${where}: the decision`, ds)
  return cfg
}
/** A foundation node config: Schemas and values first, then the functions. */
export type CoreConfig<C extends import("./internal/node.js").Spec, Sg extends Signature, ST, DS, S extends Slots, U> = ChildrenKeys<S> & UsesKeys<U> & {
  readonly children?: S
  readonly state?: ST
  readonly decision?: DS
  readonly uses?: { readonly [K in keyof U]: Token<U[K]> }
  readonly decide?: (ctx: Ctx<C, S> & { readonly input: In<C, S> }) => TypeOf<DS> | undefined
  readonly evolve?: (state: V0<ST>, decision: TypeOf<DS>, ctx: Ctx<C, S>) => V0<ST>
  readonly effects?: (ctx: Ctx<C, S> & { readonly decision: TypeOf<DS> } & Ops<C, S>) => ReadonlyArray<Out>
} & InitField<ST, Sg["argument"]> & StartWithField<S, V0<ST>> & ProvidesField<C, S, U>

/** A child actor handling each invocation of `m`, written as decide / evolve / effects. */
export const invocation = <Sg extends Signature, ST extends PureSchema | undefined = undefined, DS extends PureSchema | undefined = undefined, S extends Slots = {}, U = {}>(
  m: Method<Sg>, cfg: CoreConfig<Cx<"invocation", Sg, ST, Sg["result"], Sg["error"], Sg["yields"], U>, Sg, ST, DS, S, U>
): Def<MkSpec<"invocation", Sg, V0<ST>, TypeOf<DS>, Sg["result"], Sg["error"], Sg["yields"], UsesOf<U, S>, never>, NoInfer<S>> =>
  make("invocation", { ...decisionChecked("Core.invocation", cfg), target: m }) as never
/** A child actor for one request of `d`, written as decide / evolve / effects. */
export const request = <Sg extends Signature, ST extends PureSchema | undefined = undefined, DS extends PureSchema | undefined = undefined, S extends Slots = {}, ES extends PureSchema | undefined = undefined, U = {}>(
  d: Definition<Sg>, cfg: { readonly emit?: ES } & CoreConfig<Cx<"request", Sg, ST, Sg["result"], Sg["error"], TypeOf<ES>, U>, Sg, ST, DS, S, U>
): Def<MkSpec<"request", Sg, V0<ST>, TypeOf<DS>, Sg["result"], Sg["error"], TypeOf<ES>, UsesOf<U, S>, never>, NoInfer<S>> =>
  make("request", { ...decisionChecked("Core.request", cfg), target: d }) as never
