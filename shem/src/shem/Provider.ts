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
 * - `notStartedFields`, `unconfirmedFields`, `notStartedExit`, `unconfirmedExit` (decision 596): an `Unavailable`
 *   whose reason fixes `ran`, made without one (`NotStarted`: the call did not begin; `Unconfirmed`: the provider cannot
 *   confirm its outcome); `passedOn`, one a call the caller's call made met (`via: "callee"`, `ran: true`); `lawful`,
 *   whether fields keep the laws.
 */
export { ActorHost, SnapshotUndecodable, mapExit, methodOf } from "./internal/host.js"
export { EXHAUSTED_RETRY_AFTER, retryAfterOf, Unavailable, UnavailableFields, UnavailableReason, isExhausted, isUnavailableExit, lawful, notStartedExit, notStartedFields, passedOn, passedOnExit, reasonText, runUnendedWords, unavailableExit, unavailableFields, unavailableIn, unavailableOf, unconfirmedExit, unconfirmedFields } from "./internal/unavailable.js"
export type { FreeReason, LawfulFields, UnavailableExit } from "./internal/unavailable.js"
export { mayBeLeftOut, takesNothingOf } from "./internal/tools.js"
export type { Address, HostSnapshot, Transport, Wire } from "./internal/host.js"
export { fnKey, keptRun, otherFunctions, permissions } from "./internal/launch.js"
export { callInput, callJson, executeCall, wireExitOf } from "./internal/execute.js"
export { fingerprint, sleepUntil, ReceiptNotFound, ReceiptRetention, CallTableBounds, checkTableBounds, receiptNotFound, receiptRetentionMillis, receiptRetentionOption, maxReceiptRetentionOption, retentionFor, checkRetentions, MaxReceiptRetention } from "./internal/launch.js"
export { makeRegistry } from "./internal/registry.js"
export type { ActorDefinitionBase, ActorId } from "./internal/actor.js"
export type { Definition, Exit, Exit as WireExit, Signature } from "./internal/function.js"
export type { AnyMessage } from "./internal/forms.js"
/** Told once a receipt's call has found its record, before any element or end (a provider whose attach is not built on
 *  `InvocationPort` reads it from the call's context and calls it): `Http.handler` answers a re-attach that streams once it
 *  is, so a receipt with no record is a 404 (ticket 32). */
export { AttachFound } from "./internal/forms.js"
export { KeyGiven, keyedBy, SHEM_KEY } from "./internal/given.js"
export { callKey, implementationKeyed, routerKeyed } from "./internal/keyed.js"
/** An attach over HTTP that leaves at its bound, its invocation running on (decision 517): `Http.handler` provides it to a
 *  re-attach's call, sets `leaving` before it interrupts the call, and reads `received`, the elements its caller sent
 *  that reached the invocation. A provider whose attach is not built on `InvocationPort` reads it, as `AttachFound`.
 *  A provider that serves the attach in another process applies the bound there (`AtBound`, given to its port's
 *  `start`), so that leaving is the attach's own answer, never a message beside the request's end. */
export { AttachBound, AttachLeave } from "./internal/forms.js"
export type { AtBound, Leave } from "./internal/forms.js"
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
export { RECEIPT_RETENTION } from "./internal/local.js"
export { ATTACH_BOUND, CALLER_LEASE, CALLER_RENEW, DEFAULT_LEASE, END_KEPT, HELD_CHARS, HELD_ELEMENTS, HELD_INPUT_CHARS, HELD_INPUT_ELEMENTS, hasInputRoom, hasRoom, runAhead, sizeOf } from "./internal/bounds.js"
export { refusedTurnWaitOf } from "./internal/launch.js"
/** The callee's table of calls by idempotency key (decision 780): its bounds' type and defaults, and the table itself, a
 *  pure value a provider keeps with its actor's state. */
export { DEFAULT_TABLE_BOUNDS, emptyTable, entryBytes, keptOf, lookup, record } from "./internal/call-table.js"
export type { CallTable, KeptEnd, Lookup, TableBounds, TableEntry } from "./internal/call-table.js"
/** A function's table of calls by key (decision 815): its shard, what it keeps of an end, the key a call is found by, and
 *  its one wording of every answer it gives without a run (decision 391), shared by every provider that keeps one. */
