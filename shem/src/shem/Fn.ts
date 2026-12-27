/** Functions: definitions, implementations, handles. */
export { define, incoming, incomingSchema, outgoing, outgoingSchema } from "./internal/function.js"
export { fnClient as client } from "./internal/launch.js"
/** Interception: server-side on an implementation, client-side on a client (decision 347). */
export { fnIntercept as intercept } from "./internal/intercept.js"
/** Composition operators: each composes clients into a client (decision 340). */
export { andThen, orElse, race, zip, map, mapInput, taggedUnion, cases, provide } from "./internal/compose.js"
export type { OneValueClient, SignatureOfClient, RequirementsOfClient, TaggedArgument, TaggedUnionClient } from "./internal/compose.js"
/**
 * Implement a function locally, as a Layer providing `Fn.Available<F>`; services the implementation uses become the
 * Layer's requirements. A function client can implement a function's definition: `Fn.implement(F)(client)` implements `F` with a composite,
 * requiring what its calls require.
 */
export { implement } from "./internal/launch.js"
export type { FnAvailable as Available, ProvidedFn as AvailableOf, Implementation, FnClient as Client, AnyClient, ClientSignature } from "./internal/launch.js"
export type { Definition, Fn, Incoming, Outcome, Outgoing, PureSchema, Replay, Signature, SignatureOf, Token } from "./internal/function.js"
export { fold } from "./internal/fold.js"
/** A helper generic over a whole signature takes a request's arguments as `Fn.CallArgs<Sg>` (for `call` and a
 *  request mode's `enter`) and a linked child's start as `Fn.StartOf<Sg>`: decided once the helper is used. */
export type { CallArgs, StartOf } from "./internal/node.js"
export { tool, toolkit } from "./internal/tools.js"
export type { AnyTool, ClientTool, MethodTool, ToolkitTool, ToolName, ToolOf } from "./internal/tools.js"
