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
 * - `permissions(impl)`: what an implementation may request (for
 *   permissions).
 * - `HostOptions`, `FunctionsRequired`, `ActorsRequired`, `ActorTypesCalled`,
 *   `HostedTogether`: for a provider's `host` whose types check that every
 *   function its actors call is implemented, and (where every actor type
 *   must be hosted together) every actor type they create or call is hosted.
 * - `WireExit` (`Exit`): how a call ended, as on the wire.
 * - `fingerprint`, `makeRegistry`, `callJson`: comparing a definition with
 *   an implementation's, the registry over what a provider hosts and
 *   registers, and a registered function called with JSON (for a provider
 *   such as Effect Cluster's, which implements the whole `Provider`).
 * - `DEFAULT_LEASE`, `refusedTurnWaitOf`: the lease every provider
 *   defaults to (Effect Cluster's shard lease as Shem sets it), and
 *   `ShemProvider.RefusedTurnWait` in milliseconds, a provider's lease
 *   where it is unset (decision 481).
 * - `sleepUntil(at)`: waits until `Date.now()` reaches `at`, never before
 *   (Node's timers may end a wait a millisecond early by the wall clock):
 *   how a provider waits for a timer's or a triggered call's time.
 * - `SnapshotUndecodable`, `ActorHost.refuse`, `unavailableExit` (ticket 13): an actor whose snapshot the code now
 *   running cannot read is not hosted; `refuse` answers what comes for it, as every provider must.
 */
export { ActorHost, SnapshotUndecodable, mapExit, methodOf } from "./internal/host.js"
export { Unavailable, UnavailableFields, UnavailableReason, isUnavailableExit, reasonText, unavailableExit, unavailableFields, unavailableIn, unavailableOf } from "./internal/unavailable.js"
export type { UnavailableExit } from "./internal/unavailable.js"
export { mayBeLeftOut, takesNothingOf } from "./internal/tools.js"
export type { Address, HostSnapshot, Transport, Wire } from "./internal/host.js"
export { fnKey, otherFunctions, permissions } from "./internal/launch.js"
export { callInput, callJson, executeCall, wireExitOf } from "./internal/execute.js"
export { fingerprint, sleepUntil } from "./internal/launch.js"
export { makeRegistry } from "./internal/registry.js"
export type { ActorDefinitionBase, ActorId } from "./internal/actor.js"
export type { Definition, Exit, Exit as WireExit, Signature } from "./internal/function.js"
export type { AnyMessage } from "./internal/forms.js"
export type { CallInput } from "./internal/execute.js"
/** Values as JSON through their Schemas, as on the wire and in stores. */
export { fromJson, issuesOf, keyIssuesOf, toJson } from "./internal/json.js"
export type { JsonIssue } from "./internal/json.js"
export { keyOfSegment, keySegment } from "./internal/path.js"
export { canonicalId, canonicalKey, respelled } from "./internal/actor.js"
export type { FunctionService, Relabelled, ActorsRequired, ActorTypesCalled, DeclaredRequirements, FunctionsRequired, Permissions, HostedTogether, TwiceHosted, HostOptions } from "./internal/launch.js"
export type { ActorImpl, AnyActorImpl } from "./internal/implement.js"
/** Whether a value is an implementation `Actor.implement` made, of the definition it names (for `host`). */
export { isImplementation } from "./internal/implement.js"
/** The bound on what a caller holds unread, the same on every provider: its constants, how an element is measured,
 *  whether there is room, and a function run's Channel run ahead of its caller within it. */
export { CALLER_LEASE, CALLER_RENEW, DEFAULT_LEASE, END_KEPT, HELD_CHARS, HELD_ELEMENTS, hasRoom, runAhead, sizeOf } from "./internal/bounds.js"
export { refusedTurnWaitOf } from "./internal/launch.js"