export { FN_END_REFUSED, fnShardOf, fnStartRefused, fnUnconfirmedWhy } from "./internal/call-table.js"
export type { FnEnded } from "./internal/call-table.js"
export { keptKey } from "./internal/host.js"
export { unsafeToRepeat } from "./internal/function.js"
// the inspection routes' shared parts (decision 496, tickets 65 to 71): their paths, the gate's refusal, the 501, the
// listing's page; and a SQLite store's time columns (ticket 65)
export { actorsBody, DEFAULT_LIMIT, inspectionGate, inspectionPath, inspectionVerifierOf, isKey, isUnsupported, listed, MAX_LIMIT, NOT_ENABLED, notEnabled, pageFrom, pageOf, storeActors, turnOf, unsupported } from "./internal/inspection.js"
export type { ActorPage, GateRefusal, InspectionPath, InspectionVerifier, ListedActor, PageRequest, Stamps, Unsupported } from "./internal/inspection.js"
// an actor type's methods and their Schemas (ticket 459): the body every router's `GET /<actor>?methods` answers
export { methodsBody } from "./internal/openapi.js"
// an actor type's modes (ticket 511): the body every router's `GET /<actor>?modes` answers, from the implementation it
// hosts, and the 501 of a router that does not host the type
export { modesBody, notHosted, permissionsBody } from "./internal/statics.js"
export type { ModeShape, ModesBody, ModeTarget, PermissionsBody } from "./internal/statics.js"
// an actor's history (ticket 69): the route's page, the document, and Golem's oplog mapped to it (its host API's entries)
export { HISTORY_DEFAULT, HISTORY_MAX, historyPageFrom, historyQueryOf } from "./internal/inspection.js"
export type { History, HistoryPage, HistoryTurn, HistoryWire } from "./internal/inspection.js"
export { GOLEM_CONTROL_WIRES, GOLEM_ENVELOPE, GOLEM_WIRE_FIELDS, historyOfOplog, oplogDocumentOfHost, oplogDocumentOfRest, queuedCallsOfOplog, queuedOfOplog } from "./internal/history.js"
export type { OplogDocument } from "./internal/history.js"
// the calls a provider keeps, as `shem calls` lists them (ticket 67): the document a provider's `calls` answers, made
// from what it keeps, and the router's page of it
export { CALL_KINDS, CALL_STATES, callCursor, callPageFrom, callsOf, endOf, inScope, isCallCursor, isoOf, keptCall, actorTimedCalls, keeperTimedCalls, openCalls, submittedCall, unreadCall } from "./internal/inspection.js"
export type { CallEnd, CallKind, CallPage, CallReceipt, CallScope, CallsRequest, CallState, CallTarget, ListedCall } from "./internal/inspection.js"
// the events a provider reports, as `shem events` prints them (ticket 68): a line from an event, and the log line a
// provider without a process-wide stream writes for each (`EVENT_MARK`), which `shem events --wrangler` and `--golem` read
export { EVENT_MARK, EVENT_WIRES, eventLine, eventLog, eventOfLog, eventsOf, inEventScope, isEventLine } from "./internal/inspection.js"
export type { EventLine, EventScope, EventWire } from "./internal/inspection.js"
export { stampColumns, stampsOf } from "./internal/launch.js"
// one actor, as `shem inspect` shows it (ticket 66): the document a provider's `inspect` answers, made from its parts
export { addressText, inspectedOf } from "./internal/inspect.js"
export type { Inspected, InspectedMode } from "./internal/inspect.js"
// cancelling a submitted invocation (ticket 70): the route's path, an end as it answers it, and its answer
export { cancelledOf, cancelPathFor, cancelPathOf, CANNOT_CANCEL, endJsonOf, INTERRUPTED, isCancelled, NOT_SUBMITTED } from "./internal/cancel.js"
export type { Cancelled, CancelEnd, CancelPath } from "./internal/cancel.js"
// timed triggers' references and their cancel (ticket 71): the routes' paths, the `Shem-Timer` header, the answers
export { CANNOT_CANCEL_TIMER, freshTimerId, isTimerCancelled, isTimerRef, SHEM_TIMER, TIMER_CANCELLED, TIMER_NOT_PENDING, timerCancelPathFor, timerCancelPathOf, timerRefOf, timerTargetOf } from "./internal/timers.js"
export type { TimerCancelled, TimerCancelPath, TimerRef, TimerTarget } from "./internal/timers.js"
