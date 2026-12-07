/**
 * The provider SPI: what a platform package (Golem, Effect Cluster,
 * Cloudflare) needs to run Shem actors and functions. Applications use the
 * `shem` entry point; providers use this one.
 *
 * - `ActorHost`: one actor's engine and routes, speaking the wire protocol
 *   (`Wire`, `Address`) through a `Transport` the provider implements.
 * - `fnKey(name)`: the service holding a function's implementation
 *   (`FunctionService`), as `Fn.implement` and `ShemProvider.remote`
 *   provide it, so a provider can execute calls.
 * - `executeCall`: runs one function call as every provider should
 *   (Effects and streaming Channels, elements answered as yielded, the end
 *   encoded; a crash reported as a defect, ending the call as interrupted).
 * - `mapExit`, `methodOf`: helpers for encoding exits and finding methods.
 * - `requirements(impl)`: what an implementation may request (for
 *   permissions).
 * - `ServeOptions`, `FunctionsNeeded`, `ActorsNeeded`, `ActorTypesCalled`,
 *   `Served`: for a `serve` whose types check that every function its
 *   actors call is implemented, and (where every actor type must be served
 *   together) every actor type they create or call is served.
 * - `fingerprint`, `makeRegistry`, `callJson`: comparing a definition with
 *   an implementation's, the ambient registry over what a provider hosts and
 *   publishes, and a published function called with JSON (for a provider
 *   such as Effect Cluster's, which implements the whole `Provider`).
 */
export { ActorHost, mapExit, methodOf } from "./internal/host.js"
export { mayBeLeftOut, takesNothingOf } from "./internal/tools.js"
export type { Address, HostSnapshot, Transport, Wire } from "./internal/host.js"
export { fnKey, otherFunctions, requirements } from "./internal/launch.js"
export { callInput, callJson, executeCall, wireExitOf } from "./internal/execute.js"
export { fingerprint } from "./internal/launch.js"
export { makeRegistry } from "./internal/registry.js"
export type { ActorDefinitionBase, ActorId } from "./internal/actor.js"
export type { Definition, Exit, Signature } from "./internal/function.js"
export type { AnyMessage } from "./internal/forms.js"
export type { CallInput } from "./internal/execute.js"
/** Values as JSON through their Schemas, as on the wire and in stores. */
export { fromJson, toJson } from "./internal/json.js"
export { keyOfSegment, keySegment } from "./internal/path.js"
export { canonicalId, canonicalKey, respelled } from "./internal/actor.js"
export type { FunctionService, Relabelled, ActorsNeeded, ActorTypesCalled, DeclaredNeeds, FunctionsNeeded, Requirements, Served, ServedTwice, ServeOptions } from "./internal/launch.js"
export type { ActorImpl, AnyActorImpl } from "./internal/implement.js"
/** Whether a value is an implementation `Actor.implement` made, of the definition it names (for `serve`). */
export { isImplementation } from "./internal/implement.js"
