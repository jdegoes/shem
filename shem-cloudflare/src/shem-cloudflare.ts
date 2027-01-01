/**
 * Shem on Cloudflare: actors as Durable Objects.
 *
 * - **An actor is a Durable Object** (`ShemActor`, named `<type>/<key>`):
 *   its host's snapshot is kept in the object's storage after every wire;
 *   wires arrive by `fetch` (`/deliver`).
 * - **Messages between actors** are fetches to the target object; objects
 *   accept requests while awaiting, so two actors calling each other do not
 *   deadlock.
 * - **Timers** are the object's alarm (a stored list of due wires).
 * - **Functions** run in a Durable Object of their own, one per calling
 *   actor (`shem.fn/<digest of the caller's name>`), and answer it by fetch:
 *   a call outlives its caller's object (ticket 9).
 * - **External calls** enter through the Worker (`POST /call`, or
 *   `Http.handler`'s routes, which the Worker serves by running
 *   `Http.handler` over a provider of its own: creation, receipts and
 *   methods that receive too, ticket 15) and wait in the actor's object for
 *   the invocation's end. A submitted invocation's record is kept in its
 *   actor's object, written with its snapshots. Functions are served at
 *   `/fn/<name>` (ticket 23), each call run in a function object of its own;
 *   one triggered at a time (`Trigger-At`) is kept in one (ticket 21).
 * - **The `functions` Layer** is built once as the Worker starts, so a Layer
 *   that fails or names a missing remote function stops it starting, as on
 *   memory (ticket 22).
 * - **A function's `triggerAt`** made by Effect code in a function object is
 *   kept in that object's storage with its alarm, until the call has ended
 *   (ticket 14).
 * - **A function's implementation** uses the whole client API (ticket 17):
 *   its function object's provider reaches the actors' objects as the
 *   Worker's does, calls functions through the implementations built there,
 *   and runs the call again (at least once, with its key) when an object one
 *   of its operations reached is lost mid-answer. A call triggered at a time
 *   is a timer of its actor's object.
 *
 * - **Streams to external callers**: a streaming method answers NDJSON,
 *   one line per element as it arrives, then the exit.
 *
 * - **Recovery**: a function object keeps each call it runs (and what its
 *   caller sent it) until its end is delivered; one evicted re-runs them
 *   from its alarm, or when the caller, restored, asks again (at least once,
 *   with the same key), as the SQLite provider does. An object with sends
 *   still to go keeps an alarm, which sends them if it is evicted first
 *   (ticket 8).
 */
import { Cause, Duration, Effect, Exit, Fiber, Layer, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Http, Idempotency, ShemProvider } from "shem"
import { CALLER_LEASE, CALLER_RENEW, DEFAULT_LEASE, END_KEPT, refusedTurnWaitOf, runUnendedWords, HELD_CHARS, HELD_ELEMENTS, hasInputRoom, hasRoom, sizeOf, ActorHost, SnapshotUndecodable, Unavailable, unavailableExit, unconfirmedExit, unconfirmedFields, notStartedFields, callInput, callJson, canonicalId, executeCall, fingerprint, fnKey, fromJson, isImplementation, issuesOf, keyIssuesOf, makeRegistry, mapExit, methodOf, otherFunctions, respelled, mayBeLeftOut, takesNothingOf, toJson, receiptNotFound, receiptRetentionOption, maxReceiptRetentionOption, retentionFor, checkRetentions } from "shem/provider"
import { channelCall, effectCall } from "shem/internal/forms"
import { endStatus, unavailableEnd, type EndJson } from "shem/internal/end-status"
import { arrive, heardAll } from "shem/internal/heard"
import type { InOrder } from "shem/internal/heard"
import type { InvocationPort } from "shem/internal/forms"
import type { ActorDefinitionBase, ActorId, ActorImpl, AnyActorImpl, Address, CallInput, FunctionService, HostSnapshot, WireExit, ActorsRequired, ActorTypesCalled, DeclaredRequirements, Relabelled, HostedTogether, TwiceHosted, HostOptions, Transport, Wire } from "shem/provider"
import type { Provider } from "shem/internal/launch"
import { isKey, keptRun, listed, pageFrom } from "shem/provider"
import { SHEM_KEY } from "shem/provider"
import { inspectedOf } from "shem/provider"
import { endOf, eventLine, eventLog, EVENT_WIRES } from "shem/provider"

/**
 * One turn's events, as Shem's event log lines on the Worker's log (ticket 68): the wire delivered to the actor `name`
 * (`<type>/<key>`), and each element and end the turn answers a caller that is no actor (an HTTP caller, a receipt), under
 * that actor, as `ShemProvider.events` reports them on memory. A Worker has no process-wide stream: `wrangler tail
 * --format json` carries these lines, which `shem events --wrangler <worker>` reads back. (cloudflare-local keeps them
 * off the command's stdout.)
 */
const logEvents = (name: string, wire: Wire, sends: ReadonlyArray<{ readonly to: Address; readonly wire: Wire }>): void => {
  const at = Date.now()
  const say = (w: Wire) => console.log(eventLog(eventLine({ actor: name, wire: w.t, ...("handle" in w && typeof w.handle === "string" ? { handle: w.handle } : {}),
    ...(w.t === "invoke" ? { method: w.method } : {}), ...(w.t === "end" ? { end: endOf(w.exit) } : {}) }, at)))
  if ((EVENT_WIRES as ReadonlyArray<string>).includes(wire.t)) say(wire)
  for (const s of sends) if (s.to.kind !== "actor" && s.to.kind !== "function" && (s.wire.t === "element" || s.wire.t === "end") && s.wire.toCaller) say(s.wire)
}
import type { Inspected } from "shem/provider"
import type { ActorPage, ListedActor, PageRequest, Unsupported } from "shem/provider"
import { keptCall, submittedCall } from "shem/provider"
import { cancelledOf, endJsonOf, NOT_SUBMITTED, type Cancelled } from "shem/provider"
import { freshTimerId, isTimerCancelled, SHEM_TIMER, TIMER_CANCELLED, TIMER_NOT_PENDING, timerRefOf, type TimerCancelled, type TimerRef } from "shem/provider"
import type { CallScope, ListedCall } from "shem/provider"
import { Context } from "effect"
import { refuseUnknownKeys } from "shem/internal/function"
import { checkTableBounds, DEFAULT_TABLE_BOUNDS, type TableBounds } from "shem/provider"
import { emptyTable, FN_END_REFUSED, fnShardOf, fnStartRefused, fnUnconfirmedWhy, keptKey, keptOf, lookup, record, unsafeToRepeat, type CallTable, type FnEnded, type Lookup } from "shem/provider"
import { WATCHDOG } from "./watchdog.js"
import { shown } from "shem/internal/options"

/** The parts of the Workers runtime this provider uses. */
/** What a transaction may do (the storage's own reads and writes, committed together). */
interface StorageOps {
  get<T>(key: string): Promise<T | undefined>
  // (several keys at once: at most `MAX_KEYS`)
  get<T>(keys: ReadonlyArray<string>): Promise<Map<string, T>>
  put(key: string, value: unknown): Promise<void>
  // (several keys at once, at most `MAX_KEYS`: written together, atomically)
  put(entries: Record<string, unknown>): Promise<void>
  delete(key: string): Promise<boolean>
  delete(keys: ReadonlyArray<string>): Promise<number>
}
interface DurableObjectState {
  // (its id, whose text `idFromString` reads back: where a function's timer kept in a function object is, ticket 71)
  readonly id?: { toString(): string }
  readonly storage: StorageOps & {
    // (`end`: keys before it only)
    // (`startAfter`: keys after it only)
    list<T>(options: { readonly prefix: string; readonly limit?: number; readonly end?: string; readonly startAfter?: string }): Promise<Map<string, T>>
    setAlarm(at: number): Promise<void>
    getAlarm(): Promise<number | null>
    transaction<A>(f: (txn: StorageOps) => Promise<A>): Promise<A>
  }
}
/** The most keys one `get`, `put` or `delete` takes: Cloudflare documents up to 128 (both storage backends,
 *  https://developers.cloudflare.com/durable-objects/api/storage-api/; Miniflare does not enforce it). */
const MAX_KEYS = 128
const batches = <A>(xs: ReadonlyArray<A>): Array<ReadonlyArray<A>> => {
  const out: Array<ReadonlyArray<A>> = []
  for (let i = 0; i < xs.length; i += MAX_KEYS) out.push(xs.slice(i, i + MAX_KEYS))
  return out
}
/** SHA-256 of a string's UTF-8, as hex. */
const sha256 = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("")
interface Namespace {
  idFromName(name: string): unknown
  // (an id from its 64-digit hex, as the account REST API lists them: ticket 65's listing)
  idFromString?(id: string): unknown
  get(id: unknown): { fetch(url: string, init?: { method?: string; body?: string; signal?: AbortSignal }): Promise<Response> }
}
interface Env { readonly SHEM: Namespace }

const encode = toJson

/**
 * The Worker and its Durable Object class for these actors and functions:
 *
 *     const { ShemActor, worker } = Shem.host({ actors: [counter], functions: price })
 *     export { ShemActor }; export default worker
 */
/** A durable timer: the wire to send, and where, at its time; `timer`, the id of a call triggered at a time (ticket 71:
 *  `freshTimerId()`, which its reference carries and its cancel names; none for an actor's own timers). */
type Timer = { readonly at: number; readonly to: Address; readonly wire: Wire; readonly timer?: string }
/** A timer's storage key: by its time (zero-padded, so keys sort as times), then unique. */
// (then by the order set, a per-object sequence: two of one time fire in the order they were set)
// (its time in microseconds, so two within one millisecond fire earliest first, as on TestRuntime)
const timerKey = (at: number, seq: number): string => `timer:${String(Math.max(0, Math.floor(at * 1000))).padStart(19, "0")}:${String(seq).padStart(12, "0")}`
/** A pending send's storage key, by its sequence number (zero-padded, so keys sort in the order sent). */
// (sends to actors and to this actor's function object: wires to an external caller go to what waits in this object's
// memory, which an eviction loses with them)
const outKey = (seq: number): string => `out:${String(seq).padStart(15, "0")}`
/** A send kept in storage until it has gone: re-sent by a restored object, under the same sequence number. */
type PendingSend = { readonly seq: number; readonly to: Address; readonly wire: Wire }
/** A stream between this actor and another party, by the invocation or call it is of (ticket 111, `bounds.ts`): its
 *  input to an actor's invocation it requested (`in`), its output to an actor calling it (`out`), or its input to a
 *  function call it made (`fin`). A turn that would leave the receiver holding more of it unapplied than the bound
 *  (`HELD_INPUT_ELEMENTS` and `HELD_INPUT_CHARS` for input, `HELD_ELEMENTS` and `HELD_CHARS` for output) waits for room,
 *  as for a caller over a request (`Need`, whose `handle` is then this key). */
const streamKeyOf = (dir: "in" | "out" | "fin", handle: string): string => `~${dir}/${handle}`
const isStreamKey = (k: string): boolean => k.startsWith("~")
/** The stream an outbox send is an element of, if any: to an actor, its outbox entry kept until that actor applied it;
 *  to a function call, until its run took it (`fin:`, which the function object reports, `/fntook`). */
const streamOfSend = (o: { readonly to: Address; readonly wire: Wire }): string | undefined =>
  o.wire.t !== "element" ? undefined
    : o.to.kind === "actor" ? streamKeyOf(o.wire.toCaller ? "out" : "in", o.wire.handle)
    : o.to.kind === "function" && !o.wire.toCaller ? streamKeyOf("fin", o.wire.handle) : undefined
/** An element this actor sent a function call that its run has not taken: its outbox number and size, kept with the
 *  snapshot of the turn that sent it, deleted once the function object reports it taken or the call ends. */
type FnSent = { readonly handle: string; readonly seq: number; readonly size: number }
const fnSentKey = (handle: string, seq: number): string => `fin:${handle}:${seq}`
/** In a function object: a call it runs, by handle, kept until its end is delivered (or its caller interrupts it). */
const fnCallKey = (handle: string): string => `fcall:${handle}`
/** In a function object: an element the caller sent a call, under the number its caller's outbox gave it (so keys sort
 *  in the order sent, and one sent again is stored once), kept with the call: a call run again after an eviction is fed
 *  them again from the start (adversarial pass 112). */
const fnElPrefix = (handle: string): string => `fel:${handle}:`
const fnElKey = (handle: string, seq: number): string => `${fnElPrefix(handle)}${String(seq).padStart(15, "0")}`
/** In a function object: how many runs a call it keeps has had, written as each begins, so each run is numbered after
 *  the last, across evictions; its answers to an actor carry that number (\`run\`), and the actor hears one run of the
 *  call, as on memory: an answer of an earlier run is dropped, and one of a later run after an element it heard ends its
 *  request interrupted and stops the later run (ActorHost's \`admitRun\`, ticket 27's rule, kept on every provider).
 *  (Unnumbered, a call run again after its function object was evicted mid-stream, or after it gave up answering an
 *  actor that could not be reached, spliced its runs: the actor heard the first run's elements, then the second's from
 *  its start, audit 6, finding 16.) Deleted with the call. */
const fnRunKey = (handle: string): string => `frun:${handle}`
/** In a function object: a function call triggered at a time by Effect code running there (`Fn.client(F).triggerAt`,
 *  ticket 14), kept with its time until it is due; then it becomes a call the object keeps (`fcall:`) until it has
 *  ended. */
const fnTriggerKey = (handle: string): string => `ftrig:${handle}`
/** A function's call triggered at a time, as kept (`ftrig:`): its time, its call wire, and its timer's id (ticket 71). */
type FnTrigger = { readonly at: number; readonly wire: Wire; readonly timer?: string }
/** The function object a function's timer `timer` is kept in or found from (ticket 71): its home, named by the id, so a
 *  cancel that has only the reference (`{function, timer}`) reaches it. A call the Worker triggers at a time is kept
 *  there; one Effect code in a function object triggers is kept in that object, and its home keeps where
 *  (`timerHomeKey`). */
const timerHomeName = (timer: string): Promise<string> => fnObjectName(`timer:${timer}`)
/** In a timer's home: the id (`idFromString` text) of the function object that keeps it, when another does. */
const timerHomeKey = (timer: string): string => `tptr:${timer}`
/** In an actor's object: a submitted invocation's record (ticket 15), by its handle (`rcpt-...`, the client address its
 *  answers go to): its method, how many elements it has emitted, and its end once it has one, with when the record is
 *  deleted (`until`: its retention after the end, ticket 32: its submission's, `Invocation.withRetention`, kept as
 *  `retention`, else the host's `receiptRetention`). Its elements are kept under keys of their own, numbered from 1
 *  (zero-padded, so keys sort in the order emitted). */
// (`ahead`: elements that arrived ahead of a gap, by their index in the stream, waiting for it; `held`: an end that
// arrived before every element it counts, until they have: decision 462. Neither is given to one attaching)
type ReceiptRecord = { readonly method: string; readonly n: number; readonly end?: WireExit; readonly until?: number; readonly retention?: number
  /** its idempotency key, when it was submitted and when it ended (ms), kept in the record's own writes (`shem calls`,
   *  ticket 67, decision 496) */
  readonly key?: string; readonly at?: number; readonly endedAt?: number
  readonly ahead?: ReadonlyArray<readonly [number, unknown]>; readonly held?: { readonly exit: WireExit; readonly count: number } }
const receiptKey = (handle: string): string => `rcpt:${handle}`
/** A submission being applied: its handle and method, and its idempotency key and time, kept in its record. */
type Submission = { readonly handle: string; readonly method: string; readonly key?: string; readonly at?: number; readonly retention?: number }
/** A submission's record as it is first written: its method, no elements, its key and time (and its end, if any). */
const firstRecord = (r: Submission, end?: WireExit): ReceiptRecord =>
  ({ method: r.method, n: 0, ...(r.key === undefined ? {} : { key: r.key }), ...(r.at === undefined ? {} : { at: r.at }), ...(r.retention === undefined ? {} : { retention: r.retention }), ...(end === undefined ? {} : { end, endedAt: Date.now() }) })
const receiptElPrefix = (handle: string): string => `rel:${handle}:`
const receiptElKey = (handle: string, n: number): string => `${receiptElPrefix(handle)}${String(n).padStart(15, "0")}`
/** The mark of a submitted invocation's record's deletion (ticket 32), keyed by when it is due (zero-padded, so keys
 *  sort by it), written with the record's end: what the alarm lists to delete records past their retention, reading
 *  only the marks due. */
const receiptDueKey = (due: number, handle: string): string => `rexp:${String(due).padStart(15, "0")}:${handle}`
/** In an actor's or a function object: the end of a call or invocation a caller waits on over a request (its handle
 *  `ext-...` or `hf-...`), with when it was kept, so a caller whose request was cut off (the object evicted, reset)
 *  and that reconnects hears it, whenever it reconnects within `END_HOLD`. Written with the end itself (an actor's
 *  snapshot; a function object's forgetting the call), so no eviction falls between the two; collected `END_HOLD` on,
 *  by the object's alarm. */
const endKey = (handle: string): string => `cend:${handle}`
/** In a function object: the end of a call its caller waits on over a request, with the run it ends, stored before that
 *  end goes to the caller (ticket 507): a call kept through an eviction whose caller had its end (its forgetting refused,
 *  or not yet made) is not run again when the object next loads it, but forgotten, that end kept for a caller that
 *  reconnects (`fnStart`), as Cluster's caller's record stops a run after its end (ticket 505, decision 391). Deleted
 *  as the call is forgotten (`fnForget`). */
const heardKey = (handle: string): string => `fheard:${handle}`
/** The mark of a kept end's expiry, keyed by when it is due to go (zero-padded, so keys sort by it): what the alarm
 *  lists to collect, reading only the marks due, never every kept end. */
const endDueKey = (due: number, handle: string): string => `cexp:${String(due).padStart(15, "0")}:${handle}`
/** In an actor's or a function object: how far the one-time scan of kept ends without an expiry mark (an earlier
 *  deploy's) has got, the last key it read, or `true` once it is done (`scanEnds`); and how many it reads at a time. */
const ENDS_SCANNED = "cendScanned"
const SCAN_BATCH = 128
/** In an actor's object: how many elements an invocation a caller waits on over a request (`ext-...`) has answered so
 *  far, written with each snapshot that answers one, so every element is numbered from the invocation's start across
 *  evictions, and a reconnecting caller can tell whether it missed any; with how many of them, and how many characters
 *  of their JSON, are kept for the caller (`replayKey`), and when the object next checks on them (`releaseKey`).
 *  Deleted with the snapshot that answers its end. */
const elementCountKey = (handle: string): string => `cel:${handle}`
/** In an actor's or a function object: when it first found the caller of `handle` away (no request attached to the call
 *  or invocation), kept so an eviction does not restart the `END_HOLD` a caller may be away; deleted as the caller
 *  attaches again, and with the call. */
const awayKey = (handle: string): string => `caway:${handle}`
/** In an actor's object: the next check on the elements kept for a caller (`replayKey`), keyed by when it is due
 *  (zero-padded, so keys sort by it): what the alarm lists to let a caller away `END_HOLD` go, with or without another
 *  element (`tidy`). */
const releaseKey = (due: number, handle: string): string => `crel:${String(due).padStart(15, "0")}:${handle}`
/** In an actor's or a function object: keys under `prefix` (with their parts) to delete, a batch at a time, each batch
 *  its own write (`tidy`): what a caller let go, an end collected, or a call forgotten leaves, however much it is. */
const purgeKey = (prefix: string): string => `purge:${prefix}`
/** The most entries one batch of a deletion lists (`purge`, `ackBelow`): it then takes elements until it has
 *  `MAX_KEYS` keys, their parts included, and one element at least. */
const PURGE_LIST = 64
/** The most keys one run of the alarm deletes (`purge`): then it comes back at once for the rest. */
const PURGE_BUDGET = 4096
/** The most characters one write of a forgotten call's elements carries (`fnForget`): at most `MAX_KEYS` keys too, each
 *  at most `CHUNK` characters. */
const FORGET_CHARS = 1_000_000
/** What a kept end is: the end (its elements' count in `n`), the run it ends (a function call's), and when it goes. */
type KeptEnd = { readonly at: number; readonly due: number; readonly wire: Wire; readonly run?: string }
/** In an actor's or a function object: an element answered a caller over a request (`ext-...`, `hf-...`) that the caller
 *  has not yet acknowledged, by its number from the start of its run, kept so a caller reconnecting after it was cut off
 *  is given what it missed. An actor's are written with the snapshot that answers each (an eviction loses none); a
 *  function call's are held in its run's memory (an eviction loses the run with them, and the call runs again) and
 *  written with its end, as the call is forgotten. Deleted as the caller acknowledges them (`/ack`), with its end. */
const replayPrefix = (handle: string): string => `cout:${handle}:`
const replayKey = (handle: string, n: number): string => `${replayPrefix(handle)}${String(n).padStart(15, "0")}`
/** What a caller attaching to a call or invocation is given first: its run (a function call's), and the elements it has
 *  answered and the caller has not acknowledged (those before, acknowledged, let go), each with its number; `holding`,
 *  what was answered between reading them and attaching the caller, given after them. */
// (`ask`: a run or turn waits for room for this caller: it is asked to acknowledge what it has had once given these)
type Attached = { readonly run?: string; readonly replay: ReadonlyArray<{ readonly n: number; readonly value: unknown }>; readonly holding?: Holding; readonly ask?: boolean }
/** What waits on a call or invocation over a request: told each element (with its number) and its end; `ask`ed to
 *  acknowledge what it has had, by a run or turn waiting for room (the caller acknowledges only every `ACK_EVERY`
 *  otherwise, and one waiting for fewer would wait for ever). */
type Waiter = { readonly element: (value: unknown, n?: number) => void; readonly end: (end: Wire) => void; readonly ask?: () => void }
/** A waiter that holds what it is told until its caller is attached (`answering`): registered in the same step that
 *  reads what was kept for the caller, so nothing answered after that read is lost (adversarial audit 4, finding 17). */
type Holding = { readonly items: Array<{ readonly value: unknown; readonly n?: number | undefined }>; end?: Wire; asked?: boolean; readonly waiter: Waiter }
/** A request answered with an error, so its caller (the Worker's port) reconnects, rather than an end: what keeping its
 *  attachment needed could not be stored. */
class TryAgain extends Error {
  constructor(readonly reason: unknown) { super(`try again: ${reason instanceof Error ? reason.message : String(reason)}`) }
}
/** How many elements, or characters of their JSON, the Worker's caller reads before the Worker acknowledges them to the
 *  object that answered them (in one batched request per object, with any ends it has read), and at once when the
 *  object asks: an element is acknowledged once the caller has read it (its Channel's consumer took it,
 *  `InvocationPort.read`), not when it reaches the Worker, so what an object holds for a caller is what the caller holds
 *  unread, as on every provider. */
const ACK_EVERY = 32
const ACK_CHARS = 1_000_000
/** The most unacknowledged elements held for a caller over a request (and at most `MAX_REPLAY_CHARS` characters of
 *  their JSON): the bound every provider keeps (`shem/internal/bounds.ts`), except that when none is held what comes
 *  next is held whole: a run's next element, or all of an actor's turn's elements for the caller (so one longer than
 *  `MAX_REPLAY_CHARS`, or a turn's that together exceed a bound, are held alone, as memory applies that turn, rather
 *  than wait for ever: audit 6, finding 15). A connected caller acknowledges every `ACK_EVERY` it reads, and at once
 *  when asked (`{"ack": true}`, sent it by an object waiting for room). A function call's run holds them in memory: one
 *  that would hold more waits, its next element not yet taken, until the caller acknowledges some. An actor's object
 *  keeps them in storage, and its turn that would keep more waits too, before it is applied (the actor goes back to
 *  its stored snapshot, and the wire is tried again once there is room, `ShemActor.deliver`): all of one turn's
 *  elements are kept where none is. Either lets go of a caller away `END_HOLD`, past the longest a caller keeps
 *  reconnecting, so it can no longer come back: nothing more is then held for it, and the run or the turn goes on.
 *  (Unbounded, an endless stream to a caller cut off grew until the object ran out of memory, or its storage grew
 *  without end. An actor's turn that would keep more once let its caller go, attached or not, and a caller whose
 *  acknowledgements lagged, reconnecting, missed elements and heard interruption: audit 5, finding 6.) */
const MAX_REPLAY = HELD_ELEMENTS
const MAX_REPLAY_CHARS = HELD_CHARS
/** A turn refused because it would keep more for a caller than `MAX_REPLAY` or `MAX_REPLAY_CHARS` allow: its sender
 *  holds it and sends it again (an outbox's numbered send, as one its receiver refused; a function call's answer and a
 *  request from outside wait for room instead). */
const NO_ROOM = "no room for a caller's elements"
/** (`need`: what the turn needs room for, where it was refused here, so it is tried again once that room has come) */
class NoRoom extends Error { constructor(readonly need?: Need) { super(NO_ROOM) } }
/** Whether `e` (here, or from another object's `fetch`) is a `NoRoom`. */
const isNoRoom = (e: unknown): boolean => e instanceof Error && e.message.includes(NO_ROOM)
/** A wire to an actor while an invocation of it whose turn the storage refused is not yet stored: refused to its
 *  sender, which sends it again, so the invocation tried again goes first, as on memory, SQLite and Cluster, where a
 *  refused message holds the actor's later ones (decision 481; the coordinator's ruling under decision 391). */
const HELD_BEHIND = "held behind a refused turn of this actor"
class HeldBehind extends Error { constructor() { super(HELD_BEHIND) } }
/** Whether `e` (here, or from another object's `fetch`) is a `HeldBehind`. */
const isHeldBehind = (e: unknown): boolean => e instanceof Error && e.message.includes(HELD_BEHIND)
/** What a turn waiting for room needs, by caller: its elements' count and characters. */
type Need = ReadonlyArray<{ readonly handle: string; readonly count: number; readonly chars: number }>
/** An invoke being delivered (`ShemActor.deliver`): `done` once applied or refused; `waiting` once it first waits for
 *  room, with what it needs (`need`). */
type Opening = { readonly done: Promise<void>; readonly waiting: Promise<void>; need: Need | undefined; readonly ended: () => void; readonly waits: () => void }
/** An acknowledgement from the Worker (`/ack`): see `ShemActor.ack`. */
type Ack = { readonly handle: string; readonly n?: number; readonly run?: string; readonly end?: boolean }
/** A function call's run's elements answered its caller over a request: `next`, how many so far; `items`, those numbered
 *  from `from` on, not yet acknowledged (within `MAX_REPLAY` and `MAX_REPLAY_CHARS` of JSON, `chars`); `off`, once the
 *  caller is let go, when none is held. */
// (`wake`: a run waiting for room, woken as elements are acknowledged or the caller is let go)
type Replay = { next: number; from: number; items: Array<unknown>; sizes: Array<number>; chars: number; off: boolean; wake: Array<() => void> }
/** An element of `size` characters held in `r` (none once off). */
const held = (r: Replay, value: unknown, size: number): void => {
  if (r.off) { r.from = r.next; return }
  r.items.push(value); r.sizes.push(size); r.chars += size
}
/** Whether elements `held` (of `chars` characters) leave no room for one more of `size`: with it, more than `MAX_REPLAY`
 *  elements or `MAX_REPLAY_CHARS` characters would be held. One is always held where none is. */
const noRoomFor = (count: number, chars: number, size: number): boolean => !hasRoom(count, chars, 1, size)
const woken = (r: Replay): void => { const w = r.wake; r.wake = []; for (const f of w) f() }
/** The elements of `r` its caller has acknowledged (those numbered below `n`) let go. */
const acknowledged = (r: Replay, n: number): void => {
  while (r.from < n && r.items.length > 0) { r.items.shift(); r.chars -= r.sizes.shift() ?? 0; r.from++ }
  woken(r)
}
/** A function call's run in a function object: what feeds it, its fiber, the numbers of the elements fed (`seen`), its
 *  id (fresh each time the call runs), and what it answered its caller over a request (`replay`). `ended`: the run has
 *  answered its end, and its call is being forgotten (`forgetRun`): it is not run again, and a caller attaching is given
 *  that end. */
// (\`run\`: its number among the call's runs, counted in storage, \`fnRunKey\`: what its answers to an actor carry)
// (`replyTo`: its caller, told of each element its run takes that an actor sent, `reportTook`)
// (`keyed`: a call one per key's place in its function's table, once claimed; `answer`, how its answers reach its caller,
// and `chain`, those given it in order: a call attached to another's run hears that run's, decision 1042)
type Run = { readonly feed: CallInput; fiber?: Fiber.Fiber<void>; readonly seen: Set<number>; readonly id: string; readonly run: number; readonly replay: Replay; ended?: Forgetting; readonly replyTo: Address; readonly name: string
  keyed?: Keyed; answer?: (w: Wire) => Promise<Wire>; chain?: Promise<void> }
/** A run's call being forgotten (`fnForget`): the end its caller over a request waits on, if any, with the run's elements
 *  the caller has not acknowledged, as writes of bounded size (`FORGET_CHARS`, `MAX_KEYS`; an element's parts before
 *  it), and how many of them are stored so far (`written`), so a write the storage refuses is tried again from there;
 *  `taken`, once its caller has acknowledged the end (`ack`): then it is not kept. */
type Forgetting = { readonly end?: { readonly wire: Wire; readonly run: string }; readonly writes: ReadonlyArray<Record<string, unknown>>; written: number; cleared: boolean; tries: number; taken: boolean }
/** An element count as kept (`elementCountKey`): how many elements the invocation has answered (`n`); how many are kept
 *  for its caller (`held`) and their characters (`chars`); when the object next checks on them (`check`); and `off`
 *  once the caller is let go, after which none is kept for it. (Kept before as a number alone, or `{ n, off }`.) */
type ElementCount = number | { readonly n: number; readonly off?: true; readonly held?: number; readonly chars?: number; readonly check?: number }
type Count = { readonly n: number; readonly off: boolean; readonly held: number; readonly chars: number; readonly check?: number | undefined }
/** A count as written (`elementCountKey`). */
const storeCount = (entries: Record<string, unknown>, handle: string, c: Count): void => {
  entries[elementCountKey(handle)] = { n: c.n, held: c.held, chars: c.chars, ...(c.off ? { off: true } : {}), ...(c.check !== undefined ? { check: c.check } : {}) }
}
/** The characters an element kept in storage counts (`size`, kept with it; one kept before without it, from its form). */
const storedSize = (v: unknown): number => {
  const o = (v ?? {}) as { readonly size?: unknown; readonly text?: unknown; readonly parts?: unknown }
  return typeof o.size === "number" ? o.size : typeof o.text === "string" ? o.text.length : typeof o.parts === "number" ? o.parts * CHUNK : 0
}
/** Whether answers to this client are numbered and kept for a reconnecting caller: a call the Worker's provider opened
 *  (`ext-...`); not the Worker's own `POST /call` route's (`xc-...`), whose answer is passed on as it is. */
const reconnects = (id: string): boolean => id.startsWith("ext-") || id.startsWith("hf-")
/**
 * The first-call bound: how long each request a caller makes to the object its call runs in, to open the call or to
 * reconnect to it, waits for the object's answer before the call ends `Unavailable` (`Unconfirmed`, `ran: true`: the
 * object may have opened it, and the Worker cannot tell). Nothing else ends that wait: workerd does not end a request
 * to an object that awaits without end (start-bound.mjs FCB-CF1's control). An object holds off its requests while it
 * starts for at most 30 s (Cloudflare resets one whose `blockConcurrencyWhile` holds longer), so one that has not
 * answered in 30 s was reset and is starting again; `START_LAG_FACTOR` covers that second start, as on Cluster. The
 * start lag of an object evicted and reached again is measured beside the check (start-bound.mjs FCB-CF3) and reported
 * against the bound each run. (A caller of an object that never answered its first request waited for ever.)
 */
const START_LAG_FACTOR = 2
export const START_BOUND = START_LAG_FACTOR * 30_000
/**
 * The mid-call bound: how long a caller whose object was lost mid-call keeps reconnecting (backing off from 50 ms to
 * 5 s), counted from the loss, until a reconnect is answered. Then it hears interruption if it had elements of the
 * call (as a caller whose run was lost after it had an element does on every provider), or `Unavailable`
 * (`Unconfirmed`, `ran: true`, decision 596) if it had none; the call goes on where it runs, as one whose caller went away. A lost
 * object starts again at the next request, holding it off for at most 30 s, so it answers within the first-call bound
 * (`START_BOUND`) unless it was lost for good: 60 s, as on Cluster (`midCallBoundOf` there, 47 s under its defaults).
 * Set `host`'s `midCallBound` for another. (A caller kept trying for 40 tries or 10 minutes, about 3 min at least.)
 */
export const MID_CALL_BOUND = START_BOUND
/** `host`'s `midCallBound` (ms): `MID_CALL_BOUND` when unset, else a duration greater than zero and at most
 *  `END_KEPT` (15 minutes), so no reconnect outlives the kept end it reads. */
const midCallBoundOption = (bound: unknown): number => {
  if (bound == null) return MID_CALL_BOUND
  const d = Duration.fromInput(bound as Duration.Input)
  const ms = Option.isSome(d) ? Duration.toMillis(d.value) : Number.NaN
  if (!(ms > 0 && ms <= END_KEPT)) throw new Error(`host: midCallBound ${shown(bound)} is not a duration greater than zero and at most ${END_KEPT / 60_000} minutes (an end is kept that long for a caller away)`)
  return ms
}
/** How long a kept end (`endKey`) stays: `END_KEPT`, as a fenced call's end is kept on every provider with leases
 *  (`shem/internal/bounds.ts`), for a caller that was only stalled and resumes. */
const END_HOLD = END_KEPT
/** In an actor's or a function object: the liveness lease of the caller over a request that opened call or invocation
 *  `handle` (its id), kept with the call (an actor's with the snapshot that applies its invoke; a function call's with
 *  the call) and deleted with its end. Once the caller is not attached (its request cut off with its object, evicted or
 *  reset), the object reads the lease (`checkLeases`); once it has gone unrenewed for `CALLER_LEASE`, the caller is gone
 *  and the call is fenced, as on Effect Cluster: one still running is interrupted (`stopInvocation`, a function call's
 *  stop) and its record collected, what was kept for its caller deleted, so a caller that resumes hears interruption;
 *  one that had ended keeps its end `END_KEPT` (`endKey`), so a caller that resumes hears it. A call opened with no
 *  lease (`""`: by an earlier deploy's Worker, or straight to the object) is taken as gone once its caller has been cut
 *  off `CALLER_LEASE`. (Before, a caller cut off was let go only after 15 minutes away, whatever its liveness, where
 *  Cluster fences its call 10 s after its caller's lease lapses: audit 6, decision 391.) */
const leaseKey = (handle: string): string => `clease:${handle}`
/** The Durable Object a caller's lease lives in (`/renew`, `/leaseAt`): one per Worker request with calls open, and
 *  one per function object whose code calls (`makeLease`), however many calls each has. */
const leaseObject = (id: string): string => `shem.lease/${id}`
/** A caller's liveness lease, as the Worker (one per request) or a function object (one per load) renews it: `hold`
 *  while a call is open (renewed every `CALLER_RENEW` while any is, by one timer: none renewed for a request whose calls
 *  all end within the first second), the function it returns let go once that call ends. */
type Lease = { readonly id: string; readonly hold: () => () => void }
const makeLease = (env: Env): Lease => {
  const id = Idempotency.fresh(), name = leaseObject(id)
  let open = 0
  let timer: ReturnType<typeof setInterval> | undefined
  const renew = () => { void env.SHEM.get(env.SHEM.idFromName(name)).fetch("https://shem/renew", { method: "POST", body: "{}" }).then((r) => r.body?.cancel(), () => undefined) }
  return {
    id,
    hold: () => {
      if (open++ === 0) timer = setInterval(renew, CALLER_RENEW)
      let done = false
      return () => {
        if (done) return
        done = true
        if (--open === 0 && timer !== undefined) { clearInterval(timer); timer = undefined }
      }
    }
  }
}
/** In an actor's object: a trigger from outside (`Prefer: respond-async`, `Actor.client(D)(...).m.trigger`), kept
 *  before its turn is tried, as memory and SQLite keep a triggered request in their store before it is queued
 *  (shem/src/shem/internal/local.ts), and deleted with the snapshot that applies it; a turn of it the storage refuses
 *  is retried from the alarm (`TRIGGER_RETRY` on), so its caller, answered once it is kept, never loses it.
 *  Likewise an invocation from a caller over a request that reconnects (`/call`, numbered, an `ext-` handle), in a
 *  write of its own before its first turn, with its caller's lease (ticket 125): an eviction that cuts that turn before
 *  its write leaves the invoke kept, and the restored object runs it, once, when its caller reconnects (`reattach`) or
 *  from its alarm (`retryTriggers`, set on its first request, `checkScan`); its caller stopping it first drops it. Its
 *  work resumes, its effect once, as Golem replays a cut turn. (Kept only by that turn's write, the invoke was lost with
 *  it: its caller heard Interrupted, and the effect never happened.) */
const keptTriggerKey = (handle: string): string => `ktrig:${handle}`
/** In an actor's or a function object: the interruption of a call or invocation its caller sent (a caller going away,
 *  or one that heard interruption, `torn`) whose applying the storage refused, kept (a small write of its own) until it
 *  is applied, so that no run of it goes on unheard: an actor's object applies it from its alarm (`retryStops`), a
 *  function object forgets the call instead of running it, whenever it next would (`fnStart`: from its alarm, a
 *  reconnect, or a restored caller asking again). Deleted with the write that applies it. (A stop refused was dropped
 *  by the object, and the Worker gave up after 5 tries: without the request-signal flag the later run went on unheard,
 *  audit 5, finding 7.) */
const stopKey = (handle: string): string => `cstop:${handle}`
/** How soon a kept trigger whose turn the storage refused is tried again (memory and SQLite retry such a turn every
 *  200 ms). */
const TRIGGER_RETRY = 200
/** How long a caller over a request waits on an invocation whose turn the storage keeps refusing (ms) before it hears
 *  `Unavailable` (`StoreRefused`, `ran: true`), and the most the pause between its tries grows to, from
 *  `TRIGGER_RETRY`, doubling (decision 481): `ShemProvider.RefusedTurnWait` as the `functions` Layer gives it, or,
 *  unset, the lease every provider defaults to (`DEFAULT_LEASE`, Effect Cluster's shard lease as Shem sets it). */
const refusedTurnWaitIn = (ctx: Context.Context<never> | undefined): number =>
  refusedTurnWaitOf(ctx === undefined ? undefined : Context.get(ctx, ShemProvider.RefusedTurnWait), DEFAULT_LEASE)
/** How soon a send another object refused for want of room for a caller's elements is sent again, at most (backing
 *  off from 50 ms): the sender cannot hear when the receiver has room. A turn of this object's own that waits for room
 *  (a kept trigger or stop, its outbox's or its timers' sends to itself) is tried again only once the room it needs has
 *  come (`awaitRoom`), never on a timer. */
