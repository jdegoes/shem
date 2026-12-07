/** Functions: definitions, implementations, handles. */
export { define, incoming, incomingSchema, outgoing, outgoingSchema } from "./internal/function.js"
export { intercept, fnClient as client } from "./internal/launch.js"
import type { Layer } from "effect"
import type * as Policy from "./Policy.js"
import type { Fn as FnOf, Signature } from "./internal/function.js"
import type { Implementation, ProvidedFn } from "./internal/launch.js"
import { implement as implementOne } from "./internal/launch.js"
import type { Composite, PartsAvailable } from "./internal/compose.js"
import { compositeRun, isComposite } from "./internal/compose.js"
/** Composition operators: each gives a function's definition from others' (decisions 329 and 331). */
export { andThen, orElse, race, zip, map, mapInput, taggedUnion, cases } from "./internal/compose.js"
export type { Composite, CompositeOptions, NamedOptions, TaggedArgument } from "./internal/compose.js"
/**
 * Implement a function locally, as a Layer providing `Fn.Available<F>`; services the implementation uses become the
 * Layer's requirements. A composite (`Fn.andThen`, `Fn.race`, ...) needs no run: `Fn.implement(C)()` calls its parts,
 * and requires each to be available.
 */
export const implement: {
  <Sg extends Signature, P extends Signature, R = never>(f: Composite<Sg, P, R>): {
    (): Layer.Layer<ProvidedFn<Sg>, never, PartsAvailable<P> | R>
    <Env = never>(run: Implementation<Sg, Env>, policy?: Policy.Options<Sg["error"]>): Layer.Layer<ProvidedFn<Sg>, never, Env>
  }
} & typeof implementOne = ((f: FnOf<Signature>) => {
  const one = (implementOne as (f: FnOf<Signature>) => unknown)(f)
  return isComposite(f) ? (run?: unknown, policy?: unknown) => (one as (r: unknown, p?: unknown) => unknown)(run ?? compositeRun(f), policy) : one
}) as never
export type { FnAvailable as Available, ProvidedFn as AvailableOf, Implementation, FnClient as Client } from "./internal/launch.js"
export type { Definition, Exit as WireExit, Fn, Incoming, Outcome, Outgoing, PureSchema, Signature, SignatureOf, Token } from "./internal/function.js"
export { fold } from "./internal/fold.js"
/** A helper generic over a whole signature takes a request's arguments as `Fn.CallArgs<Sg>` (for `call` and a
 *  request mode's `enter`) and a linked child's start as `Fn.StartOf<Sg>`: decided once the helper is used. */
export type { CallArgs, StartOf } from "./internal/node.js"
export { toolkit } from "./internal/tools.js"
export type { AnyTool, MethodTool, ToolName, ToolOf } from "./internal/tools.js"
