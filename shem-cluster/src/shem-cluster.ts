/**
 * The Effect Cluster `ShemProvider`: actors are cluster entities, so one
 * Shem program runs in one process or sharded across runners.
 *
 * - **An actor is an entity** `Shem/<name>` running the actor's host. Each
 *   activation restores the host from the `Store`, and every wire saves it
 *   (entity memory does not survive passivation or a runner's end).
 * - **Every wire is a persisted message** (`ClusterSchema.Persisted`),
 *   sent fire-and-forget, so entities never wait on each other and a wire
 *   outlives the runner that sent it or was to receive it: the cluster's
 *   message storage delivers it to whichever runner holds the entity next.
 * - **Each wire is applied once.** A wire carries an id. The message
 *   storage drops a second message with the same id (its primary key). The
 *   entity also drops an id it already applied: a runner that ends after
 *   saving but before the cluster recorded the reply gets the message again.
 * - **An outbox.** What a wire makes an actor send is saved with its
 *   snapshot and sent after. A restored actor sends again what was not yet
 *   handed to the cluster, under the same ids, so a runner that ends
 *   between the two loses nothing and sends nothing twice. Hosting an
 *   actor type wakes (`Wake`) each stored actor of it whose outbox holds
 *   sends, and so does taking shards over from a runner that died, for
 *   the actors of those shards, so one nothing else reaches sends them
 *   too; over a store that
 *   cannot list its ids, a turn that sends first saves such a wake of its
 *   own actor in the message storage.
 * - **Functions run in a `ShemFn` entity** per call. Elements and
 *   interruption reach the call wherever it runs. A call cut off by its
 *   runner's end runs again, with the same key, where the cluster sends it
 *   next (at least once, as on SQLite). Its input is answered as it comes
 *   and kept in the `Store` until its `Run` is answered, after its end is
 *   handed over, so a run again gets all of it; the call numbers its own
 *   runs, and a run its receiver hears as interruption is stopped. A function's `triggerAt` from
 *   Effect code is a persisted `RunAt` to its call's entity, delivered at
 *   its time and answered once the call has ended, so it survives a
 *   restart; with no implementation of the function yet, it waits.
 * - **Timers are persisted messages** (`DeliverLater`, Cluster's
 *   `DeliverAt`): delivered at their time, whichever runner holds the
 *   entity. The runner that set one also sends it on time (the cluster
 *   polls for due messages), and the entity fires each timer once. A call
 *   triggered at a time is answered with its timer's id, and Shem's own
 *   record of it (`TimerRecord`) lets a `CancelTimer` to the same entity
 *   drop it atomically against its firing (ticket 71).
 * - **Calls from Effect code wait in a `ShemCall` entity**. The entity
 *   keeps the call's elements and end in the `Store` as they arrive, in
 *   order by their index, and its end once it has every element the end
 *   counts (decision 462). The
 *   caller polls for them, so a streaming method's elements reach it as
 *   they are yielded. A receipt lasts as long as the store, and a caller
 *   whose `ShemCall` moves to another runner polls it there. The caller's
 *   persisted `Open` makes the call's record and then hands the invocation
 *   over, so what comes for a call with no record (collected) is dropped. A
 *   call's record goes once its caller is done with it (`Done`), or, its
 *   caller's process taken as gone (its lease, `~owner/`, unrenewed for
 *   10 s), at once if the call still runs, the invocation interrupted
 *   first, as when a caller goes away (a process only stalled that long
 *   hears interruption, and the invocation was interrupted too), or, if
 *   its end had come, 15 minutes on, so a process only stalled hears the
 *   end when it resumes; unless it was submitted (a receipt's); a receipt
 *   never submitted ends interrupted.
 * - **What a caller holds is bounded** (`shem/internal/bounds.ts`, as on
 *   every provider): the caller saves what it has read (`~read/<handle>`);
 *   an actor's turn that would leave its caller from Effect code holding
 *   more is undone from a snapshot and its message parked by handle, in
 *   the actor's snapshot, with the later messages of its invocation behind
 *   it (an interruption skips the queue), marked (`~roomwait/<handle>`)
 *   until the caller's reads make room and it sends a persisted `Room`.
 * - **Finished work is collected**: creation marks once the actor is saved,
 *   and the message storage's processed messages after `retention`.
 * - **No order between messages** (decision 293): each actor runs one
 *   turn at a time over its own state, and that is the only consistency
 *   promised. A process hands its sends to one entity over one after
 *   another, but after a runner's end a wire may arrive after later ones.
 *   Within one stream toward its caller, the receiver puts them back in
 *   order (decision 462): each element carries its index, each end the
 *   count before it, and a function run's sends that one gives up are
 *   abandoned with it, so no end is sent without an element it counts.
 *
 * `runner` is a socket runner whose cluster state and Shem store share one
 * SQLite file; `host` hosts actors and their functions on one, with an
 * optional HTTP port (see README.md).
 *
 * Limits, kept honest: every runner must host the same actor types and
 * functions; an entity drops a repeated id only
 * among the last 64 it applied (the message storage's primary keys catch
 * the rest for `retention`).
 */
import { refuseUnknownKeys } from "shem/internal/function"
import { callKey } from "shem/provider"
import { refuseNonObject, shown } from "shem/internal/options"
import { guardKeepAlive } from "shem/internal/keep-alive"
import { endToEndHeaders, endToEndRequestHeaders } from "shem/internal/hop-by-hop"
import { Cause, Context, DateTime, Deferred, Duration, Effect, Exit, Fiber, Layer, Option, PrimaryKey, Schedule, Schema, Scope } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { ClusterError, ClusterSchema, DeliverAt, Entity, EntityAddress, MessageStorage, Runner, RunnerAddress, RunnerHealth, Runners, RunnerStorage, ShardId, Sharding, ShardingConfig, Snowflake, SocketRunner, SqlMessageStorage, SqlRunnerStorage } from "effect/cluster"
import { Rpc, RpcSerialization } from "effect/rpc"
import { createServer } from "node:http"
import { execFile, execFileSync } from "node:child_process"
import { readFileSync, readlinkSync } from "node:fs"
import type { Server } from "node:http"
import { Readable } from "node:stream"
import * as NodeClusterSocket from "@effect/platform-node/NodeClusterSocket"
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import * as Reactivity from "effect/reactivity/Reactivity"
import * as Semaphore from "effect/Semaphore"
import * as SqlClient from "effect/sql/SqlClient"
import { sqliteWorker } from "./sqlite-worker.js"
import { classifySqliteError, SqlError } from "effect/sql/SqlError"
import * as Statement from "effect/sql/Statement"
import * as Stream from "effect/Stream"
import { resolve as resolvePath } from "node:path"
import { Http, Idempotency, ShemProvider, Timer } from "shem"
import { pageFrom, stampColumns, stampsOf, storeActors } from "shem/provider"
import { checkTableBounds, type TableBounds } from "shem/provider"
import { emptyTable, FN_END_REFUSED, fnShardOf, fnStartRefused, fnUnconfirmedWhy, keptKey, keptOf, lookup, record, unsafeToRepeat, type CallTable, type FnEnded, type Lookup } from "shem/provider"
import { inspectedOf, type Inspected } from "shem/provider"
import { keptCall, submittedCall, type ListedCall } from "shem/provider"
import { cancelledOf, endJsonOf, NOT_SUBMITTED, type Cancelled } from "shem/provider"
import { freshTimerId, keptRun, TIMER_CANCELLED, TIMER_NOT_PENDING, type TimerCancelled } from "shem/provider"
import type { Leave } from "shem/provider"
import { ActorHost, SnapshotUndecodable, runUnendedWords, unavailableExit, unavailableOf, unconfirmedExit, notStartedExit, CALLER_LEASE, CALLER_RENEW, DEFAULT_LEASE, END_KEPT, callInput, callJson, executeCall, fingerprint, fromJson, hasInputRoom, hasRoom, isImplementation, makeRegistry, mapExit, methodOf, respelled, refusedTurnWaitOf, runAhead, sizeOf, sleepUntil, toJson, AttachFound, AttachLeave, ReceiptNotFound, receiptRetentionMillis, retentionFor, checkRetentions } from "shem/provider"
import type {
  ActorDefinitionBase, ActorId, ActorImpl, ActorsRequired, ActorTypesCalled, Address, AnyActorImpl, AnyMessage, CallInput, DeclaredRequirements,
  Definition, Exit as WireExit, FunctionService, HostSnapshot, Relabelled, HostedTogether, TwiceHosted, HostOptions, Signature, Transport, Wire
} from "shem/provider"

/**
 * The protocol a persisted message was sent at (decision 570): every persisted payload (`Envelope`, `Later`,
 * `TimerCancel`) carries it, and its receiver drops one of another protocol, by name (`behind`), and fails the call it
 * carries at its origin. Optional to decode, so a message of a protocol before it existed (2) is dropped by name too,
 * never refused unseen by Effect Cluster as malformed. Each persisted payload's outer shape, `p` included, is FROZEN
 * (test/protocol-boundary.ts): a change to one makes every message of the protocol before it malformed, which Effect
 * Cluster drops silently.
 */
const P_FIELD = Schema.optionalKey(Schema.Number)
/** A wire on its way to an entity, with the id its receiver applies it once by (the message's primary key). FROZEN. */
class Envelope extends Schema.Class<Envelope>("shem/cluster/Envelope")({ id: Schema.String, wire: Schema.String, p: P_FIELD }) {
  [PrimaryKey.symbol]() { return this.id }
}
/** A wire due later: persisted, and delivered at its time (Cluster's `DeliverAt`). FROZEN. */
class Later extends Schema.Class<Later>("shem/cluster/Later")({ id: Schema.String, wire: Schema.String, at: Schema.DateTimeUtc, p: P_FIELD }) {
  [DeliverAt.symbol]() { return this.at }
  [PrimaryKey.symbol]() { return this.id }
}
const Deliver = Rpc.make("Deliver", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
const DeliverLater = Rpc.make("DeliverLater", { payload: Later }).annotate(ClusterSchema.Persisted, true)
/** The same timer, sent on time by the runner that set it (the persisted copy waits for the cluster's poll for due
 *  messages); the entity fires each timer once, whichever arrives first. */
const Fire = Rpc.make("Fire", { payload: { id: Schema.String, wire: Schema.String, at: Schema.optionalKey(Schema.Number) } })
/** An external call's element or end, for its `ShemCall` entity. */
const Complete = Rpc.make("Complete", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** The caller is done with an external call (it has the end, or went away): unless the call was submitted (its record
 *  backs a receipt), its record goes from the store, now or once its end comes. "interrupted": the entity first tells
 *  the actor, after the invocation it handed over (`Open`). */
const Done = Rpc.make("Done", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/**
 * A call from Effect code, opened by its `ShemCall` entity: the entity saves the call's record, hands the invocation
 * to the actor, and then keeps the message unanswered while the caller's process lives (its lease, `~owner/`): once
 * that process is taken as gone (killed, say, so it never said it was done, or stalled past the lease), the call is
 * fenced (`fence`): a call still running is interrupted and its record collected, as when a caller goes away; an ended
 * call's record is kept `END_HOLD` for a caller that was only stalled, then collected.
 * Answered once the record is collected or marked left (`Done` "left", a stopping provider's). (Ticket 29's fix kept
 * only in the caller's memory what it still had to tell the entity, so a process killed, or one whose stop took over
 * two seconds, left the record for good, its end kept; and a process killed between saving the record and sending the invocation left a record nothing
 * would ever end. Now one persisted message opens the record and sends the invocation, and guards the record.)
 */
const Open = Rpc.make("Open", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** An element a caller from Effect code sends its call (a method that receives): handed to the actor by the call's
 *  `ShemCall` entity, after the invocation (`Open`), in the order sent. */
const Send = Rpc.make("Send", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** An entity's tombstone goes (a `ShemFn`'s, `~fnend/`; a `ShemCall`'s closed record), with what it still kept, once
 *  the message whose life the tombstone outlasts (`Run`, `Open`) has its reply in the message storage: delivered again
 *  before that, the message finds the tombstone and is answered at once, rather than starting over. */
const Settle = Rpc.make("Settle", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** What an external call has received from the `from`-th element on, once there is something (or after a while). */
// (interrupted when the runner stops, at once: not after the cluster's termination timeout; the caller polls again)
// (`open`: its caller has heard that the call opened; one that has not is answered at once once it has)
const Poll = Rpc.make("Poll", { payload: { from: Schema.Number, open: Schema.optionalKey(Schema.Boolean) }, success: Schema.String }).annotate(ClusterSchema.InterruptOnTermination, true)
/** A receipt's attached caller is alive (`reader`, for tracing): its record's owner holds the record past its deadline
 *  for `CALLER_LEASE` from now, ticket 32. Volatile, not persisted: a renewal lost is the next one's to make. */
const Renew = Rpc.make("Renew", { payload: { reader: Schema.String } })
/** A function call, run in its `ShemFn` entity; answered once the call has ended. A runner stopping interrupts it
 *  at once, unanswered: the cluster sends it again to the runner that holds the entity next. */
const Run = Rpc.make("Run", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** An element sent to a function call, or its interruption: saved in the store (`~in/`) and answered at once, so a
 *  call's run again reads its whole input from there, however much it was sent. */
const Input = Rpc.make("Input", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** A function call triggered at a time from Effect code (`Fn.client(F).triggerAt`): persisted, delivered at its time
 *  (Cluster's `DeliverAt`), and answered once the call has ended, so a runner ending before then, or while it runs,
 *  leaves it for the runner that holds its entity next (ticket 14: it ran in its caller's process, and a restart before
 *  its time lost it). */
const RunAt = Rpc.make("RunAt", { payload: Later }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** Sent at a triggered call's time by the runner that set it: the runner holding the call's entity reads its due
 *  messages now, rather than at its next poll, so the call starts on time (as a timer's on-time `Fire` does). */
const Due = Rpc.make("Due", { payload: { at: Schema.Number } })
/** Its actor applied elements this call's caller from Effect code sent (ticket 111, `~applied/<handle>`), and the caller
 *  marked that it waits for room for its next (`~inwait/<handle>`, `token`): sent by the actor once the turn is saved,
 *  persisted under the wait's token, to wake the caller's `AwaitApplied`. */
const Applied = Rpc.make("Applied", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
/** A caller from Effect code waits for room for its next element (`token`: its `~inwait/` mark's): answered once the
 *  actor's `Applied` for that wait came, or after a while (the caller then looks at `~applied/` again); "closed" once
 *  the record is closed, where nothing more is taken. */
// (interrupted when the runner stops, at once: the caller looks again and asks again)
const AwaitApplied = Rpc.make("AwaitApplied", { payload: { token: Schema.String }, success: Schema.String }).annotate(ClusterSchema.InterruptOnTermination, true)
const CallEntity = Entity.make("ShemCall", [Complete, Poll, Done, Open, Send, Settle, Renew, Applied, AwaitApplied])
/**
 * A timed trigger dropped (ticket 71): sent to the entity that keeps the timer (the actor's `Shem/<actor>`, a function's
 * `ShemFn`), which handles it one message at a time with the timer's copies, so it is atomic against the firing: it
 * answers `true` only if Shem's record of the timer (`~timer/<id>`) was still pending, and marks it cancelled, so every
 * copy that comes later is dropped. Persisted (a runner's end delivers it again) under the cancel's own id, `id`: the same
 * cancel delivered again answers `true` again (the record names the cancel that dropped it).
 */
class TimerCancel extends Schema.Class<TimerCancel>("shem/cluster/TimerCancel")({ id: Schema.String, timer: Schema.String, method: Schema.optionalKey(Schema.String), fn: Schema.optionalKey(Schema.String), p: P_FIELD }) {
  [PrimaryKey.symbol]() { return this.id }
}
const CancelTimer = Rpc.make("CancelTimer", { payload: TimerCancel, success: Schema.Boolean }).annotate(ClusterSchema.Persisted, true)
/** The actor that called a function applied some of its run's output (`~read/<handle>`), and the run waits for room for
 *  its next element (`~roomwait/<handle>`, its `fn`): persisted under the wait's token (ticket 111). */
const FnRoom = Rpc.make("FnRoom", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
/** Another call of the key a call one per key runs (decision 868, ticket 118 F2) attaches to it (its wire a
 *  `FnListener`): it hears the run's answers so far and the rest, under its own handle; answered "ok", or "gone" once the
 *  run is over and its function's table holds what it left (the caller then asks the table again). */
const Attach = Rpc.make("Attach", { payload: Envelope, success: Schema.String }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** A call attached to another's run (`Attach`) went away: it hears nothing more, and a run none hears is stopped. */
const Detach = Rpc.make("Detach", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
/** The run a call attached to has sent it its end: the attached call is over (its `Run` is answered). */
const Heard = Rpc.make("Heard", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
const FnEntity = Entity.make("ShemFn", [Run, Input, RunAt, Due, Settle, CancelTimer, FnRoom, Attach, Detach, Heard])
/**
 * A function's table of calls by key (decision 815 on memory and SQLite; on Cluster decision 868, ticket 118 F2): one
 * entity per shard (`fnShardOf`: a function and its calls' scope), which handles its messages one at a time, so it is
 * the one place a key is claimed. It keeps, in one store entry (`~fntable/<shard>`, `FnTableState`), the shard's
 * `CallTable` and the entity of each call of a key that is running (`running`): a call one per key `Claim`s its key
 * before it runs, and is answered "new" (it runs), "running" at another call's entity (it attaches there), its kept end,
 * `Unconfirmed`, or "refused" (the store refused the claim's write: it does not run); and its run `Ended` records its
 * end (or, `left`, only that it is no longer running) before the end is sent to anyone. Each answer is given once the
 * entry it read or wrote is in the store.
 */
const Claim = Rpc.make("Claim", { payload: Envelope, success: Schema.String }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
const Ended = Rpc.make("Ended", { payload: Envelope, success: Schema.String }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
const FnTableEntity = Entity.make("ShemFnTable", [Claim, Ended])
/** The prefix of a function's table's entries, one per shard (`fnShardOf`): its `FnTableState` as JSON. */
const FN_TABLE = "~fntable/"
/** A shard of a function's table: its `CallTable`, and the entity running each key's call (by its key in the table). */
interface FnTableState { readonly table: CallTable; readonly running: Readonly<Record<string, string>> }
/** What a call one per key asks its function's table (`Claim`): its key in the table (`rk`), its caller's first send
 *  (none: an outside caller's, never refused by the watermark) and the time an entry of it records (`at`), its entity,
 *  whether its function is unsafe to repeat (its start then recorded, with its `run`), and the entity it found its key
 *  running at that answered "gone" (`stale`: that run is over, so its mark is taken out). */
interface ClaimAsk { readonly rk: string; readonly sent?: number; readonly at: number; readonly entity: string; readonly unsafe: boolean; readonly run?: number; readonly stale?: string }
/** The table's answer to a `Claim`. */
type ClaimAnswer = Lookup | { readonly tag: "running"; readonly at: string } | { readonly tag: "refused" }
/** What a call one per key's run tells its table at its end (`Ended`): its end (`FnEnded` as JSON), or none (`left`:
 *  every caller of it went away, so nothing of it is recorded). */
interface EndedTell { readonly rk: string; readonly at: number; readonly entity: string; readonly end?: string; readonly run?: number }
/** A call attached to another's run (`Attach`): its entity, handle and caller. */
interface FnListener { readonly entity: string; readonly handle: string; readonly replyTo: Address }
/** A call one per key's place in its function's table: its shard, its key there, the time an entry of it records, its
 *  caller's first send (none: an outside caller's), and whether its function is unsafe to repeat. */
interface Keyed { readonly shard: string; readonly rk: string; readonly at: number; readonly sent?: number; readonly unsafe: boolean }
/** Restore a stored actor whose outbox holds sends, so it sends them again (hosting its type sends it, adversarial pass
 *  123); its id is its outbox's first send's, so runners hosting the type at once wake it once. */
// (answered once what the woken actor sends again is handed over; a runner stopping first leaves it unanswered, so the
// cluster sends it again to the runner that holds the entity next: answered at once, a stop cutting off the wake's own
// sends left the outbox, with its first id, to a wake of the same id the message storage dropped, adversarial pass 124)
const Wake = Rpc.make("Wake", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/**
 * Room may have come for what an actor's caller holds (`shem/internal/bounds.ts`): its caller read elements, or went
 * away, while a message of the actor waited for room (`Parked`). Persisted, under one id per wait (`~roomwait/`), so a
 * runner's end does not lose it; the actor tries its waiting messages again.
 */
const Room = Rpc.make("Room", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
const entityOf = (actor: string) => Entity.make(`Shem/${actor}`, [Deliver, DeliverLater, Fire, Wake, Room, CancelTimer])

/** How many applied ids an entity remembers (a message delivered again comes right after its first delivery). */
const SEEN = 64
/** The store's key under which an earlier version listed the last 64 calls whose records were collected: removed as
 *  the provider starts (ticket 16: a call's record now opens it, so a call with no record has ended). */
const ENDED_CALLS = "~ended-calls"
/** The store's key of the sequence an earlier version numbered every function call's runs by: read only, as the
 *  number a call's own count of runs (`~fnrun/`) starts past, so a call begun under it is numbered past its runs. */
const RUNS = "~fnruns"
/** How often a process with calls from Effect code waiting renews its lease (`~owner/`), and how long a lease must
 *  stay unchanged (or absent) before its process is taken as gone. */
const LEASE_REFRESH = CALLER_RENEW
const LEASE_TTL = CALLER_LEASE
/** How long a call's record whose end had come when its caller's process was taken as gone (`fence`) is kept, so a
 *  caller that was only stalled hears its end when it resumes: `END_KEPT`, as on every provider with leases
 *  (`shem/internal/bounds.ts`), counted from the fence (`CallHead.fenced`), so a runner's restart does not start it
 *  over. */
const END_HOLD = END_KEPT
/** How long a poll waits for news before answering nothing new, and how long a caller waits for that answer. */
const POLL_WAIT = 10_000
const POLL_GIVE_UP = POLL_WAIT + 5_000
/**
 * The first-call bound: how long a call from Effect code waits for its `ShemCall` entity to open it (`Open`) before it
 * ends `Unavailable` (`NotStarted`, not run). A shard of a group some runner serves is unowned only while its runner's
 * going is noticed and the shard handed on: the lock lapses (`shardLockExpiration`), the runners are checked
 * (`runnerHealthCheckInterval`), the assignments read again (`refreshAssignmentsInterval`), and the new owner reads its
 * messages (`entityMessagePollInterval`): 18.5 s under `shardingDefaults`. `START_LAG_FACTOR` covers the lag the
 * machine adds to each step: lock refreshes under load took up to 9.9 s, two thirds of the lease (`shardingDefaults`),
 * and a takeover measured beside the deterministic check (`test/start-bound.ts`, FCB2) is reported against the bound
 * each run. A call past the bound whose shard no runner holds (no runner serves its group, or every runner that did is
 * gone) never opens.
 */
const START_LAG_FACTOR = 2
export const startBoundOf = (config: Partial<Pick<ShardingConfig.ShardingConfig["Service"], "shardLockExpiration" | "runnerHealthCheckInterval" | "refreshAssignmentsInterval" | "entityMessagePollInterval">> | undefined): number => {
  const ms = (d: Duration.Input | undefined, fallback: Duration.Input) => Duration.toMillis(Duration.fromInputUnsafe(d ?? fallback))
  return START_LAG_FACTOR * (ms(config?.shardLockExpiration, shardingDefaults.shardLockExpiration!) + ms(config?.runnerHealthCheckInterval, shardingDefaults.runnerHealthCheckInterval!)
    + ms(config?.refreshAssignmentsInterval, shardingDefaults.refreshAssignmentsInterval!) + ms(config?.entityMessagePollInterval, shardingDefaults.entityMessagePollInterval!))
}
/**
 * The mid-call bound: how long a call from Effect code that has started waits to reach its `ShemCall` entity again
 * once a poll of it goes unanswered (its runner gone, and no runner holding its shard), counted from that poll's send.
 * Then its caller hears interruption if it had elements of the call (as a caller whose run was lost after it had an
 * element does on every provider), or `Unavailable` (`Unconfirmed`, `ran: true`: the call had started, and may have run, decision 596)
 * if it had none; the call itself goes on where it runs, as one whose caller went away. A poll waits up to `POLL_WAIT`
 * for news before it answers, so the runner may have gone that long after the send; then the shard is handed on as for
 * the first-call bound (`startBoundOf`), `START_LAG_FACTOR` times its steps: 47 s under `shardingDefaults`. Set
 * `RunnerOptions.midCallBound` for another. (A caller that had started waited for ever.)
 */
export const midCallBoundOf = (config: Parameters<typeof startBoundOf>[0]): number => POLL_WAIT + startBoundOf(config)
/** `RunnerOptions.midCallBound`, as the provider reads it (ms): the derived bound when unset. */
const MidCallBound = Context.Reference<number | undefined>("shem/cluster/mid-call-bound", { defaultValue: () => undefined })
/** The latest time a JavaScript date holds (a timer due later is due then). */
const MAX_DATE = 8.64e15
/** The runner's read of the calls Effect Cluster's message storage keeps unprocessed (`keptMessages`, ticket 67): a
 *  runner (`runner`) gives it, over its SQLite file; none, and `shem calls` answers 501. */
const KeptMessages = Context.Reference<(() => ReadonlyArray<KeptMessage>) | undefined>("shem/cluster/kept-messages", { defaultValue: () => undefined })

/** A wire an actor sent: kept with its snapshot until handed to the cluster. */
type Out = { readonly id: string; readonly to: Address; readonly wire: Wire; readonly at?: number }
/** What an actor entity stores: its host, the ids it applied lately, and its outbox. */
/** The format of an actor's snapshot (`Saved`): one of another is not read (decision 570). */
const SAVED_V = 2
type Saved = {
  readonly v: typeof SAVED_V; readonly host: HostSnapshot; readonly seen: ReadonlyArray<string>; readonly out: ReadonlyArray<Out>; readonly fired?: ReadonlyArray<Fired>
  readonly parked?: ReadonlyArray<Parked>; readonly bound?: Readonly<Record<string, Held>>
  readonly applied?: Readonly<Record<string, Held>>
  readonly sentIn?: Readonly<Record<string, Held>>; readonly reads?: Readonly<Record<string, Held>>
}
/** A parked wire's need on the input of a request the actor made (`Parked.need`'s key: this, then the request's handle);
 *  a key without it is the handle of an invocation whose caller the turn answers (ticket 111). */
const IN = "\u0001"
/** What an actor has answered a caller from Effect code (by the call's handle): elements, and characters of their JSON.
 *  What the caller holds is this less what it has read (`~read/<handle>`, which the caller saves as it reads). */
type Held = { readonly n: number; readonly chars: number }
/**
 * A message of the actor waiting, unapplied, for room for what a caller holds (`shem/internal/bounds.ts`): its turn would
 * leave a caller holding more than 10,000 elements or 8,000,000 characters (`need`: by caller, the turn's elements and
 * characters), or it comes behind such a message of the same invocation (`key`: the wire's handle; `need` empty). Kept
 * with the snapshot, in order, and applied once there is room, as on memory, SQLite and Cloudflare.
 */
type Parked = {
  readonly did: string; readonly json: string; readonly key?: string
  readonly timer?: { readonly id: string; readonly by: "F" | "L"; readonly at: number }
  readonly need: Readonly<Record<string, { readonly count: number; readonly chars: number }>>
}
/** What a caller from Effect code has read of a call's elements (`~read/<handle>`); `gone`: it never reads again. */
type ReadMark = { readonly n: number; readonly chars: number; readonly gone?: true }
/** What an actor has applied of the elements a caller from Effect code sent a call (`~applied/<handle>`, ticket 111):
 *  a turn handling each was saved; `gone`: the invocation ended, and takes nothing more. */
type AppliedMark = { readonly n: number; readonly chars: number; readonly gone?: true }
/** A caller from Effect code waits for room for its next element (`~inwait/<handle>`): what it has sent, what it
 *  would send, and a token of this wait, which the actor's `Applied` names. */
type InWait = { readonly sent: Held; readonly need: { readonly count: number; readonly chars: number }; readonly token: string; readonly actor?: string; readonly key?: string }
/**
 * A timer one of whose two copies has been applied (`by`: `F`, its on-time `Fire`; `L`, its persisted `DeliverLater`),
 * kept with the actor's snapshot until the other copy comes (pass 109: a mark per timer under `~fired/` was never
 * removed). The persisted copy always comes (at least once); the on-time copy comes at most once, and not at all if the
 * process that set the timer ended first, so a mark waiting for it (`L`) is kept only until `FIRE_WINDOW` after the
 * timer's time, and a `Fire` arriving later than that is dropped (its persisted copy delivers it, or did).
 */
type Fired = { readonly id: string; readonly by: "F" | "L"; readonly at: number }
/** How late after its time an on-time `Fire` is still applied (later, it is dropped: the persisted copy delivers it). */
const FIRE_WINDOW = 60_000
/**
 * Shem's own record of a timed trigger (ticket 71), under `~timer/<id>` in the store every runner shares, `<id>` the
 * timer's (its `Later`'s id): written before the timer is handed to the cluster, and taken out by the entity the timer
 * reaches, as its first copy is delivered (it has fired). A cancel finds it there only while the timer is pending, and
 * marks it `cancelled` (by the cancel's id); then every copy is dropped, and the persisted copy's arrival is noted
 * (`dropped`); the record goes `TIMER_HOLD` after that (`sweepTimers`), past any on-time copy or a delivery again.
 * (Effect Cluster's message storage, where the timer itself waits, is not read: ticket 66's limit.)
 */
type TimerRecord = {
  readonly at: number; readonly actor?: string; readonly key?: string; readonly method?: string; readonly fn?: string
  readonly cancelled?: string; readonly dropped?: number
}
const TIMER_KEY = "~timer/"
/** How long a cancelled timer's record outlives its persisted copy's arrival (`sweepTimers`). */
const TIMER_HOLD = END_KEPT
/** A timer's record, as the store holds it (`undefined`: none, or removed). */
const timerRecordOf = (raw: string | undefined): TimerRecord | undefined => {
  if (raw === undefined || raw === "") return undefined
  try { return JSON.parse(raw) as TimerRecord } catch { return undefined }
}
/**
 * What a `ShemCall` entity stores (its elements under keys of their own); `left`: its caller's provider stopped, or its
 * process is gone, while the invocation went on, so the end, when it comes, collects the record rather than keeping it.
 * A record its `Open` made (a call from Effect code) holds its caller's process (`owner`), the actor (`to`), and `inv`
 * once the invocation is handed over; collected, it is a tombstone (`closed`) until `Settle`. `heard`: the run of a
 * function call whose answers it hears (ticket 27, kept with the record rather than under a key of its own). `fenced`:
 * when its caller's process was taken as gone after its end had come (the record is kept `END_HOLD` from then).
 * In order (decision 462): each element is stored at its index in its stream (`~call/<handle>/<i>`); `count`, how many
 * are stored without a gap (all a poll gives); `ahead`, the indices stored above a gap, waiting for it; `held`, an end
 * that came before every element it counts (its `count`), made the end once they are stored.
 */
type CallHead = {
  readonly count: number; readonly end?: Wire; readonly seen: ReadonlyArray<string>; readonly left?: true
  readonly owner?: string; readonly to?: Address; readonly inv?: true; readonly closed?: true; readonly heard?: number
  readonly fenced?: number; readonly ahead?: ReadonlyArray<number>; readonly held?: Wire
  /** A submitted call's deadline (ms since the epoch): its end's time plus its retention (ticket 32); and the shard of
   *  its entity, where the deadline is marked (`DueIndex`). */
  readonly until?: number
  readonly shard?: string
}

/** How many records one sweep deletes before the next (`sweepDue`). */
const SWEEP_BATCH = 200
/** How many shards the SQLite store's index reads in one statement (`shard in (...)`, handoff 10b): any number of
 *  shards is read a chunk at a time, as `shardsPerGroup` and the groups are configurable. 500 keeps a statement's
 *  parameters (the chunk's, and two more) under 999, SQLite's limit on them before 3.32 and in builds that keep it,
 *  and its text and the IN list SQLite builds from it small; a runner on the default 300 shards reads in one. */
const DUE_CHUNK = 500
const chunksOf = <A>(xs: ReadonlyArray<A>): Array<ReadonlyArray<A>> => {
  const out: Array<ReadonlyArray<A>> = []
  for (let i = 0; i < xs.length; i += DUE_CHUNK) out.push(xs.slice(i, i + DUE_CHUNK))
  return out
}
const inList = (n: number) => Array.from({ length: n }, () => "?").join(", ")
/** The marks due in `n` shards, earliest first (ties by handle, so the chunks merge in one order). */
const dueSql = (n: number) => `select handle, shard, until from shem_due where shard in (${inList(n)}) and until <= ? order by until, handle limit ?`
/** The first marks by deadline in `n` shards. */
const firstSql = (n: number) => `select handle, until from shem_due where shard in (${inList(n)}) order by until, handle limit ?`
const byDeadline = (a: { readonly until: number; readonly handle: string }, b: { readonly until: number; readonly handle: string }) =>
  a.until - b.until || (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0)
/** The SQLite store's sweep statements (tests only, not API): for `n` shards, and the chunk size. */
export const dueQueriesForTesting = { dueSql, firstSql, chunk: DUE_CHUNK }
/** The longest a timer waits (ms, `setTimeout`'s limit): a deadline further off is armed again after it. */
const MAX_TIMER = 2_147_483_647
/**
 * Where submitted calls' records are found by their deadline (ticket 32): each marked, with its entity's shard, when
 * its end stamps the deadline; each runner's sweep, woken at the earliest deadline marked in the shards it holds
 * (`earliest`, decision 638), reads the marks due there, earliest first, and deletes those records with writes fenced
 * on their shard (`sweepDue`). The SQLite store keeps the marks in a table
 * indexed by shard and deadline (`DUE`); a store without one (one in memory) is given one in this process
 * (`localDue`). So a sweep's work is the records due, never the records kept: no message per record waits in the
 * message storage (each persisted `Expire` did, and the message storage's read loop walked every one at each poll).
 */
interface DueIndex {
  readonly mark: (handle: string, shard: string, until: number) => Effect.Effect<void, unknown>
  readonly unmark: (handle: string) => Effect.Effect<void, unknown>
  /** At most `limit` marks due by `now` in `shards`, none of `skip`'s (nothing is taken: `unmark` does): the earliest
   *  across `shards`, by deadline and then handle, on every store alike (the SQLite store's and the one in memory,
   *  decisions 391 and 646). */
  readonly due: (shards: ReadonlyArray<string>, now: number, limit: number, skip: ReadonlySet<string>) => ReadonlyArray<{ readonly handle: string; readonly shard: string }>
  /** The earliest deadline marked in `shards`, none of `skip`'s: when the sweep is next due; none if nothing is marked
   *  there (decision 638). */
  readonly earliest: (shards: ReadonlyArray<string>, skip: ReadonlySet<string>) => number | undefined
}
const DUE = Symbol.for("shem/cluster/due")
/** A store's writes issued together (`sqliteStore`'s): `body` issues them, and they are made once it returns, in one
 *  transaction when several wait (`batch`), so a turn's snapshot and its marks are one commit, not one each (ticket
 *  111: the input bound's `~applied/` marks, made one commit each, added a commit an element on every input hop). A
 *  store without it (one in memory) makes each write as it is issued. */
const TOGETHER = Symbol.for("shem/cluster/together")
type Together = (body: () => void) => void
/** A store's writes issued to be made with the next it makes (`sqliteStore`'s): `body` issues them, and they are made
 *  with the next write issued in this process, in one transaction (`batch`), or at the end of this turn of the event
 *  loop (`setImmediate`) if none comes. For a function run's `~applied/` mark as it takes (ticket 111), made alone a
 *  commit an element: it is made all the same, before anything this turn of the loop waits on, but joins the commit
 *  the run's answer or the next input makes. A store without it makes each write as it is issued. */
const SOON = Symbol.for("shem/cluster/soon")
/** The runner `runner` builds, as Effect Cluster's lock rows name it (`host:port`), for what the provider writes outside
 *  an entity (`sweepDue`), fenced as an entity's writes are; none elsewhere (no shard locks to fence on). */
const RunnerName = Context.Reference<string | undefined>("shem/cluster/RunnerName", { defaultValue: () => undefined })
/** Whether mark `x` comes before `y`: by deadline, ties by handle (the SQLite store's `order by until, handle`). */
const earlier = (x: readonly [number, string], y: readonly [number, string]): boolean => x[0] < y[0] || (x[0] === y[0] && x[1] < y[1])
/** Deadlines, earliest first, ties by handle (a binary heap of `[until, handle]`). */
class DueHeap {
  readonly items: Array<readonly [number, string]> = []
  push(x: readonly [number, string]): void {
    const a = this.items
    a.push(x)
    for (let i = a.length - 1; i > 0;) { const up = (i - 1) >> 1; if (!earlier(a[i]!, a[up]!)) break; [a[up], a[i]] = [a[i]!, a[up]!]; i = up }
  }
  pop(): readonly [number, string] | undefined {
    const a = this.items
    if (a.length === 0) return undefined
    const top = a[0]!, last = a.pop()!
    if (a.length > 0) {
      a[0] = last
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1
        let m = i
        if (l < a.length && earlier(a[l]!, a[m]!)) m = l
        if (r < a.length && earlier(a[r]!, a[m]!)) m = r
        if (m === i) break
        ;[a[m], a[i]] = [a[i]!, a[m]!]; i = m
      }
    }
    return top
  }
}
const localDues = new WeakMap<object, DueIndex>()
/** The marks of a store with no index of its own, in this process (one per store, shared by its providers here): a
 *  store first swept here has its marks found once, from its records' heads. */
const localDue = (store: ShemProvider.Store["Service"]): DueIndex => {
  const known = localDues.get(store)
  if (known !== undefined) return known
  const byShard = new Map<string, DueHeap>()
  const marked = new Map<string, number>()
  const put = (handle: string, shard: string, until: number) => {
    marked.set(handle, until)
    let h = byShard.get(shard)
    if (h === undefined) { h = new DueHeap(); byShard.set(shard, h) }
    h.push([until, handle])
  }
  for (const k of store.ids?.() ?? []) {
    if (!k.startsWith("~call/") || k.indexOf("/", "~call/".length) >= 0) continue
    try { const head = JSON.parse(store.load(k) ?? "null") as CallHead | null; if (head?.until !== undefined && head.shard !== undefined) put(k.slice("~call/".length), head.shard, head.until) } catch { /* not a head */ }
  }
  const index: DueIndex = {
    mark: (handle, shard, until) => Effect.sync(() => { put(handle, shard, until) }),
    unmark: (handle) => Effect.sync(() => { marked.delete(handle) }),
    // (each shard's first `limit` due, not skipped, by deadline: the first `limit` of all of them are among those; then
    // merged by deadline, as the SQLite store's are, decision 391)
    due: (shards, now, limit, skip) => {
      const taken: Array<{ readonly handle: string; readonly shard: string; readonly until: number }> = []
      for (const shard of shards) {
        const h = byShard.get(shard)
        if (h === undefined) continue
        const back: Array<readonly [number, string]> = []
        let n = 0
        while (n < limit && h.items.length > 0 && h.items[0]![0] <= now) {
          const x = h.pop()!
          // (a mark since moved, or taken, is dropped here)
          if (marked.get(x[1]) !== x[0]) continue
          back.push(x)
          if (!skip.has(x[1])) { taken.push({ handle: x[1], shard, until: x[0] }); n++ }
        }
        for (const x of back) h.push(x)
      }
      taken.sort(byDeadline)
      return taken.slice(0, limit).map((r) => ({ handle: r.handle, shard: r.shard }))
    },
    earliest: (shards, skip) => {
      let at: number | undefined
      for (const shard of shards) {
        const h = byShard.get(shard)
        if (h === undefined) continue
        const back: Array<readonly [number, string]> = []
        while (h.items.length > 0) {
          const x = h.items[0]!
          // (a mark since moved, or taken, is dropped here, as in `due`)
          if (marked.get(x[1]) !== x[0]) { h.pop(); continue }
          if (skip.has(x[1])) { back.push(h.pop()!); continue }
          if (at === undefined || x[0] < at) at = x[0]
          break
        }
        for (const x of back) h.push(x)
      }
      return at
    }
  }
  localDues.set(store, index)
  return index
}
/** The in-memory index of a store (tests only, not API: T32-25 sets it beside the SQLite store's). */
export const localDueForTesting = localDue

/** Sends to one destination that keep their order (`ordered`): once one is given up (`gaveUp`), the rest are not sent,
 *  and `stalled` is told. */
type Chain = { gaveUp: boolean; readonly stalled?: () => void }

/** A sleep on the real clock (a test clock does not move a caller's polls). */
const realSleep = (ms: number): Effect.Effect<void> => Effect.callback<void>((resume) => {
  const t = setTimeout(() => resume(Effect.void), ms)
  return Effect.sync(() => clearTimeout(t))
})

const encode = toJson
const decode = fromJson
/** A method that is a Channel for its caller: it emits, or it receives. */
const streams = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never" || m.schemas.receives.ast._tag !== "Never"

// ---- the protocol guard (ticket 13, decision 409's rolling deploys)

/**
 * The version of Shem's own Cluster protocol: its messages and what it keeps in the store. Runners of one version
 * read each other's; across versions they need not (the decision-400 change, a call's record opened by its caller,
 * left a call in flight across such a switch with no record, its later elements dropped). Moved on whenever that
 * changes. A deploy of your code alone (definitions, Schemas, handlers) keeps it, and its runners roll as you like.
 */
// (2: a timed trigger's record, `~timer/`, and `CancelTimer`, ticket 71: a runner of 1 fires a cancelled timer)
// (3: every persisted payload carries its protocol, `p`, and a runner drops one of another, and the working records
// another protocol left, by name, decision 570)
// (4: what a callee applied of a sender's input, `~applied/`, a sender's wait for room, `~inwait/`, and `Applied`,
// `AwaitApplied` and `FnRoom`, ticket 111: a runner of 3 would never wake a sender of 4 that waits)
// (5: an invoke whose key is one per key carries its scope and first send, and an actor keeps the calls it ended by
// key in its snapshot's table, not its kept records: decisions 780 and 796, ticket 118 stage 3)
// (6: an actor's function call that is one per key carries its scope and first send too: decision 815, ticket 118 F1)
// (7: a function's table of calls by key, its `ShemFnTable` entity (`Claim`, `Ended`, `~fntable/`), and a call attached
// to another's run of its key (`Attach`, `Detach`, `Heard`, `~fnlisten/`, `~fnrelay/`): decision 868, ticket 118 F2)
export const PROTOCOL = 7
/** The first protocol whose messages and store carry it (decision 570): one that carries none is of a protocol before. */
const CARRIED_SINCE = 3
/** The protocol that wrote the store's working records (`sweepBoundary`): written once they are all of this one. */
const RECORDS_KEY = "~protocol-records"
/** The store's working records: what a call, a function call, a timer or a caller in flight keeps. Across a protocol
 *  change they are another protocol's, and dropped by name (decision 570); an actor's snapshot and its creation mark
 *  (its state) are not among them. */
const WORKING = ["~call/", "~callee/", "~read/", "~roomwait/", "~applied/", "~inwait/", "~timer/", "~in/", "~rlease/", "~fnrun/", "~fnruns", "~fnend/", "~fnlisten/", "~fnrelay/", "~owner/", "~run/", "~fired/"] as const
/** The kind of working record `id` is, or undefined for any other entry. */
export const workingKindOf = (id: string): string | undefined => WORKING.find((k) => k.endsWith("/") ? id.startsWith(k) : id === k)
/**
 * A protocol boundary on the store (decision 570), crossed once all its runners of another protocol are gone (run
 * after `protocolGuard` has joined, beside no live runner of another protocol): each working record the earlier
 * protocol left is named and removed, then a line of their counts by kind, then the record of the protocol that wrote
 * them (`RECORDS_KEY`) moved on. Idempotent: a runner that ends halfway leaves the record unmoved, and the next runner
 * to start removes the rest. Each is removed only as it was listed (`swap`), so a record a runner of this protocol
 * writes meanwhile, under a new id, is left.
 */
const sweepBoundary = (store: ShemProvider.Store["Service"], protocol: number): Effect.Effect<void> => Effect.gen(function* () {
  const was = store.load(RECORDS_KEY)
  if (was === String(protocol)) return
  const from = was === undefined ? `a protocol before ${CARRIED_SINCE} (it kept no record of its protocol)` : `protocol ${was}`
  if (!store.ids) {
    yield* Effect.logWarning(`shem-cluster: this store was written by ${from}; this runner runs protocol ${protocol}, but the store cannot list its entries, so the earlier protocol's working records are left, unread`)
  } else {
    const counts = new Map<string, number>()
    for (const id of store.ids()) {
      const kind = workingKindOf(id)
      if (kind === undefined) continue
      const raw = store.load(id)
      if (raw === undefined) continue
      const gone = yield* Effect.orDie(store.swap!(id, raw, undefined))
      if (!gone) continue
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
      yield* Effect.logWarning(`shem-cluster: dropped ${id} (${kind}), a working record of ${from}: this runner runs protocol ${protocol} (decision 570)`)
    }
    const total = [...counts.values()].reduce((a, b) => a + b, 0)
    if (total > 0 || was !== undefined)
      yield* Effect.logWarning(`shem-cluster: protocol boundary: dropped ${total} working records of ${from}, by kind: ${[...counts].sort().map(([k, n]) => `${k} ${n}`).join(", ") || "none"}; this runner runs protocol ${protocol}`)
  }
  yield* Effect.orDie(store.save(RECORDS_KEY, String(protocol)))
})
/** The record of the runners on a cluster's store and the protocol each runs (`protocolGuard`). */
const PROTOCOL_KEY = "~protocol"
/** A provider of another protocol version runs on the cluster's store: this one refuses to start. */
export class ProtocolMismatch extends Error {
  constructor(readonly ours: number, readonly theirs: number) {
    super(`Shem's Cluster protocol ${ours} cannot run beside protocol ${theirs}, which a live runner of this cluster runs: ` +
      `stop every runner, then start the new version (a rolling deploy needs runners of one Shem version; your own code may differ between them)`)
  }
}
/** One runner's mark in the record: its protocol, and a count it moves on at each renewal. */
interface ProtocolMark { readonly protocol: number; readonly beat: number }
/** How often a runner renews its mark, and how long a mark that has not moved is taken as live (`protocolGuard`). */
export interface GuardTiming { readonly refresh: number; readonly ttl: number }
const GUARD_TIMING: GuardTiming = { refresh: LEASE_REFRESH, ttl: LEASE_TTL }
/**
 * One version of Shem's Cluster protocol at a time on a cluster (ticket 13, decision 409's extension 9).
 *
 * The store holds one record, `~protocol`: each live runner's mark, under an id of its own, with its protocol and a
 * count (`beat`) the runner moves on every `refresh`. Every change to the record is the store's atomic compare and set
 * (`Store.swap`), made on the record as it was read, and made again from a fresh read if another runner changed it
 * first. So:
 *
 * - A runner joins only a record that holds no live mark of another protocol, in one swap: of two runners of different
 *   protocols started at once, the second swap fails, and its runner reads the first's mark and refuses to start
 *   (`ProtocolMismatch`). No runner is left beside another protocol's by a race.
 * - A mark is live while its beat moves, as the runner reading it sees it by its own monotonic clock: no clock is
 *   compared across machines. A mark seen to move is live, and a runner of another protocol refuses at once; a mark of
 *   another protocol not yet seen to move is watched until it moves (refused) or has not moved for `ttl`, when it is
 *   taken as gone (its runner ended without removing it) and removed in the swap that joins. Each renewal removes the
 *   marks it has seen unmoved for `ttl` too.
 * - A runner that stops removes its own mark only; its siblings' stay.
 * - A runner whose mark was removed (stalled past `ttl`, taken as gone) finds it gone at its next renewal: with no
 *   other protocol in the record it joins again; with one there it stops (`lost`): it sends and writes nothing more.
 * - A store without `swap` cannot hold the record atomically: the runner does not start, and says why. A swap the store
 *   refuses (an error, not a lost race) is tried three times, 200 ms apart, then the runner does not start, and says why.
 */
const protocolGuard = (store: ShemProvider.Store["Service"], protocol: number, timing: GuardTiming, lost: (why: string) => void, closeCell?: CloseCell): Effect.Effect<void, never, Scope.Scope> => Effect.gen(function* () {
  const swap = store.swap
  if (swap === undefined)
    return yield* Effect.die(new Error(`Shem's Cluster provider needs a store with swap (an atomic compare and set, Store.swap), to record which Shem protocol each runner runs; this store has none, so this runner does not start, since it could not keep runners of another Shem protocol from running beside it (ShemCluster.sqliteStore, ShemProvider.sqliteStore and ShemProvider.memoryStore have it)`))
  const me = crypto.randomUUID()
  // (each other mark as this runner has seen it: its beat, since when, by this runner's clock, and whether it has moved)
  const seen = new Map<string, { readonly beat: number; readonly since: number; readonly moved: boolean }>()
  const read = (): { readonly raw: string | undefined; readonly marks: Readonly<Record<string, ProtocolMark>> } => {
    const raw = store.load(PROTOCOL_KEY)
    if (raw === undefined) return { raw, marks: {} }
    let marks: unknown
    try { marks = (JSON.parse(raw) as { readonly runners?: unknown }).runners } catch { marks = undefined }
    if (typeof marks !== "object" || marks === null) throw new Error(`Shem's Cluster protocol record (${PROTOCOL_KEY}) is not one Shem wrote: ${raw.slice(0, 200)}`)
    const now = performance.now()
    for (const id of seen.keys()) if (!Object.hasOwn(marks, id)) seen.delete(id)
    for (const [id, m] of Object.entries(marks as Record<string, ProtocolMark>)) {
      if (id === me) continue
      const was = seen.get(id)
      if (was === undefined || was.beat !== m.beat) seen.set(id, { beat: m.beat, since: now, moved: was !== undefined })
    }
    return { raw, marks: marks as Record<string, ProtocolMark> }
  }
  const lapsed = (id: string) => performance.now() - (seen.get(id)?.since ?? performance.now()) >= timing.ttl
  /** The record with the lapsed marks gone, and this runner's mark (`beat`), or without it. */
  const written = (marks: Readonly<Record<string, ProtocolMark>>, beat: number | undefined): string | undefined => {
    const runners: Record<string, ProtocolMark> = {}
    for (const [id, m] of Object.entries(marks)) if (id !== me && !lapsed(id)) runners[id] = m
    if (beat !== undefined) runners[me] = { protocol, beat }
    return Object.keys(runners).length === 0 ? undefined : JSON.stringify({ runners })
  }
  const others = (marks: Readonly<Record<string, ProtocolMark>>) => Object.entries(marks).filter(([id, m]) => id !== me && m.protocol !== protocol && !lapsed(id))
  const said = (e: unknown) => e instanceof Error ? e.message : String(e)
  // joining
  let refused = 0, raced = 0
  for (;;) {
    const { raw, marks } = yield* Effect.orDie(Effect.try(read))
    const theirs = others(marks)
    const live = theirs.find(([id]) => seen.get(id)?.moved === true)
    if (live !== undefined) return yield* Effect.die(new ProtocolMismatch(protocol, live[1].protocol))
    // (a mark of another protocol not yet seen to move: watched until it moves, or lapses)
    if (theirs.length > 0) { yield* realSleep(timing.refresh); continue }
    const x = yield* Effect.exit(Effect.suspend(() => swap(PROTOCOL_KEY, raw, written(marks, 0))))
    if (Exit.isSuccess(x) && x.value) break
    if (Exit.isSuccess(x)) {
      // (another runner changed the record since it was read: read again)
      if (++raced >= 1_000) return yield* Effect.die(new Error(`Shem's Cluster protocol record (${PROTOCOL_KEY}) changed under each of 1000 tries to join it; this runner does not start`))
      continue
    }
    if (++refused >= 3) return yield* Effect.die(new Error(`Shem's Cluster protocol record (${PROTOCOL_KEY}) could not be written to the store: ${said(Cause.squash(x.cause))}; this runner does not start, since a runner of another Shem protocol could not see it`))
    yield* realSleep(200)
  }
  let beat = 0, stopped = false
  // renewing (a renewal the store refuses is reported, and made again at the next)
  const renew = Effect.gen(function* () {
    beat++
    for (let tries = 0; tries < 100; tries++) {
      const { raw, marks } = read()
      if (!Object.hasOwn(marks, me)) {
        const theirs = Object.entries(marks).filter(([id, m]) => id !== me && m.protocol !== protocol)
        if (theirs.length > 0) {
          stopped = true
          return lost(`this runner's Shem Cluster protocol mark was taken as gone (not renewed for ${timing.ttl} ms) and a runner of protocol ${theirs[0]![1].protocol} has started since; this runner (protocol ${protocol}) stops: it sends and writes nothing more (restart it once every runner runs one Shem version)`)
        }
      }
      const x = yield* Effect.exit(Effect.suspend(() => swap(PROTOCOL_KEY, raw, written(marks, beat))))
      if (Exit.isFailure(x)) return console.error(`Shem's Cluster protocol mark could not be renewed: ${said(Cause.squash(x.cause))}; tried again at the next renewal`)
      if (x.value) return
    }
    console.error(`Shem's Cluster protocol record (${PROTOCOL_KEY}) changed under each of 100 tries to renew this runner's mark; tried again at the next renewal`)
  })
  yield* Effect.forkScoped(Effect.repeat(Effect.andThen(realSleep(timing.refresh), Effect.catchCause(renew, (c) => Effect.sync(() => console.error(`Shem's Cluster protocol mark could not be renewed: ${Cause.pretty(c)}`)))), { while: () => !stopped }))
  // leaving: its own mark removed, its siblings' kept; under the runner's close deadline (ticket 176): a mark the close
  // cannot remove by then is left, and said, as a dead runner's mark is found gone by the next to join
  yield* Effect.addFinalizer(() => Effect.suspend(() => {
    leaseTesting()?.closeStep?.("protocol begin")
    startClose(closeCell, "protocol guard")
    return Effect.ensuring(Effect.gen(function* () {
      for (let tries = 0; tries < 100; tries++) {
        const r = yield* Effect.exit(Effect.try(read))
        if (Exit.isFailure(r) || !Object.hasOwn(r.value.marks, me)) return
        const x = yield* Effect.exit(Effect.suspend(() => swap(PROTOCOL_KEY, r.value.raw, written(r.value.marks, undefined))))
        if (Exit.isFailure(x)) {
          const e = Cause.squash(x.cause)
          if (e instanceof CloseGaveUp) {
            const said = `Shem's Cluster runner closed without removing its protocol mark (${PROTOCOL_KEY}): ${e.message} (ticket 176); the next runner to join finds it gone`
            console.error(said)
            leaseTesting()?.closeLeft?.(said)
          }
          return
        }
        if (x.value) return
      }
    }), Effect.sync(() => { leaseTesting()?.closeStep?.("protocol end") }))
  }))
})
/** For tests only: the guard over a store, as a runner of `protocol` runs it. */
export const protocolGuardForTesting = protocolGuard
/** For tests only: the boundary's sweep over a store, as a runner of `protocol` runs it. */
export const sweepBoundaryForTesting = sweepBoundary
/** For tests only (test/protocol-boundary.ts): the persisted payloads and each entity's messages, whose outer shapes are
 *  frozen; and a `Deliver` of `wire` to an actor sent at protocol `p` (none: before protocols were carried). */
export const persistedForTesting = {
  payloads: { Envelope, Later, TimerCancel },
  entities: { actor: entityOf("x").protocol, ShemCall: CallEntity.protocol, ShemFn: FnEntity.protocol, ShemFnTable: FnTableEntity.protocol },
  /** A `Run` of `wire` (a function call) to the `ShemFn` entity `entity`, as an actor's or a caller's send makes it
   *  (ticket 118 F2's checks: a duplicate of a call one per key from a caller of its own). */
  run: (entity: string, wire: unknown) =>
    Effect.flatMap(Effect.flatMap(Effect.service(Sharding.Sharding), (s) => s.makeClient(FnEntity)), (c) =>
      c(entity).Run(new Envelope({ p: PROTOCOL, id: `call:${entity}`, wire: JSON.stringify(wire) }), { discard: true }) as Effect.Effect<void, unknown>),
  deliver: (actor: string, key: string, id: string, wire: unknown, p: number | undefined) =>
    Effect.flatMap(Effect.flatMap(Effect.service(Sharding.Sharding), (s) => s.makeClient(entityOf(actor))), (c) =>
      (c as any)(key).Deliver(new Envelope({ id, wire: JSON.stringify(wire), ...(p !== undefined ? { p } : {}) }), { discard: true }) as Effect.Effect<void, unknown>)
}

/** The Effect Cluster provider: requires `Sharding` and its `MessageStorage` (a runner layer gives both) and a `Store`.
 *  (The message storage says whether a message has its reply: an entity's tombstone goes once it has, `Settle`.) */
export const provider: Layer.Layer<ShemProvider.ShemProvider, never, Sharding.Sharding | MessageStorage.MessageStorage | ShemProvider.Store> = Layer.effect(ShemProvider.ShemProvider, Effect.gen(function* () {
  const sharding = yield* Sharding.Sharding
  const messages = yield* MessageStorage.MessageStorage
  const store = yield* ShemProvider.Store
  // (how long a submitted call's record is kept after its end, ticket 32)
  const retention = receiptRetentionMillis(yield* ShemProvider.ReceiptRetention)
  // (the longest a submission may ask for, `Invocation.withRetention`)
  const maxRetention = receiptRetentionMillis(yield* ShemProvider.MaxReceiptRetention)
  checkRetentions("ShemCluster.provider", retention, maxRetention)
  // (each actor's table of calls by key, decision 780: its bounds, `ShemProvider.CallTableBounds`, ticket 118 stage 3)
  const tableBounds: TableBounds = checkTableBounds(yield* ShemProvider.CallTableBounds)
  /** Where submitted calls' records are found by their deadline. */
  const dueIndex: DueIndex = (store as { readonly [DUE]?: DueIndex })[DUE] ?? localDue(store)
  const together: Together = (store as { readonly [TOGETHER]?: Together })[TOGETHER] ?? ((body) => body())
  const soon: Together = (store as { readonly [SOON]?: Together })[SOON] ?? ((body) => body())
  // (the message storage's unprocessed calls, read natively: ticket 67)
  const readKept = yield* KeptMessages
  // (the store an entity writes with: fenced by a token its activation takes, where the store fences, `Fenced`; the
  // runner it runs on named as Effect Cluster's lock rows name it, `host:port`)
  const fencing = (store as { readonly [FENCE]?: Fencing })[FENCE]
  const storeOf = (address: EntityAddress.EntityAddress): Effect.Effect<typeof store, never, Entity.CurrentRunnerAddress> => Effect.gen(function* () {
    if (fencing === undefined) return store
    const runnerAt = yield* Entity.CurrentRunnerAddress
    const entity = `${address.entityType}/${address.entityId}`
    const shard = address.shardId.toString()
    const runner = `${runnerAt.host}:${runnerAt.port}`
    if (!stillHeld(runner, shard)) return fencing.store(entity, shard, -1, runner)
    // (the take moves the generation on if this runner's is dead here, and answers from its cache while it holds the
    // shard with the generation it took)
    const took = performance.now()
    const token = yield* fencing.take(shard, runner, false)
    if (performance.now() - took > 50) leaseTesting()?.trace?.(`${runner} activation take ${entity.slice(0, 30)} shard=${shard} ${Math.round(performance.now() - took)}ms`)
    return token === undefined ? store : fencing.store(entity, shard, token, runner)
  })
  /**
   * The output gate over the store's writes. The provider writes from synchronous code (a turn's bookkeeping, a record's
   * head), and a write to a busy store waits (the SQLite store waits for another process's write lock without blocking,
   * `storeWrite`): `issue` starts it at once, and whatever depends on it waits for it. Every send to the cluster waits
   * for the writes its own gate issued before it, and the waiting writes that gate's turns read (`ordered`, given the
   * sending entity's gate, or `base` from outside any entity): never another entity's, so a slow write of one actor
   * holds no send of another (ticket 305, decision 434's per-entity gate). An actor's sends wait for its snapshot
   * (`deliver`), and every message an
   * entity handles is answered once its writes are made (`behind`). A write that completes at once (the memory
   * store's always do) is done with as it returns; refused at once, it throws, as before. One refused later (`Fenced`)
   * fails what waits on its entity's gate (`sticky`), as its throw failed the message: nothing it would have let out
   * goes; on the provider's own gate (no entity's) it is said (a defect), and fails what depends on it: `issue` gives
   * back the write still in flight, and an entry point that writes before it sends (`Actor.create`, `submit`) sends
   * only once it is made (`made`), failing as it would have failed at once if it is refused. (Waiting for the writes
   * before it, `writesBefore`, orders a send; it never failed, so a send whose own write was refused went all the same.)
   */
  const gateOf = (sticky: boolean) => {
    const mine = new Set<Fiber.Fiber<void, unknown>>()
    const reads = new Set<Fiber.Fiber<void, unknown>>()
    let refusal: { readonly error: unknown } | undefined
    return {
      /** Start `write`: refused at once, it throws; still in flight, it is given back (to wait for it, failing as it is
       *  refused), else nothing. */
      issue: (write: Effect.Effect<void, unknown> | undefined): Effect.Effect<void, unknown> | undefined => {
        if (write === undefined) return undefined
        const fiber = Effect.runFork(write)
        const exit = fiber.pollUnsafe()
        if (exit !== undefined) { if (Exit.isFailure(exit)) throw Cause.squash(exit.cause); return undefined }
        mine.add(fiber)
        fiber.addObserver((x) => {
          mine.delete(fiber)
          if (Exit.isSuccess(x)) return
          const error = Cause.squash(x.cause)
          if (sticky) refusal ??= { error }
          else defect(`a store write was refused: ${error instanceof Error ? error.message : String(error)}`)
        })
        return Fiber.join(fiber)
      },
      /** A read of another gate's write still waiting (`Store.waiting`): what this gate lets out waits on it too, and
       *  on an entity's gate its refusal refuses the turn, as a refusal of the entity's own write does (the turn runs
       *  again, decision 481), so nothing leaves on a value the store may never hold (the judge's item 4). */
      depend: (waiting: Effect.Effect<void, unknown> | undefined): void => {
        if (waiting === undefined) return
        const fiber = Effect.runFork(waiting)
        const exit = fiber.pollUnsafe()
        if (exit !== undefined) { if (Exit.isFailure(exit) && sticky) refusal ??= { error: Cause.squash(exit.cause) }; return }
        mine.add(fiber); reads.add(fiber)
        fiber.addObserver((x) => {
          mine.delete(fiber); reads.delete(fiber)
          if (Exit.isFailure(x) && sticky) refusal ??= { error: Cause.squash(x.cause) }
        })
      },
      /** Once every waiting write read so far (`depend`) has been made; dies with the first refused, on an entity's
       *  gate: what a turn writes is issued after it, so a turn refused for what it read writes nothing. */
      read: Effect.suspend(() => Effect.andThen(reads.size === 0 ? Effect.void : Fiber.awaitAll([...reads]),
        Effect.suspend(() => refusal !== undefined ? Effect.die(refusal.error) : Effect.void))) as Effect.Effect<void>,
      /** Once every write issued so far and every waiting write read (`depend`) has ended, refused or not: what a send
       *  of this gate waits for (`writesBefore`), and never fails. */
      before: (): Effect.Effect<void> | undefined => mine.size === 0 ? undefined : Effect.asVoid(Fiber.awaitAll([...mine])),
      /** Once every write issued so far has been made; dies with the first refused, on an entity's gate. */
      settled: Effect.suspend(() => Effect.andThen(mine.size === 0 ? Effect.void : Fiber.awaitAll([...mine]),
        Effect.suspend(() => refusal !== undefined ? Effect.die(refusal.error) : Effect.void))) as Effect.Effect<void>
    }
  }
  type Gate = ReturnType<typeof gateOf>
  /** An entity's store, its reads gated (`depend`): a value read that a write of another gate (or another entity's,
   *  or the provider's own) still waits to make holds the entity's turn until it is made, and refuses the turn if it is
   *  refused. */
  const readingThrough = <S extends ShemProvider.Store["Service"]>(s: S, gate: Gate): S => s.waiting === undefined ? s : ({
    ...s,
    load: (id: string) => { gate.depend(s.waiting!(id)); return s.load(id) },
    ...(s.ids !== undefined ? { ids: () => { const ids = s.ids!(); for (const id of ids) gate.depend(s.waiting!(id)); return ids } } : {})
  })
  /** The provider's own writes (leases, records and marks made outside any entity). */
  const base = gateOf(false)
  /** Once `writes` (the provider's own, `issue` gave back) are made; refused, dies with the refusal, as one refused at
   *  once throws (`undo` first): an entry point that writes before it sends fails the same, whenever its write is
   *  refused, and sends nothing. */
  const made = (writes: ReadonlyArray<Effect.Effect<void, unknown> | undefined>, undo: () => void = () => {}): Effect.Effect<void> => {
    const waiting = writes.filter((w) => w !== undefined)
    return waiting.length === 0 ? Effect.void : Effect.catchCause(Effect.asVoid(Effect.all(waiting)), (cause) => Effect.andThen(Effect.sync(undo), Effect.die(Cause.squash(cause))))
  }
  /** Once the writes in flight now of the sending flow's gate have ended (what a send waits for): an entity's own writes
   *  and the waiting writes its turns read (`depend`), or, from outside any entity, the provider's own (`base`). Never
   *  another entity's: a slow write of actor A does not hold a send of B (ticket 305, decision 434's per-entity gate). */
  const writesBefore = (gate: Gate): Effect.Effect<void> | undefined => gate.before()
  /** An entity's handlers, each answered once the writes it issued are made. A turn the runner's close refuses (one of
   *  its writes given up at the close's deadline, `CloseGaveUp`) never ends, as a stopped provider's turns do
   *  (`Effect.never`): Effect Cluster's drain cuts it off, at once for a request interrupted on termination and at its
   *  entity termination timeout for the rest, and an interrupted request is left for replay, neither answered nor
   *  restarted from here. Died of, Effect Cluster restarted the entity, and a close begun within the restart's delay
   *  waited out the whole termination timeout whatever the request (f2-land15f, CB1; CB2). Effect Cluster has no
   *  public ending that is neither restarted nor answered before its drain: `ClusterSchema.Abandon` is heeded only by
   *  a retired manager, and the drain retires it after this runner's close has run. */
  // (a persisted message of another protocol, decision 570: dropped, by name, never read; the call it carries, where
  // its wire still names one and who waits for it, failed there, `ProtocolRefused`)
  const behind = <H extends Record<string, (request: never) => object>>(gate: Gate, address: { readonly entityType: string; readonly entityId: string }, handlers: H): H =>
    Object.fromEntries(Object.entries(handlers).map(([tag, handler]) => [tag, (request: never) => {
      const payload = (request as { readonly payload?: unknown }).payload
      if ((payload instanceof Envelope || payload instanceof Later || payload instanceof TimerCancel) && payload.p !== PROTOCOL)
        return droppedOfProtocol(address, tag, payload)
      return Rpc.wrapMap(handler(request) as Effect.Effect<unknown, unknown>, (e) => Effect.catchCause(Effect.tap(e, () => gate.settled), (cause) => refusedByClose(cause) ? Effect.never : Effect.failCause(cause)))
    }])) as H
  /** A turn's end of the runner's close refusing its write: a defect, `CloseGaveUp`, and no interruption. */
  const refusedByClose = (cause: Cause.Cause<unknown>): boolean => !Cause.hasInterrupts(cause) && cause.reasons.some((r) => Cause.isDieReason(r) && r.defect instanceof CloseGaveUp)
  const droppedOfProtocol = (address: { readonly entityType: string; readonly entityId: string }, tag: string, payload: Envelope | Later | TimerCancel): Effect.Effect<unknown> => Effect.gen(function* () {
    const of = payload.p === undefined ? `a protocol before ${CARRIED_SINCE} (it carries none)` : `protocol ${payload.p}`
    const detail = `${address.entityType}(${address.entityId}) runs Shem's Cluster protocol ${PROTOCOL}, and its ${tag} message was sent at ${of}`
    let told = ""
    const wire = (() => { try { return "wire" in payload ? JSON.parse(payload.wire) as Partial<Record<string, unknown>> : undefined } catch { return undefined } })()
    if (wire !== undefined && (wire.t === "invoke" || wire.t === "call") && typeof wire.handle === "string" && typeof wire.replyTo === "object" && wire.replyTo !== null && (wire.replyTo as { kind?: unknown }).kind !== "void") {
      const kind = wire.t === "call" ? "function" : "actor"
      const name = wire.t === "call" ? String(wire.name) : address.entityType.replace(/^Shem\//, "")
      const x = yield* Effect.exit(Effect.sync(() => send(wire.replyTo as Address, { t: "end", handle: wire.handle as string, exit: unavailableExit(kind, name, { _tag: "ProtocolRefused", detail }, false), toCaller: true })))
      told = Exit.isSuccess(x) ? "; its caller told, ProtocolRefused" : `; its caller could not be told: ${Cause.pretty(x.cause).slice(0, 200)}`
    }
    yield* Effect.logWarning(`shem-cluster: dropped: ${detail} (decision 570)${told}`)
    // (a message answered with text, ticket 118 F2's: "" names no answer its sender reads)
    return tag === "CancelTimer" ? false : tag === "Claim" || tag === "Ended" || tag === "Attach" ? "" : undefined
  })
  /**
   * A timer's copy reaching the entity that keeps it (ticket 71), read against Shem's record of the timer
   * (`TimerRecord`, in the entity's store `s`, written through its `gate`): cancelled, the copy is dropped (`true`), and
   * the persisted copy's arrival noted (`dropped`, from which the record is kept `TIMER_HOLD`); pending, the record is
   * taken out, so the timer has fired from here on (a cancel answers false), and the copy goes on; none (it fired
   * already, or a timer kept no record), it goes on. An on-time copy come too late, which the turn drops anyway, leaves
   * the record to the persisted copy. The entity handles its messages one at a time, a cancel among them, so exactly
   * one of the cancel and the firing finds the record pending.
   */
  const timerArrived = (s: typeof store, gate: Gate, id: string, by: "F" | "L", at: number): boolean => {
    const k = TIMER_KEY + id
    const rec = timerRecordOf(s.load(k))
    if (rec === undefined) return false
    if (rec.cancelled !== undefined) {
      if (by === "L" && rec.dropped === undefined) gate.issue(s.save(k, JSON.stringify({ ...rec, dropped: Date.now() } satisfies TimerRecord)))
      return true
    }
    if (by === "F" && Date.now() > at + FIRE_WINDOW) return false
    gate.issue(s.remove ? s.remove(k) : s.save(k, ""))
    return false
  }
  /** A cancel (`CancelTimer`) reaching the entity that keeps the timer: `true` if its record was pending (now marked
   *  cancelled by this cancel, answered once that is written: `behind`) or was cancelled by this very cancel (delivered
   *  again); `false` if it fired (no record), was cancelled by another, or is another target's (`matches`). */
  const cancelArrived = (s: typeof store, gate: Gate, c: TimerCancel, matches: (r: TimerRecord) => boolean): boolean => {
    const k = TIMER_KEY + c.timer
    const rec = timerRecordOf(s.load(k))
    if (rec === undefined || !matches(rec)) return false
    if (rec.cancelled !== undefined) return rec.cancelled === c.id
    gate.issue(s.save(k, JSON.stringify({ ...rec, cancelled: c.id } satisfies TimerRecord)))
    return true
  }
  /** The records of cancelled timers whose persisted copy came more than `TIMER_HOLD` ago, removed (every minute, by
   *  each runner, over a store that lists its ids; over one that cannot, they stay). */
  const sweepTimers = (): void => {
    if (stopped || !store.ids) return
    const now = Date.now()
    for (const k of store.ids()) {
      if (!k.startsWith(TIMER_KEY)) continue
      const rec = timerRecordOf(store.load(k))
      if (rec?.dropped !== undefined && now - rec.dropped > TIMER_HOLD) base.issue(store.remove ? store.remove(k) : store.save(k, ""))
    }
  }
  // (an earlier version's list of collected calls, no longer read: ticket 16)
  if (store.remove && store.load(ENDED_CALLS) !== undefined) base.issue(store.remove(ENDED_CALLS))
  // once the provider's scope ends it writes nothing more to the store (a new provider may be using it)
  let stopped = false
  /** How long a caller waits on an invocation whose turn the store keeps refusing before it hears `Unavailable`
   *  (`StoreRefused`, `ran: true`; decision 481): `ShemProvider.RefusedTurnWait`, or, unset, the runners' lease
   *  (`unshardedWait`). The cluster delivers the message again all the while, so the call may yet be applied. */
  const refusedTurnWait = yield* Effect.service(ShemProvider.RefusedTurnWait)
  /** By actor and handle, invocations whose turn the store refused in this process, not yet saved: the timer that tells
   *  the caller `Unavailable` at the bound, or `"told"` once it has. */
  const refusedCalls = new Map<string, ReturnType<typeof setTimeout> | "told">()
  /** `turn`, an invocation's delivery: a refusal of it starts its caller's bound (once); its success ends it. */
  const boundRefused = (actor: string, self: string, json: string, turn: Effect.Effect<void, unknown>): Effect.Effect<void, unknown> => {
    const w = JSON.parse(json) as Wire
    if (w.t !== "invoke" || w.replyTo.kind === "void") return turn
    const k = `${self}|${w.handle}`, replyTo = w.replyTo, handle = w.handle
    return Effect.onExit(turn, (exit) => Effect.sync(() => {
      const t = refusedCalls.get(k)
      if (Exit.isSuccess(exit)) { if (t !== undefined) { if (t !== "told") clearTimeout(t); refusedCalls.delete(k) } return }
      if (t !== undefined || stopped || Cause.hasInterruptsOnly(exit.cause)) return
      const since = Date.now(), wait = refusedTurnWaitOf(refusedTurnWait, unshardedWait())
      const why = Cause.squash(exit.cause)
      const timer = setTimeout(() => {
        if (stopped || refusedCalls.get(k) !== timer) return
        refusedCalls.set(k, "told")
        const detail = `the store refused its turn for ${Date.now() - since} ms (RefusedTurnWait ${wait} ms): ${why instanceof Error ? why.message : String(why)}; it is still tried`
        send(replyTo, { t: "end", handle, exit: unavailableExit("actor", actor, { _tag: "StoreRefused", detail }, true), toCaller: true })
      }, wait)
      ;(timer as { unref?: () => void }).unref?.()
      refusedCalls.set(k, timer)
    }))
  }
  // (ticket 13: one version of Shem's Cluster protocol at a time on a cluster, `protocolGuard`; a runner taken as gone
  // while another protocol's has started stops, as when its scope ends)
  // (the runner's close cell, which this provider's store writes heed: its close's one deadline, ticket 176)
  const closeCell = yield* RunnerClose
  yield* protocolGuard(store, PROTOCOL, GUARD_TIMING, (why) => { stopped = true; console.error(why) }, closeCell)
  // (beside no live runner of another protocol now: the working records an earlier one left, dropped by name)
  yield* sweepBoundary(store, PROTOCOL)
  // and what it runs (function calls, timers) is interrupted, as on memory (decision 220; the finalizer is added
  // last, below, so it runs before the entities' own: a function call ends before its entity waits on it)
  const fibers = new Set<Fiber.Fiber<unknown, unknown>>()
  /** The function runs going here, by fiber, with what names them (ticket 425: a stop that waits on them reports them). */
  const fnRunsGoing = new Map<Fiber.Fiber<unknown, unknown>, { readonly name: string; readonly handle: string }>()
  /** `wait`, reporting each run `who()` names at each mid-call bound until it ends (ticket 425's law: nothing a run
   *  asked to stop holds is freed before its end, its uninterruptible part included, and an end that does not come is
   *  said, never waited on in silence). */
  const reportingUntil = <A>(wait: Effect.Effect<A>, who: () => ReadonlyArray<{ readonly name: string; readonly handle: string }>, held: string): Effect.Effect<void> => Effect.suspend(() => {
    const since = Date.now()
    const tick = Effect.andThen(Effect.sleep(Duration.millis(testing.midCallBound)),
      Effect.suspend(() => Effect.forEach(who(), (r) => Effect.logWarning(runUnendedWords(r.name, r.handle, Date.now() - since, held)), { discard: true })))
    return Effect.raceFirst(Effect.asVoid(wait), Effect.forever(tick))
  })
  const services = yield* Effect.context<never>()
  const run = <A, E>(e: Effect.Effect<A, E, never>) => {
    const f = Effect.runForkWith(services)(e)
    fibers.add(f as Fiber.Fiber<unknown, unknown>)
    f.addObserver(() => { fibers.delete(f as Fiber.Fiber<unknown, unknown>) })
    return f
  }
  const defect = (message: string) => { run(Effect.logError(message)) }
  /** For tests only (`shem/internal/system`, not API): how long an ended call that is fenced is kept (`END_HOLD`), how
   *  long a poll waits for news here (`POLL_WAIT`), and, once `polls` is set, each call's polls answered here: how many
   *  wait, how many were answered, and how many of those carried its end. */
  // (`parked`: by actor, how many of its messages wait for room for a caller's elements, for tests' handshakes;
  // `looks`: how many of `takeOver`'s looks found shards held here and none taken anew, so a test knows its actors are
  // no longer woken by one)
  // (`sweeps`: what the sweeps of records past their deadline took, deleted, had refused, and held for a reader whose
  // lease is live, and the passes it made, `sweepDue`; `resident`: the `ShemCall` entities this runner holds now, by handle)
  const testing: { hold: number; pollWait: number; startBound: number; midCallBound: number; polls?: Map<string, { waiting: number; answered: number; ended: number }>; parked: Map<string, number>; inwait: Map<string, number>; sweeps: { taken: number; deleted: number; refused: number; held: number; passes: number }; resident: Set<string>; looks: number } = { hold: END_HOLD, pollWait: POLL_WAIT, startBound: startBoundOf(undefined), midCallBound: midCallBoundOf(undefined), parked: new Map(), inwait: new Map(), sweeps: { taken: 0, deleted: 0, refused: 0, held: 0, passes: 0 }, resident: new Set(), looks: 0 }
  /**
   * The sweep's timer (ticket 32, decision 638): one per provider, armed for the earliest deadline marked in the shards
   * this runner holds (`nap`), so a runner sweeps when a record falls due and does nothing while none is. Armed again:
   * after each sweep, for what is next; by a record's end, once its mark and its stamped head are written, when its
   * deadline comes before the one armed (`stamp`); and by `takeOver`, when shards are taken anew (a shard handed over,
   * a runner started: the marks already there). A record a sweep held (its reader's lease live, its head not stamped
   * yet, its deletion refused) waits in `deferred` until its own time (the lease's end; for the others, its stamp, or
   * its shard taken anew), skipped by the index meanwhile, so it is not looked at again before.
   */
  const deferred = new Map<string, { readonly shard: string; readonly at: number }>()
  let armedAt: number | undefined
  let rearm: (() => void) | undefined
  /** Wake the sweep's timer, if it is armed later than `until` (or for nothing, or `until` is not given); `handle`, a
   *  record stamped, is no longer deferred. */
  const armSweep = (until?: number, handle?: string): void => {
    if (handle !== undefined) deferred.delete(handle)
    if (rearm !== undefined && (until === undefined || armedAt === undefined || until < armedAt)) rearm()
  }
  /**
   * One run of a function call at a time, heard by its receiver (ticket 27). A call whose runner ends mid-run runs again
   * elsewhere, and a run again need not answer the same (an LLM's stream does not): each run is numbered, by the call's
   * own count (`~fnrun/<entity>`, kept until its `Run` is answered for good, `Settle`, so a run again is always numbered
   * past every earlier run of it; past an earlier version's sequence, `~fnruns`, too). Its answers carry `#r<run>#<n>`
   * in their ids, so the message storage keeps each run's apart, and the run in the wire. The receiver passes on the
   * first run it hears of a call, kept with its own state, saved in the same write as the wire's effect: an actor's
   * host keeps it with the request it made (`Outgoing.heard`), a caller's record in its head (`CallHead.heard`). One of
   * an earlier run is dropped (a lost run's answer arriving late); one of a later run means the run it was hearing is
   * lost and another has begun: the receiver hears interruption instead, once, and the later run is stopped (an `Input`
   * end to the call, sent by the receiver once its interruption is saved: in the actor's outbox, or before the record's
   * head is saved), so nothing of it runs on unheard. An actor's element of a run for a request it no longer waits on
   * (it heard the call's end, or lost the run it heard) stops that run too, before its turn is saved: a runner that died
   * right after saving a run's end, its `Run` not yet answered, leaves the call to run again after its caller heard the
   * end, and that run would otherwise go on unheard until its runner stopped (ticket 477). (Ticket 27's marks under `~run/`, written apart from the
   * receiver's state, could be left for good, written by a late element after the receiver was done with the call, and
   * a store shared across processes could set the one sequence of run numbers back. They are not read: state saved by
   * an earlier version is not supported.)
   */
  const runOf = (id: string): { readonly run: number; readonly fn: string } | undefined => {
    const tag = /#r(\d+)#\d+$/.exec(id)
    return tag === null ? undefined : { run: Number(tag[1]), fn: id.slice(0, tag.index) }
  }
  const hosted = new Map<string, { impl: ActorImpl<any, any, any, any>; functions: ReadonlyMap<string, FunctionService> }>()
  const registered = new Map<string, FunctionService>()
  const core = new Map<string, FunctionService>([[Timer.Sleep.name, { definition: Timer.Sleep as unknown as Definition<Signature>, call: (a: unknown) => Effect.sleep((a as { millis: number }).millis) }]])
  // (function implementations built over this provider, by name, and the implementation each call triggered at a time
  // from Effect code in this process was made through, by handle: what a kept call runs, ticket 14, as on memory)
  const implementations = new Map<string, FunctionService>()
  const triggeredWith = new Map<string, FunctionService>()
  /** Every function this host hosts, registered first: a kept run's clients (`keptRun`, ticket 297). */
  const hostFunctions = (): Array<FunctionService> => [...registered.values(), ...implementations.values(), ...[...hosted.values()].flatMap((h) => [...h.functions.values()])]
  /** Every actor this host hosts: a kept run's evidence of them (`keptRun`, ticket 297). */
  const hostActors = () => [...hosted.values()].map((h) => h.impl.definition)
  /** Completed when an implementation of a function becomes known here: a kept call waiting for one looks again. */
  let functionsChanged = Deferred.makeUnsafe<void>()
  const changed = () => { const d = functionsChanged; functionsChanged = Deferred.makeUnsafe<void>(); Deferred.doneUnsafe(d, Effect.void) }
  /** The implementation a call triggered from Effect code runs: the one its caller saw (made in this process), else one
   *  registered, built here, or hosted with any actor (as memory's `implementationOf`). */
  const triggeredImplementation = (wire: Extract<Wire, { t: "call" }>): FunctionService | undefined => {
    const f = core.get(wire.name) ?? triggeredWith.get(wire.handle) ?? registered.get(wire.name) ?? implementations.get(wire.name)
    if (f) return f
    for (const h of hosted.values()) { const g = h.functions.get(wire.name); if (g) return g }
    return undefined
  }
  /** Actors created by this process (their `init` may still be on its way). */
  const createdHere = new Set<string>()
  type Sender = (p: never, o: { discard: true }) => Effect.Effect<void, unknown>
  const clients = new Map<string, (key: string) => { readonly Deliver: Sender; readonly DeliverLater: Sender; readonly Fire: Sender; readonly Wake: Sender }>()
  const callClient = yield* sharding.makeClient(CallEntity)
  const fnClient = yield* sharding.makeClient(FnEntity)
  const tableClient = yield* sharding.makeClient(FnTableEntity)

  /** A send to the cluster, tried again (backing off, up to 5 s apart) while the message storage refuses it, until the
   *  provider stops: refused once and dropped, what an actor's turn sent (kept in its outbox, sent again only when the
   *  actor was next restored), a function call's end, or a call from Effect code never arrived while the runner lived,
   *  and its caller waited for ever (adversarial pass 125). */
  const retrying = <A>(e: Effect.Effect<A, unknown>, delay = 100): Effect.Effect<A, unknown> => Effect.catchCause(e, (cause) =>
    stopped || Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.andThen(realSleep(delay), Effect.suspend(() => retrying(e, Math.min(delay * 2, 5_000)))))
  /** Sends to one destination go one after another, so they arrive in the order sent (an invocation before its
   *  elements, elements before the end); `done` once this one is handed to the cluster. `once`: an acknowledging send
   *  from outside (`kept`), tried once: refused, its operation is interrupted (adversarial pass 124). */
  const tails = new Map<string, Fiber.Fiber<void>>()
  /** Calls from Effect code whose `ShemCall` entity has not been told their caller is done (`awaitEnd`). */
  // (by handle, what its `Done` says: "left" while its caller waits; "ended" or "interrupted" once the caller is done, kept
  // until that `Done` is handed over, so a stop that cuts it off sends it again, ticket 29)
  const waitingCalls = new Map<string, "left" | "ended" | "interrupted">()
  // (`chain`: one function run's answers, which all go to one destination: a send given up (`retrying` gives up once
  // the provider stops, or on an interruption) abandons the rest of them, so an end is never handed over without an
  // element it counts; the run's `Run` then stays unanswered, and is run again (decision 462, 411). Kept going, the end
  // could be saved without its element, and its receiver, holding it for that element, waited for ever.) An actor's
  // outbox keeps one per destination (`flush`), its give-up told (`stalled`), so the actor sends the rest again.
  const ordered = (to: string, send: Effect.Effect<void, unknown>, done?: () => void, once = false, chain?: Chain, gate: Gate = base): void => {
    const previous = tails.get(to)
    const holder: { fiber?: Fiber.Fiber<void>; over?: boolean } = {}
    const before = writesBefore(gate)
    const attempt = once ? send : chain === undefined ? retrying(send)
      : Effect.onExit(retrying(send), (exit) => Effect.sync(() => { if (Exit.isFailure(exit) && !chain.gaveUp) { chain.gaveUp = true; chain.stalled?.() } }))
    const sent = Effect.suspend(() => chain?.gaveUp ? Effect.void : Effect.ignore(Effect.tap(attempt, () => Effect.sync(() => done?.()))))
    const gated = before === undefined ? sent : Effect.andThen(before, sent)
    holder.fiber = run(Effect.ensuring(Effect.andThen(previous ? Fiber.await(previous) : Effect.void, gated),
      Effect.sync(() => { holder.over = true; if (holder.fiber !== undefined && tails.get(to) === holder.fiber) tails.delete(to) })))
    // (one that ended before `run` returned, its send done at once, is not kept: kept, it stayed in `tails` for good,
    // one per destination, pass 109)
    if (!holder.over) tails.set(to, holder.fiber)
    else if (tails.get(to) === previous && previous !== undefined) tails.delete(to)
  }
  /** Clients of actor entities this process does not host (to wake one whose wire waits for room, `Room`). */
  const roomClients = new Map<string, (key: string) => { readonly Room: Sender }>()
  /** Tell the actor `actor`/`key` that room may have come for a caller (`token`: the wait, its `Room`'s id). */
  const wakeRoom = (actor: string, key: string, token: string, gate: Gate = base): void => {
    const hostedClient = clients.get(actor)
    const send = (c: (key: string) => { readonly Room: Sender }) => ordered(`a:${actor}/${key}`, c(key).Room(new Envelope({ p: PROTOCOL, id: `room:${token}`, wire: "{}" }) as never, { discard: true } as never) as Effect.Effect<void, unknown>, undefined, false, undefined, gate)
    if (hostedClient !== undefined) return send(hostedClient as never)
    const known = roomClients.get(actor)
    if (known !== undefined) return send(known)
    run(Effect.flatMap(sharding.makeClient(entityOf(actor)), (c) => Effect.sync(() => { roomClients.set(actor, c as never); send(c as never) })))
  }
  /** Once what was sent to a destination so far is handed to the cluster. */
  const handedOverTo = (to: string): Effect.Effect<void> => {
    const tail = tails.get(to)
    return tail ? Effect.asVoid(Fiber.await(tail)) : Effect.void
  }
  const actorPlace = (actor: string, key: string) => `a:${actor}/${respelled(hosted.get(actor)?.impl.definition, key)}`
  const handedOver = (actor: string, key: string) => handedOverTo(actorPlace(actor, key))

  /** A timer's on-time send, once due by the wall clock, never before (Shem's `sleepUntil`; Effect's sleep waits past
   *  2^31 ms in steps, so a far-off one too). */
  const onTime = (at: number, fire: Effect.Effect<void>): Fiber.Fiber<void> => run(Effect.andThen(sleepUntil(at), fire))
  /** The on-time sends of actors' sleeps still waiting, by actor and the sleep's handle: an interrupted sleep's is
   *  stopped (`Transport.cancel`; kept, each interrupted sleep held a fiber until its time, pass 109). */
  const timerFibers = new Map<string, Fiber.Fiber<void>>()

  /**
   * Hand one wire to the cluster: to an actor by `Deliver` (or `DeliverLater`, and an on-time `Fire`, when due
   * later), to an external caller by `Complete`, to a function call by `Run` or `Input`. `from` names the
   * sender (a function call's entity is the caller's, with the handle); `done` once handed over (`applied`: once
   * the actor has applied it, for a creation or a trigger, so a scope ending right after loses nothing).
   */
  // (the persisted send of a timer or of a call triggered at a time: its fiber, given back, so `triggerAt` answers once it is saved)
  // (`chain`: a function run's answers, `ordered`)
  const dispatch = (o: Out, from: string, done?: () => void, applied = false, once = false, chain?: Chain, gate: Gate = base): Fiber.Fiber<void> | void => {
    const { to, wire } = o
    const json = JSON.stringify(wire)
    if (o.at !== undefined) {
      // (a whole millisecond, rounded up: the message storage keeps its time in whole milliseconds, and a sleep of
      // 2.25 ms kept as 2 was delivered a quarter of a millisecond early, properties-timers (b) found)
      const at = Math.min(Math.ceil(o.at), MAX_DATE)
      const c = to.kind === "actor" ? clients.get(to.actor) : undefined
      if (to.kind === "actor" && c) {
        const key = respelled(hosted.get(to.actor)?.impl.definition, to.key)
        // (persisted, and sent on time by this process too; whichever comes first is applied, once: `fireOnce`. A timer
        // whose on-time send fails, or whose runner ends, is left to the persisted copy.)
        // (`done` only once it is saved: one cut off by a stop, or refused, is not handed over, pass 124)
        const later = c(key).DeliverLater(new Later({ p: PROTOCOL, id: o.id, wire: json, at: DateTime.makeUnsafe(at) }) as never, { discard: true }) as Effect.Effect<void, unknown>
        // (after the writes before it, as every send: `ordered`)
        const before = writesBefore(gate) ?? Effect.void
        const persisted = run(Effect.andThen(before, Effect.ignore(Effect.tap(once ? later : retrying(later), () => Effect.sync(() => done?.())))))
        const sleep = wire.t === "end" && wire.toCaller ? `${to.actor}/${key}|${wire.handle}` : undefined
        // (kept by its sleep until it ends, so an interrupted sleep stops it; one already due may end before `onTime`
        // returns, and is not kept: kept, it stayed for ever, the properties found once `sleepUntil` no longer
        // waited a turn for a time already reached, properties-faults "once quiet")
        let f: Fiber.Fiber<void> | undefined
        let ended = false
        f = onTime(at, Effect.ensuring(Effect.andThen(before, Effect.ignore(c(key).Fire({ id: o.id, wire: json, at } as never, { discard: true }))),
          Effect.sync(() => { ended = true; if (sleep !== undefined && f !== undefined && timerFibers.get(sleep) === f) timerFibers.delete(sleep) })))
        if (sleep !== undefined && !ended) timerFibers.set(sleep, f)
        return persisted
      } else { onTime(at, Effect.sync(() => dispatch({ id: o.id, to, wire }, from))); done?.() }
      return
    }
    switch (to.kind) {
      case "actor": {
        // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
        const key = respelled(hosted.get(to.actor)?.impl.definition, to.key)
        const c = clients.get(to.actor)
        if (!c) { defect(`no actor type ${to.actor} is hosted here`); return done?.() }
        const envelope = new Envelope({ p: PROTOCOL, id: o.id, wire: json }) as never
        return ordered(`a:${to.actor}/${key}`, applied ? (c(key).Deliver as (p: never) => Effect.Effect<void, unknown>)(envelope) : c(key).Deliver(envelope, { discard: true }), done, once, chain, gate)
      }
      case "client":
        return ordered(`c:${to.id}`, callClient(to.id).Complete(new Envelope({ p: PROTOCOL, id: o.id, wire: json }), { discard: true }), done, false, chain, gate)
      case "function": {
        if (wire.t !== "call" && wire.t !== "element" && wire.t !== "end") return done?.()
        const entity = `${from}|${wire.handle}`
        // a call's id is its entity's: sent again (a restored actor's recovery), it is the same message
        return ordered(`f:${entity}`, wire.t === "call"
          ? fnClient(entity).Run(new Envelope({ p: PROTOCOL, id: `call:${entity}`, wire: json }), { discard: true })
          : fnClient(entity).Input(new Envelope({ p: PROTOCOL, id: o.id, wire: json }), { discard: true }), done, false, chain, gate)
      }
      case "void": return done?.()
    }
  }
  /** A wire from outside any entity (a client's call, a creation, a trigger). */
  const send = (to: Address, wire: Wire, at?: number, applied = false, done?: () => void, once = false, gate: Gate = base): Fiber.Fiber<void> | void =>
    dispatch(at === undefined ? { id: Idempotency.fresh(), to, wire } : { id: Idempotency.fresh(), to, wire, at }, "-", done, applied, once, undefined, gate)
  /**
   * An acknowledging send from outside (a creation, a trigger, a triggerAt, a submit): `go` sends it, with the callback
   * to run once it is handed over (applied, or saved in the message storage); `after` waits for that. It answers only if
   * the send was handed over, and is interrupted if not: a stop cutting the send off (the provider interrupts its
   * fibers) ends the wait as well, and it answered as if kept, the operation lost (adversarial pass 124).
   */
  const kept = (go: (done: () => void) => Fiber.Fiber<void> | void, after: () => Effect.Effect<void>): Effect.Effect<void> => Effect.suspend(() => {
    let ok = false
    const f = go(() => { ok = true })
    return Effect.andThen(f ? Effect.asVoid(Fiber.await(f)) : after(), Effect.suspend(() => ok ? Effect.void : Effect.interrupt))
  })

  /** Hand a send to the cluster after what this process sent to `to` before: done once it is handed over; never, once
   *  the provider stops (the send was cut off, or will be). */
  const handover = (to: string, send: Effect.Effect<void, unknown>, gate: Gate = base): Effect.Effect<void> => Effect.suspend(() => {
    if (stopped) return Effect.never
    const d = Deferred.makeUnsafe<void>()
    ordered(to, send, () => { Deferred.doneUnsafe(d, Effect.void) }, false, undefined, gate)
    return Effect.andThen(Deferred.await(d), Effect.suspend(() => stopped ? Effect.never : Effect.void))
  })
  /** `dispatch`, done once the wire is handed over (never, once the provider stops). */
  const handedOut = (o: Out, from: string, gate: Gate = base): Effect.Effect<void> => Effect.suspend(() => {
    if (stopped) return Effect.never
    const d = Deferred.makeUnsafe<void>()
    dispatch(o, from, () => { Deferred.doneUnsafe(d, Effect.void) }, false, false, undefined, gate)
    return Effect.andThen(Deferred.await(d), Effect.suspend(() => stopped ? Effect.never : Effect.void))
  })
  type Status = "pending" | "answered" | "absent"
  /** Where a message to an entity stands in the message storage: still to be answered, answered (its reply saved), or
   *  absent (never sent, or collected `retention` after it was answered). Asked again while the storage fails. */
  const statusOf = (address: EntityAddress.EntityAddress, tag: string, id: string, delay = 50): Effect.Effect<Status> => Effect.suspend(() => {
    if (stopped) return Effect.never
    const once = Effect.flatMap(messages.requestIdForPrimaryKey({ address, tag, id }), (rid) => Option.isNone(rid) ? Effect.succeed<Status>("absent")
      : Effect.map(messages.repliesForUnfiltered([rid.value]), (rs): Status => rs.some((r) => r._tag === "WithExit") ? "answered" : "pending"))
    return Effect.catchCause(once, (cause) => Cause.hasInterruptsOnly(cause) ? Effect.interrupt
      : Effect.andThen(realSleep(delay), statusOf(address, tag, id, Math.min(delay * 2, 5_000))))
  })
  /** Once a message is no longer to be answered: its handler, here or on the runner that holds its entity next, answers
   *  it (each waits on this only once its handler has nothing left to do but answer). */
  const untilAnswered = (address: EntityAddress.EntityAddress, tag: string, id: string, delay = 20): Effect.Effect<void> =>
    Effect.flatMap(statusOf(address, tag, id), (s) => s !== "pending" ? Effect.void : Effect.andThen(realSleep(delay), untilAnswered(address, tag, id, Math.min(delay * 2, 1_000))))

  // ---- leases: whether the process of a call from Effect code is still there (its record's `Open` watches)
  /** The owner this process's calls from Effect code are opened under: a lease (`~owner/<owner>`, a number it changes
   *  every `LEASE_REFRESH`) kept while any of them waits, removed once none does. Found removed (taken as gone, by a
   *  record whose `Open` saw it unchanged for `LEASE_TTL`: a process stalled that long), it is not written again: each
   *  record that took it as gone fenced its call (`fence`: a call still running interrupted and its record collected, so
   *  its caller hears interruption, `lost`; an ended call's record kept `END_HOLD`, so its caller hears the end); new
   *  calls take a new owner. */
  let owner = `o-${Idempotency.fresh()}`
  const leases = new Map<string, { calls: number; value: number; lost?: true }>()
  const leaseKey = (o: string) => `~owner/${o}`
  /** A call opened under `o` (its `Open` handed over): the lease is written with the first. */
  const own = (o: string) => {
    let l = leases.get(o)
    if (l === undefined) { l = { calls: 0, value: 0 }; leases.set(o, l) }
    if (l.calls++ === 0 && !l.lost && !stopped) base.issue(store.save(leaseKey(o), String(++l.value)))
  }
  /** A call opened under `o` whose caller is done: the lease goes with the last. */
  const unown = (o: string) => {
    const l = leases.get(o)
    if (l === undefined || --l.calls > 0) return
    leases.delete(o)
    if (!l.lost && !stopped && store.remove) base.issue(store.remove(leaseKey(o)))
  }
  const renew = Effect.sync(() => {
    if (stopped) return
    for (const [o, l] of leases) {
      if (l.lost || l.calls === 0) continue
      // (its last write still waiting: looked at once it is made; read before, a renewal the store then refused showed
      // a value it never held, and the next look took the lease for lost, the judge's item 4)
      if (store.waiting?.(leaseKey(o)) !== undefined) continue
      if (store.load(leaseKey(o)) !== String(l.value)) { l.lost = true; if (o === owner) owner = `o-${Idempotency.fresh()}` }
      else {
        const value = ++l.value
        const made = base.issue(store.save(leaseKey(o), String(value)))
        // (refused, the store holds the value before: so does the lease, or the next look took it for lost)
        if (made !== undefined) run(Effect.catchCause(made, () => Effect.sync(() => { if (l.value === value) l.value-- })))
      }
    }
  })
  // (a fiber of its own, not among `fibers`, which hold what is under way; stopped with the provider)
  const renewing = Effect.runForkWith(services)(Effect.forever(Effect.andThen(realSleep(LEASE_REFRESH), renew)))
  /** Done once the process that owns `o` is gone: its lease absent, or unchanged, for `LEASE_TTL` (on this runner's
   *  clock). One watch per owner on this runner, however many of its records wait on it. */
  const watchers = new Map<string, { readonly gone: Deferred.Deferred<void>; refs: number; fiber?: Fiber.Fiber<void> }>()
  const watchLease = (o: string, gone: Deferred.Deferred<void>): Effect.Effect<void> => Effect.suspend(() => {
    let last = store.load(leaseKey(o))
    let since = Date.now()
    const look: Effect.Effect<void> = Effect.suspend(() => {
      if (stopped) return Effect.never
      // (a value still waiting to be written, by this process, is no renewal yet: looked at again once it is made, so a
      // renewal the store refuses keeps no owner alive, the judge's item 4)
      if (store.waiting?.(leaseKey(o)) !== undefined) return Effect.andThen(realSleep(LEASE_REFRESH), look)
      const v = store.load(leaseKey(o))
      if (v !== last) { last = v; since = Date.now(); leaseTesting()?.readActed?.("lease seen", leaseKey(o), v) }
      if (Date.now() - since < LEASE_TTL) return Effect.andThen(realSleep(LEASE_REFRESH), look)
      if (v !== undefined && store.remove) base.issue(store.remove(leaseKey(o)))
      Deferred.doneUnsafe(gone, Effect.void)
      return Effect.void
    })
    return look
  })
  const ownerGone = (o: string): Effect.Effect<void> => Effect.acquireUseRelease(
    Effect.sync(() => {
      let w = watchers.get(o)
      if (w === undefined) { const g = Deferred.makeUnsafe<void>(); w = { gone: g, refs: 0 }; watchers.set(o, w); w.fiber = run(watchLease(o, g)) }
      w.refs++
      return w
    }),
    (w) => Deferred.await(w.gone),
    (w) => Effect.sync(() => { if (--w.refs === 0 && watchers.get(o) === w) { watchers.delete(o); if (w.fiber) run(Fiber.interrupt(w.fiber)) } }))

  /**
   * The `ShemCall` entity: an external call's elements and end, kept in the store as they arrive.
   *
   * A call from Effect code is opened here (`Open`): the entity saves its record, hands its invocation to the actor,
   * and hands over after it what the caller sends (`Send`) and the caller's interruption (`Done`), in order. The `Open`
   * stays unanswered, watching the caller's process (its lease), until the record is collected, or marked left once
   * that process is gone, so the record goes whenever and however the caller went. A collected record is a tombstone
   * (`closed`) until its `Open` is answered (`Settle`): an `Open` delivered again finds it, and opens nothing again.
   * A submitted call's record (a receipt's) is saved by its caller (`submit`), and kept.
   */
  yield* sharding.registerEntity(CallEntity, Effect.gen(function* () {
    const address = yield* Entity.CurrentAddress
    // (its writes fenced: a runner that lost this entity's shard writes nothing more of it, `Fenced`)
    const gate = gateOf(true)
    const store = readingThrough(yield* storeOf(address), gate)
    const handle = address.entityId
    testing.resident.add(handle)
    yield* Effect.addFinalizer(() => Effect.sync(() => { testing.resident.delete(handle) }))
    const headKey = `~call/${handle}`
    const openId = `open:${handle}`
    const saved = store.load(headKey)
    let head: CallHead = saved !== undefined ? JSON.parse(saved) as CallHead : { count: 0, seen: [] }
    /** Not a submitted call's record: its `~callee/` found absent once, so for the entity's life (handoff 10b). */
    let plain = false
    // (whether its call was submitted, a receipt's: a `~callee/` read only until it is found absent. An entity's
    // `~callee/` never comes after it is first read: `submit` saves it, in the store every runner shares, before it
    // sends the invocation (and so before anything reaches this entity, its handle fresh), and a call from Effect code
    // never has one; so "absent" is kept, and a plain call reads it once, at its entity's start, not again at its end
    // (`stamp`) or at `Done`. "Present" is read each time: the sweep deletes it, though only once `until` is set, after
    // which `stamp` returns at once; `Done` and `Renew` still see the deletion as before.)
    const receipt = (): boolean => {
      if (plain) return false
      const is = store.load(`~callee/${handle}`) !== undefined
      if (!is) plain = true
      return is
    }
    // A record is there before anything can come for its call: a submitted call's caller saves it before it sends the
    // invocation (`invoke`), and a call from Effect code's `Open` saves it before it hands the invocation over. So an
    // entity with no record ("absent") has a call not opened yet (its `Open` still to come) or ended and collected, and
    // what an actor still sends it (a re-send of an element after the record was collected, however late: nothing is
    // heard after the end, decision 307; since 462 an end waits in the record for every element it counts) is not kept. (Ticket 16: an element opened the record, so one arriving after the record was
    // collected made a new record that never ended; a list of the last 64 collected guarded only against those.)
    // (a submitted call's record is never collected, so one whose callee is recorded is open: a receipt submitted before
    // records were opened first still gets its elements)
    let state: "absent" | "open" | "closed" = head.closed ? "closed" : saved === undefined && !receipt() ? "absent" : "open"
    /** A tombstone is saved (to go at `Settle`). */
    let tomb = head.closed === true
    let changed = Deferred.makeUnsafe<void>()
    const wake = () => { const d = changed; changed = Deferred.makeUnsafe<void>(); Deferred.doneUnsafe(d, Effect.void) }
    /** The waits for room of its caller's input its actor woke lately (`Applied`), and a change to them. */
    const appliedWoken = new Set<string>()
    let appliedChanged = Deferred.makeUnsafe<void>()
    /** Done once the record is collected or marked left (its `Open` is answered then). */
    const finished = Deferred.makeUnsafe<void>()
    if (state === "closed" || head.left) Deferred.doneUnsafe(finished, Effect.void)
    /** The invocation is handed over (a record no `Open` made: its caller sent it): what follows it goes now. */
    let opened = state === "open" && (head.inv === true || head.owner === undefined)
    const waiting: Array<(ok: boolean) => void> = []
    let probing = false
    /** Run `go` once the invocation is handed over, in the order asked (`ok`), or at once if it never will be (`!ok`: a
     *  record collected, or never to be opened, its `Open` answered or gone from the message storage). */
    const afterOpen = (go: (ok: boolean) => void): void => {
      if (opened) return go(true)
      if (state === "closed") return go(false)
      waiting.push(go)
      if (state !== "absent" || probing) return
      probing = true
      run(Effect.flatMap(statusOf(address, "Open", openId), (s) => Effect.sync(() => {
        probing = false
        if (s !== "pending" && state === "absent") for (const g of waiting.splice(0)) g(false)
      })))
    }
    const settleRecord: Effect.Effect<void> = handover(`s:${handle}`, callClient(handle).Settle(new Envelope({ p: PROTOCOL, id: `settle:${handle}`, wire: "{}" }), { discard: true }) as Effect.Effect<void, unknown>, gate)
    /** What a handler finding the record collected does: its tombstone, if any, is settled (the handler that collected it
     *  may have been cut off before handing `Settle` over, and is delivered again). */
    const whenClosed = (): Effect.Effect<void> => tomb ? settleRecord : Effect.void
    /** A deadline stamped (`stamp`), for the sweep's timer once the head that carries it is written. */
    let stamped: number | undefined
    const save = () => {
      const until = stamped
      stamped = undefined
      const written = store.save(headKey, JSON.stringify(head))
      // (its mark, issued before it, is written by then: the store's writes are made in the order issued)
      gate.issue(until === undefined ? written : Effect.tap(written, () => Effect.sync(() => armSweep(until, handle))))
    }
    /** A submitted call's end recorded: its deadline stamped, its submission's retention on, kept with the end, and
     *  marked with its shard (written first, so a head with a deadline always has its mark), ticket 32. (A record an
     *  earlier Shem version ended has no deadline, and is not migrated: Shem had no release before ticket 32.) */
    const stamp = (): void => {
      // (a plain call's `~callee/`, found absent at its start, is not read again: `receipt`)
      if (plain || head.end === undefined || head.until !== undefined) return
      const callee = store.load(`~callee/${handle}`)
      if (callee === undefined) { plain = true; return }
      const asked = (JSON.parse(callee) as { readonly retention?: number }).retention
      const shard = address.shardId.toString()
      head = { ...head, until: Date.now() + (asked ?? retention), shard }
      gate.issue(dueIndex.mark(handle, shard, head.until!))
      stamped = head.until
    }
    /** The indices of the elements stored: those without a gap, and those above one (decision 462). */
    const storedAt = (): Array<number> => [...Array.from({ length: head.count }, (_, i) => i), ...(head.ahead ?? [])]
    /** Its end has come: made (`end`), or held for elements it counts (`held`): the invocation is over. */
    const over = () => head.end !== undefined || head.held !== undefined
    const elementsFrom = (from: number) => {
      const out: Array<unknown> = []
      for (let i = Math.max(0, from); i < head.count; i++) out.push(JSON.parse(store.load(`${headKey}/${i}`) ?? "null"))
      return out
    }
    /** The record's keys gone (a call nobody will ask about again); what still comes for it is not kept. A record its
     *  `Open` made stays a tombstone until `Settle`, handed over before this is answered. */
    const collect = (): Effect.Effect<void> => {
      const made = head.owner !== undefined
      state = "closed"
      Deferred.doneUnsafe(finished, Effect.void)
      for (const g of waiting.splice(0)) g(false)
      wake()
      if (!store.remove) return Effect.void
      for (const i of storedAt()) gate.issue(store.remove(`${headKey}/${i}`))
      // (what its caller read, and its actor's mark of a wait on it: the actor holds nothing for it once the invocation
      // has ended or been interrupted, the interruption handed to it first)
      gate.issue(store.remove(`~read/${handle}`)); gate.issue(store.remove(`~roomwait/${handle}`))
      gate.issue(store.remove(`~applied/${handle}`)); gate.issue(store.remove(`~inwait/${handle}`))
      if (!made) { gate.issue(store.remove(headKey)); return Effect.void }
      head = { count: 0, seen: [], closed: true }
      save()
      tomb = true
      return settleRecord
    }
    /** Its caller is gone (its provider stopped, or its process is gone) while the invocation goes on: the record goes
     *  now if its end has come, else once it comes; what it kept goes now. */
    const markLeft = (): Effect.Effect<void> => {
      if (state !== "open") return Effect.void
      // (an end held for its elements too: nobody will hear them)
      if (over()) return collect()
      if (head.left) return Effect.void
      for (const i of storedAt()) gate.issue(store.remove?.(`${headKey}/${i}`))
      const { ahead: _a, ...rest } = head
      head = { ...rest, count: 0, left: true }
      save()
      // (it reads nothing more, so it holds nothing: a wire of its actor waiting for room for it goes on, as when a
      // caller goes away on every provider)
      gate.issue(store.save(`~read/${handle}`, JSON.stringify({ n: 0, chars: 0, gone: true } satisfies ReadMark)))
      const mark = store.load(`~roomwait/${handle}`)
      if (mark !== undefined) { const w = JSON.parse(mark) as { readonly actor: string; readonly key: string; readonly token: string }; wakeRoom(w.actor, w.key, w.token, gate) }
      Deferred.doneUnsafe(finished, Effect.void)
      wake()
      return Effect.void
    }
    /**
     * Its caller's process is taken as gone (its lease unrenewed for `LEASE_TTL`), which no runner can tell from a
     * process only stalled that long (a GC pause, blocking work, SIGSTOP, a laptop's sleep): the call is fenced.
     * - **Still running**: it is treated as its caller going away (`Done` "interrupted"). The invocation is interrupted
     *   (handed to the actor, after the invocation), and the record collected, so a caller that was only stalled hears
     *   interruption (`lost`) of an invocation that was interrupted, or had ended before the interruption reached it, as
     *   any caller interrupted then does; never of one that runs on (the fifth audit: the record was only marked left,
     *   and the invocation ran to its end while its caller heard interruption, inviting a retry that ran it twice).
     * - **Ended** (its end in the record): nothing is interrupted, and the record is kept `END_HOLD` from the fence
     *   (`fenced`, saved), so a caller that was only stalled hears the end when it resumes, as on memory and SQLite, and
     *   then collects the record (`Done` "ended"); one that never resumes leaves it collected once the hold is over (the
     *   sixth audit: the record was collected at once, and a resumed caller heard interruption of an invocation that had
     *   completed, the retry-runs-it-twice hazard the fence is there to prevent).
     * A runner ending part-way leaves the `Open` unanswered: delivered again, it fences again, under the same ids, and a
     * hold goes on from its saved start.
     */
    const fence: Effect.Effect<void> = Effect.suspend(() => {
      if (state === "closed") return whenClosed()
      if (state !== "open") return Effect.void
      // (ended: its end made, or held for its elements, which still come, decision 462)
      if (over()) {
        if (head.fenced === undefined) { head = { ...head, fenced: Date.now() }; save() }
        const rest = Math.max(0, (head.fenced ?? 0) + testing.hold - Date.now())
        return Effect.andThen(Effect.raceFirst(Deferred.await(finished), realSleep(rest)),
          Effect.suspend(() => stopped ? Effect.never : state === "closed" ? whenClosed() : state === "open" ? collect() : Effect.void))
      }
      const interrupt = head.to === undefined ? Effect.void
        : handedOut({ id: `intr:${handle}`, to: head.to, wire: { t: "end", handle, toCaller: false } }, "-", gate)
      return Effect.andThen(interrupt, Effect.suspend(() => stopped ? Effect.never : state === "closed" ? whenClosed() : state === "open" ? collect() : Effect.void))
    })
    /** An opened record's `Open`, on: its invocation handed to the actor (once), then its caller's process watched. */
    const opening = (o: { readonly owner: string; readonly to: Address; readonly invoke: Wire }): Effect.Effect<void> => {
      const owned = head.owner ?? o.owner
      const forward = head.inv ? Effect.void : Effect.andThen(handedOut({ id: `inv:${handle}`, to: o.to, wire: o.invoke }, "-", gate),
        Effect.sync(() => { if (state === "open" && !head.inv) { head = { ...head, inv: true }; save() } }))
      return Effect.andThen(forward, Effect.suspend(() => {
        opened = true
        for (const g of waiting.splice(0)) g(true)
        // (fenced already, its end come, before a runner's end: its process is gone, its lease never written again, so
        // the hold goes on)
        if (head.fenced !== undefined && over() && state === "open") return fence
        return Effect.andThen(
          Effect.raceFirst(Effect.as(Deferred.await(finished), false), Effect.as(ownerGone(owned), true)),
          (gone) => Effect.suspend(() => {
            if (stopped) return Effect.never
            if (gone) return fence
            return state === "closed" ? whenClosed() : Effect.void
          }))
      }))
    }
    /** `Open`'s turn: the call's record made, if absent, and the invocation sent (`opening`). */
    const open = (payload: Envelope) => {
      if (stopped) return Rpc.fork(Effect.never)
      if (state === "closed") return Rpc.fork(whenClosed())
      const o = JSON.parse(payload.wire) as { readonly owner: string; readonly to: Address; readonly invoke: Wire }
      // (made only if absent, in one swap: a caller past its first-call bound saves a tombstone the same way, and
      // whichever is first decides, so a call its caller heard as not started is never opened, `startBound`)
      if (state === "absent" && store.swap !== undefined) {
        const made: CallHead = { count: 0, seen: [], owner: o.owner, to: o.to }
        const swap = store.swap
        return Rpc.fork(Effect.flatMap(Effect.orDie(Effect.andThen(gate.settled, Effect.suspend(() => swap(headKey, undefined, JSON.stringify(made))))), (ok) => Effect.suspend(() => {
          if (stopped) return Effect.never
          if (!ok) {
            const now = store.load(headKey)
            head = now !== undefined ? JSON.parse(now) as CallHead : { count: 0, seen: [] }
            if (head.closed) { state = "closed"; tomb = true; Deferred.doneUnsafe(finished, Effect.void); for (const g of waiting.splice(0)) g(false); wake(); return whenClosed() }
          } else head = made
          // (a poll waiting on the call answers now, `open`: its caller learns at once that the call started, so its
          // mid-call bound holds from here, not its first-call bound)
          if (state === "absent") { state = "open"; wake() }
          return opening(o)
        })))
      }
      if (state === "absent") { head = { count: 0, seen: [], owner: o.owner, to: o.to }; save(); state = "open"; wake() }
      return Rpc.fork(opening(o))
    }
    return behind(gate, address, {
      Open: ({ payload }: { payload: Envelope }) => {
        const held = leaseTesting()?.holdOpen?.(handle)
        if (held !== undefined) return Rpc.fork(Effect.flatMap(Effect.promise(() => held), () => { const o = open(payload); return Rpc.isWrapper(o) ? o.value : o }))
        return open(payload)
      },
      Send: ({ payload }: { payload: Envelope }) => {
        if (stopped) return Rpc.fork(Effect.never)
        if (state === "closed") return Effect.void
        const d = Deferred.makeUnsafe<void>()
        const w = JSON.parse(payload.wire) as Wire
        afterOpen((ok) => {
          if (!ok || state !== "open" || head.to === undefined) return Deferred.doneUnsafe(d, Effect.void)
          // (under the `Send`'s own id: delivered again, it is the same message)
          dispatch({ id: payload.id, to: head.to, wire: w }, "-", () => { Deferred.doneUnsafe(d, Effect.void) }, false, false, undefined, gate)
        })
        return Rpc.fork(Effect.andThen(Deferred.await(d), Effect.suspend(() => stopped ? Effect.never : Effect.void)))
      },
      Complete: ({ payload }: { payload: Envelope }) => {
        if (stopped) return Rpc.fork(Effect.never)
        // (an element of a function call's run, come after this record heard its end or was collected, stops that run
        // before it is dropped, as a later run's is: a call one per key whose table refused its end, its `Run` delivered
        // again after its runner died, runs again, and its answers come here, where nothing else would stop it; a run
        // already over ignores the stop, ticket 505)
        const over = state === "closed" || (state === "open" && head.end !== undefined)
        const late = over ? JSON.parse(payload.wire) as Wire : undefined
        const lateRun = late !== undefined && late.t === "element" && late.toCaller ? runOf(payload.id) : undefined
        const stopLate: Effect.Effect<void> = lateRun === undefined ? Effect.void
          : handover(`f:${lateRun.fn}`, fnClient(lateRun.fn).Input(new Envelope({ p: PROTOCOL, id: `stop:${lateRun.fn}#r${lateRun.run}`, wire: JSON.stringify({ t: "end", handle: (late as { handle: string }).handle, toCaller: false } satisfies Wire) }), { discard: true }) as Effect.Effect<void, unknown>, gate)
        if (state === "closed") return Effect.andThen(stopLate, whenClosed())
        if (state === "absent") return Effect.void
        const parsed = JSON.parse(payload.wire) as Wire
        if (head.end !== undefined) return stopLate
        if (head.seen.includes(payload.id)) return Effect.void
        if (parsed.t !== "element" && parsed.t !== "end") return Effect.void
        // (one run of a function call at a time: ticket 27, `runOf`; the later run is stopped before the interruption
        // it brings is saved, so a runner ending between the two sends the stop again)
        let w: Wire = parsed
        let heard = head.heard
        let stop: Effect.Effect<void> = Effect.void
        const r = parsed.toCaller ? runOf(payload.id) : undefined
        if (r !== undefined) {
          const was = head.heard
          if (was !== undefined && r.run < was) return Effect.void
          if (was !== undefined && r.run > was) {
            w = { t: "end", handle: parsed.handle, exit: { _tag: "Interrupt" }, toCaller: true }
            heard = undefined
            if (parsed.t === "element") stop = handover(`f:${r.fn}`, fnClient(r.fn).Input(new Envelope({ p: PROTOCOL, id: `stop:${r.fn}#r${r.run}`, wire: JSON.stringify({ t: "end", handle: parsed.handle, toCaller: false } satisfies Wire) }), { discard: true }) as Effect.Effect<void, unknown>, gate)
          } else if (parsed.t === "element") heard = r.run
        }
        return Effect.andThen(stop, Effect.suspend(() => {
          if (stopped) return Effect.never
          if (state !== "open" || head.end !== undefined || head.seen.includes(payload.id)) return Effect.void
          const seen = [...head.seen, payload.id].slice(-SEEN)
          const fix = { ...(heard !== undefined ? { heard } : {}) }
          const strip = ({ heard: _h, ...rest }: CallHead) => rest
          if (head.left) {
            if (w.t === "end") { head = { ...strip(head), end: w, seen }; return collect() }
            head = { ...strip(head), seen, ...fix }
            save()
            return Effect.void
          }
          // In order, each index once, and the end after the last (decision 462): an element is stored at its index in
          // its stream; one above a gap waits (`ahead`) until the gap is filled; one stored already is a re-send. An end
          // that counts elements not all stored is held, and made the end by the element that fills the last gap. (An
          // element with no index is a defect; an end with no count, one no producer counts, an interruption made by a
          // receiver or a fence, is applied at once.)
          if (w.t === "element") {
            const i = (w as { i?: number }).i
            const value = JSON.stringify((w as { value?: unknown }).value ?? null)
            // (every element toward its caller carries its index: one without is a sender's defect, not stored)
            if (i === undefined) {
              defect(`the call ${handle}: an element toward its caller without its index in its stream (decision 462)`)
              return Effect.void
            } else if (i < head.count || (head.ahead ?? []).includes(i)) {
              head = { ...strip(head), seen, ...fix }
            } else {
              gate.issue(store.save(`${headKey}/${i}`, value))
              const ahead = new Set([...(head.ahead ?? []), i])
              let count = head.count
              while (ahead.has(count)) { ahead.delete(count); count++ }
              const { ahead: _a, ...rest } = strip(head)
              head = { ...rest, count, ...(ahead.size > 0 ? { ahead: [...ahead].sort((a, b) => a - b) } : {}), seen, ...fix }
            }
            const held = head.held as Extract<Wire, { t: "end" }> | undefined
            if (held !== undefined && head.count >= (held.count ?? 0)) { const { held: _h, heard: _r, ...rest } = head; head = { ...rest, end: held }; stamp() }
          } else {
            const count = (w as { count?: number }).count
            // (a second copy of an end held: the same end)
            if (count !== undefined && head.held !== undefined) return Effect.void
            // (held, its run becomes the one heard: a later run's answer is then that run lost, 411)
            const run = heard ?? r?.run
            if (count !== undefined && head.count < count) head = { ...strip(head), held: w, seen, ...(run !== undefined ? { heard: run } : {}) }
            else { const { held: _h, ...rest } = strip(head); head = { ...rest, end: w, seen }; stamp() }
          }
          save()
          wake()
          return Effect.void
        }))
      },
      // (`lost`: the record was collected (its call fenced while it ran, its process taken as gone: the invocation
      // interrupted too; or an ended call's, `END_HOLD` after the fence), or marked left, while this caller still waits
      // on it: it hears interruption)
      Applied: ({ payload }: { payload: Envelope }) => {
        const { token } = JSON.parse(payload.wire) as { readonly token: string }
        appliedWoken.add(token)
        // (the latest few: a caller waits on one wait at a time)
        if (appliedWoken.size > 64) appliedWoken.delete(appliedWoken.values().next().value!)
        const d = appliedChanged; appliedChanged = Deferred.makeUnsafe<void>(); Deferred.doneUnsafe(d, Effect.void)
        return Effect.void
      },
      AwaitApplied: ({ payload }: { payload: { token: string } }) => Rpc.fork(Effect.suspend(() => {
        if (state === "closed" || head.left) return Effect.succeed("closed")
        if (appliedWoken.has(payload.token)) return Effect.succeed("")
        return Effect.as(Effect.raceFirst(Deferred.await(appliedChanged), realSleep(testing.pollWait)), "")
      })),
      Poll: ({ payload }: { payload: { from: number; open?: boolean } }) => Rpc.fork(Effect.suspend(() => {
        const watched = testing.polls === undefined ? undefined
          : testing.polls.get(handle) ?? testing.polls.set(handle, { waiting: 0, answered: 0, ended: 0 }).get(handle)!
        if (watched !== undefined) watched.waiting++
        const answer = Effect.sync(() => {
          // (a receipt's record its owner's sweep deleted past its deadline while this entity held it: lost, as one
          // collected is, its keys gone; its re-attached caller hears ReceiptNotFound, ticket 32)
          const lost = state === "closed" || head.left || (head.until !== undefined && store.load(headKey) === undefined)
          if (watched !== undefined) { watched.waiting--; watched.answered++; if (!lost && head.end !== undefined) watched.ended++ }
          // (`open`: the record is there, made by its `Open`: the call has started, `startBound`)
          return JSON.stringify(lost ? { elements: [], lost: true } : { elements: elementsFrom(payload.from), end: head.end, ...(state === "open" ? { open: true } : {}) })
        })
        if (state === "closed" || head.left || head.count > payload.from || head.end !== undefined || (state === "open" && payload.open === false)) return answer
        const wait = Effect.andThen(Effect.raceFirst(Deferred.await(changed), realSleep(testing.pollWait)), answer)
        if (state !== "absent") return wait
        // (no record: its `Open` still to come, or it was collected and settled)
        return Effect.flatMap(statusOf(address, "Open", openId), (s) => s === "pending" ? wait : Effect.sync(() => {
          if (watched !== undefined) { watched.waiting--; watched.answered++ }
          return JSON.stringify({ elements: [], lost: true })
        }))
      })),
      // (its caller has the end, or interrupted the call, after which the actor sends it nothing more: the record goes,
      // and what was already on its way is not kept; or its caller's provider stopped while the invocation goes on: the
      // record is marked, and goes when the end comes, or now if its end came already (ticket 29: an entity with no
      // record drops what still comes, ticket 16); a submitted call's record backs its receipt, attached any time later,
      // as on memory and SQLite: kept. An interruption is handed to the actor first, after the invocation.)
      Done: ({ payload }: { payload: Envelope }) => {
        if (stopped) return Rpc.fork(Effect.never)
        if (state === "closed") return whenClosed()
        if (receipt()) return Effect.void
        const why = JSON.parse(payload.wire) as "ended" | "interrupted" | "left"
        const d = Deferred.makeUnsafe<void>()
        afterOpen((ok) => {
          if (!ok || state !== "open" || why !== "interrupted" || head.to === undefined) return Deferred.doneUnsafe(d, Effect.void)
          dispatch({ id: `intr:${handle}`, to: head.to, wire: { t: "end", handle, toCaller: false } }, "-", () => { Deferred.doneUnsafe(d, Effect.void) }, false, false, undefined, gate)
        })
        return Rpc.fork(Effect.andThen(Deferred.await(d), Effect.suspend(() => {
          if (stopped) return Effect.never
          if (state === "closed") return whenClosed()
          if (state !== "open") return Effect.void
          return why === "left" ? markLeft() : collect()
        })))
      },
      // (the tombstone goes once the record's `Open` has its reply: it is never delivered again)
      // (a receipt's reader alive: its lease, `~rlease/<handle>`, the time it lapses, written under this entity's
      // fence, as each of its writes is, once less than half a lease is left, so a reader renewing every
      // `CALLER_RENEW` costs a write every `CALLER_LEASE / 2`; the sweep holds the record while it is live, ticket 32.
      // Kept in the store, not in memory, so a runner that takes the shard sees it: the record survives a move while
      // its reader's renewals reach the new owner within `CALLER_LEASE / 2 - CALLER_RENEW` (4 s) of the last written)
      // (a record not kept, or deleted already: nothing, so no lease outlives its record)
      Renew: () => Effect.sync(() => {
        if (state !== "open" || !receipt() || store.load(headKey) === undefined) return
        const now = Date.now()
        const at = Number(store.load(`~rlease/${handle}`) ?? 0)
        if (at - now < CALLER_LEASE / 2) gate.issue(store.save(`~rlease/${handle}`, String(now + CALLER_LEASE)))
      }),
      Settle: () => Rpc.fork(Effect.andThen(untilAnswered(address, "Open", openId), Effect.suspend(() => {
        if (stopped) return Effect.never
        if (tomb && store.remove) { gate.issue(store.remove(headKey)); tomb = false }
        return Effect.void
      })))
    }) as never
  }) as never, { maxIdleTime: leaseTesting()?.callIdle?.() ?? "10 minutes" })   // (`callIdle`: for tests only, T32-13)
  /** The implementation a call triggered from Effect code runs, once there is one here: none yet (a restart that has not
   *  built the function's implementation), it waits, still unanswered, so still kept (ticket 14, as on memory); never,
   *  once the provider stops (left for the runner that holds the call's entity next). */
  const implementationFor = (wire: Extract<Wire, { t: "call" }>, warned = false): Effect.Effect<FunctionService> => Effect.suspend(() => {
    if (stopped) return Effect.never
    const f = triggeredImplementation(wire)
    // (a kept one, scope "": with its host's services, ticket 297)
    if (f) return Effect.succeed(wire.scope === "" ? keptRun(f, hostFunctions(), hostActors()) : f)
    const next = functionsChanged
    if (!warned) run(Effect.andThen(realSleep(1000), Effect.suspend(() => stopped || triggeredImplementation(wire) ? Effect.void
      : Effect.logWarning(`function ${wire.name} has no implementation here (Fn.implement, ShemProvider.register): its triggered calls are held until it has`))))
    return Effect.andThen(Deferred.await(next), implementationFor(wire, true))
  })

  /**
   * The `ShemFnTable` entity: one shard of a function's table of calls by key (`fnShardOf`; decision 868, ticket 118
   * F2). It reads its entry (`FnTableState`) from the store at each message and writes it back before it answers, so the
   * store is what it holds: a write refused leaves the entry as it was, and is answered so ("refused"), never held in
   * memory alone. Its messages are handled one at a time, each answered once its write is made: a key is claimed in one
   * place, and its claim, end and departure are ordered.
   */
  yield* sharding.registerEntity(FnTableEntity, Effect.gen(function* () {
    const address = yield* Entity.CurrentAddress
    const store = yield* storeOf(address)
    const entry = FN_TABLE + address.entityId
    const load = (): FnTableState => {
      const raw = store.load(entry)
      if (raw === undefined || raw === "") return { table: emptyTable, running: {} }
      try { return JSON.parse(raw) as FnTableState }
      catch (e) { defect(`the table of calls by key ${address.entityId} does not read (taken as empty): ${e instanceof Error ? e.message : String(e)}`); return { table: emptyTable, running: {} } }
    }
    /** Write the entry: whether the store took it. */
    const save = (s: FnTableState): Effect.Effect<boolean> => Effect.map(Effect.exit(Effect.suspend(() => store.save(entry, JSON.stringify(s)))), (x) => {
      if (Exit.isFailure(x)) defect(`saving the table of calls by key ${address.entityId} (refused by the store): ${Cause.pretty(x.cause).split("\n")[0]}`)
      return Exit.isSuccess(x)
    })
    const without = (running: Readonly<Record<string, string>>, rk: string): Readonly<Record<string, string>> => { const { [rk]: _gone, ...rest } = running; void _gone; return rest }
    const answer = (a: ClaimAnswer): string => JSON.stringify(a)
    return behind(gateOf(true), address, {
      Claim: ({ payload }: { payload: Envelope }) => Effect.suspend((): Effect.Effect<string> => {
        const a = JSON.parse(payload.wire) as ClaimAsk
        const s = load()
        let running = s.running
        const mark = running[a.rk]
        if (mark !== undefined) {
          if (mark === a.entity) {
            // (its own key claimed again, after its runner ended mid-run: one unsafe to repeat, its start recorded, does
            // not run again, and is no longer running; one safe to repeat runs again, numbered past the run cut off)
            const found = lookup(s.table, a.rk, Number.POSITIVE_INFINITY)
            if (found.tag === "unconfirmed" && found.why === "started") return Effect.as(save({ table: s.table, running: without(running, a.rk) }), answer(found))
            return Effect.succeed(answer({ tag: "new" }))
          }
          // (running at another call's entity, which answers an attach until its run is over and recorded here)
          if (a.stale !== mark) return Effect.succeed(answer({ tag: "running", at: mark }))
          running = without(running, a.rk)
        }
        // (a call with no first send of its caller's, an outside caller's, is never refused by the watermark)
        const found = lookup(s.table, a.rk, a.sent ?? Number.POSITIVE_INFINITY)
        if (found.tag !== "new") return Effect.as(running === s.running ? Effect.void : save({ table: s.table, running }), answer(found))
        // (claimed: running at its entity, and, unsafe to repeat, its start recorded, in one write before it runs)
        const table = a.unsafe ? record(s.table, tableBounds, a.rk, a.at, { tag: "started", ...(a.run !== undefined ? { run: a.run } : {}) }) : s.table
        return Effect.map(save({ table, running: { ...running, [a.rk]: a.entity } }), (ok) => answer(ok ? { tag: "new" } : { tag: "refused" }))
      }),
      Ended: ({ payload }: { payload: Envelope }) => Effect.suspend((): Effect.Effect<string> => {
        const a = JSON.parse(payload.wire) as EndedTell
        const s = load()
        // (no longer running at its entity: its end recorded already, its key's mark taken over, or never claimed; what
        // the table holds answers)
        if (s.running[a.rk] !== a.entity) return Effect.succeed(a.end === undefined || lookup(s.table, a.rk, Number.POSITIVE_INFINITY).tag !== "new" ? "ok" : "refused")
        const running = without(s.running, a.rk)
        // (every caller went away: nothing of the run is recorded, so the key runs again; a start recorded stays)
        if (a.end === undefined) return Effect.as(save({ table: s.table, running }), "ok")
        const k0 = keptOf(tableBounds, a.end)
        const table = record(s.table, tableBounds, a.rk, a.at, k0.tag === "ran" && a.run !== undefined ? { tag: "ran", run: a.run } : k0)
        return Effect.map(save({ table, running }), (ok) => ok ? "ok" : "refused")
      })
    }) as never
  }) as never, { maxIdleTime: "1 minute" })

  /**
   * The `ShemFn` entity: one function call (keyed by its caller and handle), wherever the cluster places it.
   *
   * Its input is kept in the store (`~in/<entity>/<n>`, each element with the id of the `Input` that brought it, so one
   * delivered again is kept once), and each `Input` is answered once its element is saved: the call's mailbox never
   * fills (Effect Cluster refuses a message to an entity holding 4,096 unanswered ones), and a run again, its runner
   * having ended, reads its whole input from the first element. (Ticket 28's fix kept each `Input` unanswered until the
   * run ended, so a call sent over 4,095 elements waited for ever; an element was answered as the run's fiber ended,
   * before its end was handed over, so a runner dying between the two left a `Run` delivered again with no input, which
   * waited for ever; and an element whose `Run` had not begun within a minute was answered, and lost to a run again.)
   *
   * Once the call is over (its run's end is handed over, or its caller interrupted it), the entity saves a tombstone
   * (`~fnend/`) before its `Run` is answered: a `Run` delivered again (its runner died before the cluster saved its
   * reply) finds it and is answered at once, rather than running again on input that is gone. A `Settle` removes the
   * tombstone, the input and the count of runs once the `Run`'s reply is in the message storage, so nothing stays.
   */
  yield* sharding.registerEntity(FnEntity, Effect.gen(function* () {
    const address = yield* Entity.CurrentAddress
    // (its writes fenced: a runner that lost this entity's shard writes nothing more of it, `Fenced`)
    const gate = gateOf(true)
    const store = readingThrough(yield* storeOf(address), gate)
    const entity = address.entityId
    const runId = `call:${entity}`
    const endKey = `~fnend/${entity}`
    const countKey = `~fnrun/${entity}`
    const slot = (n: number) => `~in/${entity}/${n}`
    const input: CallInput = callInput()
    // What its run has taken of its input, as applied for its caller (`~applied/<handle>`, ticket 111): the most any
    // run took, since a run started again takes the input kept from the start; its caller, an actor, is woken as the
    // run takes (`wakeApplied`).
    const callHandle = entity.slice(entity.lastIndexOf("|") + 1)
    const appliedAt = `~applied/${callHandle}`
    const floor = ((): Held => { const r = store.load(appliedAt); return r === undefined ? { n: 0, chars: 0 } : JSON.parse(r) as Held })()
    let took: Held = { n: 0, chars: 0 }
    /** Done when the actor calling it wakes the run, waiting for room for its next element (`FnRoom`). */
    let runRoom = Deferred.makeUnsafe<void>()
    const takenOne = (size: number) => () => {
      took = { n: took.n + 1, chars: took.chars + size }
      if (took.n <= floor.n || stopped || over) return
      // (made with the next write of the file, `SOON`: one commit an element less)
      const mark: AppliedMark = took
      soon(() => { gate.issue(store.save(appliedAt, JSON.stringify(mark))) })
      wakeApplied(callHandle, took, gate)
    }
    /** The call is over (its tombstone saved): what still comes for it is dropped, and its `Run` answered at once. */
    let over = store.load(endKey) !== undefined
    /** The ids of the `Input`s whose elements are kept, and how many there are. */
    const inputIds = new Set<string>()
    let count = 0
    for (;;) {
      const raw = store.load(slot(count))
      if (raw === undefined) break
      const s = JSON.parse(raw) as { readonly id: string; readonly v?: unknown }
      inputIds.add(s.id)
      if (!over) input.offer(s.v, takenOne(sizeOf(s.v)))
      count++
    }
    let fiber: Fiber.Fiber<void> | undefined
    /** Its function's name (for the words a run asked to stop is reported in), and when its every caller left. */
    let fnName = ""
    let leftAt = 0
    /** The run's answers (`ordered`): one given up, the rest are abandoned, and its `Run` left unanswered. */
    let chain = { gaveUp: false }
    let started = false
    /** Known (from the message storage) that this call's `Run` is still to be answered here. */
    let runPending = false
    const settled: Effect.Effect<void> = handover(`s:${entity}`, fnClient(entity).Settle(new Envelope({ p: PROTOCOL, id: `settle:${entity}`, wire: "{}" }), { discard: true }) as Effect.Effect<void, unknown>, gate)
    /** The call is over: its tombstone saved (before its `Run` is answered, or anything else that ends it). */
    const close = () => { if (!over) { gate.issue(store.save(endKey, "1")); over = true } }
    // ---- a call one per key (decision 868, ticket 118 F2): through its function's table (`ShemFnTable`)
    const listenKey = `~fnlisten/${entity}`
    const relayKey = `~fnrelay/${entity}`
    const heldListen = ((): { readonly listeners: ReadonlyArray<FnListener>; readonly firstGone?: true } => { const x = store.load(listenKey); return x === undefined ? { listeners: [] } : JSON.parse(x) })()
    /** The calls attached to this one's run (another call of its key each, `Attach`), kept so a run again after its
     *  runner ended answers them too; and whether its own caller went away (the run goes on while one is attached). */
    const listeners: Array<FnListener> = [...heldListen.listeners]
    let firstGone = heldListen.firstGone === true
    const saveListeners = () => { gate.issue(store.save(listenKey, JSON.stringify({ listeners, ...(firstGone ? { firstGone: true } : {}) }))) }
    /** The run this call is attached to (another call's of its key), until it is over; whether its `Attach` is out. */
    let attachedTo: string | undefined = store.load(relayKey)
    let attaching = false
    /** Done once the run this call is attached to has sent it its end (`Heard`), or this call's caller went away. */
    const heard = Deferred.makeUnsafe<void>()
    /** Where this call one per key stands: claiming its key; running it (or attached to the run of it); its end being
     *  recorded and sent ("ending"); every caller gone, its table told ("leaving"); over ("done"). */
    let phase: "idle" | "claiming" | "running" | "ending" | "leaving" | "done" = "idle"
    /** Its key in its function's table, once it has one. */
    let myKeyed: Keyed | undefined
    /** Done once its function's table holds what this call left (its end, or that it left): an `Attach` after it hears
     *  "gone", and asks the table again, which then answers it. */
    const tableDone = Deferred.makeUnsafe<void>()
    /** Done once this call one per key is over (its answers handed over). */
    const finished = Deferred.makeUnsafe<void>()
    /** The elements the current run has sent (as sent), for a call attaching to it; the run's number. */
    let soFar: Array<Extract<Wire, { t: "element" }>> = []
    let runNo = 0
    const placeOf = (to: Address): string => to.kind === "actor" ? actorPlace(to.actor, to.key) : to.kind === "client" ? `c:${to.id}` : ""
    /** An answer to an attached call: under its handle and its own ids (its entity's, by the answer's place in the run,
     *  `n`: an element's index plus one, the end's count of elements plus one), stamped with the run it is of. */
    const toListener = (l: FnListener, w: Extract<Wire, { t: "element" } | { t: "end" }>, r: number, n: number, chain: Chain | undefined) => {
      dispatch({ id: `${l.entity}#r${r}#${n}`, to: l.replyTo, wire: { ...w, handle: l.handle, run: r } as Wire }, l.entity, undefined, false, false, chain, gate)
    }
    /** Ask this call's function's table (`Claim`, `Ended`): its answer (never, once the provider stops). */
    const askTable = (shard: string, tag: "Claim" | "Ended", id: string, body: ClaimAsk | EndedTell): Effect.Effect<string> => {
      const envelope = new Envelope({ p: PROTOCOL, id, wire: JSON.stringify(body) })
      const c = tableClient(shard)
      return Effect.catchCause(retrying((tag === "Claim" ? c.Claim(envelope) : c.Ended(envelope)) as Effect.Effect<string, unknown>), () => Effect.never)
    }
    /** Every caller of this call's run went away: the run is stopped, and its table told that it left (nothing of it
     *  recorded, so its key runs again: a run whose every caller went away did not end, as on memory). */
    const leave = (): void => {
      if (phase !== "running" || myKeyed === undefined) return
      phase = "leaving"
      leftAt = Date.now()
      const k = myKeyed
      const f = fiber
      if (f) run(Fiber.interrupt(f))
      // (its table told only once its run has ended, its uninterruptible part included: until then its key stays held,
      // a call of it waiting at most a mid-call bound (`Attach`), and the run is reported at each bound, ticket 425)
      const ended = f === undefined ? Effect.void : reportingUntil(Fiber.await(f), () => [{ name: fnName, handle: callHandle }], "its key")
      run(Effect.andThen(ended, Effect.andThen(askTable(k.shard, "Ended", `left:${entity}#r${runNo}`, { rk: k.rk, at: k.at, entity }), Effect.sync(() => { Deferred.doneUnsafe(tableDone, Effect.void) }))))
    }
    /** An attached call's caller went away: the run it is attached to is told (it hears nothing more). */
    const detach = (): void => {
      const at = attachedTo
      if (at === undefined) return
      attachedTo = undefined
      ordered(`f:${at}`, fnClient(at).Detach(new Envelope({ p: PROTOCOL, id: `detach:${entity}`, wire: JSON.stringify({ entity }) }), { discard: true }) as Effect.Effect<void, unknown>, undefined, false, undefined, gate)
      Deferred.doneUnsafe(heard, Effect.void)
    }
    // what it answers carries ids of its own, numbered by run (a call run again after its runner ended is another run,
    // its answers kept apart from the first's, and its receiver hears one run only, ticket 27)
    // (`keyed`: a call one per key, its end recorded in its function's table before it is sent, its answers heard by the
    // calls attached to it too, decision 868)
    const begin = (wire: Extract<Wire, { t: "call" }>, f: FunctionService | undefined, numbered: boolean, told: (w: Wire) => void = () => {}, keyed?: Keyed): Fiber.Fiber<void> => {
      started = true
      fnName = wire.name
      soFar = []
      let r = 0
      // (each element carries its index in the run, and the end their count, from `executeCall`: decision 462)
      const answers: { gaveUp: boolean } = chain = { gaveUp: false }
      // Record before send (ticket 170): a numbered run sends nothing until its count of runs (`~fnrun/<entity>`) is
      // written, so a run again is numbered past every run whose answers went out. Refused at once, the write throws
      // here, and nothing begins; refused later (`Fenced`, `Stalled`), the run is given up before its first send: its
      // answers abandoned (`answers.gaveUp`, so its `Run` stays unanswered, for the next runner to run again, under the
      // same number, since none of this run's went out), and the run stopped. (Before, its sends waited only for the
      // write to end, `writesBefore`, refused or not: a run whose count was refused sent its elements, and a run again
      // after its runner died read the count before it and took the same number; its receiver heard two runs spliced,
      // and the call never ended, ticket31 under load.)
      let counted: "made" | "refused" | Deferred.Deferred<boolean> = "made"
      if (numbered) {
        r = Math.max(Number(store.load(countKey) ?? "0") || 0, Number(store.load(RUNS) ?? "0") || 0) + 1
        const write = gate.issue(store.save(countKey, String(r)))
        if (write !== undefined) {
          const made = Deferred.makeUnsafe<boolean>()
          counted = made
          run(Effect.flatMap(Effect.exit(write), (x) => Effect.sync(() => {
            counted = Exit.isSuccess(x) ? "made" : "refused"
            Deferred.doneUnsafe(made, Effect.succeed(Exit.isSuccess(x)))
          })))
        }
      }
      runNo = r
      /** The run given up, its count refused: nothing more of it is sent, and it is stopped (once). */
      let refusedOnce = false
      const countRefused = (): void => {
        answers.gaveUp = true
        if (refusedOnce) return
        refusedOnce = true
        const f = fiber
        run(Effect.andThen(f === undefined ? Effect.void : Fiber.interrupt(f), Effect.sync(() => { leaseTesting()?.countRefused?.(entity) })))
      }
      /** Once the run's count is written; false: refused (the run given up). */
      const whenCounted: Effect.Effect<boolean> = Effect.suspend(() => {
        if (counted === "made") return Effect.succeed(true)
        if (counted === "refused") return Effect.succeed(false)
        leaseTesting()?.countWait?.(entity)
        return Deferred.await(counted)
      })
      let n = 0
      // (an element to an actor that called it waits for room: what the actor holds of the run's output unapplied,
      // what the run sent less what the actor saved it applied, `~read/<handle>`, within the bound on what a caller holds,
      // as an actor's turn does; ticket 111)
      const toActor = wire.replyTo.kind === "actor"
      let sentOut: Held = { n: 0, chars: 0 }
      const readOfRun = (): ReadMark => { const x = store.load(`~read/${callHandle}`); return x === undefined ? { n: 0, chars: 0 } : JSON.parse(x) as ReadMark }
      const roomNow = (size: number) => { const x = readOfRun(); return x.gone === true || hasRoom(sentOut.n - x.n, sentOut.chars - x.chars, 1, size) }
      const roomOut = (size: number): Effect.Effect<void> => Effect.suspend(() => {
        if (stopped || over || roomNow(size)) return Effect.void
        const token = Idempotency.fresh()
        const changed = runRoom
        const mark = gate.issue(store.save(`~roomwait/${callHandle}`, JSON.stringify({ fn: entity, sent: sentOut, need: { count: 1, chars: size }, token })))
        // (`testing.inwait`, under `fn:` and the entity: a run waiting, with what it has sent, for checks to wait on)
        const waited = Effect.ensuring(Effect.andThen(Effect.sync(() => { testing.inwait.set(`fn:${entity}`, sentOut.n) }), Deferred.await(changed)),
          Effect.sync(() => { testing.inwait.delete(`fn:${entity}`) }))
        return Effect.andThen(Effect.ignore(mark ?? Effect.void), Effect.suspend(() => roomNow(size) ? Effect.void : Effect.andThen(waited, roomOut(size))))
      })
      /** An answer to the run's own caller. */
      const toFirst = (w: Wire): void => {
        const id = `${entity}#r${r}#${++n}`
        dispatch({ id, to: wire.replyTo, wire: (numbered && (w.t === "element" || w.t === "end") ? { ...w, run: r } : w) as Wire }, entity, undefined, false, false, answers, gate)
        // (the send's place in its destination's chain, `ordered`: the tail, after every earlier send there)
        const to = wire.replyTo
        leaseTesting()?.runSent?.(entity, id, tails.get(to.kind === "actor" ? actorPlace(to.actor, to.key) : to.kind === "client" ? `c:${to.id}` : ""))
      }
      /** A call one per key's end: recorded in its function's table (`Ended`) before it goes to anyone, so a duplicate
       *  after a crash between the two hears the kept end, once; a record the store refused is withheld, its callers
       *  hearing `Unconfirmed` (a later call with its key may run it again), as on memory. */
      const recordThenEnd = (k: Keyed, w: Extract<Wire, { t: "end" }>): Effect.Effect<void> => {
        if (phase === "leaving") return Effect.void
        phase = "ending"
        const ended: FnEnded = { elements: soFar.map((e) => e.value), exit: w.exit ?? { _tag: "Interrupt" }, count: w.count ?? soFar.length, run: r }
        const count = soFar.length
        const recorded = Effect.tap(askTable(k.shard, "Ended", `ended:${entity}#r${r}`, { rk: k.rk, at: k.at, entity, end: JSON.stringify(ended), run: r }),
          () => Effect.suspend(() => { const held = leaseTesting()?.fnRecorded?.(entity); return held === undefined ? Effect.void : Effect.promise(() => held) }))
        return Effect.flatMap(recorded, (said) => Effect.sync(() => {
          Deferred.doneUnsafe(tableDone, Effect.void)
          if (answers.gaveUp) return
          const end: Extract<Wire, { t: "end" }> = said === "ok" ? w : { ...w, exit: unconfirmedExit("function", wire.name, FN_END_REFUSED), count: 0 }
          told(end)
          for (const l of listeners) toListener(l, end, r, count + 1, answers)
          if (!firstGone) toFirst(end)
        }))
      }
      const f0 = run(executeCall(f, wire, (w) => Effect.flatMap(whenCounted, (ok) => {
        if (!ok || answers.gaveUp) { if (!ok) countRefused(); return Effect.void }
        if (keyed !== undefined && w.t === "end") return recordThenEnd(keyed, w)
        // (its caller gone, the run going on for the calls attached to it, nothing waits for its room)
        const size = toActor && w.t === "element" && !firstGone ? sizeOf(w.value) : 0
        return Effect.andThen(toActor && w.t === "element" && !firstGone ? roomOut(size) : Effect.void, Effect.sync(() => {
          if (answers.gaveUp) return
          told(w)
          // (an element of a call one per key: heard by the calls attached to it, and kept for one attaching later)
          if (keyed !== undefined && w.t === "element") { soFar.push(w); for (const l of listeners) toListener(l, w, r, (w.i ?? 0) + 1, answers) }
          if (firstGone) return
          if (toActor && w.t === "element") sentOut = { n: sentOut.n + 1, chars: sentOut.chars + size }
          toFirst(w)
        }))
      }), defect, input))
      fiber = f0
      fnRunsGoing.set(f0 as Fiber.Fiber<unknown, unknown>, { name: wire.name, handle: callHandle })
      f0.addObserver(() => { fnRunsGoing.delete(f0 as Fiber.Fiber<unknown, unknown>) })
      return f0
    }
    /** Keep an element of the call's input (saved, then offered to its run). */
    const keep = (id: string, value: unknown) => {
      gate.issue(store.save(slot(count), JSON.stringify({ id, v: value })))
      inputIds.add(id)
      count++
      input.offer(value, takenOne(sizeOf(value)))
    }
    /** A call one per key answered from its function's table, not run: its kept elements and end, under the run that
     *  produced them; `Unconfirmed`; or, its claim refused, `StoreRefused` (it did not run). To its caller and to each
     *  call attached to it (a run of it cut off before its end was sent had them). */
    const answerFromTable = (wire: Extract<Wire, { t: "call" }>, a: Exclude<ClaimAnswer, { readonly tag: "new" } | { readonly tag: "running" }>, unsafe: boolean): Effect.Effect<void> => Effect.sync(() => {
      const answers = chain = { gaveUp: false }
      let run = 1
      let ws: Array<Extract<Wire, { t: "element" } | { t: "end" }>>
      if (a.tag === "kept") {
        const e = JSON.parse(a.end) as FnEnded
        run = e.run ?? 1
        ws = [...e.elements.map((value, i): Extract<Wire, { t: "element" }> => ({ t: "element", handle: wire.handle, value, toCaller: true, i })),
          { t: "end", handle: wire.handle, exit: e.exit as WireExit, toCaller: true, count: e.count }]
      } else if (a.tag === "unconfirmed") {
        run = a.run ?? 1
        ws = [{ t: "end", handle: wire.handle, exit: unconfirmedExit("function", wire.name, fnUnconfirmedWhy(a.why)), toCaller: true, count: 0 }]
      } else ws = [{ t: "end", handle: wire.handle, exit: unavailableExit("function", wire.name, { _tag: "StoreRefused", detail: fnStartRefused(unsafe) }, false), toCaller: true, count: 0 }]
      ws.forEach((w, at) => {
        if (!firstGone && wire.replyTo.kind !== "void") dispatch({ id: `${entity}#r${run}#${at + 1}`, to: wire.replyTo, wire: { ...w, run } as Wire }, entity, undefined, false, false, answers, gate)
        for (const l of listeners) toListener(l, w, run, at + 1, answers)
      })
    })
    /** A call one per key whose key's run, asked to stop, has not ended within a mid-call bound: `RunUnended` to its
     *  caller and each call attached to it, `ran: false` (ticket 425). */
    const answerUnended = (wire: Extract<Wire, { t: "call" }>, detail: string): Effect.Effect<void> => Effect.sync(() => {
      const answers = chain = { gaveUp: false }
      const w: Extract<Wire, { t: "end" }> = { t: "end", handle: wire.handle, exit: unavailableExit("function", wire.name, { _tag: "RunUnended", detail }, false), toCaller: true, count: 0 }
      if (!firstGone && wire.replyTo.kind !== "void") dispatch({ id: `${entity}#r1#1`, to: wire.replyTo, wire: { ...w, run: 1 } as Wire }, entity, undefined, false, false, answers)
      for (const l of listeners) toListener(l, w, 1, 1, answers)
    })
    /**
     * A call one per key (decision 868, ticket 118 F2; `scope` its caller's: the calling actor's id, or "" for a key its
     * caller gave): its key claimed in its function's table first. Claimed ("new"), it runs (one unsafe to repeat with
     * its start recorded); running at another call's entity, it attaches there, hearing that run's answers so far and
     * the rest under its own handle; else it is answered from the table, and does not run. Over once its answers are
     * handed over (and, an attached call's, its run's end sent to it), then `then`; `closing`: its tombstone saved first.
     */
    const keyedCall = (wire: Extract<Wire, { t: "call" }>, f: FunctionService | undefined, told: (w: Wire) => void, closing: boolean, then: Effect.Effect<void>): Effect.Effect<void> => {
      const scope = wire.scope ?? ""
      const unsafe = unsafeToRepeat(f?.definition as never)
      const k: Keyed = { shard: fnShardOf(wire.name, scope), rk: keptKey(wire.name, wire.key, scope), at: wire.sent ?? Date.now(), ...(wire.sent !== undefined ? { sent: wire.sent } : {}), unsafe }
      myKeyed = k
      started = true
      phase = "claiming"
      /** How its claim was answered (for tests: `fnKeyed`). */
      let how = "new"
      const finish: Effect.Effect<void> = Effect.suspend(() => {
        if (stopped || chain.gaveUp) return Effect.never
        const places = [placeOf(wire.replyTo), ...listeners.map((l) => placeOf(l.replyTo))]
        return Effect.andThen(Effect.forEach(places, handedOverTo, { discard: true }), Effect.suspend(() => {
          if (stopped || chain.gaveUp) return Effect.never
          // (each attached call, its end handed over, is over too)
          for (const l of listeners) ordered(`f:${l.entity}`, fnClient(l.entity).Heard(new Envelope({ p: PROTOCOL, id: `heard:${l.entity}`, wire: "{}" }), { discard: true }) as Effect.Effect<void, unknown>, undefined, false, undefined, gate)
          const left = phase === "leaving"
          phase = "done"
          Deferred.doneUnsafe(tableDone, Effect.void)
          Deferred.doneUnsafe(finished, Effect.void)
          if (closing) close()
          leaseTesting()?.fnKeyed?.(entity, left ? "left" : how)
          return then
        }))
      })
      // (`stale`: the entity it found the key running at, which answered "gone": that run is over and recorded)
      const claim = (stale?: string): Effect.Effect<void> => {
        // (unsafe to repeat: its start is recorded with the run it will be, its count of runs past the last)
        const next = Math.max(Number(store.load(countKey) ?? "0") || 0, Number(store.load(RUNS) ?? "0") || 0) + 1
        const ask: ClaimAsk = { rk: k.rk, ...(k.sent !== undefined ? { sent: k.sent } : {}), at: k.at, entity, unsafe, ...(unsafe ? { run: next } : {}), ...(stale !== undefined ? { stale } : {}) }
        return Effect.flatMap(askTable(k.shard, "Claim", `claim:${entity}:${Idempotency.fresh()}`, ask), (raw) => {
          const a = JSON.parse(raw) as ClaimAnswer
          how = a.tag
          if (a.tag === "new") {
            phase = "running"
            // (its every caller gone while it claimed: it does not run, and its table is told it left)
            if (firstGone && listeners.length === 0) { leave(); return Effect.andThen(Deferred.await(tableDone), finish) }
            const running = begin(wire, f, true, told, k)
            return Effect.andThen(Fiber.await(running), Effect.suspend(() => phase === "leaving" ? Effect.andThen(Deferred.await(tableDone), finish) : finish))
          }
          if (a.tag === "running") {
            // (a caller that hears nothing, or one gone, has nothing to attach)
            if (wire.replyTo.kind === "void" || firstGone) return finish
            phase = "running"
            attachedTo = a.at
            attaching = true
            gate.issue(store.save(relayKey, a.at))
            const me: FnListener = { entity, handle: wire.handle, replyTo: wire.replyTo }
            const attach = fnClient(a.at).Attach(new Envelope({ p: PROTOCOL, id: `attach:${entity}>${a.at}`, wire: JSON.stringify(me) })) as Effect.Effect<string, unknown>
            return Effect.flatMap(Effect.catchCause(retrying(attach), () => Effect.never), (said) => {
              attaching = false
              // (the run it found, asked to stop, has not ended within a mid-call bound: its key stays held, and this
              // call ends Unavailable RunUnended, having run nothing, ticket 425)
              if (said.startsWith("unended:")) {
                attachedTo = undefined
                if (store.remove) gate.issue(store.remove(relayKey))
                return Effect.andThen(answerUnended(wire, said.slice("unended:".length)), finish)
              }
              if (said === "gone") {
                attachedTo = undefined
                if (store.remove) gate.issue(store.remove(relayKey))
                return firstGone ? finish : claim(a.at)
              }
              // (its caller went away while it attached)
              if (firstGone) detach()
              return Effect.andThen(Deferred.await(heard), finish)
            })
          }
          return Effect.andThen(answerFromTable(wire, a, unsafe), finish)
        })
      }
      return claim()
    }
    return behind(gate, address, {
      FnRoom: () => Effect.sync(() => { const d = runRoom; runRoom = Deferred.makeUnsafe<void>(); Deferred.doneUnsafe(d, Effect.void) }),
      Run: ({ payload }: { payload: Envelope }) => {
        // (a provider stopping starts nothing more: the call is left for the runner that holds its entity next)
        if (stopped) return Rpc.fork(Effect.never)
        if (over) return Rpc.fork(settled)   // (over already: its end was handed over, or its caller interrupted it)
        if (started) return Effect.void   // (sent again while it runs)
        const wire = JSON.parse(payload.wire) as Extract<Wire, { t: "call" }>
        const type = wire.by ?? (wire.replyTo.kind === "actor" ? wire.replyTo.actor : "")
        // (a call from Effect code, `callOnce`'s: the implementation its caller saw, else one here, as a triggered call's)
        const found = core.get(wire.name) ?? hosted.get(type)?.functions.get(wire.name) ?? registered.get(wire.name) ?? (type === "" ? triggeredImplementation(wire) : undefined)
        // (a kept run from Effect code, scope "": with its host's services, registered or not, never its caller's: ticket 297)
        const f = found !== undefined && type === "" && wire.scope === "" ? keptRun(found, hostFunctions(), hostActors()) : found
        if (type === "") triggeredWith.delete(wire.handle)
        // (a call one per key: through its function's table, decision 868)
        if (wire.scope !== undefined) return Rpc.fork(keyedCall(wire, f, () => {}, true, settled))
        const place = wire.replyTo.kind === "actor" ? actorPlace(wire.replyTo.actor, wire.replyTo.key) : wire.replyTo.kind === "client" ? `c:${wire.replyTo.id}` : ""
        const running = begin(wire, f, true)
        // answered once its end is handed over and its tombstone saved; a provider stopping leaves it unanswered, for
        // another runner to run (checked again after: a stop interrupting the end's send ends that wait too, pass 124),
        // and so does an answer given up (`chain`: what came after it was not sent, decision 462)
        const answers = chain
        return Rpc.fork(Effect.andThen(Fiber.await(running), Effect.suspend(() => stopped || answers.gaveUp ? Effect.never
          : Effect.andThen(handedOverTo(place), Effect.suspend(() => {
            if (stopped || answers.gaveUp) return Effect.never
            close()
            return settled
          })))))
      },
      // A call triggered at a time from Effect code, due: run through the implementation its caller saw (if it was made
      // in this process) or this runner's, waiting for one if there is none yet; answered once it has ended, so until
      // then the message storage keeps it, and a runner ending first leaves it to the next (at least once, with its key)
      // (it has no caller to hear it, nor input: its runs are not numbered)
      RunAt: ({ payload }: { payload: Later }) => {
        if (stopped) return Rpc.fork(Effect.never)
        const wire = JSON.parse(payload.wire) as Extract<Wire, { t: "call" }>
        const ended = (f: Fiber.Fiber<void>) => Effect.andThen(Fiber.await(f), Effect.suspend(() => stopped ? Effect.never : Effect.void))
        if (started) return myKeyed !== undefined ? Rpc.fork(Deferred.await(finished)) : fiber ? Rpc.fork(ended(fiber)) : Effect.void
        // (cancelled: dropped; pending: it fires here, its record taken out, once an implementation is found, so a cancel
        // while it waits for one still drops it: ticket 71)
        if (timerRecordOf(store.load(TIMER_KEY + payload.id))?.cancelled !== undefined) { timerArrived(store, gate, payload.id, "L", Date.now()); return Effect.void }
        return Rpc.fork(Effect.flatMap(implementationFor(wire), (f) => {
          if (started) return myKeyed !== undefined ? Deferred.await(finished) : fiber ? ended(fiber) : Effect.void   // (another delivery of it began meanwhile)
          if (timerArrived(store, gate, payload.id, "L", Date.now())) return Effect.void
          triggeredWith.delete(wire.handle)
          // (one that fails is logged, as a triggered call run in its caller's process was, and as on memory)
          const told = (w: Wire) => { if (w.t === "end" && w.exit?._tag === "Failure") run(Effect.logWarning(`a triggered call of ${wire.name} failed`, w.exit.error)) }
          // (one per key, its key given: through its function's table, decision 868; numbered, as a call attached to it
          // hears its runs)
          if (wire.scope !== undefined) return keyedCall(wire, f, told, false, Effect.void)
          return ended(begin(wire, f, false, told))
        }))
      },
      Due: () => sharding.pollStorage,
      // (a function call triggered at a time dropped before it runs: `cancelArrived`, ticket 71)
      CancelTimer: ({ payload }: { payload: TimerCancel }) => Effect.sync(() => !started && cancelArrived(store, gate, payload, (r) => r.fn !== undefined && r.fn === payload.fn)),
      Input: ({ payload }: { payload: Envelope }) => {
        if (stopped) return Rpc.fork(Effect.never)
        const w = JSON.parse(payload.wire) as Wire
        if (w.t === "element") {
          // (an attached call's input: the run it hears is another call's, which reads its own caller's, as on memory)
          if (over || inputIds.has(payload.id) || attachedTo !== undefined) return Effect.void
          if (started || runPending) { keep(payload.id, w.value); return Effect.void }
          // (no run here yet: kept if the call's `Run` is still to come, which a caller sends before anything else; a
          // call long over, its `Run` answered or collected, keeps nothing more)
          return Effect.flatMap(statusOf(address, "Run", runId), (s) => Effect.sync(() => {
            if (s !== "pending" || over || inputIds.has(payload.id)) return
            runPending = true
            keep(payload.id, w.value)
          }))
        }
        if (w.t === "end") {
          // its caller interrupted it, or heard another run of it (`runOf`): no run of it goes on
          if (over) return Effect.void
          // (a call one per key: an attached call leaves the run it hears; a run's own caller gone, the run goes on while
          // a call is attached to it, else it is stopped, decision 868)
          if (myKeyed !== undefined) {
            if (!firstGone) { firstGone = true; if (attachedTo === undefined) saveListeners(); leaseTesting()?.fnFirstGone?.(entity) }
            if (attachedTo !== undefined) { if (!attaching) detach(); return Effect.void }
            if (listeners.length === 0) leave()
            return Effect.void
          }
          if (started) {
            close()
            // (its `Run` answered only once the run has ended; reported at each mid-call bound until then, ticket 425)
            const f = fiber
            if (f) run(reportingUntil(Fiber.interrupt(f), () => [{ name: fnName, handle: callHandle }], "its call"))
            return Effect.void
          }
          // (not begun here: over only if its `Run` is still to come, which then finds the tombstone)
          return Effect.flatMap(statusOf(address, "Run", runId), (s) => {
            if (s !== "pending" || over) return Effect.void
            close()
            return settled
          })
        }
        return Effect.void
      },
      // (another call of its key attaches to its run, decision 868: it hears what the run sent so far, then the rest;
      // "gone" once the run is over and its table holds what it left, so the caller asks the table again)
      Attach: ({ payload }: { payload: Envelope }) => {
        const l = JSON.parse(payload.wire) as FnListener
        if (over || phase === "done") return Effect.succeed("gone")
        if (phase === "ending") return Rpc.fork(Effect.as(Deferred.await(tableDone), "gone"))
        // (its every caller gone, its run asked to stop: "gone" once it has ended and its table is told, or, past a
        // mid-call bound, the words of a run that has not ended, ticket 425)
        // (counted from its leaving, not from this Attach: the run has been known unended since then, so a call that
        // came later is answered at leftAt + the bound, or at once past it)
        if (phase === "leaving") return Rpc.fork(Effect.suspend(() => {
          const asked = Date.now(), due = Math.max(asked, leftAt + testing.midCallBound)
          return Effect.map(Effect.timeoutOption(Deferred.await(tableDone), Duration.millis(due - Date.now())), (o) => {
            if (Option.isSome(o)) return "gone"
            leaseTesting()?.fnUnended?.(entity, leftAt, due, Date.now(), asked)
            return `unended:${runUnendedWords(fnName, callHandle, Date.now() - leftAt, "its key")}`
          })
        }))
        const add = (): string => {
          if (!listeners.some((x) => x.entity === l.entity)) { listeners.push(l); saveListeners() }
          for (const w of soFar) toListener(l, w, runNo, (w.i ?? 0) + 1, chain)
          leaseTesting()?.fnAttached?.(entity, l.entity)
          return "ok"
        }
        if (started) return Effect.sync(add)
        // (not begun here, its runner having ended: its `Run`, still to come, answers it too; none will come, gone)
        return Effect.flatMap(statusOf(address, "Run", runId), (st) => Effect.sync(() => st === "pending" && !over ? add() : "gone"))
      },
      Detach: ({ payload }: { payload: Envelope }) => Effect.sync(() => {
        const { entity: gone } = JSON.parse(payload.wire) as { readonly entity: string }
        const at = listeners.findIndex((x) => x.entity === gone)
        if (at < 0) return
        listeners.splice(at, 1)
        saveListeners()
        if (firstGone && listeners.length === 0) leave()
      }),
      Heard: () => Effect.sync(() => {
        attachedTo = undefined
        Deferred.doneUnsafe(heard, Effect.void)
        // (its `Run` not running here, its runner having ended: over, so the `Run`, delivered again, is answered at once)
        if (!started) close()
      }),
      // (the tombstone goes, with the input and the count of runs, once the `Run` has its reply: it is never delivered
      // again. The input goes from its last element down, so a stop part-way leaves a prefix, found again.)
      Settle: () => Rpc.fork(Effect.andThen(untilAnswered(address, "Run", runId), Effect.suspend(() => {
        if (stopped) return Effect.never
        if (!store.remove) return Effect.void
        let last = count
        while (store.load(slot(last)) !== undefined) last++
        for (let i = last - 1; i >= 0; i--) gate.issue(store.remove(slot(i)))
        count = 0
        inputIds.clear()
        gate.issue(store.remove(countKey))
        // (and what a call one per key kept of the calls attached to it, or of the run it was attached to)
        if (store.load(listenKey) !== undefined) gate.issue(store.remove(listenKey))
        if (store.load(relayKey) !== undefined) gate.issue(store.remove(relayKey))
        gate.issue(store.remove(endKey))
        return Effect.void
      })))
    }) as never
  }) as never, { maxIdleTime: "1 minute" })

  /**
   * Wake each stored actor of type `name` whose outbox holds sends (`only`: those whose key it picks): a persisted
   * `Wake` under an id of the actor and its first send, so a wake again of the same outbox is the same message. Over a
   * store that cannot list its ids, nothing (each sending turn guards itself with a `Wake` instead).
   */
  const wakeStored = (name: string, only?: (key: string) => boolean): void => {
    const c = clients.get(name)
    if (!store.ids || !c) return
    const wakes: Array<Effect.Effect<void, unknown>> = []
    for (const k of store.ids()) {
      if (!k.startsWith(`${name}/`)) continue
      const key = k.slice(name.length + 1)
      if (only && !only(key)) continue
      // (a snapshot still waiting to be written is its turn's, here, which sends its outbox once it is saved: woken on
      // it, a turn the store then refused had its sends woken, the judge's item 4)
      if (store.waiting?.(k) !== undefined) continue
      const raw = store.load(k)
      let saved: Partial<Saved> | undefined
      try { saved = raw === undefined ? undefined : JSON.parse(raw) as Partial<Saved> } catch { saved = undefined }
      const first = saved?.v === 2 && Array.isArray(saved.out) ? saved.out[0] : undefined
      if (first === undefined) continue
      leaseTesting()?.readActed?.("stored woken", k, raw)
      wakes.push(c(key).Wake(new Envelope({ p: PROTOCOL, id: `wake:${k}:${first.id}`, wire: "{}" }) as never, { discard: true } as never) as never)
    }
    if (wakes.length > 0) run(Effect.forEach(wakes, (w) => Effect.ignore(retrying(w)), { concurrency: 16, discard: true }))
  }
  // An actor whose runner died after it saved a turn, and answered the message that made it, but before the cluster
  // took that turn's sends, keeps them in its outbox, sent again only when it is next restored; hosting its type wakes
  // it (`wakeStored`), but the runners still alive hosted their types long before, and nothing more may come for it (an
  // actor that has forwarded its function's end), so its end never went and its caller waited for ever (ticket 30).
  // A runner that takes shards over wakes the stored actors of those shards whose outboxes hold sends. (The message is
  // still answered once the turn is saved: a trigger returns once its actor has applied it, its sends refused or not.)
  const shardConfig = Option.getOrUndefined(yield* Effect.serviceOption(ShardingConfig.ShardingConfig))
  const groups = shardConfig?.availableShardGroups ?? ["default"]
  const perGroup = shardConfig?.shardsPerGroup ?? 300
  // (the first-call bound, from this runner's own sharding settings, `startBoundOf`)
  testing.startBound = startBoundOf(shardConfig)
  // (the mid-call bound, `midCallBoundOf`, unless the runner's options set one)
  testing.midCallBound = (yield* MidCallBound) ?? midCallBoundOf(shardConfig)
  let held = new Set<string>()
  const takeOver = Effect.suspend(() => {
    const now = new Set<string>()
    for (const g of groups) for (let i = 1; i <= perGroup; i++) if (sharding.hasShardId(ShardId.make(g, i))) now.add(`${g}:${i}`)
    const taken = [...now].some((sh) => !held.has(sh))
    const before = held
    held = now
    // (a look that found shards held and none taken anew: later looks wake nothing until a shard is taken anew)
    if (now.size > 0 && !taken) testing.looks++
    if (!taken) return Effect.void
    return Effect.sync(() => {
      // (the sweep's timer, for the marks in the shards taken anew: what was deferred there is looked at again)
      for (const [h, d] of deferred) if (now.has(d.shard) && !before.has(d.shard)) deferred.delete(h)
      armSweep()
      const fresh = (key: string) => { const sh = sharding.getShardId(key as never, "default").toString(); return now.has(sh) && !before.has(sh) }
      for (const name of hosted.keys()) wakeStored(name, fresh)
    })
  })
  // (a fiber of its own, not among `fibers`, which hold what is under way; stopped with the provider)
  // (and, once a minute, the records of cancelled timers past their hold are swept: `sweepTimers`, ticket 71)
  let sinceSweep = 60
  const sweepingTimers = Effect.ignore(Effect.try(() => { if (++sinceSweep >= 60) { sinceSweep = 0; sweepTimers() } }))
  const watching = Effect.runForkWith(services)(Effect.forever(Effect.andThen(realSleep(1000), Effect.andThen(Effect.ignore(takeOver), sweepingTimers))))
  /** This runner as Effect Cluster's lock rows name it (`host:port`), where `runner` built it. */
  const runnerName = yield* RunnerName
  /** The store as a writer on `shard` (`storeOf`'s, outside an entity): fenced on the shard where the store fences. */
  const storeOnShard = (entity: string, shard: string): Effect.Effect<typeof store> => Effect.gen(function* () {
    if (fencing === undefined || runnerName === undefined) return store
    if (!stillHeld(runnerName, shard)) return fencing.store(entity, shard, -1, runnerName)
    const token = yield* fencing.take(shard, runnerName, false)
    return token === undefined ? store : fencing.store(entity, shard, token, runnerName)
  })
  /**
   * The submitted calls' records past their deadline in the shards this runner holds, deleted (ticket 32): the marks
   * due, a batch at a time (`DueIndex`), each record's keys removed with writes fenced on its shard, its receipt's
   * callee first, its head last, then its mark. A runner that has lost the shard has its writes refused (`Fenced`): the
   * record is left, marked, for the runner that holds the shard now. An attach is decided by the deadline meanwhile.
   * Whether a whole batch was due (more may be).
   */
  /** The shards this runner holds now. */
  const heldShards = (): Array<string> => {
    const shards: Array<string> = []
    for (const g of groups) for (let i = 1; i <= perGroup; i++) if (sharding.hasShardId(ShardId.make(g, i))) shards.push(`${g}:${i}`)
    return shards
  }
  /** The records deferred to a time still to come, in `shards`; those deferred in a shard no longer held, dropped (the
   *  runner that holds it sweeps them), and those whose time has come, no longer deferred. And the earliest such time. */
  const deferredNow = (shards: ReadonlyArray<string>, now: number): { readonly skip: Set<string>; readonly next: number | undefined } => {
    const held = new Set(shards)
    const skip = new Set<string>()
    let next: number | undefined
    for (const [h, d] of deferred) {
      if (!held.has(d.shard) || d.at <= now) { deferred.delete(h); continue }
      skip.add(h)
      if (Number.isFinite(d.at) && (next === undefined || d.at < next)) next = d.at
    }
    return { skip, next }
  }
  const sweepDue: Effect.Effect<boolean> = Effect.suspend(() => {
    if (stopped) return Effect.succeed(false)
    testing.sweeps.passes++
    const shards = heldShards()
    const now = Date.now()
    const due = dueIndex.due(shards, now, SWEEP_BATCH, deferredNow(shards, now).skip)
    testing.sweeps.taken += due.length
    return Effect.as(Effect.forEach(due, ({ handle, shard }) => Effect.gen(function* () {
      const raw = store.load(`~call/${handle}`)
      const head = raw === undefined ? undefined : JSON.parse(raw) as CallHead
      if (head === undefined) return yield* Effect.ignore(dueIndex.unmark(handle))
      // (a mark ahead of its head's deadline: the stamp is still being written, and its head's write arms the timer
      // again, `stamp`; or the head's deadline is later, and the record is looked at again then)
      if (head.until === undefined || head.until > now) { deferred.set(handle, { shard, at: head.until ?? Infinity }); return }
      // (a reader attached and alive, its lease live: held, looked at again when the lease ends, ticket 32; a renewal
      // meanwhile moves the lease on, and the record is held again then)
      const lease = Number(store.load(`~rlease/${handle}`) ?? 0)
      if (lease > now) { testing.sweeps.held++; deferred.set(handle, { shard, at: lease }); return }
      const on = yield* storeOnShard(`ShemCall/${handle}`, shard)
      const keys = [`~callee/${handle}`, ...Array.from({ length: head.count }, (_, i) => `~call/${handle}/${i}`), `~read/${handle}`, `~roomwait/${handle}`, `~applied/${handle}`, `~inwait/${handle}`, `~call/${handle}`, `~rlease/${handle}`]
      const removed = yield* Effect.forEach(keys, (k) => on.remove ? on.remove(k) : Effect.void, { discard: true }).pipe(Effect.as(true), Effect.catchCause(() => Effect.succeed(false)))
      // (refused: the shard is another runner's now; looked at again only if this runner takes it anew)
      if (!removed) { testing.sweeps.refused++; deferred.set(handle, { shard, at: Infinity }); return }
      testing.sweeps.deleted++
      deferred.delete(handle)
      yield* Effect.ignore(dueIndex.unmark(handle))
    }), { discard: true }), due.length === SWEEP_BATCH)
  })
  /**
   * Until the next sweep is due, or the timer is armed again (`armSweep`): the earliest deadline marked in the shards
   * held, not deferred, or a deferred record's time, whichever is first; with neither, only arming again wakes it, so
   * an idle runner does no work. Read when it is armed, so a mark written before is seen.
   */
  const nap: Effect.Effect<void> = Effect.callback<void>((resume) => {
    const shards = heldShards()
    const now = Date.now()
    const { skip, next } = deferredNow(shards, now)
    const marked = dueIndex.earliest(shards, skip)
    const at = marked === undefined ? next : next === undefined ? marked : Math.min(marked, next)
    let timer: ReturnType<typeof setTimeout> | undefined
    const disarm = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; rearm = undefined; armedAt = undefined }
    const wake = () => { disarm(); resume(Effect.void) }
    armedAt = at
    rearm = wake
    if (at !== undefined) timer = setTimeout(wake, Math.min(Math.max(0, at - now), MAX_TIMER))
    return Effect.sync(disarm)
  })
  const sweeping = Effect.runForkWith(services)(Effect.forever(Effect.andThen(nap,
    Effect.ignore(Effect.repeat(sweepDue, { while: (more) => more && !stopped })))))

  /**
   * One actor, read-only, from the store every runner shares, so any runner answers (ticket 66): its snapshot, and its
   * outbox's sends not yet handed to the cluster (a timer among them, its time). A timer once handed over is a
   * persisted `DeliverLater` in Effect Cluster's message storage, which this provider does not read: it is not listed,
   * except a call triggered at a time, from Shem's record of it while it is pending (`TimerRecord`), with its timer's
   * id (ticket 71). `undefined` for an actor never created (no snapshot). Reads only.
   */
  const inspectStored = (actor: string, key: string): Inspected | undefined => {
    const h = hosted.get(actor)
    if (h === undefined) return undefined
    const k = respelled(h.impl.definition, key)
    const raw = store.load(`${actor}/${k}`)
    if (raw === undefined || raw === "") return undefined
    let saved: Partial<Saved> | undefined
    try { saved = JSON.parse(raw) as Partial<Saved> } catch { return undefined }
    if (saved?.v !== 2 || saved.host === undefined) return undefined
    const out = saved.out ?? []
    const triggered: Array<{ at: number; wire: Wire; timer: string }> = []
    for (const sid of store.ids?.() ?? []) {
      if (!sid.startsWith(TIMER_KEY)) continue
      const r = timerRecordOf(store.load(sid))
      if (r === undefined || r.cancelled !== undefined || r.actor !== actor || r.key !== k || r.method === undefined) continue
      triggered.push({ at: r.at, wire: { t: "invoke", method: r.method } as unknown as Wire, timer: sid.slice(TIMER_KEY.length) })
    }
    return inspectedOf(h.impl as never, { actor, key: k } as ActorId<string>, saved.host,
      [...out.flatMap((o) => o.at !== undefined && o.to.kind === "actor" && o.to.actor === actor && respelled(h.impl.definition, o.to.key) === k ? [{ at: o.at, wire: o.wire }] : []), ...triggered],
      out.filter((o) => o.at === undefined))
  }
  /**
   * The calls kept (ticket 67): each submitted call's records (`~callee/<handle>`, its idempotency key with them; its
   * end in `~call/<handle>`, kept for as long as it can be attached), with the times the store keeps with each write;
   * and each request Effect Cluster's message storage holds unprocessed that is a trigger or a call at a time (an
   * invoke no caller waits on to an actor, `Deliver` or `DeliverLater`; a function call no caller waits on, `Run` or
   * `RunAt`), its submission time its message id's (a snowflake's time). Reads only.
   */
  const keptCalls = (rows: ReadonlyArray<KeptMessage>): Array<ListedCall> => {
    const out: Array<ListedCall> = []
    for (const id of store.ids?.() ?? []) {
      if (!id.startsWith("~callee/")) continue
      const handle = id.slice("~callee/".length)
      const raw = store.load(id)
      if (raw === undefined || raw === "") continue
      let callee: { kind?: string; actor?: string; key?: string; method?: string; idempotencyKey?: string }
      try { callee = JSON.parse(raw) } catch { continue }
      if (callee.kind !== "actor" || callee.actor === undefined || callee.key === undefined || callee.method === undefined) continue
      const headRaw = store.load(`~call/${handle}`)
      let head: CallHead | undefined
      try { head = headRaw === undefined || headRaw === "" ? undefined : JSON.parse(headRaw) as CallHead } catch { head = undefined }
      // (past its deadline it is found by no attach, so not listed, swept yet or not: ticket 32)
      if (head?.until !== undefined && head.until <= Date.now()) continue
      const end = head?.end?.t === "end" ? (head.end as { exit?: { _tag: string } }).exit ?? { _tag: "Interrupt" } : undefined
      out.push(submittedCall(callee.actor, callee.key, callee.method, handle, end, {
        ...(callee.idempotencyKey === undefined ? {} : { key: callee.idempotencyKey }),
        ...(store.stamps?.(id) === undefined ? {} : { submitted: store.stamps(id)!.created }),
        ...(end !== undefined && store.stamps?.(`~call/${handle}`) !== undefined ? { ended: store.stamps(`~call/${handle}`)!.active } : {})
      }))
    }
    for (const row of rows) {
      let wire: Wire
      try { wire = JSON.parse(row.wire) as Wire } catch { continue }
      const to = row.entityType.startsWith("Shem/") ? { kind: "actor", actor: row.entityType.slice("Shem/".length), key: row.entityId } : { kind: "function" }
      // (a timer cancelled is not listed: it is dropped when it comes; one pending carries its reference, from Shem's
      // record of it, its message's id: ticket 71)
      const timed = row.tag === "DeliverLater" || row.tag === "RunAt"
      const rec = timed && row.id !== undefined ? timerRecordOf(store.load(TIMER_KEY + row.id)) : undefined
      if (rec?.cancelled !== undefined) continue
      const c = keptCall(to, wire, timed ? row.deliverAt ?? undefined : undefined, row.made, rec === undefined ? undefined : row.id)
      if (c !== undefined) out.push(c)
    }
    return out
  }
  const provider: ShemProvider.Provider = {
    platform: "effect-cluster",
    // (from the store every runner shares, so any runner answers: each actor's snapshot, or its creation's mark, with
    // the times the store keeps with each write; ticket 65, decision 496)
    list: (actor, page) => Effect.sync(() => pageFrom(storeActors(store, store.ids?.() ?? [], actor, ["~created/"]), page)),
    inspect: (actor, key) => Effect.sync(() => inspectStored(actor, key)),
    // (receipts from Shem's records in the shared store; triggered and timed calls read natively from Effect Cluster's
    // message storage, `keptMessages`: ticket 67, decision 496)
    calls: () => Effect.sync(() => readKept === undefined
      ? { error: "this runner reads no message storage of its own (it is not a ShemCluster.runner over a SQLite file)", unsupported: "calls", instead: "ShemCluster.host or runner, whose SQLite file holds the cluster's messages" }
      : keptCalls(readKept())),
    host: (impl, functions) => Effect.gen(function* () {
      const name = impl.definition.name
      const already = hosted.get(name)
      if (already) {
        // hosted once; another definition under that name would never run
        if (already.impl.definition !== impl.definition && fingerprint(already.impl.definition as never) !== fingerprint(impl.definition as never))
          throw new Error(`the actor type ${name} is already hosted, from a different definition`)
        // (another implementation of it, in another `host` Layer, would never run: refused, as `host(a, b)` is)
        if (already.impl !== impl) throw new Error(`the actor type ${name} is already hosted, by another implementation`)
        return
      }
      hosted.set(name, { impl: impl as ActorImpl<any, any, any, any>, functions })
      changed()   // (kept function calls waiting on a function it was given)
      const entity = entityOf(name)
      yield* sharding.registerEntity(entity, Effect.gen(function* () {
        const address = yield* Entity.CurrentAddress
        // (its writes fenced: a runner that lost this entity's shard writes nothing more of it, `Fenced`)
        const gate = gateOf(true)
        const store = readingThrough(yield* storeOf(address), gate)
        const id = { actor: name, key: address.entityId } as ActorId<string>
        const self = `${name}/${id.key}`
        let host: ActorHost | undefined
        let seen: Array<string> = []
        /** Timers one copy of which was applied (with the snapshot). */
        let fired: Array<Fired> = []
        /** Sent and not yet known handed over (kept with the snapshot). */
        let out: Array<Out> = []
        /** Messages waiting for room for a caller's elements, in order, and what it has answered each caller from Effect
         *  code (kept with the snapshot: `Parked`, `Held`). */
        let parked: Array<Parked> = []
        let bound: Record<string, Held> = {}
        /** What it has applied of what each caller from Effect code sent it (kept with the snapshot, `~applied/`). */
        let applied: Record<string, Held> = {}
        /** What it has sent on each request it made of another actor, and applied of each one's output (kept with the
         *  snapshot; against the callee's `~applied/` and for it, `~read/`; ticket 111). */
        let sentIn: Record<string, Held> = {}
        let reads: Record<string, Held> = {}
        /** A waiting message being tried again: if it waits again, it keeps its place, first of its invocation's. */
        let retried: string | undefined
        const counted = () => { if (parked.length > 0) testing.parked.set(self, parked.length); else testing.parked.delete(self) }
        const readOf = (h: string): ReadMark => { const r = store.load(`~read/${h}`); return r === undefined ? { n: 0, chars: 0 } : JSON.parse(r) as ReadMark }
        /** Whether the caller of `h` has room for `count` more elements of `chars` characters (a caller gone has). */
        const appliedMarkOf = (h: string): AppliedMark => { const r = store.load(`~applied/${h}`); return r === undefined ? { n: 0, chars: 0 } : JSON.parse(r) as AppliedMark }
        const roomFor = (h: string, count: number, chars: number): boolean => {
          if (h.startsWith(IN)) {
            const k = h.slice(1), b = sentIn[k]
            if (b === undefined) return true
            const a = appliedMarkOf(k)
            return a.gone === true || hasInputRoom(b.n - a.n, b.chars - a.chars, count, chars)
          }
          const b = bound[h]
          if (b === undefined) return true
          const r = readOf(h)
          return r.gone === true || hasRoom(b.n - r.n, b.chars - r.chars, count, chars)
        }
        const roomForAll = (need: Parked["need"]) => Object.entries(need).every(([h, n]) => roomFor(h, n.count, n.chars))
        /**
         * Each caller a waiting wire waits on, marked (`~roomwait/<h>`) with what it would take: the first such wire's
         * need, and what the actor has answered it (`sent`), so the caller, reading, wakes the actor (`Room`) once it
         * has read enough (`readSome`), once per mark (`token`, new whenever the mark changes). A caller none waits on
         * is unmarked. After each turn is saved; the actor then looks again itself (`retryParked`), so a read saved
         * before the mark is not missed.
         */
        const markWaits = (): void => {
          const first = new Map<string, { readonly count: number; readonly chars: number }>()
          for (const p of parked) for (const [h, n] of Object.entries(p.need)) if (!first.has(h)) first.set(h, n)
          for (const [h, n] of first) {
            // (a wait on a request's input: `~inwait/`, woken by the callee as it applies, `wakeApplied`)
            const at = h.startsWith(IN) ? `~inwait/${h.slice(1)}` : `~roomwait/${h}`
            const was = store.load(at)
            const body = { actor: name, key: id.key, sent: (h.startsWith(IN) ? sentIn[h.slice(1)] : bound[h]) ?? { n: 0, chars: 0 }, need: n }
            if (was !== undefined) { const { token: _t, ...rest } = JSON.parse(was) as { token: string }; if (JSON.stringify(rest) === JSON.stringify(body)) continue }
            gate.issue(store.save(at, JSON.stringify({ ...body, token: Idempotency.fresh() })))
          }
        }
        /** A caller holds some of what this actor answered it: a turn may then wait for room. */
        const holdsAny = () => Object.keys(bound).some((h) => { const r = readOf(h); return r.gone !== true && bound[h]!.n > r.n })
          || Object.keys(sentIn).some((h) => { const a = appliedMarkOf(h); return a.gone !== true && sentIn[h]!.n > a.n })
        const handed = new Set<string>()
        /** What the wire being applied sends: saved with its snapshot, then sent. */
        let collecting: Array<Out> | undefined
        /** Whether the wire being applied is an element of a function call's run for a request this actor no longer
         *  waits on (ticket 477): set by `turn`, the run then stopped by `deliver`. */
        let strayRun = false
        const emit = (o: Out) => { if (collecting) collecting.push(o); else dispatch(o, self, undefined, false, false, undefined, gate) }
        const transport: Transport = {
          send: (to, wire) => emit({ id: Idempotency.fresh(), to, wire }),
          schedule: (to, wire, at) => emit({ id: Idempotency.fresh(), to, wire, at }),
          defect,
          now: () => Date.now(),
          tableBounds: () => tableBounds,
          // (an interrupted sleep: its on-time send stops; its persisted copy still comes, and its end is ignored)
          cancel: (to, handle) => {
            if (to.kind !== "actor") return
            const k = `${to.actor}/${respelled(hosted.get(to.actor)?.impl.definition, to.key)}|${handle}`
            const f = timerFibers.get(k)
            if (f) { timerFibers.delete(k); run(Fiber.interrupt(f)) }
          }
        }
        /** Wakes waiting for everything the actor sent to be handed over. */
        const waiting: Array<() => void> = []
        const settled = () => out.every((o) => handed.has(o.id))
        /**
         * Its sends to each destination, in order (decision 462): one given up (the message storage's send interrupted,
         * or the provider stopping) holds the rest, which stay in the outbox unsent, so an end is never handed over
         * before an element it counts; and, unless the provider stops (the next runner restores the actor from its
         * outbox, `wakeStored`), a persisted `Wake` of this actor sends them again, in order (`resend`), answered once
         * they are handed over, so a runner ending first leaves it to the next. Kept going, the end was handed over
         * without its element, which went again only when the actor was next restored: its caller, holding the end for
         * it, waited, for ever if nothing came for the actor.
         */
        // (kept while a send of its destination is not handed over: `n`; one given up keeps it until `resend`)
        const chains = new Map<string, { readonly chain: Chain; n: number }>()
        const chainKey = (o: Out) => o.to.kind === "function" ? `f:${o.wire.t === "call" || o.wire.t === "element" || o.wire.t === "end" ? o.wire.handle : ""}` : JSON.stringify(o.to)
        const wakeSelf = (): Effect.Effect<void> => Effect.suspend(() => {
          const c = clients.get(name)
          if (stopped || c === undefined) return Effect.void
          const wake = c(id.key).Wake(new Envelope({ p: PROTOCOL, id: `wake:${self}:stalled:${Idempotency.fresh()}`, wire: "{}" }) as never, { discard: true } as never) as Effect.Effect<void, unknown>
          // (given up while the provider runs, it is tried again: the stalled sends wait on it)
          return Effect.catchCause(retrying(wake), () => stopped ? Effect.void : Effect.andThen(realSleep(200), wakeSelf()))
        })
        const flush = (sent: ReadonlyArray<Out>) => {
          for (const o of sent) {
            const k = o.at === undefined ? chainKey(o) : undefined
            let entry = k === undefined ? undefined : chains.get(k)
            if (k !== undefined && entry === undefined) {
              entry = { chain: { gaveUp: false, stalled: () => { if (!stopped) run(wakeSelf()) } }, n: 0 }
              chains.set(k, entry)
            }
            const e = entry
            if (e !== undefined) e.n++
            dispatch(o, self, () => {
              handed.add(o.id)
              if (e !== undefined && --e.n === 0 && !e.chain.gaveUp && chains.get(k!) === e) chains.delete(k!)
              if (waiting.length > 0 && settled()) for (const w of waiting.splice(0)) w()
            }, false, false, e?.chain, gate)
          }
        }
        /** The sends held behind one given up, sent again, in order, each destination's in a chain anew. */
        const resend = () => {
          const stalled = new Set([...chains].filter(([, c]) => c.chain.gaveUp).map(([k]) => k))
          if (stalled.size === 0) return
          for (const k of stalled) chains.delete(k)
          flush(out.filter((o) => !handed.has(o.id) && o.at === undefined && stalled.has(chainKey(o))))
        }
        /** Once the outbox is handed over; never, once the provider stops (its sends were cut off). */
        const handedAll: Effect.Effect<void> = Effect.andThen(
          Effect.callback<void>((resume) => {
            if (settled()) return resume(Effect.void)
            const w = () => resume(Effect.void)
            waiting.push(w)
            return Effect.sync(() => { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1) })
          }),
          Effect.suspend(() => stopped ? Effect.never : Effect.void))
        /** `timer`: a timer's copy, applied once (`fireOnce`): `apply` says whether to apply it, and keeps the mark. */
        // (`wake`: no wire, only the restore, so a stored actor sends again what its outbox holds; one running, or never
        // stored, has nothing to send again)
        const deliver = (did: string, json0: string, timer?: { readonly id: string; readonly by: "F" | "L"; readonly at: number }, wake = false): Effect.Effect<void> => Effect.suspend(() => {
          // (a timed trigger cancelled: each copy dropped before anything else, the actor not even restored; one pending
          // fires here, its record taken out: ticket 71)
          if (timer !== undefined && !wake && timerArrived(store, gate, timer.id, timer.by, timer.at)) return Effect.void
          // (one run of each function call it made at a time, ticket 27: the run goes in the wire, and the host keeps the
          // run it heard with the request, `Outgoing.heard`, in the snapshot this turn saves.)
          let json = json0
          const r = wake ? undefined : runOf(did)
          if (r !== undefined) {
            const parsed = JSON.parse(json0) as Wire
            if ((parsed.t === "element" || parsed.t === "end") && parsed.toCaller && parsed.run === undefined) json = JSON.stringify({ ...parsed, run: r.run })
          }
          strayRun = false
          const made = turn(did, json, timer, wake)
          // (an element of a run for a request this actor no longer waits on: the run is stopped at its callee, as a
          // caller record stops a later run, an `Input` end to the call, handed over before this turn is saved, so a
          // runner ending between the two stops it again as the element comes again; a run already over ignores it.
          // Before, a run again after its caller heard the end ran on unheard until its runner stopped, ticket 477)
          const stop: Effect.Effect<void> = strayRun && r !== undefined
            ? handover(`f:${r.fn}`, fnClient(r.fn).Input(new Envelope({ p: PROTOCOL, id: `stop:${r.fn}#r${r.run}`, wire: JSON.stringify({ t: "end", handle: (JSON.parse(json) as { handle: string }).handle, toCaller: false } satisfies Wire) }), { discard: true }) as Effect.Effect<void, unknown>, gate)
            : Effect.void
          strayRun = false
          if (made === undefined) return stop
          // (what it sends goes once its snapshot, which keeps it in the outbox, is written: `gate`)
          // (and its writes only once what it read is: a turn that read a value still waiting to be written waits for it,
          // and is refused, writing nothing, if it is refused, `depend`)
          const commit = { sent: made.sent, save: Effect.andThen(gate.read, Effect.andThen(Effect.andThen(Effect.sync(() => { made.save() }), gate.settled), Effect.sync(made.after))) }
          // (over a store that cannot list its ids, hosting the type cannot find an actor whose outbox holds sends, so a
          // runner ending between the save and the hand-over left them until a message next reached it: ticket 6. The
          // turn's sends are guarded first by a persisted `Wake` of this actor, answered only once its outbox is handed
          // over, so the cluster delivers it again, to whichever runner holds the actor next, until they are sent.)
          if (commit.sent.length === 0 || store.ids) return Effect.andThen(stop, commit.save)
          const c = clients.get(name)
          if (!c) return Effect.andThen(stop, commit.save)
          const guard = c(id.key).Wake(new Envelope({ p: PROTOCOL, id: `wake:${self}:${commit.sent[0]!.id}`, wire: "{}" }) as never, { discard: true } as never) as Effect.Effect<void, unknown>
          // (a provider stopping before the guard is saved leaves the wire unanswered, for the runner that holds the actor next)
          return Effect.andThen(stop, Effect.andThen(Effect.catchCause(retrying(guard), () => Effect.never), commit.save))
        })
        /** Apply one wire (or, `wake`, only restore): the snapshot to save, and what to send once saved; nothing if there is
         *  no turn to save. */
        const turn = (did: string, json: string, timer?: { readonly id: string; readonly by: "F" | "L"; readonly at: number }, wake = false): { readonly sent: ReadonlyArray<Out>; readonly save: () => void; readonly after: () => void } | undefined => {
          if (wake && (host !== undefined || store.load(self) === undefined)) return
          const w = JSON.parse(json) as Wire
          collecting = []
          /** The calls whose `~applied/` mark this turn changes; the requests to actors whose `~read/` it does, and those
           *  it heard end (their marks go). */
          const touched = new Set<string>()
          const readsNow = new Set<string>()
          const endedNow = new Set<string>()
          // (an actor that exists, live or saved, is created once: a creation arriving late, after a wire that started
          // it from its creator's mark, or again, is applied no more)
          let exists = host !== undefined
          /** Whether this turn started the actor afresh: its creation mark goes once its first snapshot is saved. */
          let fresh = false
          try {
            if (!host) {
              const raw = store.load(self)
              const parsed = raw !== undefined ? JSON.parse(raw) as Saved | HostSnapshot : undefined
              // (a snapshot of another format, `Saved.v`, is not read, decision 570: the actor refuses what comes for it,
              // by name, as one whose snapshot does not decode; it is never taken as no state)
              if (parsed !== undefined && (parsed as Partial<Saved>).v !== SAVED_V) {
                const v = (parsed as { v?: unknown }).v
                ActorHost.refuse(id, { ...transport, send: (to, x) => { send(to, x, undefined, false, undefined, false, gate) } }, undefined, w, { _tag: "ProtocolRefused", detail: `${name}(${id.key})'s snapshot is of format ${v === undefined ? "none (before formats were numbered)" : String(v)}, and this Shem's Cluster provider reads format ${SAVED_V}` })
                return undefined
              }
              const saved: Saved | undefined = parsed as Saved | undefined
              const absent = (why: string): undefined => {
                defect(`no actor ${name}/${id.key}: ${why}`)
                if (w.t === "invoke") send(w.replyTo, { t: "end", handle: w.handle, exit: { _tag: "Interrupt" }, toCaller: true }, undefined, false, undefined, false, gate)
                return undefined
              }
              // an id that names no actor (a created one never created, or neither created nor reached by argument):
              // nothing to start, and an invocation ends interrupted, as on every provider
              // a wire that came before its actor's creation (sent by another runner than the creation, to the
              // creator's caller, say): the actor starts from its creator's mark, which holds its constructor
              const mark = saved === undefined && w.t !== "init" ? store.load(`~created/${name}/${id.key}`) : undefined
              const early = mark !== undefined && mark !== "1" ? (JSON.parse(mark) as { readonly argument: unknown }) : undefined
              if (saved === undefined && !id.key.startsWith("arg:") && w.t !== "init" && early === undefined) return absent("never created")
              exists = saved !== undefined
              // a creation is recorded before its start is tried: an actor that cannot start was still created (its
              // calls end interrupted, as on every provider, and `start` accepts its id)
              // (a creation arriving after the actor was saved marks nothing: its snapshot says it exists)
              if (w.t === "init" && saved === undefined) gate.issue(store.save(`~created/${name}/${id.key}`, "1"))
              try {
                host = saved !== undefined
                  ? ActorHost.restore(impl as never, id, transport, saved.host)
                  : ActorHost.start(impl as never, id, transport, w.t === "init" ? w.argument : early?.argument)
                if (early !== undefined) { host.receive({ t: "init", argument: early.argument } as Wire); exists = true }
                fresh = saved === undefined
              } catch (e) {
                collecting = []
                // (ticket 13: a snapshot the code now running cannot read: not hosted, the snapshot left as it is, and
                // what comes for it answered as every provider answers it, `ActorHost.refuse`)
                if (e instanceof SnapshotUndecodable && saved !== undefined) { ActorHost.refuse(id, { ...transport, send: (to, x) => { send(to, x, undefined, false, undefined, false, gate) } }, saved.host, w, e.reason); return undefined }
                // an actor whose constructor (or argument key) does not work does not exist
                return absent(`it could not start: ${e instanceof Error ? e.message : String(e)}`)
              }
              parked = []; bound = {}; applied = {}; sentIn = {}; reads = {}
              if (saved !== undefined) {
                seen = [...saved.seen]
                fired = [...(saved.fired ?? [])]
                parked = [...(saved.parked ?? [])]
                bound = { ...(saved.bound ?? {}) }
                applied = { ...(saved.applied ?? {}) }
                sentIn = { ...(saved.sentIn ?? {}) }
                reads = { ...(saved.reads ?? {}) }
                counted()
                // recovery: what the actor sent and the cluster may not have taken goes again, under its ids (the
                // message storage drops what it already has); its function calls are sent again too (a call
                // running, or answered, is the same message, and is dropped)
                collecting.push(...saved.out)
                for (const [h, o] of host.pendingCalls()) if (o.callee.kind === "function") host.resend(h)
              }
            }
            // a timer's copy: applied if no copy of it was, and marked until its other copy comes; dropped (the mark
            // removed) if the other copy was applied; dropped if it is an on-time copy come too late (its persisted
            // copy delivers it); marks waiting for an on-time copy that can no longer come go
            let apply = true
            const firedBefore = fired
            if (timer !== undefined) {
              const now = Date.now()
              const mark = fired.find((f) => f.id === timer.id)
              const legacy = store.load(`~fired/${name}/${id.key}/${timer.id}`)
              if (legacy !== undefined) { apply = false; if (store.remove) gate.issue(store.remove(`~fired/${name}/${id.key}/${timer.id}`)) }
              else if (mark !== undefined) { apply = false; if (mark.by !== timer.by) fired = fired.filter((f) => f !== mark) }
              else if (timer.by === "F" && now > timer.at + FIRE_WINDOW) apply = false
              else if (timer.by === "F" || now <= timer.at + FIRE_WINDOW) fired = [...fired, timer]
              fired = fired.filter((f) => f.by === "F" || now <= f.at + FIRE_WINDOW)
            }
            // what a caller holds is bounded (`shem/internal/bounds.ts`): a wire waiting for room already (delivered
            // again) is left waiting; one behind a waiting wire of the same invocation (its handle) waits behind it, in
            // order, but an interruption goes on (as on memory and SQLite)
            const key = "handle" in w && typeof w.handle === "string" ? w.handle : undefined
            const park = (need: Parked["need"]) => {
              fired = firedBefore
              const p: Parked = { did, json, ...(key !== undefined ? { key } : {}), ...(timer !== undefined ? { timer } : {}), need }
              if (retried === did) parked.unshift(p); else parked.push(p)
            }
            if (apply && !wake && retried !== did && parked.some((p) => p.did === did)) { apply = false; fired = firedBefore }
            else if (apply && !wake && !seen.includes(did) && !(w.t === "end" && !w.toCaller) && key !== undefined && retried !== did && parked.some((p) => p.key === key)) {
              apply = false
              park({})
            }
            // a wire applied already (delivered again: its runner ended before the cluster heard it was done)
            if (apply && !wake && !seen.includes(did) && !(w.t === "init" && exists)) {
              /** The actor before this turn, where it may wait for room (a caller holds some of what it answered). */
              const before = holdsAny() ? JSON.parse(JSON.stringify(host.snapshot())) as HostSnapshot : undefined
              const mark = collecting.length
              // a submitted invocation its caller interrupts (a re-attached caller going away) ends interrupted, and its
              // record (its `ShemCall`) is told so, after whatever the actor sent it before: the actor answers no end to the
              // caller that ended it, so the record never got one, and every later attach of the receipt waited for ever
              // (ticket 20, as on memory and SQLite). One it no longer serves has ended already, and its record has that end.
              const caller = w.t === "end" && !w.toCaller ? host.callerOf(w.handle) : undefined
              // (an element a caller from Effect code sent, to an invocation still served: counted as applied once this
              // turn is saved, ticket 111)
              const from = w.t === "element" && !w.toCaller ? host.callerOf(w.handle) : undefined
              const input = w.t === "element" && !w.toCaller && (from?.kind === "actor" || (from?.kind === "client" && store.load(`~call/${w.handle}`) !== undefined)) ? w : undefined
              // (an element, or the end, of a request it made of another actor: what it applies of the output is saved for
              // the callee, `~read/`, and the request's marks go with its end)
              const calledOf = (w.t === "element" || w.t === "end") && w.toCaller ? host.pendingCalls().find(([h]) => h === w.handle)?.[1].callee.kind : undefined
              const ofActor = calledOf === "actor" || calledOf === "function" ? w : undefined
              // (an answer of a later run of a function call ends the request interrupted, the run heard lost, and the host
              // ends the later run at its callee, an end in this turn's outbox, saved with its snapshot, so a runner
              // ending after the save sends it again: the call's entity interrupts the run, fourth audit.)
              // (an element of a function call's run for a request it no longer waits on: it heard the call's end, or lost
              // the run it heard, and a run again goes on unheard, its `Run` delivered again after its runner died past
              // the end's save; `deliver` stops it, ticket 477)
              strayRun = w.t === "element" && w.toCaller && w.run !== undefined && calledOf === undefined
              host.receive(w)
              if (caller?.kind === "client" && store.load(`~callee/${caller.id}`) !== undefined)
                transport.send(caller, { t: "end", handle: (w as { handle: string }).handle, exit: { _tag: "Interrupt" }, toCaller: true })
              // what this turn answers each caller from Effect code (a receipt's record keeps every element: unbounded)
              const need: Record<string, { count: number; chars: number }> = {}
              // (and what it sends between actors: its output to an actor calling it, by the request's handle, and its
              // input to a request it made of another actor, `IN` and the handle; ticket 111)
              for (const o of collecting.slice(mark)) {
                if (o.at !== undefined || (o.to.kind !== "actor" && o.to.kind !== "function") || o.wire.t !== "element") continue
                if (o.to.kind === "function" && o.wire.toCaller) continue
                const k = o.wire.toCaller ? o.wire.handle : IN + o.wire.handle
                const n = need[k] ?? (need[k] = { count: 0, chars: 0 })
                n.count++; n.chars += sizeOf(o.wire.value)
              }
              for (const o of collecting.slice(mark)) {
                if (o.at !== undefined || o.to.kind !== "client" || o.wire.t !== "element" || !o.wire.toCaller) continue
                const h = o.to.id
                if (bound[h] === undefined && (store.load(`~callee/${h}`) !== undefined || store.load(`~call/${h}`) === undefined)) continue
                const n = need[h] ?? (need[h] = { count: 0, chars: 0 })
                n.count++; n.chars += sizeOf(o.wire.value)
              }
              if (before !== undefined && !roomForAll(need)) {
                // not applied: the actor as it was, and the wire waits, kept with the snapshot, until there is room
                host = ActorHost.restore(impl as never, id, transport, before)
                collecting.length = mark
                park(need)
              } else {
                for (const [h, n] of Object.entries(need)) {
                  if (h.startsWith(IN)) { const k = h.slice(1); sentIn[k] = { n: (sentIn[k]?.n ?? 0) + n.count, chars: (sentIn[k]?.chars ?? 0) + n.chars }; continue }
                  bound[h] = { n: (bound[h]?.n ?? 0) + n.count, chars: (bound[h]?.chars ?? 0) + n.chars }
                }
                for (const o of collecting.slice(mark)) if (o.to.kind === "actor" && o.wire.t === "end") { if (o.wire.toCaller) delete bound[o.wire.handle]; else delete sentIn[o.wire.handle] }
                // (an invocation ended, or its caller interrupted it: nothing more is answered it, and it holds nothing)
                for (const o of collecting.slice(mark)) if (o.to.kind === "client" && o.wire.t === "end") delete bound[o.to.id]
                if (w.t === "end" && !w.toCaller) delete bound[w.handle]
                if (input !== undefined) {
                  const a = applied[input.handle]
                  applied[input.handle] = { n: (a?.n ?? 0) + 1, chars: (a?.chars ?? 0) + sizeOf(input.value) }
                  touched.add(input.handle)
                }
                for (const o of collecting.slice(mark)) if (o.to.kind === "client" && o.wire.t === "end" && applied[o.to.id] !== undefined) { delete applied[o.to.id]; touched.add(o.to.id) }
                for (const o of collecting.slice(mark)) if (o.to.kind === "actor" && o.wire.t === "end" && o.wire.toCaller && applied[o.wire.handle] !== undefined) { delete applied[o.wire.handle]; touched.add(o.wire.handle) }
                if (ofActor !== undefined && ofActor.t === "element") {
                  const r = reads[ofActor.handle]
                  reads[ofActor.handle] = { n: (r?.n ?? 0) + 1, chars: (r?.chars ?? 0) + sizeOf(ofActor.value) }
                  readsNow.add(ofActor.handle)
                }
                if (ofActor !== undefined && ofActor.t === "end") { delete reads[ofActor.handle]; delete sentIn[ofActor.handle]; endedNow.add(ofActor.handle) }
                seen.push(did)
                if (seen.length > SEEN) seen = seen.slice(-SEEN)
              }
            }
            // (a request this actor ended itself, interrupting it or let go, or one whose end it heard before: no callee's
            // end marks it, so what it counted and marked for it goes once its host no longer waits on it, ticket 111)
            if (host !== undefined) for (const h of new Set([...Object.keys(reads), ...Object.keys(sentIn)])) if (!host.waits(h)) { delete reads[h]; delete sentIn[h]; endedNow.add(h) }
            counted()
            const sent = collecting
            // the actors this wire creates are marked created, with their constructors, before anything is sent: a
            // caller told of one, through another runner, reaches it before its creation does (decision 249)
            for (const o of sent) if (o.at === undefined && o.wire.t === "init" && o.to.kind === "actor") {
              const child = `${o.to.actor}/${respelled(hosted.get(o.to.actor)?.impl.definition, o.to.key)}`
              // (not for one already saved, whose mark went with its first snapshot: a creation sent again by recovery)
              if (store.load(`~created/${child}`) === undefined && store.load(child) === undefined) gate.issue(store.save(`~created/${child}`, JSON.stringify({ argument: o.wire.argument })))
            }
            out = [...out.filter((o) => !handed.has(o.id)), ...sent]
            handed.clear()
            const snapshot = JSON.stringify({ v: 2, host: host.snapshot(), seen, out, ...(fired.length > 0 ? { fired } : {}),
              ...(parked.length > 0 ? { parked } : {}), ...(Object.keys(bound).length > 0 ? { bound } : {}),
              ...(Object.keys(applied).length > 0 ? { applied } : {}), ...(Object.keys(sentIn).length > 0 ? { sentIn } : {}),
              ...(Object.keys(reads).length > 0 ? { reads } : {}) } satisfies Saved)
            const readNow = new Map([...readsNow].filter((h) => !endedNow.has(h)).map((h) => [h, reads[h]!] as const))
            const ended = [...endedNow]
            const appliedNow = new Map([...touched].map((h) => [h, applied[h]] as const))
            const live = host
            return {
              sent,
              // (one commit: the snapshot and its marks issued together, `TOGETHER`)
              save: () => together(() => {
                gate.issue(store.save(self, snapshot))
                // (a wire waiting for room: each caller it waits on is marked, with a token of this wait, so the caller,
                // reading, wakes this actor (`Room`); the actor then looks again itself, `retryParked`, in case the caller
                // read before it saw the mark)
                markWaits()
                for (const [h, a] of appliedNow) gate.issue(store.save(`~applied/${h}`, JSON.stringify((a ?? { n: 0, chars: 0, gone: true }) satisfies AppliedMark)))
                for (const [h, r] of readNow) gate.issue(store.save(`~read/${h}`, JSON.stringify(r satisfies ReadMark)))
                // (a request to an actor that ended: what was marked for it goes, ticket 111)
                if (store.remove) for (const h of ended) for (const k of [`~read/${h}`, `~roomwait/${h}`, `~applied/${h}`, `~inwait/${h}`]) gate.issue(store.remove(k))
                // (its creation mark, needed only until the actor is saved: kept, one per actor created, for ever, ticket 10;
                // one whose start failed has no snapshot, and keeps its mark)
                if (fresh && store.remove) gate.issue(store.remove(`~created/${self}`))
              }),
              // (once the snapshot is written)
              after: () => {
                for (const [h, a] of appliedNow) wakeApplied(h, a, gate)
                for (const [h, r] of readNow) wakeRead(h, r, gate)
                flush(sent)
                // (a sleep's schedule sent again by recovery, for a sleep this actor no longer waits on, its `cancel` run by
                // this very turn before the schedule was dispatched: its on-time send stops; kept, a rebuilt provider held it
                // until the sleep's time, pass 116, the intermittent bookkeeping leak of decision 304)
                for (const o of sent) if (o.at !== undefined && o.wire.t === "end" && o.wire.toCaller && o.to.kind === "actor" && o.to.actor === name && respelled(impl.definition, o.to.key) === id.key && !live.waits(o.wire.handle)) transport.cancel!(o.to, o.wire.handle)
              }
            }
          } finally { collecting = undefined }
        }
        /** A timer's wire (its persisted copy, or its on-time send), once: the copy applied first is marked in the actor's
         *  snapshot, with the turn that applies it (a refused turn keeps no mark: adversarial pass 108), until the other
         *  copy comes (pass 109: a mark per timer under `~fired/` in the store was never removed). */
        const fireOnce = (by: "F" | "L") => ({ payload }: { payload: { id: string; wire: string; at?: number | DateTime.Utc } }) =>
          deliver(`t:${payload.id}`, payload.wire, { id: payload.id, by, at: typeof payload.at === "number" ? payload.at : payload.at !== undefined ? DateTime.toEpochMillis(payload.at) : Date.now() })
        /**
         * The wires waiting for room tried again, in order, each first of its invocation's (`key`) once every caller it
         * waits on has room (a caller read, went away, or its invocation ended): each applied as it would have been, or
         * waiting again, in its place. After every message this actor handles, and on `Room`.
         */
        const retryParked: Effect.Effect<void> = Effect.suspend(() => {
          const tried = new Set<string>()
          const next = (): Effect.Effect<void> => Effect.suspend(() => {
            if (stopped) return Effect.void
            const ready = parked.find((p, i) => !tried.has(p.did) && !parked.slice(0, i).some((q) => q.key !== undefined && q.key === p.key) && roomForAll(p.need))
            if (ready === undefined) {
              // (a caller none waits on any more is unmarked)
              for (const h of Object.keys(bound)) if (!parked.some((p) => h in p.need) && store.load(`~roomwait/${h}`) !== undefined) gate.issue(store.remove?.(`~roomwait/${h}`))
              for (const h of Object.keys(sentIn)) if (!parked.some((p) => IN + h in p.need) && store.load(`~inwait/${h}`) !== undefined) gate.issue(store.remove?.(`~inwait/${h}`))
              return Effect.void
            }
            tried.add(ready.did)
            parked = parked.filter((p) => p !== ready)
            retried = ready.did
            return Effect.andThen(Effect.ensuring(deliver(ready.did, ready.json, ready.timer), Effect.sync(() => { retried = undefined })), next())
          })
          return host === undefined && parked.length === 0 ? Effect.void : next()
        })
        return behind(gate, address, {
          Deliver: ({ payload }: { payload: Envelope }) => boundRefused(name, self, payload.wire, Effect.andThen(Effect.andThen(deliver(payload.id, payload.wire), retryParked), gate.settled)),
          DeliverLater: (m: { payload: Later }) => Effect.andThen(fireOnce("L")(m as never), retryParked),
          Fire: (m: { payload: { id: string; wire: string; at?: number } }) => Effect.andThen(fireOnce("F")(m as never), retryParked),
          // (a running actor sends again what a send given up held, `resend`; one not running is restored, and sends its
          // outbox again)
          Wake: ({ payload }: { payload: Envelope }) => Rpc.fork(Effect.andThen(Effect.andThen(Effect.sync(() => { if (host !== undefined) resend() }), deliver(payload.id, payload.wire, undefined, true)), handedAll)),
          // (its caller read, or went away: the actor restored if it is not running, and its waiting wires tried again)
          Room: ({ payload }: { payload: Envelope }) => Effect.andThen(deliver(payload.id, "{}", undefined, true), retryParked),
          // (a timed trigger of this actor dropped, one message among its copies: `cancelArrived`, ticket 71)
          CancelTimer: ({ payload }: { payload: TimerCancel }) => Effect.sync(() =>
            cancelArrived(store, gate, payload, (r) => r.actor === name && r.key === id.key && r.method !== undefined && r.method === payload.method))
        }) as never
      }) as never, { maxIdleTime: "5 minutes" })
      clients.set(name, (yield* sharding.makeClient(entity)) as never)
      // An actor is restored only when a message reaches its entity, so one whose runner ended after it saved a turn
      // and before the cluster took that turn's sends (a stop interrupts them) sent them again only if something
      // else reached it later: a triggered request it sent was lost, and a receipt it answered waited for ever. Hosting
      // the type wakes each stored actor of it whose outbox holds sends, as memory and SQLite restore every stored
      // actor of a type when it is hosted (a store that cannot list its ids cannot; adversarial pass 123).
      wakeStored(name)
    }) as never,
    register: (f) => Effect.sync(() => { registered.set(f.definition.name, f); changed() }),
    implemented: (f) => { implementations.set(f.definition.name, f); changed() },
    hostFunctions,
    hostActors,
    // (the implementation hosted of a type, for the inspection routes that read it, ticket 511: `GET /<actor>?modes`)
    implementationOf: (actor: string) => hosted.get(actor)?.impl as never,
    // A function call at a time from Effect code: kept in the message storage, a persisted `RunAt` to its own `ShemFn`
    // entity delivered at its time and answered once the call has ended (ticket 14: run in the caller's process, a
    // restart before its time lost it). It answers once that message is saved, as an actor's `triggerAt` does; at its
    // time this process also tells the entity's runner to read its due messages (`Due`), so it starts on time.
    // (ticket 71: answered with the timer's id, `t-...` and unguessable, which is the `RunAt`'s id, the call's handle and
    // its entity's (`-|<id>`), so a cancel reaches the entity by it; Shem's record of it, `TimerRecord`, written first)
    // (`keyed`: the key its caller gave, so the call is one per key in its function's table, decision 868)
    triggerFunction: (f, argument, at, key, keyed) => Effect.suspend(() => {
      const timer = freshTimerId()
      const handle = timer
      const entity = `-|${handle}`
      const time = Math.min(at.getTime(), MAX_DATE)
      const wire: Wire = { t: "call", handle, name: f.definition.name, argument, key, replyTo: { kind: "void" }, ...(keyed === true ? { scope: "" } : {}) }
      const later = fnClient(entity).RunAt(new Later({ p: PROTOCOL, id: timer, wire: JSON.stringify(wire), at: DateTime.makeUnsafe(time) }), { discard: true }) as Effect.Effect<void, unknown>
      const record = stopped ? undefined : base.issue(store.save(TIMER_KEY + timer, JSON.stringify({ at: time, fn: f.definition.name } satisfies TimerRecord)))
      triggeredWith.set(handle, f)
      return Effect.as(Effect.andThen(made([record], () => { triggeredWith.delete(handle) }), Effect.onExit(kept((done) => run(Effect.ignore(Effect.tap(later, () => Effect.sync(done)))), () => Effect.void), (exit) => Effect.sync(() => {
        // (not kept: its record goes too, unless the provider has stopped, when it writes nothing more)
        if (exit._tag === "Failure") { triggeredWith.delete(handle); if (!stopped) base.issue(store.remove ? store.remove(TIMER_KEY + timer) : store.save(TIMER_KEY + timer, "")); return }
        // (the caller's implementation, kept for this process's runner of the call, is let go a while after its time:
        // the call's entity, on another runner, runs that runner's implementation)
        onTime(time, Effect.andThen(Effect.ignore(fnClient(entity).Due({ at: time }, { discard: true }) as Effect.Effect<void, unknown>),
          Effect.andThen(Effect.sleep(FIRE_WINDOW), Effect.sync(() => { triggeredWith.delete(handle) }))))
      }))), timer)
    }),
    start: (actor, how) => Effect.suspend(() => {
      if ("create" in how) {
        const id = { actor, key: `create:${Idempotency.fresh()}` } as ActorId<string>
        const impl = hosted.get(actor)?.impl
        // (the argument encoded with the caller's definition, as a call's argument is: another definition of the name
        // that agrees with the hosted one on JSON may hold a value of another type, adversarial pass 127)
        const ctor = ((how as { readonly definition?: { readonly constructorSchema: Schema.Top } }).definition ?? impl?.definition)?.constructorSchema
        // (once the actor has applied its creation, as memory creates before answering: a scope ending
        // right after loses nothing, whatever the message storage keeps)
        // (marked first: its send goes once the mark is made, and not at all if the mark is refused, `made`)
        const mark = stopped ? undefined : base.issue(store.save(`~created/${actor}/${id.key}`, "1"))
        createdHere.add(`${actor}/${id.key}`)
        return Effect.andThen(made([mark], () => { createdHere.delete(`${actor}/${id.key}`) }), Effect.as(kept((done) =>
          send({ kind: "actor", actor, key: id.key }, { t: "init", argument: ctor ? encode(ctor, how.create) : how.create }, undefined, true, done, true),
        () => handedOver(actor, id.key)), id))
      }
      // a created actor exists only once created: here, or stored by whichever runner created it;
      // an id neither created nor reached by argument names no actor
      if (!how.id.key.startsWith("arg:") && !createdHere.has(`${actor}/${how.id.key}`) && store.load(`${actor}/${how.id.key}`) === undefined && store.load(`~created/${actor}/${how.id.key}`) === undefined)
        return Effect.die(new Error(`no actor ${actor}/${how.id.key}`))
      return Effect.succeed(how.id)
    }),
    client: (d, id) => ((m: AnyMessage) => call(d, id, m._tag, m.argument)) as never,
    // A call of a function made with a key its caller gave (decision 868, ticket 118 F2): opened as a call from Effect
    // code is (its `ShemCall` entity's record, `openTo`), its wire a call with `scope` "", so the function's table
    // (`ShemFnTable`) holds it by its key: the same key while it runs attaches, after its end hears the kept end, and
    // nothing runs again. Run by `f`, the implementation its caller saw, wherever its entity is placed in this process.
    callOnce: (f, argument) => {
      const d = f.definition
      const to: Address = { kind: "function", name: d.name }
      const start = Effect.flatMap(callKey, ({ key }) => Effect.suspend(() => {
        const handle = `c-${Idempotency.fresh()}`
        triggeredWith.set(handle, f)
        const c = openTo(handle, to, () => ({ t: "call", handle, name: d.name, argument: encode(d.schemas.argument, argument), key: key ?? Idempotency.fresh(), replyTo: { kind: "client", id: handle }, scope: "" }))
        return Effect.as(Effect.onInterrupt(opened(c), () => Effect.sync(() => { triggeredWith.delete(handle); tell(c, "interrupted") })), c)
      }))
      if (d.schemas.receives.ast._tag !== "Never") return Ch.unwrap(Effect.map(start, (c) => receiving(d, c.handle, to, c))) as never
      return d.schemas.emits.ast._tag === "Never"
        ? Effect.flatMap(start, (c) => Effect.ensuring(Effect.onInterrupt(awaitEnd(d, c.handle, to, c) as Effect.Effect<unknown, unknown>, () => Effect.sync(() => tell(c, "interrupted"))), Effect.sync(() => { triggeredWith.delete(c.handle) })))
        : Ch.unwrap(Effect.map(start, (c) => awaitEnd(d, c.handle, to, c)) as Effect.Effect<never>) as never
    },
    call: (name, argument) => {
      const f = registered.get(name)
      if (!f) return Effect.die(new Error(`no implementation of ${name} is registered`))
      // JSON in, JSON out; a streaming one run ahead of its caller, within the bound every provider keeps (`runAhead`)
      const c = callJson(f, argument)
      return Effect.isEffect(c) ? c : runAhead(c)
    },
    registry: Effect.sync(() => makeRegistry(provider, [...registered.values()], [...hosted.values()].map((h) => h.impl.definition))),
    resolve: (r) => {
      const found = r.kind === "actor" ? hosted.get(r.definition.name)?.impl.definition : registered.get(r.definition.name)?.definition
      if (!found) return Effect.fail(new ShemProvider.Unavailable({ kind: r.kind, name: r.definition.name, reason: { _tag: r.kind === "actor" ? "NotHosted" : "NotRegistered" }, ran: false }))
      // the implementation must be built from the same definition (compared part by part)
      if (fingerprint(found as never) !== fingerprint(r.definition as never)) return Effect.fail(new ShemProvider.Unavailable({ kind: r.kind, name: r.definition.name, reason: { _tag: "DefinitionDiffers" }, ran: false }))
      return Effect.void
    },
    submit: (d, id, message, given, asked, keyed) => Effect.suspend(() => {
      const handle = `c-${Idempotency.fresh()}`
      const key = given ?? Idempotency.fresh()
      // (with its method: a receipt rebuilt from its parts with another method's name is not this invocation, pass 115;
      // its retention, `Invocation.withRetention`, which its end's deadline counts; and its idempotency key, which
      // `shem calls` lists, in the same write: ticket 67, decision 496)
      const callee = base.issue(store.save(`~callee/${handle}`, JSON.stringify({ kind: "actor", actor: id.actor, key: id.key, method: message._tag, retention: retentionFor(asked, retention, maxRetention), idempotencyKey: key })))
      // (its records first: its invoke goes once they are made, and not at all if one is refused, `made`)
      const record = stopped ? undefined : base.issue(store.save(`~call/${handle}`, JSON.stringify({ count: 0, seen: [] } satisfies CallHead)))
      // (a receipt is durable: given once its invoke is handed to the cluster, whose message storage keeps it; given
      // before, a process ending right after it left a receipt whose invocation never ran, adversarial pass 122)
      return Effect.andThen(made([callee, record]), Effect.as(kept((done) => invoke(d, id, message._tag, message.argument, handle, key, done, true, keyed === true), () => handedOver(id.actor, id.key)), handle))
    }),
    // (its callee, as `submit` kept it: a caller re-attached by receipt that stops interrupts it, as on memory)
    attach: (d, method, handle, id) => {
      const m = methodOf(d, method)
      const missing = new ReceiptNotFound({ actor: id ?? { actor: d.name, key: "" } as ActorId<string>, method, handle })
      // (looked up when the call runs, ticket 32: a record deleted after its retention between the attach and the run
      // is not found)
      const lookup = (): Address | undefined => {
        const stored = store.load(`~callee/${handle}`)
        const parsed = stored === undefined ? undefined : JSON.parse(stored) as Address & { readonly method?: string }
        // (a receipt holding the handle of another method's or actor type's invocation, rebuilt from its parts, is not
        // that invocation: it fails with ReceiptNotFound, as on memory and SQLite (decision 303's interruption, before
        // ticket 32); decoded by the receipt's method, the other method's outcome was a defect, adversarial pass 115; a
        // record from before keeps no method)
        // (a handle never submitted, or deleted after its retention, has no record: `submit` saves it before it sends
        // the invocation, in the store every runner shares, so there is no invocation to wait for; it polled a
        // `ShemCall` entity nothing would ever complete, and waited for ever: ticket 7)
        if (parsed === undefined || (parsed.method !== undefined && parsed.method !== method) || (parsed.kind === "actor" && parsed.actor !== d.name)) return undefined
        // (past its deadline: no record, deleted yet or not, on every provider alike, ticket 32)
        const head = store.load(`~call/${handle}`)
        const until = head === undefined ? undefined : (JSON.parse(head) as CallHead).until
        if (until !== undefined && until <= Date.now()) return undefined
        return { kind: "actor", actor: (parsed as { actor: string }).actor, key: (parsed as { key: string }).key } as Address
      }
      // (a method that receives: what the re-attached caller pipes in goes to the invocation, as from `call`, decision 250)
      // (`leave`: an attach over HTTP that leaves at its bound, its invocation running on, decision 517)
      const body = (callee: Address, leave: Leave | undefined): unknown => m.schemas.receives.ast._tag !== "Never" ? receiving(m, handle, callee, undefined, missing, leave) : awaitEnd(m, handle, callee, undefined, missing, leave)
      const opened = Effect.flatMap(Effect.all([Effect.service(AttachFound), Effect.service(AttachLeave)]), ([found, leave]) => Effect.sync(() => {
        const callee = lookup()
        if (callee !== undefined) found?.()
        return { callee, leave }
      }))
      return streams(m)
        ? Ch.unwrap(Effect.map(opened, ({ callee, leave }) => callee === undefined ? Ch.fromEffect(Effect.fail(missing)) : body(callee, leave) as Channel.Channel<unknown, unknown, unknown>))
        : Effect.flatMap(opened, ({ callee, leave }) => callee === undefined ? Effect.fail(missing) : body(callee, leave) as Effect.Effect<unknown, unknown>)
    },
    // (ticket 70: the invocation interrupted as a re-attached caller going away interrupts it, the end handed to its actor;
    // answered once its record has its end, read from its `ShemCall` entity as an attach reads it. Ended already (its
    // record's end, in the store every runner shares): that end, nothing sent. A handle never submitted, or another
    // method's or actor type's, is no invocation of the receipt, as `attach` treats it.)
    cancel: (d, method, handle) => Effect.suspend(() => {
      const stored = store.load(`~callee/${handle}`)
      const parsed = stored === undefined ? undefined : JSON.parse(stored) as Address & { readonly method?: string }
      if (parsed === undefined || (parsed.method !== undefined && parsed.method !== method) || parsed.kind !== "actor" || (parsed as { actor: string }).actor !== d.name)
        return Effect.succeed(NOT_SUBMITTED)
      const exitOf = (end: Wire | undefined) => end?.t === "end" ? (end as { exit?: WireExit }).exit ?? { _tag: "Interrupt" as const } : undefined
      const headRaw = store.load(`~call/${handle}`)
      const before = exitOf(headRaw === undefined ? undefined : (JSON.parse(headRaw) as CallHead).end)
      if (before !== undefined) return Effect.succeed(cancelledOf(true, endJsonOf(before)))
      if (stopped) return Effect.interrupt
      send({ kind: "actor", actor: (parsed as { actor: string }).actor, key: (parsed as { key: string }).key } as Address, { t: "end", handle, toCaller: false })
      const awaited = (from: number): Effect.Effect<Cancelled> => Effect.flatMap(poll(handle, from), (r) =>
        r.end !== undefined ? Effect.succeed(cancelledOf(false, endJsonOf(exitOf(r.end)))) : awaited(from + r.elements.length))
      return awaited(0)
    }),
    // (`keyed`: the key is the one its caller gave, so the trigger, or the timer when it fires, is one call per (actor,
    // method, key) with the calls of that key, decision 714 and ticket 141)
    trigger: (d, id, message, at, key, keyed) => Effect.suspend(() => {
      const m = methodOf(d, message._tag)
      const wire: Wire = { t: "invoke", handle: `t-${Idempotency.fresh()}`, method: message._tag, argument: encode(m.schemas.argument, message.argument), key: key ?? Idempotency.fresh(), replyTo: { kind: "void" }, ...(keyed === true && key !== undefined ? { scope: "" } : {}) }
      // (the clock read once: the time given is kept as given. Read twice, once for the delay and once to turn it back
      // into a time, a millisecond's tick between the reads kept the call 1 ms late, T67-CL1 in t315-land16, ticket 408)
      const now = Date.now()
      const delay = at ? Math.max(0, at.getTime() - now) : 0
      // (a call triggered at a time answers once its persisted send is saved in the message storage, as memory and SQLite keep
      // it in the store before answering: answered before, a runner stopping right after lost it, adversarial pass 123)
      // (ticket 71: answered with the timer's id, `t-...` and unguessable, which is its `Later`'s id (both copies'), after
      // Shem's record of it, `TimerRecord`, which a cancel marks; a runner that does not host the type keeps the timer in
      // memory only, and gives no id)
      if (delay > 0 && clients.has(id.actor)) {
        const timer = freshTimerId()
        const due = now + delay
        const to = { kind: "actor", actor: id.actor, key: id.key } as Address
        const record = stopped ? undefined : base.issue(store.save(TIMER_KEY + timer, JSON.stringify({ at: Math.min(Math.ceil(due), MAX_DATE), actor: id.actor, key: respelled(hosted.get(id.actor)?.impl.definition, id.key), method: message._tag } satisfies TimerRecord)))
        return Effect.as(Effect.andThen(made([record]), Effect.onExit(kept((done) => dispatch({ id: timer, to, wire, at: due }, "-", done, false, true), () => Effect.void),
          (exit) => Effect.sync(() => { if (exit._tag === "Failure" && !stopped) base.issue(store.remove ? store.remove(TIMER_KEY + timer) : store.save(TIMER_KEY + timer, "")) }))), timer)
      }
      if (delay > 0) return kept((done) => send({ kind: "actor", actor: id.actor, key: id.key }, wire, now + delay, false, done, true), () => Effect.void)
      return kept((done) => send({ kind: "actor", actor: id.actor, key: id.key }, wire, undefined, true, done, true), () => handedOver(id.actor, id.key))   // (once applied, as above)
    }),
    /**
     * A timed trigger dropped (ticket 71): a `CancelTimer` to the entity that keeps it (the actor's, or the function
     * call's `-|<id>`), which decides against Shem's record of the timer one message at a time with its copies
     * (`cancelArrived`), so it is atomic against the firing; answered once the mark is written, so a runner's end after
     * `true` fires nothing (the record outlives every copy). Read first from the store every runner shares: no record
     * pending for this target (it fired, was cancelled, never existed, or is another's), `false`, no entity reached.
     * Effect Cluster's message storage is not read (ticket 66's limit): the persisted copy stays there, and is dropped
     * when it comes.
     */
    cancelTimer: (target, timer) => Effect.suspend((): Effect.Effect<TimerCancelled> => {
      if (stopped) return Effect.interrupt
      const rec = timerRecordOf(store.load(TIMER_KEY + timer))
      if (rec === undefined || rec.cancelled !== undefined) return Effect.succeed(TIMER_NOT_PENDING)
      const c = new TimerCancel({ p: PROTOCOL, id: `tc-${Idempotency.fresh()}`, timer, ...("fn" in target ? { fn: target.fn } : { method: target.method }) })
      let ask: Effect.Effect<boolean, unknown>
      if ("fn" in target) {
        if (rec.fn !== target.fn) return Effect.succeed(TIMER_NOT_PENDING)
        ask = fnClient(`-|${timer}`).CancelTimer(c) as Effect.Effect<boolean, unknown>
      } else {
        const client = clients.get(target.actor) as ((key: string) => { readonly CancelTimer: (c: TimerCancel) => Effect.Effect<boolean, unknown> }) | undefined
        let key: string
        try { key = respelled(hosted.get(target.actor)?.impl.definition, target.key) } catch { return Effect.succeed(TIMER_NOT_PENDING) }
        if (client === undefined || rec.actor !== target.actor || rec.key !== key || rec.method !== target.method) return Effect.succeed(TIMER_NOT_PENDING)
        ask = client(key).CancelTimer(c)
      }
      return Effect.orDie(Effect.map(retrying(ask), (b) => b ? TIMER_CANCELLED : TIMER_NOT_PENDING))
    })
  }
  // (a submitted call's record saved first (`submit`), in the store every runner shares, so its `ShemCall` entity finds it
  // whenever anything comes for the call, and one that finds none knows the call has ended: ticket 16)
  // (`keyed`: the key is the one its caller gave, so the actor keeps the call in its table by (method, key), decisions
  // 714 and 780)
  const invoke = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, handle: string, key: string, done?: () => void, once = false, keyed = false) => {
    return send({ kind: "actor", actor: id.actor, key: id.key }, { t: "invoke", handle, method, argument: encode(methodOf(d, method).schemas.argument, argument), key, replyTo: { kind: "client", id: handle }, ...(keyed ? { scope: "" } : {}) }, undefined, false, done, once)
  }

  /** A call from Effect code (not a receipt's): `ready` once its `Open` is handed over; `told` once its caller is done
   *  and its `ShemCall` entity is told so (`Done`). */
  type OwnCall = { readonly handle: string; readonly owner: string; readonly ready: Deferred.Deferred<void>; handed: boolean; told: boolean; abandoned: boolean; started?: boolean; readonly by?: number }
  /** The caller of `c` is done with it ("ended": it has the end; "interrupted": it went away, and the entity tells the
   *  actor): the entity is told, and the call no longer holds this process's lease. Before its `Open` is handed over,
   *  once it is. (A provider stopping tells nothing here: `left`.) */
  const tell = (c: OwnCall, why: "ended" | "interrupted") => {
    if (c.told || stopped) return
    if (!c.handed) { c.abandoned = true; return }
    c.told = true
    unown(c.owner)
    waitingCalls.set(c.handle, why)
    ordered(`c:${c.handle}`, callClient(c.handle).Done(new Envelope({ p: PROTOCOL, id: `done:${c.handle}`, wire: JSON.stringify(why) }), { discard: true }), () => { waitingCalls.delete(c.handle) })
  }
  /**
   * Open a call from Effect code: its `Open` goes to its `ShemCall` entity, which saves the record and hands the
   * invocation to the actor (one persisted message: a process killed at any point leaves both or neither), under this
   * process's owner, whose lease the call holds once the `Open` is handed over; the caller polls only after that.
   */
  // (`keyed`: the key is the one its caller gave, so the call is one per (actor, method, key), decision 714)
  const openCall = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, key: string, keyed = false): OwnCall => {
    const handle = `c-${Idempotency.fresh()}`
    return openTo(handle, { kind: "actor", actor: id.actor, key: id.key }, () => ({ t: "invoke", handle, method, argument: encode(methodOf(d, method).schemas.argument, argument), key, replyTo: { kind: "client", id: handle }, ...(keyed ? { scope: "" } : {}) }))
  }
  /** Open a call from Effect code to `to` (an actor's invocation; a function's call one per key, `callOnce`), its
   *  wire made once the provider is known not to have stopped. */
  const openTo = (handle: string, to: Address, made: () => Wire): OwnCall => {
    const c: OwnCall = { handle, owner, ready: Deferred.makeUnsafe<void>(), handed: false, told: false, abandoned: false, by: Date.now() + testing.startBound }
    if (stopped) return c
    const wire = made()
    ordered(`c:${handle}`, callClient(handle).Open(new Envelope({ p: PROTOCOL, id: `open:${handle}`, wire: JSON.stringify({ owner: c.owner, to, invoke: wire }) }), { discard: true }), () => {
      c.handed = true
      own(c.owner)
      waitingCalls.set(handle, "left")
      if (c.abandoned) tell(c, "interrupted")
      Deferred.doneUnsafe(c.ready, Effect.void)
    })
    return c
  }
  /** Once `c`'s `Open` is handed over (interrupted if the provider stops first). */
  const opened = (c: OwnCall): Effect.Effect<void> => Effect.suspend(() => stopped && !c.handed ? Effect.interrupt
    : Effect.andThen(Deferred.await(c.ready), Effect.suspend(() => stopped ? Effect.interrupt : Effect.void)))

  type Polled = { readonly elements: ReadonlyArray<unknown>; readonly end?: Extract<Wire, { t: "end" }>; readonly lost?: true; readonly open?: true }
  /** What an external call received from the `from`-th element on: asked of its `ShemCall` entity wherever it
   *  is, and asked again if that runner goes away (until this provider stops). A record collected or marked left
   *  while its caller waits (`lost`: its process was taken as gone) ends the call interrupted. */
  // (`bounded`: once the call has started (`started`, asked at each poll, as a poll sent before may go unanswered once
  // the call has started), the mid-call bound holds, counted from `since`, the send of the first poll of these that
  // went unanswered; `callee`, for its `Unavailable`)
  const poll = (handle: string, from: number, bounded?: { readonly callee: Address | undefined; readonly started: () => boolean }, since = Date.now()): Effect.Effect<Polled> => Effect.suspend(() => {
    if (stopped) return Effect.interrupt
    const held = leaseTesting()?.holdPoll?.(handle)
    if (held !== undefined) return Effect.andThen(held, poll(handle, from, bounded, since))
    const left = bounded === undefined || !bounded.started() ? Infinity : since + testing.midCallBound - Date.now()
    if (left <= 0) return Effect.succeed(unreached(handle, from, bounded!.callee, since))
    const asked = callClient(handle).Poll({ from, ...(bounded === undefined ? {} : { open: bounded.started() }) }).pipe(
      Effect.raceFirst(Effect.andThen(realSleep(POLL_GIVE_UP), Effect.fail("no answer" as const))),
      Effect.map((json): Polled => {
        const p = JSON.parse(json) as Polled
        return p.lost ? { elements: [], end: { t: "end", handle, exit: { _tag: "Interrupt" }, toCaller: true } as Extract<Wire, { t: "end" }>, lost: true as const } : p
      }),
      Effect.catchCause(() => stopped ? Effect.interrupt : Effect.andThen(realSleep(200), poll(handle, from, bounded, since))))
    // (a poll still out at the bound ends there, not at its own give-up, up to `POLL_GIVE_UP` later)
    return bounded === undefined || left >= POLL_GIVE_UP ? asked
      : Effect.raceFirst(asked, Effect.andThen(realSleep(left), Effect.sync(() => unreached(handle, from, bounded.callee, since))))
  })
  /** A receipt's attached caller's lease, renewed every `CALLER_RENEW` for as long as it runs (it is forked in the
   *  caller's scope): a message to the record's owner, which holds the record past its deadline while the lease is
   *  live; a caller whose renewals stop for `CALLER_LEASE` (its runner gone, or stalled) is gone, ticket 32. */
  const renewingReceipt = (handle: string): Effect.Effect<void> => {
    const reader = `r-${Idempotency.fresh()}`
    const once = Effect.suspend(() => stopped || leaseTesting()?.blockRenew?.() === true ? Effect.void
      : Effect.ignore(callClient(handle).Renew({ reader }, { discard: true }) as Effect.Effect<void, unknown>))
    return Effect.forever(Effect.andThen(once, realSleep(CALLER_RENEW)))
  }
  /** A started call whose entity no poll reached within the mid-call bound (`midCallBoundOf`): interruption if its
   *  caller had elements (`from`), else `Unavailable` (`Unconfirmed`, `ran: true`, decision 596: it started, and no
   *  runner says how far it went). */
  const unreached = (handle: string, from: number, callee: Address | undefined, since: number): Polled => {
    const detail = `no runner answered the call for ${Math.round((Date.now() - since) / 1000)} s, its mid-call bound (${Math.round(testing.midCallBound / 100) / 10} s): no runner holds its shard`
    if (from > 0) return { elements: [], end: { t: "end", handle, exit: { _tag: "Interrupt" }, toCaller: true } as Extract<Wire, { t: "end" }> }
    const name = callee === undefined ? "" : callee.kind === "actor" ? callee.actor : (callee as { readonly name?: string }).name ?? ""
    return { elements: [], end: { t: "end", handle, toCaller: true, exit: unconfirmedExit(callee?.kind === "actor" || callee === undefined ? "actor" : "function", name, detail) } as unknown as Extract<Wire, { t: "end" }> }
  }
  /**
   * A poll of a call from Effect code (`own`), within its first-call bound (`START_LAG_FACTOR`): until some answer shows
   * its record opened, a poll still unanswered at the bound tries to save the call's tombstone where its `Open` makes
   * the record, if absent (`Store.swap`, as the `Open` makes it). Saved, the call never opens (an `Open` delivered
   * later finds the tombstone), and it ends `Unavailable`, not started, not run, its caller told; refused, the record is
   * there, the call started, and the poll goes on, now under the mid-call bound counted from `since` (the send of its
   * first poll, as `poll` counts it): the loss is answered when that bound passes, at once if it has, not when the poll
   * then in flight gives up, up to `POLL_GIVE_UP` later (ticket 386: a call whose start its caller had not heard, its
   * polls sent unbounded). A receipt's caller (no `own`) waits as before.
   */
  const startBound = (own: OwnCall | undefined, handle: string, callee: Address | undefined, from: number, since: number, p: Effect.Effect<Polled>): Effect.Effect<Polled> => Effect.suspend(() => {
    const swap = store.swap
    if (own === undefined || own.started || own.by === undefined || swap === undefined || callee === undefined || callee.kind !== "actor") return p
    const by = own.by
    const tomb: CallHead = { count: 0, seen: [], closed: true }
    const fenced: Effect.Effect<Polled> = Effect.andThen(realSleep(Math.max(0, by - Date.now())), Effect.flatMap(Effect.exit(Effect.suspend(() => own.started || stopped ? Effect.succeed(false) : swap(`~call/${handle}`, undefined, JSON.stringify(tomb)))), (x) => {
      if (x._tag === "Failure" || !x.value) {
        own.started = true
        return Effect.andThen(realSleep(Math.max(0, since + testing.midCallBound - Date.now())), Effect.sync(() => unreached(handle, from, callee, since)))
      }
      const waited = Math.round((Date.now() - by + testing.startBound) / 1000)
      const end = { t: "end", handle, toCaller: true, exit: notStartedExit("actor", callee.actor, `no runner opened the call in ${waited} s, its first-call bound (${Math.round(testing.startBound / 100) / 10} s): no runner holds its shard, so the actor was never asked`) } as unknown as Extract<Wire, { t: "end" }>
      return Effect.succeed({ elements: [], end })
    }))
    return Effect.raceFirst(p, fenced)
  })
  /**
   * A caller from Effect code read elements of call `h` (`read`: all it has read): saved where its actor reads it
   * (`~read/<h>`, the store every runner shares), and, if a wire of the actor waits for room for this caller
   * (`~roomwait/<h>`, marked after the wire was kept) and the caller now has room for it, the actor woken, once per
   * mark (`woke`: the last mark woken).
   * The actor looks again after marking, so a read saved before the mark is seen either way.
   */
  /** The waits for room of a caller's input last woken, by call (`wakeApplied`). */
  const appliedWoke = new Map<string, string>()
  /**
   * An actor applied elements of call `h` a caller from Effect code sent (`a`: all it has applied; none, the
   * invocation ended), saved (`~applied/<h>`): if the caller waits for room for its next (`~inwait/<h>`) and now has
   * it, it is woken (`Applied`), once per wait. Ticket 111: the caller, marking, looks again once its mark is written,
   * and the actor looks only once its count is, so either sees the other.
   */
  const wakeApplied = (h: string, a: Held | undefined, gate: Gate = base): void => {
    if (stopped) return
    const mark = store.load(`~inwait/${h}`)
    if (mark === undefined) return
    const w = JSON.parse(mark) as InWait
    if (appliedWoke.get(h) === w.token) return
    if (a !== undefined && !hasInputRoom(w.sent.n - a.n, w.sent.chars - a.chars, w.need.count, w.need.chars)) return
    appliedWoke.set(h, w.token)
    if (appliedWoke.size > 4096) appliedWoke.delete(appliedWoke.keys().next().value!)
    // (an actor waiting, its turn kept: `Room`, as for its output; a caller from Effect code: `Applied`, to its call's entity)
    if (w.actor !== undefined && w.key !== undefined) return wakeRoom(w.actor, w.key, w.token, gate)
    ordered(`i:${h}`, callClient(h).Applied(new Envelope({ p: PROTOCOL, id: `applied:${w.token}`, wire: JSON.stringify({ token: w.token }) }), { discard: true }) as Effect.Effect<void, unknown>, undefined, false, undefined, gate)
  }
  /** The waits for room of an actor's output to an actor calling it last woken, by request (`wakeRead`). */
  const readWoke = new Map<string, string>()
  /** An actor applied elements of the output of request `h` it made of another actor (`read`: all it has applied),
   *  saved (`~read/<h>`): if a wire of the callee waits for room for it (`~roomwait/<h>`) and now has it, the callee is
   *  woken (`Room`), once per wait. As `readSome` for a caller from Effect code; ticket 111. */
  const wakeRead = (h: string, read: Held, gate: Gate = base): void => {
    if (stopped) return
    const mark = store.load(`~roomwait/${h}`)
    if (mark === undefined) return
    const w = JSON.parse(mark) as { readonly actor?: string; readonly key?: string; readonly fn?: string; readonly token: string; readonly sent: Held; readonly need: { readonly count: number; readonly chars: number } }
    if (readWoke.get(h) === w.token || !hasRoom(w.sent.n - read.n, w.sent.chars - read.chars, w.need.count, w.need.chars)) return
    readWoke.set(h, w.token)
    if (readWoke.size > 4096) readWoke.delete(readWoke.keys().next().value!)
    // (a function's run waiting: its `ShemFn` entity, `FnRoom`; an actor's turn: `Room`)
    if (w.fn !== undefined) return ordered(`f:${w.fn}`, fnClient(w.fn).FnRoom(new Envelope({ p: PROTOCOL, id: `fnroom:${w.token}`, wire: "{}" }), { discard: true }) as Effect.Effect<void, unknown>, undefined, false, undefined, gate)
    if (w.actor !== undefined && w.key !== undefined) wakeRoom(w.actor, w.key, w.token, gate)
  }
  const readSome = (h: string, read: { readonly n: number; readonly chars: number }, woke: string | undefined): string | undefined => {
    if (stopped) return woke
    base.issue(store.save(`~read/${h}`, JSON.stringify(read satisfies ReadMark)))
    // (a mark still waiting to be written, by its actor's turn, wakes nothing yet: that actor looks again at what its
    // caller has read once its turn is saved, and a mark the store refuses never was, the judge's item 4)
    if (store.waiting?.(`~roomwait/${h}`) !== undefined) return woke
    const mark = store.load(`~roomwait/${h}`)
    if (mark === undefined) return woke
    const w = JSON.parse(mark) as { readonly actor: string; readonly key: string; readonly token: string; readonly sent: Held; readonly need: { readonly count: number; readonly chars: number } }
    if (w.token === woke || !hasRoom(w.sent.n - read.n, w.sent.chars - read.chars, w.need.count, w.need.chars)) return woke
    leaseTesting()?.readActed?.("room woken", `~roomwait/${h}`, mark)
    wakeRoom(w.actor, w.key, w.token)
    return w.token
  }
  /** An outside call's end (and its elements, as they arrive), from its `ShemCall` entity: an Effect, or a
   *  Channel yielding the elements if the method streams. */
  // (`own`: a call from Effect code, not a receipt's attachment: once its caller has the end, or goes away, it tells the
  // `ShemCall` entity, which collects the call's record, and hands the interruption to the actor; kept, every call left
  // its elements and end in the store for ever, ticket 10. A receipt's caller that goes away interrupts the invocation
  // itself.)
  // (`missing`: a receipt's call, which fails with it if its record is gone at its first poll, ticket 32: deleted after
  // its retention between the attach's look and the poll)
  const awaitEnd =(m: Definition<Signature>, handle: string, callee?: Address, own?: OwnCall, missing?: ReceiptNotFound, leave?: Leave): unknown => {
    let ended = false
    const goneAway = () => {
      // (an attach that left at its bound, decision 517: its invocation runs on, nothing sent)
      if (ended || stopped || leave?.leaving === true) return
      if (own) tell(own, "interrupted")
      else if (callee) send(callee, { t: "end", handle, toCaller: false })
    }
    // interrupting the caller interrupts the invocation (re-attached by receipt too, decision 249)
    const polled = (from: number) => {
      // (the mid-call bound once the call has started: a receipt's caller's call, or one whose record opened)
      const since = Date.now()
      const p = Effect.tap(startBound(own, handle, callee, from, since, poll(handle, from, { callee, started: () => own === undefined || own.started === true }, since)), (r) => Effect.sync(() => { if (r.open && own) own.started = true; if (r.end) { ended = true; if (own) tell(own, "ended") } }))
      return Effect.onInterrupt(p, () => Effect.sync(goneAway))
    }
    const exitOf = (end: Extract<Wire, { t: "end" }>) => mapExit(end.exit ?? { _tag: "Interrupt" }, m.schemas, decode) as WireExit
    const settle = (exit: WireExit) => exit._tag === "Success" ? Effect.succeed(exit.value) : exit._tag === "Failure" ? Effect.fail(exit.error) : exit._tag === "Unavailable" ? Effect.die(unavailableOf(exit)) : Effect.interrupt
    if (!streams(m)) {
      const loop = (from: number): Effect.Effect<unknown, unknown> => Effect.flatMap(polled(from), (r) =>
        r.lost && missing !== undefined ? Effect.fail(missing) : r.end ? settle(exitOf(r.end)) : loop(from + r.elements.length))
      return missing === undefined ? loop(0) : Effect.scoped(Effect.andThen(Effect.forkScoped(renewingReceipt(handle)), loop(0)))
    }
    // (a consumer that stops early, between polls, closes the channel: its scope's end interrupts the invocation,
    // as on memory, decision 248)
    return Ch.fromTransform((_upstream: Pull.Pull<unknown, unknown, unknown>, scope: Scope.Scope) => Effect.gen(function* () {
      yield* Scope.addFinalizer(scope, Effect.sync(goneAway))
      // (a receipt's caller: its lease renewed while it is attached, however fast it reads, ticket 32)
      if (missing !== undefined) yield* Effect.forkIn(renewingReceipt(handle), scope)
      let from = 0
      const buffer: Array<unknown> = []
      /** Each buffered element's characters of JSON; what this caller has read (taken from the channel). */
      const sizes: Array<number> = []
      let read = { n: 0, chars: 0 }
      /** The last wait of its actor this caller woke (`readSome`). */
      let woke: string | undefined
      let end: Extract<Wire, { t: "end" }> | undefined
      const pull: Effect.Effect<unknown, unknown> = Effect.suspend(() => {
        if (buffer.length > 0) {
          const v = buffer.shift()
          read = { n: read.n + 1, chars: read.chars + (sizes.shift() ?? 0) }
          // (a call from Effect code: what it has read bounds what its actor answers it, `shem/internal/bounds.ts`)
          if (own !== undefined) woke = readSome(handle, read, woke)
          return Effect.succeed(v)
        }
        if (end) { const exit = exitOf(end); return exit._tag === "Success" ? Cause.done(exit.value) : settle(exit) }
        return Effect.flatMap(polled(from), (r) => {
          // (a receipt's record gone, at its first poll or later (deleted past its deadline once this caller's lease
          // lapsed): ReceiptNotFound, as an attach after the deadline hears, ticket 32)
          if (r.lost && missing !== undefined) return Effect.fail(missing)
          from += r.elements.length
          for (const e of r.elements) { buffer.push(decode(m.schemas.emits, e)); sizes.push(sizeOf(e)) }
          if (r.end) end = r.end
          return pull
        })
      })
      return pull
    }))
  }
  /** A call of a method that receives, opened: what the caller pipes in goes to the actor as elements (no end of
   *  input is sent, spec §4.3); what it emits and its end come back. A call from Effect code sends them through its
   *  `ShemCall` entity (`Send`), which hands them to the actor after the invocation, in order. */
  const receiving = (m: Definition<Signature>, handle: string, actor: Address, own?: OwnCall, missing?: ReceiptNotFound, leave?: Leave) =>
    Ch.fromTransform((upstream: Pull.Pull<unknown, unknown, unknown>, scope) => Effect.gen(function* () {
      // (a call from Effect code takes its next element from its input only once its actor has room for it, ticket 111:
      // what it has sent less what the actor has applied, `~applied/<handle>`, within `HELD_INPUT_ELEMENTS` and
      // `HELD_INPUT_CHARS`; waiting, it marks so (`~inwait/<handle>`), looks again once the mark is written, and asks its
      // call's entity to be woken (`AwaitApplied`) by the actor's `Applied`)
      let sentHeld: Held = { n: 0, chars: 0 }
      const appliedOf = (): AppliedMark => { const r = store.load(`~applied/${handle}`); return r === undefined ? { n: 0, chars: 0 } : JSON.parse(r) as AppliedMark }
      const roomNow = (size: number): boolean => { const a = appliedOf(); return a.gone === true || hasInputRoom(sentHeld.n - a.n, sentHeld.chars - a.chars, 1, size) }
      const room = (size: number): Effect.Effect<void> => Effect.suspend(() => {
        if (stopped || roomNow(size)) return Effect.void
        const token = Idempotency.fresh()
        const mark = base.issue(store.save(`~inwait/${handle}`, JSON.stringify({ sent: sentHeld, need: { count: 1, chars: size }, token } satisfies InWait)))
        // (`testing.inwait`: the calls whose caller waits, with what it has sent, for checks to wait on)
        const asked = Effect.ensuring(Effect.andThen(Effect.sync(() => { testing.inwait.set(handle, sentHeld.n) }),
          Effect.catchCause(callClient(handle).AwaitApplied({ token }) as Effect.Effect<string, unknown>, () => Effect.succeed(""))),
          Effect.sync(() => { testing.inwait.delete(handle) }))
        // (`issue` gives the write back only while it is in flight)
        return Effect.andThen(Effect.ignore(mark ?? Effect.void), Effect.suspend(() => roomNow(size) ? Effect.void
          : Effect.flatMap(asked, (r) => r === "closed" ? Effect.void : room(size))))
      })
      const forward = Effect.forever(Effect.flatMap(upstream, (v) => Effect.suspend(() => {
        const element: Wire = { t: "element", handle, value: encode(m.schemas.receives, v), toCaller: false }
        const size = own ? sizeOf(element.value) : 0
        return Effect.andThen(own ? room(size) : Effect.void, Effect.suspend(() => {
          if (own) {
            ordered(`c:${handle}`, callClient(handle).Send(new Envelope({ p: PROTOCOL, id: Idempotency.fresh(), wire: JSON.stringify(element) }), { discard: true }))
            sentHeld = { n: sentHeld.n + 1, chars: sentHeld.chars + size }
          } else send(actor, element)
          // (counted as sent, for an attach that leaves: its caller sends the rest to the next, decision 517)
          if (leave !== undefined) leave.received++
          // (the next element taken from the input once this one is handed to the call's entity: the sends to it are
          // made one at a time, in order (`ordered`), and what its actor answers the caller (`Complete`) goes in the
          // same order behind them. Taken at once, an input that never waits ran up to the bound, 10 000 elements,
          // ahead of their sends, and the answers waited behind them all, over a minute; the event loop stopped by
          // each commit had kept it to a few, until ticket 443 made the commits off the loop, `test/turn-one-commit.ts`)
          const handed = own ? tails.get(`c:${handle}`) : undefined
          return handed === undefined ? Effect.void : Effect.asVoid(Fiber.await(handed))
        }))
      })))
      yield* Effect.forkIn(Effect.ignore(forward), scope)
      return yield* Ch.toTransform(awaitEnd(m, handle, actor, own, missing, leave) as Channel.Channel<unknown, unknown, unknown>)(Effect.never, scope)
    }))
  /** A call from Effect code: an Effect, or a Channel if the method streams. (Interrupted before its `Open` is handed
   *  over, it is let go once it is: `tell`.) */
  const call = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown): unknown => {
    const m = methodOf(d, method)
    const actor: Address = { kind: "actor", actor: id.actor, key: id.key }
    const start = Effect.flatMap(callKey, ({ key, keyed }) => Effect.suspend(() => {
      const c = openCall(d, id, method, argument, key ?? Idempotency.fresh(), keyed)
      return Effect.as(Effect.onInterrupt(opened(c), () => Effect.sync(() => tell(c, "interrupted"))), c)
    }))
    if (m.schemas.receives.ast._tag !== "Never") {
      // a method that receives: what the caller pipes in goes to the actor as elements
      // (no end of input is sent, spec §4.3); what it emits and its end come back
      return Ch.unwrap(Effect.map(start, (c) => receiving(m, c.handle, actor, c)))
    }
    return m.schemas.emits.ast._tag === "Never"
      ? Effect.flatMap(start, (c) => Effect.onInterrupt(awaitEnd(m, c.handle, actor, c) as Effect.Effect<unknown, unknown>, () => Effect.sync(() => tell(c, "interrupted"))))
      : Ch.unwrap(Effect.map(start, (c) => awaitEnd(m, c.handle, actor, c)) as Effect.Effect<never>)
  }
  // (the calls from Effect code still waiting when it stops: their invocations go on, and their ends will come to records
  // nobody will read, so each `ShemCall` entity is told its caller left, and collects the record once the end comes)
  // (and those whose caller is done, its `Done` not yet handed over: the stop cuts it off, so it goes again here, under
  // the same id; kept out, the record was never collected, one key per call, ticket 29)
  // (both only hasten it: a process killed, or a stop that takes longer, tells nothing, and each record's `Open` finds
  // the process gone once its lease, removed here, has stayed absent for `LEASE_TTL`, and fences its call: `fence`)
  const left = Effect.suspend(() => Effect.ignore(Effect.timeout(Effect.forEach([...waitingCalls], ([handle, why]) => Effect.ignore(
    callClient(handle).Done(new Envelope({ p: PROTOCOL, id: `done:${handle}`, wire: JSON.stringify(why) }), { discard: true })), { concurrency: 16, discard: true }), "2 seconds")))
  // (under the runner's close deadline, ticket 176: what the close cannot write by then is given up and said, and the
  // close ends)
  const release = Effect.suspend(() => {
    leaseTesting()?.closeStep?.("leases begin")
    startClose(closeCell, "provider")
    const ms = closeCell?.ms ?? 0, at = closeCell?.at
    const removals: Array<readonly [string, Effect.Effect<void, unknown>]> = []
    const left: Array<string> = []
    for (const [o, l] of leases) if (!l.lost && store.remove) {
      const key = leaseKey(o)
      try { const w = base.issue(store.remove(key)); if (w !== undefined) removals.push([key, w]) } catch { left.push(key) }
    }
    leases.clear()
    const removed = Effect.forEach(removals, ([key, w]) => Effect.catchCause(w, () => Effect.sync(() => { left.push(key) })), { discard: true })
    // (the other writes of the provider's own still waiting: waited for until the same deadline, then left)
    const rest = at === undefined ? Effect.as(base.settled, true) : Effect.raceFirst(Effect.as(base.settled, true), Effect.as(realSleep(Math.max(0, at - performance.now()) + BUSY_PAUSE), false))
    return Effect.flatMap(Effect.andThen(Effect.andThen(removed, Effect.sync(() => { leaseTesting()?.closeStep?.("leases removed") })), rest), (all) => Effect.sync(() => {
      leaseTesting()?.closeStep?.(`leases end (${all ? "all written" : "some left"})`)
      if (left.length === 0 && all) return
      const said = `Shem's Cluster runner closed without writing ${left.length > 0 ? `the removal of its leases ${left.join(", ")}` : ""}${left.length > 0 && !all ? " and " : ""}${all ? "" : "some of its own writes still waiting"}: the store's file stayed busy for the close's bound, ${ms} ms (ticket 176); what it left is found gone and collected as a dead runner's is`
      console.error(said)
      leaseTesting()?.closeLeft?.(said)
    }))
  })
  yield* Effect.addFinalizer(() => Effect.andThen(Effect.andThen(Effect.andThen(Effect.sync(() => { leaseTesting()?.closeStep?.("provider begin"); startClose(closeCell, "provider") }), left), release), Effect.suspend(() => { stopped = true; triggeredWith.clear(); for (const t of refusedCalls.values()) if (t !== "told") clearTimeout(t); refusedCalls.clear(); return Effect.andThen(reportingUntil(Fiber.interruptAll([...fibers, watching, sweeping, renewing]), () => [...fnRunsGoing.values()], "the provider's stop"), Effect.sync(() => { leaseTesting()?.closeStep?.("provider fibers interrupted") })) })))
  // (what it keeps in memory, for the bookkeeping property, pass 109: not API)
  Object.defineProperty(provider, Symbol.for("shem/internal/system"), { value: { tails, fibers, createdHere, timerFibers, waitingCalls, testing }, enumerable: false })
  return provider
})) as never

// ---------------------------------------------------------------- runners

/** Where every runner of one cluster keeps its state: one SQLite file. */
export interface RunnerOptions {
  /** The SQLite file all runners share: the cluster's messages, runners and shard locks, and Shem's store. */
  readonly sqlite: string
  /** This runner's address, as the other runners reach it (`host` defaults to `localhost`). */
  readonly runner: { readonly host?: string; readonly port: number; readonly listenHost?: string }
  /** Effect Cluster's sharding configuration, over these defaults (they find a runner gone within seconds);
   *  its addresses are `runner`'s, so it takes no `runnerAddress` or `runnerListenAddress` (decision 276). */
  readonly sharding?: ShardingSettings
  /** How long the message storage keeps a message once it has been processed (default one hour): long past any
   *  redelivery, so a message sent again is still dropped by its id; checked a few times per `retention`, at most once a
   *  minute. */
  readonly retention?: Duration.Input
  /** How long a started call from Effect code waits to reach its runner again once a poll of it goes unanswered,
   *  before its caller hears interruption (it had elements) or `Unavailable` (`Unconfirmed`, `ran: true`): by default
   *  `midCallBoundOf(sharding)`, derived from how long a shard lawfully waits for a new owner (47 s under
   *  `shardingDefaults`). A duration greater than zero and at most 15 minutes (`END_KEPT`, how long an end is kept for
   *  a caller away), as on Cloudflare. */
  readonly midCallBound?: Duration.Input
}
/** Effect Cluster's sharding settings but the runner's addresses, which `runner` gives (refused even
 *  from a variable, decision 277). */
export type ShardingSettings = Partial<Omit<ShardingConfig.ShardingConfig["Service"], "runnerAddress" | "runnerListenAddress">>
  & { readonly runnerAddress?: never; readonly runnerListenAddress?: never }
/** How long a statement waits for another process's write lock (SQLite's `busy_timeout`). */
const BUSY_TIMEOUT = 5000
/**
 * Sharding settings that notice a runner gone in about fifteen seconds (the cluster's defaults take a minute): shard
 * locks refreshed each second and expiring after fifteen, runners checked every two seconds, due messages polled twice
 * a second.
 *
 * A live runner keeps its shards while some refresh of its locks succeeds within the lease less `LEASE_MARGIN`, 12 s:
 * a refresh is answered within half a second from what the last successful one confirmed (`leased`), and its
 * statements wait for another process's write lock without blocking the event loop (`connectionOf`). Without those,
 * Effect Cluster gave each refresh the refresh interval to finish and dropped every shard when one overran: with eight
 * three-runner tests beside 24 busy loops and 8 disk hogs, refreshes took 0.9 s at the median, 7.2 s at the 90th
 * percentile and 9.9 s at most (two statements each waiting the 5 s `BUSY_TIMEOUT`), so runners at a 1 s interval,
 * and at 5 s, dropped their shards over and over. A runner that cannot refresh for 12 s fails over (spuriously, if it
 * was only slow), and one stalled past the lease (a paused process) loses its shards; either way it is fenced
 * (`Fenced`): the lease bounds how soon a runner gone is noticed, never what a stale one may write.
 */
export const shardingDefaults: ShardingSettings = {
  shardLockRefreshInterval: "1 second",
  // (Shem's one default lease, `DEFAULT_LEASE` in core: memory and SQLite take it too where a bound is a lease)
  shardLockExpiration: DEFAULT_LEASE,
  refreshAssignmentsInterval: "1 second",
  runnerHealthCheckInterval: "2 seconds",
  entityMessagePollInterval: "500 millis",
  entityTerminationTimeout: "5 seconds"
}

/**
 * A SQLite file open in this process: its one connection, which the file's SQL client (Sharding's, shared by every
 * runner of this process on the file), Shem's `Store` and the collector all use. `node:sqlite` waits for a busy
 * database synchronously, blocking the event loop, and an Effect SQL transaction (`BEGIN IMMEDIATE`) holds the write
 * lock across fiber yields: a second connection in this process that wrote while such a transaction was suspended
 * stopped the thread, the transaction holding the lock among it, until its busy timeout, then failed "database is
 * locked" (adversarial66's ADV66-2 timed out so; test/sqlite-one-writer.ts). On one connection there is no second writer in the process: a
 * `Store` write made while the SQL client's transaction is open is made in it, and made again if it rolls back
 * (`joined`). The busy timeout still waits for other processes.
 */
interface OpenFile {
  readonly key: string
  /** The file's writing connection, in a worker (`Conn`). */
  readonly db: Conn
  /** The store's reads' connection, on the loop (none in memory: `db` is on the loop, `localConn`). */
  readonly reads: import("node:sqlite").DatabaseSync | undefined
  users: number
  client: SqlClient.SqlClient | undefined
  /** The clients of runners' close cells (`clientOf`), and what they share with `client`: the connection's lock, and
   *  the connection made as a client of a cell uses it. */
  readonly cellClients: WeakMap<CloseCell, SqlClient.SqlClient>
  shared: { readonly lock: ConnectionLock; readonly connectionFor: ReturnType<typeof connectionOf> } | undefined
  /** The `Store`'s writes made while the SQL client's transaction was open, in order, by level: the transaction's own,
   *  then each savepoint open in it (a member of a group commit is one, `connectionOf`). A level rolled back is made
   *  again; one released joins the level under it; all are done with once the transaction commits. */
  joined: Array<Array<StoreWrite>>
  /** The `Store`'s writes not yet made, in order: the first is being tried (another process holds the write lock), the
   *  rest wait behind it (`pump`). */
  readonly writes: Array<StoreWrite>
  /** What the writes not yet made will leave in each entry they write (undefined: removed), so the store reads its
   *  own writes (`load`, `ids`, `loadClients`). */
  readonly overlay: Map<string, { readonly write: StoreWrite; readonly value: string | undefined }>
  /** The next try of the first write, while the file is busy. */
  retry: ReturnType<typeof setTimeout> | undefined
  /** Writes being issued together (`TOGETHER`): made once none is (`pump`). */
  held: number
  /** A batch of the store's writes being committed, off the loop (`batch`): the writes after it wait for it. */
  committing: boolean
  /** The writes waiting for a commit of this process, not the store's, to land (`pump`): pumped once it has. */
  idling: boolean
  /** Writes issued with `SOON` being issued (`soon`'s body runs): each is marked so (`StoreWrite.soon`). */
  soonIssuing: number
  /** Only `SOON` writes wait, left for the transaction of the work queued on the connection (`parkable`): pumped as
   *  the next transaction opens on it (`joinedOf`), or once the connection has nothing queued (`connectionLock`). */
  parked: boolean
  /** The file's write lock taken in turn with other processes (`Turn`). */
  readonly turn: Turn
  /** The SQL client's transaction a fiber is in (Effect SQL's `TransactionConnection`, this file's): a `Store` write
   *  made inside it is its own (`StoreWrite.own`). */
  readonly transaction: ReturnType<typeof SqlClient.TransactionConnection>
}
// (the files' clients' transaction ids: below Effect SQL's own, which count up from 0)
let transactionIds = 0
/**
 * A write of the `Store`: `make` makes it (one statement, so it is atomic; a fenced write's compare-and-set on its
 * token is that statement), throwing if it is refused; `entry` names the entry it writes and `value` what it leaves
 * there; `done` once it is made, or refused.
 */
interface StoreWrite {
  readonly entry: string
  readonly value: string | undefined
  readonly make: () => void
  readonly done?: (ok: boolean, error?: unknown) => void
  /** Who else waits to hear how it ended (a reader of what it writes, `Store.waiting`), told once it is answered. */
  readonly waiters?: Array<(ok: boolean, error?: unknown) => void>
  /** Whether it has been answered (made, or refused). */
  answered?: boolean
  /** Made by a fiber inside the SQL client's transaction: made in it, and answered once made (the fiber, which goes on
   *  with its transaction, waits for it). Any other write made while a transaction is open on the connection is made in
   *  it too, but answered only once it commits: answered at once, an actor's reply or element could leave before the
   *  write was durable, and a runner killed before the commit lost it (decisions 426 to 448; `test/store-busy.ts` SB-7). A group commit, `connectionOf`, holds a
   *  transaction open up to `GROUP_SPAN`. */
  readonly own?: boolean
  /** Why the write can no longer be made, if it cannot (a fenced write once its runner's lease of the shard has
   *  lapsed here): asked of every waiting write while the file is busy, so a write never waits longer than it could
   *  land. */
  readonly lapsed?: () => unknown
  /** A swap (`Store.swap`): what it leaves is known only once it is made, so it is never the overlay's (a read meanwhile
   *  answers the entry as it is before it: a read that saw a swap's value before its comparison had chosen it saw a
   *  value the store may never hold). */
  readonly conditional?: true
  /** Issued to be made with the next write (`SOON`): left, when only such writes wait, for the transaction of the work
   *  queued on the connection (`parkable`). */
  readonly soon?: true
}
/** The overlay's entry for the client records (`saveClients`): no actor id, which never holds a NUL. */
const CLIENTS_ENTRY = "\u0000clients"
/** The overlay's entry for the store's tables while they wait to be made (`sqliteStore`): no actor's id. */
const SCHEMA_ENTRY = "\u0000schema"

const openFiles = new Map<string, OpenFile>()
/** The pause between a waiting write's tries, while another process holds the file's write lock (ms). */
const BUSY_PAUSE = 2
/** How long a process that has just let the file's write lock go leaves it to a process waiting for it (ms). */
const TURN_HOLD = 50
/** The file beside the database where processes waiting for its write lock say so (`Turn`). */
export const TURN_SUFFIX = "-shem-turn"
/**
 * The file's write lock, taken in turn with other processes. SQLite gives the lock to whichever process asks first once
 * it is free, and a process that has just let it go asks first for its next write: its queued writes run back to
 * back, while a process waiting in its pauses finds the lock held at each try. In ticket 27 under load, a write that
 * waited over 1 s for the lock (5.9 s on average) saw 12 others take it meanwhile, from 2 processes, two in three of
 * them taken at their first try within 5 ms of the same process letting it go; a store write waited 20 s, and the
 * calls' first elements, behind eight commits in series, missed their gates (`test/lock-turn.ts`).
 *
 * So a process waiting for the lock says so in a file beside the database (`TURN_SUFFIX`: the time it last tried, or
 * 0 once it took the lock), tries again every `BUSY_PAUSE` ms, not after a pause growing to 50 ms that missed the
 * gaps; and a process that let the lock go less than `TURN_HOLD` ms ago, finding another waiting, leaves the lock to it
 * until it takes it, or `TURN_HOLD` passes, before its next write's first try. With no other process waiting, a write
 * is tried at once, as before.
 */
interface Turn {
  /** This process let the lock go (a commit, or a write outside a transaction). */
  readonly released: () => void
  /** A try met SQLITE_BUSY: this process waits. */
  readonly waiting: () => void
  /** A try took the lock: no longer waiting. */
  readonly took: () => void
  /** Whether this process should leave the lock to another, waiting for it, before its next first try. */
  readonly yields: () => boolean
  readonly close: () => void
}
const turnOf = (path: string): Turn => {
  const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs")
  // (a database in memory, or a temporary one, is no other process's: no turn to take)
  const shared = path !== "" && path !== ":memory:" && !path.startsWith("file::memory:")
  let fd: number | undefined
  try { if (shared) { fd = fs.openSync(`${path}${TURN_SUFFIX}`, "a+"); if (fs.fstatSync(fd).size === 0) fs.writeSync(fd, "0".padEnd(16), 0) } } catch { fd = undefined }
  // (positioned writes and reads of 16 bytes at the file's start: no open, no truncation, page cache only; the file
  // opened in append mode, writes go to its end on some systems, so it is reopened for positioned writes)
  let wfd: number | undefined
  try { if (fd !== undefined) wfd = fs.openSync(`${path}${TURN_SUFFIX}`, "r+") } catch { wfd = undefined }
  let released = -Infinity, waitingSince: number | undefined, said = 0
  const say = (v: string) => { if (wfd === undefined) return; try { fs.writeSync(wfd, v.padEnd(16), 0) } catch { /* (unsaid: the others go first, as before) */ } }
  const buf = Buffer.alloc(16)
  return {
    released: () => { released = performance.now() },
    waiting: () => {
      const now = Date.now()
      waitingSince ??= now
      if (now - said >= 5) { said = now; say(String(now)) }
    },
    took: () => { if (waitingSince !== undefined) { waitingSince = undefined; said = 0; say("0") } },
    yields: () => {
      if (performance.now() - released >= TURN_HOLD || wfd === undefined || waitingSince !== undefined) return false
      try { fs.readSync(wfd, buf, 0, 16, 0) } catch { return false }
      const at = Number(buf.toString("latin1").trim())
      return at > 0 && Date.now() - at < 4 * TURN_HOLD
    },
    close: () => { for (const d of [fd, wfd]) if (d !== undefined) try { fs.closeSync(d) } catch { /* (closed) */ } }
  }
}
/** SQLite's SQLITE_BUSY (another process holds the write lock), as `node:sqlite` throws it. */
const isBusy = (e: unknown): boolean => ((((e as { errcode?: number }).errcode ?? 0) & 0xff) === 5)
/** A prepared statement of the file's writing connection (`Conn`), as `node:sqlite`'s `StatementSync` answers. */
interface ConnStatement {
  readonly run: (...args: Array<unknown>) => { readonly changes: number | bigint; readonly lastInsertRowid: number | bigint }
  readonly all: (...args: Array<unknown>) => Array<any>
  readonly get: (...args: Array<unknown>) => any
  readonly columns: () => Array<{ readonly name: string }>
  readonly setReadBigInts: (on: boolean) => void
  readonly setReturnArrays: (on: boolean) => void
}
/**
 * A SQLite file's writing connection in this process, owned by a worker thread (`sqlite-worker.ts`, ticket 443), with
 * `node:sqlite`'s synchronous API: a statement, a `BEGIN`, a read is a synchronous call, answered while the event loop
 * waits (`Atomics.wait`), which makes no IO to speak of in WAL mode. A commit writes the WAL and flushes it
 * (`synchronous = full`, `fullfsync`, decision 479): it is `later`, answered on the loop, which runs meanwhile. Made
 * on the loop, a commit stopped it while the disk was busy with other processes' flushes: in ticket 443 a test's loop
 * stopped 3.2 to 6.2 s on 1.2 s of CPU, and its runner's HTTP port gave nothing for over 3 s. While a `later` op is
 * unanswered every synchronous call fails at once as a busy file (SQLITE_BUSY: the callers wait and try again, as
 * for another process's lock), so the next message on the port is always the answer a synchronous call waits for.
 */
interface Conn {
  readonly exec: (sql: string) => void
  readonly prepare: (sql: string) => ConnStatement
  readonly isTransaction: boolean
  readonly isOpen: boolean
  /** A script made off the loop (a `COMMIT`): completes once it is made, or fails as `node:sqlite` failed it.
   *  `failed`, if given, is called as its failure is answered, before the connection is idle to other work: a failed
   *  commit's rollback is made there, as a call made first would be made inside the transaction the failure left open
   *  (the promise's handlers run after other work waiting for the connection may have run, ticket 554). */
  readonly later: (sql: string, failed?: () => void) => Promise<void>
  /** Whether a `later` script is unanswered. */
  readonly busy: () => boolean
  /** Completes once no `later` script is unanswered. */
  readonly idle: () => Promise<void>
  readonly close: () => Promise<void>
  /** Tests only: the next `COMMIT` made after this call waits `ms` in the worker first, as one waits for a busy disk
   *  (asked in order with the `later` scripts, so a commit in flight does not refuse it). */
  readonly holdCommit: (ms: number) => void
  /** Tests only: a synchronous call the worker answers after `ms` (ticket 474). */
  readonly stall: (ms: number) => void
  /** The connection discarded, for `why` (a `ROLLBACK` that failed, ticket 488): whatever it holds is dropped, never
   *  committed, and it is not used again; a file's connection (`renewable`) opens a fresh one in its place. */
  readonly discard: (why: Error) => Promise<void>
  /** Calls `f` once the connection is gone (its worker exited, or did not answer a call in time, ticket 474), after
   *  the call that found it so has returned; at once if it is gone already. Never, for a database in memory. */
  readonly onGone: (f: (why: Error) => void) => void
}
/** A call on a file's writing connection, as the test hook `statement` hears it: an `exec` script, or a prepared
 *  statement's `run`, `all` or `get` with its parameters; `tx`, whether a transaction was open before it. */
export interface SqlCall { readonly kind: "exec" | "run" | "all" | "get"; readonly sql: string; readonly params: ReadonlyArray<unknown>; readonly tx: boolean }
/** How long a synchronous call waits for the worker's answer (ms): past it, the worker is taken as gone. */
const CONN_WAIT = 60_000
const sqliteError = (e: { readonly message: string; readonly errcode?: number; readonly code?: string; readonly errstr?: string }): Error =>
  Object.assign(new Error(e.message), { ...(e.errcode !== undefined ? { errcode: e.errcode } : {}), ...(e.code !== undefined ? { code: e.code } : {}), ...(e.errstr !== undefined ? { errstr: e.errstr } : {}) })
/** The busy file a synchronous call meets while a commit is made (`Conn`). */
const inFlight = (): Error => Object.assign(new Error("database is locked (this process's commit is being made)"), { errcode: 5, code: "ERR_SQLITE_ERROR", errstr: "database is locked" })
/** A connection in the worker: answers once the worker has opened the file (`busy` its busy timeout). */
const workerConn = (path: string, busy: number): Promise<Conn> => {
  const { Worker, MessageChannel, receiveMessageOnPort } = process.getBuiltinModule("node:worker_threads") as typeof import("node:worker_threads")
  const flag = new Int32Array(new SharedArrayBuffer(4))
  const { port1, port2 } = new MessageChannel()
  // (no flags of the process's own: one run with `--input-type` and `-e`, as a test's other process is, fails a
  // worker started with them; the worker needs none. Started from its source, not from a file beside this one: a
  // bundled application has no such file, and the worker could not start there, ticket 464; the test hook
  // `workerSource` stands in for it, `workerSourceForTesting`)
  // (`__name`: a bundler that keeps function names, as esbuild's `keepNames` does, wraps them inside the function in a
  // helper of its own, `__name(f, "name")`, defined outside it: here it only names, so the identity stands in)
  const source = `var __name = (f) => f; (${String(sqliteWorker)})()`
  const worker = new Worker(leaseTesting()?.workerSource?.(source) ?? source, { eval: true, workerData: { port: port2, flag }, transferList: [port2], execArgv: [] })
  // (referenced until it has opened the file, so that its death before then is heard: unreferenced from the start, a
  // worker that died as it loaded closed its port, and the loop could drain before its exit was told, the store's open
  // never settling, ticket 464, 9 runs of 30 exiting 13 on an unsettled await)
  let ready = false
  let tx = false, open = true, ids = 0
  // (the `later` ops unanswered, in order: the port is referenced while any is, so the process waits for its commit)
  const pending: Array<{ readonly resolve: (a: Answer) => void }> = []
  // (told once none is unanswered: `idle`)
  let idlers: Array<() => void> = []
  type Answer = import("./sqlite-worker.js").Answer
  port1.on("message", (a: Answer) => {
    const p = pending.shift()
    if (pending.length === 0) port1.unref()
    tx = a.tx
    p?.resolve(a)
    if (pending.length === 0 && idlers.length > 0) { const now = idlers; idlers = []; for (const i of now) i() }
  })
  port1.unref()
  let gone: Error | undefined
  // (before it is ready, its error or exit fails the open, naming it: a worker that cannot start fails at once)
  worker.on("error", (e) => { gone = new Error(`the SQLite worker of ${path} ${ready ? "failed" : "failed to start"}: ${e.message}`, { cause: e }) })
  // (who hears the connection gone, `onGone`, and whether it is)
  const goneHeard: Array<(why: Error) => void> = []
  let dropped = false
  // (the connection gone, for `why`: every pending operation ends failed with it, and the worker is stopped)
  const drop = (why: Error): void => {
    gone ??= why
    open = false
    for (const p of pending.splice(0)) p.resolve({ ok: false, error: { message: gone.message }, tx: false })
    for (const i of idlers.splice(0)) i()
    port1.close()
    void worker.terminate()
    dropped = true
    const heard = goneHeard.splice(0)
    if (heard.length > 0) setImmediate(() => { for (const h of heard) h(gone!) })
  }
  worker.on("exit", (code) => { drop(new Error(`the SQLite worker of ${path} ${ready ? "exited" : "exited before it was ready"} (code ${code})`)) })
  // (each prepared statement's text, for the test hook)
  const sqls = new Map<number, string>()
  const tell = (op: import("./sqlite-worker.js").Op): void | (() => void) => {
    const hook = leaseTesting()?.statement
    if (hook === undefined) return
    if (op.t === "exec") return hook({ kind: "exec", sql: op.sql, params: [], tx })
    if (op.t === "run" || op.t === "all" || op.t === "get") return hook({ kind: op.t, sql: sqls.get(op.id) ?? "", params: op.args, tx })
  }
  const sync = (op: import("./sqlite-worker.js").Op): any => {
    if (gone !== undefined) throw gone
    if (pending.length > 0) throw inFlight()
    const after = tell(op)
    Atomics.store(flag, 0, 0)
    port1.postMessage({ op, sync: true })
    const wait = leaseTesting()?.connWait ?? CONN_WAIT
    if (Atomics.wait(flag, 0, 0, wait) === "timed-out") {
      // (the connection gone: every later call fails at once, naming it, and its pending operations end failed. Kept,
      // each later call waited its own `CONN_WAIT` again, and the late answer could be read as the next call's,
      // ticket 474)
      drop(new Error(`the SQLite worker of ${path} did not answer a call in ${wait} ms: its connection is gone`))
      throw gone
    }
    const got = receiveMessageOnPort(port1)
    if (got === undefined) throw new Error(`the SQLite worker of ${path} answered nothing`)
    const a = got.message as Answer
    tx = a.tx
    if (!a.ok) throw sqliteError(a.error)
    after?.()
    return a.value
  }
  const async = (op: import("./sqlite-worker.js").Op, failed?: () => void): Promise<Answer> => new Promise((resolve, reject) => {
    if (gone !== undefined) return resolve({ ok: false, error: { message: gone.message }, tx: false })
    let after: void | (() => void)
    // (the test hook's throw, a call failed as it is asked: sent with the failure, which the worker answers in its turn
    // without making the call, so that it is in flight until then, as a real failure is; rejected here, before it was
    // in flight, other calls were made before its failure was heard, ticket 554)
    let fail: { readonly message: string; readonly errcode?: number; readonly code?: string; readonly errstr?: string } | undefined
    try { after = tell(op) } catch (e) {
      const x = e as { message?: string; errcode?: number; code?: string; errstr?: string }
      fail = { message: String(x?.message ?? e), ...(x?.errcode !== undefined ? { errcode: x.errcode } : {}), ...(x?.code !== undefined ? { code: x.code } : {}), ...(x?.errstr !== undefined ? { errstr: x.errstr } : {}) }
    }
    pending.push({ resolve: (a) => { if (!a.ok) failed?.(); resolve(a); if (a.ok) after?.() } })
    port1.ref()
    port1.postMessage(fail === undefined ? { op, sync: false } : { op, sync: false, fail })
  })
  const conn: Conn = {
    exec: (sql) => { sync({ t: "exec", sql }) },
    prepare: (sql) => {
      const id = ++ids
      sync({ t: "prepare", id, sql })
      sqls.set(id, sql)
      let bigints = false, arrays = false
      return {
        run: (...args) => sync({ t: "run", id, args, bigints, arrays }),
        all: (...args) => sync({ t: "all", id, args, bigints, arrays }),
        get: (...args) => sync({ t: "get", id, args, bigints, arrays }),
        columns: () => sync({ t: "columns", id }),
        setReadBigInts: (on) => { bigints = on },
        setReturnArrays: (on) => { arrays = on }
      }
    },
    get isTransaction() { return tx },
    get isOpen() { return open },
    later: (sql, failed) => async({ t: "exec", sql }, failed).then((a) => { if (!a.ok) throw sqliteError(a.error) }),
    busy: () => pending.length > 0,
    idle: () => pending.length === 0 ? Promise.resolve() : new Promise<void>((r) => { idlers.push(r) }),
    close: () => { if (!open) return Promise.resolve(); open = false; return async({ t: "close" }).then(() => { port1.close() }) },
    holdCommit: (ms) => { void async({ t: "hold", ms }) },
    stall: (ms) => { sync({ t: "stall", ms }) },
    discard: (why) => { drop(why); return worker.terminate().then(() => undefined) },
    onGone: (f) => { if (dropped) setImmediate(() => f(gone!)); else goneHeard.push(f) }
  }
  const init = leaseTesting()?.connectionStart
  return async({ t: "open", path, busy, ...(init !== undefined ? { init } : {}) }).then((a) => {
    if (!a.ok) { void conn.close(); worker.unref(); throw sqliteError(a.error) }
    ready = true
    worker.unref()
    return conn
  })
}
/** A connection on the loop, for a database in memory (no file, so no IO: `later` is made at once). A commit held
 *  (`holdCommit`, tests only) waits on the loop, as a commit on a busy disk did here before ticket 443. */
const localConn = (path: string, busy: number): Conn => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const db = new DatabaseSync(path)
  db.exec(`pragma busy_timeout = ${busy}`)
  let hold = 0
  const tell = (kind: SqlCall["kind"], sql: string, params: ReadonlyArray<unknown>) => leaseTesting()?.statement?.({ kind, sql, params, tx: db.isTransaction })
  const held = (sql: string) => { if (hold > 0 && /^\s*commit\b/i.test(sql)) { const ms = hold; hold = 0; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } }
  return {
    exec: (sql) => { const after = tell("exec", sql, []); held(sql); db.exec(sql); after?.() },
    prepare: (sql) => {
      const st = db.prepare(sql)
      return {
        run: (...a) => { const after = tell("run", sql, a); const r = st.run(...(a as Array<import("node:sqlite").SQLInputValue>)); after?.(); return r },
        all: (...a) => { const after = tell("all", sql, a); const r = st.all(...(a as Array<import("node:sqlite").SQLInputValue>)); after?.(); return r },
        get: (...a) => { const after = tell("get", sql, a); const r = st.get(...(a as Array<import("node:sqlite").SQLInputValue>)); after?.(); return r },
        columns: () => st.columns(),
        setReadBigInts: (on) => { st.setReadBigInts(on) },
        setReturnArrays: (on) => { st.setReturnArrays(on) }
      }
    },
    get isTransaction() { return db.isTransaction },
    get isOpen() { return db.isOpen },
    later: (sql, failed) => { try { const after = tell("exec", sql, []); held(sql); db.exec(sql); after?.(); return Promise.resolve() } catch (e) { failed?.(); return Promise.reject(e) } },
    busy: () => false,
    idle: () => Promise.resolve(),
    close: () => { if (db.isOpen) db.close(); return Promise.resolve() },
    holdCommit: (ms) => { hold = ms },
    stall: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) },
    discard: () => { if (db.isOpen) db.close(); return Promise.resolve() },
    onGone: () => {}
  }
}
/** Whether a path names a database in memory (no file, no other process). */
const inMemory = (path: string): boolean => path === "" || path === ":memory:" || path.startsWith("file::memory:")
/**
 * Puts a file in WAL mode. On a file not yet in WAL mode, `journal_mode = wal` takes a read transaction, then upgrades
 * it to a write to change the file's header; SQLite does not wait out `busy_timeout` for that upgrade (waiting could
 * deadlock), so while another process holds the file's write lock (another runner opening the same new file, switching
 * it to WAL) it fails at once with SQLITE_BUSY. It is made again, for as long as `busy_timeout`, until the switch is
 * made or found made by the other (then it is a read, which waits as any read does). (Runners started at once on a new
 * file failed so, "database is locked", at their start: Cluster's e2e.mjs.) Made off the loop (`later`): it writes the
 * file's header.
 */
const toWal = async (db: Conn): Promise<void> => {
  const until = Date.now() + BUSY_TIMEOUT
  for (;;) {
    try { await db.later("pragma journal_mode = wal"); return } catch (e) {
      if (!isBusy(e) || Date.now() >= until) throw e
      await new Promise((r) => setTimeout(r, 10))
    }
  }
}
/** The pragmas of a file's writing connection, set as it is opened, and on each connection opened in its place. */
const filePragmas = (db: Conn): void => {
  // (a commit is on stable storage before it is answered: `synchronous = FULL`, SQLite's default, set here so that no
  // build default or preload changes it, decision 464; and `fullfsync`, off by default, so that on macOS each sync is
  // `F_FULLFSYNC`, which flushes the drive's cache too, where plain fsync does not; elsewhere fsync already does and
  // the pragma has no effect. Decision 479. `test/synchronous.ts`)
  db.exec("pragma synchronous = full")
  db.exec("pragma fullfsync = 1")
  // (a transaction's pages kept in memory until its commit, which is made off the loop: spilled, a statement larger
  // than the cache wrote them to the WAL during the statement, a synchronous call the loop waits for, and a 40 MB
  // actor save kept it waiting 60 s on a busy disk. Its cost: a transaction's memory grows with its write, about the
  // size of the state it saves, already held in memory. Ticket 473, decision 1071, `test/no-spill.ts`)
  db.exec("pragma cache_spill = off")
}
/**
 * A file's writing connection, `first`, renewed when discarded (ticket 488): a `ROLLBACK` that failed leaves a
 * connection in no known state (its transaction open, or half undone), and made on it, a later statement was answered
 * as made inside a transaction never committed, a later `BEGIN` refused as nested. Discarded, its worker is stopped,
 * which closes it, rolling back whatever it held, and a fresh connection is opened on the file in its place. Meanwhile
 * the connection is busy, as while a commit of this process is made: a synchronous call fails at once as a busy file
 * (its callers wait and try again), `idle` waits for the fresh one. A statement prepared on the discarded one is
 * prepared again on the fresh one as it is next made.
 */
const renewable = (first: Conn, path: string): Conn => {
  let cur = first
  let renewing: Promise<void> | undefined
  let closed = false
  // (who hears the connection gone, and why it is: a connection discarded, then renewed, is not gone, ticket 478's
  // `onGone`; the one in use that goes is)
  const goneHeard: Array<(why: Error) => void> = []
  let goneWhy: Error | undefined
  const discarded = new WeakSet<Conn>()
  const listen = (c: Conn): void => c.onGone((why) => {
    if (discarded.has(c) || c !== cur || goneWhy !== undefined) return
    goneWhy = why
    for (const h of goneHeard.splice(0)) h(why)
  })
  listen(first)
  const now = (): Conn => { if (renewing !== undefined) throw inFlight(); return cur }
  const conn: Conn = {
    exec: (sql) => now().exec(sql),
    prepare: (sql) => {
      let on = now(), st = on.prepare(sql), bigints = false, arrays = false
      const live = (): ConnStatement => {
        const c = now()
        if (c !== on) { st = c.prepare(sql); on = c; st.setReadBigInts(bigints); st.setReturnArrays(arrays) }
        return st
      }
      return {
        run: (...args) => live().run(...args),
        all: (...args) => live().all(...args),
        get: (...args) => live().get(...args),
        columns: () => live().columns(),
        setReadBigInts: (v) => { bigints = v; if (on === cur) st.setReadBigInts(v) },
        setReturnArrays: (v) => { arrays = v; if (on === cur) st.setReturnArrays(v) }
      }
    },
    get isTransaction() { return renewing === undefined && cur.isTransaction },
    get isOpen() { return !closed && (renewing !== undefined || cur.isOpen) },
    later: (sql, failed) => renewing !== undefined ? renewing.then(() => conn.later(sql, failed)) : cur.later(sql, failed),
    busy: () => renewing !== undefined || cur.busy(),
    idle: () => renewing !== undefined ? renewing.then(() => conn.idle()) : cur.idle(),
    close: () => { closed = true; return (renewing ?? Promise.resolve()).then(() => cur.close()) },
    holdCommit: (ms) => cur.holdCommit(ms),
    stall: (ms) => cur.stall(ms),
    onGone: (f) => { if (goneWhy !== undefined) { const why = goneWhy; setImmediate(() => f(why)) } else goneHeard.push(f) },
    discard: (why) => {
      if (renewing !== undefined) return renewing
      const old = cur
      discarded.add(old)
      console.error(`the writing connection of ${path} is discarded and a fresh one opened: ${why.message}`)
      renewing = (async () => {
        await old.discard(why)
        for (let tries = 0; !closed; tries++) {
          try {
            const c = await workerConn(path, BUSY_TIMEOUT)
            filePragmas(c)
            cur = c
            listen(c)
            leaseTesting()?.renewed?.(path)
            return
          } catch (e) {
            if (tries === 0) console.error(`opening a fresh writing connection of ${path} failed, tried again: ${(e as Error).message}`)
            await new Promise((r) => setTimeout(r, Math.min(1000, 50 * 2 ** tries)))
          }
        }
      })().finally(() => { renewing = undefined })
      return renewing
    }
  }
  return conn
}
/**
 * A `ROLLBACK` made after a commit or a statement failed (`sql`, as the caller spells it), on a connection that may
 * hold a transaction: made if one is open; if it fails, the connection is discarded (`Conn.discard`), never used
 * again as it is, whatever it holds dropped. Ticket 488: swallowed, a failed `ROLLBACK` left the transaction open, and
 * the next statement was answered as made inside it, never committed.
 */
const rollbackOrDiscard = (db: Conn, sql = "ROLLBACK"): void => {
  if (!db.isOpen || !db.isTransaction) return
  try { db.exec(sql) } catch (e) { rollbackFailed(db, e) }
}
/** A `ROLLBACK` (or `ROLLBACK TO`) that failed on `db`, with `cause`: the connection discarded (`rollbackOrDiscard`),
 *  unless it is gone already (ticket 474), which no call is made on again. */
const rollbackFailed = (db: Conn, cause: unknown): void => {
  if (db.isOpen) void db.discard(cause instanceof Error ? cause : new Error(String(cause)))
}
/** The files being opened, by key: a second open of one waits for the first's. */
const opening = new Map<string, Promise<OpenFile>>()
const openFile = (path: string): Effect.Effect<OpenFile, never, Scope.Scope> => Effect.acquireRelease(Effect.promise(() => {
  const key = resolvePath(path)
  const f = openFiles.get(key)
  if (f !== undefined) { f.users++; return Promise.resolve(f) }
  const soon = opening.get(key)
  if (soon !== undefined) return soon.then((f) => { f.users++; return f })
  const made = (async (): Promise<OpenFile> => {
    const memory = inMemory(path)
    const first = memory ? localConn(path, BUSY_TIMEOUT) : await workerConn(path, BUSY_TIMEOUT)
    if (!memory) await toWal(first)
    filePragmas(first)
    const db = memory ? first : renewable(first, path)
    // (the store's reads, on a connection of their own on the loop: a read takes no write lock and makes no commit, so
    // it waits for no flush; in memory, the one connection, `db` (`localConn`), is that connection too)
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
    const reads = memory ? undefined : new DatabaseSync(path, { readOnly: true })
    reads?.exec(`pragma busy_timeout = ${BUSY_TIMEOUT}`)
    leaseTesting()?.opened?.(path, db, reads)
    const f: OpenFile = { key, db, reads, users: 1, client: undefined, cellClients: new WeakMap(), shared: undefined, joined: [], writes: [], overlay: new Map(), retry: undefined, held: 0, committing: false, idling: false, soonIssuing: 0, parked: false, turn: turnOf(path), transaction: SqlClient.TransactionConnection(--transactionIds) }
    openFiles.set(key, f)
    return f
  })()
  opening.set(key, made)
  return made.finally(() => { opening.delete(key) })
}), (f) => Effect.promise(async () => {
  if (--f.users > 0) return
  openFiles.delete(f.key)
  // (writes not made by then are refused: the file is closed under them, as a process ending stops them)
  if (f.retry !== undefined) { clearTimeout(f.retry); f.retry = undefined }
  const left = f.writes.splice(0)
  f.overlay.clear()
  for (const w of left) w.done?.(false, new Error(`the store's file closed before ${w.entry} was written`))
  f.turn.close()
  if (f.reads?.isOpen) f.reads.close()
  await f.db.close()
}))
/**
 * A write of the `Store`, as an Effect: made in order after the writes before it. Made at once if none waits and the
 * file is free, and completed once its commit, made off the loop, has landed (`batch`, ticket 443). While another process
 * holds the file's write lock, it waits without blocking the event loop: tried with no busy timeout, it fails at once
 * with SQLITE_BUSY, and is tried again after a pause (`BUSY_PAUSE`), in turn with other processes (`Turn`); the writes after it wait behind it,
 * so the store's writes keep their order (`pump`). A fenced write waits no longer than its runner's lease of the shard
 * (as this runner last confirmed it): once that lapses here it could no longer land safely, so at the next pause it is
 * refused (`Fenced`), wherever it waits in the queue, and its entity stops (`lapsed`); a write of no shard waits no
 * longer than a lease either (`unshardedWait`), then is refused (`Stalled`): a process that cannot write for a lease
 * has lost its shards anyway, and it waited for ever behind a file held for ever. Meanwhile the store reads what it will
 * hold (`overlay`). `node:sqlite` waits for a busy file synchronously: with the busy timeout (5 s), a write waiting
 * for another runner's lock stopped the whole runner, and one that waited it out threw "database is locked", which a
 * function call's caller heard as its answer (`Die`), ticket 27 under load. A write refused for any other reason
 * (`Fenced`, a full disk) dies, as its throw did. Made while the SQL client's transaction is open (on this one
 * connection, which then holds the write lock), it is made in it, and made again if it rolls back (`joined`).
 */
const storeWrite = (f: OpenFile, cell: CloseCell | undefined, entry: string, value: string | undefined, make: () => void, fenced?: () => unknown, conditional?: true): Effect.Effect<void, unknown> =>
  Effect.withFiber((fiber) => {
    const own = Option.isSome(Context.getOption(fiber.context, f.transaction))
    return Effect.callback<void, unknown>((resume) => {
      // (ticket 170's check: held pending, then refused, never made)
      const refuse = leaseTesting()?.refuseWrite?.(entry, value)
      if (refuse !== undefined) { void refuse.then(() => resume(Effect.die(new Stalled(entry, 0)))); return }
      const asked = performance.now()
      const lapsedOf = fenced ?? (() => { const waited = performance.now() - asked, max = unshardedWait(); return waited >= max ? new Stalled(entry, max) : undefined })
      // (a write of a runner closing: refused past the close's deadline, whatever the lease rule, ticket 176)
      const lapsed = cell === undefined ? lapsedOf : () => lapsedOf() ?? (closePast(cell, fiber) ? new CloseGaveUp(entry, cell.ms) : undefined)
      // (answered once: a write made again after a savepoint's rollback is in the transaction twice)
      const w: StoreWrite = { entry, value, make, lapsed, own, ...(conditional ? { conditional } : {}), waiters: [], done: (ok, error) => {
        if (w.answered) return
        w.answered = true
        leaseTesting()?.stored?.(entry, value, own, f.db.isTransaction, ok, Number(fiber.id))
        resume(ok ? Effect.void : Effect.die(error))
        for (const tell of w.waiters!.splice(0)) tell(ok, error)
      } }
      enqueue(f, w)
    })
  })
const enqueue = (f: OpenFile, w0: StoreWrite): void => {
  const w: StoreWrite = f.soonIssuing > 0 ? Object.assign(w0, { soon: true as const }) : w0
  f.writes.push(w)
  if (!w.conditional) f.overlay.set(w.entry, { write: w, value: w.value })
  pump(f)
}
/**
 * Make the waiting writes, in order, until none is left or the file is busy (then tried again after a pause). Inside
 * the SQL client's transaction each is made in it at once (a nested pump makes one a write's `done` asked for, in it);
 * outside one, those waiting are made together in a transaction of their own (`batch`), committed off the loop. A
 * write is answered once its commit has landed, so no write completes synchronously.
 */
const pump = (f: OpenFile): void => {
  // (writes being issued together: made, in one, once they all are)
  if (f.held > 0) return
  // (this file's batch being committed: the writes after it wait for its answer, which pumps again)
  if (f.committing) return
  // (another commit of this process being made, the SQL client's or the collector's: pumped again once it has landed,
  // as the SQL client's statements are. Tried on a timer, every `BUSY_PAUSE` ms, each try found the next of the SQL
  // client's commits in flight, which take it at once as one lands: the store's writes waited behind them for as long
  // as the client kept writing, a turn's for over 60 s, ticket 443's `test/turn-one-commit.ts`)
  if (f.writes.length > 0 && f.db.busy()) {
    if (!f.idling) { f.idling = true; void f.db.idle().then(() => { f.idling = false; pump(f) }) }
    return
  }
  // (the lock left to another process waiting for it, this process having just let it go: tried once it is taken)
  if (f.writes.length > 0 && f.retry === undefined && !f.db.isTransaction && f.turn.yields()) { f.retry = setTimeout(() => { f.retry = undefined; pump(f) }, BUSY_PAUSE); return }
  // (and stopped if a nested pump found the file busy: the retry it set goes on)
  while (f.writes.length > 0 && f.retry === undefined && !f.committing) {
    if (!f.db.isTransaction) { if (parkable(f)) { f.parked = true; return } batch(f); return }
    const w = f.writes[0]!
    let ok = true, error: unknown
    try {
      w.make(); (f.joined[f.joined.length - 1] ?? (f.joined[0] = [])).push(w)
      // (answered once the transaction commits, `joinedOf`; in the overlay till then, for the store's reads, which
      // are on a connection of their own and see only what is committed)
      if (!w.own) { f.writes.shift(); continue }
    } catch (e) {
      if (isBusy(e)) {
        // (the retry set first: a write swept out may resume code that writes again, which then waits behind it)
        f.turn.waiting()
        f.retry = setTimeout(() => { f.retry = undefined; pump(f) }, BUSY_PAUSE)
        sweep(f)
        return
      }
      ok = false; error = e
    }
    f.writes.shift()
    if (!ok && f.overlay.get(w.entry)?.write === w) unoverlay(f, w)
    try { w.done?.(ok, error) } catch (e) { console.error(`after a store write: ${e instanceof Error ? e.message : String(e)}`) }
  }
}
/**
 * Whether only `SOON` writes wait, with no transaction open on the connection and other work holding or waiting for
 * it: they are then left for that work's transaction (made in it as it opens, `joinedOf`), or made once the connection
 * has nothing queued (`connectionLock`'s idle). A function run's `~applied/` mark as it takes went alone nearly every
 * time once commits were made off the loop (ticket 443): the work that would carry it began a turn or two later,
 * after the commit before it had landed (`test/turn-one-commit.ts` TOC2).
 */
const parkable = (f: OpenFile): boolean =>
  f.writes.length > 0 && f.writes.every((w) => w.soon === true) && f.shared?.lock.queued() === true
/** Take a write out of the overlay: the entry is as the last write of it still waiting will leave it, or as stored. */
const unoverlay = (f: OpenFile, w: StoreWrite): void => {
  if (f.overlay.get(w.entry)?.write !== w) return
  let last: StoreWrite | undefined
  for (const x of f.writes) if (x !== w && x.entry === w.entry && !x.conditional) last = x
  if (last === undefined) f.overlay.delete(w.entry)
  else f.overlay.set(w.entry, { write: last, value: last.value })
}
/**
 * Make the writes waiting, in order, in one transaction, its own `BEGIN IMMEDIATE` to `COMMIT`, then tell each its
 * outcome once the commit has landed: one commit for them all. Each was its own commit, and on a loaded disk a commit's
 * fsync held the file's write lock 200 to 600 ms: in ticket 27 under load the file's lock was held 98% of the time, the
 * store's writes a fifth of it, two in three of them made one after another from one queue (`test/store-busy.ts`
 * SB-6). A write refused (`Fenced`), or a swap whose entry was not what it expected (`NotSwapped`), is refused alone,
 * its statement having changed nothing; on any other failure the transaction is rolled back and the writes are made one
 * at a time (`single`). The statements are made on the loop (in WAL mode they make no IO); the commit, which writes
 * and flushes the WAL, is made off it (`Conn.later`, ticket 443), the writes it holds in the overlay until it lands.
 * While the file is busy (another process's lock, or a commit of this process being made) a retry is set.
 */
const batch = (f: OpenFile, single = false): void => {
  const db = f.db
  const retry = () => {
    // (a commit of this process in flight, not another process's lock: pumped once it lands)
    if (db.busy()) return pump(f)
    f.turn.waiting()
    f.retry = setTimeout(() => { f.retry = undefined; pump(f) }, BUSY_PAUSE)
    sweep(f)
  }
  try { db.exec("pragma busy_timeout = 0") } catch (e) { if (isBusy(e)) return retry(); return failAll(f, e) }
  let begun = false
  try {
    try { db.exec("begin immediate"); begun = true } catch (e) { if (isBusy(e)) return retry(); return failAll(f, e) }
  } finally { if (!begun) try { db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT}`) } catch { /* (closed) */ } }
  f.turn.took()
  const made = single ? f.writes.slice(0, 1) : f.writes.slice()
  const outcomes: Array<unknown> = []
  let failed: unknown
  for (const w of made) {
    try { w.make(); outcomes.push(undefined) } catch (e) {
      if (e instanceof Fenced || e instanceof NotSwapped) { outcomes.push(e); continue }
      failed = e
      break
    }
  }
  if (failed !== undefined) {
    // (rolled back: made one at a time instead, each with its own outcome; made alone, its failure is its own)
    rollbackOrDiscard(db, "rollback")
    try { db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT}`) } catch { /* (closed, or discarded) */ }
    f.turn.released()
    if (!single) return batch(f, true)
    const w = f.writes.shift()!
    unoverlay(f, w)
    try { w.done?.(false, failed) } catch (e) { console.error(`after a store write: ${e instanceof Error ? e.message : String(e)}`) }
    return pump(f)
  }
  try { db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT}`) } catch { /* (closed: the commit fails below) */ }
  f.writes.splice(0, made.length)
  f.committing = true
  // (a failed commit rolled back as it is answered, `Conn.later`)
  void db.later("commit", () => { rollbackOrDiscard(db, "rollback") }).then(() => {
    f.committing = false
    f.turn.released()
    for (const w of made) unoverlay(f, w)
    made.forEach((w, i) => {
      try { w.done?.(outcomes[i] === undefined, outcomes[i]) } catch (e) { console.error(`after a store write: ${e instanceof Error ? e.message : String(e)}`) }
    })
    pump(f)
  }, () => {
    // (the commit failed, and was rolled back: the writes made again one at a time, each with its own outcome)
    f.committing = false
    f.turn.released()
    f.writes.unshift(...made)
    if (!db.isOpen) return failAll(f, new Error("the store's file closed before its writes were committed"))
    batch(f, true)
  })
}
/** Every waiting write refused with `error` (the file is closed, or cannot be written): told so, in order. */
const failAll = (f: OpenFile, error: unknown): void => {
  for (const w of f.writes.splice(0)) {
    unoverlay(f, w)
    try { w.done?.(false, error) } catch (e) { console.error(`after a store write: ${e instanceof Error ? e.message : String(e)}`) }
  }
}
/** Refuse every waiting write that can no longer be made (`lapsed`), keeping the overlay to the writes left. */
const sweep = (f: OpenFile): void => {
  const gone: Array<[StoreWrite, unknown]> = []
  for (let i = 0; i < f.writes.length; i++) {
    const w = f.writes[i]!
    const why = w.lapsed?.()
    if (why === undefined) continue
    f.writes.splice(i--, 1)
    gone.push([w, why])
    if (f.overlay.get(w.entry)?.write === w) {
      let last: StoreWrite | undefined
      for (const x of f.writes) if (x.entry === w.entry && !x.conditional) last = x
      if (last === undefined) f.overlay.delete(w.entry)
      else f.overlay.set(w.entry, { write: last, value: last.value })
    }
  }
  for (const [w, why] of gone) {
    if (why instanceof Error) console.error(why.message)
    try { w.done?.(false, why) } catch (e) { console.error(`after a store write: ${e instanceof Error ? e.message : String(e)}`) }
  }
}
/** A store's swap whose entry was not what it expected: it changed nothing (`sqliteStore`'s `swap` answers false). */
class NotSwapped extends Error {}
/** The write of `entry` still waiting to be made, as an Effect done once it is made and failing if it is refused
 *  (`Store.waiting`): a reader in another gate waits on it. */
const waitingOf = (f: OpenFile, entry: string): Effect.Effect<void, unknown> | undefined => {
  // (or made in a transaction still open on the connection, answered only once it commits, `joined`: the file shows it
  // to this connection's reads already)
  let w = f.overlay.get(entry)?.write
  for (let i = f.joined.length - 1; w === undefined && i >= 0; i--) for (let j = f.joined[i]!.length - 1; w === undefined && j >= 0; j--) if (f.joined[i]![j]!.entry === entry) w = f.joined[i]![j]
  if (w === undefined || w.waiters === undefined || w.answered) return undefined
  return Effect.callback<void, unknown>((resume) => { w.waiters!.push((ok, error) => { resume(ok ? Effect.void : Effect.die(error)) }) })
}
/** An entry as the store will hold it once its waiting writes are made (`miss`: none waits for it). */
const overlaid = (f: OpenFile, entry: string, miss: () => string | undefined): string | undefined => {
  const o = f.overlay.get(entry)
  return o !== undefined ? o.value : miss()
}
/** `node:sqlite`'s error with the `errno` Effect SQL classifies by (as `@effect/sql-sqlite-node` gives it). */
const withErrno = (cause: unknown): unknown => {
  if (typeof cause !== "object" || cause === null || !("errcode" in cause) || "errno" in cause) return cause
  const errcode = (cause as { errcode: unknown }).errcode
  return typeof errcode === "number" ? Object.assign(cause, { errno: errcode }) : cause
}
/**
 * Set on the fibers of the work that must never wait behind the file's other work: a refresh of the runner's shard
 * locks, and its heartbeat (`leased`). Effect Cluster's message storage queues many statements on the file's one
 * connection, each holding it while it waits for another process's lock (up to `BUSY_TIMEOUT`), so a refresh queued
 * behind them waited for all of them: on a busy file a runner whose event loop never stopped for more than 4.5 s kept
 * no heartbeat for 22 s, and lost its shards (ticket 27 under load; `test/lock-ops.ts` LO7).
 */
const Urgent = Context.Reference<boolean>("shem/cluster/urgent", { defaultValue: () => false })
/**
 * Set on the fibers of a plain read, a `SELECT` outside a transaction (`clientOf`'s borrower): it is lent the
 * connection while a holder pauses between its tries, as urgent work is (after the urgent work waiting), never while a
 * transaction is open on it, so it reads only what is committed. Effect Cluster's message read loop reads its
 * unprocessed messages so, and queued behind the writes waiting for another process's lock (each up to `BUSY_TIMEOUT`)
 * it waited for all of them: in ticket 27 under load an empty read took 0.7 s at the 90th percentile and 18.6 s at
 * most, and the loop, which reads again only once it has sent what it read, polled once in 5 to 15 s
 * (`test/lock-ops.ts` LO19).
 */
const PlainRead = Context.Reference<boolean>("shem/cluster/plain-read", { defaultValue: () => false })
/**
 * Set on the fibers of a read of Effect Cluster's read loop (`preReading`): its plain read and the transaction claiming
 * what it found take the connection ahead of the other work waiting (after urgent work, and after any read ahead
 * already waiting), not behind it. One read of the loop delivers every message its runner's shards hold, a write
 * only its own. Behind the process's other writes, each waiting its turn for another process's lock, a read that found
 * messages waited for the connection 1.4 s at the median, 12.3 s at the 90th percentile and 21.3 s at most before its
 * claim began, ticket 27 under load (`test/lock-ops.ts` LO21). It is bounded: a runner's loop makes one read at a
 * time, and a read lets the connection go before the loop asks again. Its value names the loop's runner (its message
 * storage, one per runner) and the read (one a call): a normal waiter is overtaken by at most one read of each runner,
 * then by none (ticket 179, `connectionLock`). A read takes the connection twice, its plain read and its claim, and
 * both go ahead of a waiter it overtakes (counted by runner alone, its plain read's pass spent the runner's one, and its
 * claim went behind the writes: LO21). Put ahead of every other waiter each time it asked, one loop re-asking within a
 * second of each hold overtook a waiting write without end: Sharding's unregister, at a runner's close, waited for ever
 * behind it.
 */
const Ahead = Context.Reference<AheadRead | undefined>("shem/cluster/ahead", { defaultValue: () => undefined })
/** A read of a runner's read loop (`Ahead`): its runner, and the read itself. */
type AheadRead = { readonly runner: object; readonly read: object }
/** Set on the fibers of work that writes (a transaction, a write outside one: `clientOf`): it may join a group commit
 *  (`connectionOf`) when the holder hands it the connection (`handOff`). */
const Joinable = Context.Reference<boolean>("shem/cluster/joinable", { defaultValue: () => false })
const plainRead = (sql: string): boolean => /^\s*select\b/i.test(sql)
/** Whether a statement takes the write lock: a write, or a transaction's begin. */
const writesOf = (sql: string): boolean => /^\s*with\b/i.test(sql) ? /\b(insert|update|delete|replace)\b/i.test(sql) : !/^\s*(select|pragma)\b/i.test(sql)
/**
 * The file's one connection, held by one statement or transaction at a time (the semaphore of the SQL client's
 * acquirers, `makeSqliteAcquirers`): urgent work (`Urgent`) takes it next, ahead of all other work waiting, and the rest
 * takes it in the order asked. Urgent work waits only for what holds the connection, and not even for that while it
 * waits for another process's lock between tries outside a transaction (`pause`): then the connection is free, and is
 * lent to the urgent work waiting, then to the plain reads waiting (`PlainRead`), the statement trying again once it
 * is given back. Urgent work pausing so lends it to the plain reads waiting, never to other work: a read takes no
 * write lock and ends as it is made. A heartbeat or a refresh waiting for another process's lock held the connection
 * from every read meanwhile: under load the read loop's plain read waited 1.1 s at the median and 5.8 s at most, and
 * in 69% of its waits over 300 ms a lease transaction was waiting for the lock (`test/lock-ops.ts` LO22).
 *
 * A read of Effect Cluster's read loop (`Ahead`) goes ahead of the other waiting work, but fairly (ticket 179): a
 * normal waiter is overtaken by at most one such read of each runner, then by none. Each normal waiter keeps, for each
 * runner whose read has overtaken it, that read, and a read goes ahead only of the waiters its runner has not
 * overtaken or it overtook itself (a read asks twice, its plain read and its claim). So a
 * normal waiter is given the connection within the waiters ahead of it when it asked, at most one read of each runner,
 * and urgent work's interleaving below; counted in grants, not time.
 *
 * Neither starves the other. Once urgent work lets the connection go, other work waiting takes it before any more
 * urgent work does: between two holders of other work, at most one urgent holder takes the connection (and those lent
 * it run only while a holder pauses, which waits at most for the one in flight when its pause ends). Urgent work is
 * itself bounded: a runner's lease keeping has at most one refresh and one heartbeat at a time (`single`), each one
 * transaction or statement, so urgent work waits behind at most what holds the connection and the other runners' of
 * this process on the file. The connection is lent only between tries outside a transaction (`run`), never while a
 * transaction is open on it, and a statement interrupted in its pause takes the connection back before it lets it
 * go (`test/lock-ops.ts` LO8, LO9, LO10). Work lent it gives it back between its own tries once the lender's pause is
 * over, so no statement waits past its own deadline for what it lends (`pause`, LO18).
 */
const connectionLock = () => {
  let held: "normal" | "urgent" | undefined
  // (the holder pausing between tries, outside a transaction: the connection lent meanwhile, by a normal holder to
  // urgent work and plain reads, by an urgent one to plain reads)
  let lendable = false
  // (the holder the connection is lent to, and the lender's pause, over, waiting for it back)
  let lent: Holder | undefined
  let given: (() => void) | undefined
  // (each waiter told whether it was given the connection lent)
  const normal: Array<Waiter> = []
  const urgent: Array<Waiter> = []
  // (the last holder was urgent work: other work waiting goes next, so urgent work never starves it)
  let afterUrgent = false
  // (told as a holder lets the connection go: `connectionOf` ends a group commit left open, its commit made off the
  // loop, and the connection goes to the next holder once it has landed)
  let onRelease: () => Promise<void> | undefined = () => undefined
  // (told once a holder lets the connection go and none waits: `openFile`'s parked `SOON` writes, `parkable`)
  let onIdle: () => void = () => {}
  // (the holder given the connection, not lent it)
  let current: Holder | undefined
  // (the asks for the connection in the order made: the test hook's account orders them by it, LO25)
  let asks = 0
  // (the test hook's trace: each hold over 200 ms, with the statements made in it, and each wait over 500 ms)
  let since = 0, count = 0
  let notes: Array<string> = []
  const holding = () => { since = performance.now(); count = 0; notes = [] }
  const next = () => {
    if (held === undefined) {
      const u = afterUrgent && normal.length > 0 ? undefined : urgent.shift()
      if (u !== undefined) { held = "urgent"; holding(); return u.give(false) }
      const n = normal.shift()
      if (n !== undefined) { held = "normal"; afterUrgent = false; holding(); n.give(false) }
    } else if (lendable && lent === undefined) {
      let u = held === "normal" ? urgent.shift() : undefined
      if (u === undefined) { const i = normal.findIndex((w) => w.read); if (i >= 0) u = normal.splice(i, 1)[0] }
      if (u !== undefined) u.give(true)
    }
  }
  /** Back to the statement that lent it, its pause over; else lent again, while it pauses. */
  const giveBack = () => {
    lent = undefined
    if (given !== undefined) { const g = given; given = undefined; return g() }
    next()
  }
  const release = (h: Holder): Effect.Effect<void> => Effect.suspend(() => {
    const borrowed = h.borrowed
    h.borrowed = undefined
    if (borrowed === undefined) return Effect.void
    if (borrowed) { giveBack(); return Effect.void }
    afterUrgent = held === "urgent"
    const rest = () => {
      const trace = leaseTesting()?.trace
      if (trace !== undefined && performance.now() - since > 200) trace(`conn ${held} held ${Math.round(performance.now() - since)}ms, ${count} statement(s) [${notes.join(" | ")}], waiting ${normal.length} normal ${urgent.length} urgent`)
      held = undefined
      next()
      // (nothing more queued: told, so the writes left for the queued work's transaction are made now, `parkable`)
      if (held === undefined) onIdle()
    }
    // (a group commit left open by work handed the connection that let it go without joining, interrupted as it was
    // given it: committed now, before anything else takes the connection)
    const committing = onRelease()
    if (committing === undefined) { rest(); return Effect.void }
    return Effect.promise(() => committing.then(rest))
  })
  /** A waiter of `h`, put on `queue` (at its head if `first`), until it is given the connection or interrupted; `then`
   *  runs once it waits (by default, the connection goes to the next waiter if it is free). */
  const wait = (h: Holder, queue: Array<Waiter>, first: boolean, then: () => void = next) => Effect.callback<void, SqlError>((resume) => {
    // (a runner's close past its deadline: refused as it asks, and, waiting, at the deadline, ticket 176; `then` still
    // runs, as a borrower's wait to be given the connection back gives the lender its own back: `pause`)
    if (closePast(h.cell, h.fiber)) { then(); return resume(Effect.fail(closeRefused(h.cell!, "(waiting for the connection)"))) }
    const asked = performance.now(), order = ++asks
    const expire = () => {
      const i = queue.indexOf(w)
      if (i < 0 || !closePast(h.cell, h.fiber)) return
      queue.splice(i, 1)
      h.cell!.expire.delete(expire)
      resume(Effect.fail(closeRefused(h.cell!, "(waiting for the connection)")))
    }
    const w: Waiter = {
      read: h.read,
      ahead: h.ahead !== undefined || first,
      overtaken: new Map(),
      joinable: h.joinable,
      give: (borrowed) => {
        h.cell?.expire.delete(expire)
        h.borrowed = borrowed
        if (borrowed) lent = h
        else current = h
        const now = performance.now(), waited = now - asked
        // (the test hook's account of every wait for the connection: when asked, when given, and how)
        leaseTesting()?.conn?.(queue === urgent ? "urgent" : h.read ? "read" : "normal", borrowed, asked, now, order, h.fiber)
        if (waited > 500) leaseTesting()?.trace?.(`conn wait ${queue === urgent ? "urgent" : "normal"}${borrowed ? " (lent)" : ""} ${Math.round(waited)}ms`)
        resume(Effect.void)
      }
    }
    // (a waiter ahead after those ahead already waiting, the rest in the order asked; a read of a runner's read loop
    // goes ahead only of the waiters no other read of its runner has overtaken, and marks those it overtakes, ticket 179)
    if (first) queue.unshift(w)
    else if (h.ahead !== undefined) {
      const { runner, read } = h.ahead
      let i = 0
      for (let j = 0; j < queue.length; j++) {
        const by = queue[j]!.overtaken.get(runner)
        if (queue[j]!.ahead || (by !== undefined && by !== read)) i = j + 1
      }
      for (let j = i; j < queue.length; j++) queue[j]!.overtaken.set(runner, read)
      queue.splice(i, 0, w)
    }
    else queue.push(w)
    h.cell?.expire.add(expire)
    // (the test hook: the fiber has asked, and waits in its queue, ticket 310)
    leaseTesting()?.asked?.(h.fiber)
    then()
    // (interrupted while waiting: out of the queue; or, given the connection as it was interrupted, it gives it back)
    return Effect.suspend(() => {
      h.cell?.expire.delete(expire)
      const i = queue.indexOf(w)
      if (i >= 0) { queue.splice(i, 1); return Effect.void }
      return release(h)
    })
  })
  // (answers the holder, so its release gives the connection back if it was lent)
  const take = (cell: CloseCell | undefined) => Effect.withFiber((fiber) => {
    const u = Context.get(fiber.context, Urgent)
    const h: Holder = { borrowed: undefined, urgent: u, read: !u && Context.get(fiber.context, PlainRead), ahead: u ? undefined : Context.get(fiber.context, Ahead), joinable: Context.get(fiber.context, Joinable), cell, fiber }
    return Effect.as(wait(h, h.urgent ? urgent : normal, false), h)
  })
  /** The semaphore Effect SQL's acquirers take, for a client of `cell` (its runner's close deadline, if any). */
  const permits = (cell: CloseCell | undefined) => ({
    takeScoped: (_n: number) => Effect.uninterruptibleMask((restore) => Effect.flatMap(restore(take(cell)), (h) => Effect.addFinalizer(() => release(h)))),
    withPermit: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.uninterruptibleMask((restore) => Effect.flatMap(restore(take(cell)), (h) => Effect.ensuring(restore(effect), release(h))))
  })
  return {
    /** What to do as a holder lets the connection go (`connectionOf`'s group commit). */
    onRelease: (f: () => Promise<void> | undefined) => { onRelease = f },
    /** What to do once the connection is let go with nothing waiting for it. */
    onIdle: (f: () => void) => { onIdle = f },
    /** Whether work holds the connection or waits for it: a transaction of its may open soon. */
    queued: (): boolean => held !== undefined || normal.length > 0 || urgent.length > 0,
    /** Whether the connection is lent now (to the work running). */
    lending: () => lent !== undefined,
    /** The connection handed, by the holder committing a group's member, to the waiter `next` would give it to next,
     *  if that is a write (`Joinable`): the holder then lets nothing go, and the waiter joins the group. False if the
     *  next waiter is none, or no write (a plain read never runs inside an open transaction), or the connection is
     *  lent, or the holder is urgent work (its commit made at once: urgent work waits only for what holds the
     *  connection). */
    handOff: (): boolean => {
      // (urgent work's commit is never made to wait for work handed the connection after it: handed on, a refresh
      // that took the connection after the transaction holding it waited out the next one too, its whole 1 s, and
      // its confirmation lapsed 4 s into 8 s of queued work, once its commit was made off the loop, ticket 443:
      // `test/lock-ops.ts` LO7)
      if (held === "urgent") return false
      if (held === undefined || lent !== undefined || current === undefined) return false
      const fromUrgent = urgent.length > 0
      const queue = fromUrgent ? urgent : normal
      const w = queue[0]
      if (w === undefined || !w.joinable) return false
      queue.shift()
      current.borrowed = undefined
      afterUrgent = false
      held = fromUrgent ? "urgent" : "normal"
      holding()
      w.give(false)
      return true
    },
    /** The test hook's note of a statement made on the connection. */
    note: (sql: string) => { count++; if (notes.length < 4) notes.push(sql.slice(0, 60).replace(/\s+/g, " ")) },
    permits,
    /** `sleep`, the pause of a statement holding the connection between tries outside a transaction: the connection is
     *  lent to urgent work meanwhile, and taken back once it is given back, even if the statement is interrupted in its
     *  pause (a timeout): it lends no more, and lets the connection go only once it has it back. (Interrupted in its
     *  sleep, it once left the connection lendable, and lent it to urgent work inside the next holder's transaction;
     *  interrupted while lent, it let the connection go while the urgent work still used it: `test/lock-ops.ts` LO10.)
     *
     *  Work lent the connection that pauses between its own tries gives it back at the end of its pause if the
     *  lender's pause is over, and waits to be lent it again (at its next pause) or given it (once the lender lets it
     *  go), ahead of other urgent work. So what a holder lends delays it by at most the borrower's try in flight, and
     *  the holder waits for another process's lock no longer than its own deadline, `BUSY_TIMEOUT` from its start
     *  (`run`). A borrower kept the connection for all its tries, up to its own `BUSY_TIMEOUT`: a release that lent
     *  it as its own wait ended held the connection 31 s and 40 s, ticket 27 under load (`test/lock-ops.ts` LO18). */
    pause: (sleep: Effect.Effect<void>) => Effect.suspend(() => {
      if (held === undefined) return sleep
      if (lent !== undefined) {
        const h = lent
        // (the test hook's hold on a borrower's pause, ticket 457: none outside a test)
        const hold = leaseTesting()?.borrowerPause?.()
        return Effect.andThen(hold === undefined ? sleep : Effect.andThen(sleep, hold), Effect.suspend(() => {
          if (given === undefined || lent !== h) return Effect.void
          // (waiting first, so the lender, letting the connection go at once, gives it to this borrower next)
          h.borrowed = undefined
          if (closePast(h.cell, h.fiber)) leaseTesting()?.trace?.("borrower gives back past the deadline")
          return wait(h, h.urgent ? urgent : normal, true, giveBack)
        }))
      }
      lendable = true
      next()
      return Effect.ensuring(sleep, Effect.callback<void>((resume) => {
        lendable = false
        if (lent === undefined) return resume(Effect.void)
        given = () => resume(Effect.void)
      }))
    })
  }
}
/** A holder of the connection, or one waiting for it (`borrowed` unset: it holds nothing), and whether it was lent it. */
type Holder = { borrowed: boolean | undefined; readonly urgent: boolean; readonly read: boolean; readonly ahead: AheadRead | undefined; readonly joinable: boolean; readonly cell: CloseCell | undefined; readonly fiber: Fiber.Fiber<unknown, unknown> }
/** A waiter for the connection: `ahead` if it is a read of a runner's read loop or a borrower waiting to be given it
 *  back; `overtaken`, each runner whose read has gone ahead of it, and that read (ticket 179). */
type Waiter = { readonly give: (borrowed: boolean) => void; readonly read: boolean; readonly ahead: boolean; readonly overtaken: Map<object, object>; readonly joinable: boolean }
type ConnectionLock = ReturnType<typeof connectionLock>

/** An Effect SQL connection on the file's one connection (as `@effect/sql-sqlite-node` makes one on its own). */
/**
 * The `Store`'s writes made in a transaction of the SQL client, by level (`OpenFile.joined`): a level opens with the
 * transaction and each savepoint; rolled back, its writes are made again (first, before the writes waiting, in order;
 * a fenced write refused then is not made: the entity that made it is stopped where it was refused first); released,
 * they join the level under it; committed, all are done with.
 */
const joinedOf = (f: OpenFile) => {
  const again = (ws: ReadonlyArray<StoreWrite>) => {
    if (ws.length === 0) return
    // (a write not yet answered is answered once made again; one answered, its fiber's own, is only made)
    const remade: Array<StoreWrite> = ws.map((w) => ({ ...(!w.own ? { entry: w.entry, value: w.value, make: w.make, done: w.done, lapsed: w.lapsed } : { entry: w.entry, value: w.value, make: w.make, done: (ok: boolean, e?: unknown) => { if (!ok && !(e instanceof Fenced || e instanceof NotSwapped)) console.error(`the store's write of ${w.entry}, made again after a rollback, was refused: ${e instanceof Error ? e.message : String(e)}`) } }), ...(w.conditional ? { conditional: w.conditional } : {}) }))
    f.writes.unshift(...remade)
    // (each in the overlay in place of the write it makes again, or where none waits, for the store's reads)
    remade.forEach((w, i) => { if (!w.conditional && (!f.overlay.has(w.entry) || f.overlay.get(w.entry)!.write === ws[i])) f.overlay.set(w.entry, { write: w, value: w.value }) })
    pump(f)
  }
  return {
    open: () => {
      f.joined.push([])
      // (a transaction opening on the connection: the `SOON` writes left for it are made in it, `parkable`)
      if (f.joined.length === 1 && f.parked) { f.parked = false; pump(f) }
    },
    release: () => { const top = f.joined.pop() ?? []; if (f.joined.length > 0) f.joined[f.joined.length - 1]!.push(...top) },
    rollback: () => { const top = f.joined[f.joined.length - 1]; if (top !== undefined) again(top.splice(0)) },
    end: (committed: boolean) => {
      const all = f.joined.flat(); f.joined = []
      if (!committed) return again(all)
      // (committed: the store's reads see them now)
      for (const w of all) unoverlay(f, w)
      for (const w of all) if (!w.own) { try { w.done?.(true) } catch (e) { console.error(`after a store write: ${e instanceof Error ? e.message : String(e)}`) } }
    }
  }
}
type Joined = ReturnType<typeof joinedOf>
/** The most transactions a group commit makes in one: its first, and those that join it (`connectionOf`). */
const GROUP_MAX = 32
/** How long a group commit stays open for more to join (ms, from its `BEGIN`): each member's answer waits for the
 *  group's commit, so one holding its transaction long would hold back those before it (a lease refresh joined behind
 *  1 s transactions lost its shard, `test/lock-ops.ts` LO7). */
const GROUP_SPAN = 100
const connectionOf = (db: Conn, lock: ConnectionLock, turn: Turn, joined: Joined) => {
  const prepared = new Map<string, ConnStatement>()
  const prepare = (sql: string) => {
    let statement = prepared.get(sql)
    if (statement === undefined) {
      if (prepared.size >= 200) prepared.clear()   // (bounded: an insert of n rows is a statement of its own)
      statement = db.prepare(sql)
      prepared.set(sql, statement)
    }
    return statement
  }
  type How = "rows" | "raw" | "values" | "rowsUnprepared" | "valuesUnprepared"
  const once = (sql: string, params: ReadonlyArray<unknown>, how: How, safe: boolean): any => {
    const statement = how === "rowsUnprepared" || how === "valuesUnprepared" ? db.prepare(sql) : prepare(sql)
    statement.setReadBigInts(safe)
    const args = params as Array<unknown>
    if (how === "values" || how === "valuesUnprepared") {
      statement.setReturnArrays(true)
      try { return statement.all(...args) } finally { statement.setReturnArrays(false) }
    }
    if (how === "raw" && statement.columns().length === 0) {
      const r = statement.run(...args)
      return { changes: r.changes, lastInsertRowid: r.lastInsertRowid }
    }
    return statement.all(...args)
  }
  const failed = (cause: unknown) => new SqlError({ reason: classifySqliteError(withErrno(cause), { message: "Failed to execute statement", operation: "execute" }) })
  /**
   * A statement of the SQL client (Sharding's, the fencing's), outside a transaction: it waits for another process's
   * write lock without blocking the event loop. It runs with no busy timeout, failing at once with SQLITE_BUSY while
   * another process writes, and is made again after a pause (`BUSY_PAUSE`), for up to `BUSY_TIMEOUT`, in turn with
   * other processes waiting for the lock (`Turn`: its first try waits while the lock is left to one). With the busy timeout
   * (`node:sqlite` waits synchronously) a lock refresh that waited stopped the whole runner, and with it the timer
   * Effect Cluster gives a refresh: on a busy file every overrun dropped all the runner's shards. Inside a transaction
   * (begun with `BEGIN IMMEDIATE`, so holding the write lock) a statement waits for nothing and is made once, as
   * before, and the `Store`'s synchronous writes keep the synchronous wait. Statements keep their order: each holds
   * the file's connection while it waits (`connectionLock`, the SQL client's acquirers' semaphore), and a transaction
   * holds it from its `BEGIN` to its end, so nothing of the client's runs inside another's transaction, and only
   * urgent work (a refresh, a heartbeat: `Urgent`) runs between a statement's tries, the connection lent to it
   * (`test/sqlite-async-busy.ts`, `test/lock-ops.ts` LO7).
   */
  /**
   * The group commit: a transaction that took the lock (`BEGIN IMMEDIATE`, not lent the connection) leaves it open
   * when it commits while other writes wait for the connection. The next of them (as `connectionLock` would give it the
   * connection: `handOff`) runs inside it, as a savepoint of its own (`SAVEPOINT shem_member`, from its `BEGIN`, or
   * around a statement made outside a transaction), and so on, up to `GROUP_MAX`; the last one, finding no write
   * waiting, commits them all in one. Each keeps its own atomicity: one that fails rolls back to its savepoint, alone,
   * and the others commit; each, refused or not, is answered once the group's commit has landed (`finish`). They run one after another on the connection, in the order they would have
   * one by one, each seeing what those before it wrote. Effect SQL nests a fiber's own transactions as savepoints
   * (`effect_sql_<n>`, `makeWithTransaction` in effect/sql/SqlClient), which nest inside a member's, but only within one
   * fiber's: each fiber's transaction takes the connection alone (`transactionAcquirer`, a semaphore's permit, in
   * `makeSqliteAcquirers`), its own `BEGIN` and `COMMIT`, so it never shared a commit. A write made one by one waited its own
   * turn of the file's lock, and under load a runner's connection made one write in about 2 s, half of them its lease's
   * (ticket 27; `test/group-commit.ts`).
   */
  let group: { size: number; readonly since: number; readonly deferred: Array<(error: unknown) => void> } | undefined
  let member = false
  // (the fibers answered a failed group commit: their own ROLLBACK, as Effect SQL makes one after a failed COMMIT, has
  // nothing left to roll back, and must not roll back a transaction begun since)
  const stale = new Set<unknown>()
  /**
   * A member's end, answered once the group commits, whether it committed (`how`: its `COMMIT`, or a statement made
   * outside a transaction, answering `value`) or was rolled back (its `ROLLBACK`, or a statement `refused`): a member
   * refused may have been refused for what an earlier member wrote (a constraint met on its row, as Effect Cluster's
   * message saves meet one for a message saved before), so its refusal stands only once that is durable. Answered at
   * once, a refusal went out on a write lost with the group, and a runner killed before the commit lost a message its
   * sender had been told was a duplicate (`test/group-crash.ts`; under load, elements missing from a forwarded run). If
   * the group's commit fails, each is answered with that failure: a `COMMIT`'s fiber then rolls back nothing (`stale`).
   */
  const finish = (how: "commit" | "rollback" | "statement", value: unknown, fiber: unknown, refused?: unknown): Effect.Effect<any, SqlError> => {
    const g = group!
    const answered = (error: unknown): Effect.Effect<any, SqlError> => {
      if (error === undefined) return refused === undefined ? Effect.succeed(value) : Effect.fail(failed(refused))
      if (how === "commit") stale.add(fiber)
      return Effect.fail(failed(error))
    }
    // (its answer registered before the hand-off: the work handed the connection may run, and commit the group, within it)
    let outcome: { readonly error: unknown } | undefined
    let answer: ((error: unknown) => void) | undefined
    g.deferred.push((error) => { outcome = { error }; answer?.(error) })
    // (the test hook: the member's answer waits for its group's commit, handed on or made now, ticket 310)
    leaseTesting()?.grouped?.(fiber)
    if (g.size < GROUP_MAX && performance.now() - g.since < GROUP_SPAN && lock.handOff()) {
      g.size++
      if (outcome !== undefined) return answered(outcome.error)
      return Effect.callback<any, SqlError>((resume) => { answer = (error) => resume(answered(error)) })
    }
    g.deferred.pop()
    group = undefined
    // (the commit asked for now, in this step: interrupted before it was asked, the group's transaction stayed open)
    const committed = commitGroup(g)
    return Effect.flatMap(Effect.promise(() => committed), answered)
  }
  /** The group's commit, made off the loop (`Conn.later`): its members told how it ended, its failure if it failed. */
  const commitGroup = (g: NonNullable<typeof group>): Promise<unknown> => db.later("COMMIT", () => { rollbackOrDiscard(db) }).then(() => { joined.end(true); return undefined as unknown }, (cause: unknown) => {
    joined.end(false)
    return cause
  }).then((error) => {
    turn.released()
    for (const d of g.deferred) d(error)
    return error
  })
  // (the connection let go with a group open: by work handed it that never joined, or a member that never ended)
  lock.onRelease(() => {
    if (group === undefined) return undefined
    const g = group
    group = undefined
    if (member) {
      member = false
      try { db.exec("ROLLBACK TO shem_member"); joined.rollback(); db.exec("RELEASE shem_member"); joined.release() } catch (e) {
        // (the member not undone: the group is not committed with it; the connection discarded, its transaction
        // dropped, and every member told the group failed, ticket 488)
        rollbackFailed(db, e)
        joined.end(false); turn.released()
        for (const d of g.deferred) d(e)
        return db.idle()
      }
    }
    return commitGroup(g).then(() => {})
  })
  /** A statement of the group failed, and SQLite rolled the whole transaction back (a full disk, an I/O error): every
   *  member committed in it fails with it, its `Store` writes are made again. */
  const lost = (cause: unknown): Effect.Effect<never, SqlError> => {
    if (db.isTransaction || group === undefined) return Effect.fail(failed(cause))
    const g = group
    group = undefined; member = false
    joined.end(false); turn.released()
    for (const d of g.deferred) d(cause)
    return Effect.fail(failed(cause))
  }
  /** A statement of the client while a group is open (or its first's `BEGIN`, which opened it). */
  const grouped = (sql: string, params: ReadonlyArray<unknown>, how: How, safe: boolean, writes: boolean, fiber: unknown): Effect.Effect<any, SqlError> => {
    const q = sql.trim()
    try {
      if (/^BEGIN\b/i.test(q)) { db.exec("SAVEPOINT shem_member"); joined.open(); member = true; return Effect.succeed([]) }
      if (member && /^COMMIT$/i.test(q)) { db.exec("RELEASE shem_member"); joined.release(); member = false; return finish("commit", [], fiber) }
      if (member && /^ROLLBACK$/i.test(q)) {
        db.exec("ROLLBACK TO shem_member"); joined.rollback(); db.exec("RELEASE shem_member"); joined.release(); member = false
        return finish("rollback", [], fiber)
      }
      if (member || !writes) {
        const a = once(sql, params, how, safe)
        if (/^SAVEPOINT\b/i.test(q)) joined.open()
        else if (/^RELEASE\b/i.test(q)) joined.release()
        else if (/^ROLLBACK TO\b/i.test(q)) joined.rollback()
        return Effect.succeed(a)
      }
    } catch (cause) {
      // (a rollback that failed: the connection discarded, and the group lost with it, ticket 488)
      if (/^ROLLBACK\b/i.test(q)) rollbackFailed(db, cause)
      return lost(cause)
    }
    // (a write made outside a transaction, given the connection inside the group: a member of its own)
    db.exec("SAVEPOINT shem_member"); joined.open()
    let a: unknown
    try { a = once(sql, params, how, safe) } catch (cause) {
      if (!db.isTransaction) return lost(cause)
      try { db.exec("ROLLBACK TO shem_member"); joined.rollback(); db.exec("RELEASE shem_member"); joined.release() } catch (e) {
        // (the statement not undone: the connection discarded, and the group lost with it, ticket 488)
        rollbackFailed(db, e)
        return lost(e)
      }
      return finish("statement", [], fiber, cause)
    }
    db.exec("RELEASE shem_member"); joined.release()
    return finish("statement", a, fiber)
  }
  const run = (sql: string, params: ReadonlyArray<unknown>, how: How, cell: CloseCell | undefined) => Effect.withFiber((fiber) => {
    lock.note(sql)
    const safe = Context.get(fiber.context, SqlClient.SafeIntegers)
    const until = performance.now() + BUSY_TIMEOUT
    // (a statement that takes the write lock: a write, or a transaction's begin; made outside a transaction, a write
    // lets the lock go as it ends)
    const writes = writesOf(sql)
    const q = sql.trim()
    // (a failed group commit's member rolling back: rolled back already)
    if (/^ROLLBACK$/i.test(q) && stale.delete(fiber)) return Effect.succeed([])
    // (for the test hook: how the statement's last try ran)
    let path = "single"
    const go = (first: boolean): Effect.Effect<any, SqlError> => Effect.suspend(() => {
      // (checked at each try: a statement that waited between tries for another process's lock may be handed the
      // connection by a group's member as its next, and is then a member too. Checked once, as it was asked, such a
      // statement made its next try raw inside the open group: a write answered before the group committed, a begin
      // failing "cannot start a transaction within a transaction", `test/group-crash.ts` `held`)
      if (group !== undefined) { path = member ? "group-member" : writes ? "group-statement" : "group-read"; return grouped(sql, params, how, safe, writes, fiber) }
      // (a commit of this process being made off the loop, the store's or the collector's: the connection is busy
      // until it lands, and is lent meanwhile, as in a pause; not counted against the deadline, which bounds the wait
      // for another process)
      if (db.busy()) return Effect.andThen(lock.pause(Effect.promise(() => db.idle())), go(first))
      if (db.isTransaction) {
        path = "transaction"
        // (a commit: made off the loop, ticket 443)
        // (asked for now, in this step, as a synchronous commit was made in it: interrupted before it was asked, the
        // transaction stayed open)
        // (its outcome handled in the commit's own promise, not in the fiber's continuation, which an interrupted caller
        // never runs: so a group's end and the turn's release are never skipped, ticket 554)
        if (/^(COMMIT|END)\b/i.test(q)) { const committed = db.later(sql).then(() => { joined.end(true); if (!db.isTransaction) turn.released(); return undefined }, (e: unknown) => {
          // (the transaction ended by its failure, a failed COMMIT's or SQLite's own rollback: its writes made again)
          if (!db.isTransaction) { joined.end(false); turn.released() }
          return { e }
        }); return Effect.flatMap(Effect.promise(() => committed), (r) =>
          r === undefined ? Effect.succeed(how === "raw" ? { changes: 0, lastInsertRowid: 0 } : []) : Effect.fail(failed(r.e))) }
        try {
          const a = once(sql, params, how, safe)
          if (/^SAVEPOINT\b/i.test(q)) joined.open()
          else if (/^RELEASE\b/i.test(q)) joined.release()
          else if (/^ROLLBACK TO\b/i.test(q)) joined.rollback()
          else if (/^ROLLBACK$/i.test(q)) joined.end(false)
          if (!db.isTransaction) turn.released()
          return Effect.succeed(a)
        } catch (cause) {
          // (a rollback that failed: the connection discarded, its transaction dropped, ticket 488)
          if (/^ROLLBACK\b/i.test(q)) rollbackFailed(db, cause)
          // (the transaction ended by its failure, SQLite's own rollback: its writes made again)
          if (!db.isTransaction) { joined.end(false); turn.released() }
          return Effect.fail(failed(cause))
        }
      }
      // (a runner's close past its deadline: a statement that would wait for another process's lock is refused at
      // its try, the first or one after a pause, ticket 176)
      if (closePast(cell, fiber)) return Effect.fail(closeRefused(cell!, sql))
      // (the lock left to another process waiting for it, this one having just let it go)
      if (first && writes && turn.yields()) return Effect.andThen(lock.pause(realSleep(BUSY_PAUSE)), go(true))
      // (a write outside a transaction: made in one of its own, `BEGIN IMMEDIATE` to `COMMIT`, so that its commit is
      // made off the loop as a transaction's is; made alone it committed as it was made, on the loop, ticket 443)
      const alone = writes && !/^(BEGIN|SAVEPOINT|COMMIT|END|ROLLBACK|RELEASE)\b/i.test(q)
      let begun = false, sent = false
      db.exec("pragma busy_timeout = 0")
      try {
        if (alone) { db.exec("BEGIN IMMEDIATE"); begun = true }
        const a = once(sql, params, how, safe)
        if (writes || db.isTransaction) turn.took()
        // (asked for now, in this step: interrupted before it was asked, the write's transaction stayed open; the busy
        // timeout put back first, since no synchronous call may follow it while it is made)
        // (its failure rolled back as it is answered (`Conn.later`), and its turn let go in the commit's own promise: in
        // the fiber's continuation, an interrupted caller never ran them, and a COMMIT failing then left the connection
        // inside the transaction, every later write answered inside it and never committed, ticket 554)
        if (alone) { db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT}`); sent = true; const committed = db.later("COMMIT", () => { rollbackOrDiscard(db) }).then(() => { turn.released(); return undefined }, (e: unknown) => { turn.released(); return { e } }); return Effect.flatMap(Effect.promise(() => committed), (r) =>
          r === undefined ? Effect.succeed(a) : Effect.fail(failed(r.e))) }
        if (writes && !db.isTransaction) turn.released()
        if (db.isTransaction) {
          joined.open()
          // (a transaction that took the lock, the connection its own: the first of a group, as a member)
          if (/^BEGIN IMMEDIATE$/i.test(q) && !lock.lending()) {
            group = { size: 1, since: performance.now(), deferred: [] }
            db.exec("SAVEPOINT shem_member"); joined.open(); member = true
          }
        }
        return Effect.succeed(a)
      } catch (cause) {
        if (begun) { rollbackOrDiscard(db); turn.took(); turn.released() }
        if (isBusy(cause) && performance.now() < until) { turn.waiting(); return Effect.andThen(lock.pause(realSleep(BUSY_PAUSE)), go(false)) }
        return Effect.fail(failed(cause))
      } finally { if (!sent && !db.busy()) db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT}`) }
    })
    const hook = leaseTesting()?.answered
    if (hook === undefined) return go(true)
    return Effect.onExit(go(true), (exit) => Effect.sync(() => hook(path, sql, params, Number(fiber.id), Exit.isSuccess(exit))))
  })
  // (the connection as a client of `cell` uses it: its statements heed that runner's close deadline, if any)
  return (cell: CloseCell | undefined) => {
    const rows = (how: How) => (sql: string, params: ReadonlyArray<unknown>, transformRows: (<A extends object>(row: ReadonlyArray<A>) => ReadonlyArray<A>) | undefined) =>
      transformRows ? Effect.map(run(sql, params, how, cell), transformRows) : run(sql, params, how, cell)
    return {
      isTransaction: () => db.isTransaction,
      execute: rows("rows"),
      executeUnprepared: (sql: string, params: ReadonlyArray<unknown> | undefined, transformRows: any) => rows("rowsUnprepared")(sql, params ?? [], transformRows),
      executeRaw: (sql: string, params: ReadonlyArray<unknown>) => run(sql, params, "raw", cell),
      executeValues: (sql: string, params: ReadonlyArray<unknown>) => run(sql, params, "values", cell),
      executeValuesUnprepared: (sql: string, params: ReadonlyArray<unknown>) => run(sql, params, "valuesUnprepared", cell),
      executeStream: () => Stream.die("executeStream not implemented")
    }
  }
}
/** The file's SQL client, on its one connection: one per file in this process, and one per runner's close cell
 *  (`CloseCell`), whose statements heed that runner's close deadline; all share the connection and its lock. */
const clientOf = (f: OpenFile, cell?: CloseCell): SqlClient.SqlClient => {
  const made = cell === undefined ? f.client : f.cellClients.get(cell)
  if (made !== undefined) return made
  f.shared ??= (() => {
    const lock = connectionLock()
    lock.onIdle(() => { if (f.parked) { f.parked = false; pump(f) } })
    return { lock, connectionFor: connectionOf(f.db, lock, f.turn, joinedOf(f)) }
  })()
  const lock = f.shared.lock
  const connection = f.shared.connectionFor(cell)
  const acquirers = SqlClient.makeSqliteAcquirers({ connection: Effect.succeed(connection), semaphore: lock.permits(cell) as unknown as Semaphore.Semaphore, isTransaction: (c) => c.isTransaction() })
  // (a statement outside a transaction takes the connection knowing its SQL: a plain read, `PlainRead`, is lent it; a
  // write may join a group commit, `Joinable`)
  const each = <A>(sql: string, use: (c: typeof connection) => Effect.Effect<A, SqlError>) =>
    acquirers.borrower((c) => use(c as typeof connection)).pipe(Effect.provideService(PlainRead, plainRead(sql)), Effect.provideService(Joinable, writesOf(sql)))
  const gated = {
    ...connection,
    execute: (sql: string, params: ReadonlyArray<unknown>, t: any) => each(sql, (c) => c.execute(sql, params, t)),
    executeUnprepared: (sql: string, params: ReadonlyArray<unknown> | undefined, t: any) => each(sql, (c) => c.executeUnprepared(sql, params, t)),
    executeRaw: (sql: string, params: ReadonlyArray<unknown>) => each(sql, (c) => c.executeRaw(sql, params)),
    executeValues: (sql: string, params: ReadonlyArray<unknown>) => each(sql, (c) => c.executeValues(sql, params)),
    executeValuesUnprepared: (sql: string, params: ReadonlyArray<unknown>) => each(sql, (c) => c.executeValuesUnprepared(sql, params))
  }
  const client = Effect.runSync(SqlClient.make({
    driver: "sqlite-node",
    // (so a `Store` write knows it is made inside a transaction of this client, `StoreWrite.own`)
    transactionService: f.transaction,
    acquirer: acquirers.acquirer,
    borrower: (f) => f(gated as never),
    compiler: Statement.makeCompilerSqlite(),
    // (a transaction may join a group commit)
    transactionAcquirer: Effect.provideService(acquirers.transactionAcquirer, Joinable, true),
    onCommitFailure: acquirers.onCommitFailure,
    isTransaction: acquirers.isTransaction,
    releaseSavepoint: (name: string) => `RELEASE SAVEPOINT ${name}`,
    beginTransaction: "BEGIN IMMEDIATE",
    spanAttributes: [["db.system.name", "sqlite"]]
  }).pipe(Effect.provide(Reactivity.layer)))
  if (cell === undefined) f.client = client
  else f.cellClients.set(cell, client)
  return client
}

/**
 * The SQL client a runner's Sharding keeps its messages, runners and shard locks with, on a SQLite file (WAL mode,
 * waiting up to five seconds for another process's writer): one per file in this process, on the file's one
 * connection, which `sqliteStore` and the collector use too.
 */
export const sqliteClient = (path: string): Layer.Layer<SqlClient.SqlClient> => Layer.effect(SqlClient.SqlClient, Effect.flatMap(Effect.service(RunnerClose), (cell) => Effect.map(openFile(path), (f) => clientOf(f, cell))))

/**
 * A write of no shard refused after waiting a lease for its file (`unshardedWait`): the file's write lock was held, by
 * another process or a stalled storage, all that time. Where a runner's leases lapse by time (`Leases.timed`), a
 * process that cannot write for a lease has lost its shards anyway (its fenced writes are refused then, `Fenced`), so
 * this one is refused too rather than waiting for ever. Where every runner of the process keeps its shards for its
 * life (ticket 123), it waits, as they do.
 */
export class Stalled extends Error {
  constructor(readonly entry: string, readonly ms: number) {
    super(`stalled: the store's file stayed busy for ${ms} ms, a lease, before ${entry} could be written (the write is refused)`)
    this.name = "Stalled"
  }
}
/** The lease when no runner here says its own (`DEFAULT_LEASE`, as `shardingDefaults` sets it). */
const DEFAULT_LEASE_MS = Duration.toMillis(Duration.fromInputUnsafe(DEFAULT_LEASE))
/**
 * A write of a runner's close refused at the close's deadline (ticket 176): the close gives up what it cannot write by
 * then, and ends. Leases for life (ticket 123) let a live runner's writes wait on a busy file; a close must not, or a
 * process stopped holding the file's write lock (a debugger, SIGSTOP, a VM's freeze) holds every runner's shutdown for
 * ever. What it leaves is a dead runner's: its lease keys and its protocol mark are found gone and collected as a dead
 * runner's are, and fencing keeps a later runner's takeover safe.
 */
export class CloseGaveUp extends Error {
  constructor(readonly entry: string, readonly ms: number) {
    super(`the runner's close gave up writing ${entry}: the store's file stayed busy for the close's bound, ${ms} ms (the write is refused)`)
    this.name = "CloseGaveUp"
  }
}
/**
 * A runner's close deadline (ticket 176): one for the whole close, not one per step. Each runner (`runner`) makes one
 * cell, which its SQL client (`sqliteClient`) and its store (`sqliteStore`) capture as they are built, so every fiber
 * using them heeds it, whenever it was forked: Effect Cluster's loops, forked as the layer was built, as much as the
 * close's own work (a deadline carried in the fiber's context reached none of them). The first of the runner's
 * finalizers to run sets it (`startClose`): `host`'s, added last so it runs first, before the entity types close;
 * `runner`'s, before Effect Cluster's Sharding closes; the provider's. Past it, a statement of that client fails at
 * once, as it is asked, while it waits for the connection, and as it takes it, and a store write is refused at its
 * next try (`CloseGaveUp`): nothing more waits on another process's lock. Past it, too, a shard's release is
 * bookkeeping only, with no IO, said once per close (`leased`): Effect Cluster releases each shard in turn, and a
 * refusal per shard, each cheap, cost seconds over a runner's 300 under load. So the close ends within the deadline,
 * at most one statement in flight, which `node:sqlite` waits for synchronously (`BUSY_TIMEOUT`), and bookkeeping.
 */
interface CloseCell { at: number | undefined; ms: number; readonly expire: Set<() => void>; passed?: boolean }
const newCloseCell = (): CloseCell => ({ at: undefined, ms: 0, expire: new Set() })
/** The runner's close cell, in the runner's layer: none outside one (a client or store made alone has no deadline). */
const RunnerClose = Context.Reference<CloseCell | undefined>("shem/cluster/runner-close", { defaultValue: () => undefined })
/** Whether a fiber's work heeds the runner's close deadline: every fiber's, wherever it was forked. */
const heeds = (_cell: CloseCell, _fiber: Fiber.Fiber<unknown, unknown>): boolean => true
/** Whether `cell`'s deadline is past, for work of `fiber`. The first time it is found past, by this or by the
 *  deadline's timer, whichever comes first, is said once (`deadlinePassed`). */
const closePast = (cell: CloseCell | undefined, fiber: Fiber.Fiber<unknown, unknown>): boolean => {
  if (cell === undefined || cell.at === undefined || performance.now() < cell.at) return false
  deadlinePassed(cell)
  return heeds(cell, fiber)
}
/** The test hook's step "deadline passed", said once per close, as the deadline is first found past: a timer that
 *  fires late (a loaded event loop) says it no later than the first statement refused (ticket 457). */
const deadlinePassed = (cell: CloseCell): void => {
  if (cell.passed === true) return
  cell.passed = true
  leaseTesting()?.closeStep?.("deadline passed")
}
/** The close begun (by `by`): the deadline set, `closeWaitOf()` from now, unless set already; at it, every statement
 *  still waiting for the connection fails (`expire`). */
const startClose = (cell: CloseCell | undefined, by: string): void => {
  if (cell === undefined || cell.at !== undefined) return
  const ms = closeWaitOf()
  cell.ms = ms
  cell.at = performance.now() + ms
  leaseTesting()?.closeStep?.(`deadline set by the ${by}, ${ms} ms`)
  const t = setTimeout(() => { deadlinePassed(cell); for (const f of [...cell.expire]) f() }, ms + 1)
  ;(t as { unref?: () => void }).unref?.()
}
/** A layer whose close sets the runner's close deadline (`startClose`): built after the layers it is to close before. */
const closeStarts = (by: string): Layer.Layer<never> =>
  Layer.effectDiscard(Effect.flatMap(Effect.service(RunnerClose), (cell) => Effect.addFinalizer(() =>
    // (the test hook's hold before the deadline is set, ticket 457: none outside a test)
    Effect.andThen(Effect.suspend(() => leaseTesting()?.closeStartPause?.(by) ?? Effect.void), Effect.sync(() => startClose(cell, by))))))
/** A statement refused past the close's deadline. */
const closeRefused = (cell: CloseCell, sql: string): SqlError => {
  const e = new CloseGaveUp(`the statement ${sql.trim().slice(0, 60).replace(/\s+/g, " ")}`, cell.ms)
  return new SqlError({ reason: classifySqliteError(e, { message: e.message, operation: "execute" }) })
}
/** How long a runner's close may take (ms), from its start to its deadline: a lease, the longest of the runners'
 *  here (or the default's), whatever their rule. A runner that cannot write for a lease could not keep a timed lease
 *  either, the bound before ticket 123; a test may shorten it (`closeWait`). */
const closeWaitOf = (): number => {
  const hook = leaseTesting()?.closeWait?.()
  if (hook !== undefined) return hook
  let max = 0
  for (const l of runnerLeases.values()) max = Math.max(max, l.lease)
  return max === 0 ? DEFAULT_LEASE_MS : max
}
/** The longest a write of no shard waits for its file (ms): a lease, the longest of the runners' here (or the
 *  default's), as long as a fenced write waits at most. A process that cannot write for a lease has lost its shards
 *  anyway: the slowest storage accepted (decision 430). */
// (no bound while every runner here keeps its shards for its process's life, untimed, ticket 123: a slow file makes
// such a runner slower, and loses it nothing; a process with no runner, a caller's, keeps the lease)
const unshardedWait = (): number => {
  let max = 0, timed = false
  for (const l of runnerLeases.values()) { max = Math.max(max, l.lease); timed ||= l.timed }
  return max === 0 ? DEFAULT_LEASE_MS : timed ? max : Infinity
}
/** A `Store` write refused by fencing: the entity making it no longer holds its generation (another runner took it). */
export class Fenced extends Error {
  constructor(readonly entity: string, readonly id: string) {
    super(`fenced: ${entity} wrote ${id} after another runner took it over (the write is refused, and the entity stopped here)`)
    this.name = "Fenced"
  }
}
/**
 * Fencing (decision 428): one owner of an entity at a time, as on Cloudflare and Golem, even while a runner that lost
 * the entity's shard still runs it. A runner that stalls past its lease (a blocked event loop, a paused process) keeps
 * the entity in memory and resumes mid-turn; meanwhile another runner took the shard over and applied newer turns.
 * Effect Cluster's shard lock is a lease with no fencing token, and its owner learns it lost the lease only at its next
 * refresh, so the resumed runner's writes landed over the new owner's (the fencing test lost a turn so).
 *
 * Each shard has a generation and the runner that last took it (`shem_fence`, one row a shard: per entity, a row a
 * call, it would grow for ever, and could not be collected while the entity might still write). An activation takes
 * its shard's generation in one transaction that first reads the shard's lock and finds it held by this runner (else
 * it takes none, -1, and every write it makes is refused): the same generation if this runner took the last, else the
 * next, this runner now its taker. So the new owner's first activation on the shard, after it took the lock, moves the
 * generation past every token the old owner holds, and the old owner's writes are refused from then on. One that
 * lands before is ordered before the new owner's: nothing of the new owner's has read the shard's state yet. Every
 * `Store` write an entity makes is a compare-and-set on its token: refused, it does not land, and `Fenced` is thrown
 * (a defect), which ends the turn before it sends anything (what a turn sends is sent once its snapshot is saved) and
 * has Effect Cluster restart the entity, dropping its memory; rebuilt, it finds the lock another's and writes nothing.
 * A take that fails (the file busy past `BUSY_TIMEOUT`) fails the activation, which Effect Cluster makes again: an
 * entity never runs unfenced on a file with shard locks. Effect Cluster's own write of the turn's reply is fenced by
 * Effect Cluster: it confirms the shard lock in storage before saving a persisted reply, and a runner that lost it
 * leaves the message for the owner (`entityManager`'s `abandonFenced`).
 */
/** A runner's shard leases as this process last confirmed them: each shard's confirmation (when the transaction of
 *  the last refresh or acquire that found it this runner's began, on this process's monotonic clock), and the lease
 *  (ms). */
interface Leases {
  readonly lease: number
  readonly confirmed: Map<string, number>
  /** The shards whose generation is dead here: lapsed, found another's, released, or confirmed again after a lapse,
   *  since this runner last took one of their tokens. The next activation on one takes the next generation (a write),
   *  even if this runner took the last; until then its activations take the generation it took, from its cache. */
  readonly dead: Set<string>
  /** The generation this runner took of each shard (by an acquire, or an activation's take): what an activation takes,
   *  with no write, while the shard is held here and its generation not dead. */
  readonly tokens: Map<string, number>
  /** Whether this runner judges its runners by their processes (`lifeOf`), its identity recorded (ticket 123). */
  readonly life: boolean
  /** Whether its leases lapse by time: it cannot judge by process, or some runner of the file cannot be so judged
   *  (another namespace, no identity), which may take its shards by time. Read again at each refresh. */
  timed: boolean
}
/** Each runner's leases in this process (by its address, `host:port`), kept by `leased`. */
const runnerLeases = new Map<string, Leases>()
/** How much earlier than its lease a confirmation is taken to lapse: the lock row's time is SQLite's
 *  `CURRENT_TIMESTAMP`, whole seconds, so up to a second before the refresh began, and the expiry compares whole
 *  seconds, up to a second early; a third second for the clocks. */
const LEASE_MARGIN = 3000
/** Whether `runner` still provably holds `shard`: a confirmation not yet lapsed. True where the runner keeps no
 *  leases here (no `leased` storage: Effect's in-process test runner). */
const stillHeld = (runner: string, shard: string): boolean => {
  const l = runnerLeases.get(runner)
  if (l === undefined) return true
  const at = l.confirmed.get(shard)
  return at !== undefined && (!l.timed || performance.now() < at + l.lease - LEASE_MARGIN)
}
/** Whether `runner`'s generation of `shard` is dead here (see `Leases.dead`), forgetting it: the take that asks moves
 *  the generation on. */
const takeDead = (runner: string, shard: string): boolean => runnerLeases.get(runner)?.dead.delete(shard) ?? false
const markDead = (runner: string, shard: string): void => { runnerLeases.get(runner)?.dead.add(shard) }

// ---------------------------------------------------------------- a runner's life (ticket 123)

/**
 * On one node a shard's lease is its runner's life (ticket 123, decision on one node's leases): a runner holds what it
 * took until it releases it or its process ends, and a slow file makes it slower, never makes it fail over. Its
 * process is judged, not its renewals' times, from the identity each runner records in the file (`shem_runner`): its
 * process id, that process's start time, and the machine and process-id namespace it runs in.
 *
 * - A runner in this process is alive exactly while its lease keeping is (`runnerLeases`, its scope open): two runners
 *   in one process judge each other so, as no lock of the operating system's tells them apart.
 * - A runner in another process of the same namespace is dead exactly when no process has its id, or the process
 *   with its id started at another time (the id reused). A stopped process (a pause, SIGSTOP) is alive.
 * - Its start time is read (`ps`, or `/proc` on Linux) only on the rare path: its process id is in use but the row
 *   the judgement is about is past the lease by time. A live holder refreshing in time is judged with no read and no
 *   spawn.
 * - A runner of another namespace, or with no identity (a runner of an earlier version during a rolling deploy, or a
 *   platform that cannot say), cannot be judged: the time rule, the lease, judges it, as it judged every runner
 *   before. While any registered runner of the file is so, every runner of it keeps the time rule for itself too
 *   (`Leases.timed`), so that no runner holds past its lease a shard another may take by time.
 *
 * Safety never rests on the judgement: every write is fenced by the shard's generation, which a take moves on, so a
 * runner wrongly judged dead loses its writes (refused), never doubles them (`test/runner-life.ts` RL4). On macOS a
 * start time has whole seconds: a process id reused within the second its runner's process started is judged that
 * runner, alive, until the process using it ends: a cost in liveness, never in safety.
 */
interface Identity { readonly pid: number; readonly started: string; readonly ns: string }
const LINUX = process.platform === "linux"
/** This machine and its process-id namespace, if this platform can say. */
const namespaceOf = (): string | undefined => {
  try {
    if (LINUX) return `linux|${readFileSync("/etc/machine-id", "utf8").trim()}|${readlinkSync("/proc/self/ns/pid")}`
    if (process.platform === "darwin") {
      const m = /"IOPlatformUUID" = "([^"]+)"/.exec(execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8" }))
      return m === null ? undefined : `darwin|${m[1]}`
    }
  } catch { /* (cannot say: judged by time) */ }
  return undefined
}
/** When the process `pid` started, as this platform says it (undefined: no such process; null: it cannot say). */
const startedSync = (pid: number): string | undefined | null => {
  try {
    if (LINUX) return readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19] ?? null
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim()
    return out === "" ? undefined : out
  } catch (e) { return (e as { status?: number }).status === 1 || (e as { code?: string }).code === "ENOENT" ? undefined : null }
}
const startedOf = (pid: number): Effect.Effect<string | undefined | null> => Effect.suspend(() => {
  leaseTesting()?.started?.(pid)
  if (LINUX) return Effect.sync(() => startedSync(pid))
  return Effect.callback<string | undefined | null>((resume) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }, (error, out) => {
      if (error === null) resume(Effect.succeed(out.trim() === "" ? undefined : out.trim()))
      else resume(Effect.succeed((error as { code?: unknown }).code === 1 ? undefined : null))
    })
  })
})
let selfIdentity: Identity | undefined | null = null
/** This process's identity, read once (undefined: this platform cannot say). */
const identityHere = (): Identity | undefined => {
  if (selfIdentity !== null) return selfIdentity
  const ns = namespaceOf()
  const started = ns === undefined ? undefined : startedSync(process.pid)
  selfIdentity = ns === undefined || typeof started !== "string" ? undefined : { pid: process.pid, started, ns }
  return selfIdentity
}
/** Start times read of other processes, kept a second: a prober asks again on each acquire while a holder is slow. */
const startedSeen = new Map<number, { readonly started: string | undefined | null; readonly at: number }>()
type Life = "alive" | "dead" | "unknown"
/**
 * How a runner of this process (`self`, undefined: it judges by time) judges the runner `address`, from its row
 * (`row`, undefined: none) and whether the row the judgement is about is past the lease by time (`expired`).
 */
const lifeOf = (self: Identity | undefined, address: string, row: Identity | undefined, expired: boolean): Effect.Effect<Life> => Effect.suspend(() => {
  if (leaseTesting()?.life?.(address) === "dead") return Effect.succeed<Life>("dead")
  if (self === undefined || row === undefined || row.ns !== self.ns) return Effect.succeed<Life>("unknown")
  if (row.pid === self.pid && row.started === self.started) return Effect.succeed<Life>(runnerLeases.get(address)?.life === true ? "alive" : "dead")
  try { process.kill(row.pid, 0) } catch (e) { if ((e as { code?: string }).code === "ESRCH") return Effect.succeed<Life>("dead") }
  // (its process id is in use: by its process, unless the row is stale and the id reused; read only then)
  if (!expired) return Effect.succeed<Life>("alive")
  const seen = startedSeen.get(row.pid)
  const read = seen !== undefined && performance.now() - seen.at < 1000 ? Effect.succeed(seen.started)
    : Effect.tap(startedOf(row.pid), (started) => Effect.sync(() => { startedSeen.set(row.pid, { started, at: performance.now() }) }))
  return Effect.map(read, (started): Life => started === undefined ? "dead" : started === null ? "unknown" : started === row.started ? "alive" : "dead")
})
const RUNNER_TABLE = "create table if not exists shem_runner (address text primary key, pid integer not null, started text not null, ns text not null)"
/** The identity rows of `addresses`, by address. */
const identitiesOf = (sql: SqlClient.SqlClient, addresses: ReadonlyArray<string>): Effect.Effect<Map<string, Identity>, unknown> =>
  addresses.length === 0 ? Effect.succeed(new Map()) : Effect.map(
    sql.unsafe<{ readonly address: string; readonly pid: number | bigint; readonly started: string; readonly ns: string }>(`select address, pid, started, ns from shem_runner where address in (${addresses.map((a) => `'${a.replace(/'/g, "''")}'`).join(",")})`),
    (rows) => new Map(rows.map((r) => [r.address, { pid: Number(r.pid), started: r.started, ns: r.ns }])))
/** The test hook of the lease keeping (not API): `blockLocks()`, while true, holds back every write this process makes
 *  to the runner storage (refresh, heartbeat, registration, health, acquire, release) until it is false, as a file so
 *  busy that none completes does; `trace(line)` hears each lock operation Effect Cluster asks and what it was answered
 *  (what Sharding holds as it sees it: a refresh asks every shard it holds). */
const leaseTesting = (): { blockLocks?: () => boolean; blockRenew?: () => boolean; callIdle?: () => Duration.Input | undefined; trace?: (line: string) => void; conn?: (queue: string, lent: boolean, asked: number, given: number, order: number, fiber: Fiber.Fiber<unknown, unknown>) => void;
  /** Each connection the provider opens on a file, once its pragmas are set. */
  /** A file opened: its writing connection, and the store's reads' connection (none in memory). */
  opened?: (path: string, db: Conn, reads: import("node:sqlite").DatabaseSync | undefined) => void
  /** Every call made on a file's writing connection (`Conn`), as it is about to be made, on the loop: what tests
   *  patched `node:sqlite`'s prototypes for before the connection moved into a worker (ticket 443). A throw fails the
   *  call, as `node:sqlite`'s own would: a call made off the loop (a COMMIT) is answered with it by the worker, in its
   *  turn, the call not made (ticket 554); a function returned is called once the call has been made, if it was. */
  statement?: (call: SqlCall) => void | (() => void)
  /** How many messages one transaction of a collection deletes at most, in place of `COLLECT_CHUNK` (ticket 473). */
  collectChunk?: number
  /** The source each writing connection's worker is started from, given the provider's own (ticket 464): a test makes
   *  it fail to start, or crash, as a worker that cannot be loaded does. */
  workerSource?: (source: string) => string
  /** A script each new writing connection runs as the worker opens it, before the provider's pragmas: what a build
   *  default or a preload would make a connection start with (`test/synchronous.ts` SY5). */
  connectionStart?: string
  /** How long a synchronous call waits for its worker's answer, in place of `CONN_WAIT` (ticket 474). */
  connWait?: number
  /** A file's writing connection discarded and a fresh one opened in its place (ticket 488). */
  renewed?: (path: string) => void
  /** A stopped runner's shards released, through a fresh connection (ticket 478). */
  goneReleased?: (runner: string) => void
  /** A fiber asks for the file's connection, and waits in its queue (ticket 310). */
  asked?: (fiber: Fiber.Fiber<unknown, unknown>) => void
  /** A group's member, its statements made, waits for its answer: the group's commit (ticket 310). */
  grouped?: (fiber: unknown) => void
  /** Asked as an external call is about to send a poll of its record, before it sends it: an effect to wait on first,
   *  the poll held until it ends, or none (ticket 185: a caller held from polling, so that every poll it sent before
   *  is known, and answered, before it is stopped). */
  holdPoll?: (handle: string) => Effect.Effect<void> | undefined
  /** Asked as work lent the connection begins a pause between its tries: an effect it waits on once its pause ends,
   *  before it gives the connection back or waits to, or none (ticket 457: close-frozen's CB1 holds it until the
   *  close's deadline has passed, so its wait to give the connection back is asked then, refused as it is asked, and
   *  must still give the lender its own back; traced then as "borrower gives back past the deadline"). */
  borrowerPause?: () => Effect.Effect<void> | undefined
  /** Asked as a close is about to set its deadline (`by`: "host", "runner"): an effect the close waits on first, or
   *  none (ticket 457: close-frozen's CB1 holds the host's until its own urgent write is lent the connection, so a
   *  borrower is there before the deadline whatever the load). */
  closeStartPause?: (by: string) => Effect.Effect<void> | undefined
  /** Each statement of the SQL client as it is answered: how it ran (`path`), its fiber's id, and whether it failed. */
  answered?: (path: string, sql: string, params: ReadonlyArray<unknown>, fiber: number, ok: boolean) => void
  /** Each `Store` write as it is answered: its entry, its value (none: removed), whether made in the client's own
   *  transaction, whether the connection was then inside a transaction, whether it failed, and its fiber's id. */
  stored?: (entry: string, value: string | undefined, own: boolean, inTransaction: boolean, ok: boolean, fiber: number) => void
  /** Each time the provider acts on a value it read of the store outside an entity: a lease's value counted as a
   *  renewal (`lease seen`), an actor woken on a caller's room mark (`room woken`), a stored actor woken to send its
   *  outbox (`stored woken`); with the entry and the value read (none must be one still waiting, `Store.waiting`). */
  readActed?: (what: "lease seen" | "room woken" | "stored woken", entry: string, value: string | undefined) => void; loop?: (start: number, preEnd: number, end: number, shards: number, requests: ReadonlyArray<string>) => void
  /** A runner's life as a prober would judge it, overridden (`"dead"`: judged dead whatever its process says), and
   *  each process start time read of another process (`ps`), with its pid: the rare path (ticket 123). */
  life?: (address: string) => "dead" | undefined; started?: (pid: number) => void
  /** Ticket 465's faults: while `identityHeld(runner)` is true, that runner's identity row is not written (as a file
   *  too busy to take it); while `healthReadFails(address)` is true, the health check's read of the file about that
   *  runner fails; `pingFails(address)`, true, answers its ping as one that never came back. */
  identityHeld?: (runner: string) => boolean; healthReadFails?: (address: string) => boolean; pingFails?: (address: string) => boolean
  /** A runner's registration waiting on its identity row (ticket 465), with the runner. */
  registerWaiting?: (runner: string) => void
  /** Each acquire's take as its transaction commits: the runner and the shards it took (`test/lease-lapse.ts`, timed
   *  against a death with no read of the file). */
  acquired?: (runner: string, shards: ReadonlyArray<string>) => void
  /** Ticket 176's check: the close's deadline from its start (ms; none: a lease), and each thing a close left, as said. */
  closeWait?: () => number | undefined; closeLeft?: (said: string) => void
  /** Each step of a runner's close as it begins and ends (`"leases begin"`, `"protocol end"`, ...), for a timeline;
   *  `"deadline passed"` once, as its deadline is first found past (its timer, or a statement judged past it first),
   *  before the statements still waiting are refused. */
  closeStep?: (step: string) => void
  /** Ticket 170's check: a store write of `entry` (`value`; none, a removal) held pending, then refused once the
   *  promise it gives settles (none: written), as a write refused later is (`Stalled`), never made; a numbered run's send parked waiting for its count
   *  (`countWait`); the run, its count refused, once stopped (`countRefused`); and each send of a run (`runSent`: its
   *  id, and the fiber that hands it to the cluster, to wait for). */
  refuseWrite?: (entry: string, value: string | undefined) => Promise<void> | undefined; countWait?: (entity: string) => void
  /** Ticket 118 F2's close checks: a `ShemCall` entity's `Open` turn held while the promise given is pending, then made (CB2), or dying of its
   *  rejection, so that Effect Cluster restarts the entity (CB3). Open, not Done: Done is sent with discard, and Effect
   *  Cluster never restarts an entity for a discarded request's death. */
  holdOpen?: (handle: string) => Promise<void> | undefined
  countRefused?: (entity: string) => void; runSent?: (entity: string, id: string, fiber: Fiber.Fiber<void> | undefined) => void
  /** Ticket 118 F2's checks: a call attached to another's run (`at`, the run's entity; `listener`, the call's); a call
   *  one per key over, with how its claim was answered ("new", "running", "kept", "unconfirmed", "refused") or "left"
   *  (every caller gone); and a run's end recorded in its function's table, its sends held while the promise given is
   *  pending (none: at once). */
  fnAttached?: (at: string, listener: string) => void; fnKeyed?: (entity: string, how: string) => void
  /** Ticket 425's check: a run every caller left (`entity`'s) answering an attaching call `RunUnended`, with when it
   *  was left, when its answer was due, when it answered (at or after `due`, by the event loop's lateness), all on
   *  its runner's clock, and when the Attach was handled (`asked`: a due past the bound is then at once, ticket 457). */
  fnUnended?: (entity: string, leftAt: number, due: number, at: number, asked: number) => void
  /** A call one per key heard its own caller go (for tests: CFT12 waits for it before the run may end). */
  fnFirstGone?: (entity: string) => void
  fnRecorded?: (entity: string) => Promise<void> | undefined
  /** While true, Effect Cluster's reset of a taken shard's reads (`resetShards`) never ends, so its timeout cuts it off
   *  and the reset is lost, as on a file too busy for it (`resetMissedForTesting`, ticket 456). */
  resetMissed?: () => boolean } | undefined => (globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] as never
const traced = (runner: string, what: string, asked: ReadonlyArray<unknown>, answered?: ReadonlyArray<unknown>): void => {
  const trace = leaseTesting()?.trace
  if (trace === undefined) return
  const n = (xs: ReadonlyArray<unknown>) => xs.map((s) => String(s).replace(/^default:/, "")).join(",")
  trace(`${runner} ${what} asked=[${n(asked)}]${answered === undefined ? "" : ` answered=[${n(answered)}]`}`)
}
/** The trace of a lock operation's own statement once it ends (`what`, then how long since it was asked, from `start`,
 *  and what it found, or why it failed). */
const tracedEnd = <A, E>(runner: string, what: string, asked: ReadonlyArray<unknown>, start: number, found: (a: A) => ReadonlyArray<unknown>) => (op: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  leaseTesting()?.trace === undefined ? op : Effect.onExit(op, (exit) => Effect.sync(() => {
    const ms = Math.round(performance.now() - start)
    if (Exit.isSuccess(exit)) traced(runner, `${what} ended ${ms}ms`, asked, found(exit.value))
    else traced(runner, `${what} failed ${ms}ms (${Cause.pretty(exit.cause).split("\n")[0]!.slice(0, 120).replace(/\s+/g, " ")})`, asked)
  }))
/** A lock operation, held back while the test hook blocks lock operations (none, but in a test). */
const unblocked = <A, E>(op: Effect.Effect<A, E>): Effect.Effect<A, E> => {
  const wait: Effect.Effect<void> = Effect.suspend(() => leaseTesting()?.blockLocks?.() === true ? Effect.andThen(realSleep(100), wait) : Effect.void)
  return leaseTesting()?.blockLocks === undefined ? op : Effect.andThen(wait, op)
}

/**
 * A stopped runner's release (ticket 478): its shard locks, its registration and its identity deleted from the file at
 * `path` in one transaction, through a fresh writing connection (a worker of its own: the runner's is gone), made off
 * the loop, and tried again after a pause while it fails (the file busy, a worker that cannot start), until it is made
 * or `open()` is false (the runner closing).
 */
const releaseGone = async (path: string, runner: string, open: () => boolean): Promise<void> => {
  const q = runner.replace(/'/g, "''")
  const script = `${RUNNER_TABLE}; begin immediate; delete from cluster_locks where address = '${q}'; delete from cluster_runners where address = '${q}'; delete from shem_runner where address = '${q}'; commit`
  for (let tries = 0; open(); tries++) {
    let c: Conn | undefined
    try {
      c = await workerConn(path, BUSY_TIMEOUT)
      c.exec("pragma synchronous = full")
      c.exec("pragma fullfsync = 1")
      await c.later(script)
      console.error(`runner ${runner}'s shards, registration and identity released`)
      leaseTesting()?.goneReleased?.(runner)
      return
    } catch (e) {
      if (tries === 0) console.error(`releasing the stopped runner ${runner} failed, tried again: ${(e as Error).message}`)
    } finally {
      await c?.close().catch(() => undefined)
    }
    await new Promise((r) => setTimeout(r, Math.min(1000, 50 * 2 ** tries)))
  }
}

/**
 * Effect Cluster's runner storage (`SqlRunnerStorage`) with its lock operations answered in time.
 *
 * Effect Cluster gives a refresh of its shard locks, and the check that a shard is still held before a reply is saved,
 * its refresh interval (at most a third of the lease) to finish; one that overruns marks lock storage unhealthy, which
 * releases every shard the runner holds. On a file other processes keep busy a refresh (the runner's heartbeat, then
 * its locks: two statements, each waiting for the write lock) took up to 9.9 s (eight three-runner tests beside busy
 * loops and disk hogs), and runners at a 1 s interval dropped all their shards over and over; the runners of a test
 * never came to share them.
 *
 * Here a refresh runs in the background, with no deadline, one at a time, and is answered at once, without waiting
 * for it. Its answer is what this process has confirmed: each shard asked about whose last confirmation has not lapsed
 * (when its refresh's transaction began, holding the file's write lock, on the monotonic clock, plus the lease, less
 * `LEASE_MARGIN`). While it has not, no other runner can
 * have taken the lock (it takes only an expired one), so the answer is true however late the refresh comes. It can only
 * leave shards out: a shard is in it only if a refresh or acquire found it this runner's, and one that found it gone
 * removes it, as a release does when it begins. Once a shard's confirmation lapses with no refresh having come, it is
 * answered gone, and Effect Cluster releases it and stops its entities; Shem's store refuses any write of it from then
 * on (`stillHeld`, checked by the fenced store), so its fencing generation is dead here at once. A runner on a busy
 * file thus keeps its shards for as long as some refresh succeeds within lease − margin, 12 s at the 15 s lease, and
 * a runner that cannot refresh for that long fails over, spuriously if it was only slow, never unsafely (fencing).
 *
 * The other lock operations go the same way: `SqlRunnerStorage` gives each its own deadline of the interval, which
 * counts the wait for the file's one connection. A runner handing 100 shards to a joining one released them one
 * statement each, each given a second, on a busy file: they timed out faster than they ended, were made again, and none
 * ended for 80 s (a livelock: eight three-runner tests beside busy loops and disk hogs), while the runner's refreshes
 * queued behind them lapsed. So every lock operation here is a statement of this layer's own, made in the background,
 * with no deadline, one at a time in the order asked (`serial`), and answered within a bound:
 * - a release is forgotten here at once (its shard no longer refreshed, its writes refused) and its delete made with the
 *   releases asked meanwhile, in one statement, even across acquires asked in between (splitting the batch at each one
 *   made a delete, a commit, per acquire: on a busy file, with acquires each second, releases went one by one);
 *   answered once made or after half the interval, and never failed: a delete that fails leaves a row no refresh
 *   renews, expired within the lease;
 * - an acquire takes no shard released since it was asked (its delete may come before it in order), and one released
 *   while its transaction ran it releases again, after it, unless a later acquire asked for it; it is answered with
 *   what it took if it ends within half the interval, else with nothing; what it took later is answered by the next
 *   acquire (Effect Cluster releases what it no longer wants), but for a shard released since;
 * - a refresh of no shards (the liveness probe, and the heartbeat of a runner holding none) succeeds if a heartbeat of
 *   this runner began within lease − margin and ended, else fails, as one storage did not answer. Before any has
 *   ended (nor its registration, which writes its heartbeat), the storage owes its first answer within the same bound
 *   from when this runner first asked it for one, its registration or a heartbeat: the probe succeeds until then, and
 *   fails after, with nothing yet answered (ticket 423: it failed from the first probe, as if a heartbeat had been
 *   due since forever, and a runner 0.4 s old logged its lock storage unhealthy).
 */
// (`life`: whether this runner judges its runners by their processes, ticket 123; the tests of the time rule alone,
// `lock-ops.ts`, keep it off)
const leased = (runner: string, lease: number, interval: number, life = true, path?: string): Layer.Layer<RunnerStorage.RunnerStorage, never, RunnerStorage.RunnerStorage | SqlClient.SqlClient> =>
  Layer.effect(RunnerStorage.RunnerStorage, Effect.gen(function* () {
    const inner = yield* RunnerStorage.RunnerStorage
    const sql = yield* SqlClient.SqlClient
    const scope = yield* Effect.scope
    // (the runner's close cell: past its deadline a release is bookkeeping only, with no statement, and is said
    // once per close, not once per shard: Effect Cluster releases each shard in turn, ticket 176)
    const closeCell = yield* RunnerClose
    let pastSaid = false
    const pastDeadline = Effect.withFiber((fiber) => Effect.succeed(closePast(closeCell, fiber)))
    const sayPast = (what: string) => {
      if (pastSaid) return
      pastSaid = true
      console.error(`releasing ${what} of ${runner} refused: the runner's close passed its deadline, ${closeCell?.ms ?? 0} ms (their locks lapse within the lease; later releases of this close are refused unsaid)`)
    }
    const self = life ? identityHere() : undefined
    const leases: Leases = { lease, confirmed: new Map(), dead: new Set(), tokens: new Map(), life: false, timed: true }
    runnerLeases.set(runner, leases)
    yield* Effect.addFinalizer(() => Effect.sync(() => { if (runnerLeases.get(runner) === leases) runnerLeases.delete(runner) }))
    const seconds = Math.ceil(lease / 1000)
    // (this runner's identity, recorded before it registers, in the background until the file lets it: until then it
    // judges, and is judged, by time; with none to record, a row an earlier process at its address left is removed)
    // (and it registers only once that is written, `identified`: registered with none, a live runner is judged by its
    // heartbeat's time by every runner, and a late heartbeat drops it from every runner's assignment, its own too, its
    // shards handed on, ticket 465, decision 1068)
    const identified = Deferred.makeUnsafe<void>()
    const identityHeld = Effect.suspend(() => leaseTesting()?.identityHeld?.(runner) === true ? Effect.fail(new Error("held (a test's fault)")) : Effect.void)
    yield* Effect.forkIn(Effect.andThen(Effect.retry(Effect.andThen(Effect.andThen(identityHeld, sql.unsafe(RUNNER_TABLE)), self === undefined
      ? sql.unsafe("delete from shem_runner where address = ?", [runner])
      : Effect.andThen(sql.unsafe("insert into shem_runner (address, pid, started, ns) values (?, ?, ?, ?) on conflict(address) do update set pid = excluded.pid, started = excluded.started, ns = excluded.ns", [runner, self.pid, self.started, self.ns]),
        Effect.sync(() => { (leases as { life: boolean }).life = true }))), Schedule.spaced(1000)), Deferred.done(identified, Exit.void)), scope, { startImmediately: true })
    const whenIdentified = Effect.suspend(() => Deferred.isDoneUnsafe(identified) ? Effect.void
      : Effect.andThen(Effect.sync(() => leaseTesting()?.registerWaiting?.(runner)), Deferred.await(identified)))
    // (whether the time rule binds this runner: it cannot judge by process, or some registered runner of the file
    // cannot be judged so, which may take its shards by time; read with each refresh and heartbeat)
    const timedNow: Effect.Effect<boolean, unknown> = Effect.suspend(() => !leases.life ? Effect.succeed(true) : Effect.map(
      sql.unsafe<{ readonly n: number | bigint }>("select count(*) as n from cluster_runners r left join shem_runner i on i.address = r.address where i.address is null or i.ns != ?", [self!.ns]),
      (rows) => Number(rows[0]?.n ?? 1) > 0))
    /** How this runner judges each of `addresses` (other runners), from their identities, each row past the lease by
     *  time or not (`expired`). */
    const livesOf = (ages: ReadonlyMap<string, number>): Effect.Effect<Map<string, Life>, unknown> => Effect.gen(function* () {
      const out = new Map<string, Life>()
      if (!leases.life) { for (const a of ages.keys()) out.set(a, "unknown"); return out }
      const rows = yield* identitiesOf(sql, [...ages.keys()])
      for (const [a, age] of ages) out.set(a, yield* lifeOf(self, a, rows.get(a), age > seconds))
      return out
    })
    // (what a refresh or acquire asked at `start` found of the shards it asked about: a later finding, by when it was
    // asked, wins; a shard found this runner's is confirmed from `at`, when its transaction began, holding the file's
    // write lock: its lock row's time, written in that transaction, is no earlier. Confirmed from when it was asked, a
    // lock operation that waited its turn behind others on a busy file, or for the file, past the lease less the
    // margin, took or renewed the lock and was answered nothing: acquires after a forced release answered nothing for
    // up to 55 s, the shards held by no runner (ticket 27 under load; `test/lock-ops.ts` LO13, LO14).)
    const updated = new Map<string, number>()
    const found = (start: number, at: number, asked: ReadonlyArray<string>, held: ReadonlyArray<string>) => {
      const mine = new Set(held)
      for (const s of asked) {
        if ((updated.get(s) ?? -Infinity) > start) continue
        updated.set(s, start)
        if (mine.has(s)) {
          // (confirmed again only after its last confirmation lapsed: another runner may have taken it meanwhile, so
          // the generation this runner took is dead)
          const before = leases.confirmed.get(s)
          if (leases.timed && before !== undefined && at >= before + lease - LEASE_MARGIN) leases.dead.add(s)
          leases.confirmed.set(s, at)
        } else { if (leases.confirmed.delete(s)) leases.dead.add(s) }
      }
    }
    let lapsedSaid = false
    // (the lock operations, one at a time in the order asked: each takes the permit when asked, as it is forked)
    const serial = Semaphore.makeUnsafe(1)
    let order = 0
    const background = <A, E>(op: Effect.Effect<A, E>) => Effect.suspend(() => { order++; return Effect.forkIn(serial.withPermits(1)(unblocked(op)), scope, { startImmediately: true }) })
    // (a refresh and a heartbeat: never behind the other lock operations, nor behind the file's other work
    // (`Urgent`, `connectionLock`); a refresh only renews what this runner holds here when it begins, and a release
    // since is kept by `found`, so it may run ahead of a release or an acquire asked before it)
    const urgently = <A, E>(op: Effect.Effect<A, E>) => Effect.forkIn(Effect.provideService(unblocked(op), Urgent, true), scope, { startImmediately: true })
    /** One operation of a kind at a time: `start` forks one unless one runs, and answers the one running (or just
     *  ended: on a free file a statement ends as it is forked, so what runs is marked before the fork, cleared by it). */
    const single = <A, E>(fork: (op: Effect.Effect<A, E>) => Effect.Effect<Fiber.Fiber<A, E>> = background) => {
      let mark: object | undefined
      let current: Fiber.Fiber<A, E> | undefined
      return {
        running: () => mark !== undefined,
        start: (op: Effect.Effect<A, E>) => Effect.suspend(() => {
          if (mark !== undefined && current !== undefined) return Effect.succeed(current)
          const m = {}
          mark = m
          return Effect.tap(fork(Effect.ensuring(op, Effect.sync(() => { if (mark === m) { mark = undefined; current = undefined } }))),
            (f) => Effect.sync(() => { if (mark === m) current = f }))
        })
      }
    }
    const refreshes = single<void, never>(urgently)
    const quoted = (shards: Iterable<string>) => [...shards].map((s) => `'${s.replace(/'/g, "''")}'`).join(",")
    const persistence = (cause: unknown) => new ClusterError.PersistenceError({ cause })
    // (the start of the last heartbeat of this runner that ended: what the liveness probe answers from)
    let beat = -Infinity
    // (the start of the first write this runner asked of the storage for its life, its registration or a heartbeat:
    // what the probe answers from while no heartbeat has ended, ticket 423)
    let firstAsked = Infinity
    const heartbeats = single<void, never>(urgently)
    const heartbeat = (start: number) => Effect.suspend(() => {
      return Effect.flatMap(Effect.andThen(sql.unsafe("update cluster_runners set last_heartbeat = CURRENT_TIMESTAMP where address = ?", [runner]), timedNow),
        (timed) => Effect.sync(() => { beat = Math.max(beat, start); leases.timed = !leases.life || timed }))
    })
    // (releases asked and not yet made: made together, in one statement)
    let releases: { readonly shards: Set<string>; readonly done: Deferred.Deferred<void> } | undefined
    const releasing = (batch: NonNullable<typeof releases>) => Effect.suspend(() => {
      if (releases === batch) releases = undefined
      return sql.unsafe(`delete from cluster_locks where address = ? and shard_id in (${quoted(batch.shards)})`, [runner]).pipe(tracedEnd(runner, "release", [...batch.shards], performance.now(), () => []))
    }).pipe(Effect.tapCause((cause) => Effect.sync(() => console.error(`releasing ${batch.shards.size} shard(s) of ${runner} failed (their locks lapse within the lease): ${Cause.pretty(cause).split("\n")[0]}`))),
      Effect.ignore, Effect.ensuring(Deferred.done(batch.done, Exit.void)))
    // (shards' deletes, joined to the batch pending or made in a new one: forked now, so after whatever runs)
    const releaseLater = (shards: ReadonlyArray<string>): Effect.Effect<Deferred.Deferred<void>> => Effect.gen(function* () {
      let batch = releases
      if (batch === undefined) {
        batch = { shards: new Set(shards), done: Deferred.makeUnsafe<void>() }
        releases = batch
        yield* background(releasing(batch))
      } else for (const s of shards) batch.shards.add(s)
      return batch.done
    })
    // (an acquire running, and what acquires that ended after their answer took, for the next to answer)
    const acquires = single<void, never>()
    const late = new Set<string>()
    // (when each shard was last released, and last asked of an acquire: by call time)
    const releasedAt = new Map<string, number>()
    const askedAt = new Map<string, number>()
    // (the other runners holding any of `asked`, judged, each by its lock rows' oldest renewal: read before the
    // acquire's transaction, so a start time read (`ps`, the rare path) holds no write lock)
    const holdersJudged = (asked: ReadonlyArray<string>): Effect.Effect<Map<string, Life>, unknown> => asked.length === 0 || !leases.life ? Effect.succeed(new Map()) : Effect.flatMap(
      sql.unsafe<{ readonly address: string; readonly age: number | bigint }>(`select address, max(strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', acquired_at)) as age from cluster_locks where address != ? and shard_id in (${quoted(asked)}) group by address`, [runner]),
      (rows) => livesOf(new Map(rows.map((r) => [r.address, Number(r.age)]))))
    // (`start`: when it was asked, before it waited its turn: a release asked after wins over it; its confirmation is
    // from when its transaction began)
    const acquiringOf = (asked: ReadonlyArray<string>, start: number): Effect.Effect<ReadonlyArray<string>, unknown> => Effect.flatMap(holdersJudged(asked), (lives) => Effect.suspend(() => {
      // (a shard another runner holds is taken only if it is dead, or cannot be judged and its lock is past the lease)
      const gone = [...lives].filter(([, l]) => l === "dead").map(([a]) => a)
      const alive = [...lives].filter(([, l]) => l === "alive").map(([a]) => a)
      const holds = `address != ?${gone.length > 0 ? ` and address not in (${quoted(gone)})` : ""} and (${alive.length > 0 ? `address in (${quoted(alive)}) or ` : ""}(strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', acquired_at)) <= ${seconds})`
      // (a shard released since it was asked is not taken: a release joins whatever batch is pending, which may run
      // before this acquire; one released while its transaction runs is released again after it, below)
      const releasedSince = (s: string) => (releasedAt.get(s) ?? -Infinity) > start
      traced(runner, `acquire began ${Math.round(performance.now() - start)}ms`, asked)
      // (as SqlRunnerStorage takes locks on SQLite: each asked shard whose lock is this runner's, free, or expired)
      let began = start
      let generations = new Map<string, number>()
      return sql.withTransaction(Effect.suspend(() => {
        began = performance.now()
        generations = new Map()
        const taking = asked.filter((s) => !releasedSince(s))
        if (taking.length === 0) return Effect.succeed([] as ReadonlyArray<{ readonly shard_id: string }>)
        const values = taking.map((s) => `(${quoted([s])}, ${quoted([runner])}, CURRENT_TIMESTAMP)`).join(",")
        return Effect.gen(function* () {
          yield* sql.unsafe(`with source(shard_id, address, acquired_at) as (values ${values}) insert into cluster_locks (shard_id, address, acquired_at) select source.shard_id, source.address, source.acquired_at from source where not exists (select 1 from cluster_locks where shard_id = source.shard_id and ${holds}) on conflict(shard_id) do update set address = ?, acquired_at = CURRENT_TIMESTAMP`, [runner, runner])
          const rows = yield* sql.unsafe<{ readonly shard_id: string }>(`select shard_id from cluster_locks where address = ? and acquired_at >= datetime(CURRENT_TIMESTAMP, '-${seconds} seconds') and shard_id in (${quoted(taking)})`, [runner])
          if (rows.length === 0) return rows
          // (the fencing take of each shard taken, in this transaction, which commits anyway: its generation moves on
          // if another runner took it last, or this runner's is dead here, as an activation's take moves it; a take
          // was a commit of its own, on a loaded disk 290 ms holding the file's write lock, ticket 27 under load)
          const took = rows.map((r) => r.shard_id)
          const dead = took.filter((s) => { const before = leases.confirmed.get(s); return leases.dead.has(s) || (leases.timed && before !== undefined && began >= before + lease - LEASE_MARGIN) })
          yield* sql.unsafe("create table if not exists shem_fence (shard text primary key, taker text not null, gen integer not null)")
          yield* sql.unsafe(`update shem_fence set gen = gen + 1, taker = ? where shard in (${quoted(took)}) and (taker != ?${dead.length > 0 ? ` or shard in (${quoted(dead)})` : ""})`, [runner, runner])
          yield* sql.unsafe(`insert or ignore into shem_fence (shard, taker, gen) values ${took.map((s) => `(${quoted([s])}, ${quoted([runner])}, 1)`).join(",")}`)
          const gens = yield* sql.unsafe<{ readonly shard: string; readonly gen: number | bigint }>(`select shard, gen from shem_fence where shard in (${quoted(took)})`)
          generations = new Map(gens.map((g) => [g.shard, Number(g.gen)]))
          // (what the shard's last holder read and had not processed is read again here: its reads cleared with the
          // take, in this transaction, as Effect Cluster's `resetShards` clears them after it. That reset runs under a
          // timeout of the lock interval with its failure ignored (effect 4.1.2, Sharding.ts), so on a busy file it was
          // dropped, the shard taken anyway, and every message read by a runner that died stayed unread for ten
          // minutes: ticket 28's Run and first Input, ticket 456; `test/reset-missed.ts`)
          const messages = yield* sql.unsafe("select 1 from sqlite_master where type = 'table' and name = 'cluster_messages'")
          if (messages.length > 0) yield* sql.unsafe(`update cluster_messages set last_read = null where processed = 0 and last_read is not null and shard_id in (${quoted(took)})`)
          return rows
        })
      })).pipe(tracedEnd(runner, "acquire", asked, start, (rows) => rows.map((r) => r.shard_id)), Effect.flatMap((rows) => {
        const took = rows.map((r) => r.shard_id)
        leaseTesting()?.acquired?.(runner, took)
        found(start, began, asked, took)
        // (taken, but released while the transaction ran: released again, in a batch made after this acquire; not one a
        // later acquire asked for since, which takes it anyway)
        const again = took.filter((s) => releasedSince(s) && (askedAt.get(s) ?? start) <= start)
        // (what it took and still holds: not a shard released since it was asked, found no longer this runner's)
        const kept = took.filter((s) => leases.confirmed.get(s) === began)
        // (each kept with the generation taken: its activations take it from here, with no write)
        for (const s of kept) {
          const g = generations.get(s)
          if (g === undefined || again.includes(s)) continue
          leases.dead.delete(s); leases.tokens.set(s, g)
        }
        return Effect.as(again.length === 0 ? Effect.void : Effect.asVoid(releaseLater(again)), kept)
      }))
    }))
    // (a refresh as `SqlRunnerStorage` makes one on SQLite, the runner's heartbeat and then its locks, but with no
    // deadline: it ends when the file lets it, and what it finds is kept)
    const refreshing = (asked: ReadonlyArray<string>, start: number): Effect.Effect<void> => Effect.suspend(() => {
      // (only what this runner still holds here: a shard released is renewed no more, whatever became of its delete)
      const held = asked.filter((s) => leases.confirmed.has(s))
      // (the heartbeat and the locks in one transaction: one commit, the costly part on a slow disk; what it found kept
      // once committed)
      let began = start
      let timed = true
      return sql.withTransaction(Effect.gen(function* () {
        began = performance.now()
        yield* sql.unsafe("update cluster_runners set last_heartbeat = CURRENT_TIMESTAMP where address = ?", [runner])
        timed = yield* timedNow
        return held.length === 0 ? [] : yield* sql.unsafe<{ readonly shard_id: string }>(`update cluster_locks set acquired_at = CURRENT_TIMESTAMP where address = ? and shard_id in (${quoted(held)}) returning shard_id`, [runner])
      })).pipe(tracedEnd(runner, "refresh", held, start, (rows) => rows.map((r) => r.shard_id)), Effect.tap((rows) => Effect.sync(() => { beat = Math.max(beat, began); leases.timed = !leases.life || timed; found(start, began, held, rows.map((r) => r.shard_id)) })), Effect.ignore)
    })
    // (the file's writing connection gone (ticket 474): this runner stops. It keeps no shard from then on, and its
    // locks, its registration and its identity are deleted through a fresh connection of its own, so another runner
    // takes its shards at once, without waiting on this process, which lives on. Kept, a live process's runner kept
    // its shards for as long as it lived (ticket 123), their entities unreachable, every lock operation failing.
    // Ticket 478, decision 1078, `test/gone-runner.ts`)
    let stopped: Error | undefined
    if (path !== undefined) {
      const f = yield* openFile(path)
      let closing = false
      yield* Effect.addFinalizer(() => Effect.sync(() => { closing = true }))
      f.db.onGone((why) => {
        if (stopped !== undefined || closing) return
        stopped = why
        const now = performance.now()
        for (const s of leases.confirmed.keys()) { updated.set(s, now); releasedAt.set(s, now); leases.dead.add(s) }
        leases.confirmed.clear(); late.clear()
        console.error(`runner ${runner} stops, its connection gone (${why.message}): its shards are released through a fresh connection`)
        void releaseGone(path, runner, () => !closing)
      })
    }
    const stoppedFail = Effect.suspend(() => Effect.fail(persistence(new Error(`the runner ${runner} stopped: ${stopped!.message}`))))
    return RunnerStorage.RunnerStorage.of({
      ...inner,
      // (registering writes the runner's heartbeat, as a refresh does: held back with the lock operations, so a runner
      // whose storage stopped answering ages out of the runners the others share the shards among)
      // (and it is a heartbeat: the probe, answered at once, finds one ended once the runner has registered)
      register: (r, healthy) => Effect.suspend(() => {
        if (stopped !== undefined) return stoppedFail
        const start = performance.now()
        firstAsked = Math.min(firstAsked, start)
        return Effect.andThen(whenIdentified, Effect.tap(unblocked(inner.register(r, healthy)), () => Effect.sync(() => { beat = Math.max(beat, start) })))
      }),
      // (the runners present: each registered runner alive by its process, or, where it cannot be judged so, by its
      // heartbeat's time as `SqlRunnerStorage` reads it; a slow runner judged gone by time would drop out of every
      // runner's assignments, its own too, and its shards be handed on, ticket 123)
      getRunners: !life ? inner.getRunners : Effect.suspend(() => !leases.life ? inner.getRunners : Effect.gen(function* () {
        const rows = yield* sql.unsafe<{ readonly runner: string; readonly healthy: unknown; readonly address: string; readonly age: number | bigint }>(`select runner, healthy, address, strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', last_heartbeat) as age from cluster_runners`)
        const lives = yield* livesOf(new Map(rows.map((r) => [r.address, Number(r.age)])))
        const out: Array<[Runner.Runner, boolean]> = []
        for (const r of rows) {
          const l = lives.get(r.address)
          if (l === "dead" || (l !== "alive" && Number(r.age) >= seconds)) continue
          try { out.push([Runner.Runner.decodeSync(String(r.runner)), Boolean(Number(r.healthy))]) } catch { /* (as SqlRunnerStorage: an undecodable row skipped) */ }
        }
        return out
      }).pipe(Effect.mapError(persistence))),
      // (this runner's row removed, and with it each other runner's row no runner can find alive: dead, or, unjudged,
      // past the lease by its heartbeat; never a live runner's that is only slow)
      unregister: (address) => !leases.life ? unblocked(inner.unregister(address)) : unblocked(Effect.gen(function* () {
        yield* sql.unsafe("delete from cluster_runners where address = ?", [String(address)])
        const stale = yield* sql.unsafe<{ readonly address: string; readonly age: number | bigint }>(`select address, strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', last_heartbeat) as age from cluster_runners where strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', last_heartbeat) >= ${seconds}`)
        const lives = yield* livesOf(new Map(stale.map((r) => [r.address, Number(r.age)])))
        const gone = stale.filter((r) => lives.get(r.address) !== "alive").map((r) => r.address)
        if (gone.length > 0) yield* sql.unsafe(`delete from cluster_runners where address in (${quoted(gone)})`)
      }).pipe(Effect.mapError(persistence))),
      setRunnerHealth: (address, healthy) => unblocked(inner.setRunnerHealth(address, healthy)),
      acquire: (_address, shardIds) => Effect.gen(function* () {
        if (stopped !== undefined) return []
        const asked = [...shardIds].map(String)
        const now = performance.now()
        for (const s of asked) askedAt.set(s, now)
        if (acquires.running() || asked.length > 0) {
          const fiber = yield* acquires.start(acquiringOf(asked, now).pipe(
            Effect.tap((took) => Effect.sync(() => { for (const s of took) late.add(s) })), Effect.ignore))
          yield* Effect.timeoutOption(Fiber.await(fiber), interval / 2)
        }
        // (what acquires took and no answer has given yet: kept by this runner still)
        const took = [...late].filter((s) => stillHeld(runner, s)).map((s) => { const i = s.lastIndexOf(":"); return ShardId.make(s.slice(0, i), Number(s.slice(i + 1))) })
        late.clear()
        traced(runner, "acquire", asked, took)
        return took
      }),
      refresh: (address, shardIds) => {
        const asked = [...shardIds]
        if (stopped !== undefined) return asked.length === 0 ? stoppedFail : Effect.succeed([])
        // (the liveness probe Effect Cluster sends while lock storage is unhealthy: answered by storage itself)
        // (the liveness probe, and the heartbeat of a runner holding no shard: a lock operation like any other)
        // (answered at once, without waiting for the heartbeat or refresh it starts, whose commit is made off the loop
        // (ticket 443), so its answer is what the refreshes before it confirmed, the next one's what this one did: a
        // refresh that waited was beaten by Effect Cluster's deadline whenever the
        // event loop stalled past it, and an overrun there releases every shard the runner holds (`test/lock-ops.ts`
        // LO11); an answer made without yielding cannot be, as Effect's timeout forks the effect first and runs it at
        // once, starting its timer only if it has not ended)
        if (asked.length === 0) return Effect.gen(function* () {
          const now = performance.now()
          firstAsked = Math.min(firstAsked, now)
          yield* heartbeats.start(Effect.ignore(heartbeat(now)))
          // (none ended yet: from the first answer asked, ticket 423)
          const since = beat === -Infinity ? firstAsked : beat
          if (leases.timed && performance.now() >= since + lease - LEASE_MARGIN) return yield* Effect.fail(persistence(new Error(beat === -Infinity
            ? `no heartbeat or registration of ${runner} ended within ${lease - LEASE_MARGIN} ms of its first`
            : `no heartbeat of ${runner} ended within ${lease - LEASE_MARGIN} ms`)))
          return []
        })
        const names = asked.map(String)
        return Effect.gen(function* () {
          yield* refreshes.start(refreshing(names, performance.now()))
          const lapsed = names.filter((s) => leases.confirmed.has(s) && !stillHeld(runner, s))
          for (const s of lapsed) leases.dead.add(s)
          if (lapsed.length > 0 && !lapsedSaid) { lapsedSaid = true; console.error(`lease lapsed at ${new Date().toISOString()}: ${runner} confirmed none of ${lapsed.length} shard(s) within ${lease - LEASE_MARGIN} ms of its last refresh; they are released, and their writes refused`) }
          if (lapsed.length === 0) lapsedSaid = false
          const kept = asked.filter((s) => stillHeld(runner, String(s)))
          traced(runner, "refresh", asked, kept)
          return kept
        })
      },
      release: (_address, shardId) => Effect.gen(function* () {
        const s = String(shardId)
        const now = performance.now()
        traced(runner, "release", [s])
        leases.confirmed.delete(s); leases.dead.add(s); updated.set(s, now); releasedAt.set(s, now); late.delete(s)
        // (joined to the batch pending, even one made before an acquire still to run: that acquire takes no shard
        // released since it was asked, and releases again one released while it ran, so none is left held unrenewed)
        if (yield* pastDeadline) { sayPast("its shards"); return }
        const done = yield* releaseLater([s])
        yield* Effect.timeoutOption(Deferred.await(done), interval / 2)
      }),
      releaseAll: (_address) => Effect.gen(function* () {
        const now = performance.now()
        traced(runner, "releaseAll", [...leases.confirmed.keys()])
        for (const s of leases.confirmed.keys()) { updated.set(s, now); releasedAt.set(s, now); leases.dead.add(s) }
        leases.confirmed.clear(); late.clear()
        if (yield* pastDeadline) { sayPast("every shard"); return }
        const fiber = yield* background(sql.unsafe("delete from cluster_locks where address = ?", [runner]).pipe(tracedEnd(runner, "releaseAll", [], now, () => []),
          Effect.tapCause((cause) => Effect.sync(() => console.error(`releasing every shard of ${runner} failed (their locks lapse within the lease): ${Cause.pretty(cause).split("\n")[0]}`))), Effect.ignore))
        yield* Effect.timeoutOption(Fiber.await(fiber), interval)
      })
    })
  }))

/** Effect Cluster's runner health for `runner`: another runner is alive as its process is (`lifeOf`), and only one
 *  that cannot be judged so is pinged, as `RunnerHealth.layerPing` pings every runner (ticket 123). */
const lifeHealth = (runner: string, lease: number): Layer.Layer<RunnerHealth.RunnerHealth, never, Runners.Runners | SqlClient.SqlClient> =>
  Layer.effect(RunnerHealth.RunnerHealth, Effect.gen(function* () {
    const pinger = yield* RunnerHealth.makePing
    const ping = { isAlive: (address: RunnerAddress.RunnerAddress) => leaseTesting()?.pingFails?.(`${address.host}:${address.port}`) === true ? Effect.succeed(false) : pinger.isAlive(address) }
    const sql = yield* SqlClient.SqlClient
    const seconds = Math.ceil(lease / 1000)
    // (each runner's identity as last read: a read of the file that fails says nothing of a runner's life, so it is
    // judged by the identity it last had, by its process, never by a ping alone, which a busy runner may miss: judged
    // dead, a live runner is marked unhealthy and dropped from every runner's assignment, ticket 465, decision 1069)
    const known = new Map<string, Identity>()
    return RunnerHealth.RunnerHealth.of({
      isAlive: (address) => Effect.suspend(() => {
        const key = `${address.host}:${address.port}`
        if (runnerLeases.get(runner)?.life !== true) return ping.isAlive(address)
        return Effect.gen(function* () {
          if (leaseTesting()?.healthReadFails?.(key) === true) return yield* Effect.fail(new Error("the file's read failed (a test's fault)"))
          const ages = yield* sql.unsafe<{ readonly age: number | bigint }>(`select strftime('%s', CURRENT_TIMESTAMP) - strftime('%s', last_heartbeat) as age from cluster_runners where address = ?`, [key])
          const rows = yield* identitiesOf(sql, [key])
          const row = rows.get(key)
          if (row !== undefined) known.set(key, row)
          return yield* lifeOf(identityHere(), key, row, Number(ages[0]?.age ?? Infinity) > seconds)
        }).pipe(Effect.catchCause(() => { const row = known.get(key); return row === undefined ? Effect.succeed<Life>("unknown") : lifeOf(identityHere(), key, row, true) }),
          Effect.flatMap((l) => l === "unknown" ? ping.isAlive(address) : Effect.succeed(l === "alive")))
      })
    })
  }))
/** For tests: Effect Cluster's runner health as `runner` judges it (`lifeHealth`), over the file's SQL client and
 *  Effect Cluster's `Runners` (ticket 465). */
export const lifeHealthForTesting = lifeHealth
/** The tests' handle on the lease keeping (not API): `leased(runner, lease, interval)`, over a `SqlRunnerStorage` and
 *  the file's SQL client (`test/lock-ops.ts`). */
/** For tests: this process's identity as a runner records it, and a process's start time as a prober reads it. */
export const identityForTesting = (): Identity | undefined => identityHere()
export const startedForTesting = startedSync
/** For tests: whether `runner`'s leases in this process lapse by time (`Leases.timed`), and whether it judges by
 *  process (`Leases.life`); undefined if it keeps none here. */
export const leaseModeForTesting = (runner: string): { readonly timed: boolean; readonly life: boolean } | undefined => {
  const l = runnerLeases.get(runner)
  return l === undefined ? undefined : { timed: l.timed, life: l.life }
}
export const leasedForTesting = (runner: string, lease: number, interval: number, life = false) => leased(runner, lease, interval, life)
/** The tests' handle on urgent work (not API): an Effect run with it set takes the file's connection as a refresh
 *  does (`test/lock-ops.ts`). */
/** For tests: how long a statement of the SQL client waits for another process's lock (`run`). */
export const busyTimeoutForTesting = BUSY_TIMEOUT
/** For tests: while `missed()` is true, Effect Cluster's reset of the reads of each shard this process's runners take
 *  never ends, so its timeout drops it, as a file too busy for it does (ticket 456). Never set outside a test. */
/** Tests only: each writing connection's worker started from `source(theProvider's)` (ticket 464). */
export const workerSourceForTesting = (source: ((source: string) => string) | undefined): void => {
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { workerSource?: (source: string) => string }
  if (source === undefined) delete hooks.workerSource
  else hooks.workerSource = source
}
export const resetMissedForTesting = (missed: () => boolean): void => {
  const hooks = ((globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] ??= {}) as { resetMissed?: () => boolean }
  hooks.resetMissed = missed
}
/** For tests: a connection of their own to a store's file, as a writer to it: its busy timeout 0, so a write that
 *  meets the file's lock waits by `whenFreeForTesting`, never in SQLite's busy handler on the event loop. */
export const writerForTesting = (path: string): import("node:sqlite").DatabaseSync => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const db = new DatabaseSync(path)
  db.exec("pragma busy_timeout = 0")
  return db
}
/** For tests: a write of their own to a store's file, kept to the rule the store's own writes keep for a held lock
 *  (decisions 1031 and 1054, `pump`): tried at once and, each time it meets another writer's lock, tried again after
 *  `BUSY_PAUSE` ms in which the event loop runs, waiting in the file's turn (`Turn`), until it is made. It never fails
 *  for the lock. A write is retried only in autocommit: inside an open transaction a BUSY is refused, for the
 *  transaction's owner to roll back, so a test's transaction begins immediate (`transactionWhenFreeForTesting`). The
 *  connection is one of `writerForTesting`'s (busy timeout 0). Since ticket 443 the store's commits are made in a
 *  worker, so a test's write on the main thread can meet the lock of a runner in its own process, as another
 *  process's would. */
export const whenFreeForTesting = <A>(db: import("node:sqlite").DatabaseSync, write: () => A): Promise<A> => new Promise<A>((resolve, reject) => {
  let turn: Turn | undefined
  const attempt = () => {
    try { const a = write(); turn?.took(); turn?.close(); resolve(a) } catch (e) {
      if (!isBusy(e) || db.isTransaction) { turn?.close(); return reject(e) }
      turn ??= turnOf(db.location() ?? "")
      turn.waiting()
      setTimeout(attempt, BUSY_PAUSE)
    }
  }
  attempt()
})
/** For tests: a transaction of their own on a store's file, begun immediate when the lock is free
 *  (`whenFreeForTesting`), `body` run in it, then committed; rolled back if `body` throws. */
export const transactionWhenFreeForTesting = <A>(db: import("node:sqlite").DatabaseSync, body: () => A): Promise<A> =>
  whenFreeForTesting(db, () => db.exec("begin immediate")).then(() => {
    try { const a = body(); db.exec("commit"); return a } catch (e) { if (db.isTransaction) db.exec("rollback"); throw e }
  })
export const urgentForTesting = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.provideService(effect, Urgent, true)
/** For tests: `effect` as a read of the read loop of the runner `runner` names (`Ahead`, ticket 179). */
export const aheadForTesting = <A, E, R>(effect: Effect.Effect<A, E, R>, runner: object): Effect.Effect<A, E, R> => Effect.suspend(() => Effect.provideService(effect, Ahead, { runner, read: {} }))

const FENCE = Symbol.for("shem/cluster/fence")
interface Fencing {
  /** The generation of `shard`, if this runner (`runner`, as Effect Cluster's lock rows name it) holds its lock now
   *  (moved on if another runner took the last); -1 if another does (every write then refused); undefined where there
   *  are no shard locks (no SQL runner on the file). */
  readonly take: (shard: string, runner: string, dead: boolean) => Effect.Effect<number | undefined>
  /** The store as `entity`, on `shard`, holding `token` writes it: each write a compare-and-set on the shard's
   *  generation. */
  readonly store: (entity: string, shard: string, token: number, runner: string) => ShemProvider.Store["Service"]
}

/**
 * A `Store` in a SQLite file several processes share (Node's `node:sqlite`, in WAL mode, waiting up to five seconds
 * for another process's writer), on the file's one connection in this process (see `sqliteClient`), and fenced on a
 * runner (see `Fenced`).
 */
// (its tables made as a write of no shard, `storeWrite`: in turn, waiting for another process's write lock without
// blocking the event loop and until the file is free. Made at once with the busy timeout, a store started while another
// runner held the lock longer died "database is locked" as it was built: in ticket27 under load, 2 copies of 8 so,
// before their first call, `test/store-busy.ts` SB-9)
export const sqliteStore = (path: string): Layer.Layer<ShemProvider.Store> => Layer.effect(ShemProvider.Store, Effect.flatMap(Effect.service(RunnerClose), (cell) => Effect.flatMap(openFile(path), (f) => Effect.map(Effect.orDie(storeWrite(f, cell, SCHEMA_ENTRY, undefined, () => {
  f.db.exec("create table if not exists shem_actors (id text primary key, snapshot text not null, created integer, active integer)")
  f.db.exec("create table if not exists shem_runtime (k text primary key, v text not null)")
  f.db.exec("create table if not exists shem_fence (shard text primary key, taker text not null, gen integer not null)")
  // (each entry's first and last write's times, ticket 65, set by the statement that writes it)
  stampColumns(f.db)
  // (submitted calls' deadlines, by shard: `DueIndex`, ticket 32)
  f.db.exec("create table if not exists shem_due (handle text primary key, shard text not null, until integer not null)")
  f.db.exec("create index if not exists shem_due_shard_until on shem_due (shard, until)")
})), () => {
  // (writes on the file's writing connection, each prepared as it is first made: in a write's transaction, never while
  // a commit is being made, `Conn`; reads on the store's reads' connection, which sees what is committed, and the
  // overlay what is not, `overlaid`)
  const db = { prepare: (sql: string): ConnStatement => { let made: ConnStatement | undefined; const s = () => made ??= f.db.prepare(sql); return { run: (...a) => s().run(...a), all: (...a) => s().all(...a), get: (...a) => s().get(...a), columns: () => s().columns(), setReadBigInts: (on) => s().setReadBigInts(on), setReturnArrays: (on) => s().setReturnArrays(on) } } }
  const reads = f.reads ?? { prepare: (sql: string) => f.db.prepare(sql) }
  const put = db.prepare("insert into shem_actors (id, snapshot, created, active) values (?, ?, ?, ?) on conflict(id) do update set snapshot = excluded.snapshot, active = excluded.active")
  const times = reads.prepare("select created, active from shem_actors where id = ?")
  const get = reads.prepare("select snapshot from shem_actors where id = ?")
  // (read in a write's transaction, as it was when it is compared: a swap's, `swapped`)
  const getHere = db.prepare("select snapshot from shem_actors where id = ?")
  const all = reads.prepare("select id from shem_actors")
  const del = db.prepare("delete from shem_actors where id = ?")
  const putClients = db.prepare("insert into shem_runtime (k, v) values ('clients', ?) on conflict(k) do update set v = excluded.v")
  const getClients = reads.prepare("select v from shem_runtime where k = 'clients'")
  // (a fenced write: one statement, so the generation it compares is the one it writes under)
  const putFenced = db.prepare("insert into shem_actors (id, snapshot, created, active) select ?, ?, ?, ? where (select gen from shem_fence where shard = ?) = ? on conflict(id) do update set snapshot = excluded.snapshot, active = excluded.active")
  const delFenced = db.prepare("delete from shem_actors where id = ? and (select gen from shem_fence where shard = ?) = ?")
  const genOf = db.prepare("select gen from shem_fence where shard = ?")
  const putDue = db.prepare("insert into shem_due (handle, shard, until) values (?, ?, ?) on conflict(handle) do update set shard = excluded.shard, until = excluded.until")
  const delDue = db.prepare("delete from shem_due where handle = ?")
  // (the marks of many shards read in one statement a chunk of them, through the index by shard and deadline,
  // `shem_due_shard_until`: a statement a shard made a sweep's arm 600 reads on the default 300 shards, measured in
  // ticket 32's lockstall recount, for nothing due; handoff 10b. Each statement is prepared once for each chunk size
  // it is asked with, and kept: the held shards' count gives at most two sizes at a time, the full chunk and the rest.)
  const prepared = new Map<string, { readonly all: (...a: Array<any>) => Array<unknown> }>()
  const statement = (sql: string) => { let s = prepared.get(sql); if (s === undefined) { s = reads.prepare(sql); prepared.set(sql, s) } return s }
  const dueOf = (shards: ReadonlyArray<string>) => statement(dueSql(shards.length))
  const firstOf = (shards: ReadonlyArray<string>) => statement(firstSql(shards.length))
  // (the marks and unmarks not yet committed, by handle, from the overlay: the reads' connection sees only what is
  // committed, ticket 443; a mark's value there is its shard and deadline)
  const DUE_ENTRY = "\u0000due/"
  const pendingDue = (): Map<string, { readonly shard: string; readonly until: number } | undefined> => {
    const m = new Map<string, { readonly shard: string; readonly until: number } | undefined>()
    for (const [entry, o] of f.overlay) if (entry.startsWith(DUE_ENTRY)) {
      const [shard, until] = o.value === undefined ? [] : JSON.parse(o.value) as [string, number]
      m.set(entry.slice(DUE_ENTRY.length), shard === undefined ? undefined : { shard, until: until! })
    }
    return m
  }
  const due: DueIndex = {
    // (in the store's order of writes, under an entry no actor id names)
    mark: (handle, shard, until) => storeWrite(f, cell, `${DUE_ENTRY}${handle}`, JSON.stringify([shard, until]), () => { putDue.run(handle, shard, until) }),
    unmark: (handle) => storeWrite(f, cell, `${DUE_ENTRY}${handle}`, undefined, () => { delDue.run(handle) }),
    // (each chunk's first marks due, earliest first: as many as are skipped or not yet committed, and `limit` more, so
    // its first `limit` not skipped are among them; the chunks' merged, with the marks not yet committed, by deadline,
    // then the first `limit`)
    due: (shards, now, limit, skip) => {
      const pending = pendingDue()
      const found: Array<{ readonly handle: string; readonly shard: string; readonly until: number }> = []
      for (const part of chunksOf(shards))
        for (const r of dueOf(part).all(...part, now, limit + skip.size + pending.size) as Array<{ handle: string; shard: string; until: number | bigint }>)
          if (!skip.has(r.handle) && !pending.has(r.handle)) found.push({ handle: r.handle, shard: r.shard, until: Number(r.until) })
      if (pending.size > 0) {
        const held = new Set(shards)
        for (const [handle, m] of pending) if (m !== undefined && !skip.has(handle) && held.has(m.shard) && m.until <= now) found.push({ handle, shard: m.shard, until: m.until })
      }
      found.sort(byDeadline)
      return found.slice(0, limit).map((r) => ({ handle: r.handle, shard: r.shard }))
    },
    // (each chunk's first marks by deadline, through the index: as many as are skipped or not yet committed, and one
    // more; the earliest of the chunks' and of the marks not yet committed)
    earliest: (shards, skip) => {
      const pending = pendingDue()
      let at: number | undefined
      for (const part of chunksOf(shards)) {
        for (const r of firstOf(part).all(...part, skip.size + pending.size + 1) as Array<{ handle: string; until: number | bigint }>) {
          if (skip.has(r.handle) || pending.has(r.handle)) continue
          const until = Number(r.until)
          if (at === undefined || until < at) at = until
          break
        }
      }
      if (pending.size > 0) {
        const held = new Set(shards)
        for (const [handle, m] of pending) if (m !== undefined && !skip.has(handle) && held.has(m.shard) && (at === undefined || m.until < at)) at = m.until
      }
      return at
    }
  }
  // (a swap: one statement each, so the comparison and the change are one against every process on the file)
  const insertIfAbsent = db.prepare("insert into shem_actors (id, snapshot, created, active) values (?, ?, ?, ?) on conflict(id) do nothing")
  const updateIf = db.prepare("update shem_actors set snapshot = ?, active = ? where id = ? and snapshot = ?")
  const deleteIf = db.prepare("delete from shem_actors where id = ? and snapshot = ?")
  const swapped = (id: string, expected: string | undefined, next: string | undefined): boolean =>
    expected === undefined ? (next === undefined ? getHere.get(id) === undefined : insertIfAbsent.run(id, next, Date.now(), Date.now()).changes > 0)
      : (next === undefined ? deleteIf.run(id, expected) : updateIf.run(next, Date.now(), id, expected)).changes > 0
  const base: ShemProvider.Store["Service"] = {
    save: (id: string, snap: string) => storeWrite(f, cell, id, snap, () => { const now = Date.now(); put.run(id, snap, now, now) }),
    stamps: (id: string) => stampsOf(times.get(id) as { created?: number | null; active?: number | null } | undefined),
    remove: (id: string) => storeWrite(f, cell, id, undefined, () => { del.run(id) }),
    // (in the file's write queue, as every write: a swap that finds the entry otherwise changes nothing, and answers false)
    swap: (id: string, expected: string | undefined, next: string | undefined) =>
      Effect.flatMap(Effect.exit(storeWrite(f, cell, id, next, () => { if (!swapped(id, expected, next)) throw new NotSwapped() }, undefined, true)), (x) =>
        Exit.isSuccess(x) ? Effect.succeed(true) : Cause.squash(x.cause) instanceof NotSwapped ? Effect.succeed(false) : Effect.failCause(x.cause)),
    load: (id: string) => overlaid(f, id, () => (get.get(id) as { snapshot?: string } | undefined)?.snapshot),
    ids: () => {
      const ids = new Set((all.all() as Array<{ id: string }>).map((r) => r.id))
      // (an entry of the store's own, its clients or its tables, `\0…`, is no actor's)
      for (const [entry, o] of f.overlay) if (!entry.startsWith("\u0000")) { if (o.value === undefined) ids.delete(entry); else ids.add(entry) }
      return [...ids]
    },
    saveClients: (json: string) => storeWrite(f, cell, CLIENTS_ENTRY, json, () => { putClients.run(json) }),
    loadClients: () => overlaid(f, CLIENTS_ENTRY, () => (getClients.get() as { v?: string } | undefined)?.v),
    waiting: (id: string) => waitingOf(f, id)
  }
  const refused = (entity: string, id: string): never => {
    const e = new Fenced(entity, id)
    console.error(e.message)
    throw e
  }
  // (each runner's generation of each shard it took here, `${runner}\0${shard}`: an activation on a shard this runner
  // still holds, its generation not dead, takes it from here, with no write. A take was a write transaction on every
  // activation, made in Effect Cluster's message read loop (which builds an entity before it reads on), and on a busy
  // file each waited for another process's write lock: in ticket 27 under load 223 takes took 1.6 s at the median and
  // 31 s at most, the loop polling once in 5 to 15 s. The generation it answers is the one it took while the shard has
  // stayed this runner's since: anything after which another runner may have taken it (a lapse, a release, a lock
  // found another's, a confirmation that came after the last one lapsed) leaves the generation dead, `found`, and the
  // next take makes the write again, moving it on. `test/lock-ops.ts` LO15 to LO17.)
  const tokens = new Map<string, number>()
  const fencing: Fencing = {
    take: (shard, runner, force) => {
      const client = clientOf(f, cell)
      const key = `${runner}\u0000${shard}`
      const dead = takeDead(runner, shard) || force
      const leases = runnerLeases.get(runner)
      if (!dead && leases !== undefined && stillHeld(runner, shard)) {
        const token = leases.tokens.get(shard) ?? tokens.get(key)
        if (token !== undefined) return Effect.succeed(token)
      }
      tokens.delete(key); leases?.tokens.delete(shard)
      return Effect.orDie(client.withTransaction(Effect.gen(function* () {
        const locks = yield* client.unsafe("select 1 from sqlite_master where type = 'table' and name = 'cluster_locks'")
        if (locks.length === 0) return undefined
        const lock = yield* client.unsafe<{ readonly address: string }>("select address from cluster_locks where shard_id = ?", [shard])
        if (lock[0]?.address !== runner) return -1
        // (in an upsert's `set`, a bare column is the row's value before it: the generation moves on if another took it)
        // (and moves on if this runner's generation of it is dead here: lapsed, lost or released since)
        const next = yield* client.unsafe<{ readonly gen: number | bigint }>("insert into shem_fence (shard, taker, gen) values (?, ?, 1) on conflict(shard) do update set gen = case when taker = excluded.taker and ? = 0 then gen else gen + 1 end, taker = excluded.taker returning gen", [shard, runner, dead ? 1 : 0])
        return Number(next[0]!.gen)
      }))).pipe(
        Effect.tap((token) => Effect.sync(() => { if (token !== undefined && token > 0) tokens.set(key, token) })),
        // (a take that fails leaves the generation dead, for the next to move on)
        Effect.onError(() => Effect.sync(() => { if (dead) markDead(runner, shard) })))
    },
    // (a write is refused, before it is tried, once this runner's lease of the shard has lapsed here: `stillHeld`)
    store: (entity, shard, token, runner) => {
      const lapsedOf = (entity: string, id: string) => () => stillHeld(runner, shard) ? undefined : new Fenced(entity, id)
      return {
        ...base,
        save: (id: string, snap: string) => storeWrite(f, cell, id, snap, () => { const now = Date.now(); if (!stillHeld(runner, shard) || putFenced.run(id, snap, now, now, shard, token).changes === 0) refused(entity, id) }, lapsedOf(entity, id)),
        remove: (id: string) => storeWrite(f, cell, id, undefined, () => {
          if (!stillHeld(runner, shard)) refused(entity, id)
          if (delFenced.run(id, shard, token).changes > 0) return
          const now = (genOf.get(shard) as { gen?: number | bigint } | undefined)?.gen
          if (now === undefined || Number(now) !== token) refused(entity, id)
        }, lapsedOf(entity, id))
      }
    }
  }
  const together: Together = (body) => { f.held++; try { body() } finally { if (--f.held === 0) pump(f) } }
  const soon: Together = (body) => { f.held++; f.soonIssuing++; try { body() } finally { f.soonIssuing--; if (--f.held === 0) setImmediate(() => pump(f)) } }
  return Object.assign(base, { [FENCE]: fencing, [DUE]: due, [TOGETHER]: together, [SOON]: soon })
}))))

/**
 * A socket runner of the cluster, with its storage: `Sharding` (messages,
 * runners and shard locks in SQLite, through `sqliteClient`) and Shem's
 * `Store` in the same file, on its one connection in this process. Under `provider`, it runs Shem actors;
 * `host` puts them together.
 */
/** A port: an integer from 1 to 65535. */
const refusePort = (where: string, port: unknown): void => {
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${where}: port ${shown(port)} is not a port (an integer from 1 to 65535)`)
}
const refuseHost = (where: string, key: string, host: unknown): void => {
  if (host != null && (typeof host !== "string" || host === "")) throw new Error(`${where}: ${key} ${shown(host)} is not a host name (a non-empty string)`)
}
/** A runner's options checked: the SQLite file a non-empty string; `runner` an object with a port and host names. */
const refuseRunner = (where: string, options: { readonly sqlite?: unknown; readonly runner?: unknown }): void => {
  if (typeof options.sqlite !== "string" || options.sqlite === "") throw new Error(`${where}: sqlite ${shown(options.sqlite)} is not a file name (a non-empty string)`)
  const r = options.runner as { host?: unknown; port?: unknown; listenHost?: unknown } | undefined
  if (r === null || typeof r !== "object" || Array.isArray(r)) throw new Error(`${where}: runner ${shown(r)} is not an object ({ port, host?, listenHost? })`)
  refuseUnknownKeys(`${where}: runner`, r, ["host", "port", "listenHost"])
  refusePort(`${where}: runner`, r.port)
  refuseHost(`${where}: runner`, "host", r.host)
  refuseHost(`${where}: runner`, "listenHost", r.listenHost)
}
/** `RunnerOptions.midCallBound` (ms), or undefined when unset: a duration greater than zero. */
const midCallBoundOption = (where: string, bound: unknown): number | undefined => {
  if (bound == null) return undefined
  const d = Duration.fromInput(bound as Duration.Input)
  const ms = Option.isSome(d) ? Duration.toMillis(d.value) : Number.NaN
  if (!(ms > 0 && ms <= END_KEPT)) throw new Error(`${where}: midCallBound ${shown(bound)} is not a duration greater than zero and at most ${END_KEPT / 60_000} minutes (an end is kept that long for a caller away)`)
  return ms
}
/** How long a processed message is kept by default (`RunnerOptions.retention`). */
const RETENTION = 60 * 60_000
/** A retention: a duration of zero or more. */
const retentionOf = (where: string, retention: unknown): number => {
  if (retention == null) return RETENTION
  const d = Duration.fromInput(retention as Duration.Input)
  const ms = Option.isSome(d) ? Duration.toMillis(d.value) : Number.NaN
  if (!(ms >= 0)) throw new Error(`${where}: retention ${shown(retention)} is not a duration of zero or more`)
  return ms
}
/**
 * The message storage's collector: Effect Cluster keeps every message, and its reply, in SQLite once processed (its id
 * is how a message sent again is dropped), so the tables only grew (ticket 10). Each runner deletes the messages
 * processed more than `retention` ago, with their replies, a few times per `retention` (at most once a minute); a
 * message not yet processed (one due later, one a runner is applying) is never touched. A message's id is a snowflake,
 * whose high bits are the time it was made (Effect's Clock, `Snowflake.layerGenerator`). A sweep never waits for another
 * process's write lock: it begins with no busy timeout, so while another process writes it fails at once and the next
 * sweep tries again. (With the busy
 * timeout, `node:sqlite` waited synchronously: a sweep behind another runner's lock stopped the whole runner, lease
 * refreshes included, for up to 5 s; ticket 27 under load, `test/store-busy.ts` SB-5.)
 */
/** For tests only: how many collections this process has run (`collectOnce`), counted as each begins. */
export const collectionsForTesting = { runs: 0 }
/**
 * One collection, at `now` (ms since the epoch): the messages processed before `now - retention`, by their ids'
 * snowflake time, deleted with their replies. `"made"`; or why it was not: the SQL client's transaction open on this
 * same connection (`"transaction"`), or SQLite's error (the tables not made yet, another process writing), and the
 * runner's next collection is the next try (none is made again here). Time is its parameter, so a test runs one at a
 * time it chooses (`collectOnceForTesting`).
 */
const collectOnce = (db: Conn, now: number, retention: number): Promise<string> => {
  collectionsForTesting.runs++
  // (a commit of this process being made: tried at the next collection)
  if (db.busy()) return Promise.resolve("a commit being made")
  if (db.isTransaction) return Promise.resolve("transaction")
  const before = Snowflake.make({ timestamp: Math.max(Snowflake.constEpochMillis, now - retention), machineId: 0 as never, sequence: 0 })
  const why = (e: unknown) => e instanceof Error ? e.message : String(e)
  // (a chunk of the oldest messages at a time, each in a transaction of its own, until one deletes fewer than a chunk:
  // its pages are kept in memory until its commit (`cache_spill` off, ticket 473), so one transaction for them all
  // held every page of every message past its retention, after a long stop the whole table)
  const chunk = leaseTesting()?.collectChunk ?? COLLECT_CHUNK
  const oldest = "select id from cluster_messages where processed = 1 and id < ? order by id limit ?"
  const one = (): Promise<string> => {
    let deleted = 0
    db.exec("pragma busy_timeout = 0")
    try {
      db.exec("begin immediate")
      db.prepare(`delete from cluster_replies where request_id in (${oldest})`).run(before, chunk)
      deleted = Number(db.prepare(`delete from cluster_messages where id in (${oldest})`).run(before, chunk).changes)
    } catch (e) {
      rollbackOrDiscard(db, "rollback")
      return Promise.resolve(why(e))
    } finally { if (!db.busy()) db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT}`) }
    // (its commit made off the loop, ticket 443)
    // (the next chunk once no commit of this process is being made; with the SQL client's transaction open, at the
    // next collection, as a collection waits out that transaction)
    return db.later("commit", () => { rollbackOrDiscard(db, "rollback") }).then(() => deleted < chunk ? "made" : next(), (e: unknown) => why(e))
  }
  const next = (): Promise<string> => db.busy() ? db.idle().then(next) : db.isTransaction ? Promise.resolve("made in part: the SQL client's transaction open") : one()
  return one()
}
/** How many messages one transaction of a collection deletes at most (`collectOnce`): its memory is their pages. */
const COLLECT_CHUNK = 1000
/** A runner's collector: `collectOnce` at the wall clock's time, a few times per `retention` (at most once a minute). */
const collector = (path: string, retention: number): Layer.Layer<never> => Layer.effectDiscard(Effect.flatMap(openFile(path), (f) => Effect.acquireRelease(Effect.sync(() => {
  const timer = setInterval(() => { void collectOnce(f.db, Date.now(), retention) }, Math.max(100, Math.min(60_000, retention / 4)))
  timer.unref()
  return timer
}), (timer) => Effect.sync(() => { clearInterval(timer) }))))
/** The tests' handle on the message storage's collector (not API): `collector(path, retention)` (`test/store-busy.ts`). */
export const collectorForTesting = collector
/**
 * For tests only: one collection on the file at `path`, at `now`, as a runner's collector makes it (`collectOnce`),
 * once no commit of this process is being made (its commits are made off the loop, ticket 443: a write answered may
 * still be landing; the runner's own collector tries at its next collection instead).
 */
export const collectOnceForTesting = (path: string, now: number, retention: number): Effect.Effect<string> =>
  Effect.scoped(Effect.flatMap(openFile(path), (f) => {
    const made = (): Promise<string> => f.db.busy() ? f.db.idle().then(made) : collectOnce(f.db, now, retention)
    return Effect.promise(made)
  }))

/**
 * Whether any message on `shardIds` is unprocessed and due at `now`, as Effect Cluster's message read finds them: its
 * SQLite query (effect 4.1.2 `cluster/SqlMessageStorage.ts`, `getUnprocessedMessagesForDialect`'s `orElse`, lines
 * 495 to 511), the same conditions on `cluster_messages` (its `LEFT JOIN` of the last reply drops no row, and its
 * `ORDER BY` and `LIMIT` none of a first), with no write: a plain read (`PlainRead`), outside any transaction.
 * `test/pre-read.ts` checks it against Effect Cluster's own read, over every class of table state.
 */
const anyUnprocessed = (sql: SqlClient.SqlClient, shardIds: ReadonlyArray<string>, now: number) =>
  Effect.map(sql.unsafe<{ readonly one: number }>(`SELECT 1 AS one
    FROM cluster_messages m
    WHERE m.shard_id IN (${shardIds.map(() => "?").join(",")})
    AND NOT EXISTS (
      SELECT 1 FROM cluster_replies
      WHERE request_id = m.request_id
      AND (kind = 0 OR acked = 0)
    )
    AND processed = 0
    AND (m.last_read IS NULL OR m.last_read < DATETIME('now', '-10 minute'))
    AND (m.deliver_at IS NULL OR m.deliver_at <= ?)
    LIMIT 1`, [...shardIds, now]), (rows) => rows.length > 0)
/** A request Effect Cluster's message storage keeps unprocessed that may be a kept call (`keptMessages`). */
interface KeptMessage {
  readonly entityType: string
  readonly entityId: string
  readonly tag: string
  /** its payload's id (a timer's id, for `DeliverLater` and `RunAt`: ticket 71) */
  readonly id?: string
  /** its payload's wire, as Shem sent it (JSON) */
  readonly wire: string
  /** when it is to be delivered (ms), for one sent at a time */
  readonly deliverAt: number | null
  /** when it was made (ms): its message id's time (a snowflake's) */
  readonly made: number
}
/**
 * The requests on `cluster_messages` that may be calls Shem keeps for later (ticket 67): of Shem's actors' entities
 * (`Shem/<actor>`: `Deliver`, `DeliverLater`) and its functions' (`ShemFn`: `Run`, `RunAt`), not yet processed and not
 * answered (no reply that ends them, as `anyUnprocessed` reads it). Read natively, not mirrored (decision 496), with
 * effect 4.1.2's table as `cluster/SqlMessageStorage.ts` makes it: `kind` 0 a request, `payload` its payload's JSON (for
 * these, `{id, wire, at?}`), `deliver_at` its time, `id` a snowflake (its time in its high bits). The schema is
 * `@stability unstable`: this read, and `anyUnprocessed`, are the provider's only ones of it, and change with effect.
 * A plain read, outside any transaction; a file whose tables are not made yet keeps nothing.
 */
const keptMessages = (db: { readonly prepare: (sql: string) => { readonly all: () => Array<unknown> } }): ReadonlyArray<KeptMessage> => {
  let rows: Array<{ id: string; entity_type: string; entity_id: string; tag: string; payload: string | null; deliver_at: number | null }>
  try {
    rows = db.prepare(`SELECT CAST(m.id AS TEXT) AS id, m.entity_type, m.entity_id, m.tag, m.payload, m.deliver_at
      FROM cluster_messages m
      WHERE m.processed = 0 AND m.kind = 0
      AND (m.entity_type LIKE 'Shem/%' OR m.entity_type = 'ShemFn')
      AND m.tag IN ('Deliver', 'DeliverLater', 'Run', 'RunAt')
      AND NOT EXISTS (SELECT 1 FROM cluster_replies WHERE request_id = m.request_id AND kind = 0)`).all() as typeof rows
  } catch (e) {
    if (/no such table/.test(String(e))) return []
    throw e
  }
  const out: Array<KeptMessage> = []
  for (const r of rows) {
    let payload: { id?: unknown; wire?: unknown }
    try { payload = JSON.parse(r.payload ?? "null") ?? {} } catch { continue }
    if (typeof payload.wire !== "string") continue
    out.push({ entityType: r.entity_type, entityId: r.entity_id, tag: r.tag, ...(typeof payload.id === "string" ? { id: payload.id } : {}), wire: payload.wire, deliverAt: r.deliver_at === null ? null : Number(r.deliver_at),
      made: Snowflake.timestamp(Snowflake.Snowflake(BigInt(r.id))) })
  }
  return out
}
/** For tests: the read of the kept calls' messages (`keptMessages`). */
export const keptMessagesForTesting = keptMessages

/**
 * Effect Cluster's message storage on the file, its read of unprocessed messages made only once a plain read
 * (`anyUnprocessed`) finds one. Its read is one write transaction, its `SELECT` and the `UPDATE` claiming what it found
 * together (`BEGIN IMMEDIATE` on this client), even when it finds nothing; each runner's read loop makes one every
 * poll (500 ms), and on a busy file each waited behind the other writes queued for the connection, each waiting for
 * another process's lock: in ticket 27 under load an empty read took 0.7 s at the 90th percentile and 18.6 s at most,
 * and the loop polled once in 5 to 15 s. The plain read is lent the connection while a write pauses between its tries,
 * and reads only what is committed; when it finds a message, Effect Cluster's read is made as before, reading again
 * under the write lock, so what it claims is unchanged. An empty answer misses only a message committed after the
 * plain read, as a read made just before that commit did: the next poll finds it (`test/lock-ops.ts` LO19). A read of
 * given addresses (an entity's) is made as before.
 */
const messageStorage = Layer.effect(MessageStorage.MessageStorage, Effect.gen(function* () {
  const encoded = yield* SqlMessageStorage.makeEncodedStorage()
  return yield* MessageStorage.makeEncoded(preReading(encoded, yield* SqlClient.SqlClient))
})).pipe(Layer.provide(Snowflake.layerGenerator), Layer.provide(SqlMessageStorage.layerMigrations({})))
const preReading = (encoded: MessageStorage.Encoded, sql: SqlClient.SqlClient, self: object = {}): MessageStorage.Encoded => ({
  ...encoded,
  // (the test hook only: a reset that never ends, cut off by Effect Cluster's timeout, ticket 456)
  resetShards: (shardIds) => Effect.suspend(() => leaseTesting()?.resetMissed?.() === true ? Effect.never : encoded.resetShards(shardIds)),
  unprocessedMessages: (shardIds, now, options) => {
    const loop = leaseTesting()?.loop
    // (the test hook's account of each read of the loop: when it began, when its pre-read ended, when it ended, and
    // the requests it answered, or how it failed)
    let preEnd: number | undefined
    const pre = loop === undefined ? anyUnprocessed(sql, shardIds, now) : Effect.ensuring(anyUnprocessed(sql, shardIds, now), Effect.sync(() => { preEnd = performance.now() }))
    const read = options?.addresses !== undefined || shardIds.length === 0
      ? encoded.unprocessedMessages(shardIds, now, options)
      : Effect.flatMap(ClusterError.PersistenceError.refail(pre), (any) => any ? encoded.unprocessedMessages(shardIds, now, options) : Effect.succeed([]))
    // (its reads go ahead as this storage's, its runner's: `self`, one per runner, ticket 179)
    if (loop === undefined) return Effect.suspend(() => Effect.provideService(read, Ahead, { runner: self, read: {} }))
    return Effect.provideService(Effect.suspend(() => {
      const start = performance.now()
      return Effect.onExit(read, (exit) => Effect.sync(() => loop(start, preEnd ?? start, performance.now(), shardIds.length, Exit.isSuccess(exit)
        ? exit.value.map((r) => String((r as { envelope: { requestId?: string; id?: string } }).envelope.requestId ?? (r as { envelope: { id?: string } }).envelope.id))
        : [`FAILED:${Exit.hasInterrupts(exit) ? "interrupted" : Cause.pretty(exit.cause).split("\n")[0]!.slice(0, 60).replace(/[\s,]+/g, "_")}`])))
    }), Ahead, { runner: self, read: {} })
  }
})
/** For tests: the plain read of whether a message is unprocessed and due (`anyUnprocessed`), and the storage made with it. */
export const preReadForTesting = { anyUnprocessed, preReading }

export const runner = (options: RunnerOptions): Layer.Layer<Sharding.Sharding | MessageStorage.MessageStorage | ShemProvider.Store, unknown> => {
  refuseNonObject("runner", options)
  refuseRunner("runner", (options ?? {}) as never)
  const retention = retentionOf("runner", options.retention)
  const midCall = midCallBoundOption("runner", options.midCallBound)
  const address = RunnerAddress.make(options.runner.host ?? "localhost", options.runner.port)
  const listen = options.runner.listenHost != null ? Option.some(RunnerAddress.make(options.runner.listenHost, options.runner.port)) : Option.none()
  const shardingConfig = { ...shardingDefaults, ...options.sharding, runnerAddress: Option.some(address), runnerListenAddress: listen }
  // (the storage `storage: "sql"` makes, with the runner's lock refreshes answered in time: `leased`)
  const lease = Duration.toMillis(Duration.fromInputUnsafe(shardingConfig.shardLockExpiration ?? "15 seconds"))
  // (the runner's close cell, one per build: its SQL client, its store and its provider heed its one deadline, ticket 176)
  const closeCell = Layer.effect(RunnerClose, Effect.sync(newCloseCell))
  const interval = Math.min(Duration.toMillis(Duration.fromInputUnsafe(shardingConfig.shardLockRefreshInterval ?? "1 second")), lease / 3)
  // (a runner keeps a shard for the lease less `LEASE_MARGIN` since its last refresh began: a shorter lease keeps none)
  if (lease <= LEASE_MARGIN + interval) throw new Error(`runner: sharding.shardLockExpiration of ${lease} ms is too short: a runner keeps a shard for the lease less ${LEASE_MARGIN} ms since its last lock refresh began, so the lease must exceed ${LEASE_MARGIN} ms and the refresh interval (${interval} ms) together`)
  const storage = Layer.merge(
    messageStorage.pipe(Layer.provide(NodeCrypto.layerDigest)),
    leased(`${address.host}:${address.port}`, lease, interval, true, options.sqlite).pipe(Layer.provide(Layer.orDie(SqlRunnerStorage.layer)))
  ).pipe(Layer.provide(Layer.orDie(ShardingConfig.layerFromEnv(shardingConfig))))
  // (as `NodeClusterSocket.layer` with storage "byo" builds it, but with the runners' health judged by their
  // processes where it can be, `lifeHealth`: Effect Cluster's ping, which a runner on a slow file can miss, judges
  // only those that cannot be, ticket 123)
  const cluster = Layer.provide(SocketRunner.layer, [NodeClusterSocket.layerSocketServer, NodeClusterSocket.layerClientProtocol]).pipe(
    Layer.provide(lifeHealth(`${address.host}:${address.port}`, lease).pipe(Layer.provide(Runners.layerRpc), Layer.provide(NodeClusterSocket.layerClientProtocol))),
    Layer.provide(ShardingConfig.layerFromEnv(shardingConfig)),
    Layer.provide(RpcSerialization.layerSchemaBinary()),
    Layer.provideMerge(storage),
    Layer.provide(sqliteClient(options.sqlite)),
    Layer.provide(closeCell)
  )
  // (the close's deadline set before Effect Cluster's Sharding closes: built after it, so closed before it, ticket 176)
  const closed = closeStarts("runner").pipe(Layer.provide(closeCell), Layer.provideMerge(cluster))
  // (the mid-call bound, if set, for the provider on this runner: `MidCallBound`)
  // (and the read of the calls its message storage keeps, for `shem calls`: `KeptMessages`)
  const kept = Layer.effect(KeptMessages, Effect.map(openFile(options.sqlite), (f) => () => keptMessages(f.reads ?? f.db)))
  return Layer.mergeAll(closed, sqliteStore(options.sqlite).pipe(Layer.provide(closeCell)), collector(options.sqlite, retention), kept, closeCell, Layer.succeed(RunnerName, `${address.host}:${address.port}`), midCall === undefined ? Layer.empty : Layer.succeed(MidCallBound, midCall)) as never
}

// ---------------------------------------------------------------- host

/** An HTTP port answering as Shem's `Http.handler` does, for every served actor type. */
// (`inspection`: the inspection routes' verifier, decision 496, as `Http.handler`'s; without it they answer 403)
export interface HttpOptions { readonly port: number; readonly host?: string; readonly inspection?: Http.Verifier }

/** A fetch handler served by Node's HTTP server (the body streams both ways). */
const listen = (handle: (request: Request) => Promise<Response>, options: HttpOptions) => Effect.acquireRelease(Effect.callback<Server>((resume) => {
  const server = createServer((req, res) => {
    // (from the path alone: an absolute-form target or an odd Host header would make no URL, decision 249)
    let url: URL
    // (appended to an origin, not resolved against one: a path starting `//` is a path, not a host, decision 250)
    const path = (req.url ?? "/").replace(/^[a-z]+:\/\/[^/]*/i, "") || "/"
    try { if (!path.startsWith("/")) throw new Error("not a path"); url = new URL(`http://localhost${path}`) } catch { res.writeHead(400).end(); return }
    // (without the connection's own headers, both ways, RFC 9110 7.6.1: shem's `hop-by-hop`, ticket 509)
    const headers = endToEndRequestHeaders(req.headers)
    const abort = new AbortController()
    res.on("close", () => { if (!res.writableFinished) abort.abort() })
    const hasBody = req.method !== "GET" && req.method !== "HEAD"
    let request: Request
    try { request = new Request(url, { method: req.method ?? "GET", headers, signal: abort.signal, ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}) } as RequestInit) }
    catch { res.writeHead(400).end(); return }
    handle(request).then(async (response) => {
      res.writeHead(response.status, endToEndHeaders(response.headers))
      // (written as the client takes it: the next chunk is read from the body only once the socket has drained, so a
      // slow client holds the stream back, as `Http.handler` takes an element only as its body is read; written at once,
      // Node buffered without bound what the client had not taken, and the call's producer never waited)
      if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        if (res.destroyed) break
        if (!res.write(chunk)) await new Promise<void>((resume) => { const go = () => { res.off("drain", go); res.off("close", go); resume() }; res.on("drain", go); res.on("close", go) })
      }
      res.end()
    }).catch((e) => { if (!res.headersSent) res.writeHead(500); res.end(String(e)) })
  })
  // (an idle connection closed only once idle: a request sent on it as its timeout ran is read, not reset, ticket 117)
  guardKeepAlive(server)
  server.once("error", (e) => resume(Effect.die(e)))   // (a port in use, say)
  server.listen(options.port, options.host ?? "0.0.0.0", () => resume(Effect.succeed(server)))
}), (server) => Effect.callback<void>((resume) => { server.closeAllConnections(); server.close(() => resume(Effect.void)) }))

/**
 * A runner hosting these actors: the cluster's runner (`runner`), this
 * provider, the actors hosted with their functions, and (with `http`) an
 * HTTP port answering as `Http.handler` does, so `Http.provider` or any
 * HTTP client reaches them through any runner.
 *
 *     Layer.launch(ShemCluster.host({ actors: [counter, desk], functions: price,
 *       sqlite: "cluster.db", runner: { port: 34431 }, http: { port: 8080 } })).pipe(NodeRuntime.runMain)
 *
 * Every runner of a cluster hosts the same actors and functions: an
 * actor type, or a function, is reached on whichever runner the cluster
 * places it. So `host` refuses, at the type level, actors whose functions
 * `functions` does not implement, or that create or call an actor type not
 * hosted here, as Cloudflare's and Golem's do; and an actor type listed
 * twice.
 */
/** The evidence `ShemProvider.host` provides for these actors. */
type Hosted<As extends ReadonlyArray<AnyActorImpl>> = Layer.Success<ReturnType<typeof ShemProvider.host<As>>>
export const host = <const As extends ReadonlyArray<AnyActorImpl>>(
  // `functions`: every function the actors call (`Fn.implement` Layers, needing at most the runner's store, as
  // `ClaudeAgent.storeSessions` does, decision 254)
  // (what the runner gives its functions: the store, sharding, and this provider, decision 269)
  options: HostOptions<As, ShemProvider.Store | Sharding.Sharding | ShemProvider.ShemProvider, unknown> & RunnerOptions & { readonly http?: HttpOptions },
  // every actor type of the cluster is hosted by every runner: the actor types they create or call must be hosted here
  ..._check: HostedTogether<ActorsRequired<As> | ActorTypesCalled<As> | DeclaredRequirements<As> | Relabelled<As>>) => {   // (and a loop harness's tool checks)
  // (a key it does not read is refused, as Cloudflare's `host` does, decisions 285, 286)
  if (options === undefined) throw new Error("host: no options (actors, sqlite and runner are required)")
  refuseNonObject("host", options)
  refuseUnknownKeys("host", options, ["actors", "functions", "sqlite", "runner", "sharding", "retention", "midCallBound", "http"])
  // (each value of the right type, refused naming its option: a port of NaN, -1, 0 or Infinity was taken, and a port or
  // host of another type failed with "Schema validation failed", naming neither, pass 109)
  if (!Array.isArray(options.actors)) throw new Error(`host: actors ${shown(options.actors)} is not a list of implementations`)
  for (const a of options.actors as ReadonlyArray<unknown>) if (!isImplementation(a as never)) throw new Error(`host: actors holds ${(a as { definition?: { name?: string }; name?: string } | null)?.definition?.name ?? (a as { name?: string } | null)?.name ?? shown(a)}, which is not an implementation Actor.implement made of the definition it names`)
  if (options.functions != null && !Layer.isLayer(options.functions)) throw new Error(`host: functions ${shown(options.functions)} is not a Layer (Fn.implement's, merged)`)
  refuseRunner("host", options)
  retentionOf("host", options.retention)
  midCallBoundOption("host", options.midCallBound)
  if (options.http !== undefined) {
    if (options.http === null || typeof options.http !== "object" || Array.isArray(options.http)) throw new Error(`host: http ${shown(options.http)} is not an object ({ port, host? })`)
    refuseUnknownKeys("host: http", options.http, ["port", "host", "inspection"])
    if (options.http.inspection != null && typeof options.http.inspection !== "function") throw new Error(`host: http: inspection ${shown(options.http.inspection)} is not a verifier (Http.bearer, say)`)
    refusePort("host: http", options.http.port)
    refuseHost("host: http", "host", options.http.host)
  }
  const actors = options.actors as unknown as ReadonlyArray<ActorImpl<any, any, any, any>>
  for (const a of options.actors) if (!isImplementation(a)) throw new Error(`host: ${a.definition?.name ?? "an actor"} is not an implementation Actor.implement made of the definition it names`)
  // an actor type is hosted once (a second implementation would never run)
  if (new Set(actors.map((a) => a.definition.name)).size !== actors.length) throw new Error(`host: an actor type is listed twice (${actors.map((a) => a.definition.name).join(", ")})`)
  const functions = (options.functions ?? Layer.empty) as Layer.Layer<never>
  const hostedLayer = (ShemProvider.host as (...impls: ReadonlyArray<unknown>) => Layer.Layer<never, never, ShemProvider.ShemProvider>)(...actors).pipe(Layer.provide(functions))
  const http = options.http
  // (the functions too, at POST /fn/<name>, as `Http.handler` serves them: every function `functions` implements; only
  // the actors were, so a function's calls and its `triggerAt` through `Http.provider` found no route, ticket 21)
  const front = http === undefined ? Layer.empty : Layer.effectDiscard(Effect.gen(function* () {
    const ctx = yield* Effect.context<never>()
    const served = [...ctx.mapUnsafe].filter(([k]) => k.startsWith("shem/fn/")).map(([, f]) => (f as FunctionService).definition)
    const handle = yield* (Http.handler as (...ds: ReadonlyArray<unknown>) => Effect.Effect<Http.Handler, never, ShemProvider.ShemProvider>)(...actors.map((a) => a.definition), ...served,
      ...(http.inspection == null ? [] : [{ inspection: http.inspection }]))
    yield* listen(handle, http)
  })).pipe(Layer.provide(functions))
  // (the close's deadline set first, before the hosted entity types close: built last, so closed first, ticket 176)
  const layer = closeStarts("host").pipe(Layer.provideMerge(Layer.merge(hostedLayer, front)), Layer.provideMerge(provider), Layer.provideMerge(runner(options)))
  // an actor type listed twice (only one would run): the result is not the Layer (checked in the result, not the
  // arguments, so a generic helper's names, not known there, still serve; it throws, too)
  // (with the hosted actors' evidence, as `host` gives it: Effect code on this runner uses them, decision 248)
  return layer as unknown as [TwiceHosted<As>] extends [never] ? Layer.Layer<Hosted<As> | ShemProvider.ShemProvider | Sharding.Sharding | MessageStorage.MessageStorage | ShemProvider.Store, unknown>
    : { readonly "an actor type is listed twice": TwiceHosted<As> }
}