const ROOM_RETRY = 5_000
/** A submitted invocation's answers go to a client address of this form. */
const isReceipt = (to: Address): boolean => to.kind === "client" && to.id.startsWith("rcpt-")
/** A record (any JSON value) as a stored wire-carrying value is (`storeWire`: in parts past a chunk); read back with
 *  `withWire`'s `wire`. */
const storeRecord = (entries: Record<string, unknown>, key: string, value: unknown): void => storeWire(entries, key, { wire: value as Wire })
/** An element kept for a caller over a request (`replayKey`), as `storeRecord` keeps a value (its JSON text, or in parts
 *  past a chunk), with the characters it counts (`size`, `sizeOf`) beside it. */
const storeKept = (entries: Record<string, unknown>, key: string, value: unknown, size: number): void => {
  const text = JSON.stringify({ wire: value })
  if (text.length <= CHUNK) { entries[key] = { size, text }; return }
  const parts = chunks(text)
  entries[key] = { size, parts: parts.length }
  parts.forEach((part, i) => { entries[partKey(key, i)] = part })
}
/** What a submitted invocation answered, to tell those attached to it once it is stored. */
type Heard = { readonly handle: string; readonly element?: unknown; readonly i?: number; readonly end?: WireExit; readonly n?: number }
const INTERRUPT: WireExit = { _tag: "Interrupt" }
/** The name of the function object that runs an actor's function calls. */
const fnObjectName = async (caller: string): Promise<string> => `shem.fn/${await sha256(caller)}`
/**
 * A function's table of calls by key (decision 815 on memory and SQLite; on Cloudflare decision 1042, ticket 118 F3): kept
 * in the one function object that runs every call of its shard (`fnShardOf`: a function and its calls' scope), so a key
 * is claimed, attached to and recorded in one object, its steps one at a time (`serial`), each in one write of its
 * storage. An actor's calls (scoped by the actor) run in its function object already; the calls one per key whose key
 * their caller gave (scope "": the Worker's `/fn/<name>` routes, and a keyed `triggerAt`) run in this one per function,
 * not in an object each.
 */
const fnKeyedObjectName = (name: string): Promise<string> => fnObjectName(`key:${fnShardOf(name, "")}`)
/** In a function object: one shard of a function's table (`FnTableState`, as JSON, in parts where long). */
const fnTableKey = (shard: string): string => `fntable:${shard}`
/** A shard of a function's table: its `CallTable`, and the call (by handle) whose run each key running here is. */
interface FnTableState { readonly table: CallTable; readonly running: Readonly<Record<string, string>> }
/** A call one per key's place in its function's table: its shard, its key there, the time an entry of it records (its
 *  caller's first send, or when it was claimed), its caller's first send (none: an outside caller's, never refused by
 *  the watermark), and whether its function is unsafe to repeat. */
interface Keyed { readonly shard: string; readonly rk: string; readonly at: number; readonly sent?: number; readonly unsafe: boolean }
/** A key's run under way in a function object: the call whose run it is (`owner`), the calls of the key attached to it
 *  (by handle), the elements it has answered so far (for a call attaching later, and its end's record), and whether its
 *  owner's caller went away (it runs on for the calls attached). In memory: an eviction loses it, and each call it
 *  answered, kept, claims its key again as it runs again. */
type KeyRun = { readonly owner: string; readonly attached: Set<string>; soFar: Array<Extract<Wire, { t: "element" }>>; firstGone: boolean }
const without = (running: Readonly<Record<string, string>>, rk: string): Readonly<Record<string, string>> => { const { [rk]: _gone, ...rest } = running; void _gone; return rest }
/** Ticket 118 F3's checks (test/function-table.mjs): how each call one per key's claim was answered ("new", "attached",
 *  "kept", "unconfirmed", "refused"), a run every caller left ("left"), and each end recorded ("recorded"), whose sends
 *  wait while the promise given is pending (none: at once). */
const fnTesting = (): { readonly fnKeyed?: (handle: string, how: string) => void; readonly fnRecorded?: (handle: string) => Promise<void> | undefined } | undefined =>
  (globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cloudflare/testing")] as never
/** How soon after a wire stores sends to other objects an alarm is due, unless one is due sooner: an object evicted
 *  before they went sends them from it, without waiting for another wire (ticket 8). */
const OUTBOX_WATCH = 1000
/**
 * What one stored value holds at most, in characters: 60,000, under 128 KiB however the runtime writes a string (two
 * bytes a character at most), the value limit of KV-backed objects (SQLite-backed ones allow 2 MB). A snapshot is
 * stored in chunks of this size, and a wire longer than it in parts (adversarial pass 92: one value per snapshot
 * outgrew the limit, its `put` failed, and the actor hung).
 */
const CHUNK = 60_000
/** A write the storage refused while an actor was loaded (its creation's record): the wire is refused, not taken for
 *  a start that failed. */
class WriteRefused extends Error {
  constructor(readonly refusal: unknown) { super(`the storage refused a write: ${refusal instanceof Error ? refusal.message : String(refusal)}`) }
  override get cause(): unknown { return this.refusal }
}
const chunks = (s: string): Array<string> => {
  const out: Array<string> = []
  for (let i = 0; i < s.length; i += CHUNK) out.push(s.slice(i, i + CHUNK))
  return out.length > 0 ? out : [""]
}
/** A snapshot's chunk's key (their count is under `hostParts`; an object from before keeps one value, `host`). */
const hostKey = (i: number): string => `host#${i}`
/** The object's name, as stored with each wire's write: one value (`name`), or, longer than a chunk, in chunks under
 *  `name#<i>` with their count (`nameParts`). The name holds an argument key's constructor argument as JSON, which may be over
 *  a KV-backed object's 128 KiB value (adversarial pass 95: every write was refused). An object's name never changes,
 *  so it is stored in one form throughout. */
const nameKey = (i: number): string => `name#${i}`
const storeName = (entries: Record<string, unknown>, name: string): void => {
  if (name.length <= CHUNK) { entries["name"] = name; return }
  const parts = chunks(name)
  entries["nameParts"] = parts.length
  parts.forEach((part, i) => { entries[nameKey(i)] = part })
}
/** A value carrying a wire (a pending send, a timer), as stored: its JSON text (`text`), or, longer than a chunk, in
 *  parts under `part:<key>#<i>` (a prefix no listing of sends or timers takes) with their count (`parts`); a timer's
 *  time beside it (`at`), which the alarm reads. Always as text: a stored string's size is bounded by its length (two
 *  bytes a character at most), an object's is not (V8 writes a number as 9 bytes, against JSON's few characters:
 *  adversarial pass 94). Read too: the forms stored before, the value whole, or with only its wire in parts. */
type WithWire = { readonly wire: Wire }
type StoredWire<T extends WithWire> = T | (Omit<T, "wire"> & { readonly wireParts: number })
  | { readonly at?: number; readonly text: string } | { readonly at?: number; readonly parts: number }
const partKey = (key: string, i: number): string => `part:${key}#${i}`
/** A value's parts, or none where its text fits in one value. */
const partsOf = (value: object): Array<string> | undefined => { const j = JSON.stringify(value); return j.length > CHUNK ? chunks(j) : undefined }
/** Add a wire-carrying value to a write. */
const storeWire = <T extends WithWire>(entries: Record<string, unknown>, key: string, value: T): void => {
  const at = "at" in value ? { at: (value as { readonly at: number }).at } : {}
  const parts = partsOf(value)
  if (!parts) { entries[key] = { ...at, text: JSON.stringify(value) }; return }
  entries[key] = { ...at, parts: parts.length }
  parts.forEach((part, i) => { entries[partKey(key, i)] = part })
}
/** The keys of a stored value's parts (from its stored form, or, kept in memory with its wire, from that). */
const partKeysOf = (key: string, value: object): Array<string> => {
  const n = "parts" in value ? (value as { readonly parts: number }).parts
    : "wireParts" in value ? (value as { readonly wireParts: number }).wireParts
    : "text" in value ? 0
    : "wire" in value ? (partsOf(value)?.length ?? 0) : 0
  return Array.from({ length: n }, (_, i) => partKey(key, i))
}
/** Who sent a wire, and its place in what that object sent: a receiver applies each sender's wires once. */
type Sent = { readonly from: string; readonly seq: number }
/** The function call a function object runs, as its implementation's provider operations see it (ticket 17): what one
 *  of them does when the object it reached is lost mid-answer (evicted, reset). The call is run again, with its key,
 *  as a function object evicted mid-call runs it again (at least once), so the implementation never takes a lost
 *  answer for an interruption. */
class CurrentRun extends Context.Service<CurrentRun, { readonly lost: () => void }>()("shem-cloudflare/CurrentRun") {}
/** A request to an object that got no answer at all (the object evicted or reset while it was asked). */
class LostObject extends Error {
  constructor(readonly reason: unknown) { super(`an object was lost before it answered: ${reason instanceof Error ? reason.message : String(reason)}`) }
}
/** What a failed request to an object was: an exception the object threw is marked `remote` (and is no loss, unless
 *  marked `retryable`, as a reset is); anything else is the object lost. */
const lostOrNot = (e: unknown): unknown => {
  const x = e as { readonly remote?: boolean; readonly retryable?: boolean } | null
  return x !== null && typeof x === "object" && x.remote === true && x.retryable !== true ? e : new LostObject(e)
}

/**
 * Cloudflare's account REST API, as `host`'s `api` gives it (ticket 65): the account id and an API token with a
 * read-only Workers permission (`Workers Scripts Read` or `Workers Metadata Read-Only`), so the Worker lists its
 * Durable Object namespace's objects (`shem actors`). `namespace`: the namespace's id, else found by its class,
 * `ShemActor` (and `script`, this Worker's name, where several Workers of the account have one); `url`: the API's
 * base (default `https://api.cloudflare.com/client/v4`).
 */
export interface ApiAccess { readonly account: string; readonly token: string; readonly namespace?: string; readonly script?: string; readonly url?: string }
/** `host`'s `api` from the Worker's environment: `CLOUDFLARE_ACCOUNT_ID` and the secret `SHEM_CLOUDFLARE_API_TOKEN`
 *  (`wrangler secret put SHEM_CLOUDFLARE_API_TOKEN`), with `SHEM_CLOUDFLARE_NAMESPACE` if set; none if either is unset. */
export const apiFromEnv = (env: unknown): ApiAccess | undefined => {
  const e = (env ?? {}) as Record<string, unknown>
  const account = e["CLOUDFLARE_ACCOUNT_ID"], token = e["SHEM_CLOUDFLARE_API_TOKEN"], namespace = e["SHEM_CLOUDFLARE_NAMESPACE"]
  return typeof account === "string" && account !== "" && typeof token === "string" && token !== ""
    ? { account, token, ...(typeof namespace === "string" && namespace !== "" ? { namespace } : {}) } : undefined
}
/** `host`'s inspection-route options (decision 496): `inspection`, their verifier, or a function of the Worker's `env`
 *  giving one (one parameter: secrets are read from `env`), without which they answer 403; `api`, the account REST API
 *  that lists actors (`ApiAccess`), without which `GET /<actor>` answers 501. */
export interface InspectionOptions {
  readonly inspection?: Http.Verifier | ((env: any) => Http.Verifier | undefined)
  readonly api?: (env: any) => ApiAccess | undefined
}
export const host = <const As extends ReadonlyArray<AnyActorImpl>>(
  // `functions`: every function the actors call (`Fn.implement` Layers, needing nothing more)
  // `receiptRetention`: how long a submitted invocation's record is kept after its end (24 hours when left out), as
  // `ShemProvider.ReceiptRetention` sets it where a Layer builds the provider (ticket 32); `maxReceiptRetention`: the
  // longest a submission may ask for (`Invocation.withRetention`; 7 days when left out), as
  // `ShemProvider.MaxReceiptRetention` sets it; `callTableBounds`: each actor's table of calls by key (decision 780), and
  // each shard of a function's (decision 1042), any of `count`, `bytes` and `endBytes` over the defaults (1024 calls,
  // 1 MiB, 64 KiB), as `ShemProvider.CallTableBounds` sets them where a Layer builds the provider
  options: HostOptions<As, never, unknown> & { readonly receiptRetention?: Duration.Input; readonly maxReceiptRetention?: Duration.Input; readonly midCallBound?: Duration.Input; readonly callTableBounds?: Partial<TableBounds> } & InspectionOptions,
  // every actor type lives in this Worker's one namespace: the actor types they create or call must be hosted here
  ..._check: HostedTogether<ActorsRequired<As> | ActorTypesCalled<As> | DeclaredRequirements<As> | Relabelled<As>>) => {   // (and a loop harness's tool checks)
  // (a key it does not read is refused: a misspelled `functions` left every function unimplemented, adversarial pass 102)
  // (and each value of the right type, refused naming its option: a functions value that is no Layer was taken, and
  // actors that are no list or options that are no object died with a TypeError naming none, pass 109)
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`host: the options ${shown(options)} are not an object ({ actors, functions? })`)
  refuseUnknownKeys("host", options, ["actors", "functions", "receiptRetention", "maxReceiptRetention", "midCallBound", "callTableBounds", "inspection", "api"])
  if (options.inspection != null && typeof options.inspection !== "function") throw new Error(`host: inspection ${shown(options.inspection)} is not a verifier, or a function of env giving one`)
  if (options.api != null && typeof options.api !== "function") throw new Error(`host: api ${shown(options.api)} is not a function of env giving { account, token } (apiFromEnv)`)
  /** The inspection routes' verifier for this request's `env` (decision 496): the option itself, or what a function of
   *  `env` (one parameter) gives; none, the routes answer 403. */
  const inspectionOf = (env: Env): Http.Verifier | undefined => {
    const given = options.inspection ?? undefined
    if (given === undefined) return undefined
    if (given.length !== 1) return given as Http.Verifier
    const made = (given as (env: Env) => unknown)(env)
    // (a verifier of one parameter, the request, answers an Effect: it is the verifier itself)
    return Effect.isEffect(made) ? given as Http.Verifier : made === undefined || made === null ? undefined : made as Http.Verifier
  }
  /**
   * The live actors of type `actor` (ticket 65): the namespace's objects listed by Cloudflare's account REST API (each
   * id, and whether it has stored data), each one that has asked for the actor it holds (`/name`, which wakes it), those
   * of this type kept, a page of them in key order. No index: one API request per thousands of objects, and one object
   * request per object of any kind (decision 496). Without `api`, `Unsupported`.
   */
  const listActors = async (env: Env, actor: string, page: PageRequest): Promise<ActorPage | Unsupported> => {
    const access = options.api?.(env)
    if (access === undefined || access === null) return { error: "listing actors on Cloudflare needs its account REST API: an account id and an API token (Workers Scripts Read or Workers Metadata Read-Only), given to host as api", unsupported: "actors", instead: "host({ api: ShemCloudflare.apiFromEnv }) with CLOUDFLARE_ACCOUNT_ID and the secret SHEM_CLOUDFLARE_API_TOKEN; or shem call an actor whose key you know" }
    const ids = await objectIds(env, access)
    const prefix = `${actor}/`
    const found: Array<ListedActor> = []
    // (each object asked for its actor, a few at a time)
    for (let i = 0; i < ids.length; i += 32) await Promise.all(ids.slice(i, i + 32).map(async (id) => {
      const r = await env.SHEM.get(env.SHEM.idFromString!(id)).fetch("https://shem/name", { method: "GET" })
      if (!r.ok) throw new Error(`the object ${id} answered ${r.status} to /name`)
      const o = await r.json() as { name?: string; created?: number; active?: number; turn?: number }
      if (typeof o.name !== "string" || !o.name.startsWith(prefix) || !isKey(o.name.slice(prefix.length))) return
      found.push(listed(o.name.slice(prefix.length), o.created !== undefined && o.active !== undefined ? [{ created: o.created, active: o.active }] : o.created !== undefined ? [{ created: o.created, active: o.created }] : [], o.turn))
    }))
    return pageFrom(found, page)
  }
  /**
   * The calls kept (ticket 67): one actor's from its object (`/calls`), with no API; anything wider from every object
   * the account REST API lists (as `listActors`), each asked for its kept calls, a few at a time. Without `api`, a
   * scope wider than one actor is `Unsupported`.
   */
  const listCalls = async (env: Env, scope: CallScope): Promise<ReadonlyArray<ListedCall> | Unsupported> => {
    const ask = async (stub: { fetch(url: string, init?: { method?: string }): Promise<Response> }, what: string): Promise<ReadonlyArray<ListedCall>> => {
      const r = await stub.fetch("https://shem/calls", { method: "GET" })
      if (!r.ok) throw new Error(`${what} answered ${r.status} to /calls`)
      return await r.json() as ReadonlyArray<ListedCall>
    }
    if (scope.actor !== undefined && scope.key !== undefined) {
      const name = `${scope.actor}/${scope.key}`
      return ask(env.SHEM.get(env.SHEM.idFromName(name)), name)
    }
    const access = options.api?.(env)
    if (access === undefined || access === null) return { error: "listing the calls kept beyond one actor on Cloudflare needs its account REST API: an account id and an API token (Workers Scripts Read or Workers Metadata Read-Only), given to host as api", unsupported: "calls", instead: "shem calls <actor> <key> (one actor's object, no API needed); or host({ api: ShemCloudflare.apiFromEnv }) with CLOUDFLARE_ACCOUNT_ID and the secret SHEM_CLOUDFLARE_API_TOKEN" }
    const ids = await objectIds(env, access)
    const out: Array<ListedCall> = []
    for (let i = 0; i < ids.length; i += 32) await Promise.all(ids.slice(i, i + 32).map(async (id) => { out.push(...await ask(env.SHEM.get(env.SHEM.idFromString!(id)), `the object ${id}`)) }))
    return out
  }
  /** The ids of the namespace's objects that have stored data, as the account REST API lists them (ticket 65). */
  const objectIds = async (env: Env, access: ApiAccess): Promise<Array<string>> => {
    if (env.SHEM.idFromString === undefined) throw new Error("the SHEM binding cannot make an id from its text (idFromString)")
    const base = (access.url ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "")
    const rest = async (path: string): Promise<{ result: any; result_info?: { cursor?: string; page?: number; total_pages?: number } }> => {
      const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${access.token}`, accept: "application/json" } })
      const text = await r.text()
      if (!r.ok) throw new Error(`Cloudflare's API answered ${r.status} to GET ${path}: ${text.slice(0, 300)}`)
      return JSON.parse(text)
    }
    const account = encodeURIComponent(access.account)
    let namespace = access.namespace
    if (namespace === undefined) {
      const found: Array<{ id: string; class?: string; script?: string }> = []
      for (let n = 1; ; n++) {
        const got = await rest(`/accounts/${account}/workers/durable_objects/namespaces?page=${n}&per_page=100`)
        for (const ns of (got.result ?? []) as Array<{ id: string; class?: string; script?: string }>) if (ns.class === "ShemActor" && (access.script === undefined || ns.script === access.script)) found.push(ns)
        if ((got.result ?? []).length === 0 || got.result_info?.total_pages === undefined || n >= got.result_info.total_pages) break
      }
      if (found.length !== 1) throw new Error(found.length === 0 ? "no Durable Object namespace of class ShemActor in the account" : `${found.length} Durable Object namespaces of class ShemActor in the account (${found.map((f) => f.script).join(", ")}): give api's script or namespace`)
      namespace = found[0]!.id
    }
    const ids: Array<string> = []
    for (let cursor = ""; ;) {
      const got = await rest(`/accounts/${account}/workers/durable_objects/namespaces/${encodeURIComponent(namespace)}/objects?limit=10000${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`)
      const objects = (got.result ?? []) as Array<{ id: string; hasStoredData?: boolean }>
      for (const o of objects) if (o.hasStoredData !== false) ids.push(o.id)
      cursor = got.result_info?.cursor ?? ""
      if (cursor === "" || objects.length === 0) break
    }
    return ids
  }
  /** The mid-call bound of this Worker's callers (`MID_CALL_BOUND`). */
  const midCallBound = midCallBoundOption(options.midCallBound)
  /** `f` asked to stop, waited for until it has ended, its uninterruptible part included, and said at each mid-call
   *  bound until then, by name (ticket 425: nothing a run asked to stop holds is freed before its end, and an end that
   *  does not come is said, never waited on in silence). */
  const stopReported = (f: Fiber.Fiber<unknown, unknown>, name: string, handle: string): Effect.Effect<void> => Effect.suspend(() => {
    const since = Date.now()
    const tick = Effect.andThen(Effect.sleep(Duration.millis(midCallBound)), Effect.sync(() => { console.warn(runUnendedWords(name, handle, Date.now() - since, "its call")) }))
    return Effect.raceFirst(Effect.asVoid(Fiber.interrupt(f)), Effect.forever(tick))
  })
  if (!Array.isArray(options.actors)) throw new Error(`host: actors ${shown(options.actors)} is not a list of implementations`)
  for (const a of options.actors as ReadonlyArray<unknown>) if (!isImplementation(a as never)) throw new Error(`host: actors holds ${(a as { definition?: { name?: string }; name?: string } | null)?.definition?.name ?? (a as { name?: string } | null)?.name ?? shown(a)}, which is not an implementation Actor.implement made of the definition it names`)
  if (options.functions != null && !Layer.isLayer(options.functions)) throw new Error(`host: functions ${shown(options.functions)} is not a Layer (Fn.implement's, merged)`)
  const impls = new Map((options.actors as unknown as ReadonlyArray<ActorImpl<any, any, any, any>>).map((a) => [a.definition.name, a]))
  for (const a of options.actors) if (!isImplementation(a)) throw new Error(`host: ${a.definition?.name ?? "an actor"} is not an implementation Actor.implement made of the definition it names`)
  // an actor type is hosted once (a second implementation would never run)
  if (impls.size !== options.actors.length) throw new Error(`host: an actor type is listed twice (${options.actors.map((a) => a.definition.name).join(", ")})`)
  const functions = (options.functions ?? Layer.empty) as Layer.Layer<never>
  /** How long a submitted invocation's record is kept after its end (ms). */
  const retention = receiptRetentionOption("host", options.receiptRetention)
  /** The longest a submission may ask its record be kept (ms, `Invocation.withRetention`; 7 days when left out). */
  const maxRetention = maxReceiptRetentionOption("host", options.maxReceiptRetention)
  checkRetentions("host", retention, maxRetention)
  /** Each actor's table of calls by key, and each shard of a function's: its bounds (decision 780, ticket 118 stage 4;
   *  decision 1042, F3), the defaults where not given. */
  const tableBounds: TableBounds = (() => {
    const b = options.callTableBounds
    if (b != null && (typeof b !== "object" || Array.isArray(b))) throw new Error(`host: callTableBounds ${shown(b)} is not an object ({ count?, bytes?, endBytes? })`)
    refuseUnknownKeys("host: callTableBounds", b, ["count", "bytes", "endBytes"])
    try { return checkTableBounds({ ...DEFAULT_TABLE_BOUNDS, ...b }) } catch (e) { throw new Error(`host: ${(e as Error).message}`) }
  })()
  // function names implemented from another definition than the actors request (known once the Layer is built)
  let refusedNames: ReadonlySet<string> = new Set()
  /** Whether a definition a `ShemProvider.remote` names is implemented here, as memory's `resolve` decides: an actor
   *  type among `host`'s actors, a function among those registered or built (`localFunction`). */
  const resolutionWith = (r: { readonly kind: "actor" | "function"; readonly definition: { readonly name: string } }, localFunction: (name: string) => FunctionService | undefined): ShemProvider.Unavailable | undefined => {
    const found = r.kind === "actor" ? impls.get(r.definition.name)?.definition : localFunction(r.definition.name)?.definition
    if (!found) return new ShemProvider.Unavailable({ kind: r.kind, name: r.definition.name, reason: { _tag: r.kind === "actor" ? "NotHosted" : "NotRegistered" }, ran: false })
    if (fingerprint(found as never) !== fingerprint(r.definition as never)) return new ShemProvider.Unavailable({ kind: r.kind, name: r.definition.name, reason: { _tag: "DefinitionDiffers" }, ran: false })
    return undefined
  }
  /**
   * The functions the Worker serves at `/fn/<name>` (ticket 23): the `functions` Layer built over `base`, with what it
   * registers, implements and names as implemented elsewhere (`ShemProvider.remote`) collected, as Golem's router lists
   * its component's. Each is served under its name with its definition, its calls run in function objects; a name
   * implemented from another definition than the actors request is not (as `host` refuses it). Fails as memory fails
   * the program: the Layer's own failure, or a function or actor it names that nothing here implements (ticket 22).
   */
  const catalogOf = (base: Provider): Effect.Effect<ReadonlyMap<string, FunctionService>, unknown> => Effect.scoped(Effect.gen(function* () {
    const built = new Map<string, FunctionService>(), registered = new Map<string, FunctionService>()
    const named: Array<{ readonly kind: "actor" | "function"; readonly definition: { readonly name: string } }> = []
    const lister: Provider = {
      ...base,
      register: (f) => Effect.sync(() => { registered.set(f.definition.name, f) }),
      // (checked once the Layer is built: an implementation may be built after the code that names it)
      resolve: (r) => Effect.sync(() => { named.push(r) }),
      implemented: (f) => { built.set(f.definition.name, f) }
    }
    const ctx = (yield* Layer.build(Layer.provide(functions, Layer.succeed(ShemProvider.ShemProvider, lister)))) as Context.Context<never>
    for (const r of named) { const refused = resolutionWith(r, (name) => registered.get(name) ?? built.get(name)); if (refused) return yield* Effect.fail(refused) }
    const others = otherFunctions(options.actors as never, ctx)
    const out = new Map<string, FunctionService>()
    for (const name of built.keys()) {
      const top = Option.getOrUndefined(Context.getOption(ctx, fnKey(name)))
      if (top !== undefined && !others.has(name)) out.set(name, top)
    }
    return out as ReadonlyMap<string, FunctionService>
  }))
  /** A provider operation the `functions` Layer used while it was built at startup, which only a request may do. */
  class NotAtStartup extends Error {}
  const atStartup = (what: string) => Effect.die(new NotAtStartup(`the functions Layer ${what} while it was built at startup`))
  const startupBase: Provider = {
    platform: "cloudflare",
    host: () => atStartup("hosted an actor"), register: () => atStartup("registered a function"),
    start: () => atStartup("started an actor"), client: () => (() => atStartup("called an actor")) as never,
    call: () => atStartup("called a function") as never, registry: atStartup("listed the registry"), resolve: () => Effect.void,
    submit: () => atStartup("submitted a call"), attach: () => atStartup("attached a receipt"), trigger: () => atStartup("triggered a call"),
    triggerFunction: () => atStartup("triggered a function call")
  }
  /**
   * The functions Layer, built once as the Worker starts (when `host` runs, in the module's global scope), as memory
   * builds it when the program starts (ticket 22): a Layer that fails, or a `ShemProvider.remote` naming a function or
   * actor nothing here implements, throws here, so the Worker does not start (a `wrangler` deploy, which starts it,
   * is refused), with the error memory reports. A Layer that cannot be built there (it waits on something
   * asynchronous, uses the provider beyond registering and naming, or calls a runtime API a Worker's global scope
   * refuses) is built on the Worker's first request instead; until it builds, every request is answered its error.
   */
  const startup = Effect.runSyncExit(catalogOf(startupBase))
  /** Why the functions Layer did not build, as an Error carrying the message memory reports (its own error, squashed,
   *  is its cause: an `Unavailable` names its definition in `name`, which the runtime prints in place of the message). */
  const buildError = (cause: Cause.Cause<unknown>): Error => {
    const e = Cause.squash(cause)
    return new Error(`the functions Layer failed to build: ${e instanceof Error ? e.message : Cause.pretty(cause)}`, { cause: e })
  }
  /** Whether `e` is the error workerd throws for an operation its global scope refuses: an `Error` whose message is
   *  `IoContext::NO_REQUEST_MESSAGE` (workerd, src/workerd/io/io-context.h: "Disallowed operation called within global
   *  scope. Asynchronous I/O (ex: fetch() or connect()), setting a timeout, and generating random values are not
   *  allowed within global scope. ..."), thrown by `IoContext::current()` with no request in progress. */
  const refusedAtStartup = (e: unknown): boolean =>
    e instanceof Error && e.message.startsWith("Disallowed operation called within global scope.")
  /** The functions served, once known (at startup, or on the first `/fn/` request). */
  let catalog: ReadonlyMap<string, FunctionService> | undefined
  if (Exit.isSuccess(startup)) catalog = startup.value
  else {
    const later = startup.cause.reasons.some((r) => Cause.isDieReason(r) && (Cause.isAsyncFiberError(r.defect) || r.defect instanceof NotAtStartup || refusedAtStartup(r.defect)))
    if (!later) throw buildError(startup.cause)
  }

  class ShemActor {
    private host: ActorHost | undefined
    // (`n`: an element's number from the start of its run, where its sender numbers them: a caller over a request's)
    private readonly waiters = new Map<string, Waiter>()
    private chain: Promise<void> = Promise.resolve()
    constructor(private readonly state: DurableObjectState, private readonly env: Env) {}

    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      // a caller's lease (`leaseObject`): renewed, and read
      if (url.pathname === "/renew") return this.renewLease()
      if (url.pathname === "/leaseAt") return new Response(JSON.stringify((await this.state.storage.get<number>("leaseAt")) ?? null))
      // the actor it holds, for ticket 65's listing: read before anything a load does (no lease looked at, no scan)
      if (url.pathname === "/name") return this.listed()
      // one actor as stored, for ticket 66's inspect: likewise read before anything a load does, so it sends nothing
      if (url.pathname === "/inspect") return this.inspected(((await request.json()) as { name: string }).name)
      // the calls it keeps, for ticket 67's listing: likewise read before anything a load does
      if (url.pathname === "/calls") return this.keptCalls()
      // a timed trigger's cancel (ticket 71): an actor's timer in its object, a function's in its function object (or
      // found from its home), and where its home finds one Effect code here triggered; likewise before anything a load
      // does (a cancel neither starts nor restores the actor)
      if (url.pathname === "/timerCancel") { const b = await request.json() as { name: string; method: string; timer: string }; return this.cancelActorTimer(b.name, b.method, b.timer) }
      if (url.pathname === "/fntimerCancel") { const b = await request.json() as { fn: string; timer: string; here?: boolean }; return this.cancelFnTimer(b.fn, b.timer, b.here === true) }
      if (url.pathname === "/timerHome") { const b = await request.json() as { timer: string; keeper: string }; await this.state.storage.put(timerHomeKey(b.timer), b.keeper); return new Response("ok") }
      // (once per load: the calls whose callers over a request are not attached, as after an eviction or a reset, have
      // their leases looked at, `checkLeases`)
      this.lookAtLeases()
      // (once per load: ends an earlier deploy kept unmarked are collected from the alarm, `scanEnds`)
      if (!this.scanChecked) { this.scanChecked = true; void this.checkScan().catch((e) => { this.scanChecked = false; console.error(e) }) }
      const body = await request.json() as { name: string; wire?: Wire; method?: string; argument?: unknown; key?: string; from?: string; seq?: number; async?: boolean; handle?: string; value?: unknown; at?: number; numbered?: boolean; lease?: string; retention?: number; keyed?: boolean }
      // (a turn without room for a caller's elements waits for it where its sender may wait, a function call's answer,
      // `hold`; else it is refused, `NoRoom`, and its sender, an outbox, holds it and sends it again)
      if (url.pathname === "/deliver") { await this.deliver(body.name, body.wire!, typeof body.from === "string" && typeof body.seq === "number" ? { from: body.from, seq: body.seq } : undefined, undefined, undefined, (body as { hold?: unknown }).hold === true); return new Response("ok") }
      if (url.pathname === "/call") return this.call(body.name, body.method!, body.argument, body.key, request.signal, body.async === true, body.handle, body.numbered === true, typeof body.lease === "string" ? body.lease : undefined, body.keyed === true)
      // (the function object's report that a run took an element this actor sent its call, ticket 111)
      if (url.pathname === "/fntook") { await this.fnTook(body.handle!, body.seq!); return new Response("ok") }
      // (`taken`: a caller in Effect code's element, answered once stored, the answer's body ending once the run takes
      // it, so its caller counts what the call holds of its input, ticket 111, `takes`; what it sends after, its
      // interruption among them, waits only for the store, not for a run that may take nothing more)
      if (url.pathname === "/fn") {
        const { taken } = await this.fnReceiveTaking(body.wire!, typeof body.seq === "number" ? body.seq : undefined)
        if ((body as { taken?: boolean }).taken !== true || taken === undefined) return new Response("ok")
        return new Response(new ReadableStream({ start: (c) => { void taken.then(() => { c.enqueue(new TextEncoder().encode("ok")); c.close() }) } }))
      }
      // a function object's calls from the Worker's `/fn/<name>` routes (ticket 23): a call whose answers stream back to
      // the request (elements and interruption come by `/fn`), and a call triggered at a time (ticket 21)
      if (url.pathname === "/fncall") return this.fnCall(body.wire as Extract<Wire, { t: "call" }>, request.signal, typeof body.lease === "string" ? body.lease : undefined)
      // reconnecting a caller whose object was lost mid-call (evicted, reset): to a function call this object keeps, or to
      // an actor's invocation it restores
      if (url.pathname === "/fnattach") return this.fnAttach(body.handle!, request.signal)
      if (url.pathname === "/ack") { await this.ack((body as unknown as { readonly acks: ReadonlyArray<Ack> }).acks); return new Response("ok") }
      if (url.pathname === "/reattach") return this.reattach(body.name, body.handle!, request.signal)
      if (url.pathname === "/fntrigger") { await this.fnKeep(body.wire as Extract<Wire, { t: "call" }>, body.at!, typeof (body as { timer?: unknown }).timer === "string" ? (body as { timer?: string }).timer : undefined); return new Response("ok") }
      // the rest of the client API, for the Worker's Http.handler routes (ticket 15): a creation, whether an actor
      // exists, an element sent to an invocation (what it receives), an interruption, a submission, a re-attachment
      if (url.pathname === "/create") { await this.deliver(body.name, { t: "init", argument: body.argument }); return new Response("ok") }
      if (url.pathname === "/exists") return new Response(JSON.stringify(await this.exists(body.name)))
      if (url.pathname === "/feed") { await this.deliver(body.name, { t: "element", handle: body.handle!, value: body.value, toCaller: false }); return new Response("ok") }
      if (url.pathname === "/interrupt") { await this.interrupt(body.name, body.handle!); return new Response("ok") }
      if (url.pathname === "/submit") return this.submit(body.name, body.method!, body.argument, body.key, body.retention, body.keyed === true)
      if (url.pathname === "/attach") return this.attach(body.name, body.method!, body.handle!, request.signal, (body as { bound?: number }).bound)
      if (url.pathname === "/cancel") return this.cancel(body.name, body.method!, body.handle!)
      // (answered with the timer's id, ticket 71)
      if (url.pathname === "/triggerAt") { const timer = await this.triggerAt(body.name, body.method!, body.argument, body.key, body.at!, body.keyed === true); return timer !== undefined ? new Response(JSON.stringify({ timer }), { headers: { "content-type": "application/json" } }) : new Response("no such actor", { status: 404 }) }
      return new Response("not found", { status: 404 })
    }
    // (each timer under its own key, ordered by its time: no one value grows with the timers pending, nor is
    // rewritten for each; an object's timers from before, in one "timers" value, are taken in once)
    // (while an alarm runs, a timer set, by a wire it delivers or one from outside, is stored but sets no alarm: the
    // alarm's end sets one for the earliest; set during it, it replaced the runtime's retry of a run cut off
    // mid-send, decision 269)
    private alarming = false
    /** How long the alarm waits before it comes back for a run a refused write cut short (backing off, 50 ms to 5 s). */
    private alarmRetryDelay = 0
    async alarm(): Promise<void> {
      // (a lease's object: its record deleted once unrenewed `END_KEPT`, no call then waiting on it)
      const leased = await this.state.storage.get<number>("leaseAt")
      if (leased !== undefined) {
        if (Date.now() - leased >= END_KEPT) await this.state.storage.delete("leaseAt")
        else await this.state.storage.setAlarm(leased + END_KEPT)
        return
      }
      // (the leases of calls whose callers are not attached, looked at first: a call fenced is not run again below)
      this.leasesLooked = true
      await this.checkLeases().catch((e) => { console.error(e) })
      // (then kept ends past their hold collected, and the alarm set again for the next, kept ones during it included)
      // (a run cut short by a refused write, its own or the collection's, comes back soon, backing off: an alarm set
      // here replaces the runtime's retry of a run that threw, and set for the next end, or a minute on, it left the
      // due timers a refused write had kept from moving waiting that long, a program hung)
      let refused = false
      try { await this.alarmFor() } catch (e) { refused = true; throw e } finally {
        const nextEnd = await this.serial(() => this.tidy()).catch((e) => { console.error(e); refused = true; return undefined })
        const retry = refused ? Date.now() + (this.alarmRetryDelay = Math.min(Math.max(50, this.alarmRetryDelay * 2), 5000)) : undefined
        if (!refused) this.alarmRetryDelay = 0
        // (and turns waiting for room whose room came during this run, tried again at once: `retryKeptSoon`,
        // `retryOutboxSoon`)
        const again = this.keptAgain ? Date.now() + 1 : Infinity
        this.keptAgain = false
        const next = Math.min(nextEnd ?? Infinity, retry ?? Infinity, again, this.retryAt ?? Infinity)
        if (next !== Infinity) await this.alarmAtMost(Math.max(next, Date.now() + 1))
      }
    }
    /** What the Worker acknowledges (`/ack`, several in one request, batched by object): elements its caller has had
     *  (those numbered below `n`, of run `run`), let go; or an end its caller has taken (`end`), deleted, and the elements
     *  kept with it after (`purge`). A function call's run lets go at once of what its caller had (a run waiting for room
     *  goes on whatever the storage does); what is kept in storage is deleted under the lock, a batch at a time with the
     *  count it changes (`ackBelow`). (A `detach` an earlier Worker sent is ignored: a caller that hears interruption now
     *  interrupts its call.) */
    private async ack(acks: ReadonlyArray<Ack>): Promise<void> {
      for (const a of acks) {
        if (typeof a.n !== "number") continue
        const r = this.runs.get(a.handle)
        if (r !== undefined && (a.run === undefined || a.run === r.id)) acknowledged(r.replay, a.n)
      }
      // (an end taken while its call is still being forgotten: the forgetting no longer keeps it)
      for (const a of acks) { const f = a.end === true ? this.runs.get(a.handle)?.ended : undefined; if (f !== undefined) f.taken = true }
      let purging = false
      await this.serial(async () => {
        for (const a of acks) {
          if (a.end === true) {
            this.waiters.delete(a.handle)
            this.unclaimed.delete(a.handle)
            this.lines.delete(a.handle)
            const keys: Array<string> = [], puts: Record<string, unknown> = {}
            const stored = await this.state.storage.get<StoredWire<KeptEnd>>(endKey(a.handle))
            if (stored !== undefined) {
              const due = (await this.withWire<KeptEnd>(endKey(a.handle), stored)).due
              keys.push(endKey(a.handle), ...partKeysOf(endKey(a.handle), stored), ...(due === undefined ? [] : [endDueKey(due, a.handle)]))
            }
            if (await this.anyUnder(replayPrefix(a.handle))) { puts[purgeKey(replayPrefix(a.handle))] = 1; purging = true }
            if (keys.length > 0 || purging) await this.commit(puts, keys)
          } else if (typeof a.n === "number") await this.ackBelow(a.handle, a.n)
        }
      }).finally(() => this.roomChanged())
      if (purging) this.collectEndsAt(Date.now() + 1)
    }
    /** Whether any key is kept under `prefix`. */
    private async anyUnder(prefix: string): Promise<boolean> { return (await this.state.storage.list({ prefix, limit: 1 })).size > 0 }
    /** The elements kept for `handle` numbered below `n` deleted (under the lock), a batch at a time, each with the count
     *  it changes (`held`, `chars`; the check on them dropped once none is held): a write the storage refuses repeats
     *  one batch, and the ones before it stay done. */
    private async ackBelow(handle: string, n: number): Promise<void> {
      for (;;) {
        const batch = await this.state.storage.list<object>({ prefix: replayPrefix(handle), end: replayKey(handle, n), limit: PURGE_LIST })
        if (batch.size === 0) return
        const keys: Array<string> = []
        let count = 0, chars = 0
        for (const [k, v] of batch) {
          if (count > 0 && keys.length >= MAX_KEYS) break
          keys.push(k, ...partKeysOf(k, v)); count++; chars += storedSize(v)
        }
        const puts: Record<string, unknown> = {}
        const c = await this.readCount(handle)
        let next: Count | undefined
        if (c !== undefined && !c.off) {
          next = { ...c, held: Math.max(0, c.held - count), chars: Math.max(0, c.chars - chars) }
          if (next.held === 0 && c.check !== undefined) { keys.push(releaseKey(c.check, handle)); next = { ...next, check: undefined } }
          storeCount(puts, handle, next)
        }
        await this.commit(puts, keys)
        if (next !== undefined) this.elementCounts.set(handle, next)
        if (count === batch.size && batch.size < PURGE_LIST) return
      }
    }
    /** The count kept for an invocation `handle` (`elementCountKey`), if any: in memory, else read (one kept before it
     *  held `held` and `chars` has them counted from what is kept). */
    private async readCount(handle: string): Promise<Count | undefined> {
      const mem = this.elementCounts.get(handle)
      if (mem !== undefined) return mem
      const s = await this.state.storage.get<ElementCount>(elementCountKey(handle))
      if (s === undefined) return undefined
      if (typeof s === "object" && (s.off === true || typeof s.held === "number"))
        return { n: s.n, off: s.off === true, held: s.held ?? 0, chars: s.chars ?? 0, check: s.check }
      let held = 0, chars = 0
      for (const v of (await this.state.storage.list<object>({ prefix: replayPrefix(handle) })).values()) { held++; chars += storedSize(v) }
      return { n: typeof s === "number" ? s : s.n, off: false, held, chars }
    }
    /** When the object first found the caller of `handle` away (`awayKey`), if it has: in memory, else read. */
    private async awayStamp(handle: string): Promise<number | undefined> {
      const mem = this.awayStamps.get(handle)
      if (mem !== undefined) return mem ?? undefined
      const s = await this.state.storage.get<number>(awayKey(handle))
      this.awayStamps.set(handle, s ?? null)
      return s
    }
    /** By handle: when the object first found its caller away (`awayKey`), or `null`, none, as far as this object has
     *  read or written. */
    private readonly awayStamps = new Map<string, number | null>()
    private async alarmFor(): Promise<void> {
      // a function object's alarm: the calls it keeps and no longer runs (lost with an evicted object's memory) run again
      // (and the function calls triggered at a time it keeps, ticket 14)
      const fcalls = await this.state.storage.list({ prefix: "fcall:", limit: 1 })
      const ftrigs = await this.state.storage.list({ prefix: "ftrig:", limit: 1 })
      if (fcalls.size > 0 || ftrigs.size > 0) return this.fnAlarm()
      // (kept interruptions applied first, and kept triggers tried again; while one's write is refused, the alarm comes
      // back `TRIGGER_RETRY` on, as memory and SQLite retry a refused turn; one waiting for room is tried again once that
      // room has come, `awaitRoom`, not polled: each try restores the actor and undoes the turn, audit 6, finding 14)
      if ((await this.state.storage.list({ prefix: "cstop:", limit: 1 })).size > 0 && (await this.retryStops()) === true) await this.alarmAtMost(Date.now() + TRIGGER_RETRY)
      if ((await this.state.storage.list({ prefix: "ktrig:", limit: 1 })).size > 0 && (await this.retryTriggers()) === true) await this.alarmAtMost(Date.now() + TRIGGER_RETRY)
      this.alarming = true
      try {
        await this.alarmRun()
        // an evicted object woken by its alarm restores its actor: `load` re-runs the function calls it had running
        // (lost with the object's memory; a watchdog alarm is set while any runs, adversarial pass 103)
        await this.restore()
        // numbered sends that failed (their receiver evicted while applying them), kept in the outbox: sent again
        // (the destinations held behind a failed send are let go, and the stored outbox sent in order, in the flushing
        // chain: let go before the sends queued ahead of it, one of theirs to a held destination overtook it)
        if (this.retryAt !== undefined) {
          this.retryAt = undefined
          this.flushing = this.flushing.then(async () => { this.held.clear(); const stored = await this.storedSends(); if (stored.length > 0) await this.sendAll(stored) })
          await this.flushing
        }
      } finally { this.alarming = false }
      // (a timer set between the run's last listing and here set no alarm: the earliest is looked at once more)
      const first = (await this.state.storage.list<Timer>({ prefix: "timer:" })).values().next()
      if (!first.done) await this.alarmAtMost(Math.max(Math.ceil(first.value.at), Date.now() + 1))
      // (and the next retry of the outbox, and the watchdog while function calls run)
      const wake = this.nextWake()
      if (wake !== undefined) await this.alarmAtMost(Math.max(wake, Date.now() + 1))
      // (and while sends are still to go, an alarm to send them if this object is evicted first, ticket 8; not for sends
      // held behind one that failed, whose retry is set above, nor behind one waiting for room, sent again once that room
      // has come: polled every second, each try restored the actor and undid the turn, audit 6, finding 14)
      if (this.held.size === 0 && (await this.state.storage.list({ prefix: "out:", limit: 1 })).size > 0) await this.alarmAtMost(Date.now() + OUTBOX_WATCH)
    }
    /** The alarm at `due`, unless one is set no later. */
    private async alarmAtMost(due: number): Promise<void> {
      const alarm = await this.state.storage.getAlarm()
      if (alarm === null || due < alarm) await this.state.storage.setAlarm(due)
    }
    /** When the next retry of failed sends is due (backing off), if any. */
    private retryAt: number | undefined
    private retryDelay = 0
    /** When this object's alarm is next needed for its own sake: the next retry of failed sends. (Function calls run in
     *  their own object, whose alarm checks on them, `fnAlarm`.) */
    private nextWake(): number | undefined { return this.retryAt }
    /** A numbered send failed: it, and the numbered sends after it, stay in the outbox, sent again from an alarm. */
    private async retryLater(): Promise<void> {
      this.retryDelay = Math.min(Math.max(50, this.retryDelay * 2), 5000)
      this.retryAt = Date.now() + this.retryDelay
      if (!this.alarming) this.armAtMost(this.retryAt)
    }
    /** `alarmAtMost`, and while the storage refuses the alarm, tried again from memory, backing off (up to 40 tries,
     *  about 3 min): the alarm is what sends a held outbox again and checks on running function calls, and nothing else
     *  wakes this object for them (a refused alarm only logged left a triggered request held for ever, adversarial pass
     *  110). Set during an alarm, the alarm's end sets it instead. */
    private armAtMost(due: number, tries = 0): void {
      this.alarmAtMost(due).catch((e) => {
        console.error(e)
        if (tries >= 40) { console.error(`an alarm for ${new Date(due).toISOString()} was refused 40 times: given up`); return }
        setTimeout(() => { if (this.alarming) return; this.armAtMost(Math.max(due, Date.now() + 1), tries + 1) }, Math.min(5000, 50 * 2 ** Math.min(tries, 7)))
      })
    }
    /** The actor of an object woken by its alarm, restored from storage (its pending function calls re-run). */
    private async restore(): Promise<void> {
      if (this.host) return
      this.named ??= await this.readName()
      const name = this.named
      if (name === undefined || ((await this.state.storage.get("hostParts")) === undefined && (await this.state.storage.get("host")) === undefined)) return
      const woke = await this.serial(async () => {
        if (this.host) return []
        try { await this.load(name, { t: "end", handle: "", toCaller: false }) } catch (e) { console.error(`restoring ${name}: ${e instanceof Error ? e.message : String(e)}`) }
        const out = this.outbox
        this.outbox = []; this.timersSet = []; this.resendDue = undefined
        return out
      })
      if (woke.length > 0) this.flushing = this.flushing.then(() => this.sendAll(woke))
    }
    private async alarmRun(): Promise<void> {
      const legacy = await this.state.storage.get<Array<Timer>>("timers")
      if (legacy !== undefined) {
        for (const t of legacy) { const e: Record<string, unknown> = {}; storeWire(e, timerKey(t.at, await this.nextTimerSeq()), t); await this.commit(e) }
        await this.state.storage.delete("timers")
      }
      // the due timers become numbered sends of this object's outbox, and leave the timers, in one write: an alarm cut
      // off while sending (evicted, killed) left them in neither, and they never fired (adversarial pass 83); a restored
      // object sends its stored outbox again, and the receiver applies each once
      // (under the lock: the outbox's sequence is the one `deliver` numbers its sends by)
      this.named ??= await this.readName()
      const fresh = !this.host
      const out = await this.serial(async (): Promise<ReadonlyArray<{ readonly seq?: number | undefined; readonly to: Address; readonly wire: Wire }>> => {
        const now = Date.now()
        const timers = await this.state.storage.list<StoredWire<Timer>>({ prefix: "timer:" })
        const dueKeys: Array<string> = []
        const entries: Record<string, unknown> = {}
        const moved: Array<{ readonly seq?: number | undefined; readonly to: Address; readonly wire: Wire }> = []
        let next: number | undefined
        let seq = (await this.state.storage.get<number>("outSeq")) ?? 0
        for (const [k, stored] of timers) {
          // (a stored timer keeps its time beside its text, in every form)
          const at = (stored as { readonly at: number }).at
          if (Math.ceil(at) > now) { next = at; break }   // (ordered by time: the first one later is the next)
          dueKeys.push(k, ...partKeysOf(k, stored))
          const t = await this.withWire<Timer>(k, stored)
          if (t.to.kind !== "actor") { moved.push({ to: t.to, wire: t.wire }); continue }
          const p: PendingSend = { seq: ++seq, to: t.to, wire: t.wire }
          storeWire(entries, outKey(p.seq), p)
          moved.push(p)
        }
        // (the alarm for the next timer ahead is set once the sends are done, below: set here, before them, it replaced
        // the runtime's retry of a run cut off mid-send, and the due timers waited for the later one, decision 268)
        // (no timer due: an alarm run again after a cut-off, its timers already moved, still sends the stored outbox
        // of a freshly woken object, decision 267)
        if (dueKeys.length === 0 && !(fresh && !this.host)) return []
        if (dueKeys.length > 0) {
          entries["outSeq"] = seq
          await this.commit(entries, dueKeys)
        }
        // a freshly woken object (no wire has loaded it) also sends the outbox it had stored before
        if (fresh && !this.host) {
          const stored = await this.storedSends()
          return [...stored, ...moved.filter((o) => o.seq === undefined)]
        }
        return moved
      })
      // (one send that fails is logged; the timers due after it still fire)
      if (out.length > 0) { this.flushing = this.flushing.then(() => this.sendAll(out)); await this.flushing }
      // the timers those wires set (a sleep of 0 ms due now, say), as this alarm ends: the alarm set again for the
      // earliest, never at or before this alarm's own millisecond, which the runtime drops as the alarm completes
      // (a loop of zero-length sleeps hung, adversarial pass 79)
      const left = await this.state.storage.list<Timer>({ prefix: "timer:" })
      const first = left.values().next()
      // (or the next retry of failed sends, if it is earlier)
      if (!first.done) await this.state.storage.setAlarm(Math.max(Math.min(Math.ceil(first.value.at), this.retryAt ?? Infinity), Date.now() + 1))
    }

    /** How many of this object's serial steps are under way: a turn (a wire, a wake, an alarm's timers) begun and not
     *  settled. Only one runs at a time; while it awaits storage, the object may take other requests. */
    private stepsUnderWay = 0
    /** Whether a turn is under way (decision 708): what `shem restart <actor> <key>` on cloudflare-local reads, in the
     *  same synchronous step as it evicts the object, to say whether the eviction cut a turn. A request held open
     *  (a call waiting on a function, an attach) is no turn. */
    get turnUnderWay(): boolean { return this.stepsUnderWay > 0 }

    /** One wire at a time per actor, as hosts expect. */
    private serial<A>(f: () => Promise<A>): Promise<A> {
      const step = async (): Promise<A> => { this.stepsUnderWay++; try { return await f() } finally { this.stepsUnderWay-- } }
      const next = this.chain.then(step, step)
      this.chain = next.then(() => undefined, () => undefined)
      return next
    }
    /** The actor's host: running, restored, or started (an actor for an argument, or a created
     *  actor's init); undefined for a created id that was never created. */
    private async load(name: string, first: Wire): Promise<ActorHost | undefined> {
      if (this.host) return this.host
      const [actor, ...rest] = name.split("/")
      const impl = impls.get(actor!)
      if (!impl) throw new Error(`no actor type ${actor}`)
      const id = { actor: actor!, key: rest.join("/") }
      const saved = await this.readHost()
      if (!saved && !id.key.startsWith("arg:") && first.t !== "init") return undefined
      // a creation is recorded before its start is tried: an actor that cannot start was still created
      // (a record the storage refuses is no failed start: the wire is refused, below, adversarial pass 110)
      if (!saved && first.t === "init") { try { await this.state.storage.put({ created: true, createdAt: Date.now() }) } catch (e) { throw new WriteRefused(e) } }
      // (a snapshot the code now running cannot read, ticket 13: the actor is not hosted, its snapshot left as it is; the
      // callers of the invocations open in it hear `Unavailable`, once per waking of this object, and what woke it is
      // answered so by `deliverOnce`)
      try {
        this.host = saved
          ? ActorHost.restore(impl as never, id as never, this.transport, saved)
          : ActorHost.start(impl as never, id as never, this.transport, first.t === "init" ? first.argument : undefined)
      } catch (e) {
        if (e instanceof SnapshotUndecodable && !this.refusedOpen) { this.refusedOpen = true; ActorHost.refuse(id as never, this.transport, saved, undefined, e.reason) }
        throw e
      }
      // recovery: function calls run in this actor's function object, which keeps each until its end is delivered and
      // runs again, from its alarm, those an eviction of its own lost. A restored actor asks again for the calls it
      // waits on, at once: the function object ignores one it holds and runs (adversarial pass 113: not run twice),
      // runs again one it holds and no longer runs, and runs one it never had (its call wire lost with this object
      // before it went: kept in the outbox now, but not by an object stored before). Not the call whose wire wakes it:
      // that wire ends or feeds it, here, now. Requests to other actors were delivered by fetch; resending them would
      // run them twice.
      // (asked until a turn carrying the asks is stored, `resendDue`: a turn undone, waiting for room, asks again)
      if (saved) {
        this.resendDue = { except: first.t === "element" || first.t === "end" ? first.handle : undefined }
        this.resendCalls()
      }
      // and what it sent other actors and had not yet seen go (its outbox, kept with its snapshot): sent again, first,
      // in order and under the same numbers (a receiver drops what it already applied, adversarial pass 79)
      if (saved) {
        const pending = await this.storedSends()
        if (pending.length > 0) this.flushing = this.flushing.then(() => this.sendAll(pending))
      }
      return this.host
    }
    /** Whether the callers of the invocations open in a snapshot this code cannot read have heard `Unavailable` (`load`). */
    private refusedOpen = false
    /** The function calls a restored actor asks for again (`load`), until a turn that carries the asks is stored (or
     *  they are sent otherwise, `restore`): `except`, the call whose wire woke it. A turn undone (`rewind`: it waits for
     *  room) restores the actor from its snapshot and empties the outbox, the asks with it, and the turn tried again
     *  finds the actor loaded: so the undone actor asks again. (Asked only by `load`, a waking turn undone for room lost
     *  them, and a call whose function object had lost its run waited on that object's watchdog: audit 6, finding 13.) */
    private resendDue: { readonly except: string | undefined } | undefined
    /** The asks `resendDue` holds, into the outbox. */
    private resendCalls(): void {
      const due = this.resendDue
      if (due === undefined || !this.host) return
      for (const [h, o] of this.host.pendingCalls()) if (o.callee.kind === "function" && h !== due.except) this.host.resend(h)
    }
    /** How many chunks the stored snapshot has (known once read), and whether it is still the one value of an
     *  object from before (`host`): what a smaller or first chunked snapshot then deletes. */
    private hostParts = 0
    /** When this object's actor was created (its first creation record or turn), as stored (`createdAt`), once read. */
    private createdAt: number | undefined
    /** A turn's write's times (ticket 65): `createdAt` (kept), `activeAt` (now) and `turn`. */
    private async stamp(entries: Record<string, unknown>, turn: number): Promise<void> {
      const now = Date.now()
      this.createdAt ??= (await this.state.storage.get<number>("createdAt")) ?? now
      entries["createdAt"] = this.createdAt
      entries["activeAt"] = now
      entries["turn"] = turn
    }
    /**
     * What ticket 65's listing asks of each object (`GET /name`): the actor it holds, by its stored name, with when it
     * was created and last active and its turn, as stored; `{}` for an object that holds no actor (a function's, a
     * call's, a lease's; or an id never created). Reads only (it wakes the object, as any request does).
     */
    private async listed(): Promise<Response> {
      const holds = this.host !== undefined || (await this.state.storage.get("hostParts")) !== undefined || (await this.state.storage.get("host")) !== undefined || (await this.state.storage.get("created")) !== undefined
      const name = holds ? await this.readName() : undefined
      if (name === undefined) return new Response("{}", { headers: { "content-type": "application/json" } })
      const got = await this.state.storage.get(["createdAt", "activeAt", "turn"])
      const n = (k: string) => { const v = got.get(k); return typeof v === "number" ? v : undefined }
      return new Response(JSON.stringify({ name, created: n("createdAt"), active: n("activeAt"), turn: n("turn") }), { headers: { "content-type": "application/json" } })
    }
    /**
     * What ticket 66's inspect asks of an actor's object (`POST /inspect`): its snapshot as stored (the last turn
     * committed, not one under way), its timers (each to it, by its time) and its outbox (stored sends not yet gone),
     * split by its implementation (`inspectedOf`); `null` for an object that holds no actor (an id never created, an
     * argument key never called). Reads only: it changes nothing kept, sends nothing (a stored send waits for its
     * alarm or the next wire), and wakes the object as any request does.
     */
    private async inspected(name: string): Promise<Response> {
      const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
      const slash = name.indexOf("/")
      const actor = name.slice(0, slash), key = name.slice(slash + 1)
      const impl = impls.get(actor)
      if (impl === undefined) return answer(null)
      // (read as `readHost` reads it, without its bookkeeping)
      const n = await this.state.storage.get<number>("hostParts")
      const host = n !== undefined ? JSON.parse((await this.getAll(Array.from({ length: n }, (_, i) => hostKey(i)))).join("")) as HostSnapshot
        : await this.state.storage.get<HostSnapshot>("host")
      if (host === undefined) return answer(null)
      const timers: Array<{ readonly at: number; readonly wire: Wire; readonly timer?: string }> = []
      for (const [k, stored] of await this.state.storage.list<StoredWire<Timer>>({ prefix: "timer:" })) {
        const t = await this.withWire<Timer>(k, stored)
        if (t.to.kind === "actor" && `${t.to.actor}/${t.to.key}` === name) timers.push({ at: t.at, wire: t.wire, ...(t.timer === undefined ? {} : { timer: t.timer }) })
      }
      const outbox: Array<{ readonly to: Address; readonly wire: Wire }> = []
      for (const [k, stored] of await this.state.storage.list<StoredWire<PendingSend>>({ prefix: "out:" })) {
        const o = await this.withWire<PendingSend>(k, stored)
        outbox.push({ to: o.to, wire: o.wire })
      }
      return answer(inspectedOf(impl as never, { actor, key } as ActorId<string>, host, timers, outbox))
    }
    /**
     * What ticket 67's listing asks of each object (`GET /calls`): the calls it keeps for later. An actor's object: its
     * submitted invocations' records (running, or ended: kept with it, for as long as they can be attached), its timers
     * that are calls at a time (an invoke no caller waits on), and its outbox's triggers not yet gone. A function
     * object: its calls triggered at a time not yet due (`ftrig:`), and those it runs that no caller waits on (`fcall:`,
     * kept until they end). Reads only, as `/inspect`.
     */
    private async keptCalls(): Promise<Response> {
      const out: Array<ListedCall> = []
      const name = await this.readName()
      if (name !== undefined) {
        const slash = name.indexOf("/")
        const actor = name.slice(0, slash), key = name.slice(slash + 1)
        for (const [k, stored] of await this.state.storage.list<StoredWire<{ readonly wire: Wire }>>({ prefix: "rcpt:" })) {
          const r = (await this.withWire<{ readonly wire: Wire }>(k, stored)).wire as unknown as ReceiptRecord
          // (past its deadline it is found by no attach, so not listed, deleted yet or not: ticket 32)
          if (r.until !== undefined && r.until <= Date.now()) continue
          out.push(submittedCall(actor, key, r.method, k.slice("rcpt:".length), r.end, { ...(r.key === undefined ? {} : { key: r.key }), ...(r.at === undefined ? {} : { submitted: r.at }), ...(r.endedAt === undefined ? {} : { ended: r.endedAt }) }))
        }
      }
      for (const [k, stored] of await this.state.storage.list<StoredWire<Timer>>({ prefix: "timer:" })) {
        const t = await this.withWire<Timer>(k, stored)
        const c = keptCall(t.to, t.wire, t.at, undefined, t.timer)
        if (c !== undefined) out.push(c)
      }
      for (const [k, stored] of await this.state.storage.list<StoredWire<PendingSend>>({ prefix: "out:" })) {
        const o = await this.withWire<PendingSend>(k, stored)
        const c = keptCall(o.to, o.wire)
        if (c !== undefined) out.push(c)
      }
      for (const [k, stored] of await this.state.storage.list<StoredWire<FnTrigger>>({ prefix: "ftrig:" })) {
        const t = await this.withWire<FnTrigger>(k, stored)
        const c = keptCall({ kind: "function" }, t.wire, t.at, undefined, t.timer)
        if (c !== undefined) out.push(c)
      }
      for (const [k, stored] of await this.state.storage.list<StoredWire<{ readonly wire: Wire }>>({ prefix: "fcall:" })) {
        const f = await this.withWire<{ readonly wire: Wire }>(k, stored)
        const c = keptCall({ kind: "function" }, f.wire)
        if (c !== undefined) out.push(c)
      }
      return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } })
    }
    private legacyHost = false
    /** This object's actor's name, as stored (`storeName`): in chunks, or the one value of a shorter name (or of an
     *  object from before). */
    private async readName(): Promise<string | undefined> {
      const n = await this.state.storage.get<number>("nameParts")
      if (n !== undefined) return (await this.getAll(Array.from({ length: n }, (_, i) => nameKey(i)))).join("")
      return this.state.storage.get<string>("name")
    }
    /** The stored snapshot, from its chunks (or the one value of an object from before). */
    private async readHost(): Promise<HostSnapshot | undefined> {
      const n = await this.state.storage.get<number>("hostParts")
      if (n !== undefined) {
        const parts = await this.getAll(Array.from({ length: n }, (_, i) => hostKey(i)))
        this.hostParts = n; this.legacyHost = false
        this.committed = parts.join("")
        return JSON.parse(this.committed) as HostSnapshot
      }
      const old = await this.state.storage.get<HostSnapshot>("host")
      this.hostParts = 0; this.legacyHost = old !== undefined
      this.committed = old === undefined ? undefined : JSON.stringify(old)
      return old
    }
    /** The snapshot stored last, as JSON (read, or written by the last turn): what a turn waiting for room goes back to. */
    private committed: string | undefined
    /** The actor as stored last (`committed`), its turn under way undone: a turn waiting for room is applied later, as if
     *  its wire came then. (None stored: the actor is loaded again by the next wire.) */
    private rewind(name: string): void {
      const [actor, ...rest] = name.split("/")
      const impl = impls.get(actor!)
      this.host = impl !== undefined && this.committed !== undefined
        ? ActorHost.restore(impl as never, { actor: actor!, key: rest.join("/") } as never, this.transport, JSON.parse(this.committed) as HostSnapshot)
        : undefined
      this.outbox = []; this.timersSet = []
      // (a restored actor's asks for its function calls, undone with the turn: asked again, by the next turn stored)
      this.resendCalls()
    }
    /** A stored wire-carrying value with its wire (read back from its parts, if it has them). */
    private async withWire<T extends WithWire>(key: string, value: StoredWire<T>): Promise<T> {
      if ("text" in value) return JSON.parse(value.text) as T
      if ("parts" in value) return JSON.parse((await this.getAll(Array.from({ length: value.parts }, (_, i) => partKey(key, i)))).join("")) as T
      if (!("wireParts" in value)) return value as T
      const parts = await this.getAll(Array.from({ length: value.wireParts }, (_, i) => partKey(key, i)))
      const { wireParts: _n, ...rest } = value
      return { ...rest, wire: JSON.parse(parts.join("")) as Wire } as unknown as T
    }
    /** String values, in order (a missing one as ""), read at most `MAX_KEYS` at a time. */
    private async getAll(keys: ReadonlyArray<string>): Promise<Array<string>> {
      const out: Array<string> = []
      for (const batch of batches(keys)) {
        const got = await this.state.storage.get<string>(batch)
        for (const k of batch) out.push(got.get(k) ?? "")
      }
      return out
    }
    /**
     * Write `puts` and delete `deletes`, together: in one `put` and one `delete` with no await between (the runtime
     * commits them together) where each is within `MAX_KEYS`, else in one transaction of batches of at most
     * `MAX_KEYS` each (adversarial pass 94: one input's many sends, or many timers due at once, were one call over it).
     * The two must not share a key.
     */
    private async commit(puts: Record<string, unknown>, deletes: ReadonlyArray<string> = []): Promise<void> {
      const keys = Object.keys(puts)
      // (one write: puts alone, or deletes alone; both go in one transaction, so a storage that refuses one refuses
      // both: made as two writes, a refused delete left the turn's puts stored, its snapshot and its sends, and the turn,
      // refused and run again (decision 481), was applied twice)
      if (keys.length <= MAX_KEYS && deletes.length <= MAX_KEYS && (keys.length === 0 || deletes.length === 0)) {
        if (keys.length > 0) await this.state.storage.put(puts)
        else if (deletes.length > 0) await this.state.storage.delete(deletes)
        return
      }
      await this.state.storage.transaction(async (txn) => {
        for (const batch of batches(keys)) await txn.put(Object.fromEntries(batch.map((k) => [k, puts[k]])))
        for (const batch of batches(deletes)) await txn.delete(batch)
      })
    }
    /** The sends of this object's outbox still to go, in order, with their wires. */
    private async storedSends(): Promise<Array<PendingSend>> {
      const out: Array<PendingSend> = []
      for (const [k, v] of await this.state.storage.list<StoredWire<PendingSend>>({ prefix: "out:" })) out.push(await this.withWire<PendingSend>(k, v))
      return out
    }
    /** What the wire being applied sends, and the timers it sets: kept in storage with its snapshot (adversarial pass
     *  79: kept in memory and sent after the snapshot, an eviction between lost them, timers included). */
    private outbox: Array<{ readonly to: Address; readonly wire: Wire }> = []
    private timersSet: Array<{ readonly to: Address; readonly wire: Wire; readonly at: number }> = []
    private readonly transport: Transport = {
      send: (to, wire) => { this.outbox.push({ to, wire }) },
      schedule: (to, wire, at) => { this.timersSet.push({ to, wire, at }) },
      defect: (message) => { console.error(message) },
      now: () => Date.now(),
      tableBounds: () => tableBounds
    }
    /** Run a wire under the actor's lock; send what it produced after releasing
     *  it (a callee answering this actor must not wait behind it). */
    // (`sent`: a wire another object's outbox sent, numbered: applied once, as a restored sender sends again what it
    // had not seen go, adversarial pass 79)
    // (`receipt`: the invoke of a submission, whose record is written with the snapshot that applies it: kept once
    // applied, and not if it is refused, which fails the submission, ticket 15)
    // (`kept`: the key of a kept trigger this wire is, `ktrig:`: applied only while it is still kept, and deleted with the
    // snapshot that applies it, so a retry racing the first try applies it once)
    // (`wait`: a turn that would keep more for a caller than it may waits for room, and is then tried again; else it is
    // refused, `NoRoom`, to a sender that holds it and sends it again: an outbox's sends, and the alarm's, never wait, so
    // what goes after them (a caller's elements among them) is never held behind a turn waiting for that caller)
    // (an invocation's own wires from its caller, what it is sent and its interruption, are never applied ahead of its
    // invoke while that is being delivered here (`opening`): one waiting for room let them go first, and the actor,
    // which did not serve the invocation yet, dropped them, so its caller's elements were lost and its interruption went
    // unheard, the invocation running on with no one waiting, where on memory the invoke is applied first: audit 6,
    // finding 16. A turn that may not wait (`wait` false) waits for an invoke still being applied, and is refused for
    // room, with what the invoke needs, while it waits for room)
    private async deliver(name: string, wire: Wire, sent?: Sent, receipt?: Submission, kept?: string, wait = true): Promise<void> {
      if ((wire.t === "element" || wire.t === "end") && !wire.toCaller) {
        for (let o = this.opening.get(wire.handle); o !== undefined; o = this.opening.get(wire.handle)) {
          if (!wait) {
            await Promise.race([o.done, o.waiting])
            if (this.opening.get(wire.handle) === o && o.need !== undefined) { await this.prompt(o.need); throw new NoRoom(o.need) }
            continue
          }
          await o.done
        }
      }
      let opening: Opening | undefined
      if (wire.t === "invoke") {
        let done!: () => void, waiting!: () => void
        const o: Opening = { done: new Promise<void>((r) => { done = r }), waiting: new Promise<void>((r) => { waiting = r }), need: undefined, ended: () => done(), waits: () => waiting() }
        this.opening.set(wire.handle, opening = o)
      }
      try {
        for (;;) {
          const need = await this.deliverOnce(name, wire, sent, receipt, kept)
          if (need === undefined) return
          if (opening !== undefined) { opening.need = need; opening.waits() }
          // (refused, its caller is asked to acknowledge, or marked away, as a turn waiting here would have it)
          if (!wait) { await this.prompt(need); throw new NoRoom(need) }
          await this.roomFor(need)
        }
      } finally {
        if (opening !== undefined) {
          if (this.opening.get((wire as { readonly handle: string }).handle) === opening) this.opening.delete((wire as { readonly handle: string }).handle)
          opening.ended()
        }
      }
    }
    /** Invokes being delivered here, by handle: done once applied (or refused); `need`, what one waiting for room needs. */
    private readonly opening = new Map<string, Opening>()
    /** One try of `deliver`: the turn applied, or, where it would keep more for a caller than `MAX_REPLAY` or
     *  `MAX_REPLAY_CHARS` allow (while some is kept for it, and it is not to be let go), undone before anything of it is
     *  stored, with what it needs. */
    private async deliverOnce(name: string, wire: Wire, sent?: Sent, receipt?: Submission, kept?: string): Promise<Need | undefined> {
      this.named ??= name
      const out = await this.serial(async (): Promise<ReadonlyArray<PendingSend | { readonly seq?: undefined; readonly to: Address; readonly wire: Wire }> | { readonly need: Need }> => {
        const keptStored = kept === undefined ? undefined : await this.state.storage.get<object>(kept)
        if (kept !== undefined && keptStored === undefined) return []   // (applied already)
        const keptKeys = kept === undefined || keptStored === undefined ? [] : [kept, ...partKeysOf(kept, keptStored)]
        // a wire of that sender's applied already (each sender's wires come in the order sent: a lower number is one)
        // (under a digest of the sender's name, whose argument key may be longer than a key may be, adversarial pass 94;
        // the key before, the name itself, read and then deleted where it was stored)
        const fromKey = sent ? `from:${await sha256(sent.from)}` : undefined
        // (tried whatever its length: a SQLite-backed object stored keys over a KV-backed one's 2 KiB; a storage that
        // refuses the key, as a KV-backed one does, has nothing under it, adversarial pass 95)
        const oldFrom = sent ? `from:${sent.from}` : undefined
        const oldApplied = oldFrom ? await Promise.resolve().then(() => this.state.storage.get<number>(oldFrom)).catch(() => undefined) : undefined
        const mark = sent ? Math.max((await this.state.storage.get<number>(fromKey!)) ?? 0, oldApplied ?? 0) : 0
        // (but an element toward its caller passes the mark: it carries its index in its stream, and the host hears each
        // index once, in order, and holds its stream's end until it has (decision 462; one without its index is a defect
        // there). One sent before a later wire of its sender's, which arrived first, would otherwise look applied, and the
        // end held for it would wait for ever)
        const indexed = wire.t === "element" && wire.toCaller
        if (sent && !indexed && mark >= sent.seq) {
          // (dropped, but it woke the object: an evicted one is restored, so its stored outbox and its unanswered
          // function calls go, as any wire's waking does, decision 263)
          if (this.host) return []
          try { await this.load(name, wire) } catch (e) { console.error(`restoring ${name}: ${e instanceof Error ? e.message : String(e)}`) }
          const woke = this.outbox
          this.outbox = []; this.timersSet = []; this.resendDue = undefined
          return woke
        }
        // (behind an invocation whose turn was refused: held, refused to its sender, until that one is stored)
        if (this.refusedFirst !== undefined && receipt === undefined && !(wire.t === "invoke" && wire.handle === this.refusedFirst)) throw new HeldBehind()
        let host: ActorHost | undefined, why = "never created"
        // an actor whose constructor (or argument key) does not work does not exist either
        try { host = await this.load(name, wire) } catch (e) {
          // (an actor whose snapshot this code cannot read: not hosted; an invoke, or a submission, ends `Unavailable`,
          // anything else is dropped and reported, ticket 13; its open invocations' callers heard so in `load`)
          if (e instanceof SnapshotUndecodable) {
            this.host = undefined; this.timersSet = []
            ActorHost.refuse(e.id as never, this.transport, undefined, receipt ? { ...wire, replyTo: { kind: "void" } } as Wire : wire, e.reason)
            const out = this.outbox
            this.outbox = []
            if (receipt) {
              const entries: Record<string, unknown> = {}
              storeRecord(entries, receiptKey(receipt.handle), firstRecord(receipt, unavailableExit("actor", e.id.actor, e.reason, false)))
              await this.commit(entries)
            }
            if (keptKeys.length > 0) await this.commit({}, keptKeys)
            return out
          }
          // (but a creation whose record the storage refused is refused as a turn is, below: taken for a start that
          // failed, its wire was dropped, and the actor never came to exist, adversarial pass 110)
          if (e instanceof WriteRefused) {
            this.host = undefined; this.outbox = []; this.timersSet = []
            if (receipt) throw e.cause   // (a submission not kept fails)
            // (an invocation too is refused to its sender, which tries it again, so its caller hears the run that is
            // stored, decision 481: answered interrupted, it ended a call another try could still apply)
            console.error(`${name}: its creation could not be stored, so the wire is refused (its sender sends it again): ${e.cause instanceof Error ? e.cause.message : String(e.cause)}`)
            throw e.cause
          }
          why = `it could not start: ${e instanceof Error ? e.message : String(e)}`
        }
        if (!host) {
          // as on every provider: its caller hears interruption, and nothing comes to exist
          console.error(`no actor ${name}: ${why}`)
          this.outbox = []; this.timersSet = []   // whatever a failed start produced goes nowhere
          // (a submission to an actor that cannot start: kept, its end the interruption its call would hear)
          if (receipt) {
            const entries: Record<string, unknown> = {}
            storeRecord(entries, receiptKey(receipt.handle), this.receiptEnd(entries, receipt.handle, firstRecord(receipt), INTERRUPT))
            await this.commit(entries)
            return []
          }
          // (a kept trigger to an actor that cannot start is answered so, as its call would be: no longer kept)
          if (keptKeys.length > 0) await this.commit({}, keptKeys)
          return wire.t === "invoke" ? [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }] : []
        }
        // (a submitted invocation its re-attached caller interrupts ends interrupted, and its record keeps that end with
        // this snapshot: the actor answers no end to the caller that ended it, so every later attach waited, ticket 20)
        const caller = wire.t === "end" && !wire.toCaller ? host.callerOf(wire.handle) : undefined
        host.receive(wire)
        if (caller !== undefined && isReceipt(caller)) this.outbox.push({ to: caller, wire: { t: "end", handle: (wire as { handle: string }).handle, exit: INTERRUPT, toCaller: true } })
        const sends = this.outbox, timers = this.timersSet
        this.outbox = []; this.timersSet = []
        // (a turn that would keep more for a caller than it may waits for room: undone, before any of it is stored, and
        // tried again once there is room; its sender meanwhile waits, or holds it and sends it again)
        const need = await this.roomNeeded(sends)
        if (need !== undefined) { this.rewind(name); return { need } }
        logEvents(name, wire, sends)
        // (a write the storage refuses, anywhere from here to the snapshot: the actor goes back to what is stored, below)
        let seq: number, out: Array<PendingSend | { readonly seq?: undefined; readonly to: Address; readonly wire: Wire }>, snapshot: Array<string>
        let heard: ReadonlyArray<Heard> = []
        /** The element counts this turn leaves (undefined: its invocation ended), set in memory once it is stored. */
        const counts = new Map<string, Count | undefined>()
        /** The away marks this turn leaves (`awayKey`; `null`, none), the checks and ends it sets the alarm for, and
         *  whether it lets a caller go (whose kept elements the alarm then deletes, `purge`). */
        const stamps = new Map<string, number | null>()
        const checks: Array<number> = []
        let purging = false
        try {
          // the timers it set, stored before its snapshot (one stored for a snapshot never saved fires into nothing)
          for (const t of timers) await this.schedule(t.to, t.wire, t.at)
          // its snapshot, the sends to actors it made (numbered, until they have gone), and the sender it applied, at once
          // (and the object's name: an alarm that wakes it numbers what it sends under it, adversarial pass 83)
          // (the snapshot in chunks, each under a value's limit, with their count; chunks a larger snapshot left, and the
          // one value of an object from before, deleted in the same write)
          const snap = host.snapshot()
          snapshot = chunks(JSON.stringify(snap))
          const entries: Record<string, unknown> = { hostParts: snapshot.length }
          storeName(entries, name)
          // (with the name, as ticket 65's listing reads it (`/name`): when the actor was created and last ran a turn,
          // and that turn; no write of their own, decision 496)
          await this.stamp(entries, snap.turn)
          snapshot.forEach((c, i) => { entries[hostKey(i)] = c })
          const stale: Array<string> = [...(this.legacyHost ? ["host"] : []), ...Array.from({ length: Math.max(0, this.hostParts - snapshot.length) }, (_, i) => hostKey(snapshot.length + i)),
            ...(oldApplied !== undefined ? [oldFrom!] : []), ...keptKeys,
            // (an interruption's turn: the stop kept for it, if any, `cstop:`)
            ...(wire.t === "end" && !wire.toCaller ? [stopKey(wire.handle)] : [])]
          // (never lowered: an indexed element may come after a later wire of its sender's)
          if (sent) entries[fromKey!] = Math.max(mark, sent.seq)
          // (an invocation a caller over a request opened: the lease that caller renews, kept with the invocation, so
          // the object can tell, once that caller is cut off, whether it is gone, `checkLeases`)
          const leased = wire.t === "invoke" ? this.leasing.get(wire.handle) : undefined
          if (leased !== undefined && wire.t === "invoke") entries[leaseKey(wire.handle)] = leased
          seq = (await this.state.storage.get<number>("outSeq")) ?? 0
          // (and to its function object: a call, the elements it sends the call, its interruption, kept until gone, so
          // an eviction before they went loses none, and numbered, which the function object keys elements by)
          // (and what it answers submitted invocations, kept in their records, ticket 15: written with the snapshot, so
          // an eviction between the two loses no end, and a submission's record with the snapshot that applies it)
          heard = await this.receiptWrites(sends, entries, receipt)
          // (and what it answers a caller waiting over a request: each element numbered from the invocation's start, the
          // count kept with the snapshot, and the element kept too until the caller acknowledges it (`replayKey`), so a
          // caller reconnecting after an eviction is given what it missed; its end,
          // with that count, kept for a caller reconnecting after an eviction, until the caller has taken it)
          // (the counts change in memory only once the write is stored: a turn the storage refuses, sent again, numbers
          // its elements from the same count, where a count left ahead made a gap, and its caller heard interruption)
          const keptAt = Date.now()
          const numbered: Array<{ readonly to: Address; readonly wire: Wire }> = []
          /** By handle: the keys this turn writes for its caller's kept elements and their check (dropped if it lets the
           *  caller go); where it was found away; and whether its caller is let go. */
          const written = new Map<string, Array<string>>()
          const writtenFor = (h: string): Array<string> => { let ks = written.get(h); if (ks === undefined) written.set(h, ks = []); return ks }
          for (const o of sends) {
            if (o.to.kind !== "client" || isReceipt(o.to) || !reconnects(o.to.id) || (o.wire.t !== "element" && o.wire.t !== "end")) { numbered.push(o); continue }
            const h = o.to.id
            const c: Count = (counts.has(h) ? counts.get(h) : await this.readCount(h)) ?? { n: 0, off: false, held: 0, chars: 0 }
            // (its lines from here, by the index of the first this object gives since it last started: what it gave before
            // is the caller's replay, decision 462)
            const first = o.wire.t === "element" ? o.wire.i : o.wire.count
            if (!counts.has(h) && first !== undefined) this.linesFrom(h, first)
            if (o.wire.t === "element") {
              numbered.push({ to: o.to, wire: { ...o.wire, n: c.n } as Wire })
              let next: Count = { ...c, n: c.n + 1 }
              if (!c.off) {
                // (where no request is attached, its caller is away: from when the object first found it so, kept, so an
                // eviction does not restart the time; a caller attached again has it deleted, `reattach`)
                const attached = this.waiters.has(h)
                const known = stamps.has(h) ? stamps.get(h) ?? undefined : await this.awayStamp(h)
                if (!attached && known === undefined) { entries[awayKey(h)] = keptAt; stamps.set(h, keptAt) }
                if (attached && known !== undefined) { stale.push(awayKey(h)); stamps.set(h, null) }
                const size = sizeOf(o.wire.value)
                // (kept until the caller acknowledges it, or is taken as gone: it stops its invocation, or its lease
                // lapses and the invocation is fenced, `checkLeases`; either lets it go, `letGoStopped`. A turn that would
                // keep more than `MAX_REPLAY` or `MAX_REPLAY_CHARS` waited for room before it was applied, `roomNeeded`)
                const ks = writtenFor(h)
                const before = new Set(Object.keys(entries))
                // (the first kept: the alarm set to look at its caller's lease, `checkLeases`)
                if (c.held === 0) checks.push(keptAt + CALLER_LEASE)
                storeKept(entries, replayKey(h, c.n), o.wire.value, size)
                for (const k of Object.keys(entries)) if (!before.has(k)) ks.push(k)
                next = { ...next, held: c.held + 1, chars: c.chars + size }
              }
              counts.set(h, next)
              storeCount(entries, h, next)
            } else {
              const end = { ...o.wire, n: c.n } as Wire
              numbered.push({ to: o.to, wire: end })
              counts.set(h, undefined)
              // (its count, its check and its away mark go; the elements kept for its caller stay, with its end)
              delete entries[elementCountKey(h)]; stale.push(elementCountKey(h))
              if (c.check !== undefined) { delete entries[releaseKey(c.check, h)]; stale.push(releaseKey(c.check, h)) }
              delete entries[awayKey(h)]; stale.push(awayKey(h)); stamps.set(h, null)
              delete entries[leaseKey(h)]; stale.push(leaseKey(h)); this.leasing.delete(h)
              const due = keptAt + END_HOLD
              storeWire(entries, endKey(h), { at: keptAt, due, wire: end } satisfies KeptEnd)
              entries[endDueKey(due, h)] = 1
              checks.push(due)
            }
          }
          out = numbered.filter((o) => !isReceipt(o.to)).map((o) => {
            if (o.to.kind !== "actor" && o.to.kind !== "function") return { to: o.to, wire: o.wire }
            const p: PendingSend = { seq: ++seq, to: o.to, wire: o.wire }
            storeWire(entries, outKey(p.seq), p)
            // (an element to a function call: kept until its run takes it, ticket 111)
            if (streamOfSend(p)?.startsWith("~fin/")) entries[fnSentKey(p.wire.t === "element" ? p.wire.handle : "", p.seq)] = { handle: (p.wire as { readonly handle: string }).handle, seq: p.seq, size: sizeOf((p.wire as { readonly value?: unknown }).value) } satisfies FnSent
            return p
          })
          // (a function call that ended, its end heard here, or that this turn interrupts: nothing more of its input is
          // taken, so what it held is no longer counted)
          const finEnding = [...(wire.t === "end" && wire.toCaller ? [wire.handle] : []), ...sends.filter((o) => o.to.kind === "function" && o.wire.t === "end" && !o.wire.toCaller).map((o) => (o.wire as { readonly handle: string }).handle)]
          const finStreams = finEnding.length > 0 ? await this.streamsNow() : undefined
          const finEnded = finEnding.filter((h) => finStreams?.has(streamKeyOf("fin", h)) === true)
          for (const h of finEnded) for (const sq of this.streams!.get(streamKeyOf("fin", h))!.keys()) stale.push(fnSentKey(h, sq))
          entries["outSeq"] = seq
          // sends kept to go: an alarm soon (unless one is due sooner), stored before them, which sends them if this
          // object is evicted before they go (without it, they waited for the next wire, ticket 8). The turn does not
          // hang on it: an alarm the storage refuses is tried again from memory, backing off (`armAtMost`), and the
          // sends are tried at once as ever (refusing the turn for it refused every turn that sends while alarms were
          // refused, adversarial pass 110). (During an alarm, its end sets it.)
          const watch = !this.alarming && out.some((o) => o.seq !== undefined) ? Date.now() + OUTBOX_WATCH : undefined
          if (watch !== undefined) await this.alarmAtMost(watch).catch(() => { this.armAtMost(watch) })
          // (the alarm for the checks and ends it keeps, set before them: one set for nothing finds nothing to do)
          if (checks.length > 0) this.collectEndsAt(Math.min(...checks))
          await this.commit(entries, [...new Set(stale)].filter((k) => !(k in entries)))
          // (each element this turn sent on a stream between parties, counted on it once stored, until applied)
          if (this.streams !== undefined) {
            for (const p of out) {
              const k = p.seq === undefined ? undefined : streamOfSend(p)
              if (k === undefined) continue
              let one = this.streams.get(k)
              if (one === undefined) this.streams.set(k, one = new Map())
              one.set(p.seq!, sizeOf((p.wire as { readonly value?: unknown }).value))
            }
            for (const h of finEnded) this.streams.delete(streamKeyOf("fin", h))
            if (finEnded.length > 0) this.roomChanged()
          }
          if (wire.t === "invoke") { this.refusedInvokes.delete(wire.handle); if (this.refusedFirst === wire.handle) this.refusedFirst = undefined }
        } catch (e) {
          // a write the storage refuses (still too large, full, busy): the actor goes back to what is stored (restored by
          // the next wire, as after an eviction), so its memory never runs ahead of its storage; the wire (an
          // invocation, an element, an end, a timer's, a triggered request) is refused to its sender, which keeps it and
          // sends it again (dropped, a timer's end or a function's answer was lost and its actor waited for ever,
          // adversarial pass 108; and a refused timer or alarm left the actor in memory ahead of its storage). So the
          // turn runs again until a run of it is stored, and an invocation's caller hears that run, as on every provider
          // (decision 481: answered interrupted, it ended a call that another try, the sender's, could still apply).
          // A caller over a request is its own sender: `/call` tries it again (`deliverRetrying`).
          this.host = undefined
          if (receipt) throw e   // (a submission not kept fails)
          console.error(`${name}: what a wire made could not be stored, so the wire is refused (its sender sends it again): ${e instanceof Error ? e.message : String(e)}`)
          if (wire.t === "invoke") this.refusedFirst ??= wire.handle
          if (wire.t === "invoke" && wire.replyTo.kind === "actor") await this.boundRefused(name, wire, e)
          throw e
        }
        this.hostParts = snapshot.length; this.legacyHost = false
        this.committed = snapshot.join("")
        this.resendDue = undefined   // (its asks went with this turn's sends)
        for (const [h, c] of counts) { if (c === undefined) this.elementCounts.delete(h); else this.elementCounts.set(h, c) }
        for (const [h, at] of stamps) this.awayStamps.set(h, at)
        if (purging) this.collectEndsAt(Date.now() + 1)
        if (counts.size > 0) this.roomChanged()
        this.tell(heard)
        return out
      })
      if ("need" in out) return out.need
      // sends leave in order (one wire's after the previous wire's), outside the lock;
      // not awaited here, or two actors answering each other would wait on each other
      // (one send that fails is logged; the sends after it still leave)
      this.flushing = this.flushing.then(() => this.sendAll(out))
      return undefined
    }
    /** What a turn's `sends` need that its callers over a request do not have room for: for each caller some is kept for
     *  (and not to be let go: attached, or away less than `END_HOLD`), whose elements kept with this turn's would be more
     *  than `MAX_REPLAY` or `MAX_REPLAY_CHARS`, this turn's count and characters; none, if every one has room. (All of
     *  one turn's elements are kept where none is: a turn is applied whole or not at all, and one larger than the bounds
     *  still goes on.) */
    private async roomNeeded(sends: ReadonlyArray<{ readonly to: Address; readonly wire: Wire }>): Promise<Need | undefined> {
      const per = new Map<string, { count: number; chars: number }>()
      for (const o of sends) {
        // (an element on a stream between this actor and another party, counted on that stream, ticket 111)
        const stream = streamOfSend(o)
        if (stream !== undefined) {
          await this.streamsNow()
          const p = per.get(stream) ?? { count: 0, chars: 0 }
          p.count++; p.chars += sizeOf((o.wire as { readonly value?: unknown }).value)
          per.set(stream, p)
          continue
        }
        if (o.to.kind !== "client" || isReceipt(o.to) || !reconnects(o.to.id) || o.wire.t !== "element") continue
        const p = per.get(o.to.id) ?? { count: 0, chars: 0 }
        p.count++; p.chars += sizeOf(o.wire.value)
        per.set(o.to.id, p)
      }
      const need: Array<{ readonly handle: string; readonly count: number; readonly chars: number }> = []
      for (const [handle, p] of per) if (!(await this.hasRoom(handle, p.count, p.chars))) need.push({ handle, ...p })
      return need.length > 0 ? need : undefined
    }
    /** Whether the caller of `handle` has room for `count` more elements of `chars` characters, or has been let go (it
     *  stopped its invocation, or its lease lapsed and the invocation was fenced, `checkLeases`), or none is kept for
     *  it. A caller cut off waits for room as one attached does, until it reconnects or its lease lapses. */
    // (a stream between this actor and another party, `streamKeyOf`: what its receiver holds of it unapplied)
    private async hasRoom(handle: string, count: number, chars: number): Promise<boolean> {
      if (isStreamKey(handle)) {
        const one = (this.streams ?? await this.serial(() => this.streamsNow())).get(handle)
        if (one === undefined) return true
        let held = 0
        for (const size of one.values()) held += size
        return handle.startsWith("~out/") ? hasRoom(one.size, held, count, chars) : hasInputRoom(one.size, held, count, chars)
      }
      const c = await this.readCount(handle)
      return c === undefined || c.off || hasRoom(c.held, c.chars, count, chars)
    }
    /** Turns waiting for room in memory (a request's, `roomFor`), woken as it may have come (`roomChanged`). */
    private roomWake: Array<() => void> = []
    /** Turns refused for want of room that this object tries again itself, by what they are (a kept trigger's or stop's
     *  key; `out`, its outbox's sends to itself; an unnumbered send to itself): what each needs, and how it is tried
     *  again. Each is tried again once all the room it needs has come (`roomCame`), never before: a try restores the
     *  actor and undoes the turn. In memory: an object evicted meanwhile tries each again once, from its alarm, as its
     *  first request or alarm after it loads finds such turns kept (`checkScan`, `alarmFor`). */
    private readonly roomWaits = new Map<string, { readonly need: Need; readonly retry: () => void }>()
    /** By stream between this actor and another party (`streamKeyOf`): the elements it sent on it that the receiver has
     *  not applied, by outbox number, with their sizes; read from storage (the outbox, `fin:`) the first time a turn
     *  needs it, under the lock, and kept in memory after. What went meanwhile (`streamGone`) is not counted. */
    private streams: Map<string, Map<number, number>> | undefined
    private readonly streamGone = { out: new Set<number>(), fin: new Set<number>() }
    /** `streams`, read from storage if not yet (under the lock). */
    private async streamsNow(): Promise<Map<string, Map<number, number>>> {
      if (this.streams !== undefined) return this.streams
      const m = new Map<string, Map<number, number>>()
      const add = (k: string, seq: number, size: number) => { let one = m.get(k); if (one === undefined) m.set(k, one = new Map()); one.set(seq, size) }
      for (const o of await this.storedSends()) {
        const k = streamOfSend(o)
        if (k !== undefined && !k.startsWith("~fin/") && !this.streamGone.out.has(o.seq)) add(k, o.seq, sizeOf((o.wire as { readonly value?: unknown }).value))
      }
      for (const [, f] of await this.state.storage.list<FnSent>({ prefix: "fin:" })) if (!this.streamGone.fin.has(f.seq)) add(streamKeyOf("fin", f.handle), f.seq, f.size)
      this.streamGone.out.clear(); this.streamGone.fin.clear()
      return this.streams = m
    }
    /** An element on stream `key` applied by its receiver (sent to an actor, which stored the turn applying it; taken by
     *  a function call's run): what it holds of this actor's stream went down, and turns waiting for room look again. */
    private streamApplied(key: string, seq: number): void {
      if (this.streams === undefined) { this.streamGone[key.startsWith("~fin/") ? "fin" : "out"].add(seq); return }
      const one = this.streams.get(key)
      if (one === undefined || !one.delete(seq)) return
      if (one.size === 0) this.streams.delete(key)
      this.roomChanged()
    }
    /** The function object's report that the run of call `handle` took element `seq` this actor sent it (`/fntook`). */
    private async fnTook(handle: string, seq: number): Promise<void> {
      await this.state.storage.delete(fnSentKey(handle, seq))
      this.streamApplied(streamKeyOf("fin", handle), seq)
    }
    /** A turn refused for room (`need`) to be tried again by `retry` once there is room. Looked at again at once: room
     *  that came between the refusal and now would wake nothing later. (A need not known, a refusal from another object,
     *  is tried again `ROOM_RETRY` on.) */
    private awaitRoom(key: string, need: Need | undefined, retry: () => void): void {
      if (need === undefined) { setTimeout(retry, ROOM_RETRY); return }
      this.roomWaits.set(key, { need, retry })
      void this.roomCame().catch((e) => { console.error(e) })
    }
    /** Each turn in `roomWaits` whose callers all have the room it needs now tried again (and no longer waiting). */
    private async roomCame(): Promise<void> {
      for (const [key, w] of [...this.roomWaits]) {
        let room = true
        for (const n of w.need) if (!(await this.hasRoom(n.handle, n.count, n.chars))) { room = false; break }
        if (room && this.roomWaits.get(key) === w) { this.roomWaits.delete(key); w.retry() }
      }
    }
    /** Whether a turn waits for room for the caller of `handle` (in memory, or refused and kept): a caller reconnecting is
     *  asked at once to acknowledge what it is given. */
    private waitsForRoom(handle: string): boolean {
      return this.awaitingRoom.has(handle) || [...this.roomWaits.values()].some((w) => w.need.some((n) => n.handle === handle))
    }
    /** The kept triggers and stops tried again, from the alarm, at once (its end sets it, during one). */
    private retryKeptSoon(): void {
      if (this.alarming) this.keptAgain = true
      else this.armAtMost(Date.now() + 1)
    }
    private keptAgain = false
    /** The outbox's sends held for room tried again, from the alarm, at once (as a failed send's retry is). */
    private retryOutboxSoon(): void {
      this.retryAt = Date.now()
      if (!this.alarming) this.armAtMost(this.retryAt + 1)
    }
    /** What is kept for callers changed (acknowledged, let go, an invocation ended): turns waiting for room look again. */
    private roomChanged(): void {
      const w = this.roomWake
      this.roomWake = []
      for (const f of w) f()
      if (this.roomWaits.size > 0) void this.roomCame().catch((e) => { console.error(e) })
    }
    /** What a turn without room asks of its callers: one attached is asked to acknowledge what it has had (it otherwise
     *  does every `ACK_EVERY` elements, and a turn waiting for room for fewer would wait for ever); one away is marked
     *  away from when it is first found so (`awayKey`, kept, so an eviction does not restart it). */
    private async prompt(need: Need): Promise<void> {
      for (const n of need) {
        // (a stream's receiver makes room as it applies what it holds: nothing to ask of it)
        if (isStreamKey(n.handle) || await this.hasRoom(n.handle, n.count, n.chars)) continue
        const w = this.waiters.get(n.handle)
        if (w !== undefined) w.ask?.()
        else await this.markAway(n.handle).catch((e) => { console.error(e) })
      }
    }
    /** Wait until every caller a turn needs room for has it (`hasRoom`): woken as acknowledgements come or a caller is let
     *  go, and looking again every 5 s besides. A caller attached is asked to acknowledge what it has had (it otherwise
     *  does every `ACK_EVERY` elements, and a turn waiting for room for fewer would wait for ever). A caller away is
     *  marked away from when it is first found so (`awayKey`, kept, so an eviction does not restart it), and let go, by
     *  the turn tried again, once it has been away `END_HOLD`, as the alarm's check lets a caller go. */
    private async roomFor(need: Need): Promise<void> {
      for (const n of need) this.awaitingRoom.set(n.handle, (this.awaitingRoom.get(n.handle) ?? 0) + 1)
      try {
        for (;;) {
          let room = true
          for (const n of need) if (!(await this.hasRoom(n.handle, n.count, n.chars))) room = false
          if (room) return
          await this.prompt(need)
          await new Promise<void>((resume) => { this.roomWake.push(resume); setTimeout(resume, 5_000) })
        }
      } finally {
        for (const n of need) { const k = (this.awaitingRoom.get(n.handle) ?? 1) - 1; if (k > 0) this.awaitingRoom.set(n.handle, k); else this.awaitingRoom.delete(n.handle) }
      }
    }
    /** By caller: how many turns wait for room for it (`roomFor`); a caller reconnecting is asked at once to acknowledge
     *  what it is given. */
    private readonly awaitingRoom = new Map<string, number>()
    /** The caller of invocation `handle` found away now, the first time (under the lock: one still counted, not let go,
     *  and still away), kept (`awayKey`). */
    private async markAway(handle: string): Promise<void> {
      if ((await this.awayStamp(handle)) !== undefined) return
      await this.serial(async () => {
        const c = await this.readCount(handle)
        if (c === undefined || c.off || this.waiters.has(handle) || (await this.awayStamp(handle)) !== undefined) return
        const now = Date.now()
        await this.state.storage.put(awayKey(handle), now)
        this.awayStamps.set(handle, now)
      })
    }
    /** Destinations (actor names) with a numbered send that failed, waiting for its retry: their later numbered sends
     *  wait in the outbox behind it, in every `sendAll`, until the retry sends the outbox in order. Not for order between
     *  messages, which Shem does not keep (decision 293), but for dedupe: a receiver drops a sender's wire numbered at or
     *  below the last it applied from that sender (one number per sender, bounded storage), so a later send that
     *  overtook the failed one would make its retry look applied, and it would be lost. (An element toward its caller
     *  with its index passes the mark, decision 462; every other wire is still lost so.) */
    private readonly held = new Set<string>()
    /** Send in order; each numbered send, once gone (or failed: logged), leaves storage. */
    private async sendAll(out: ReadonlyArray<{ readonly seq?: number | undefined; readonly to: Address; readonly wire: Wire }>): Promise<void> {
      // (a numbered send that fails, its receiver evicted while applying it, say, has not gone: it stays in the outbox,
      // with the numbered sends after it to that destination, which keep their order, and they are sent again from an
      // alarm, backing off; deleted, it was lost, adversarial pass 103. A receiver applies each once, so one that did
      // arrive is dropped. Held only within one `sendAll`, the next wire's sends to that destination went at once, and
      // the receiver, past their numbers, dropped the retried one as applied, adversarial pass 104.)
      for (const o of out) {
        // (this actor's function object is one destination: its call, elements and interruption keep their order)
        const dest = o.seq === undefined ? undefined : o.to.kind === "actor" ? `${o.to.actor}/${respelled(impls.get(o.to.actor)?.definition, o.to.key)}` : o.to.kind === "function" ? "shem.fn" : undefined
        if (dest !== undefined && this.held.has(dest)) continue
        try { await this.send(o.to, o.wire, o.seq) } catch (e) {
          // (a receiver without room for a caller's elements, `NoRoom`, is held and sent again as one that refused it;
          // a send to this object itself, which knows the room its turn needs, once that room has come, `awaitRoom`)
          if (!isNoRoom(e)) console.error(e)
          const own = e instanceof NoRoom ? e.need : undefined
          if (dest !== undefined) { this.held.add(dest); if (own !== undefined) this.awaitRoom("out", own, () => this.retryOutboxSoon()); else await this.retryLater() }
          // (an unnumbered send to an actor, the interruption answering an invocation whose turn this object's storage
          // refused, say, is kept in memory and sent again, backing off, while its receiver refuses it too: sent once,
          // a caller whose storage refused the answer waited for ever, adversarial pass 108)
          else if (own !== undefined) this.awaitRoom(`send:${++this.sendWaits}`, own, () => { this.flushing = this.flushing.then(() => this.sendAll([o])) })
          else if (o.to.kind === "actor" || o.to.kind === "function") { if (isNoRoom(e)) this.resendLater(o, 0, 1); else this.resendLater(o, 1) }
          continue
        }
        if (o.seq !== undefined) { try { await this.commit({}, [outKey(o.seq), ...partKeysOf(outKey(o.seq), o)]) } catch (e) { console.error(e) } }
        // (an element to an actor, applied there: its stream holds one fewer, ticket 111; one to a function call is
        // applied once its run takes it, `/fntook`)
        const stream = o.seq === undefined ? undefined : streamOfSend(o)
        if (stream !== undefined && !stream.startsWith("~fin/")) this.streamApplied(stream, o.seq!)
      }
      if (this.held.size === 0 && this.retryAt === undefined) this.retryDelay = 0
    }
    private flushing: Promise<void> = Promise.resolve()
    /** How many unnumbered sends to itself this object has held for room (their keys in `roomWaits`). */
    private sendWaits = 0
    /** An unnumbered send to an actor that failed, sent again after a while (in memory: up to 40 tries, about 3 min; a
     *  receiver without room for a caller's elements, `NoRoom`, counts no try: it has not failed, and has room later). */
    // (`waited`: how many times it found no room, which backs off as tries do)
    private resendLater(o: { readonly to: Address; readonly wire: Wire }, tries: number, waited = 0): void {
      if (tries > 40) { console.error(`a ${o.wire.t} to ${JSON.stringify(o.to)} was refused 40 times: dropped`); return }
      setTimeout(() => {
        this.flushing = this.flushing.then(async () => {
          try { await this.send(o.to, o.wire) } catch (e) {
            if (e instanceof NoRoom && e.need !== undefined) return this.awaitRoom(`send:${++this.sendWaits}`, e.need, () => { this.flushing = this.flushing.then(() => this.sendAll([o])) })
            if (isNoRoom(e)) return this.resendLater(o, tries, waited + 1)
            console.error(e); this.resendLater(o, tries + 1, waited)
          }
        })
      }, Math.min(5000, 50 * 2 ** Math.min(tries + waited, 7)))
    }
    /** This object's actor, once a wire has named it. */
    private named: string | undefined
    private async nextTimerSeq(): Promise<number> {
      const seq = ((await this.state.storage.get<number>("timerSeq")) ?? 0) + 1
      await this.state.storage.put("timerSeq", seq)
      return seq
    }
    // (its alarm at a whole millisecond, rounded up, as an alarm keeps it, and due then: a fractional time would never
    // be due when its alarm runs, and the alarm set again for it would not run again)
    // (`timer`: a call triggered at a time's id, kept with it, ticket 71)
    private async schedule(to: Address, wire: Wire, at: number, timer?: string): Promise<void> {
      const entries: Record<string, unknown> = {}
      storeWire(entries, timerKey(at, await this.nextTimerSeq()), { at, to, wire, ...(timer === undefined ? {} : { timer }) } satisfies Timer)
      await this.commit(entries)
      // (never at or before now: the alarm being handled may be at this very millisecond, and one set for it is
      // dropped as it completes, adversarial pass 79; a timer due by then fires at the next millisecond)
      const due = Math.max(Math.ceil(at), Date.now() + 1)
      const alarm = await this.state.storage.getAlarm()
      if (!this.alarming && (alarm === null || due < alarm)) await this.state.storage.setAlarm(due)
    }
    // (`seq`: a numbered send of this object's outbox, which its receiver applies once)
    // (`hold`: a function call's answer to an actor, whose run waits while the actor has no room for a caller's elements;
    // anything else is refused then, `NoRoom`, and held by its sender: this object's own wires, sent from its outbox or its
    // alarm, never wait for room, so nothing sent after them waits behind a turn that waits for a caller)
    private async send(to: Address, wire: Wire, seq?: number, hold = false): Promise<void> {
      switch (to.kind) {
        case "actor": {
          // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
          const name = `${to.actor}/${respelled(impls.get(to.actor)?.definition, to.key)}`
          // a wire to this actor itself is delivered here, after a macrotask: requests that came meanwhile take the
          // lock first (by fetch, an actor driving itself held its object, and no caller reached it, decision 246)
          const sent = seq !== undefined && this.named !== undefined ? { from: this.named, seq } : undefined
          if (name === this.named) { await new Promise((r) => setTimeout(r, 0)); return this.deliver(name, wire, sent, undefined, undefined, false) }
          await this.env.SHEM.get(this.env.SHEM.idFromName(name)).fetch("https://shem/deliver", { method: "POST", body: JSON.stringify({ name, wire, ...(sent ?? {}), ...(hold ? { hold: true } : {}) }) })
          return
        }
        case "client": {
          // (an answer to a submitted invocation that no snapshot carried, the interruption answering one whose actor's
          // turn was refused, say: kept in its record now)
          if (isReceipt(to)) {
            await this.serial(async () => {
              const entries: Record<string, unknown> = {}
              const heard = await this.receiptWrites([{ to, wire }], entries)
              if (Object.keys(entries).length > 0) await this.commit(entries)
              this.tell(heard)
            })
            return
          }
          // (a caller over a request is given its lines in their indices' order (decision 462): an element ahead of a gap
          // waits for it, and the end until every element its `count` counts is given; nothing after the end. Those
          // this object gave before it last started are not waited for: a caller reconnecting is given them from what is
          // kept, `replayKey`. One below what was given, a run's again, is passed on: its caller skips it by its number,
          // `n`, the response's own framing, which is its index. An element without its index is a defect, not given;
          // an end without a count, one the receiving side makes, is given at once)
          if (wire.t === "element" && wire.i === undefined) { console.error(`${this.named ?? "an object"}: an element toward its caller ${to.id} without its index in its stream (decision 462): not given`); return }
          const lines = this.lines.get(to.id)
          if (lines !== undefined && wire.t === "element" && wire.i! > lines.got.next) {
            const got = arrive(lines.got, wire.i!, wire)
            if (got !== undefined) lines.got = got.state
            return
          }
          if (lines !== undefined && wire.t === "end" && wire.count !== undefined && !heardAll(lines.got, wire.count)) { lines.held ??= wire; return }
          if (wire.t === "end") this.lines.delete(to.id)
          if (wire.t !== "element" || lines === undefined || wire.i! < lines.got.next) return this.toClient(to.id, wire)
          const got = arrive(lines.got, wire.i!, wire)!
          lines.got = got.state
          for (const x of got.ready) this.toClient(to.id, x)
          const held = lines.held as Extract<Wire, { t: "end" }> | undefined
          if (held !== undefined && heardAll(lines.got, held.count ?? 0)) { this.lines.delete(to.id); this.toClient(to.id, held) }
          return
        }
        case "function": {
          // a call, an element for it, its interruption: to this actor's function object, which runs the call outside
          // this object (a long call outlives it, ticket 9) and answers by fetch; `seq` numbers an element there
          if (this.named === undefined) return
          const fn = await fnObjectName(this.named)
          const r = await this.env.SHEM.get(this.env.SHEM.idFromName(fn)).fetch("https://shem/fn", { method: "POST", body: JSON.stringify({ wire, ...(seq !== undefined ? { seq } : {}) }) })
          if (!r.ok) throw new Error(`${fn} refused a ${wire.t}: ${r.status}`)
          return
        }
        case "void": return
      }
    }
    /** By the handle of a call or invocation a caller waits on over a request (`ext-...`, `hf-...`, `xc-...`): the lines
     *  given it, by their elements' indices (`i`), from where this object began giving them (`linesFrom`), those ahead
     *  of a gap waiting for it, and its end, held until every element its `count` counts is given (decision 462). In
     *  memory: one evicted gives its caller what is kept, as it reconnects. */
    private readonly lines = new Map<string, { got: InOrder<Wire>; held?: Wire }>()
    /** The lines of `handle` numbered from `n` on, by this object (`reset`: a function call's run, numbered from its
     *  start; else only if not yet begun). */
    private linesFrom(handle: string, n: number, reset = false): void {
      if (reset || !this.lines.has(handle)) this.lines.set(handle, { got: { next: n } })
    }
    /** An element or the end given the caller of `handle` over a request, in order (`send`). */
    private toClient(handle: string, wire: Wire): void {
      const w = this.waiters.get(handle)
      if (w && wire.t === "element") w.element(wire.value, (wire as { readonly n?: number }).n)
      if (w && wire.t === "end") { this.waiters.delete(handle); w.end(wire) }
      // (an end with no one waiting, its request cut off mid-call: held in memory until it is kept in storage, for
      // the caller reconnecting; an element with no one waiting is not: its number tells the caller it missed it)
      if (!w && wire.t === "end") {
        // (with the elements of the run it ends its caller has not acknowledged, until they are kept with it)
        const r = this.runs.get(handle)
        const held = { wire, run: r?.id, ...(r !== undefined && !r.replay.off ? { replay: r.replay.items.map((value, i) => ({ n: r.replay.from + i, value })) } : {}) }
        this.unclaimed.set(handle, held)
        // (a function call's until its call is forgotten, which keeps it; an actor's snapshot kept it already)
        if (r === undefined) setTimeout(() => { if (this.unclaimed.get(handle) === held) this.unclaimed.delete(handle) }, 60_000)
      }
    }
    // ------------------------------------------------------------------ a function object: an actor's function calls
    /** The calls this function object runs in its memory, by handle (lost with it when it is evicted; each is kept in
     *  storage until its end is delivered, and run again from the alarm). `seen`: the numbers of the elements fed. */
    // (`id`: this run's, fresh each time the call runs; `replay`: the elements this run has answered its caller over a
    // request and the caller has not yet acknowledged, which a caller attaching mid-run is given first, so it hears
    // exactly this run's)
    private readonly runs = new Map<string, Run>()
    /** By call, its caller's numbered elements this object holds and its run has not taken: each resolved once the run
     *  takes it, or once it is dropped or the call is forgotten (ticket 111: what a callee holds of its caller's input,
     *  `bounds.ts`). In memory: an eviction loses them with the request waiting on each, whose caller counts it gone. */
    private readonly takes = new Map<string, Map<number, { readonly done: Promise<void>; readonly resolve: (took?: boolean) => void }>>()
    /** The wait for the run of call `handle` to take its caller's element `seq`. */
    private takeOf(handle: string, seq: number): { readonly done: Promise<void>; readonly resolve: (took?: boolean) => void } {
      let byCall = this.takes.get(handle)
      if (byCall === undefined) this.takes.set(handle, byCall = new Map())
      let t: { readonly done: Promise<void>; readonly resolve: (took?: boolean) => void } | undefined = byCall.get(seq)
      if (t === undefined) {
        let resolve!: () => void
        const done = new Promise<void>((r) => { resolve = r })
        t = { done, resolve: (took = true) => {
          if (byCall!.get(seq) !== t) return
          byCall!.delete(seq); if (byCall!.size === 0 && this.takes.get(handle) === byCall) this.takes.delete(handle); resolve()
          // (its run took an element an actor sent: that actor is told, so it counts it applied)
          const to = took ? this.runs.get(handle)?.replyTo : undefined
          if (to?.kind === "actor") void this.reportTook(to, handle, seq)
        } }
        byCall.set(seq, t)
      }
      return t
    }
    /** Call `handle` is forgotten, or its run ended: every element of its caller waiting to be taken is let go. */
    private tookAll(handle: string): void {
      const byCall = this.takes.get(handle)
      if (byCall === undefined) return
      this.takes.delete(handle)
      for (const t of byCall.values()) t.resolve(false)
    }
    /** Tell the actor calling `handle` its run took element `seq` (`/fntook`): sent again, backing off from 50 ms to 5 s,
     *  until it is heard or the call is no longer kept here (ended: the actor no longer counts its input once it hears
     *  the end). A report lost with this object, evicted, is made again as the call's next run takes the element. */
    private async reportTook(to: Extract<Address, { kind: "actor" }>, handle: string, seq: number): Promise<void> {
      const name = `${to.actor}/${respelled(impls.get(to.actor)?.definition, to.key)}`
      for (let tries = 0; ; tries++) {
        try {
          const r = await this.env.SHEM.get(this.env.SHEM.idFromName(name)).fetch("https://shem/fntook", { method: "POST", body: JSON.stringify({ name, handle, seq }) })
          void r.body?.cancel()
          if (r.ok) return
        } catch (e) { console.error(e) }
        if ((await this.state.storage.get(fnCallKey(handle))) === undefined) return
        await new Promise((r) => setTimeout(r, Math.min(5000, 50 * 2 ** Math.min(tries, 7))))
      }
    }
    /** Elements answered so far, by the handle of an invocation a caller waits on over a request (`elementCountKey`). */
    private readonly elementCounts = new Map<string, Count>()
    /** How many times in a row a call's run was stopped because a provider operation of its implementation lost its
     *  object mid-answer (the pause before it runs again grows with it). */
    private readonly lostTries = new Map<string, number>()
    /** Calls their callers stopped whose run, interrupted, has not ended yet (an uninterruptible part of it still
     *  running, a write say): held, neither forgotten nor run again, until it has (ticket 147, decision 1036). */
    private readonly ending = new Set<string>()
    /** A wire from the actor whose calls this object runs (one at a time, in the order sent: it holds behind a failed one). */
    private async fnReceive(wire: Wire, seq?: number): Promise<void> { await this.fnReceiveTaking(wire, seq) }
    /** `fnReceive`, answered, for a numbered element, with the wait for the run to take it (`takes`; in an object, so
     *  the answer is not that wait itself, which an async function's result would adopt). */
    private async fnReceiveTaking(wire: Wire, seq?: number): Promise<{ readonly taken: Promise<void> | undefined }> {
      let taken: Promise<void> | undefined
      await this.serial(async () => {
        if (wire.t === "call") {
          // (one its caller stopped, whose forgetting is still to be stored, is not run again)
          if (await this.isStopped(wire.handle)) return
          // kept before it runs, with a watchdog alarm (stored first: an eviction loses the call's run with this
          // object's memory, and the alarm runs it again, adversarial pass 103); a call it already holds is not stored
          // twice, and runs again only if it no longer runs (its caller, restored, asking again after an eviction here)
          const k = fnCallKey(wire.handle)
          if ((await this.state.storage.get(k)) === undefined) {
            // (an alarm the storage refuses is tried again from memory, backing off, as the outbox's is)
            const due = Date.now() + WATCHDOG
            if (!this.alarming) await this.alarmAtMost(due).catch(() => { this.armAtMost(due) })
            const entries: Record<string, unknown> = {}
            storeWire(entries, k, { wire })
            const leased = this.leasing.get(wire.handle)
            if (leased !== undefined) entries[leaseKey(wire.handle)] = leased
            await this.commit(entries)
          }
          if (!this.runs.has(wire.handle)) await this.fnStart(wire.handle)
          return
        }
        if (wire.t === "element") {
          // (for a call it no longer holds, ended, it is dropped: nothing would read it)
          if ((await this.state.storage.get(fnCallKey(wire.handle))) === undefined) return
          const run = this.runs.get(wire.handle)
          if (seq === undefined) { run?.feed.offer(wire.value); return }
          // (sent again: held once, taken when the first is; a run holds what it has seen, the storage what it keeps)
          if (run?.seen.has(seq)) { taken = this.takes.get(wire.handle)?.get(seq)?.done; return }
          const k = fnElKey(wire.handle, seq)
          if ((await this.state.storage.get(k)) !== undefined) { taken = this.takes.get(wire.handle)?.get(seq)?.done; return }
          const entries: Record<string, unknown> = {}
          storeWire(entries, k, { wire })
          await this.commit(entries)
          const t = this.takeOf(wire.handle, seq)
          taken = t.done
          if (run) { run.seen.add(seq); run.feed.offer(wire.value, () => t.resolve()) } else await this.fnStart(wire.handle)
          return
        }
        if (wire.t === "end") {
          // (its stop sent again while its run ends: in hand already, ticket 147)
          if (this.ending.has(wire.handle)) return
          // (a call one per key, decision 1042: one attached to another's run leaves it; a run's own caller gone, the run
          // goes on while a call is attached to it, else it is stopped and nothing of it is recorded, so its key runs
          // again, as on memory)
          const kr = this.keyRunOf(wire.handle)
          // (its caller gone is told once: a caller going away sends its end twice, the request's abort and the Worker's
          // stop, and its lease, unrenewed, fences it every `CALLER_LEASE`; a run going on for the calls attached to it
          // ignores the repeats, and its caller's lease and away mark go, so it is not fenced again)
          if (kr !== undefined && kr.owner === wire.handle && kr.firstGone) return
          if (kr !== undefined && kr.owner === wire.handle) fnTesting()?.fnKeyed?.(wire.handle, "gone")
          if (kr !== undefined && kr.owner === wire.handle && kr.attached.size > 0) {
            kr.firstGone = true
            this.leasing.delete(wire.handle)
            // (a write refused leaves them: fenced again, its end then ignored)
            try { await this.commit({}, [leaseKey(wire.handle), awayKey(wire.handle)]); this.awayStamps.set(wire.handle, null) } catch (e) { console.error(e) }
            return
          }
          if (kr !== undefined && kr.owner === wire.handle) { this.keyRuns.delete(this.keyRunKey(kr)); fnTesting()?.fnKeyed?.(wire.handle, "left") }
          if (kr !== undefined && kr.owner !== wire.handle) {
            kr.attached.delete(wire.handle)
            if (kr.firstGone && kr.attached.size === 0) {
              const owner = this.runs.get(kr.owner)
              this.keyRuns.delete(this.keyRunKey(kr))
              fnTesting()?.fnKeyed?.(kr.owner, "left")
              // (stopped as a call its caller cut is, and forgotten only once its run has ended, decision 1036; a stop
              // the storage refuses, or a forgetting, leaves the call kept: run again from the alarm, as any call cut
              // off, its own caller gone)
              let held = false
              if (owner?.fiber) held = await this.stopRunning(kr.owner, owner.fiber, owner.name).then(() => true, (e) => { console.error(e); return false })
              if (!held) {
                this.runs.delete(kr.owner)
                if (owner?.fiber) Effect.runFork(Fiber.interrupt(owner.fiber))
                await this.fnForget(kr.owner).catch((e) => { console.error(e) })
              }
            }
          }
          // its caller interrupts it: it stops, and is forgotten once its run has ended (ticket 147, decision 1036)
          const run = this.runs.get(wire.handle)
          if (run?.fiber) { await this.stopRunning(wire.handle, run.fiber, run.name); return }
          this.runs.delete(wire.handle)
          this.lostTries.delete(wire.handle)
          if (run?.fiber) Effect.runFork(Fiber.interrupt(run.fiber))
          // (stopped at once in memory, so nothing here runs it again; a forgetting the storage refuses is kept to do,
          // `cstop:`, so no run of it begins after an eviction either: done as it would next run, from the alarm, soon.
          // Only a stop that cannot be kept either is refused to its sender, which sends it again until it is taken)
          this.stopped.add(wire.handle)
          try { await this.fnForget(wire.handle) } catch (e) {
            try { await this.state.storage.put(stopKey(wire.handle), 1) } catch { throw e }
            console.error(`forgetting a call its caller stopped was refused; kept to do: ${e instanceof Error ? e.message : String(e)}`)
            if (!this.alarming) this.armAtMost(Date.now() + TRIGGER_RETRY)
            return
          }
          this.stopped.delete(wire.handle)
        }
      })
      return { taken: taken as Promise<void> | undefined }
    }
    /** Stop call `handle`'s running `fiber`, its caller gone: its stop kept first, `cstop:`, so no run of it begins
     *  after an eviction (a stop the storage refuses is refused to the caller, which sends it again); its answers stop
     *  now, the run is no longer current; and it is forgotten only once the interrupted run has ended, so an
     *  uninterruptible part of it, a write, never runs on after the call is gone. Before, it was forgotten at once, as
     *  the in-process system forgot its port: ticket 147, decision 1036. */
    private async stopRunning(handle: string, fiber: Fiber.Fiber<void>, name: string): Promise<void> {
      await this.state.storage.put(stopKey(handle), 1)
      this.runs.delete(handle)
      this.lostTries.delete(handle)
      this.stopped.add(handle)
      this.ending.add(handle)
      const forget = () => this.serial(async () => {
        this.ending.delete(handle)
        try { await this.fnForget(handle); this.stopped.delete(handle) } catch (e) {
          console.error(`forgetting a call its caller stopped, once its run ended, was refused; kept to do: ${e instanceof Error ? e.message : String(e)}`)
          if (!this.alarming) this.armAtMost(Date.now() + TRIGGER_RETRY)
        }
      }).catch((e) => { console.error(e) })
      Effect.runFork(Effect.ensuring(stopReported(fiber, name, handle), Effect.promise(forget)))
    }
    /** Calls their callers stopped whose forgetting is still to be stored (in memory; `cstop:`, in storage). */
    private readonly stopped = new Set<string>()
    /** Whether call `handle`'s caller stopped it, and it is still to be forgotten. */
    private async isStopped(handle: string): Promise<boolean> {
      return this.stopped.has(handle) || (await this.state.storage.get(stopKey(handle))) !== undefined
    }
    /** Run a call this object keeps (under the lock): fed the elements kept for it, in the order sent, then what comes.
     *  One its caller stopped is forgotten instead (`cstop:`). */
    private async fnStart(handle: string): Promise<void> {
      // (its caller stopped it and its run is still ending: forgotten once it has, ticket 147)
      if (this.ending.has(handle)) return
      if (await this.isStopped(handle)) { await this.fnForget(handle); this.stopped.delete(handle); return }
      const stored = await this.state.storage.get<StoredWire<{ readonly wire: Wire }>>(fnCallKey(handle))
      if (stored === undefined) return
      const { wire } = await this.withWire<{ readonly wire: Wire }>(fnCallKey(handle), stored)
      if (wire.t !== "call") return
      // (its end heard by its caller, ticket 507: not run again, but forgotten, that end kept for a caller that
      // reconnects; a forgetting refused leaves it kept, looked at again from the alarm or as it is next asked for)
      const heard = await this.state.storage.get<StoredWire<{ readonly wire: Wire; readonly run: string }>>(heardKey(handle))
      if (heard !== undefined) {
        const h = await this.withWire<{ readonly wire: Wire; readonly run: string }>(heardKey(handle), heard)
        await this.fnForget(handle, { end: { wire: h.wire, run: h.run }, writes: [], written: 0, cleared: false, tries: 0, taken: false })
        return
      }
      // (its number, after the call's last run, stored before it begins: a run whose number could not be kept does not run,
      // and its call is run again as one cut off is, from the alarm or as it is next asked for)
      const run = ((await this.state.storage.get<number>(fnRunKey(handle))) ?? 0) + 1
      await this.state.storage.put(fnRunKey(handle), run)
      const entry: Run = { feed: callInput(), seen: new Set(), id: Idempotency.fresh(), run, replay: { next: 0, from: 0, items: [], sizes: [], chars: 0, off: false, wake: [] }, replyTo: wire.replyTo, name: wire.name }
      for (const [k, v] of await this.state.storage.list<StoredWire<{ readonly wire: Wire }>>({ prefix: fnElPrefix(handle) })) {
        const el = (await this.withWire<{ readonly wire: Wire }>(k, v)).wire
        if (el.t !== "element") continue
        const seq = Number(k.slice(fnElPrefix(handle).length))
        entry.seen.add(seq)
        const t = this.takeOf(handle, seq)
        entry.feed.offer(el.value, () => t.resolve())
      }
      this.runs.set(handle, entry)
      void this.fnLaunch(wire, entry)
    }
    private async fnLaunch(wire: Extract<Wire, { t: "call" }>, entry: Run): Promise<void> {
      // (a name implemented from another definition than these actors request is not hosted: as `host` refuses it)
      // (a functions Layer that fails to build serves nothing: the call is answered, and the next one builds again)
      const ctx = await this.functionContext().catch((e) => { console.error("the functions Layer failed to build:", e); this.context = undefined; return undefined })
      // (a call triggered at a time by Effect code here runs through the implementation its caller saw, an intercepted
      // one too, while this object lives; after an eviction or a restart, through the one built here under its name)
      const triggered = wire.handle.startsWith("ft-")
      const svc: Option.Option<FunctionService> = ctx === undefined ? Option.none()
        : triggered ? Option.fromNullishOr(this.triggeredWith.get(wire.handle) ?? this.implementations.get(wire.name) ?? Option.getOrUndefined(Context.getOption(ctx, fnKey(wire.name))))
        : refusedNames.has(wire.name) ? Option.none() : Context.getOption(ctx, fnKey(wire.name))
      if (this.runs.get(wire.handle) !== entry) return   // interrupted before it started
      if (triggered && Option.isNone(svc)) {
        // (with no implementation here, a triggered call waits for one, still kept, as on memory and SQLite: the
        // watchdog alarm looks again)
        console.error(`function ${wire.name} has no implementation here: its triggered call is held until it has`)
        this.runs.delete(wire.handle)
        return
      }
      const current = () => this.runs.get(wire.handle) === entry
      /** A call one per key's run under way (decision 1042), once claimed; `null`: it does not run here (attached to the
       *  run of its key under way, or answered from its function's table). */
      let kr: KeyRun | null | undefined
      // (a provider operation of the implementation's whose object was lost mid-answer: this run stops, answering
      // nothing, and the call runs again from what is kept, with its key, after a pause that grows while it recurs,
      // ticket 17; the calls attached to it, one per key, run again with it, each claiming its key again)
      // (run again only once this run has ended, its uninterruptible part included: until then the call is \`ending\`,
      // so neither the alarm nor a caller asking for it starts another, and the wait is said at each mid-call bound,
      // ticket 425. Before, the next run began after its pause whether or not this one had ended.)
      const lost = () => {
        if (!current()) return
        this.runs.delete(wire.handle)
        const attached = kr ? [...kr.attached] : []
        for (const a of attached) this.runs.delete(a)
        if (kr) kr.attached.clear()
        const tries = (this.lostTries.get(wire.handle) ?? 0) + 1
        this.lostTries.set(wire.handle, tries)
        const again = () => { setTimeout(() => { void this.serial(async () => { for (const h of [wire.handle, ...attached]) if (!this.runs.has(h)) await this.fnStart(h) }).catch((e) => console.error(e)) }, Math.min(5000, 50 * 2 ** Math.min(tries, 7))) }
        const f = entry.fiber
        if (f === undefined) { again(); return }
        this.ending.add(wire.handle)
        Effect.runFork(Effect.ensuring(stopReported(f, wire.name, wire.handle), Effect.sync(() => { this.ending.delete(wire.handle); again() })))
      }
      entry.answer = this.answerer(wire, entry, current)
      // (a call one per key, decision 1042: its key claimed in its function's table first, here, where every call of its
      // shard runs)
      kr = wire.scope === undefined ? undefined : await this.fnClaim(wire, entry, Option.getOrUndefined(svc))
      if (kr === null) return
      const keyRun = kr
      let ended: Wire | undefined
      const answer = async (w: Wire): Promise<void> => {
        if (keyRun === undefined) { const sent = await entry.answer!(w); if (sent.t === "end") ended = sent; return }
        // (an element of a call one per key: heard by the calls attached to it too, and kept for one attaching later)
        if (w.t === "element") { keyRun.soFar.push(w); for (const a of keyRun.attached) this.toAttached(a, w) }
        if (w.t === "end") {
          // (its end recorded in its function's table before it goes to anyone, so a duplicate after an eviction between
          // the two hears the kept end, once; a record the storage refused is withheld, its callers hearing
          // `Unconfirmed` (a later call with its key may run it again), as on memory)
          const ok = await this.fnRecord(entry, keyRun, w)
          const held = fnTesting()?.fnRecorded?.(wire.handle)
          if (held !== undefined) await held
          const end: Wire = ok ? w : { ...w, exit: unconfirmedExit("function", wire.name, FN_END_REFUSED), count: 0 }
          for (const a of keyRun.attached) this.toAttached(a, end, true)
          if (!keyRun.firstGone) ended = await entry.answer!(end)
          return
        }
        // (its own caller gone, the run going on for the calls attached to it)
        if (!keyRun.firstGone) await entry.answer!(w)
      }
      // (a kept run, from Effect code, scope "": with its host's services, never a caller's, decision 1063: its build
      // context and a client of every function this object built, \`implementations\`; an object hosts no actor, so a
      // function reaches one through its own Layer, \`ShemProvider.remote\`. Before, its build context only: its own and
      // its siblings' clients were not found, CF-FT14)
      const run = Option.isSome(svc) && wire.scope === "" ? keptRun(svc.value, this.implementations.values()) : Option.getOrUndefined(svc)
      entry.fiber = Effect.runFork(Effect.flatMap(
        Effect.exit(Effect.provideService(executeCall(run, wire, (w) => Effect.promise(() => answer(w)), (m) => { console.error(m) }, entry.feed), CurrentRun, { lost })),
        // its end delivered: forgotten (not when its answer could not be delivered: kept, it runs again from the alarm)
        (exit) => Effect.promise(async () => {
          if (!current()) return
          this.lostTries.delete(wire.handle)
          if (exit._tag !== "Success") { this.runs.delete(wire.handle); return }
          await this.fnEnded(wire.handle, entry, ended)
        })))
    }
    /** How a call's answers reach its caller (`fnAnswer`): one over a request is given each element numbered from its
     *  run's start, held for it to reconnect, the run waiting for room first, and the end with their count; an actor,
     *  each stamped with the run it is of (`fnRunKey`; one answered from its function's table, with the run that
     *  produced it). Answered with the wire as sent. Another call's answers, heard by this call attached to its run
     *  (decision 1042), go under this call's handle. */
    private answerer(wire: Extract<Wire, { t: "call" }>, entry: Run, current: () => boolean): (w: Wire) => Promise<Wire> {
      // (to a caller waiting over a request: each element numbered from this run's start and kept for a caller attaching
      // mid-run; its end, with their count, kept as the call is forgotten, for one cut off)
      const overRequest = wire.replyTo.kind === "client" && !isReceipt(wire.replyTo)
      // (its lines numbered from this run's start, decision 462)
      if (overRequest) this.linesFrom(wire.handle, 0, true)
      return async (w) => {
        if ((w.t === "element" || w.t === "end") && w.handle !== wire.handle) w = { ...w, handle: wire.handle }
        // (a run holding all it may for a caller that has not acknowledged them waits for room first)
        if (overRequest && w.t === "element") {
          const size = sizeOf(w.value)
          await this.roomIn(wire.handle, entry.replay, size, current)
          if (current()) { const n = entry.replay.next++; held(entry.replay, w.value, size); w = { ...w, n } as Wire }
        }
        if (overRequest && w.t === "end") { w = { ...w, n: entry.replay.next } as Wire; await this.fnHeard(wire.handle, w, entry, current) }
        // (to an actor: the run it is of, so the actor hears one run, \`fnRunKey\`)
        if (wire.replyTo.kind === "actor" && (w.t === "element" || w.t === "end")) w = { ...w, run: (w as { readonly run?: number }).run ?? entry.run } as Wire
        await this.fnAnswer(wire.replyTo, w, current)
        return w
      }
    }
    /** The end `w` of a call over a request stored (`heardKey`) before it goes to its caller, tried again while the
     *  storage refuses it (as its send is, `fnAnswer`: up to 40 tries, then the run gives up, and the alarm runs it
     *  again, its end not heard). */
    private async fnHeard(handle: string, w: Wire, entry: Run, current: () => boolean): Promise<void> {
      for (let tries = 0; ; tries++) {
        if (!current()) return
        try { const entries: Record<string, unknown> = {}; storeWire(entries, heardKey(handle), { wire: w, run: entry.id }); await this.commit(entries); return } catch (e) {
          if (tries >= 40) throw e
          console.error(`storing the end of ${handle} before its caller hears it was refused; tried again: ${e instanceof Error ? e.message : String(e)}`)
          await new Promise((r) => setTimeout(r, Math.min(5000, 50 * 2 ** Math.min(tries, 7))))
        }
      }
    }
    /** A run's end delivered (`ended`, as sent; none to a caller gone): its call forgotten, the end its caller over a
     *  request waits on kept with it. */
    private async fnEnded(handle: string, entry: Run, ended: Wire | undefined): Promise<void> {
      const overRequest = entry.replyTo.kind === "client" && !isReceipt(entry.replyTo)
      // (the run stays listed, ended, until its call is forgotten: tried again while the storage refuses it, it is
      // never run again for that, nor from the alarm, after its caller had its end; and a caller reconnecting
      // meanwhile is given that end, held in memory until it is kept)
      const end = overRequest && ended !== undefined ? { wire: ended, run: entry.id } : undefined
      if (end !== undefined && !this.unclaimed.has(handle))
        this.unclaimed.set(handle, { ...end, ...(entry.replay.off ? {} : { replay: entry.replay.items.map((value, i) => ({ n: entry.replay.from + i, value })) }) })
      entry.ended = { ...(end !== undefined ? { end } : {}), writes: end === undefined || entry.replay.off ? [] : this.keptWrites(handle, entry.replay), written: 0, cleared: false, tries: 0, taken: false }
      await this.forgetRun(handle, entry)
    }
    /** Calls one per key whose runs are under way here, by their key in their function's table (decision 1042). */
    private readonly keyRuns = new Map<string, KeyRun>()
    /** The run of a key under way here that call `handle` is the owner of, or attached to. */
    private keyRunOf(handle: string): KeyRun | undefined {
      for (const r of this.keyRuns.values()) if (r.owner === handle || r.attached.has(handle)) return r
      return undefined
    }
    /** The key in its function's table of a run under way here. */
    private keyRunKey(kr: KeyRun): string {
      for (const [rk, r] of this.keyRuns) if (r === kr) return rk
      return ""
    }
    /** An answer given call `a` (its own, or of the run it is attached to), in order after those given it before; `last`,
     *  its end: then the call is over (`fnEnded`). One that cannot be delivered leaves the call kept, run again from the
     *  alarm, as any call's. */
    private toAttached(a: string, w: Wire, last = false): void {
      const e = this.runs.get(a)
      if (e?.answer === undefined) return
      const answer = e.answer
      e.chain = (e.chain ?? Promise.resolve()).then(async () => {
        if (this.runs.get(a) !== e) return
        const sent = await answer(w)
        if (last && this.runs.get(a) === e) await this.fnEnded(a, e, sent)
      }).catch((err) => { console.error(err); if (this.runs.get(a) === e) this.runs.delete(a) })
    }
    /** One shard of a function's table as stored (none: empty), with how many parts it is stored in. */
    private async fnTable(shard: string): Promise<FnTableState & { readonly parts: number }> {
      const key = fnTableKey(shard)
      const stored = await this.state.storage.get<StoredWire<WithWire>>(key)
      if (stored === undefined) return { table: emptyTable, running: {}, parts: 0 }
      const s = await this.withWire(key, stored) as unknown as FnTableState
      return { table: s.table, running: s.running, parts: "parts" in stored ? stored.parts : 0 }
    }
    /** A shard of a function's table written, in one write (its parts beyond the new count deleted with it). */
    private async fnTableSave(shard: string, s: FnTableState, was: { readonly parts: number }): Promise<void> {
      const key = fnTableKey(shard)
      const entries: Record<string, unknown> = {}
      const value = { table: s.table, running: s.running }
      const parts = partsOf(value)
      if (parts === undefined) entries[key] = { text: JSON.stringify(value) }
      else { entries[key] = { parts: parts.length }; parts.forEach((part, i) => { entries[partKey(key, i)] = part }) }
      const n = parts?.length ?? 0
      await this.commit(entries, Array.from({ length: Math.max(0, was.parts - n) }, (_, i) => partKey(key, n + i)))
    }
    /**
     * A call one per key claims its key in its function's table (decision 1042; `scope` its caller's: the calling actor's
     * id, or "" for a key its caller gave), under the lock: a key running here at another call attaches it to that run
     * (begun again first, where an eviction lost it), so it hears what the run answered so far, then the rest; a key the
     * table holds answers it from there, its kept elements and end, or `Unconfirmed`; a new key is marked running at it,
     * and, its function unsafe to repeat, its start recorded, in one write before it runs (a write refused: it does not
     * run, `StoreRefused`). Its own mark, found again after its run was cut off (an eviction), runs it again, or, unsafe
     * to repeat, answers `Unconfirmed`. Answered with its run to go, or `null` where it does not run.
     */
    private fnClaim(wire: Extract<Wire, { t: "call" }>, entry: Run, svc: FunctionService | undefined): Promise<KeyRun | null> {
      const scope = wire.scope ?? ""
      const unsafe = unsafeToRepeat(svc?.definition as never)
      const k: Keyed = { shard: fnShardOf(wire.name, scope), rk: keptKey(wire.name, wire.key, scope), at: wire.sent ?? Date.now(), ...(wire.sent !== undefined ? { sent: wire.sent } : {}), unsafe }
      const handle = wire.handle
      const told = (how: string) => { fnTesting()?.fnKeyed?.(handle, how) }
      const fresh = (owner: string): KeyRun => ({ owner, attached: new Set(), soFar: [], firstGone: false })
      return this.serial(async (): Promise<KeyRun | null> => {
        if (this.runs.get(handle) !== entry) return null
        entry.keyed = k
        let s: FnTableState & { readonly parts: number }
        try { s = await this.fnTable(k.shard) } catch (e) {
          console.error(`reading the table of calls by key of ${wire.name} was refused: ${e instanceof Error ? e.message : String(e)}`)
          this.fromTable(wire, { tag: "refused" }, unsafe); told("refused"); return null
        }
        let running = s.running
        const mark = running[k.rk]
        if (mark === handle) {
          // (its own key claimed again, its run cut off: one unsafe to repeat, its start recorded, does not run again,
          // and its key is no longer running; one safe to repeat runs again, numbered past the run cut off)
          const found = lookup(s.table, k.rk, Number.POSITIVE_INFINITY)
          const kr = this.keyRuns.get(k.rk)
          if (found.tag === "unconfirmed" && found.why === "started") {
            this.keyRuns.delete(k.rk)
            await this.fnTableSave(k.shard, { table: s.table, running: without(running, k.rk) }, s).catch((e) => { console.error(e) })
            this.fromTable(wire, found, unsafe, kr?.owner === handle ? kr.attached : undefined); told("unconfirmed"); return null
          }
          const run = kr?.owner === handle ? kr : fresh(handle)
          run.soFar = []
          this.keyRuns.set(k.rk, run); told("new"); return run
        }
        if (mark !== undefined) {
          // (running at another call here, whose run answers this one too; one whose call is no longer kept is over, and so
          // is one that claimed its key here and is no longer running it: its end's record refused, its call being
          // forgotten)
          const kr = this.keyRuns.get(k.rk)
          if (kr?.owner === mark || (this.runs.get(mark)?.keyed === undefined && (await this.state.storage.get(fnCallKey(mark))) !== undefined && !(await this.isStopped(mark)))) {
            const run = kr?.owner === mark ? kr : fresh(mark)
            this.keyRuns.set(k.rk, run)
            run.attached.add(handle)
            for (const w of run.soFar) this.toAttached(handle, w)
            // (its run not under way, this object evicted since: begun again now, this call attached to it)
            if (!this.runs.has(mark)) await this.fnStart(mark)
            told("attached"); return null
          }
          running = without(running, k.rk)
        }
        // (a call with no first send of its caller's, an outside caller's, is never refused by the watermark)
        const found = lookup(s.table, k.rk, k.sent ?? Number.POSITIVE_INFINITY)
        if (found.tag !== "new") {
          if (running !== s.running) await this.fnTableSave(k.shard, { table: s.table, running }, s).catch((e) => { console.error(e) })
          this.fromTable(wire, found, unsafe); told(found.tag); return null
        }
        // (claimed: running here, and, unsafe to repeat, its start recorded, in one write before it runs)
        const table = unsafe ? record(s.table, tableBounds, k.rk, k.at, { tag: "started", run: entry.run }) : s.table
        try { await this.fnTableSave(k.shard, { table, running: { ...running, [k.rk]: handle } }, s) } catch (e) {
          console.error(`claiming a key in the table of calls by key of ${wire.name} was refused: ${e instanceof Error ? e.message : String(e)}`)
          this.fromTable(wire, { tag: "refused" }, unsafe); told("refused"); return null
        }
        const run = fresh(handle)
        this.keyRuns.set(k.rk, run); told("new"); return run
      })
    }
    /** A call one per key answered from its function's table, not run (decision 1042): its kept elements and end, under
     *  the run that produced them; `Unconfirmed`; or, its claim refused, `StoreRefused` (it did not run). To it and to
     *  each call `attached` to it (a run of it cut off had them), each then over. */
    private fromTable(wire: Extract<Wire, { t: "call" }>, a: Exclude<Lookup, { readonly tag: "new" }> | { readonly tag: "refused" }, unsafe: boolean, attached?: ReadonlySet<string>): void {
      const handle = wire.handle
      let ws: Array<Wire>
      if (a.tag === "kept") {
        const e = JSON.parse(a.end) as FnEnded
        const at = e.run !== undefined ? { run: e.run } : {}
        ws = [...e.elements.map((value, i): Wire => ({ t: "element", handle, value, toCaller: true, i, ...at }) as Wire),
          { t: "end", handle, exit: e.exit as WireExit, toCaller: true, count: e.count, ...at } as Wire]
      } else if (a.tag === "unconfirmed") {
        ws = [{ t: "end", handle, exit: unconfirmedExit("function", wire.name, fnUnconfirmedWhy(a.why)), toCaller: true, count: 0, ...(a.run !== undefined ? { run: a.run } : {}) } as Wire]
      } else ws = [{ t: "end", handle, exit: unavailableExit("function", wire.name, { _tag: "StoreRefused", detail: fnStartRefused(unsafe) }, false), toCaller: true, count: 0 } as Wire]
      for (const h of [handle, ...(attached ?? [])]) ws.forEach((w, i) => { this.toAttached(h, w, i === ws.length - 1) })
    }
    /** A call one per key's end recorded in its function's table, its key no longer running, in one write (under the
     *  lock, after which a call of its key hears that end from the table): whether the storage took it. */
    private fnRecord(entry: Run, kr: KeyRun, w: Extract<Wire, { t: "end" }>): Promise<boolean> {
      const k = entry.keyed!
      return this.serial(async () => {
        if (this.keyRuns.get(k.rk) === kr) this.keyRuns.delete(k.rk)
        try {
          const s = await this.fnTable(k.shard)
          const ended: FnEnded = { elements: kr.soFar.map((e) => e.value), exit: w.exit ?? INTERRUPT, count: w.count ?? kr.soFar.length, run: entry.run }
          const k0 = keptOf(tableBounds, JSON.stringify(ended))
          const table = record(s.table, tableBounds, k.rk, k.at, k0.tag === "ran" ? { tag: "ran", run: entry.run } : k0)
          await this.fnTableSave(k.shard, { table, running: without(s.running, k.rk) }, s)
          fnTesting()?.fnKeyed?.(kr.owner, "recorded")
          return true
        } catch (e) {
          console.error(`recording an end in the table of calls by key was refused: ${e instanceof Error ? e.message : String(e)}`)
          return false
        }
      })
    }
    /** Forget the call of a run that has ended (`fnForget`, under the lock); while the storage refuses it, tried again,
     *  backing off from 50 ms to 5 s, the run still listed (an eviction meanwhile loses it, and the call runs again from
     *  the alarm, as any call cut off does). */
    private async forgetRun(handle: string, entry: Run): Promise<void> {
      const f = entry.ended
      if (f === undefined) return
      try { await this.serial(async () => { if (this.runs.get(handle) === entry) await this.fnForget(handle, f) }) } catch (e) {
        console.error(`forgetting a call that has ended was refused; tried again: ${e instanceof Error ? e.message : String(e)}`)
        const delay = Math.min(5000, 50 * 2 ** Math.min(f.tries++, 7))
        setTimeout(() => { void this.forgetRun(handle, entry) }, delay)
        return
      }
      if (this.runs.get(handle) === entry) this.runs.delete(handle)
    }
    /** Wait until `r` has room for another element of `size` characters (its caller acknowledged some), or the run is
     *  no longer current (its caller stopped it, or its lease lapsed and the call was fenced, `checkLeases`). */
    private async roomIn(handle: string, r: Replay, size: number, current: () => boolean): Promise<void> {
      while (current() && !r.off && noRoomFor(r.items.length, r.chars, size)) {
        // (its caller attached is asked to acknowledge what it has had: it does only every `ACK_EVERY` elements or
        // `ACK_CHARS` otherwise, and a run waiting for fewer, a long element after short ones, waited for ever)
        this.waiters.get(handle)?.ask?.()
        await new Promise<void>((resume) => { r.wake.push(resume); setTimeout(resume, 5_000) })
      }
    }
    /** Deliver what a call answers to its caller, in order, trying again while the caller refuses it (evicted, its
     *  storage refusing the turn: up to 40 tries, about 3 min; then the run gives up, and the alarm runs it again). */
    private async fnAnswer(to: Address, wire: Wire, current: () => boolean): Promise<void> {
      for (let tries = 0; ; tries++) {
        if (!current()) return
        // (an actor without room for its caller's elements holds this answer, and the run with it, until it has room)
        try { await this.send(to, wire, undefined, true); return } catch (e) {
          if (tries >= 40) throw e
          console.error(e)
          await new Promise((r) => setTimeout(r, Math.min(5000, 50 * 2 ** Math.min(tries, 7))))
        }
      }
    }
    /** The writes keeping a run's elements its caller has not acknowledged (`replayKey`), each at most `MAX_KEYS` keys and
     *  `FORGET_CHARS` characters (one part at least), in order, an element's parts before it: one cut off leaves no
     *  element without its parts. */
    private keptWrites(handle: string, r: Replay): Array<Record<string, unknown>> {
      const writes: Array<Record<string, unknown>> = []
      let batch: Record<string, unknown> = {}, keys = 0, chars = 0
      const add = (k: string, v: unknown) => {
        const size = typeof v === "string" ? v.length : JSON.stringify(v).length
        if (keys > 0 && (keys + 1 > MAX_KEYS || chars + size > FORGET_CHARS)) { writes.push(batch); batch = {}; keys = 0; chars = 0 }
        batch[k] = v; keys++; chars += size
      }
      r.items.forEach((value, i) => {
        const one: Record<string, unknown> = {}
        const key = replayKey(handle, r.from + i)
        storeKept(one, key, value, r.sizes[i] ?? sizeOf(value))
        for (const [k, v] of Object.entries(one)) if (k !== key) add(k, v)
        add(key, one[key])
      })
      if (keys > 0) writes.push(batch)
      return writes
    }
    /** A call forgotten (under the lock): its keys deleted, and the elements its caller sent it after (`purge`). `f`: a
     *  run that has ended, whose end (`end`, the one its caller waits on over a request) is kept as the call is
     *  forgotten, in one small write (`endKey`), after the run's elements its caller has not acknowledged (`replayKey`:
     *  a caller cut off just before the end is given them, then the end), written a bounded batch at a time, after any an
     *  earlier forgetting cut off left were deleted. A write refused is tried again from where it stopped. */
    private async fnForget(handle: string, f?: Forgetting): Promise<void> {
      this.tookAll(handle)
      const k = fnCallKey(handle)
      const stored = await this.state.storage.get<object>(k)
      // (and the stop kept for it, if any, `cstop:`)
      const heard = stored === undefined ? undefined : await this.state.storage.get<object>(heardKey(handle))
      const keys = [...(stored === undefined ? [] : [k, ...partKeysOf(k, stored), awayKey(handle), fnRunKey(handle), leaseKey(handle)]), ...(heard === undefined ? [] : [heardKey(handle), ...partKeysOf(heardKey(handle), heard)]), ...((await this.isStopped(handle)) ? [stopKey(handle)] : [])]
      const entries: Record<string, unknown> = {}
      if (f?.end !== undefined && !f.taken && stored !== undefined) {
        if (!f.cleared) { await this.deleteUnder(replayPrefix(handle)); f.cleared = true }
        for (; f.written < f.writes.length; f.written++) await this.commit(f.writes[f.written]!)
        const at = Date.now(), due = at + END_HOLD
        storeWire(entries, endKey(handle), { at, due, wire: f.end.wire, run: f.end.run } satisfies KeptEnd)
        entries[endDueKey(due, handle)] = 1
        this.collectEndsAt(due)
      } else if (await this.anyUnder(replayPrefix(handle))) entries[purgeKey(replayPrefix(handle))] = 1
      if (await this.anyUnder(fnElPrefix(handle))) entries[purgeKey(fnElPrefix(handle))] = 1
      if (keys.length > 0 || Object.keys(entries).length > 0) await this.commit(entries, keys)
      this.awayStamps.delete(handle)
      this.unclaimed.delete(handle)
      this.lines.delete(handle)
      this.leasing.delete(handle)
      if (Object.keys(entries).some((key) => key.startsWith("purge:"))) this.collectEndsAt(Date.now() + 1)
    }
    /** Every key under `prefix` (with its parts) deleted now, a batch at a time (each batch its own write). */
    private async deleteUnder(prefix: string): Promise<void> {
      for (;;) {
        const batch = await this.state.storage.list<object>({ prefix, limit: PURGE_LIST })
        if (batch.size === 0) return
        const keys: Array<string> = []
        for (const [k, v] of batch) { if (keys.length >= MAX_KEYS) break; keys.push(k, ...partKeysOf(k, v)) }
        await this.commit({}, keys)
      }
    }
    /** The end kept for a caller waiting over a request (`endKey`), if this object keeps one, with the run it ends. */
    private async keptEnd(handle: string): Promise<{ readonly wire: Wire; readonly run?: string } | undefined> {
      const stored = await this.state.storage.get<StoredWire<KeptEnd>>(endKey(handle))
      if (stored === undefined) return undefined
      const kept = await this.withWire<KeptEnd>(endKey(handle), stored)
      return { wire: kept.wire, ...(kept.run === undefined ? {} : { run: kept.run }) }
    }
    /** The elements kept for a caller over a request that it has not acknowledged (`replayKey`), in order. */
    private async keptElements(handle: string): Promise<Array<{ readonly n: number; readonly value: unknown }>> {
      const out: Array<{ readonly n: number; readonly value: unknown }> = []
      for (const [k, v] of await this.state.storage.list<StoredWire<{ readonly wire: Wire }>>({ prefix: replayPrefix(handle) }))
        out.push({ n: Number(k.slice(replayPrefix(handle).length)), value: (await this.withWire<{ readonly wire: Wire }>(k, v)).wire })
      return out
    }
    /** The alarm set to try kept triggers again (`TRIGGER_RETRY` on), unless one is due sooner. */
    private retryTriggersSoon(): void { if (!this.alarming) this.armAtMost(Date.now() + TRIGGER_RETRY) }
    /** Each kept trigger tried again (its turn refused before, or an eviction cut it); one refused again stays kept.
     *  Whether any is still kept: `true`, one refused (tried again `TRIGGER_RETRY` on); `"room"`, only ones waiting for
     *  room for a caller's elements (tried again once that room has come, `awaitRoom`). */
    private async retryTriggers(): Promise<boolean | "room"> {
      let left = false, room = false
      for (const [k, v] of await this.state.storage.list<StoredWire<{ readonly name: string; readonly wire: Wire; readonly lease?: string }>>({ prefix: "ktrig:" })) {
        const { name, wire, lease } = await this.withWire<{ readonly name: string; readonly wire: Wire; readonly lease?: string }>(k, v)
        // (one being delivered here now, by its own request, is that request's: not tried beside it)
        if (wire.t === "invoke" && this.opening.has(wire.handle)) continue
        // (an invocation's from a caller over a request: its caller's lease, kept with it, ticket 125)
        if (lease !== undefined && wire.t === "invoke" && !this.leasing.has(wire.handle)) this.leasing.set(wire.handle, lease)
        // (from the alarm, which waits for no room: one without it is tried again once it has room)
        try { await this.deliver(name, wire, undefined, undefined, k, false) } catch (e) {
          if (isNoRoom(e)) { room = true; this.awaitRoom(k, e instanceof NoRoom ? e.need : undefined, () => this.retryKeptSoon()); continue }
          left = true; console.error(`${name}: a kept trigger's turn was refused again: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      return left ? true : room ? "room" : false
    }
    /** The alarm set for when a kept end is to be collected (unless one is due sooner). */
    private collectEndsAt(due: number): void { if (!this.alarming) this.armAtMost(due) }
    /** What the alarm tidies, under the lock: kept ends past `END_HOLD` no caller took (`collectEnds`), the checks on the
     *  elements kept for callers (`checkReleases`), and what is to be deleted (`purge`), each in writes of bounded size;
     *  when the alarm is next due for them, if ever. First, until it is done, a batch of the scan that marks the ends an
     *  earlier deploy kept without a mark (`scanEnds`): due again at once while it is not done, as while a deletion is. */
    private async tidy(): Promise<number | undefined> {
      const scanning = !(await this.scanEnds())
      const now = Date.now()
      await this.collectEnds(now)
      await this.collectReceipts(now)
      await this.checkReleases(now)
      const more = await this.purge()
      const first = async (prefix: string) => {
        const k = (await this.state.storage.list({ prefix, limit: 1 })).keys().next()
        return k.done ? Infinity : Number(k.value.slice(prefix.length, prefix.length + 15))
      }
      const next = Math.min(await first("cexp:"), await first("crel:"), await first("rexp:"), scanning || more ? Date.now() + 1 : Infinity)
      return next === Infinity ? undefined : next
    }
    /** Kept ends past `END_HOLD` no caller took deleted, by their expiry marks (only those due are listed, a batch at a
     *  time), the elements kept with them after (`purge`). */
    private async collectEnds(now: number): Promise<void> {
      for (;;) {
        const due = await this.state.storage.list<number>({ prefix: "cexp:", end: `cexp:${String(now + 1).padStart(15, "0")}`, limit: 64 })
        if (due.size === 0) return
        const keys: Array<string> = [], puts: Record<string, unknown> = {}
        for (const k of due.keys()) {
          const h = k.slice("cexp:".length + 16)
          const stored = await this.state.storage.get<object>(endKey(h))
          keys.push(k, ...(stored === undefined ? [] : [endKey(h), ...partKeysOf(endKey(h), stored)]))
          if (await this.anyUnder(replayPrefix(h))) puts[purgeKey(replayPrefix(h))] = 1
        }
        await this.commit(puts, keys)
      }
    }
    /** Submitted invocations' records past their retention deleted, by their marks (only those due are listed, a batch
     *  at a time), their elements after (`purge`): an attach then fails with `ReceiptNotFound` (ticket 32). */
    private async collectReceipts(now: number): Promise<void> {
      for (;;) {
        const due = await this.state.storage.list<number>({ prefix: "rexp:", end: `rexp:${String(now + 1).padStart(15, "0")}`, limit: 64 })
        if (due.size === 0) return
        const keys: Array<string> = [], puts: Record<string, unknown> = {}
        for (const k of due.keys()) {
          const h = k.slice("rexp:".length + 16)
          const stored = await this.state.storage.get<object>(receiptKey(h))
          keys.push(k, ...(stored === undefined ? [] : [receiptKey(h), ...partKeysOf(receiptKey(h), stored)]))
          if (await this.anyUnder(receiptElPrefix(h))) puts[purgeKey(receiptElPrefix(h))] = 1
        }
        await this.commit(puts, keys)
      }
    }
    /** The checks an earlier deploy set on the elements kept for callers (`releaseKey`), which let a caller away
     *  `END_HOLD` go, dropped as they come due, each in a write of its own: a caller is let go now only once it is gone
     *  (it stops its invocation, or its lease lapses, `checkLeases`), on every provider the same. */
    private async checkReleases(now: number): Promise<void> {
      for (;;) {
        const due = await this.state.storage.list({ prefix: "crel:", end: `crel:${String(now + 1).padStart(15, "0")}`, limit: 64 })
        if (due.size === 0) return
        for (const k of due.keys()) {
          const at = Number(k.slice("crel:".length, "crel:".length + 15)), h = k.slice("crel:".length + 16)
          const c = await this.readCount(h)
          const puts: Record<string, unknown> = {}
          const next: Count | undefined = c !== undefined && c.check === at ? { ...c, check: undefined } : undefined
          if (next !== undefined) storeCount(puts, h, next)
          await this.commit(puts, [k])
          if (next !== undefined) this.elementCounts.set(h, next)
        }
      }
    }
    /** What is marked to be deleted (`purgeKey`) deleted, a batch at a time, each batch its own write (at most
     *  `MAX_KEYS` keys, one element at least), the mark with the last: a write refused repeats one batch, and those
     *  before it stay done. At most `PURGE_BUDGET` keys a run; whether any is left. */
    private async purge(): Promise<boolean> {
      let budget = PURGE_BUDGET
      for (;;) {
        const marks = await this.state.storage.list({ prefix: "purge:", limit: 16 })
        if (marks.size === 0) return false
        for (const m of marks.keys()) {
          const prefix = m.slice("purge:".length)
          for (;;) {
            if (budget <= 0) return true
            const batch = await this.state.storage.list<object>({ prefix, limit: PURGE_LIST })
            const keys: Array<string> = []
            let taken = 0
            for (const [k, v] of batch) { if (taken > 0 && keys.length >= MAX_KEYS) break; keys.push(k, ...partKeysOf(k, v)); taken++ }
            const last = taken === batch.size && batch.size < PURGE_LIST
            await this.commit({}, last ? [...keys, m] : keys)
            budget -= keys.length + 1
            if (last) break
          }
        }
      }
    }
    /** The one-time scan of the ends kept before they had expiry marks (an earlier deploy's, `cend:` alone, which
     *  `collectEnds`, reading only marks, would never reach): `SCAN_BATCH` of them at a time, in key order from where the
     *  last batch stopped (`ENDS_SCANNED`), each past its hold deleted (the elements kept with it after, `purge`), each
     *  still held given its mark; once none is left, the scan is marked done. Whether it is done. */
    private async scanEnds(): Promise<boolean> {
      const cursor = await this.state.storage.get<string | true>(ENDS_SCANNED)
      if (cursor === true) return true
      const now = Date.now()
      const batch = await this.state.storage.list<{ readonly at?: number }>({ prefix: "cend:", limit: SCAN_BATCH, ...(typeof cursor === "string" ? { startAfter: cursor } : {}) })
      const puts: Record<string, unknown> = {}, deletes: Array<string> = []
      let last: string | undefined
      for (const [k, v] of batch) {
        last = k
        const h = k.slice("cend:".length), due = (typeof v?.at === "number" ? v.at : 0) + END_HOLD
        if (due <= now) {
          deletes.push(k, ...partKeysOf(k, v), endDueKey(due, h))
          if (await this.anyUnder(replayPrefix(h))) puts[purgeKey(replayPrefix(h))] = 1
        } else puts[endDueKey(due, h)] = 1
      }
      const done = batch.size < SCAN_BATCH
      // (nothing kept, and no scan begun: nothing to write; the next load looks again, `checkScan`)
      if (batch.size === 0 && cursor === undefined) return true
      puts[ENDS_SCANNED] = done ? true : last!
      await this.commit(puts, deletes)
      return done
    }
    /** Whether this object has checked, since it was loaded, what its alarm has left to do from before (`checkScan`):
     *  checked on its first request. */
    private scanChecked = false
    /** On an object's first request: its alarm set at once where an earlier deploy left ends unscanned, or a deletion is
     *  still to be done (one whose alarm an eviction lost before it was set); and where a turn may wait for room that
     *  the object, evicted, no longer knows of (a kept trigger or stop, or an outbox's send: `roomWaits` is in memory),
     *  so its alarm tries each again once, and one still without room waits for it again. */
    private async checkScan(): Promise<void> {
      if ((await this.anyUnder("purge:")) || ((await this.state.storage.get(ENDS_SCANNED)) !== true && (await this.anyUnder("cend:"))) || (await this.anyUnder("rexp:"))
        || (await this.anyUnder("cstop:")) || (await this.anyUnder("ktrig:")) || (await this.anyUnder("out:"))) this.collectEndsAt(Date.now() + 1)
    }
    /** A function object's alarm: each call triggered at a time that is due becomes a call it keeps, and each call it
     *  keeps and does not run (lost with its memory) runs (again); while any is kept, the alarm is set again (the
     *  watchdog, or the next triggered call's time, whichever is sooner). */
    private async fnAlarm(): Promise<void> {
      this.alarming = true
      let next: number | undefined
      try {
        await this.serial(async () => {
          const now = Date.now()
          for (const [k, stored] of await this.state.storage.list<StoredWire<{ readonly at: number; readonly wire: Wire }>>({ prefix: "ftrig:" })) {
            const at = (stored as { readonly at: number }).at
            if (Math.ceil(at) > now) { next = Math.min(next ?? Infinity, Math.ceil(at)); continue }
            // due: kept as a call (until it has ended), and no longer as a triggered one, in one write
            const { wire } = await this.withWire<{ readonly at: number; readonly wire: Wire }>(k, stored)
            const entries: Record<string, unknown> = {}
            storeWire(entries, fnCallKey((wire as { readonly handle: string }).handle), { wire })
            await this.commit(entries, [k, ...partKeysOf(k, stored)])
          }
          for (const k of (await this.state.storage.list({ prefix: "fcall:" })).keys()) { const h = k.slice("fcall:".length); if (!this.runs.has(h)) await this.fnStart(h) }
        })
      } finally { this.alarming = false }
      if ((await this.state.storage.list({ prefix: "fcall:", limit: 1 })).size > 0) next = Math.min(next ?? Infinity, Date.now() + WATCHDOG)
      if (next !== undefined) await this.alarmAtMost(Math.max(next, Date.now() + 1))
    }
    /** Effect code running here (a function's implementation) triggers a function call at a time: kept in this object's
     *  storage with its time, and its alarm set for it, until it is due (ticket 14: it slept in this object's memory, and
     *  an eviction or a restart lost it). `f`: the implementation the caller saw, which runs it while this object lives. */
    // (answered with its timer's id, ticket 71: kept here, and where in its home, `timerHomeName`, written first, so
    // a cancel with only the reference finds it; a home whose timer never came to be kept answers false)
    // (`keyed`: the key its caller gave, so the call is one per key in its function's table: kept in the one object that
    // keeps that table, `fnKeyedObjectName`, and run there through the implementation built there, decision 1042)
    private async fnTrigger(f: FunctionService, argument: unknown, at: Date, key: string, keyed?: boolean): Promise<string> {
      const handle = `ft-${Idempotency.fresh()}`
      const timer = freshTimerId()
      const keeper = keyed === true ? this.env.SHEM.idFromName(await fnKeyedObjectName(f.definition.name)) : undefined
      const self = keeper !== undefined ? String(keeper) : this.state.id?.toString()
      if (self === undefined) throw new Error("this function object has no id to keep its timer under (DurableObjectState.id)")
      const home = await this.env.SHEM.get(this.env.SHEM.idFromName(await timerHomeName(timer))).fetch("https://shem/timerHome", { method: "POST", body: JSON.stringify({ timer, keeper: self }) })
      if (!home.ok) throw new Error(`the home of the timer ${timer} refused to record it: ${home.status}`)
      if (keeper !== undefined) {
        const kept = await this.env.SHEM.get(keeper).fetch("https://shem/fntrigger", { method: "POST", body: JSON.stringify({ wire: { t: "call", handle, name: f.definition.name, argument, key, replyTo: { kind: "void" }, scope: "" }, at: at.getTime(), timer }) })
        if (!kept.ok) throw new Error(`a function object refused a call of ${f.definition.name} triggered at a time: ${kept.status}`)
        return timer
      }
      this.triggeredWith.set(handle, f)
      try { await this.fnKeep({ t: "call", handle, name: f.definition.name, argument, key, replyTo: { kind: "void" } }, at.getTime(), timer) }
      catch (e) { this.triggeredWith.delete(handle); throw e }
      return timer
    }
    /** A function call triggered at a time (its handle `ft-...`), kept in this object's storage with its time and its
     *  alarm set for it (from `fnTrigger`, or from the Worker's `POST /fn/<name>` with `Trigger-At`, ticket 21: run
     *  then through the implementation built here under its name). */
    // (`timer`: its timer's id, ticket 71)
    private async fnKeep(wire: Extract<Wire, { t: "call" }>, at: number, timer?: string): Promise<void> {
      await this.serial(async () => {
        const entries: Record<string, unknown> = {}
        storeWire(entries, fnTriggerKey(wire.handle), { at, wire, ...(timer === undefined ? {} : { timer }) } satisfies FnTrigger)
        await this.commit(entries)
      })
      // (never at or before now, as a timer's; during an alarm, its end sets it)
      const due = Math.max(Math.ceil(at), Date.now() + 1)
      if (!this.alarming) await this.alarmAtMost(due).catch(() => { this.armAtMost(due) })
    }
    /** A call from the Worker's `POST /fn/<name>` (ticket 23): kept and run as an actor's call is (decision 395: kept
     *  until it has ended, run again from the alarm if an eviction cuts it off), its answers streamed back to this
     *  request as NDJSON (elements, `{"element": ...}`, encoded, then the exit), as `call` streams an actor's. The
     *  request going away (aborted, its body cancelled) interrupts it; so does an `end` sent by `/fn`. */
    private fnCall(wire: Extract<Wire, { t: "call" }>, signal: AbortSignal, lease?: string): Response {
      const handle = wire.handle
      // (its caller's lease, kept with the call)
      this.leasing.set(handle, lease ?? "")
      return this.answering(handle, signal, () => { this.stopPersistently(() => this.fnReceive({ t: "end", handle, toCaller: false })) },
        // (a call this object could not keep is answered interrupted, as a turn its storage refuses)
        async () => { await this.fnReceive(wire); return this.attachRun(handle) })
    }
    /** Attaching to the run of call `handle` under way: its id, and the elements it has answered and its caller has not
     *  acknowledged, given first; read and attached at once, so no element falls between. Absent if none runs (or the
     *  one listed has ended: its end, held in memory until it is kept, is given instead). */
    private attachRun(handle: string): () => Attached | undefined {
      return () => {
        const entry = this.runs.get(handle)
        if (entry === undefined || entry.ended !== undefined || this.unclaimed.has(handle)) return undefined
        const r = entry.replay
        // (a run waiting for room asks its caller to acknowledge what it is given)
        return { run: entry.id, replay: r.off ? [] : r.items.map((value, i) => ({ n: r.from + i, value })), ask: !r.off && r.wake.length > 0 }
      }
    }
    /** The caller of `handle` attached again: the mark of when it was found away (`awayKey`) deleted, in storage first,
     *  so a later absence counts from when it is next found away. A write refused is the request answered with an error
     *  (`TryAgain`): the caller reconnects, as when its object is lost. */
    private async backFrom(handle: string): Promise<void> {
      if ((await this.awayStamp(handle)) === undefined) return
      try { await this.state.storage.delete(awayKey(handle)) } catch (e) { throw new TryAgain(e) }
      this.awayStamps.set(handle, null)
    }
    /** A caller reconnected to a call from the Worker's `/fn/<name>` routes whose function object was lost mid-call
     *  (evicted, reset): the call this object keeps runs again now, from its start, with its key and what was sent it
     *  (as its alarm would run it), its answers streamed back as `fnCall` streams them; the caller skips the elements it
     *  had. A call this object no longer keeps (ended, or interrupted) is answered its end if this object still holds it,
     *  else interrupted. */
    private fnAttach(handle: string, signal: AbortSignal): Response {
      return this.answering(handle, signal, () => { this.stopPersistently(() => this.fnReceive({ t: "end", handle, toCaller: false })) },
        () => this.serial(async () => {
          if (this.unclaimed.has(handle) || (await this.state.storage.get(fnCallKey(handle))) === undefined) return undefined
          await this.backFrom(handle)
          if (!this.runs.has(handle)) await this.fnStart(handle)
          return this.attachRun(handle)
        }))
    }
    /** A caller reconnected to an actor's invocation whose object was lost mid-call (evicted, reset): the actor restored
     *  from its snapshot goes on with it, and what it answers from now on is streamed back as `call` streams it. One it
     *  no longer has (it ended, or never came to be applied) is answered its end if this object still holds it, else
     *  interrupted. */
    private reattach(name: string, handle: string, signal: AbortSignal): Response {
      this.named ??= name
      return this.answering(handle, signal, () => { this.stopPersistently(() => this.stopInvocation(name, handle)) },
        async () => {
          await this.restore()
          // (an invoke kept before its first turn and not yet applied, its object evicted before that turn's write (ticket
          // 125): applied now, once (its kept record decides, under the lock), so its work resumes and its caller hears its
          // real end; a turn refused is answered an error, `TryAgain`, so the caller reconnects again)
          await this.resumeKept(name, handle)
          // (its elements come numbered from the invocation's start, those it has not acknowledged given first, read under
          // the lock, and its caller attached in the same step (`Holding`, until they are given), so none answered after
          // the read is lost: the caller hears the one invocation, each element once; none, once it was let go)
          return this.serial(async () => {
            if (this.host?.callerOf(handle) === undefined) return undefined
            const c = await this.readCount(handle)
            const kept = c?.off === true ? [] : await this.keptElements(handle)
            await this.backFrom(handle)
            const holding = this.holdFor(handle)
            return () => ({ replay: kept, holding, ask: this.waitsForRoom(handle) })
          })
        })
    }
    /** The invoke of `handle` kept before its first turn (`keptTriggerKey`), if it still is: applied now, with its
     *  caller's lease (ticket 125). A turn the storage refuses, or one held behind another's refused turn, is `TryAgain`. */
    private async resumeKept(name: string, handle: string): Promise<void> {
      const k = keptTriggerKey(handle)
      const stored = await this.state.storage.get<StoredWire<{ readonly name: string; readonly wire: Wire; readonly lease?: string }>>(k)
      if (stored === undefined) return
      const { wire, lease } = await this.withWire<{ readonly name: string; readonly wire: Wire; readonly lease?: string }>(k, stored)
      if (wire.t !== "invoke") return
      if (lease !== undefined && !this.leasing.has(handle)) this.leasing.set(handle, lease)
      try { await this.deliver(name, wire, undefined, undefined, k) } catch (e) { throw new TryAgain(e) }
    }
    /** A waiter for `handle` that holds what it is told until its caller is attached (`answering`). */
    private holdFor(handle: string): Holding {
      const h: Holding = { items: [], waiter: { element: (value, n) => { h.items.push({ value, n }) }, end: (w) => { h.end = w }, ask: () => { h.asked = true } } }
      this.waiters.set(handle, h.waiter)
      return h
    }
    /** Ends answered to a caller this object no longer had a waiter for (lost with a request cut off mid-call), by handle,
     *  until they are kept in storage (`endKey`, with the snapshot or as the call is forgotten), which a caller
     *  reconnecting reads after that: an actor's for a minute, here (its snapshot keeps it before it is answered); a
     *  function call's until the call is forgotten (`fnForget`). */
    private readonly unclaimed = new Map<string, { readonly wire: Wire; readonly run?: string | undefined; readonly replay?: ReadonlyArray<{ readonly n: number; readonly value: unknown }> }>()
    /** Stream what an invocation or call `handle` answers back to a request, as NDJSON (elements, then the exit):
     *  `begin` makes it answer (false: it is not there to answer, so its end held in `unclaimed`, else interruption);
     *  the request going away (aborted, its body cancelled) runs `gone`. */
    // (the lines: `{"run": id}` first where a run is named (a function call's), each element `{"element": v, "n": i}`
    // numbered from its run's start, and the exit with its run's element count, `n`; the Worker passes on exactly one
    // run's elements, each once, or, where it cannot (it missed one, or the run it heard from was lost and another
    // ran), ends its caller's call interrupted, and interrupts the call)
    // (the request going away at any moment interrupts the call: before it is attached (while `begin` keeps or restores
    // it), once `begin` is done; an abort then found no waiter and was lost, and the call ran on to its end)
    // (`begin` failing with `TryAgain` answers an error, so the caller reconnects; any other failure, interruption)
    private answering(handle: string, signal: AbortSignal, gone: () => void,
      begin: () => Promise<(() => Attached | undefined) | undefined>): Response {
      const line = (v: unknown) => new TextEncoder().encode(JSON.stringify(v) + "\n")
      let waiting = false, left = false
      let mine: Waiter | undefined
      const goneAway = () => {
        if (!waiting) { left = true; return }   // (not attached yet: interrupted once it is, below)
        if (this.waiters.get(handle) === mine) { this.waiters.delete(handle); gone() }
      }
      signal.addEventListener("abort", goneAway)
      return new Response(new ReadableStream<Uint8Array>({
        start: (c) => {
          const exitLine = (w: Wire) => ({ ...(w.t === "end" ? w.exit ?? INTERRUPT : INTERRUPT), ...(typeof (w as { n?: unknown }).n === "number" ? { n: (w as unknown as { n: number }).n } : {}) })
          const finish = (w: Wire, run?: string) => { try { if (run !== undefined) c.enqueue(line({ run })); c.enqueue(line(exitLine(w))); c.close() } catch { /* gone */ } }
          // (its end, kept in storage, or in memory while it is being kept, with the run it ends; a call this object never
          // had, or one interrupted, has none: interrupted)
          // (with the elements kept for it that its caller has not acknowledged, first)
          const fallback = async () => {
            const unclaimed = this.unclaimed.get(handle)
            const held = unclaimed ?? await this.keptEnd(handle)
            if (held !== undefined) {
              const kept = unclaimed?.replay ?? await this.keptElements(handle)
              try {
                if (held.run !== undefined && kept.length > 0) c.enqueue(line({ run: held.run }))
                for (const k of kept) c.enqueue(line({ element: k.value, n: k.n }))
              } catch { return }
              return finish(held.wire, kept.length > 0 ? undefined : held.run)
            }
            finish({ t: "end", handle, exit: INTERRUPT, toCaller: true })
          }
          void begin().then(async (attach) => {
            const at = attach?.()
            // (a waiter holding what came meanwhile is let go: this request's own replaces it, or none does)
            const unhold = () => { if (at?.holding !== undefined && this.waiters.get(handle) === at.holding.waiter) this.waiters.delete(handle) }
            // (gone while it was kept or restored: the call there is interrupted now; one that has ended has nothing to stop)
            if (left || signal.aborted) { if (at !== undefined) { unhold(); gone() } return }
            if (at === undefined) return fallback()
            // (attached in the same step that reads what the run answered so far, so nothing falls between)
            try {
              if (at.run !== undefined) c.enqueue(line({ run: at.run }))
              for (const k of at.replay) c.enqueue(line({ element: k.value, n: k.n }))
              for (const k of at.holding?.items ?? []) c.enqueue(line({ element: k.value, n: k.n }))
            } catch { unhold(); gone(); return }
            if (at.holding?.end !== undefined) return finish(at.holding.end)
            // (a later request attached in its place: this one is answered an error, so a caller still reading it reconnects)
            if (at.holding !== undefined && this.waiters.get(handle) !== at.holding.waiter && this.waiters.has(handle)) { try { c.error(new Error("another request attached")) } catch { /* gone */ } return }
            // (asked to acknowledge, by a run or turn waiting for room: a line of its own, `{"ack": true}`)
            if (at.ask === true || at.holding?.asked === true) { try { c.enqueue(line({ ack: true })) } catch { unhold(); gone(); return } }
            mine = {
              element: (v, n) => { try { c.enqueue(line({ element: v, n })) } catch { goneAway() } },
              end: (w) => finish(w),
              ask: () => { try { c.enqueue(line({ ack: true })) } catch { goneAway() } }
            }
            waiting = true
            this.waiters.set(handle, mine)
          }).catch((e) => {
            console.error(e)
            if (e instanceof TryAgain) { try { c.error(e) } catch { /* gone */ } return }
            finish({ t: "end", handle, exit: INTERRUPT, toCaller: true })
          })
        },
        cancel: goneAway
      }), { headers: { "content-type": "application/x-ndjson" } })
    }
    /** Implementations the caller saw, by the handle of the call it triggered at a time; and those built here (the
     *  `functions` Layer, with what it provides inside), by name: what a kept triggered call runs after an eviction. */
    private readonly triggeredWith = new Map<string, FunctionService>()
    private readonly implementations = new Map<string, FunctionService>()
    /** Functions registered (`ShemProvider.register`) by the `functions` Layer as it was built here: what `call` runs,
     *  with the implementations built here. */
    private readonly registered = new Map<string, FunctionService>()
    /** Functions the `functions` Layer resolved as implemented elsewhere (`ShemProvider.remote`) while it was built,
     *  checked once it is built (they may be built after the code asking for them). */
    private pendingResolves: Array<{ readonly name: string; readonly definition: unknown }> | undefined = []
    /** The function a `ShemProvider.remote({ functions })` names, as this object has it: registered, else built here. */
    private localFunction(name: string): FunctionService | undefined { return this.registered.get(name) ?? this.implementations.get(name) }
    /** Whether a definition a `ShemProvider.remote` names is implemented here, as memory's `resolve` decides. */
    private resolution(r: { readonly kind: "actor" | "function"; readonly definition: { readonly name: string } }): ShemProvider.Unavailable | undefined {
      return resolutionWith(r, (name) => this.localFunction(name))
    }
    private provider: Provider | undefined
    /** The provider Effect code in this object's functions sees (ticket 17): the whole client API, as on memory. Actors
     *  are reached as the Worker reaches them (decision 402: a creation is an `init` to a new object, a call opens its
     *  invocation in the actor's object and reads its answers there, a submission is kept there); a call one of them
     *  lost mid-answer (its object evicted) runs the function call again, with its key (`CurrentRun`). A function is
     *  called here, through the implementation the `functions` Layer built or registered. A function's `triggerAt` is
     *  kept in this object (ticket 14). Hosting actors stays the Worker's (`host`'s `actors`): every actor type lives in
     *  its one namespace, so a function cannot host one. */
    private fnProvider(): Provider {
      if (this.provider) return this.provider
      const actors = workerProvider(this.env, true, makeLease(this.env))
      const p: Provider = {
        ...actors,
        host: (impl) => Effect.die(new Error(`a function running on Cloudflare cannot host ${impl.definition.name}: list it in host's actors`)),
        register: (f) => Effect.sync(() => { this.registered.set(f.definition.name, f) }),
        call: (name, argument) => {
          const f = this.localFunction(name)
          return f ? callJson(f, argument) : Effect.die(new Error(`no implementation of ${name} is registered`)) as never
        },
        // (what is registered and hosted, as memory lists it)
        registry: Effect.sync(() => makeRegistry(p, [...this.registered.values()], [...impls.values()].map((a) => a.definition))),
        // (an actor: hosted in this Worker; a function: checked once the functions Layer is built, since the
        // implementation may be built after the code that names it)
        resolve: (r) => Effect.suspend(() => {
          if (r.kind === "function" && this.pendingResolves !== undefined) { this.pendingResolves.push({ name: r.definition.name, definition: r.definition }); return Effect.void }
          const refused = this.resolution(r)
          return refused ? Effect.fail(refused) : Effect.void
        }),
        triggerFunction: (f, argument, at, key, keyed) => Effect.promise(() => this.fnTrigger(f, argument, at, key, keyed)),
        implemented: (f) => { this.implementations.set(f.definition.name, f) }
      }
      this.provider = p
      return p
    }
    private context: Promise<Context.Context<never>> | undefined
    /** The function implementations, built once per object (stateful
     *  services, such as a budget, keep their state between calls). */
    private functionContext(): Promise<Context.Context<never>> {
      // (built over this object's provider, which keeps a function's triggerAt here, ticket 14, and offers the whole
      // client API, ticket 17)
      if (this.context === undefined) this.pendingResolves = []
      this.context ??= (Effect.runPromise(Effect.flatMap(Scope.make(), (scope) => Layer.buildWithScope(Layer.provide(functions, Layer.succeed(ShemProvider.ShemProvider, this.fnProvider())), scope))) as Promise<Context.Context<never>>)
        .then((ctx) => {
          // (the functions it named as implemented elsewhere, now that all are built: one not here fails the Layer, as
          // `ShemProvider.remote` fails it on memory)
          const pending = this.pendingResolves ?? []
          this.pendingResolves = undefined
          for (const r of pending) { const refused = this.resolution({ kind: "function", definition: r.definition as { readonly name: string } }); if (refused) throw refused }
          const other = otherFunctions(options.actors as never, ctx); for (const m of other.values()) console.error(m); refusedNames = new Set(other.keys()); return ctx
        })
      return this.context
    }
    /** An external call (its argument is the method's encoded JSON, as on
     *  the wire): open the invocation here and answer its exit as
     *  JSON; a streaming method answers NDJSON, one line per element
     *  (`{"element": ...}`, encoded) and a last line with the exit. */
    // (`async`: fire and forget, `Prefer: respond-async`: answered 202 once its actor has the invocation)
    // (`given`: the handle the Worker chose, which it sends the invocation's elements and interruption under)
    // (`numbered`: elements and the end carry their numbers, `n`, for the Worker's reconnecting port; the Worker's own
    // `POST /call` route passes the answer on as it is, without them)
    // (`keyed`: the key is the one its caller gave: the invoke is marked so, and the actor keeps the call in its table by
    // (method, key), decisions 714 and 780)
    private async call(name: string, method: string, argument: unknown, idempotencyKey?: string, signal?: AbortSignal, async = false, given?: string, numbered = false, lease?: string, keyed = false): Promise<Response> {
      const [actor, ...rest] = name.split("/")
      const impl = impls.get(actor!)!
      // an actor exists once created; only an argument key brings one into being (a key of neither form names none)
      // (one created whose start failed is answered as its calls are: interrupted, below, not 404)
      if (!rest.join("/").startsWith("arg:") && !this.host && (await this.state.storage.get("host")) === undefined && (await this.state.storage.get("hostParts")) === undefined && (await this.state.storage.get("created")) === undefined)
        return new Response(JSON.stringify({ error: `no actor ${JSON.stringify(actor)} with key ${JSON.stringify(rest.join("/"))}` }), { status: 404, headers: { "content-type": "application/json" } })
      const m = methodOf(impl.definition, method)
      const streams = m.schemas.emits.ast._tag !== "Never"
      const handle = typeof given === "string" && (given.startsWith("ext-") || given.startsWith("xc-")) ? given : `ext-${Idempotency.fresh()}`
      // (its caller's lease, kept with the invoke's turn)
      if (numbered && handle.startsWith("ext-")) this.leasing.set(handle, lease ?? "")
      if (async && !streams) {
        // (a trigger with the key its caller gave is one call with that key's calls, ticket 141)
        const wire: Wire = { t: "invoke", handle, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "void" }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {}) }
        // kept first, as memory and SQLite keep a triggered request before queueing it (one this object's storage
        // refuses to keep is refused to its caller, as their store's refusal is); then its turn is tried: one the storage
        // refuses is held, kept, and tried again from the alarm, and its caller is answered 202 all the same
        const k = keptTriggerKey(handle)
        // (an alarm soon, set before it is kept, which tries it if this object is evicted before its turn, as the
        // outbox's is; one the storage refuses is tried again from memory)
        const watch = Date.now() + OUTBOX_WATCH
        if (!this.alarming) await this.alarmAtMost(watch).catch(() => { this.armAtMost(watch) })
        const entries: Record<string, unknown> = {}
        storeWire(entries, k, { name, wire })
        await this.commit(entries)
        // (one waiting for room for a caller's elements is kept too, and tried again as room may come)
        try { await this.deliver(name, wire, undefined, undefined, k, false) } catch (e) {
          if (isNoRoom(e)) this.awaitRoom(k, e instanceof NoRoom ? e.need : undefined, () => this.retryKeptSoon())
          else { console.error(`${name}: a trigger's turn was refused; it is kept and tried again: ${e instanceof Error ? e.message : String(e)}`); this.retryTriggersSoon() }
        }
        return new Response("null", { status: 202, headers: { "content-type": "application/json" } })
      }
      const line = (v: unknown) => new TextEncoder().encode(JSON.stringify(v) + "\n")
      // the exit as it travels: encoded through the method's Schemas (as the elements are)
      const exitOf = (end: Wire) => ({ ...(end.t === "end" ? end.exit ?? { _tag: "Interrupt" } : { _tag: "Interrupt" }), ...(numbered && typeof (end as { n?: unknown }).n === "number" ? { n: (end as unknown as { n: number }).n } : {}) })
      // a caller that goes away (cancels the body, aborts the request) interrupts the invocation
      const goneAway = () => { if (this.waiters.delete(handle)) this.stopPersistently(() => this.stopInvocation(name, handle)) }
      signal?.addEventListener("abort", goneAway)
      const open = (element: (v: unknown, n?: number) => void, end: (w: Wire) => void, ask?: () => void) => {
        this.waiters.set(handle, { element, end, ...(ask !== undefined ? { ask } : {}) })
        // (its lines from the invocation's start, in order, decision 462)
        this.linesFrom(handle, 0)
        if (signal?.aborted) queueMicrotask(goneAway)   // gone before it began
        // (one its caller reconnects to is kept first, in a write of its own, so an eviction before its turn's write does
        // not lose it: `keptTriggerKey`, ticket 125)
        void this.deliverRetrying(name, { t: "invoke", handle, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "client", id: handle }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {}) },
          numbered && reconnects(handle) ? { lease: lease ?? "" } : undefined)
      }
      if (!streams) return new Response(new ReadableStream({ start: (c) => open(() => {}, (end) => { c.enqueue(line(exitOf(end))); c.close() }), cancel: goneAway }))
      // elements arrive encoded (the wire carries them so); they are passed on as they are
      return new Response(new ReadableStream({
        // (a numbered caller, the Worker's port, is asked to acknowledge what it has had by a turn waiting for room)
        start: (c) => open((v, n) => c.enqueue(line(!numbered ? { element: v } : { element: v, n })), (end) => { c.enqueue(line(exitOf(end))); c.close() },
          numbered ? () => { try { c.enqueue(line({ ack: true })) } catch { goneAway() } } : undefined),
        cancel: goneAway
      }), { headers: { "content-type": "application/x-ndjson" } })
    }
    /** An invocation from a caller over a request (`/call`), its own sender: a turn of it the storage refuses is tried
     *  again, as memory and SQLite try a refused turn, the pause from `TRIGGER_RETRY` doubling up to the refused-turn
     *  bound (`refusedTurnWaitIn`), so its caller hears the run that is stored (decision 481). A caller that goes away
     *  before then had nothing of it applied, and it is tried no more. Past the bound from the first refusal its caller
     *  hears `Unavailable` (`StoreRefused`, `ran: true`), once (`refusedTooLong`), and it is still tried, until a run of
     *  it is stored, so the call may yet be applied. */
    // (`keep`: the invoke kept first, with its caller's lease, `keptTriggerKey`, so an eviction before its turn's write
    // does not lose it; a keep the storage refuses is tried again as a refused turn is)
    private async deliverRetrying(name: string, wire: Extract<Wire, { t: "invoke" }>, keep?: { readonly lease: string }): Promise<void> {
      let pause = TRIGGER_RETRY, wait: number | undefined, told = false
      const k = keep === undefined ? undefined : keptTriggerKey(wire.handle)
      let kept = false
      let bound: ReturnType<typeof setTimeout> | undefined
      const waited = () => told || this.waiters.has(wire.handle)
      // (a caller gone before it was stored: nothing of it applied, and the actor's later wires wait behind it no more)
      const gone = () => { if (this.refusedFirst === wire.handle) this.refusedFirst = undefined }
      try {
        for (;;) {
          try {
            if (k !== undefined && !kept) {
              const entries: Record<string, unknown> = {}
              storeWire(entries, k, { name, wire, lease: keep!.lease })
              await this.commit(entries)
              kept = true
            }
            await this.deliver(name, wire, undefined, undefined, k)
            return
          } catch (e) {
            if (!waited()) return gone()
            // (behind another's refused turn, not refused itself: it waits, with no bound, as a message behind a refused
            // one waits on memory, SQLite and Cluster)
            if (isHeldBehind(e)) {
              await new Promise((r) => setTimeout(r, TRIGGER_RETRY))
              if (!waited()) return gone()
              continue
            }
            console.error(`${name}: an invocation's turn was refused; it is tried again: ${e instanceof Error ? e.message : String(e)}`)
            wait ??= refusedTurnWaitIn(await this.functionContext().catch(() => undefined))
            const since = Date.now(), at = wait
            bound ??= setTimeout(() => { if (this.waiters.has(wire.handle)) { told = true; this.refusedTooLong(name, wire, e, Date.now() - since, at) } }, at)
            await new Promise((r) => setTimeout(r, pause))
            pause = Math.min(pause * 2, wait)
            if (!waited()) return gone()
          }
        }
      } finally { if (bound !== undefined) clearTimeout(bound) }
    }
    /** By handle, invocations from another actor whose turn this object's storage refused, not yet stored: since when,
     *  and whether their caller has heard `Unavailable`. */
    private readonly refusedInvokes = new Map<string, { readonly since: number; told: boolean }>()
    /** The invocation whose turn the storage refused first, not yet stored: every other wire to this actor waits behind
     *  it (`HeldBehind`). Kept in memory: an eviction lets the actor's wires go on in any order. */
    private refusedFirst: string | undefined
    /** An invocation from another actor whose turn is refused (its sender's outbox sends it again): past the refused-turn
     *  bound from its first refusal here, its caller is sent `Unavailable` (`StoreRefused`, `ran: true`), once, as on
     *  memory, SQLite and Cluster; it is still tried (decision 481). A send that fails is made again at the next
     *  refusal. (Kept in memory: an eviction meanwhile starts the bound again.) */
    private async boundRefused(name: string, wire: Extract<Wire, { t: "invoke" }>, error: unknown): Promise<void> {
      const r = this.refusedInvokes.get(wire.handle) ?? { since: Date.now(), told: false }
      this.refusedInvokes.set(wire.handle, r)
      if (r.told) return
      const wait = refusedTurnWaitIn(await this.functionContext().catch(() => undefined))
      const waited = Date.now() - r.since
      if (waited < wait) return
      const detail = `the store refused its turn for ${waited} ms (RefusedTurnWait ${wait} ms): ${error instanceof Error ? error.message : String(error)}; it is still tried`
      // (not awaited: the turn's refusal goes back to its sender meanwhile; a caller that is this actor gets it after)
      r.told = true
      void this.send(wire.replyTo, { t: "end", handle: wire.handle, exit: unavailableExit("actor", name.slice(0, name.indexOf("/")), { _tag: "StoreRefused", detail }, true), toCaller: true })
        .catch((e) => { r.told = false; console.error(`${name}: telling a caller its refused invocation is Unavailable failed (tried again at the next refusal): ${e instanceof Error ? e.message : String(e)}`) })
    }
    /** An invocation whose turn the storage has refused for the refused-turn bound, its caller still waiting: the caller
     *  hears `Unavailable` (`StoreRefused`, `ran: true`), once, and is done with; the invocation is still tried
     *  (decision 481). */
    private refusedTooLong(name: string, wire: Extract<Wire, { t: "invoke" }>, error: unknown, waited: number, bound: number): void {
      const waiter = this.waiters.get(wire.handle)
      if (waiter === undefined) return
      this.waiters.delete(wire.handle)
      const detail = `the store refused its turn for ${waited} ms (RefusedTurnWait ${bound} ms): ${error instanceof Error ? error.message : String(error)}; it is still tried`
      waiter.end({ t: "end", handle: wire.handle, exit: unavailableExit("actor", name.slice(0, name.indexOf("/")), { _tag: "StoreRefused", detail }, true), toCaller: true })
    }
    // ------------------------------------------------------------------ the rest of the client API (ticket 15)
    /** Whether the actor this object is named for exists: an argument key's always does; a created one once created
     *  (whether or not it could start), as `call` decides. */
    private async exists(name: string): Promise<boolean> {
      if (name.slice(name.indexOf("/") + 1).startsWith("arg:") || this.host) return true
      for (const k of ["hostParts", "host", "created"]) if ((await this.state.storage.get(k)) !== undefined) return true
      return false
    }
    /** A submitted invocation's record, if this object keeps one under the handle. */
    private async readReceipt(handle: string): Promise<ReceiptRecord | undefined> {
      const stored = await this.state.storage.get<StoredWire<{ readonly wire: Wire }>>(receiptKey(handle))
      return stored === undefined ? undefined : (await this.withWire<{ readonly wire: Wire }>(receiptKey(handle), stored)).wire as unknown as ReceiptRecord
    }
    /** What `sends` answer submitted invocations, added to a write (`entries`) of their records: each element under
     *  the next number, the end once (after it, nothing more); `receipt`, a submission being applied, gets its record.
     *  What to tell those attached once the write is stored. (Under the lock.) */
    private async receiptWrites(sends: ReadonlyArray<{ readonly to: Address; readonly wire: Wire }>, entries: Record<string, unknown>,
      receipt?: Submission): Promise<ReadonlyArray<Heard>> {
      const records = new Map<string, ReceiptRecord>()
      if (receipt) records.set(receipt.handle, firstRecord(receipt))
      const changed = new Set<string>(receipt ? [receipt.handle] : [])
      const heard: Array<Heard> = []
      for (const o of sends) {
        if (o.to.kind !== "client" || !isReceipt(o.to)) continue
        const h = o.to.id
        const r = records.get(h) ?? await this.readReceipt(h)
        // (no record here, or one already ended: nothing to keep, as a client gone or an element after the end)
        if (r === undefined || r.end !== undefined) continue
        if (o.wire.t === "element") {
          // (kept in index order, each once: one ahead of a gap waits in the record for it, one kept already is a
          // re-send, decision 462; one without its index is a defect, not kept)
          if (o.wire.i === undefined) { console.error(`${this.named ?? "an object"}: an element toward the receipt ${h} without its index in its stream (decision 462): not kept`); continue }
          const got = arrive<unknown>({ next: r.n, ...(r.ahead !== undefined ? { ahead: r.ahead } : {}) }, o.wire.i, o.wire.value)
          if (got === undefined) continue
          const { ahead: _ahead, ...rest } = r
          let next: ReceiptRecord = { ...rest, n: got.state.next, ...(got.state.ahead !== undefined ? { ahead: got.state.ahead } : {}) }
          got.ready.forEach((v, k) => {
            const i = next.n - got.ready.length + k
            storeRecord(entries, receiptElKey(h, i + 1), v)
            heard.push({ handle: h, element: v, i })
          })
          // (the element its held end waited for: the end follows it)
          if (next.held !== undefined && next.n >= next.held.count) {
            const { held, ahead: _a, ...done } = next
            next = this.receiptEnd(entries, h, done, held.exit)
            heard.push({ handle: h, end: held.exit, n: next.n })
          }
          records.set(h, next)
        } else if (o.wire.t === "end") {
          if (r.held !== undefined && o.wire.count !== undefined) continue
          const exit = o.wire.exit ?? INTERRUPT
          // (an end that arrived before every element it counts: held until they have, decision 462)
          if (o.wire.count !== undefined && r.n < o.wire.count) { records.set(h, { ...r, held: { exit, count: o.wire.count } }); changed.add(h); continue }
          // (one with no count, an interruption the receiving side makes, is heard at once: what waited goes with it)
          const { ahead: _ahead, held: _held, ...rest } = r
          records.set(h, this.receiptEnd(entries, h, rest, exit))
          heard.push({ handle: h, end: exit, n: r.n })
        } else continue
        changed.add(h)
      }
      for (const h of changed) storeRecord(entries, receiptKey(h), records.get(h))
      return heard
    }
    /** A submitted invocation's record given its end, and the deadline of its deletion, the retention on (ticket 32):
     *  its mark added to the write, and the alarm set for it (before the write, as for a kept end). */
    private receiptEnd(entries: Record<string, unknown>, handle: string, r: ReceiptRecord, exit: WireExit): ReceiptRecord {
      const until = Date.now() + (r.retention ?? retention)
      entries[receiptDueKey(until, handle)] = 1
      this.collectEndsAt(until)
      return { ...r, end: exit, until, endedAt: Date.now() }
    }
    /** Those attached to submitted invocations, by handle: told each element and the end as they are stored. */
    private readonly attached = new Map<string, Set<{ readonly element: (v: unknown, i: number) => void; readonly end: (exit: WireExit, n: number) => void }>>()
    private tell(heard: ReadonlyArray<Heard>): void {
      for (const x of heard) {
        const listeners = this.attached.get(x.handle)
        if (!listeners) continue
        for (const l of [...listeners]) { if (x.end !== undefined) l.end(x.end, x.n ?? 0); else l.element(x.element, x.i ?? 0) }
        if (x.end !== undefined) this.attached.delete(x.handle)
      }
    }
    /** A submission: the invocation, and its record, kept with the snapshot that applies it; answered its handle (and
     *  refused, 500, if the storage refuses them: then nothing of it is kept). */
    private async submit(name: string, method: string, argument: unknown, idempotencyKey?: string, asked?: number, keyed = false): Promise<Response> {
      const [actor] = name.split("/")
      const m = methodOf(impls.get(actor!)!.definition, method)
      const handle = `rcpt-${Idempotency.fresh()}`
      const key = idempotencyKey ?? Idempotency.fresh()
      await this.deliver(name, { t: "invoke", handle, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key, replyTo: { kind: "client", id: handle }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {}) },
        undefined, { handle, method, key, at: Date.now(), retention: retentionFor(asked, retention, maxRetention) })
      return new Response(JSON.stringify({ handle }), { headers: { "content-type": "application/json" } })
    }
    /** A re-attachment: `{"found":true}`, the elements kept so far, then the rest and the end as they come (NDJSON,
     *  encoded, as `call` answers). A handle this object keeps no record of (never submitted, or past its deadline,
     *  deleted yet or not: decided by the deadline, as on every provider), or one of another method, is answered
     *  `{"notFound":true}`, which the Worker ends with
     *  `ReceiptNotFound`, as on every provider (ticket 32). The re-attached caller interrupting it (aborting its
     *  request, as `call`'s caller does) interrupts the invocation. With a `bound` (ms: an attach over HTTP, decision
     *  517, `AtBound`), one still waiting when it passes is answered `{"left":true}` and ended here, its invocation
     *  running on: leaving is this answer, and the request's abort that follows finds it left, so no second message
     *  (a `/detach` before the abort, whose order the runtime broke as a stream's answer ended) decides it. */
    private attach(name: string, method: string, handle: string, signal: AbortSignal, bound?: number): Response {
      const line = (v: unknown) => new TextEncoder().encode(JSON.stringify(v) + "\n")
      let listener: { readonly element: (v: unknown, i: number) => void; readonly end: (exit: WireExit, n: number) => void } | undefined
      const forget = () => { if (listener) this.attached.get(handle)?.delete(listener) }
      // (one that left at its bound: its abort is no interruption; `over`, its answer has ended, by its end or leaving)
      let leftQuietly = false, over = false
      let leaving: ReturnType<typeof setTimeout> | undefined
      const since = Date.now()
      signal.addEventListener("abort", () => { if (leaving !== undefined) clearTimeout(leaving); forget(); if (!leftQuietly) this.stopPersistently(() => this.interrupt(name, handle)) })
      return new Response(new ReadableStream<Uint8Array>({
        start: (c) => this.serial(async () => {
          const r = await this.readReceipt(handle)
          if (r === undefined || r.method !== method || (r.until !== undefined && r.until <= Date.now())) { c.enqueue(line({ notFound: true })); c.close(); return }
          c.enqueue(line({ found: true }))
          // (each line numbered by its element's index, `n`, as `call`'s and `fncall`'s are, and the end with the count, so
          // the Worker's port passes each on once, in order, reading the record again from its start as it reconnects)
          for (const [k, v] of await this.state.storage.list<StoredWire<{ readonly wire: Wire }>>({ prefix: receiptElPrefix(handle) }))
            c.enqueue(line({ element: (await this.withWire<{ readonly wire: Wire }>(k, v)).wire, n: Number(k.slice(receiptElPrefix(handle).length)) - 1 }))
          if (r.end !== undefined) { c.enqueue(line({ ...r.end, n: r.n })); c.close(); return }
          // (registered under the lock: no element is stored between what was read and what it is told)
          const l = { element: (v: unknown, i: number) => { try { c.enqueue(line({ element: v, n: i })) } catch { forget() } }, end: (exit: WireExit, n: number) => { if (over) return; over = true; if (leaving !== undefined) clearTimeout(leaving); try { c.enqueue(line({ ...exit, n })); c.close() } catch { /* gone */ } } }
          listener = l
          const set = this.attached.get(handle) ?? new Set()
          set.add(l)
          this.attached.set(handle, set)
          // (its bound, from when this object took the request: left, the invocation running on)
          if (bound !== undefined && !signal.aborted) leaving = setTimeout(() => {
            if (over) return
            over = true; leftQuietly = true; forget()
            try { c.enqueue(line({ left: true })); c.close() } catch { /* gone */ }
          }, Math.max(0, bound - (Date.now() - since)))
        }),
        cancel: forget
      }), { headers: { "content-type": "application/x-ndjson" } })
    }
    /** A cancel (ticket 70): the submitted invocation interrupted, as its re-attached caller going away interrupts it
     *  (`stopInvocation`), answered once its end is stored, with whether this cancel ended it and its end. Its record read,
     *  and a listener for its end registered, under the lock, as `attach` does: no end is stored between them. An end
     *  stored already is answered at once, nothing interrupted; a handle this object keeps no record of, or one of
     *  another method, is no invocation of the receipt (`NOT_SUBMITTED`), as `attach` treats it. */
    private async cancel(name: string, method: string, handle: string): Promise<Response> {
      this.named ??= name
      const answer = (c: Cancelled) => new Response(JSON.stringify(c), { headers: { "content-type": "application/json" } })
      let ended: Promise<WireExit> | undefined
      const before = await this.serial(async (): Promise<WireExit | "none" | undefined> => {
        const r = await this.readReceipt(handle)
        if (r === undefined || r.method !== method) return "none"
        if (r.end !== undefined) return r.end
        ended = new Promise<WireExit>((resolve) => {
          const set = this.attached.get(handle) ?? new Set()
          set.add({ element: () => {}, end: (exit) => { resolve(exit) } })
          this.attached.set(handle, set)
        })
        return undefined
      })
      if (before === "none") return answer(NOT_SUBMITTED)
      if (before !== undefined) return answer(cancelledOf(true, endJsonOf(before)))
      await this.stopInvocation(name, handle)
      return answer(cancelledOf(false, endJsonOf(await ended!)))
    }
    /** A call triggered at a time (`triggerAt`, from a function's implementation or the Worker): kept as a timer of this
     *  object, whose alarm delivers it to the actor (after an eviction or a restart too), with its key, as an actor's
     *  own timers are (ticket 17). Refused, as an async `call` is, for a created id never created (undefined); else
     *  answered with its timer's id (ticket 71: `freshTimerId()`, kept with the timer, which `/timerCancel` names). */
    // (`keyed`: the key is the one its caller gave: the timer's invoke is marked so when it fires, ticket 141)
    private async triggerAt(name: string, method: string, argument: unknown, idempotencyKey: string | undefined, at: number, keyed = false): Promise<string | undefined> {
      if (!(await this.exists(name))) return undefined
      const timer = freshTimerId()
      const [actor, ...rest] = name.split("/")
      const m = methodOf(impls.get(actor!)!.definition, method)
      const wire: Wire = { t: "invoke", handle: `ext-${Idempotency.fresh()}`, method, argument: argument === undefined ? encode(m.schemas.argument, undefined) : argument, key: idempotencyKey ?? Idempotency.fresh(), replyTo: { kind: "void" }, ...(keyed && idempotencyKey !== undefined ? { scope: "" } : {}) }
      this.named ??= name
      await this.serial(async () => {
        // (the object's name stored with it: an alarm waking the object evicted delivers it here, under that name)
        if ((await this.readName()) === undefined) { const entries: Record<string, unknown> = {}; storeName(entries, name); await this.commit(entries) }
        await this.schedule({ kind: "actor", actor: actor!, key: rest.join("/") }, wire, at, timer)
      })
      return timer
    }
    /**
     * A timed trigger's cancel (ticket 71), in the actor's object that keeps it: the timer with id `timer`, an invoke of
     * `method` to this object's actor, dropped from the stored list (its key and its parts, in one delete), answered
     * `{cancelled: true}` once the storage has the removal; `{cancelled: false}` when no such timer is listed (its alarm
     * moved it to the outbox, so it fired; cancelled before; never made; or another method's). Under the lock the alarm
     * moves due timers under (`alarmRun`), so exactly one of them takes it: a cancel either drops it before the move or
     * finds it gone. The alarm is left as it is: should it wake for the dropped timer, it finds nothing due and is set
     * again for the earliest left (as after any run).
     */
    private async cancelActorTimer(name: string, method: string, timer: string): Promise<Response> {
      const answer = (c: TimerCancelled) => new Response(JSON.stringify(c), { headers: { "content-type": "application/json" } })
      return answer(await this.serial(async (): Promise<TimerCancelled> => {
        for (const [k, stored] of await this.state.storage.list<StoredWire<Timer>>({ prefix: "timer:" })) {
          const t = await this.withWire<Timer>(k, stored)
          if (t.timer !== timer) continue
          if (t.to.kind !== "actor" || `${t.to.actor}/${t.to.key}` !== name || t.wire.t !== "invoke" || t.wire.method !== method) return TIMER_NOT_PENDING
          await this.commit({}, [k, ...partKeysOf(k, stored)])
          return TIMER_CANCELLED
        }
        return TIMER_NOT_PENDING
      }))
    }
    /**
     * A function's timed trigger cancelled (ticket 71), in its home (`timerHomeName`) or, `here`, in the function object
     * that keeps it: its home sends it on to the object its record names (one Effect code there triggered); else the
     * call kept here (`ftrig:`) with that timer's id, of function `fn`, is dropped in one delete under the lock its
     * alarm makes it due under (`fnAlarm`), and answered as an actor's timer is (`cancelActorTimer`).
     */
    private async cancelFnTimer(fn: string, timer: string, here: boolean): Promise<Response> {
      const answer = (c: TimerCancelled) => new Response(JSON.stringify(c), { headers: { "content-type": "application/json" } })
      const keeper = here ? undefined : await this.state.storage.get<string>(timerHomeKey(timer))
      if (keeper !== undefined && keeper !== this.state.id?.toString()) {
        if (this.env.SHEM.idFromString === undefined) throw new Error("the SHEM binding cannot make an id from its text (idFromString)")
        const r = await this.env.SHEM.get(this.env.SHEM.idFromString(keeper)).fetch("https://shem/fntimerCancel", { method: "POST", body: JSON.stringify({ fn, timer, here: true }) })
        if (!r.ok) throw new Error(`the function object keeping the timer ${timer} answered ${r.status} to its cancel`)
        return answer(await r.json() as TimerCancelled)
      }
      return answer(await this.serial(async (): Promise<TimerCancelled> => {
        for (const [k, stored] of await this.state.storage.list<StoredWire<FnTrigger>>({ prefix: "ftrig:" })) {
          const t = await this.withWire<FnTrigger>(k, stored)
          if (t.timer !== timer) continue
          if (t.wire.t !== "call" || t.wire.name !== fn) return TIMER_NOT_PENDING
          await this.commit({}, [k, ...partKeysOf(k, stored)])
          this.triggeredWith.delete(t.wire.handle)
          return TIMER_CANCELLED
        }
        return TIMER_NOT_PENDING
      }))
    }
    /** An invocation a caller outside interrupts (a call it awaits, or a submitted one not yet ended): its actor is sent
     *  the end, as a caller going away sends it. */
    private async interrupt(name: string, handle: string): Promise<void> {
      this.named ??= name
      if (handle.startsWith("rcpt-")) {
        const r = await this.readReceipt(handle)
        if (r !== undefined && r.end === undefined) await this.stopInvocation(name, handle)
        return
      }
      // (an invocation this object still has, attached or not: a caller that heard interruption, its object lost and
      // restored meanwhile, interrupts it too, rather than leave it running unheard; one kept and not yet applied is
      // dropped, `dropKept`)
      if (!this.waiters.has(handle)) { await this.dropKept(handle); await this.restore(); if (this.host?.callerOf(handle) === undefined) return }
      await this.stopInvocation(name, handle)
    }
    /** By handle: the lease of the caller over a request that opened a call here, until it is kept with the call. */
    private readonly leasing = new Map<string, string>()
    private leasesLooked = false
    private leaseCheckDue: number | undefined
    private leaseArmed = false
    /** A lease renewed (in its own object, `leaseObject`): its time kept, and an alarm that deletes it once it has gone
     *  unrenewed `END_KEPT`. */
    private async renewLease(): Promise<Response> {
      const now = Date.now()
      await this.state.storage.put("leaseAt", now)
      if (!this.leaseArmed) { this.leaseArmed = true; await this.alarmAtMost(now + END_KEPT).catch(() => { this.leaseArmed = false }) }
      return new Response("ok")
    }
    /** When a lease was last renewed: `null`, never (or deleted); `undefined`, its object could not be read. */
    private async leaseAt(lease: string): Promise<number | null | undefined> {
      try {
        const r = await this.env.SHEM.get(this.env.SHEM.idFromName(leaseObject(lease))).fetch("https://shem/leaseAt", { method: "POST", body: "{}" })
        if (!r.ok) { void r.body?.cancel(); return undefined }
        const at = await r.json() as unknown
        return typeof at === "number" ? at : null
      } catch { return undefined }
    }
    /** Once per load, at once: the leases of the calls kept here looked at (none read for a call whose caller is
     *  attached). */
    private lookAtLeases(): void {
      if (this.leasesLooked) return
      this.leasesLooked = true
      this.leaseCheckAt(Date.now(), false)
    }
    /** The leases looked at again at `due` (from memory; `persist`, from the alarm too, should this object be evicted
     *  first). */
    private leaseCheckAt(due: number, persist = true): void {
      if (this.leaseCheckDue !== undefined && this.leaseCheckDue <= due) return
      this.leaseCheckDue = due
      setTimeout(() => { if (this.leaseCheckDue === due) void this.checkLeases().catch((e) => { console.error(e) }) }, Math.max(0, due - Date.now()) + 1)
      if (persist && !this.alarming) this.armAtMost(due + 1)
    }
    /** Each call kept here whose caller over a request is not attached: its caller's lease read; one unrenewed for
     *  `CALLER_LEASE` (or, never renewed, the caller not attached that long) is the caller gone, and the call is fenced
     *  (`fence`); else it is looked at again as the lease would lapse. A caller that attaches again meanwhile keeps its
     *  call. */
    private async checkLeases(): Promise<void> {
      this.leaseCheckDue = undefined
      const leases = await this.state.storage.list<string>({ prefix: "clease:" })
      if (leases.size === 0) return
      const now = Date.now()
      let next = Infinity
      for (const [k, lease] of leases) {
        const h = k.slice("clease:".length)
        if (this.waiters.has(h)) {
          // (attached, while elements are kept for it: looked at again, from the alarm too, so that should the object
          // be reset and its caller gone with it, nothing keeps them for ever)
          if (((await this.readCount(h))?.held ?? 0) > 0 || (this.runs.get(h)?.replay.items.length ?? 0) > 0) next = Math.min(next, now + CALLER_LEASE)
          continue
        }
        const fn = (await this.state.storage.get(fnCallKey(h))) !== undefined
        // (when the object first found the caller not attached, kept (`awayKey`), so an eviction does not restart it)
        let since = await this.awayStamp(h)
        if (since === undefined) { since = now; await this.state.storage.put(awayKey(h), now); this.awayStamps.set(h, now) }
        const at = lease === "" ? null : await this.leaseAt(lease)
        // (its lease's object not read: looked at again later, never fenced for that)
        if (at === undefined) { next = Math.min(next, now + CALLER_RENEW); continue }
        const ref = at ?? since
        if (now - ref >= CALLER_LEASE) {
          // (the actor restored only now, to fence its invocation: a lease looked at wakes nothing, so a restored actor's
          // asks still go with the first turn it stores. An invocation the actor no longer has, ended without an end to
          // its caller (one its caller interrupted), is not fenced: its lease is no longer kept)
          if (!fn) { await this.restore(); if (this.host?.callerOf(h) === undefined) { if (this.host !== undefined) await this.serial(() => this.commit({}, [k])).catch((e) => { console.error(e) }); continue } }
          await this.fence(h, fn)
          continue
        }
        next = Math.min(next, ref + CALLER_LEASE)
      }
      if (next !== Infinity) this.leaseCheckAt(next)
    }
    /** The call `handle` fenced, its caller gone (its lease lapsed): as its caller stopping it, so a run is interrupted
     *  and forgotten, an invocation interrupted and its record collected, and what was kept for the caller deleted, its
     *  producer going on; a stop refused is tried again from memory. */
    private async fence(handle: string, fn: boolean): Promise<void> {
      const name = this.named
      console.error(`${name ?? "a function object"}: the caller of ${handle} is gone (its lease unrenewed ${CALLER_LEASE} ms): its call is fenced`)
      const stop = fn ? () => this.fnReceive({ t: "end", handle, toCaller: false }) : name === undefined ? undefined : () => this.stopInvocation(name, handle)
      if (stop === undefined) return
      try { await stop() } catch { this.stopPersistently(stop); return }
      // (an invocation's record collected, as on Cluster, once its interruption is applied (not still kept to apply,
      // `cstop:`): its count, its lease and its mark go, and the elements kept for its caller after, from the alarm,
      // `purge`; a caller that resumes hears interruption, and nothing it missed)
      if (!fn && !(await this.isStopped(handle))) {
        await this.serial(async () => {
          const puts: Record<string, unknown> = (await this.anyUnder(replayPrefix(handle))) ? { [purgeKey(replayPrefix(handle))]: 1 } : {}
          const c = await this.readCount(handle)
          await this.commit(puts, [leaseKey(handle), elementCountKey(handle), awayKey(handle), ...(c?.check !== undefined ? [releaseKey(c.check, handle)] : [])])
          this.elementCounts.delete(handle)
          this.awayStamps.set(handle, null)
          this.leasing.delete(handle)
        }).catch((e) => { console.error(e) })
        if (!this.alarming) this.armAtMost(Date.now() + 1)
      }
    }
    /** An invocation its caller stops: its end delivered, or, where the storage refuses that turn, the stop kept
     *  (`cstop:`, a small write of its own) and applied from the alarm, soon, and after an eviction too (`retryStops`).
     *  Only a stop that cannot be kept either fails, so its sender sends it again. Its caller, gone, is let go at once
     *  (`letGoStopped`). */
    private async stopInvocation(name: string, handle: string): Promise<void> {
      // (its invoke, if kept and not yet applied, dropped first: interrupted before it began, `dropKept`)
      try { await this.dropKept(handle); await this.deliver(name, { t: "end", handle, toCaller: false }) } catch (e) {
        try { await this.state.storage.put(stopKey(handle), 1) } catch { throw e }
        console.error(`${name}: an interruption's turn was refused; kept, and applied from the alarm: ${e instanceof Error ? e.message : String(e)}`)
        if (!this.alarming) this.armAtMost(Date.now() + TRIGGER_RETRY)
      }
      await this.letGoStopped(handle).catch((e) => { console.error(`${name}: letting go of a caller that stopped its invocation was refused (it is let go once away ${END_HOLD} ms): ${e instanceof Error ? e.message : String(e)}`) })
    }
    /** The invoke of `handle` kept before its first turn (`keptTriggerKey`, ticket 125) and not yet applied, deleted
     *  under the lock: its caller stopped it before it began, so no later try (a reconnect's, the alarm's) applies it
     *  with its caller gone. Whether one was dropped. One being delivered here now (`opening`: its turn under way, or
     *  waiting for room) is not dropped: it is applied first, and the interruption after it ends it, as on memory. */
    private dropKept(handle: string): Promise<boolean> {
      return this.serial(async () => {
        if (this.opening.has(handle)) return false
        const k = keptTriggerKey(handle)
        const stored = await this.state.storage.get<object>(k)
        if (stored === undefined) return false
        await this.commit({}, [k, ...partKeysOf(k, stored)])
        return true
      })
    }
    /** The caller of `handle` stopped its invocation (interrupted it, or went away): it reads nothing more, so nothing
     *  more is held for it, what was kept for it is deleted (`purge`), and a turn waiting for room for it goes on at once,
     *  as on every provider (`shem/internal/bounds.ts`); not after `END_HOLD`, which is for a caller cut off that may
     *  come back. (Before, a stop applied left its elements counted: a turn waiting for room for it, an element sent
     *  before the stop, waited `END_HOLD`.) */
    private async letGoStopped(handle: string): Promise<void> {
      await this.serial(async () => {
        const c = await this.readCount(handle)
        if (c === undefined || c.off) return
        const next: Count = { n: c.n, off: true, held: 0, chars: 0 }
        const puts: Record<string, unknown> = { [purgeKey(replayPrefix(handle))]: 1 }
        storeCount(puts, handle, next)
        await this.commit(puts, [awayKey(handle), ...(c.check !== undefined ? [releaseKey(c.check, handle)] : [])])
        this.elementCounts.set(handle, next)
        this.awayStamps.set(handle, null)
      })
      this.roomChanged()
      if (!this.alarming) this.armAtMost(Date.now() + 1)   // (the purge)
    }
    /** The stops kept (`cstop:`) applied, each by its end's turn (one this actor no longer serves is dropped). Whether any
     *  is still kept: `true`, one refused again (tried again `TRIGGER_RETRY` on, as a refused trigger is); `"room"`, only
     *  ones waiting for room for a caller's elements, tried again once that room has come (`awaitRoom`). (One waiting
     *  for room was tried again every 200 ms, the actor restored and the turn undone each time, for as long as 15 minutes
     *  while a caller was away: audit 6, finding 14.) */
    private async retryStops(): Promise<boolean | "room"> {
      let left = false, room = false
      this.named ??= await this.readName()
      const name = this.named
      for (const k of (await this.state.storage.list({ prefix: "cstop:" })).keys()) {
        const handle = k.slice("cstop:".length)
        try {
          await this.restore()
          // (one this actor does not serve: its invoke, if kept and not yet applied, dropped with it, `dropKept`)
          if (name === undefined || this.host?.callerOf(handle) === undefined) { await this.dropKept(handle); await this.state.storage.delete(k); continue }
          await this.deliver(name, { t: "end", handle, toCaller: false }, undefined, undefined, undefined, false)
        } catch (e) {
          if (isNoRoom(e)) { room = true; this.awaitRoom(k, e instanceof NoRoom ? e.need : undefined, () => this.retryKeptSoon()); continue }
          left = true; console.error(`${name}: a kept interruption was refused again: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      return left ? true : room ? "room" : false
    }
    /** `stop` (an interruption from a caller going away, which nothing sends again) tried again from memory, backing off
     *  from 50 ms to 5 s, while the object refuses even to keep it (`cstop:`). */
    private stopPersistently(stop: () => Promise<void>, tries = 0): void {
      void stop().catch((e) => {
        console.error(e)
        setTimeout(() => this.stopPersistently(stop, tries + 1), Math.min(5000, 50 * 2 ** Math.min(tries, 7)))
      })
    }
  }

  /**
   * The Worker's side of the client API, as a provider over the actors' objects, for `Http.handler` (ticket 15): the
   * Worker serves Http.handler's own routes and wire by running Http.handler over it, so they are answered as on every
   * other provider. A creation is an `init` to a new object; a call opens its invocation in the actor's object
   * (`/call`, the Worker choosing its handle) and reads its answers there, sending what the caller sends it (`/feed`)
   * and its interruption (`/interrupt`); a submission is kept in the actor's object (`/submit`) and re-attached there
   * (`/attach`); a trigger at a time is a timer in the actor's object (`/triggerAt`).
   *
   * `inRun`: the provider of a function object's implementations (ticket 17). An operation whose object is lost
   * mid-answer (the fetch fails, or its answer is cut off before its end) then runs the function call again
   * (`CurrentRun`), rather than answering interruption, as the Worker answers its caller outside.
   */
  // (`lease`: the liveness lease its calls are opened under, renewed while any is open: one per Worker request, one per
  // function object's load; without one, a call's caller is taken as gone once cut off `CALLER_LEASE`)
  const workerProvider = (env: Env, inRun = false, lease?: Lease): Provider & { readonly served: (f: FunctionService) => FunctionService } => {
    const post = (name: string, path: string, body: unknown, signal?: AbortSignal) =>
      env.SHEM.get(env.SHEM.idFromName(name)).fetch(`https://shem${path}`, { method: "POST", body: JSON.stringify(body), ...(signal ? { signal } : {}) })
    const nameOf = (id: { readonly actor: string; readonly key: string }) => `${id.actor}/${id.key}`
    const flows = (m: { readonly schemas: { readonly emits: Schema.Top; readonly receives: Schema.Top } }) => m.schemas.emits.ast._tag !== "Never" || m.schemas.receives.ast._tag !== "Never"
    /** An argument as the wire carries it (encoded), or nothing for one that takes or leaves out none. */
    const encoded = (schema: Schema.Top, argument: unknown) => takesNothingOf(schema) || (argument === undefined && mayBeLeftOut(schema)) ? undefined : toJson(schema, argument)
    /** The function call running this operation, if any (in a function object). */
    const run: Effect.Effect<Option.Option<{ readonly lost: () => void }>> = inRun ? Effect.serviceOption(CurrentRun) : Effect.succeed(Option.none())
    /** A call (an Effect or a Channel) made with what runs it known. */
    const withRun = (streams: boolean, make: (lost: (() => void) | undefined) => unknown): never =>
      (streams ? Ch.unwrap(Effect.map(run, (r) => make(Option.getOrUndefined(r)?.lost) as Ch.Channel<unknown, unknown, unknown, unknown, unknown, unknown>))
        : Effect.flatMap(run, (r) => make(Option.getOrUndefined(r)?.lost) as Effect.Effect<unknown, unknown>)) as never
    /** A request to objects: its failure a defect, or, within a function call, a lost object (no answer at all): the
     *  call runs again. */
    const request = <A>(f: () => Promise<A>): Effect.Effect<A> => Effect.flatMap(run, (r) => Effect.callback<A>((resume) => {
      f().then((a) => resume(Effect.succeed(a)), (e) => {
        if (Option.isSome(r) && e instanceof LostObject) r.value.lost()   // (this run is interrupted; nothing more)
        else resume(Effect.die(e instanceof LostObject ? e.reason : e))
      })
    }))
    /** Acks for objects, batched: those queued for one object in one turn of the event loop go in one request (`/ack`),
     *  sent before that turn ends (so before the end that prompted one reaches the caller, and the request can end),
     *  each answered once it has, with whether the object took it; kept in `pendingAcks` from the moment they are
     *  queued, so the Worker's request is let go only once they are answered (`keepAcks`). */
    const queued = new Map<string, Array<{ readonly ack: Ack; readonly done: (ok: boolean) => void }>>()
    const acker = (name: string, ack: Ack): Promise<boolean> => sendAck(() => new Promise<boolean>((done) => {
      let q = queued.get(name)
      if (q === undefined) {
        const batch: Array<{ readonly ack: Ack; readonly done: (ok: boolean) => void }> = []
        q = batch
        queued.set(name, batch)
        queueMicrotask(() => {
          queued.delete(name)
          // (one the object refuses is sent again, backing off, up to 5 tries, about 1.5 s: then its port is told, and
          // sends what its caller has had again later; an end's, lost, leaves what it would have deleted to its
          // collection, `END_HOLD` on)
          const send = async (): Promise<boolean> => {
            for (let tries = 0; ; tries++) {
              const ok = await post(name, "/ack", { name, acks: batch.map((b) => b.ack) }).then((r) => { void r.body?.cancel(); return r.ok }, () => false)
              if (ok || tries >= 4) return ok
              await new Promise((r) => setTimeout(r, 100 * 2 ** tries))
            }
          }
          void send().catch(() => false).then((ok) => { for (const b of batch) b.done(ok) })
        })
      }
      q.push({ ack, done })
    }))
    /** A fetch whose failure (no answer at all) is a lost object. */
    const reach = async (name: string, path: string, body: unknown): Promise<Response> => {
      // (an exception the object itself threw comes back marked remote, and is no loss, unless it says to retry: a reset)
      try { return await post(name, path, body) } catch (e) { throw lostOrNot(e) }
    }
    /** An invocation in the actor's object `name`, under `handle`: `open` asks for its answers (NDJSON: elements, then
     *  the end, encoded), decoded through the method's Schemas; what the caller sends it goes in order once it is open.
     *  `lost`: what to do when the object is lost before the end (no answer, or one cut off); without it, the call
     *  ends interrupted. */
    // (`reopen`: how to reconnect once the actor's object is lost before the end)
    const port = (d: ActorDefinitionBase<any, any, any>, method: string, name: string, handle: string, open: (signal: AbortSignal, key: string | undefined, bound?: number, keyed?: boolean) => Promise<Response>, lost: (() => void) | undefined,
      reopen: { readonly reopen: (signal: AbortSignal, bound?: number) => Promise<Response>; readonly ack?: (a: Omit<Ack, "handle">) => Promise<boolean>; readonly missing?: () => WireExit; readonly appliesBound?: true }): InvocationPort =>
      portOf(methodOf(d, method).schemas, method, name, open, lost, {
        feed: (value) => post(name, "/feed", { name, handle, value }),
        stop: () => post(name, "/interrupt", { name, handle }),
        ...reopen
      })
    /** `port`, for any call: its Schemas, what it is (`method`, for what is logged), the object it runs in (`name`),
     *  and how what the caller sends it (`feed`, encoded) and its interruption (`stop`) reach that object. */
    const portOf = (schemas: { readonly result: Schema.Top; readonly error: Schema.Top; readonly emits: Schema.Top; readonly receives: Schema.Top }, method: string, name: string,
      // (`keyed`: the key is the one its caller gave, decision 714)
      open: (signal: AbortSignal, key: string | undefined, bound?: number, keyed?: boolean) => Promise<Response>, lost: (() => void) | undefined,
      ops: { readonly feed: (value: unknown) => Promise<unknown>; readonly stop: () => Promise<unknown>
        /** (an attach) The object applies an attach's bound (decision 517, `AtBound`): `open` and `reopen` are given
         *  what is left of it, and the object's `{"left":true}` ends the call as one that left, the invocation running
         *  on. Leaving is that one answer: no message beside the request's end decides it. */
        readonly appliesBound?: true
        /** Reconnect to the invocation once its object was lost before its end (evicted, reset): its answers from now on.
         *  Elements, each numbered by its index (`n`), are passed on exactly once each, from one run (`{"run": id}`),
         *  a receipt's record read again from its start among them. Without it, a call lost ends interrupted
         *  (or runs `lost`). */
        readonly reopen?: (signal: AbortSignal, bound?: number) => Promise<Response>
        /** Tell the object (batched with others to it, `acker`) what its caller has had: elements (`n`, every
         *  `ACK_EVERY`), so it no longer holds them for a reconnect; or its end (`end`), so it no longer keeps it.
         *  Whether the object took it. */
        readonly ack?: (a: Omit<Ack, "handle">) => Promise<boolean>
        /** A re-attachment's: the end its caller hears when the object keeps no record of it (`{"notFound":true}`). */
        readonly missing?: () => WireExit }): InvocationPort => {
      const m = { schemas }
      const controller = new AbortController()
      let opened: Promise<unknown> = Promise.resolve()
      let sent: Promise<unknown> = Promise.resolve()
      /** Told once the invocation applied an element its caller sent (`InvocationPort.start`'s `applied`, ticket 111):
       *  its object's answer to it ends once it has (`/feed`, answered once the turn handling it is stored; `/fn`,
       *  answered once stored, its body ending once the run takes it), each in the order sent. One whose request or
       *  answer fails is lost, as before, and counts applied, so its caller is not held for it. */
      let onApplied: () => void = () => {}
      /** The elements sent whose answers have not yet ended, in order (`onApplied` told as each ends). */
      let applying: Promise<unknown> = Promise.resolve()
      /** Its caller has heard its end (the call's, or interruption once torn): an interruption after is moot. */
      let finished = false
      /** Its caller read an element (`InvocationPort.read`): set by `start`. */
      let onRead: () => void = () => {}
      /** The call's interruption sent where it runs (`stop`), and sent again, backing off from 100 ms to 5 s, however
       *  long the object refuses it, until the object takes it: applied, or kept to apply (`cstop:`, from its alarm, or
       *  as the call would next run), so no run of it goes on unheard once its object has it; the Worker's request is
       *  kept alive meanwhile (`sendAck`). (It was sent 5 times, about 1.5 s, then given up: an object refusing those,
       *  without the request-signal flag, left the later run going on unheard, audit 5, finding 7.) */
      const stopped = (): void => {
        void sendAck(async () => {
          for (let attempt = 0; ; attempt++) {
            const ok = await ops.stop().then((r) => { const res = r as Response | undefined; void res?.body?.cancel(); return res === undefined || res.ok }, () => false)
            if (ok) return true
            await new Promise((r) => setTimeout(r, Math.min(5000, 100 * 2 ** Math.min(attempt, 6))))
          }
        })
      }
      return {
        start: (events, key, keyed) => {
          let ended = false
          onApplied = events.applied ?? (() => {})
          // (its caller's lease renewed while it is open)
          const release = lease?.hold() ?? (() => {})
          const end = (exit: WireExit) => {
            release()
            if (ended) return
            ended = true
            finished = true
            let mapped: WireExit
            // (an end that does not decode ends the call `Unavailable`, as on every provider, ticket 13)
            try { mapped = mapExit(exit, m.schemas, fromJson) } catch (e) {
              console.error(`the end of ${method} does not decode: ${String(e)}`)
              const fn = name.startsWith("the function object of ")
              mapped = unavailableExit(fn ? "function" : "actor", fn ? method : name.slice(0, name.indexOf("/")), { _tag: "EndUndecodable", method, detail: String(e) }, true)
            }
            events.end(mapped)
          }
          /** The elements passed on to the caller so far, and the run they came from (a function call's: a run of it
           *  after an eviction is another, whose elements need not be the same). */
          let delivered = 0, unacked = 0
          let run: string | undefined
          /** The elements the caller has read (`taken`, of the numbered ones passed on, whose lines' lengths are
           *  `lengths`, oldest first), and whether the object asked for an acknowledgement while the caller had read
           *  nothing new (`asked`: the next it reads is acknowledged at once). Only what the caller has read is
           *  acknowledged, so the object holds what the caller holds unread, and its run or turn waits for the caller,
           *  as on every provider (`shem/internal/bounds.ts`). */
          let taken = 0, asked = false
          const lengths: Array<number> = []
          // (an attach over HTTP with a bound, which its object applies, `appliesBound`: what is left of it, from now)
          const atBound = ops.appliesBound === true ? events.atBound : undefined
          atBound?.take()
          const leaveAt = atBound === undefined ? undefined : Date.now() + atBound.bound
          const boundLeft = (): number | undefined => leaveAt === undefined ? undefined : Math.max(0, leaveAt - Date.now())
          onRead = () => {
            if (taken >= delivered) return
            taken++
            unacked += lengths.shift() ?? 0
            // (every `ACK_EVERY` elements read, or `ACK_CHARS` of them, or at once when asked: the object holds only
            // what its caller may yet miss or has not read, and a run waiting for room goes on)
            if (asked || taken % ACK_EVERY === 0 || unacked >= ACK_CHARS) {
              asked = false
              unacked = 0
              wanted = taken
              acknowledge()
            }
          }
          /** The caller cannot be given one run's elements, each once, then its end: it missed one, or the run it heard
           *  from was lost and another ran. Its call ends interrupted, as a caller's whose call was lost, and the call is
           *  interrupted where it runs, as by a caller going away (its request to the object aborted, and its
           *  interruption sent, `stopped`): no run goes on unheard. */
          const torn = (why: string) => {
            console.error(`${name}: ${method}'s caller ends interrupted, and so is the call: ${why}`)
            finished = true
            controller.abort()
            stopped()
            end(INTERRUPT)
          }
          /** What the object has taken acknowledgement of (`acked`, elements below it), and what the caller has had that
           *  is to be acknowledged (`wanted`): sent one at a time, and, refused or lost, sent again, backing off from
           *  100 ms to 5 s, until the call ends (a run waiting for room with its caller attached waited for ever on one
           *  lost). */
          let acked = 0, wanted = 0, acking = false, ackDelay = 0
          const acknowledge = (): void => {
            if (ops.ack === undefined || acking || ended || wanted <= acked) return
            acking = true
            const n = wanted, of = run
            void ops.ack({ n, ...(of !== undefined ? { run: of } : {}) }).then((ok) => {
              acking = false
              if (ok) { acked = Math.max(acked, n); ackDelay = 0; acknowledge(); return }
              ackDelay = Math.min(5000, Math.max(100, ackDelay * 2))
              setTimeout(acknowledge, ackDelay)
            })
          }
          /** How many times in a row its object was lost and it reconnected; since when it has not reached its object
           *  (the loss, until a reconnect is answered; 0 while it has reached it); and how long it was away before that,
           *  since its last element (a reconnect answered and cut off at once, again and again, is away all along). */
          let tries = 0
          let since = 0
          let awayBefore = 0
          /** How long it has been away from its object since its last element, of its mid-call bound. */
          const away = (): number => awayBefore + (since === 0 ? 0 : Date.now() - since)
          const fn = name.startsWith("the function object of ")
          /** The object did not answer a request within the bound, or could not be reached again in the reconnects'
           *  time: the request is aborted (which the object takes for the call's interruption, if it ever reads it), and
           *  the caller hears `Unavailable`, the call perhaps run. */
          const notStarted = (detail: string): void => {
            console.error(`${name}, for ${method}: ${detail}; its caller hears Unavailable`)
            controller.abort()
            end(unconfirmedExit(fn ? "function" : "actor", fn ? method : name.slice(0, name.indexOf("/")), detail))
          }
          /** Its object lost mid-call and not reached again within the mid-call bound (`MID_CALL_BOUND`): its caller hears
           *  `Unavailable`, and the call goes on where it runs, as one whose caller went away without interrupting it.
           *  A caller that has had elements of the call hears interruption instead, as one whose run was lost after it
           *  had an element does on every provider: the call had started, and its caller cannot be given that run's end
           *  (stream-bounds.mjs SB-CF7). */
          const unreached = (): void => {
            const detail = `its Durable Object, lost mid-call, could not be reached again in ${Math.round(away() / 1000)} s (${tries} tries), its mid-call bound (${Math.round(midCallBound / 100) / 10} s)`
            if (delivered === 0) return notStarted(detail)
            console.error(`${name}, for ${method}: ${detail}, after ${delivered} element(s); its caller hears interruption`)
            controller.abort()
            end(INTERRUPT)
          }
          const unanswered = () => notStarted(`its Durable Object did not answer within ${START_BOUND / 1000} s, its first-call bound${tries > 0 ? `, after it was lost and ${tries} reconnect(s)` : ""}`)
          // (lost before its end, not interrupted by its caller: reconnected to it, as a receipt is re-attached, so its
          // caller hears its real end; within a function call, the call runs again instead)
          const cut = async (): Promise<void> => {
            if (lost && !controller.signal.aborted && !ended) { ended = true; release(); lost(); return }
            if (ops.reopen === undefined || controller.signal.aborted || ended) return end(INTERRUPT)
            if (since === 0) since = Date.now()
            // (backing off while the object is still away; past the mid-call bound, it cannot be reached: `unreached`)
            if (away() >= midCallBound) return unreached()
            await new Promise((r) => setTimeout(r, Math.min(5000, 50 * 2 ** Math.min(tries++, 7), Math.max(0, midCallBound - away()))))
            if (controller.signal.aborted || ended) return end(INTERRUPT)
            if (away() >= midCallBound) return unreached()
            const again = ops.reopen(controller.signal, boundLeft())
            opened = again.catch(() => undefined)
            return read(again)
          }
          const read = async (answer: Promise<Response>): Promise<void> => {
            let r: Response
            // (its answer awaited until the first-call bound, or, reconnecting, until the mid-call bound: `undefined` past it)
            let timer: ReturnType<typeof setTimeout> | undefined
            const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), since === 0 ? START_BOUND : Math.max(0, midCallBound - away())) })
            try {
              const a = await Promise.race([answer, late])
              if (a === undefined) return ended || controller.signal.aborted ? undefined : since === 0 ? unanswered() : unreached()
              r = a
            } catch (e) { return lostOrNot(e) instanceof LostObject ? cut() : end(INTERRUPT) } finally { if (timer !== undefined) clearTimeout(timer) }
            if (r.status !== 200 || !r.body) { console.error(`${name} answered ${r.status} to ${method}: ${await r.text()}`); return end(INTERRUPT) }
            // (its object reached again: the time away so far is kept, until an element, so a reconnect answered and cut
            // off at once does not start the bound over)
            if (since !== 0) { awayBefore += Date.now() - since; since = 0 }
            const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
            let rest = ""
            for (;;) {
              let chunk: ReadableStreamReadResult<string>
              try { chunk = await reader.read() } catch { return cut() }
              const { done, value } = chunk
              const lines = (rest + (value ?? "")).split("\n")
              rest = done ? "" : lines.pop() ?? ""
              for (const l of lines) {
                if (l.trim() === "") continue
                const o = JSON.parse(l) as { element?: unknown; n?: number; run?: string } & WireExit
                const header = o as { readonly run?: unknown; readonly _tag?: unknown; readonly ack?: unknown }
                // (asked by a run or turn waiting for room: what the caller has had acknowledged now)
                // (what it has read, or, if it has read nothing new, the next it reads)
                if (header.ack === true && header._tag === undefined && !("element" in o)) {
                  if (taken > wanted) { unacked = 0; wanted = taken; acknowledge() } else { asked = true; acknowledge() }
                  continue
                }
                // (a re-attachment's: the object keeps its record, or none, ticket 32)
                const kept = o as { readonly found?: unknown; readonly notFound?: unknown }
                if (kept.found === true && header._tag === undefined) { events.found?.(); continue }
                // (left at its bound, where the object serves it, decision 517: the invocation runs on, nothing more heard)
                if ((o as { readonly left?: unknown }).left === true && header._tag === undefined) {
                  if (ended) return
                  if (atBound === undefined) return end(INTERRUPT)
                  ended = true; finished = true; release()
                  return atBound.left()
                }
                if (kept.notFound === true && header._tag === undefined) {
                  if (ended) return
                  ended = true; finished = true; release()
                  return events.end(ops.missing?.() ?? INTERRUPT)
                }
                if (typeof header.run === "string" && header._tag === undefined) {
                  // (another run than the one whose elements the caller has: only if it has none yet)
                  if (run !== undefined && header.run !== run && delivered > 0) return torn(`its run was lost after ${delivered} element(s), and it ran again`)
                  run = header.run
                  continue
                }
                if ("element" in o) {
                  // (every element line carries its number, its index in its stream: one without is a defect, not passed
                  // on, decision 462)
                  if (typeof o.n !== "number") { console.error(`${name}: an element of ${method} without its index in its stream (decision 462): not passed on`); continue }
                  // (had already: the object still holds it, so it has not taken an acknowledgement of it; all the
                  // caller has had is acknowledged again, so a run waiting for room goes on; a record read again from its
                  // start, a receipt's, gives those its caller had again)
                  if (o.n < delivered) { if (o.n < acked) acked = o.n; acknowledge(); continue }
                  if (o.n > delivered) return torn(`it missed element ${delivered}`)
                  let v: unknown
                  try { v = fromJson(m.schemas.emits, o.element) } catch (e) { console.error(`an element of ${method} does not decode: ${String(e)}`); return end(INTERRUPT) }
                  if (!ended) {
                    // (acknowledged once its caller reads it, `onRead`)
                    delivered++; tries = 0; awayBefore = 0
                    lengths.push(l.length)
                    events.element(v)
                  }
                } else {
                  const { n, run: _run, ...exit } = o
                  if (typeof n === "number" && n > delivered) return torn(`it missed element(s) ${delivered} to ${n - 1}`)
                  void ops.ack?.({ end: true }).catch(() => undefined)
                  return end(exit as WireExit)
                }
              }
              if (done) return cut()   // (an answer cut off before its end)
            }
          }
          const answer = open(controller.signal, key, boundLeft(), keyed)
          opened = answer.catch(() => undefined)
          void read(answer).catch(() => end(INTERRUPT))
        },
        // (it tells each element applied, `onApplied`: its caller sends one only while the invocation has room for it)
        applies: true,
        size: (v) => { try { return sizeOf(toJson(m.schemas.receives, v)) } catch { return 0 } },
        send: (v) => {
          const value = toJson(m.schemas.receives, v)
          sent = sent.then(() => opened).then(() => ops.feed(value)).then((r) => {
            const answer = r as Response | undefined
            applying = applying.then(() => answer?.text()).catch(() => {}).finally(() => onApplied())
          }, (e) => { console.error(e); applying = applying.finally(() => onApplied()) })
        },
        read: () => { onRead() },
        // (its request to the object aborted at once, which the object takes for the interruption: once the caller
        // outside has gone away the runtime may cancel what the Worker sends after; and, while it does not, sent too,
        // until the object takes it, `stopped`)
        interrupt: () => {
          if (finished) return
          controller.abort()
          void sent.then(() => opened).then(stopped, stopped)
        },
      }
    }
    const unsupported = (what: string) => Effect.die(new Error(`the Cloudflare Worker cannot ${what}`))
    /**
     * A function the Worker serves at `/fn/<name>` (ticket 23), as `Http.handler` takes it: `f`'s definition, each call
     * run in a function object of its own (`shem.fn/<digest of "http:<handle>">`), kept there as an actor's call is
     * (decision 395), its answers streamed back (`/fncall`), what the caller sends it and its interruption sent there
     * (`/fn`, each element numbered, as an actor's outbox numbers them). The caller's idempotency key is the call's.
     */
    const served = (f: FunctionService): FunctionService => {
      const d = f.definition, sc = d.schemas
      /** One call's port: its handle, its function object, its call wire (the argument encoded) and its elements. */
      const portFor = (argument: unknown): InvocationPort => {
        const handle = `hf-${Idempotency.fresh()}`
        let object = fnObjectName(`http:${handle}`)
        let seq = 0
        // (`keyed`: a key its caller gave, so the call is one per key in its function's table, in the one object that
        // keeps it, `fnKeyedObjectName`: decision 1042)
        const wire = (key: string | undefined, keyed: boolean): Wire => ({ t: "call", handle, name: d.name, argument: toJson(sc.argument, argument), key: key ?? Idempotency.fresh(), replyTo: { kind: "client", id: handle }, ...(keyed ? { scope: "" } : {}) })
        return portOf(sc, d.name, `the function object of ${d.name}`, async (signal, key, _bound, keyed) => {
          const once = keyed === true && key !== undefined
          if (once) object = fnKeyedObjectName(d.name)
          return post(await object, "/fncall", { wire: wire(key, once), ...(lease !== undefined ? { lease: lease.id } : {}) }, signal)
        }, undefined, {
          // (answered once the run takes it, `taken`: what the call holds of its caller's input, ticket 111)
          feed: async (value) => post(await object, "/fn", { wire: { t: "element", handle, value, toCaller: false }, seq: ++seq, taken: true }),
          stop: async () => post(await object, "/fn", { wire: { t: "end", handle, toCaller: false } }),
          // (its object lost mid-call: reconnected to the call it keeps, the run under way or one it starts again from the
          // start, with its key, fed again what was sent: the caller hears exactly one run's elements, or, where the run
          // it heard from was lost after an element, interruption, the call going on)
          reopen: async (signal) => post(await object, "/fnattach", { handle }, signal),
          ack: (a) => object.then((o) => acker(o, { handle, ...a }))
        })
      }
      // (suspended: each run of the call is a call of its own, under a fresh handle)
      return { definition: d, call: (argument) => flows(d) ? Ch.suspend(() => channelCall(portFor(argument))) as never : Effect.suspend(() => effectCall(portFor(argument))) }
    }
    return {
      served,
      // A call of a function made with a key its caller gave, by Effect code in a function object or the Worker
      // (decision 1042): sent as a `/fn/<name>` route sends one, to the one object that keeps its function's table of
      // calls by key (`fnKeyedObjectName`, scope ""), so the same key while it runs attaches, after its end hears the
      // kept end, and nothing runs again. Run there by the implementation built there under its name (an
      // implementation is not sent between objects), as the route's calls are.
      callOnce: (f, argument) => served(f).call(argument),
      // a function call from the Worker's `/fn/<name>` routes (ticket 23), or triggered at a time (ticket 21): see
      // `served`, and the triggered calls kept in a function object of their own
      // (kept in its timer's home, `timerHomeName`, ticket 71: a function object of its own, named by the timer's id, so
      // its cancel reaches it from the reference; answered with that id)
      // (`keyed`: the key its caller gave, so the call is one per key in its function's table: kept in the one object that
      // keeps that table, `fnKeyedObjectName`, its home pointing there, as for a timer Effect code in a function object
      // set, decision 1042)
      triggerFunction: (f, argument, at, key, keyed) => request(async () => {
        const handle = `ft-${Idempotency.fresh()}`
        const timer = freshTimerId()
        const wire: Wire = { t: "call", handle, name: f.definition.name, argument, key, replyTo: { kind: "void" }, ...(keyed === true ? { scope: "" } : {}) }
        if (keyed === true) {
          const keeper = await fnKeyedObjectName(f.definition.name)
          const home = await reach(await timerHomeName(timer), "/timerHome", { timer, keeper: String(env.SHEM.idFromName(keeper)) })
          if (!home.ok) throw new Error(`the home of the timer ${timer} refused to record it: ${home.status}`)
          const kept = await reach(keeper, "/fntrigger", { wire, at: at.getTime(), timer })
          if (!kept.ok) throw new Error(`a function object refused a call of ${f.definition.name} triggered at a time: ${kept.status}`)
          return timer
        }
        const r = await reach(await timerHomeName(timer), "/fntrigger", { wire, at: at.getTime(), timer })
        if (!r.ok) throw new Error(`a function object refused a call of ${f.definition.name} triggered at a time: ${r.status}`)
        return timer
      }),
      // a timed trigger dropped where it is kept (ticket 71): an actor's in its object; a function's in its home, which
      // sends it on to the function object that keeps it where another does
      cancelTimer: (target, timer) => request(async (): Promise<TimerCancelled> => {
        if ("fn" in target) {
          const r = await reach(await timerHomeName(timer), "/fntimerCancel", { fn: target.fn, timer })
          if (!r.ok) throw new Error(`the home of the timer ${timer} refused its cancel: ${r.status}`)
          const c = await r.json()
          if (!isTimerCancelled(c)) throw new Error(`the home of the timer ${timer} answered its cancel with ${JSON.stringify(c)}`)
          return c
        }
        const name = nameOf({ actor: target.actor, key: respelled(impls.get(target.actor)?.definition, target.key) })
        const r = await reach(name, "/timerCancel", { name, method: target.method, timer })
        if (!r.ok) throw new Error(`${name} refused the cancel of the timer ${timer}: ${r.status}`)
        const c = await r.json()
        if (!isTimerCancelled(c)) throw new Error(`${name} answered the cancel of the timer ${timer} with ${JSON.stringify(c)}`)
        return c
      }),
      platform: "cloudflare",
      // (the implementation the Worker hosts of a type, for the inspection routes that read it, ticket 511: `?modes`)
      implementationOf: (actor) => impls.get(actor) as never,
      // (the account REST API's listing, ticket 65: a failure is the route's 500, said in the Worker's log)
      list: (actor, page) => Effect.tapCause(Effect.promise(() => listActors(env, actor, page)), (cause) => Effect.sync(() => console.error(`listing ${actor}'s actors failed:`, Cause.pretty(cause)))),
      // (one actor's object, or every object the account REST API lists: ticket 67; a failure is the route's 500)
      calls: (scope) => Effect.tapCause(Effect.promise(() => listCalls(env, scope)), (cause) => Effect.sync(() => console.error("listing the calls kept failed:", Cause.pretty(cause)))),
      // (one actor, from its object's storage, ticket 66: `null` there is none)
      inspect: (actor, key) => request(async () => {
        const name = nameOf({ actor, key: respelled(impls.get(actor)?.definition, key) })
        const r = await reach(name, "/inspect", { name })
        if (!r.ok) throw new Error(`${name} refused to be inspected: ${r.status}`)
        return ((await r.json()) as Inspected | null) ?? undefined
      }),
      host: () => unsupported("host actors from a request"),
      register: () => unsupported("register functions"),
      // a creation: an init to a new object (recorded there before its start is tried, as a created actor's is)
      start: (actor, how) => request(async () => {
        if (!("create" in how)) {
          if (!(await (await reach(nameOf(how.id), "/exists", { name: nameOf(how.id) })).json() as boolean)) throw new Error(`no actor ${nameOf(how.id)}`)
          return how.id
        }
        const ctor = (how.definition ?? impls.get(actor)!.definition).constructorSchema
        const id = { actor, key: `create:${Idempotency.fresh()}` } as ActorId<string>
        const r = await reach(nameOf(id), "/create", { name: nameOf(id), argument: toJson(ctor, how.create) })
        if (!r.ok) throw new Error(`${nameOf(id)} refused its creation: ${r.status}`)
        return id
      }),
      client: (d, id) => ((message: { readonly _tag: string; readonly argument: unknown }) => {
        const m = methodOf(d, message._tag)
        const name = nameOf(id)
        return withRun(flows(m), (lost) => {
          const handle = `ext-${Idempotency.fresh()}`
          const p = port(d, message._tag, name, handle, (signal, key, _bound, keyed) =>
            post(name, "/call", { name, method: message._tag, argument: encoded(m.schemas.argument, message.argument), key, ...(keyed === true ? { keyed: true } : {}), handle, numbered: true, ...(lease !== undefined ? { lease: lease.id } : {}) }, signal), lost,
            // (its object lost mid-call: reconnected to the invocation it restores, which goes on from its snapshot)
            { reopen: (signal) => post(name, "/reattach", { name, handle }, signal), ack: (a) => acker(name, { handle, ...a }) })
          return flows(m) ? channelCall(p) : effectCall(p)
        })
      }) as never,
      call: (name) => unsupported(`call the function ${name} by name (its /fn/<name> routes call functions in function objects)`) as never,
      registry: unsupported("list what it serves"),
      resolve: () => Effect.void,
      submit: (d, id, message, key, asked, keyed) => request(async () => {
        const name = nameOf(id)
        const r = await reach(name, "/submit", { name, method: message._tag, argument: encoded(methodOf(d, message._tag).schemas.argument, message.argument), key, ...(keyed === true ? { keyed: true } : {}), ...(asked !== undefined ? { retention: asked } : {}) })
        if (!r.ok) throw new Error(`${name} refused a submission: ${r.status}`)
        return ((await r.json()) as { handle: string }).handle
      }),
      attach: (d, method, handle, id) => {
        const m = methodOf(d, method)
        if (id === undefined) return flows(m) ? Ch.fromEffect(unsupported(`attach to ${handle} without its receipt's actor`)) : unsupported(`attach to ${handle} without its receipt's actor`)
        const name = nameOf(id)
        return withRun(flows(m), (lost) => {
          // (with what is left of its bound, an attach over HTTP's, which the object applies: decision 517, `AtBound`)
          const open = (signal: AbortSignal, bound?: number) => post(name, "/attach", { name, method, handle, ...(bound !== undefined ? { bound } : {}) }, signal)
          // (its object lost mid-answer: attached again, the record read from its start)
          const p = port(d, method, name, handle, (signal, _key, bound) => open(signal, bound), lost, { reopen: open, missing: () => receiptNotFound(id, method, handle), appliesBound: true })
          return flows(m) ? channelCall(p) : effectCall(p)
        })
      },
      // (ticket 70: in the actor's object, which keeps the receipt's record: interrupted there, answered once its end is
      // stored)
      cancel: (_d, method, handle, id) => {
        if (id === undefined) return unsupported(`cancel ${handle} without its receipt's actor`)
        return request(async () => {
          const name = nameOf(id)
          const r = await reach(name, "/cancel", { name, method, handle })
          if (!r.ok) throw new Error(`${name} refused a cancel: ${r.status}`)
          return await r.json() as Cancelled
        })
      },
      // (fire and forget: answered once its actor has the invocation, as `Prefer: respond-async`; at a time, once its
      // actor's object keeps it as a timer, which its alarm delivers, after an eviction too)
      trigger: (d, id, message, at, key, keyed) => request(async () => {
        const name = nameOf(id)
        const argument = encoded(methodOf(d, message._tag).schemas.argument, message.argument)
        if (at !== undefined) {
          const r = await reach(name, "/triggerAt", { name, method: message._tag, argument, key, ...(keyed === true ? { keyed: true } : {}), at: at.getTime() })
          if (!r.ok) throw new Error(`${name} refused a call triggered at a time: ${r.status}`)
          // (its timer's id, ticket 71)
          return ((await r.json()) as { readonly timer: string }).timer
        }
        const r = await reach(name, "/call", { name, method: message._tag, argument, key, ...(keyed === true ? { keyed: true } : {}), async: true })
        if (r.status !== 202) throw new Error(`${name} refused a triggered call: ${r.status}`)
      })
    }
  }
  /** A `/fn/` request whose caller went away while it waited for the functions Layer. */
  class GoneAway extends Error {}
  /** A `/fn/` request that waited `FUNCTIONS_WAIT` for a functions Layer still building. */
  class StillBuilding extends Error {}
  /** The function a `/fn/<name>` path names, as its route reads it (left as written where it does not decode). */
  const fnNameOf = (path: string) => { const raw = path.slice(4).split("/")[0] ?? ""; try { return decodeURIComponent(raw) } catch { return raw } }
  /** How long a `/fn/` request waits for a functions Layer whose build was deferred to a request (ticket 22); then it is
   *  answered `Unavailable` `NotStarted`, `ran: false` (503; the build goes on, and a later request is served once it has
   *  finished). */
  const FUNCTIONS_WAIT = 30_000
  /** Http.handler over the Worker's provider: the actors' routes, and the functions' (`/fn/<name>`) once they are known. */
  // (`inspection`: the inspection routes' verifier for the request's `env`, `inspectionOf`)
  const handlerOf = (provider: ReturnType<typeof workerProvider>, functions: ReadonlyMap<string, FunctionService>, inspection: Http.Verifier | undefined): Http.Handler => {
    const fns = [...functions.values()].map(provider.served)
    const make = Http.handler as (...ds: ReadonlyArray<unknown>) => Effect.Effect<Http.Handler, never, ShemProvider.ShemProvider>
    const ctx = fns.reduce((c, f) => Context.add(c, fnKey(f.definition.name), f), Context.make(ShemProvider.ShemProvider, provider as Provider))
    return Effect.runSync(Effect.provideContext(make(...[...impls.values()].map((a) => a.definition), ...fns.map((f) => f.definition), ...(inspection === undefined ? [] : [{ inspection }])), ctx as Context.Context<ShemProvider.ShemProvider>))
  }
  /** By environment: the handler for every route but `/fn/` (it needs no function: an actor's function calls run in
   *  function objects, which build the functions Layer themselves), at once; and the one serving `/fn/` too, once the
   *  functions Layer has built (at startup, or on the first `/fn/` request, ticket 22). */
  const handlers = new WeakMap<Env, { readonly actors: Http.Handler; readonly provider: ReturnType<typeof workerProvider>; all?: Promise<Http.Handler> }>()
  const handlersOf = (env: Env) => {
    let h = handlers.get(env)
    if (h === undefined) {
      const provider = workerProvider(env)
      h = { provider, actors: handlerOf(provider, catalog ?? new Map(), inspectionOf(env)) }
      if (catalog !== undefined) h.all = Promise.resolve(h.actors)
      handlers.set(env, h)
    }
    return h
  }
  // (a build that fails is tried again on the next `/fn/` request, as an object builds it again)
  // (the build runs in the request that began it, which other `/fn/` requests wait on: workerd cancels what a request
  // left running once it has completed, and the continuations of a promise resolved from a request that has, so a build
  // whose request went first (its caller gone, or `FUNCTIONS_WAIT` passed) never ended, and every later request waited
  // `FUNCTIONS_WAIT` for it and was answered 503. Its request is held until it ends (`waitUntil`), and, let go before
  // that, `leave` forgets it, so the next request builds again in its own; one built since is served at once)
  const functionsHandler = (env: Env, ctx: { waitUntil(promise: Promise<unknown>): void } | undefined): { readonly all: Promise<Http.Handler>; readonly leave: () => void } => {
    const h = handlersOf(env)
    if (h.all === undefined && catalog !== undefined) h.all = Promise.resolve(handlerOf(h.provider, catalog, inspectionOf(env)))
    if (h.all !== undefined) return { all: h.all, leave: () => {} }
    let ended = false
    const all = (async () => {
      const built = await Effect.runPromiseExit(catalogOf(h.provider))
      if (Exit.isFailure(built)) throw buildError(built.cause)
      catalog ??= built.value
      return handlerOf(h.provider, catalog, inspectionOf(env))
    })()
    h.all = all
    void all.then(() => { ended = true }, () => { ended = true; if (h.all === all) h.all = undefined })
    if (ctx !== undefined && typeof ctx.waitUntil === "function") ctx.waitUntil(all.catch(() => undefined))
    return { all, leave: () => { if (!ended && h.all === all) h.all = undefined } }
  }
  const worker = {
    /**
     * `POST /call { actor, key, method, argument }`: the invocation's exit.
     * Every other request: Shem's `Http.handler` routes, answered by
     * Http.handler itself (200, 422, 409; NDJSON for streams and for methods
     * that receive; creation, receipts), so `Http.provider` reaches these
     * actors from Effect code with the whole client API. Either honours an
     * `Idempotency-Key` header.
     */
    async fetch(request: Request, env: Env, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
      return keepAcks(await serve(request, env, makeLease(env), ctx), ctx)
    }
  }
  /** Acks the Worker sends an object (`/ack`: elements passed on, an end read), until each
   *  is answered: a request's response is let go (its `waitUntil`) only once those sent while it was served are done,
   *  so the runtime does not cancel an ack as the request ends (an ack lost leaves only what it would delete, kept until
   *  collected). */
  const pendingAcks = new Set<Promise<unknown>>()
  const sendAck = (ack: () => Promise<boolean>): Promise<boolean> => {
    const p: Promise<boolean> = Promise.resolve().then(ack).catch(() => false).finally(() => { pendingAcks.delete(p) })
    pendingAcks.add(p)
    return p
  }
  /** `response`, with the request kept alive (`ctx.waitUntil`) until its body has ended and the acks pending then are
   *  answered. */
  const keepAcks = (response: Response, ctx: { waitUntil(promise: Promise<unknown>): void } | undefined): Response => {
    if (ctx === undefined || typeof ctx.waitUntil !== "function") return response
    const settled = () => Promise.allSettled([...pendingAcks])
    if (response.body === null) { ctx.waitUntil(settled()); return response }
    let finish!: () => void
    ctx.waitUntil(new Promise<void>((r) => { finish = r }).then(settled))
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      pull: async (c) => {
        let next: ReadableStreamReadResult<Uint8Array>
        try { next = await reader.read() } catch (e) { finish(); c.error(e); return }
        if (next.done) { c.close(); finish() } else c.enqueue(next.value)
      },
      cancel: (reason) => { finish(); return reader.cancel(reason) }
    })
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
  }
  /** The 202 answering a triggered call, as `Http.handler` answers it (`Preference-Applied: respond-async`, and the
   *  time kept echoed in `Trigger-At`). */
  // (with a `Trigger-At`, its timer's reference as the body and its id in `Shem-Timer`, ticket 71)
  /** A call's end on the Worker's own routes, answered with the status and headers core's one mapping gives it (decision
   *  635: `endStatus`, as `Http.handler`, which serves every other route, answers it), the body `Http.handler`'s. */
  const answerEnd = (end: EndJson) => {
    const { status, headers } = endStatus(end)
    return new Response(JSON.stringify("result" in end ? end.result ?? null : end), { status, headers: { "content-type": "application/json", ...headers } })
  }
  const accepted = (at: Date | undefined, timer?: TimerRef) => new Response(timer === undefined ? "null" : JSON.stringify(timer), {
    status: 202, headers: { "content-type": "application/json", "preference-applied": "respond-async", ...(at !== undefined ? { "trigger-at": at.toISOString() } : {}), ...(timer !== undefined ? { [SHEM_TIMER]: timer.timer } : {}) }
  })
  /** Http.handler over a provider whose calls are opened under `lease` (this request's): `functions`, the functions it
   *  serves too. */
  const leasedHandler = (env: Env, lease: Lease, functions: ReadonlyMap<string, FunctionService>): Http.Handler => handlerOf(workerProvider(env, false, lease), functions, inspectionOf(env))
  // (a request's calls are opened under its own lease, renewed by a timer of that request's while any is open: a
  // Worker's timer runs only in the request that set it)
  const serve = async (request: Request, env: Env, lease: Lease, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> => {
      const path = new URL(request.url).pathname
      // (`Trigger-At` read strictly, as `Http.handler` reads it (`Http.parseRfc3339`): on every POST, one that is none is
      // refused, 400, before anything else, so before a `/fn/` request waits for the functions Layer or is answered its
      // failure, and on the Worker's own `/call` route; a good one is read on a function's route and an actor method's,
      // `/call` among them, and ignored elsewhere)
      const atHeader = request.method === "POST" ? request.headers.get("trigger-at") : null
      const atGiven = atHeader === null ? undefined : Http.parseRfc3339(atHeader)
      if (atHeader !== null && atGiven === undefined) return new Response(JSON.stringify({ error: "Trigger-At is not an RFC 3339 date-time (2026-12-24T09:00:00Z)" }), { status: 400, headers: { "content-type": "application/json" } })
      // (a function's route waits for the functions Layer to build, ticket 22, for at most FUNCTIONS_WAIT, then is answered
      // 503, Unavailable NotStarted, so no caller (Http.provider's trigger waits for its 202) waits for ever on a Layer that
      // never finishes; until it builds, a build that fails is answered its error. Every other route is served at once:
      // none needs a function)
      if (path.startsWith("/fn/") && request.method === "POST") {
        let handle: Http.Handler
        try {
          let timer: ReturnType<typeof setTimeout> | undefined
          const building = functionsHandler(env, ctx)
          await new Promise<Http.Handler>((resolve, reject) => {
            if (request.signal.aborted) return reject(new GoneAway())
            request.signal.addEventListener("abort", () => reject(new GoneAway()), { once: true })
            timer = setTimeout(() => reject(new StillBuilding()), FUNCTIONS_WAIT)
            building.all.then(resolve, reject)
          }).finally(() => { clearTimeout(timer); building.leave() })
          handle = leasedHandler(env, lease, catalog ?? new Map())
        } catch (e) {
          if (e instanceof GoneAway) return answerEnd({ interrupted: true })
          // (the function's call did not start: its functions Layer did not build within FUNCTIONS_WAIT, so it is an
          // Unavailable NotStarted, ran: false, answered by core's mapping, 503, as every 503 is; no Retry-After, which
          // endStatus gives only Exhausted)
          if (e instanceof StillBuilding) return answerEnd(unavailableEnd(new Unavailable(notStartedFields("function", fnNameOf(path), `its functions Layer did not finish building within ${FUNCTIONS_WAIT / 1000} s`))))
          console.error("the functions Layer failed to build:", e)
          return new Response(JSON.stringify({ defect: e instanceof Error ? e.message : String(e) }), { status: 500, headers: { "content-type": "application/json" } })
        }
        return handle(request)
      }
      // (a GET of `/call` too: it is an inspection route's path, the listing of a type named "call", so it reaches
      // Http.handler and its gate, which answers it first, as on every router; only the other methods of `/call` are
      // the Worker's own route below)
      if (path !== "/call" || request.method === "GET") { handlersOf(env); return leasedHandler(env, lease, catalog ?? new Map())(request) }
      // the same statuses as Shem's Http handler: 400 for what does not decode, 404 for what is not there
      // (in Http.handler's words, with its `issues` for what does not decode: every Shem router says the same)
      const refuse = (status: number, error: string, issues?: unknown) => new Response(JSON.stringify(issues === undefined ? { error } : { error, issues }), { status, headers: { "content-type": "application/json" } })
      if (request.method !== "POST") return refuse(405, "use POST /call or POST /<actor>/<key>/<method>")
      let body: { actor: string; key: string; method: string; argument: unknown }
      try { body = await request.json() as typeof body } catch { return refuse(400, "the body is not JSON") }
      if (typeof body !== "object" || body === null) return refuse(400, "the body is not { actor, key, method, argument }")
      const { actor, key: given, method, argument } = body
      const impl = impls.get(actor)
      // a method is one the definition declares (not one of Object's: "constructor", "__proto__")
      if (!impl) return refuse(404, `no actor ${JSON.stringify(actor)}`)
      if (typeof method !== "string" || !Object.hasOwn(impl.definition.methods, method)) return refuse(404, `${actor} has no method ${JSON.stringify(method)}`)
      const m = methodOf(impl.definition, method)
      // (one JSON request cannot carry the elements a method that receives is sent: the Http.handler routes can)
      if (m.schemas.receives.ast._tag !== "Never") return refuse(400, `${method} receives elements while it runs; call it at POST /<actor>/<key>/<method>, whose body is NDJSON`)
      const none = takesNothingOf(m.schemas.argument)
      if (none && argument !== undefined && argument !== null) return refuse(400, `${method} takes no argument`)
      try { if (!none && !(argument === undefined && mayBeLeftOut(m.schemas.argument))) fromJson(m.schemas.argument, argument) } catch { return refuse(400, "the argument does not match the method's Schema", issuesOf(m.schemas.argument, argument ?? null)) }
      // the same constructor argument reaches the same object however its key was spelled
      let key = given
      try { key = canonicalId(impl.definition, { actor, key: given }).key } catch { return refuse(400, "the key does not match the actor's constructor", typeof given === "string" ? keyIssuesOf(impl.definition.constructorSchema, given) : undefined) }
      const name = `${actor}/${key}`
      // (an `Idempotency-Key` the caller gave, not empty, makes the call one per (actor, method, key), decision 714; a
      // key Shem's own client passes on, `Shem-Key`, is the invocation's only)
      const idempotencyKey = request.headers.get("idempotency-key") ?? request.headers.get(SHEM_KEY) ?? undefined
      const keyGiven = (request.headers.get("idempotency-key") ?? "") !== ""
      // (triggered, as an actor method's route triggers it: `Prefer: respond-async`, or a good `Trigger-At`, kept for that
      // time; a method that streams has no triggered calls, 400, not run now in place of then)
      const triggered = /(^|[\s,;])respond-async($|[\s,;=])/i.test(request.headers.get("prefer") ?? "") || atGiven !== undefined
      if (atGiven !== undefined && m.schemas.emits.ast._tag !== "Never") return refuse(400, `${method} streams or receives, so it cannot be triggered`)
      if (triggered && m.schemas.emits.ast._tag === "Never") {
        const object = env.SHEM.get(env.SHEM.idFromName(name))
        const r = atGiven !== undefined
          ? await object.fetch("https://shem/triggerAt", { method: "POST", body: JSON.stringify({ name, method, argument: none ? undefined : argument, key: idempotencyKey, keyed: keyGiven, at: atGiven.getTime() }) })
          : await object.fetch("https://shem/call", { method: "POST", body: JSON.stringify({ name, method, argument: none ? undefined : argument, key: idempotencyKey, keyed: keyGiven, async: true }) })
        if (r.status === 404) return refuse(404, `no actor ${JSON.stringify(actor)} with key ${JSON.stringify(key)}`)
        if (!r.ok) return new Response(JSON.stringify({ defect: atGiven !== undefined ? "the call could not be kept" : "the call could not be sent" }), { status: 500, headers: { "content-type": "application/json" } })
        if (atGiven === undefined) return accepted(undefined)
        // (its timer's reference, ticket 71: the id the actor's object kept it under)
        return accepted(atGiven, timerRefOf({ actor, key, method }, ((await r.json()) as { readonly timer: string }).timer))
      }
      // the caller's going away reaches the object, which interrupts the invocation
      // (its handle `xc-...`: an answer passed on as it is, which no caller reconnects to)
      // (its answer awaited within the first-call bound, `START_BOUND`: past it, the request is aborted and the caller
      // answered Unavailable, as Http.handler answers it, the call perhaps run)
      const giveUp = new AbortController()
      const sent = env.SHEM.get(env.SHEM.idFromName(name)).fetch("https://shem/call", { method: "POST", signal: AbortSignal.any([request.signal, giveUp.signal]), body: JSON.stringify({ name, method, argument: none ? undefined : argument, key: idempotencyKey, ...(keyGiven ? { keyed: true } : {}), handle: `xc-${Idempotency.fresh()}` }) })
      let timer: ReturnType<typeof setTimeout> | undefined
      const answered = await Promise.race([sent, new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), START_BOUND) })]).finally(() => clearTimeout(timer))
      if (answered !== undefined) return answered
      giveUp.abort()
      void sent.then((r) => r.body?.cancel(), () => undefined)
      const gone = new Unavailable(unconfirmedFields("actor", actor, `its Durable Object did not answer within ${START_BOUND / 1000} s, its first-call bound`))
      console.error(`${name} did not answer ${method} within ${START_BOUND / 1000} s, its first-call bound: its caller hears Unavailable`)
      return answerEnd(unavailableEnd(gone))
  }
  // an actor type listed twice (only one would run): the result is not the Worker (checked in the result,
  // not the arguments, so a generic helper's names, not known there, still serve; it throws, too)
  return { ShemActor, worker } as unknown as [TwiceHosted<As>] extends [never] ? { readonly ShemActor: typeof ShemActor; readonly worker: typeof worker }
    : { readonly "an actor type is listed twice": TwiceHosted<As> }
}
