/**
 * Shem on Golem: the Golem provider, inside a Golem component.
 *
 * Golem runs one invocation per agent at a time and recovers agents
 * itself, so Shem maps onto it like this (decision 145):
 *
 * - **An actor is an agent** (`Shem<Name>`, id `{ key }`) with one method,
 *   `deliver(wire)`, that runs one wire through the actor's host and returns
 *   at once; it never blocks, so a parked invocation never blocks the agent.
 *   The host's whole state (engine tree and routes) is the agent's
 *   snapshot.
 * - **Messages between actors are triggers** (fire and forget) of
 *   `deliver`; timers are scheduled `deliver`s.
 * - **Functions run in worker agents** (`ShemFunction`, one per call,
 *   keyed by its handle), so a long call never blocks its actor; the worker
 *   triggers the answer back. A function whose definition carries
 *   `meta.golem.retry` (a Golem `Retry.NamedPolicy`) runs under that policy
 *   (`Retry.withPolicy`), so Golem's host retries its transient failures as
 *   the definition says; Shem's own `Policy` retries typed failures inside.
 * - **External callers wait in a waiter agent** (`ShemCall`, ephemeral, one
 *   per call): it sends the invocation with an inbox of the call's own
 *   (`ShemInbox`, keyed by the call's handle) as its reply-to, and polls that
 *   inbox, as the router does, for the elements (in order) and the end, each
 *   wait well under Golem's 60 s for an ephemeral agent; it then closes the
 *   inbox, which deletes itself, and Golem ends the waiter (Invariant Q, step
 *   2e).
 * - **The HTTP router** (`http`) sends each request's invocation itself, with
 *   the caller's idempotency key, and polls its inbox for its elements
 *   (streaming each as it comes) and its end (handed to the inbox, not to
 *   a promise of the router's: its agent is ephemeral, and completing a
 *   promise it owned once its caller had gone hung the actor, ticket 26;
 *   nor does the router await one: Golem traps an ephemeral agent whose
 *   wait lasts 60 s, however long its response takes); the inbox
 *   interrupts the invocation
 *   if the router stops polling (its caller gone). It creates actors (an
 *   `init` wire to a `create:` key) and keeps submitted invocations: a
 *   receipt's record is the call's inbox, kept, holding its elements and its
 *   end (which the actor hands it, as to any call's inbox), polled by each
 *   re-attached caller, whose first look goes through the actor's agent,
 *   which admits it to the record (Invariant Q); a waker of the record's own
 *   brings its deadline, and it deletes itself once its readers have left.
 *   It serves functions too (`/fn/<name>`, each call in a worker agent), and
 *   the actor types other components host that `remote` lists. A call with
 *   `Prefer: respond-async` is sent and answered 202; with `Trigger-At` too,
 *   it is a Golem scheduled invocation (a function's of a new worker agent,
 *   an actor method's of its agent's `deliver`), kept until it runs.
 * - **An actor agent that holds no actor** (an id never created, looked up or
 *   called) has itself deleted, as a helper is.
 * - **A function's implementation** uses the whole client API in its worker,
 *   as an outside caller does: a promise for each call's end, its inbox for
 *   elements, an `init` for a creation, a kept inbox for a submission.
 * - **A function's `triggerAt`** (made in a worker) is kept in a timer agent,
 *   `timers-<i>` (decision 599): an entry in its state (`arm`, listed by
 *   `timedLook`), then its `run` scheduled by Golem at the call's time, which
 *   removes the entry and runs the call; a cancel removes the entry first.
 * - **Helper agents are deleted** once their call ends, through Golem's REST
 *   API (`cleanup`), by an ephemeral reaper agent.
 *
 * Recovery, retries and durability are Golem's (decision 141): Shem keeps no
 * log of its own here.
 */
/**
 * Shem's `Budget` over Golem quota tokens: spending `amount` of a resource
 * reserves it on the environment's quota resource of that name (declared
 * in `golem.yaml`, `resourceDefaults`) and commits it; a rejected
 * reservation is `BudgetExceeded`. Provide it to function implementations
 * hosted here (it uses the Golem host services the worker has). Golem has
 * no read of what is left, so `remaining` is `None`. Amounts are whole
 * units (quota tokens count in integers): a fraction is rounded up.
 */
// (it needs Golem's QuotaClient, which `host` provides function Layers: provided elsewhere, it does not compile;
// the SDK does not export the service's type, but its quota operations carry it)
export type QuotaClient = Effect.Services<ReturnType<typeof Quota.commit>>
export const budget: Layer.Layer<Budget.Budget, never, QuotaClient> = Layer.effect(Budget.Budget, Effect.map(Effect.context<QuotaClient>(), (host) => ({
  // (a negative or non-finite amount is a defect, as `Budget.memory` refuses it; not a refused spend)
  spend: (resource: string, amount: number) => !Number.isFinite(amount) || amount < 0 ? Effect.die(new Error(`Budget.spend: ${amount} is not an amount`)) : Effect.scoped(Effect.gen(function* () {
    const units = BigInt(Math.ceil(amount))
    const token = yield* Quota.acquireQuotaToken(resource, units)
    const reservation = yield* Quota.reserve(token, units)
    yield* Quota.commit(reservation, units)
  })).pipe(
    Effect.catchTag("FailedReservationError", () => Effect.fail(new Budget.BudgetExceeded({ resource, requested: amount, remaining: Option.none() }))),
    Effect.catchTag("QuotaHostError", (e) => Effect.die(e)),
    Effect.provideContext(host as never)
  ) as Effect.Effect<void, Budget.BudgetExceeded>,
  remaining: () => Effect.succeed(Option.none())
})))

/** `host`'s `cleanup` from the environment: Golem's REST API at `SHEM_GOLEM_API_URL`, with the token
 *  `SHEM_GOLEM_API_TOKEN` (set them in `golem.yaml`'s component `env`). Either one unset is an error that names it,
 *  which `host` raises when an agent starts (ticket 32). */
export const cleanupFromEnv = (): { readonly url: string; readonly token: string } => {
  const url = process.env.SHEM_GOLEM_API_URL, token = process.env.SHEM_GOLEM_API_TOKEN
  const unset = [...(url ? [] : ["SHEM_GOLEM_API_URL"]), ...(token ? [] : ["SHEM_GOLEM_API_TOKEN"])]
  if (unset.length > 0) throw new Error(`cleanupFromEnv: ${unset.join(" and ")} ${unset.length > 1 ? "are" : "is"} not set (Golem's REST API ${url ? "token" : unset.length > 1 ? "URL and token" : "URL"}, in golem.yaml's component env)`)
  return { url: url!, token: token! }
}
/** Marks, on `globalThis`, that a `host` in this module read its `cleanup` as its agent started (ticket 32): the deploy
 *  probe (src/deploy-probe.ts) answers it, so the tests see that Golem gives an agent `GOLEM_AGENT_ID` when its module
 *  loads, where the refusal is made. A global, not an export, so that the probe builds against an earlier provider too
 *  (test.sh's earlier revision). */
export const CLEANUP_READ_AT_START = Symbol.for("shem-golem/cleanup-read-at-start")
/** The read itself, on `globalThis`, for the deploy probe to make as it starts (a global, as above). */
export const READ_CLEANUP = Symbol.for("shem-golem/read-cleanup")

declare module "shem/meta" {
  interface Function {
    /** On Golem: the host retry policy a function's calls run under (a function's only: an actor's
     *  methods run in its agent, decision 278). */
    readonly golem?: { readonly retry?: Retry.NamedPolicyInput }
  }
}
import { Cause, Context, Data, Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Redacted, Ref, Schema, Scheduler, Scope, Semaphore, Stream } from "effect"
import { defineAgent, defineConfig, Http, HttpRouter, method, Oplog, Principal, Quota, Retry, Snapshot, WitTypes } from "@golemcloud/effect-golem"
// (every awaited host call after an actor turn's sign of life, if one is under way: src/turn-beat.ts, decision 776)
import { Agents, hostStep, Reflection, TurnBeat } from "./turn-beat.js"
import { HttpRouter as Routes, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Budget, Http as ShemHttp, Idempotency, ShemProvider, Timer } from "shem"
import { ATTACH_BOUND, CALLER_LEASE, CALLER_RENEW, END_KEPT, ActorHost, SnapshotUndecodable, runUnendedWords, unavailableExit, notStartedExit, unconfirmedExit, unavailableOf, unavailableFields, notStartedFields, unconfirmedFields, type UnavailableFields, callInput, canonicalId, canonicalKey, executeCall, fingerprint, fnKey, fromJson as decodeJson, hasRoom, issuesOf, keyIssuesOf, isImplementation, keyOfSegment, makeRegistry, mapExit, otherFunctions, respelled, mayBeLeftOut, methodOf, takesNothingOf, toJson as encodeJson, receiptNotFound, receiptRetentionOption, checkTableBounds, DEFAULT_TABLE_BOUNDS, type TableBounds, maxReceiptRetentionOption, retentionFor, checkRetentions } from "shem/provider"
import { channelCall, effectCall } from "shem/internal/forms"
import { endStatus, unavailableEnd, type EndJson } from "shem/internal/end-status"
import type { InvocationPort } from "shem/internal/forms"
import { arrive } from "shem/internal/heard"
import type { InOrder } from "shem/internal/heard"
import { testTimesVariable, traceVariable } from "./cards.js"
import * as GolemContext from "golem:api/context@1.5.0"
import * as GolemHost from "golem:api/host@1.5.0"
import { readFrom } from "./input-trim.js"
// (what one sender holds of a callee's input, unapplied, and when to ask how far it has applied: ticket 111)
import { inputMeter } from "./input-meter.js"
import { endedBy, thereBy } from "./metadata-read.js"
import { pollWithin as pollAsked, type PollAnswer } from "./poll-within.js"
import { refuseToOf as refuseToOfWire } from "./refuse-to.js"
import { GATE_RECHECK, gateOf, type GateRead, type GateReader } from "./deploy-gate.js"
import { actorTag } from "./actor-tag.js"
import { BODIES as B, defectText, Envelope, FIXED, PROTOCOL, readRefused, Refused, RefusedNotice, refusedText, RefuseTo, SlotAt, TYPED } from "./wire-bodies.js"
import { begun as callBegun, ended as callEnded, mayRelease, type InFlight } from "./owned-gate.js"
import { mayFree, settled as slotSettled, word as slotWord } from "./pool-slot.js"
import { IN_RUN_CAP, nextGap, tellAfter, watchArmed as armedIn } from "./watch-pace.js"
import type { ActorDefinitionBase, ActorId, ActorImpl, AnyActorImpl, Address, DeclaredRequirements, Definition, FunctionService, HostSnapshot, Relabelled, HostedTogether, HostOptions, Signature, Transport, Wire, WireExit } from "shem/provider"
import { refuseUnknownKeys } from "shem/internal/function"
import { agentGone as isAgentGone, bodied, pageRest, type PageEntry } from "./oplog-page.js"
import { claimStep } from "./claim-step.js"
import { beginTurn, makeTurn, missed, misses, turnScoped } from "./turn-scoped.js"
import { actorsBody, inspectionGate, inspectionPath, inspectionVerifierOf, isKey, methodsBody, modesBody, notHosted, pageFrom, pageOf, permissionsBody } from "shem/provider"
import type { ListedActor, ListedCall } from "shem/provider"
import { actorTimedCalls, callPageFrom, callsOf, keeperTimedCalls, keptCall, openCalls, submittedCall } from "shem/provider"
import { inspectedOf } from "shem/provider"
import { SHEM_KEY } from "shem/provider"
import { historyOfOplog, historyPageFrom, historyQueryOf, oplogDocumentOfRest, queuedCallsOfOplog, type OplogDocument } from "shem/provider"
import { cancelledOf, cancelPathOf, endJsonOf, NOT_SUBMITTED, type CancelPath } from "shem/provider"
import { freshTimerId, SHEM_TIMER, TIMER_CANCELLED, TIMER_NOT_PENDING, timerCancelPathOf, timerRefOf, type TimerCancelPath, type TimerTarget } from "shem/provider"

/** Every Shem agent's handlers run without scheduler yields and on a microtask dispatcher (DR-5, ticket 32, decisions
 *  685, 690): under Effect's default scheduler ShemDesk's snapshot recoveries diverged (DR-5's run on 88c2b070, and
 *  under DR-13's `default-scheduler` mutant), by a mechanism not known. Decision 685's (a busy fiber yielding after 2048
 *  operations to another fiber's host call) was not seen: under the mutant the other fiber's call landed outside the
 *  busy fiber's marks. Run so, a fiber runs until it suspends; DR-13 checks that each handler's fiber is. effect-golem
 *  should set this for every agent (the bug package's report; a TODO ticket drops this then). */
const SYNC_SCHEDULER = new Scheduler.MixedScheduler("sync")
export const steadily = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  e.pipe(Effect.provideService(Scheduler.Scheduler, SYNC_SCHEDULER), Effect.provideService(Scheduler.PreventSchedulerYield, true))
/**
 * This agent's turn-scoped caches (ticket 32, fix 1 (ii), src/turn-scoped.ts): each cache an agent reads before a host
 * call is registered here (`turnScoped(TURN, …)`) and emptied at the start of every invocation (`inTurn`, around each
 * handler `steady` wraps, `init` included, and the router's request), so its first use in an invocation makes its host
 * call, in the original run and in a replay from a snapshot alike (an instance rebuilt from one starts with nothing in
 * memory). Facts about an agent's history are not caches: they live in its persisted state (an actor's `inboxesEnded`
 * and `refusedOpen`, and the move guard's `checked`, keyed by its revision). scripts/turn-cache-check.mjs checks that
 * every Map, Set and `let` an instance keeps is registered here or on its reasoned allow-list.
 */
const TURN = makeTurn()
/** Each host's `traced` (its component's test trace): traced, an invocation that missed a turn-scoped cache says how
 *  often, and which, at its end (`shem-golem: turn cache misses: <n> (<which>) in <agent> <handler>`), what
 *  turn-scoping costs in host calls the caches used to save. */
const turnTraced: Array<() => boolean> = []
const turnEnd = (handler: string): Effect.Effect<void> => Effect.suspend(() => {
  const m = misses(TURN)
  return m.n > 0 && turnTraced.some((t) => t()) ? Effect.log(`shem-golem: turn cache misses: ${m.n} (${m.which}) in ${process.env.GOLEM_AGENT_ID ?? "an agent"} ${handler}`) : Effect.void
})
const steadyStream = (r: Stream.Stream<unknown, unknown, unknown>) => r.pipe(Stream.provideService(Scheduler.Scheduler, SYNC_SCHEDULER), Stream.provideService(Scheduler.PreventSchedulerYield, true))
const steadyResult = (handler: string, r: unknown): unknown => Effect.isEffect(r) ? steadily(Effect.ensuring(r, turnEnd(handler))) : Stream.isStream(r)
  ? steadyStream(Stream.ensuring(r as Stream.Stream<unknown, unknown, unknown>, turnEnd(handler)))
  : r
/** A handler run as one turn: the turn-scoped caches emptied before it runs, then run `steadily`. */
const inTurn = (handler: string, f: (...x: any[]) => unknown) => (...a: any[]): unknown => {
  beginTurn(TURN)
  return steadyResult(handler, f(...a))
}
/** The same for an effect run as one turn (the router's request). */
const turnEffect = <A, E, R>(handler: string, e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  steadily(Effect.suspend(() => { beginTurn(TURN); return Effect.ensuring(e, turnEnd(handler)) }))
/**
 * A fresh key or handle (ticket 32, fix 1 (iii)): Shem's `Idempotency.fresh` derives one from the clock, `Math.random`
 * and a module-level counter, and QuickJS's `Math.random` is a generator seeded once per instance; both are memory, so
 * an instance rebuilt from a snapshot derives other keys than the run did, and a handle so made names another agent in
 * a host call (an inbox's, say), and the replay diverges. This draws on Golem's `generateIdempotencyKey`
 * (`golem:api/host`), which Golem documents as persisted and committed as it is generated, never drawn again on a
 * replay; `crypto.randomUUID` would be recorded only as an undocumented detail of Golem's WASI random source
 * (scripts/fresh-key-replay.mjs checks the replay, and reports whether that source and the clocks are recorded).
 */
const hex64 = (n: bigint): string => BigInt.asUintN(64, n).toString(16).padStart(16, "0")
const freshKey = (): string => {
  const { highBits, lowBits } = GolemHost.generateIdempotencyKey()
  return Idempotency.derive(`fresh:${hex64(highBits)}${hex64(lowBits)}`)
}
/** A timer's id (`t-`, unguessable), drawn as `freshKey` draws, the same on a replay (`freshTimerId` draws on
 *  `crypto.randomUUID`, which a replay need not draw again). */
const timerIdOf = (): string => `t-${freshKey()}`
/** For tests: how many `ShemLog.keyBump`s this instance has run, kept outside any agent's state, so an instance
 *  recovered from a snapshot starts it again at 0 (scripts/fresh-key-replay.mjs; mutant `fresh-unrecorded` draws
 *  keys from it). */
let probeBumps = 0
/** An agent's implementation with each of its handlers (`init` and every method) run as a turn, `steadily`. */
/**
 * A method's turn that crashed (ticket 489 part 2a, decision 1086): a defect (a die, a throw) raised out of a method
 * that Shem only ever triggers or schedules, so no invoker would hear it. On Golem it would trap the agent, failed for
 * good, where core's host (host.ts `crashed`) drops the turn and the actor goes on. Here it means what `crashed`
 * means: the turn's writes to the agent's state dropped (its `Ref` set back to what it held when the turn began), the
 * defect reported, and the call the method carried ended interrupted with its emitted count, by the agent's
 * `ON_DEFECT` (the actor's: its wire received again by core's host as crashed, `receiveCrashed`). The method then
 * answers, and the agent is not failed. Methods other agents await are 2b's (a typed `Defect` their caller hears).
 */
/** A crashed turn dropped, as host.ts `crashed` drops one: reported, and the agent's state set back to `prior`, what
 *  it held when the turn began (`crashedTurn` and `awaitedTurn`). */
const dropTurn = (handler: string, cause: Cause.Cause<unknown>, ref: Ref.Ref<unknown> | undefined, prior: unknown, told: string): Effect.Effect<void> => Effect.gen(function* () {
  yield* Effect.logError(`shem-golem: a turn of ${handler} crashed, dropped as a crashed turn is${told} (ticket 489): ${Cause.pretty(cause).slice(0, 2_000)}`)
  if (ref !== undefined) yield* Ref.set(ref, prior)
})
const crashedTurn = (handler: string, f: (...x: any[]) => unknown, ref: Ref.Ref<unknown> | undefined, onDefect: ((method: string, args: ReadonlyArray<unknown>, defect: unknown) => Effect.Effect<void, unknown, unknown>) | undefined) => (...x: any[]): unknown => {
  beginTurn(TURN)
  return steadily(Effect.ensuring(Effect.gen(function* () {
    const prior = ref === undefined ? undefined : yield* Ref.get(ref)
    return yield* Effect.catchCause(Effect.suspend(() => f(...x) as Effect.Effect<unknown, unknown, unknown>), (cause) => {
      if (!Cause.hasDies(cause)) return Effect.failCause(cause)
      return Effect.gen(function* () {
        yield* dropTurn(handler, cause, ref, prior, "")
        if (onDefect !== undefined) yield* Effect.catchCause(onDefect(handler, x, Cause.squash(cause)), (again) =>
          Effect.logError(`shem-golem: the crashed turn of ${handler} could not end its call: ${Cause.pretty(again).slice(0, 1_000)}`))
      })
    })
  }), turnEnd(handler)))
}
/**
 * The same for a method other agents await (ticket 489 part 2b): its crashed turn dropped as `crashedTurn` drops one
 * (its state set back, the defect reported), then raised as a `ShemCalleeDefect`, which an enveloped method answers
 * its caller typed (`calleeDefect`, `unwrapped`), so the agent is not failed. Outside it: a method whose result is a
 * stream (only `ShemCall.stream`) and `ShemCall.invoke`, both of an ephemeral agent, a fresh instance each invocation,
 * so a defect there fails that invocation alone and its outside caller hears it, never an agent failed for good; and
 * the tests' own methods (`TYPED`, `AbsentLog`), which are not enveloped. Those keep the defect as it was, raised.
 */
const awaitedTurn = (handler: string, f: (...x: any[]) => unknown, ref: Ref.Ref<unknown> | undefined) => (...x: any[]): unknown => {
  beginTurn(TURN)
  const prior = ref === undefined ? undefined : Effect.runSync(Ref.get(ref))
  const r = (() => { try { return f(...x) } catch (e) { return Effect.die(e) } })()
  if (!Effect.isEffect(r)) return steadyResult(handler, r)
  return steadily(Effect.ensuring(Effect.catchCause(r as Effect.Effect<unknown, unknown, unknown>, (cause) => {
    if (!Cause.hasDies(cause)) return Effect.failCause(cause)
    const nested = cause.reasons.find((q) => Cause.isDieReason(q) && q.defect instanceof ShemCalleeDefect)
    return Effect.gen(function* () {
      yield* dropTurn(handler, cause, ref, prior, ", its caller told")
      return yield* Effect.die(new ShemCalleeDefect(nested !== undefined ? (nested as { defect: ShemCalleeDefect }).defect.message : `${handler}: ${Cause.pretty(cause).slice(0, 1_500)}`))
    })
  }), turnEnd(handler)))
}
const steady = <I extends { readonly init: (...a: any[]) => unknown; readonly methods: (...a: any[]) => unknown }>(impl: I): I => ({
  ...impl,
  init: inTurn("init", impl.init),
  methods: (...a: any[]) => {
    const ms = impl.methods(...a) as Record<string | symbol, unknown>
    // (the methods whose crashed turn is dropped, `ON_DEFECT`'s: its `caught`, with what ends a carried call)
    const caught = ms[ON_DEFECT] as { readonly caught: ReadonlyArray<string>; readonly end?: (method: string, args: ReadonlyArray<unknown>, defect: unknown) => Effect.Effect<void, unknown, unknown> } | undefined
    // (the agent's state, when its methods are given a `Ref`: by its type id, as effect has no `isRef`)
    const ref = typeof a[0] === "object" && a[0] !== null && "~effect/Ref" in a[0] ? a[0] as Ref.Ref<unknown> : undefined
    const out: Record<string | symbol, unknown> = Object.fromEntries(Object.entries(ms).map(([k, f]) => [k, typeof f !== "function" ? f
      : caught?.caught.includes(k) ? crashedTurn(k, f as (...x: any[]) => unknown, ref, caught.end) : awaitedTurn(k, f as (...x: any[]) => unknown, ref)]))
    // (its recovery from a refused input, a turn of its own: `ON_REFUSED`)
    if (typeof ms[ON_REFUSED] === "function") out[ON_REFUSED] = caught?.caught.includes("refused-protocol") ? crashedTurn("refused-protocol", ms[ON_REFUSED] as (...x: any[]) => unknown, ref, undefined) : inTurn("refused", ms[ON_REFUSED] as (...x: any[]) => unknown)
    return out
  }
}) as I
const pascal = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("")
/** The Golem agent type name of a Shem actor type. */
export const agentName = (actor: string): string => "Shem" + pascal(actor)
/** An agent type name as Golem compares them: kebab-case, a run of capitals one word (`ShemABC` and `ShemAbc` are
 *  both `shem-abc`, and refused together at deploy, adversarial pass 83). */
// (words split as Golem's (Rust's heck) do: a digit keeps the case of the letter before it, so no break comes between
// a digit and a capital, `ShemA1B` and `ShemA1b` both `shem-a1b`, decision 267; a break comes after a lowercase run
// before a capital, and before the last capital of a run followed by a lowercase letter)
export const kebabName = (name: string): string => {
  const words: Array<string> = []
  for (const part of name.split(/[^A-Za-z0-9]+/)) {
    let word = "", mode: "lower" | "upper" | "none" = "none"
    for (let i = 0; i < part.length; i++) {
      const c = part[i]!, next = part[i + 1]
      const upper = c >= "A" && c <= "Z", lower = c >= "a" && c <= "z"
      const nextLower = next !== undefined && next >= "a" && next <= "z"
      if (word !== "" && upper && (mode === "lower" || (mode === "upper" && nextLower))) { words.push(word); word = "" }
      word += c
      if (upper) mode = "upper"; else if (lower) mode = "lower"
    }
    if (word !== "") words.push(word)
  }
  return words.join("-").toLowerCase()
}

/** SHA-256 of a string's UTF-8, as hex (synchronous: no WebCrypto in an agent's turn). */
const sha256 = (text: string): string => {
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]
  const data = new TextEncoder().encode(text)
  const len = ((data.length + 9 + 63) >> 6) << 6
  const m = new Uint8Array(len)
  m.set(data); m[data.length] = 0x80
  const bits = data.length * 8
  const view = new DataView(m.buffer)
  view.setUint32(len - 8, Math.floor(bits / 0x100000000)); view.setUint32(len - 4, bits >>> 0)
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const w = new Array<number>(64)
  const r = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let o = 0; o < len; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!
      w[i] = (w[i - 16]! + (r(a, 7) ^ r(a, 18) ^ (a >>> 3)) + w[i - 7]! + (r(b, 17) ^ r(b, 19) ^ (b >>> 10))) | 0
    }
    let [a, b, c, d, e, f, g, k] = h as [number, number, number, number, number, number, number, number]
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h[0] = (h[0]! + a) | 0; h[1] = (h[1]! + b) | 0; h[2] = (h[2]! + c) | 0; h[3] = (h[3]! + d) | 0
    h[4] = (h[4]! + e) | 0; h[5] = (h[5]! + f) | 0; h[6] = (h[6]! + g) | 0; h[7] = (h[7]! + k) | 0
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("")
}
/** The most bytes Golem takes in an agent id (`ShemWorkspace("arg:{\"name\":...}")`). */
const MAX_AGENT_ID = 512
/** Shem's Golem protocol (src/wire-bodies.ts): what every Shem-to-Shem call and every helper's wire carries. */
export { PROTOCOL } from "./wire-bodies.js"
/**
 * A call Shem refused, by its protocol or its body (decision 566): its callee speaks another protocol of Shem's (an
 * agent left on an earlier revision by a deploy, until the deploy's move reaches it), or the body did not decode at
 * the same protocol (a bug). The caller's call fails with this; no agent fails for it.
 */
// (an Error of its own, as ShemCluster's ProtocolMismatch is, not a Data.TaggedError: exported, the latter's inferred
// type names effect's internal Types, which an application's declaration build of this file cannot name, TS2742,
// cli-init.mjs's CLI-INIT-GL build)
/** A turn that crashed in a Shem agent's method that other agents await (ticket 489 part 2b, decision 1082), dropped
 *  by `steady` as a crashed turn is, and answered its caller as its declared `Refused`, marked (`calleeDefect`); at a caller,
 *  the callee's crashed turn, a defect of its own handler. */
export class ShemCalleeDefect extends Error {
  readonly _tag = "ShemCalleeDefect" as const
  constructor(message: string) { super(message); this.name = "ShemCalleeDefect" }
}
export class ShemProtocolRefused extends Error {
  readonly _tag = "ShemProtocolRefused" as const
  readonly agent: string
  readonly method: string
  readonly reason: string
  constructor(args: { readonly agent: string; readonly method: string; readonly reason: string }) {
    super(`Shem refused ${args.agent}.${args.method}: ${args.reason}`)
    this.name = "ShemProtocolRefused"
    this.agent = args.agent; this.method = args.method; this.reason = args.reason
  }
}
type Role = keyof typeof B
const typedIn = (role: Role, name: string): boolean => TYPED[role]?.[name] !== undefined || FIXED[role]?.[name] !== undefined
/** A call's origin, for its envelope's `refuseTo`: a pure function of the wire it carries (src/refuse-to.ts, decision
 *  581), derived again at every hop. */
const refuseToOf = (wireText: unknown, callee: string): string => refuseToOfWire(wireText, callee, { agentName, agentKey })
/** The methods whose body's `wire` carries a call someone may wait for. */
const carriesCall = (role: Role, name: string): boolean => (role === "actor" && name === "deliver") || (role === "fn" && name === "run") || (role === "sender" && (name === "deliver" || name === "run"))
/** A client of an origin's fixed `refused`, by its type: the same method on every protocol, so one of this protocol's
 *  reaches an origin of any (decision 569). Made for each refusal, which is rare: nothing kept in the instance. */
const refusedClient = (kind: "inbox" | "actor", type: string): any =>
  defineAgent({ name: type, mode: "durable", id: kind === "actor" ? { key: Schema.String } : { handle: Schema.String },
    methods: { refused: method({ input: RefusedNotice, success: Schema.Void, description: "A callee of another protocol refused a call this agent waits for" }) } } as any)
const decodeRefuseTo = Schema.decodeUnknownExit(RefuseTo as unknown as Schema.Codec<unknown>)
/** A refused call's origin told (its `refuseTo`), by trigger: it fails the call, by name. A refuseTo that does not
 *  decode, or a tell that fails, is said, never silent. */
const tellRefused = (refuseTo: unknown, text: string): Effect.Effect<void> => {
  if (typeof refuseTo !== "string" || refuseTo === "") return Effect.void
  let parsed: unknown
  try { parsed = JSON.parse(refuseTo) } catch { return Effect.logError(`shem-golem: refused call's origin is not JSON, so it was not told: ${refuseTo.slice(0, 200)}`) }
  const x = decodeRefuseTo(parsed, { onExcessProperty: "error" })
  if (Exit.isFailure(x)) return Effect.logError(`shem-golem: refused call's origin does not decode, so it was not told: ${refuseTo.slice(0, 200)}`)
  const o = x.value as { readonly type: string; readonly kind: "inbox" | "actor"; readonly id: string; readonly callId: string }
  return Effect.scoped(Effect.flatMap(refusedClient(o.kind, o.type).client.get(o.kind === "actor" ? { key: o.id } : { handle: o.id }), (c: any) => hostStep(c.refused.trigger({ callId: o.callId, text })))).pipe(
    Effect.catchCause((cause) => Effect.logError(`shem-golem: a refused call's origin, ${o.type}(${o.id}), could not be told: ${Cause.pretty(cause).slice(0, 400)}`))) as Effect.Effect<void>
}
/** The end a refused call's origin gives it (`callId`: what `refuseToOf` wrote): `Unavailable`, `ProtocolRefused`,
 *  nothing of it run. */
const refusedEnd = (callId: string, text: string): { readonly promise?: unknown; readonly wire: string } => {
  const c = JSON.parse(callId) as { readonly handle: string; readonly kind: "actor" | "function"; readonly name: string; readonly promise?: unknown }
  return { promise: c.promise, wire: toJson({ t: "end", handle: c.handle, exit: unavailableExit(c.kind, c.name, { _tag: "ProtocolRefused", detail: text } as never, false), toCaller: true }) }
}
const bodyOf = (role: Role, name: string): Schema.Struct<Schema.Struct.Fields> | undefined => {
  const fields = (B[role] as Record<string, Schema.Struct.Fields | undefined>)[name]
  return fields === undefined ? undefined : Schema.Struct(fields)
}
/** A callee's refusal: said in its log at warning level, where an operator sees it (decision 570), and answered as its
 *  declared error (a trigger's caller never sees that: its origin is told, `refuseTold`, or there is none). */
const refuse = (reason: string): Effect.Effect<never, { readonly refused: string }> =>
  Effect.andThen(Effect.logWarning(`shem-golem: refused: ${reason}`), Effect.fail({ refused: refusedText(reason) }))
/** A crashed turn's answer to its caller (ticket 489 part 2b): the declared `Refused`, its text the defect, marked
 *  (`defectText`). With `refuse`, the only builders of a `Refused` (scripts/refusal-text-gate.mjs). */
const calleeDefect = (defect: string): Effect.Effect<never, { readonly refused: string }> => Effect.fail({ refused: defectText(defect) })
/** A refusal, its call's origin told first (`refuseTo`, decision 569), so the call fails there, by name. */
const refuseTold = (refuseTo: unknown, reason: string): Effect.Effect<never, { readonly refused: string }> =>
  typeof refuseTo === "string" && refuseTo !== "" ? Effect.andThen(tellRefused(refuseTo, reason), refuse(`${reason}; its origin told`))
    // (no origin in the envelope: an awaited call, whose caller hears this answer, or a tell, a helper's wire, a closing
    // call, dropped, by name, decision 570)
    : refuse(`${reason}; no origin to tell: a caller that awaits the call hears this answer, a trigger's is dropped`)
/** What a user's call names (decision 585's ruling: an `Unavailable` names what its user knows): their actor (with its
 *  key, and the method) or function; Shem's own agent types only in the reason's text. Where no user's actor or
 *  function owns the refusing agent (a record or a function worker a listing looks at, whose refusal leaves its owner
 *  unread: reading it would read another protocol's state), it is named as what it is, Shem's (`shemPart`), never
 *  as an actor (decision 586). */
type Who = { readonly kind: "actor" | "function" | "shem"; readonly name: string; readonly key?: string; readonly method?: string }
/** A piece of Shem's own work, named as what it is (`role`: "record", "function worker"), with its agent. */
const shemPart = (role: string, type: string, key: string, method?: string): Who => ({ kind: "shem", name: `${role} ${type}(${JSON.stringify(key)})`, ...(method === undefined ? {} : { method }) })
/** The refusal a cause holds (decision 584: a refusal is typed at every boundary): a `ShemProtocolRefused` failure or
 *  defect, as its caller hears it, `Unavailable`, `ProtocolRefused`, `ran: false` (nothing of the call was read),
 *  naming the user's actor or function (`who`, or, given the refusing agent's type, what it is the agent of), its key
 *  and method and the refusing agent, its method and both protocols in the reason's text; or undefined. */
const refusalIn = (cause: Cause.Cause<unknown>, who: Who | ((agentType: string) => Who | undefined)): ShemProvider.Unavailable | undefined => {
  for (const r of cause.reasons) {
    const e = Cause.isFailReason(r) ? r.error : Cause.isDieReason(r) ? r.defect : undefined
    // (one typed already, nearer the refusing agent, keeps the name it was given there, `shemPart`)
    if (e instanceof ShemProvider.Unavailable && e.reason._tag === "ProtocolRefused") return e
    if (!(e instanceof ShemProtocolRefused)) continue
    // (no owner known: the refusing agent, Shem's, never named an actor, decision 586)
    const w = (typeof who === "function" ? who(e.agent) : who) ?? { kind: "shem" as const, name: `agent ${e.agent}` }
    const call = `${w.name}${w.key === undefined ? "" : `/${w.key}`}${w.method === undefined ? "" : `.${w.method}`}`
    return new ShemProvider.Unavailable({ kind: w.kind, name: w.name, reason: { _tag: "ProtocolRefused", detail: `${call}: ${e.message}` }, ran: false })
  }
  return undefined
}
/** An Effect whose refusals die `Unavailable` (`refusalIn`), never as the raw `ShemProtocolRefused`: what a user's
 *  call, or a router, hears of one (decision 584; mutant refusal-untyped). */
/** An `Unavailable` `ProtocolRefused` defect a cause holds (one `refusalsTyped` made), or undefined. */
/** A call that found every slot or worker of a pool held for its bound (decision 591): `Unavailable` `Exhausted`, its
 *  `limit` the pool's size, `ran: false`, as nothing of it was sent. */
const exhausted = (who: { readonly kind: "actor" | "function"; readonly name: string }, resource: "inbox" | "worker", limit: number) =>
  new ShemProvider.Unavailable({ kind: who.kind, name: who.name, reason: { _tag: "Exhausted", resource, limit }, ran: false })
/** The `Exhausted` a cause died with, if it did. */
const exhaustedIn = (cause: Cause.Cause<unknown>): ShemProvider.Unavailable | undefined => {
  for (const r of cause.reasons) if (Cause.isDieReason(r) && r.defect instanceof ShemProvider.Unavailable && r.defect.reason._tag === "Exhausted") return r.defect
  return undefined
}
const unavailableRefusal = (cause: Cause.Cause<unknown>): ShemProvider.Unavailable | undefined => {
  for (const r of cause.reasons) if (Cause.isDieReason(r) && r.defect instanceof ShemProvider.Unavailable && r.defect.reason._tag === "ProtocolRefused") return r.defect
  return undefined
}
const refusalsTyped = <A, E, R>(e: Effect.Effect<A, E, R>, who: Who | ((agentType: string) => Who | undefined)): Effect.Effect<A, E, R> =>
  Effect.catchCause(e, (cause) => { const u = refusalIn(cause, who); return u === undefined ? Effect.failCause(cause) : Effect.die(u) }) as Effect.Effect<A, E, R>
/** A handler's end: its own awaited call refused by a callee of another protocol answered as this method's refusal,
 *  naming the callee (its caller hears it by name, decision 584); any other failure the handler's defect, as `orDie`
 *  makes it. */
const refusalAnswered = (agent: string, method: string) => <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, { readonly refused: string }, R> =>
  Effect.catch(e, (x: unknown) => x instanceof ShemProtocolRefused ? refuse(`${agent}.${method} could not answer: ${x.message}`) : Effect.die(x)) as Effect.Effect<A, { readonly refused: string }, R>
/**
 * Decision 669: what an agent recovers, from its own state, when it refuses an input of another protocol (`unwrapped`),
 * keyed by this symbol among its methods, given the refused method's name. A one-way input refused (a trigger, or an
 * invocation Golem scheduled) has no caller to hear the refusal, and a sender of another protocol cannot be made to
 * send again, so its receiver, which holds the state, arms again what that input was for: an actor its timers
 * (an old waker's wake-up, or its own wake-up scheduled on the old code), a record its expiry (an old waker's
 * `expire`), a worker pool's claim agent its watch (scheduled on the old code), a timer agent its due calls' runs
 * (scheduled on the old code). Its failure is logged, never the refusal's answer.
 */
const ON_REFUSED: unique symbol = Symbol.for("shem-golem/on-refused") as never
/** An agent's methods whose crashed turn is dropped (`crashedTurn`, ticket 489), and what ends the call one carried. */
const ON_DEFECT: unique symbol = Symbol.for("shem-golem/on-defect") as never
/**
 * Decision 670's gate, as the sources of new work read it: the environment secret `shemDeploy` (src/deploy-gate.ts),
 * declared as agent config by each reader, the router (`<prefix>Http`), the waker and the function worker (its timer
 * agents), and read at each request, wake-up or kept call's run: a host call served by the executor, never an RPC of
 * another agent's (a request reads it once: about 4 ms idle and 17 ms under load in the probe of 2026-12-21).
 *
 * How soon a change of the secret reaches a read is not bounded by Golem: the executor keeps the environment's state,
 * secrets with it, in a cache (golem-worker-executor/src/services/environment_state/mod.rs:693-701, v1.6.5:
 * `cached_environment_state`, read by `get_agent_secrets` at :816-822, which golem/agent.rs:318's secret config read
 * calls), dropped when the registry's `AgentSecretChanged` event arrives (services/registry_event_subscriber.rs:254-262)
 * and otherwise kept for `cache_ttl` (5 min, services/golem_config/services.rs:167) after its last access
 * (golem-common/src/cache/mod.rs:595: `last_access.elapsed() >= ttl`, and every read refreshes it), so a cache read on
 * every request never expires; the event stream reconnects with a backoff of up to 30 s
 * (registry_event_subscriber.rs:169-170). So the bound is measured, not guaranteed: the first read after the update
 * saw it in every trial of the probe (16 of 16; under load at most 400 ms after the update returned), and the deploy's
 * drain asks for two quiet looks `DRAIN_QUIET` apart (deploy.mjs), past that and past Golem's scheduler round.
 *
 * A read that fails is taken as no gate, said at warning: a gate that cannot be read never stops an application.
 */
// (required: the SDK refuses an optional secret, "unsupported declaration", and Golem then fails every invocation of
// an agent that declares it while it has no value, "Required agent secret shemDeploy has no configured value": so
// `shem deploy` writes it before every `golem deploy`, probe of 2026-12-21)
class ShemDeployConfig extends defineConfig("Shem.Deploy", { shemDeploy: Schema.Redacted(Schema.String) }) {}
/** This agent as the gate reads it (decision 677): its component and the revision its code is, from Golem's env. */
const gateReader = (): GateReader => {
  const revision = Number(process.env.GOLEM_COMPONENT_REVISION)
  return { component: process.env.GOLEM_COMPONENT_ID, revision: Number.isInteger(revision) ? revision : undefined }
}
const readGate: Effect.Effect<GateRead> = Effect.gen(function* () {
  const config: any = yield* (ShemDeployConfig as any)
  const text = Redacted.value(yield* config.shemDeploy.get) as string
  // (decision 677: the reader's own component and revision, which the gate's `kept` admits past `moved`)
  const read = gateOf(text, Date.now(), PROTOCOL, gateReader())
  if (!read.gated && read.note !== undefined) yield* Effect.logWarning(`shem-golem: ${read.note}`)
  return read
}).pipe(Effect.catchCause((cause) => Effect.as(Effect.logWarning(`shem-golem: the deploy gate could not be read, taken as open: ${Cause.pretty(cause).slice(0, 500)}`), { gated: false } as GateRead))) as never
/** A waiting reader's hold while the gate is shut (a waker before its wake-up, decision 670): sleeps until it is
 *  open, looking again at the lease's end or every `GATE_RECHECK`, whichever is first. */
const whileGated: Effect.Effect<void> = Effect.gen(function* () {
  let looks = 0, g = yield* readGate
  for (; g.gated; g = yield* readGate) { looks++; yield* Effect.sleep(Math.max(1, Math.min(g.until - Date.now(), GATE_RECHECK))) }
  // (a reader held, then let go, says who it is as the gate read it: its component and revision, and whether `kept`
  // let it past `moved`, decision 677; DG15 reads it)
  if (looks > 0) { const r = gateReader(); yield* Effect.log(`shem-golem: held by the deploy gate, let go after ${looks} looks${g.kept === true ? " by its kept list" : ""}, as component ${r.component} revision ${r.revision}`) }
}) as never
/** An enveloped handler: `p` checked before the body is decoded, then the handler given the body's fields. */
const unwrapped = (role: Role, agent: string, name: string, f: (x: any) => unknown, onRefused?: (method: string) => unknown) => {
  const body = bodyOf(role, name)!
  const decode = Schema.decodeUnknownExit(body as unknown as Schema.Codec<unknown>)
  return (input: { readonly p: unknown; readonly body: unknown; readonly refuseTo?: unknown }) => Effect.suspend(() => {
    if (input?.p !== PROTOCOL) {
      const refused = refuseTold(input?.refuseTo, `${agent}.${name} speaks Shem's Golem protocol ${PROTOCOL}, and was called at ${typeof input?.p === "number" ? `protocol ${input.p}` : "no protocol"} (an agent of another Shem: a deploy's move brings it to this one)`)
      return onRefused === undefined ? refused : Effect.andThen(
        Effect.catchCause(onRefused(name) as Effect.Effect<void, unknown>, (cause) => Effect.logError(`shem-golem: ${agent} could not recover from its refusal of ${name}: ${Cause.pretty(cause).slice(0, 1000)}`)),
        refused)
    }
    let parsed: unknown
    try { parsed = JSON.parse(String(input.body)) } catch { return refuseTold(input?.refuseTo, `${agent}.${name} was called with a body that is not JSON, at protocol ${PROTOCOL} (a bug)`) }
    const x = decode(parsed, { onExcessProperty: "error" })
    if (Exit.isFailure(x)) return refuseTold(input?.refuseTo, `${agent}.${name} was called with a body that does not decode at protocol ${PROTOCOL} (a bug): ${Cause.pretty(x.cause).split("\n").slice(0, 4).join(" ")}`)
    // (a refusal a handler's own awaited call meets is handled at that call, never here: every handler ends in
    // `orDie`, so a conversion here would see none; decision 584, scripts/nested-refusal-gate.mjs)
    // (a turn that crashed, dropped by `steady` (`ShemCalleeDefect`, ticket 489 part 2b): its caller hears the defect,
    // its declared `Refused` marked, `calleeDefect`, and this agent is not failed; only ever after the check of `p`
    // above, so only to a caller at this protocol, scripts/refusal-text-gate.mjs)
    const r = f(x.value)
    return Effect.isEffect(r) ? Effect.catchDefect(r as Effect.Effect<unknown, unknown, unknown>, (d) => d instanceof ShemCalleeDefect ? calleeDefect(d.message) : Effect.die(d)) : r as Effect.Effect<unknown, unknown, unknown>
  })
}
/** A remote method's call, its body put in the envelope, and a callee's refusal made a `ShemProtocolRefused`. */
const enveloped = (role: Role, agent: string, name: string, m: any) => {
  const encode = Schema.encodeUnknownExit(bodyOf(role, name)! as unknown as Schema.Codec<unknown>)
  const enc = (input: unknown) => Effect.suspend(() => {
    // (the call's origin, derived from the wire it carries, at this hop as at every other: decision 581)
    const fields = (input ?? {}) as Record<string, unknown>
    const x = encode(fields)
    const refuseTo = carriesCall(role, name) ? refuseToOf(fields.wire, agent) : ""
    return Exit.isSuccess(x) ? Effect.succeed({ p: PROTOCOL, body: JSON.stringify(x.value), refuseTo })
      : Effect.fail(new ShemProtocolRefused({ agent, method: name, reason: `the call's body does not encode (a bug): ${Cause.pretty(x.cause).split("\n").slice(0, 4).join(" ")}` }))
  })
  // (a callee's refusal, or its crashed turn, ticket 489 part 2b, its `Refused` marked (`readRefused`): a defect of
  // this call, which the caller's own handler meets as any defect, its `orDie`, so that its own turn is dropped in turn)
  const named = (e: unknown) => {
    if (e === null || typeof e !== "object" || "_tag" in e || typeof (e as { refused?: unknown }).refused !== "string") return e
    const r = readRefused((e as { refused: string }).refused)
    return "defect" in r ? new ShemCalleeDefect(`${agent}.${name}'s turn crashed: ${r.defect}`) : new ShemProtocolRefused({ agent, method: name, reason: r.refused })
  }
  // (each one a `hostStep`: after an actor turn's sign of life, if one is under way, src/turn-beat.ts)
  const call: any = (input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(Effect.mapError(m(x), named)))
  call.trigger = (input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(m.trigger(x)))
  call.schedule = (at: unknown, input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(m.schedule(at, x)))
  call.withScopeCard = (card: unknown) => (input: unknown) => Effect.flatMap(enc(input), (x) => hostStep(Effect.mapError(m.withScopeCard(card)(x), named)))
  return call
}
// (the SDK's definitions, clients and remote agents are frozen, so no Proxy may answer otherwise for their properties:
// each is wrapped as an object that inherits from it, with its own `client`, `implement` or enveloped methods)
const shadow = (target: any, own: Record<string, unknown>) =>
  Object.create(target, Object.fromEntries(Object.entries(own).map(([k, value]) => [k, { value, enumerable: true }])))
/** The same, with a `client` read from the target when first asked for, as the SDK's is, and kept. */
const withClientOf = (role: Role, agent: string, target: any, own: Record<string, unknown> = {}) => {
  let client: unknown
  const o = shadow(target, own)
  Object.defineProperty(o, "client", { enumerable: true, get: () => client ??= clientOf(role, agent, target.client) })
  return o
}
const remoteOf = (role: Role, agent: string, remote: any) =>
  shadow(remote, Object.fromEntries(Object.keys(B[role]).filter((k) => typeof remote[k] === "function").map((k) => [k, enveloped(role, agent, k, remote[k])])))
const clientOf = (role: Role, agent: string, client: any) => {
  const own: Record<string, unknown> = {}
  for (const k of ["get", "getPhantom", "newPhantom"]) if (typeof client?.[k] === "function")
    own[k] = (...a: Array<unknown>) => Effect.map(client[k](...a), (remote: any) => remoteOf(role, agent, remote))
  return shadow(client, own)
}
/**
 * One of Shem's agent types whose methods Shem calls (decision 566): each method in `BODIES[role]` is declared to
 * Golem with the envelope's input (`{ p, body }`) and `Refused` for its error, its handlers given the decoded body,
 * its clients' calls put in the envelope. A method in `TYPED[role]`, called only by tests, keeps its input. A method
 * in neither, or whose input is not its body's, is a bug, refused as the module loads.
 */
const helperAgent = (role: Role, spec: any): any => {
  const methods = Object.fromEntries(Object.entries(spec.methods as Record<string, any>).map(([name, m]) => {
    if (FIXED[role]?.[name] !== undefined && m.input !== RefusedNotice && Object.getPrototypeOf(m.input ?? null) === Object.prototype) throw new Error(`shem-golem: ${spec.name}.${name} is fixed for every protocol (FIXED.${role}), its input RefusedNotice`)
    if (typedIn(role, name)) return [name, m]
    const fields = (B[role] as Record<string, unknown>)[name]
    // (its input must be its body, by identity: a plain object other than it is a second, unchecked shape; under
    // the SDK's stub, card generation's and names-check's, `method` gives back no spec, so there is none to compare)
    if (fields === undefined || (m.input !== fields && Object.getPrototypeOf(m.input ?? null) === Object.prototype)) throw new Error(`shem-golem: ${spec.name}.${name} is neither enveloped (src/wire-bodies.ts's BODIES.${role}, its input) nor typed (TYPED.${role})`)
    return [name, method({ input: Envelope, success: m.success, error: Refused, ...(m.description !== undefined ? { description: m.description } : {}) })]
  }))
  for (const name of Object.keys(B[role])) if (!(name in methods)) throw new Error(`shem-golem: BODIES.${role}.${name} is no method of ${spec.name}`)
  const def = defineAgent({ ...spec, methods })
  // (every snapshotting agent keeps its state in an Effect `Ref`: its snapshot saves the `Ref`'s value and restores a
  // `Ref` of it, `Snapshot.ref()`. Without a strategy the SDK encodes what `init` gave, the `Ref` itself: against a
  // schema of optional fields that succeeds as `{}`, the state lost, and the agent restored from it traps on its next
  // invocation, reading a `Ref` that is none (ticket 32: a pooled worker after a server restart); against one with a
  // required field it fails, "Missing key". scripts/snapshot-check.mjs round-trips each agent's state;
  // scripts/snapshot-restart.mjs restarts an actor; the mutant `snapshot-saves-holder` drops it)
  const unwrap = (impl: any) => ({
    ...impl,
    ...(spec.snapshotting !== undefined && impl.snapshot === undefined ? { snapshot: Snapshot.ref() } : {}),
    methods: (...a: Array<unknown>) => {
      const ms = impl.methods(...a) as Record<string | symbol, unknown>
      const onRefused = ms[ON_REFUSED] as ((method: string) => unknown) | undefined
      return Object.fromEntries(Object.entries(ms).map(([k, f]) => [k, typeof f === "function" && !typedIn(role, k) ? unwrapped(role, spec.name, k, f as (x: any) => unknown, onRefused) : f]))
    }
  })
  const withClient = (target: any) => withClientOf(role, spec.name, target)
  // (Golem's own implement, given the handlers unwrapped, through the definition itself: the gates that count this
  // file's implementations, each through `steady`, count only the agents')
  return withClientOf(role, spec.name, def, { implement: (impl: any) => withClient(Reflect.apply(def["implement"], def, [unwrap(impl)])) })
}
/**
 * The key of the agent an actor's key names: the key itself, or, for one whose agent id Golem would refuse as too
 * long, `h:` and its SHA-256 (the agent learns the whole key from the first wire, which carries it, and keeps it in
 * its state). A short key is unchanged, so existing agents keep their ids (adversarial pass 83: such an actor could
 * not be reached, and a request to it trapped its caller's agent).
 */
// (measured as Golem renders the id: it writes U+007F to U+009F each as a six-byte `\u00xx`, which JSON leaves raw,
// decision 268)
export const agentKey = (actor: string, key: string): string =>
  new TextEncoder().encode(`${agentName(actor)}(${JSON.stringify(key).replace(/[\u007f-\u009f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))})`).length > MAX_AGENT_ID ? `h:${sha256(key)}` : key
/** A wire to an actor, as its agent's `deliver` takes it: carrying the actor's key when its agent's key is a hash. */
/** A sender's ask of an actor for what it has applied of its elements (ticket 111): `answerInwait`. */
type Inwait = { readonly t: "~inwait"; readonly handle: string; readonly s: string; readonly n: number; readonly p: unknown }
const inwaitOf = (wire: string): Inwait | undefined => {
  if (!wire.startsWith('{"t":"~inwait"')) return undefined
  try {
    const w = JSON.parse(wire) as Partial<Inwait>
    return typeof w.handle === "string" && typeof w.s === "string" && typeof w.n === "number" ? w as Inwait : undefined
  } catch { return undefined }
}
/** The `~inwait` a sender sends after its elements (`answerInwait`), as JSON, `t` first (`inwaitOf`). */
const inwaitWire = (handle: string, s: string, n: number): string => JSON.stringify({ t: "~inwait", handle, s, n, p: PROTOCOL })
const wireTo = (actor: string, key: string, wire: string): string =>
  agentKey(actor, key) === key ? wire : JSON.stringify({ t: "~keyed", key, wire })

/** An actor type's agent definition (inert until implemented): the same in
 *  every component, so one component's actor is a client in another. */
const actorAgent = (name: string, description?: string) => helperAgent("actor", {
  name: agentName(name),
  description: description ?? `Shem actor ${name}`,
  mode: "durable",
  id: { key: Schema.String },
  snapshotting: Snapshot.define({ schema: State, policy: Snapshot.policy.everyN(1) }),
  methods: {
    // (its description the actor's tag, src/actor-tag.ts: the deploy's move derives the actor's wakers' keys from the
    // name it carries, decision 672; scripts/actor-tag-check.mjs checks it is written so)
    deliver: method({ input: B.actor.deliver, success: Schema.Void, description: actorTag(name) }),
    // (fixed for every protocol, decision 569: a callee of another protocol tells this actor it refused a call it waits for)
    refused: method({ input: RefusedNotice, success: Schema.Void, description: "A call this actor waits for was refused by a callee of another Shem protocol" }),
    // (asked of a created id, by a router or a function's worker, as a provider's `start` answers for an id: an argument
    // id always names an actor, a created one only once its creation has come, even if its actor could not start)
    exists: method({ input: B.actor.exists, success: Schema.Boolean, description: "Whether this actor exists (a created id: its creation has come)" }),
    // (Invariant Q, step 2d: a reader's first look at a record of an invocation submitted to this actor goes through
    // its agent, never deleted, which admits the reader to the record by its own call)
    look: method({
      input: B.actor.look,
      success: Looked,
      description: "A reader's first look at the record of an invocation submitted to this actor (`reader`, its agent as a holder, JSON): admitted to the record, or none (past its deadline, or no record of this actor's)"
    }),
    // (asked by its creator, `ShemCreator`, which may read no variable, so Golem gives the agent it makes none of its
    // creator's: only its own component's environment, as an agent an HTTP request or `golem agent new` makes, `ensureMade`)
    touch: method({ input: B.actor.touch, success: Schema.Void, description: "Makes this actor's agent and does nothing else (its creator passes it no environment)" }),
    // (what a test's handshake reads, as the other providers' tests read their internals: `scripts/held-bound.mjs`)
    // (for tests' handshakes, scripts/held-bound.mjs: how many, and the calls whose callers they wait on, as JSON)
    waiting: method({ input: {}, success: Schema.String, description: "The wires that wait, unapplied, for room for what a caller of this actor holds (for tests)" }),
    // (asked by a router for `GET /<actor>/<key>`, ticket 66, only of an agent Golem's metadata says is there: read-only)
    inspect: method({ input: B.actor.inspect, success: Schema.String, description: "This actor as shem inspect shows it, as JSON (null: it holds no actor); reads only" }),
    // (asked by a router for `POST /<actor>/<key>/<method>/timers/<id>/cancel`, or by an agent's `Invocation.cancelTimer`,
    // only of an agent Golem's metadata says is there; decision 504)
    // (asked by a router for `GET /?calls` with this actor in scope, ticket 67, only of an agent Golem's metadata says is
    // there: read-only)
    timed: method({ input: B.actor.timed, success: Schema.String, description: "The timed calls kept here (their time, wire and timer id), as JSON, for shem calls; reads only" }),
    cancelTimer: method({ input: B.actor.cancelTimer, success: Schema.Boolean, description: "Drops a timed call kept here (its timer id) if it is still pending and is a call of `method`: whether it did" })
  }
})
/** An inbox agent's definition, by type name (one per hosting component): the same in every component, so an actor
 *  of one pushes to the inbox of another. */
const inboxAgent = (typeName: string) => helperAgent("inbox", {
  name: typeName,
  description: "The elements a Shem invocation streams to an external caller",
  mode: "durable",
  id: { handle: Schema.String },
  // (a pool inbox is never deleted: a snapshot after each invocation cuts its history, so it recovers, and is updated
  // to its component's current revision, from its state, never by replaying all it ever did)
  snapshotting: Snapshot.define({ schema: InboxStateSchema, policy: Snapshot.policy.everyN(1) }),
  methods: {
    // (`holder`: its caller, JSON (`selfHolder`), registered at its first call, Invariant Q; "" for none;
    // `i`: the element's index in its stream, as its producer numbered it, decision 462)
    push: method({ input: B.inbox.push, success: Schema.Void }),
    // (fixed for every protocol, decision 569: a callee of another protocol tells this inbox it refused the call)
    refused: method({ input: RefusedNotice, success: Schema.Void, description: "The call whose end this inbox waits for was refused by a callee of another Shem protocol" }),
    read: method({ input: B.inbox.read, success: Schema.Array(Schema.String), description: "Elements from an offset, as JSON" }),
    poll: method({
      // (`from`: what the router has been given; `read`, `readChars`: what it has written, as its client takes it;
      // `touch`: a poll that takes nothing, from a router that has not written all it was given: `Waiting`)
      input: B.inbox.poll,
      // (`came`: with its component's trace setting "1" only (`traceVariable`), when this inbox ran the poll, and when its elements and its end came in)
      // (`room`: the producer waiting for room for what this caller holds now has it, `waitRoom`: the poller wakes it;
      // `waits`: it still waits; `more`: elements past those answered, `POLL_CHARS`, the end answered only with the last)
      success: Schema.Struct({ elements: Schema.Array(Schema.String), end: Schema.NullOr(Schema.String),
        came: Schema.optional(Schema.Struct({ pushes: Schema.optional(Schema.Array(Schema.Number)), finish: Schema.optional(Schema.Number), polls: Schema.optional(Schema.Number), polled: Schema.optional(Schema.Number), held: Schema.optional(Schema.Number), failed: Schema.optional(Schema.Number) })),
        room: Schema.optional(Room), waits: Schema.optional(Schema.Boolean), more: Schema.optional(Schema.Boolean), stale: Schema.optional(Schema.Boolean),
        // (`applied`: by sender, how many of its elements the actor has applied, as it last said, `applied`, ticket 111)
        applied: Schema.optional(AppliedList),
        staleReason: Schema.optional(Schema.Literals(["incarnation", "generation"])) }),
      description: "Elements from an offset and the end once in, for a router's call; each poll says its caller is still there"
    }),
    take: method({
      // (`actor`, `key`: the invocation, watched as a router's is, each take renewing its caller's lease; none: unwatched)
      // (`gone`: the call is over for this caller, interrupted: fenced while it ran, or closed, or this inbox made by
      // this take, never opened by its reader)
      input: B.inbox.take,
      // (`ended`: the inbox has the call's end and has given every element before it, as `poll` would answer the end;
      // `fenced`: the call was fenced as running, its caller's lease lapsed: the end its caller hears, interrupted)
      success: Schema.Struct({ elements: Schema.Array(Schema.String), room: Schema.optional(Room), waits: Schema.optional(Schema.Boolean), more: Schema.optional(Schema.Boolean), ended: Schema.Boolean, applied: Schema.optional(AppliedList), fenced: Schema.optional(Schema.String), gone: Schema.optional(Schema.Boolean) }),
      description: "Elements from an offset, and what the caller has read, for a caller in a function's worker (as `poll`); each take renews its caller's lease"
    }),
    waitRoom: method({
      input: B.inbox.waitRoom,
      success: Schema.String,
      description: "The call's producer, having answered n elements of chars characters, waits until its caller has room for count more of size characters (wake \"\": it no longer waits)"
    }),
    open: method({ input: B.inbox.open, success: Schema.Void, description: "The call's reader (its caller's agent id) makes this inbox before it sends the call, and holds it until it closes it (Invariant Q)" }),
    claim: method({ input: B.inbox.claim, success: Schema.Struct({ inc: Schema.optional(Schema.String), i: Schema.optional(Schema.Number), gen: Schema.optional(Schema.Number) }), description: "A free slot of this pool inbox for a call, its reader the caller (decision 591): this inbox's incarnation, the slot's index and generation, the one already held for the handle if any; none when every slot is held" }),
    // (a worker pool's claim agent, decision 598: a worker slot claimed for a call, its run's begin, its end (`wDone`),
    // its starter's word that the run was not sent (`wUnsent`), a worker's word of its incarnation (`wSeen`), its sign of
    // life while it runs an actor's call (`wBeat`, ticket 146), its watch)
    wClaim: method({ input: B.inbox.wClaim, success: Schema.Struct({ inc: Schema.optional(Schema.String), i: Schema.optional(Schema.Number), gen: Schema.optional(Schema.Number), winc: Schema.optional(Schema.String), r: Schema.optional(Schema.Number), last: Schema.optional(Schema.Boolean) }), description: "A free worker slot of this claim agent for a function call (decision 598): its incarnation, index, generation and its worker's incarnation as last heard; none if every one is held" }),
    wBegin: method({ input: B.inbox.wBegin, success: Schema.Struct({ ok: Schema.Boolean, why: Schema.optional(Schema.String) }), description: "A worker's ask before it runs a call: whether the slot is held by that call at that generation, its run recorded begun" }),
    wDone: method({ input: B.inbox.wDone, success: Schema.Void, description: "A worker's last word for a run: its slot freed, its generation risen" }),
    wUnsent: method({ input: B.inbox.wUnsent, success: Schema.Void, description: "A starter's word that the run it claimed a slot for was not sent, or not confirmed: freed unless begun" }),
    wSeen: method({ input: B.inbox.wSeen, success: Schema.Void, description: "A worker's incarnation, told when it refused a run addressed to another" }),
    wBeat: method({ input: B.inbox.wBeat, success: Schema.Void, description: "A worker's sign of life while it runs an actor's call (ticket 146): the slot's mid-call bound counts from it" }),
    wWatch: method({ input: B.inbox.wWatch, success: Schema.Void, description: "The claim agent's watch on its held worker slots, scheduled by itself" }),
    // (for tests: the worker slots, as JSON)
    workers: method({ input: {}, success: Schema.String, description: "This claim agent's worker slots and how many releases it has still to send, as JSON: for tests, and for a deploy's drain" }),
    // (for tests: this pool inbox's slots, each its generation and the handle of the call holding it, as JSON)
    slots: method({ input: {}, success: Schema.String, description: "This pool inbox's incarnation and slots, each its generation, its call's handle if held, and an input slot's elements sent and taken, as JSON: for tests, and for a deploy's drain" }),
    // (a function call's input, a slot of a pool inbox, decision 591, F2)
    inPush: method({ input: B.inbox.inPush, success: Schema.Void, description: "An element sent to a running function call, in order, by its starter" }),
    inRead: method({ input: B.inbox.inRead, success: Schema.Struct({ elements: Schema.Array(Schema.String), stale: Schema.optional(Schema.Boolean) }), description: "The elements a function call was sent, from an offset, read by its worker" }),
    inTaken: method({ input: B.inbox.inTaken, success: Schema.Struct({ taken: Schema.Number, stale: Schema.optional(Schema.Boolean) }), description: "How many elements a function call's run has taken, as its worker last said (`inRead`'s `taken`): its starter's input bound (ticket 111)" }),
    inClose: method({ input: B.inbox.inClose, success: Schema.Void, description: "The worker's last word: the call has ended (`starter`: the run's starter, JSON, \"\" for none that calls the slot)" }),
    inRelease: method({ input: B.inbox.inRelease, success: Schema.Void, description: "A starter's release, once it has handled the call's end (`unsent`: its run not sent): with the worker's close, or none to come, the input slot's gate" }),
    // (for tests: the writes and reads this pool inbox refused, each addressed to a slot's earlier call, decision 591)
    stale: method({ input: {}, success: Schema.Array(Schema.String), description: "The writes and reads this pool inbox refused as addressed to an earlier call of a slot, for tests" }),
    close: method({ input: B.inbox.close, success: Schema.Void, description: "The reader's last word (Invariant Q): its caller has the end, or is done with it" }),
    letGo: method({ input: B.inbox.letGo, success: Schema.Void, description: "The writer's last word (Invariant Q), sent once its reader has closed this inbox, or is gone (`gone`: its agent ended, or its fenced call's time is up): the later of the two releases deletes this inbox" }),
    lease: method({ input: B.inbox.lease, success: Schema.Struct({ closed: Schema.Boolean, fenced: Schema.Boolean, ended: Schema.Boolean, keptUntil: Schema.NullOr(Schema.Number), stale: Schema.optional(Schema.Boolean) }), description: "The writer's watch on its reader's lease (Invariant Q, the writer watches): fenced now if the lease has lapsed; whether the reader has closed, the call is fenced (and until when it is kept), and its end is in" }),
    // (for tests' handshakes, scripts/held-bound.mjs: what a call's caller has said it read, when it last polled, and
    // whether its producer waits for room, as JSON; `call`: a pool inbox's, "" a single call's inbox)
    held: method({ input: { call: Schema.String }, success: Schema.String, description: "What a call's caller has read, as JSON (for tests)" }),
    // (`at`: each element's index in its stream, as `push`'s `i`, decision 462)
    pushAll: method({ input: B.inbox.pushAll, success: Schema.Void, description: "Elements, in order, as JSON" }),
    applied: method({ input: B.inbox.applied, success: Schema.Void, description: "The actor has applied n of a sender's elements (`s`), its answer to that sender's `~inwait` (ticket 111): its next poll or take is told" }),

    hold: method({ input: { millis: Schema.Number }, success: Schema.Void, description: "For tests, with its component's trace setting \"1\" (else nothing): holds this inbox's invocations for a time" }),
    timeUp: method({ input: { call: Schema.String }, success: Schema.Void, description: "For tests, with its component's trace setting \"1\" (else nothing): a fenced call's time is up now (`call`: on a pool inbox, the slot that call holds)" }),
    drop: method({ input: { call: Schema.String }, success: Schema.Void, description: "For tests, with its component's trace setting \"1\" (else nothing): the slot a call holds on this pool inbox freed under it now, as if both its parties had released it" }),
    lapse: method({ input: {}, success: Schema.Void, description: "For tests, with its component's trace setting \"1\" (else nothing): a record's readers' later looks taken as lapsed, as past its deadline a lease after their last look" }),
    fence: method({
      input: B.inbox.fence,
      success: Schema.Struct({ refused: Schema.Boolean, begun: Schema.Boolean }),
      description: "A router's function call's run: its worker begins it, unless its router has refused it (or no reader opened this inbox); its router refuses it, unless it has begun; or looks"
    }),
    // (a function call's cancel, A.4: the promise the call's worker awaits for it, from the worker, its writer; and the
    // cancel, from its reader; whichever comes second completes the promise, so the worker interrupts the run)
    cancelBy: method({ input: B.inbox.cancelBy, success: Schema.Void, description: "The call's worker (its writer): the promise it awaits for a cancel, JSON" }),
    cancelCall: method({ input: B.inbox.cancelCall, success: Schema.Void, description: "The call's reader: cancel the call (its worker's promise completed, now or once it comes)" }),
    // (a submitted invocation's record, Invariant Q's step 2d: its holders are its submitter (`keep`, then `unsent` if
    // the invocation could not be sent), its actor (the writer, `admit` and `attached`, released by `letGo`), its keeper
    // (`finish`), each reader admitted by the actor (`attach`, released by `leave`) and its deadline's waker (`expire`))
    keep: method({
      input: B.inbox.keep,
      success: Schema.Void,
      description: "Make this inbox a submitted invocation's record, kept for its receipt; `holder`, its submitter (JSON), registered"
    }),
    unsent: method({ input: B.inbox.unsent, success: Schema.Void, description: "The submitter's last word: the invocation could not be sent, so the record is kept its retention from now, then deleted, with no writer's release" }),
    finish: method({ input: B.inbox.finish, success: Schema.Void, description: "A submitted invocation's end, or a router's call's, as JSON" }),
    admit: method({
      input: B.inbox.admit,
      success: Looked,
      description: "A reader's first look, through the record's actor (`holder`, JSON), which registers the reader (`reader`, a Holder as JSON) as a holder; none past the record's deadline"
    }),
    attach: method({
      input: B.inbox.attach,
      success: Looked,
      description: "An admitted reader's later look (`holder`, the reader, JSON): the record and its elements from an offset; each look renews its lease. None once its lease lapsed past the deadline"
    }),
    peek: method({
      input: B.inbox.peek,
      success: Looked,
      description: "A look at the record by a router that is no reader of it (`shem calls`, a cancel, ticket 32's merge with tickets 67 and 70): the record and its end, no element, nothing registered; none past the deadline. An empty agent (a record already deleted, made again by this look) registers its looker (`holder`, JSON), whose `leave` closes it"
    }),
    leave: method({ input: B.inbox.leave, success: Schema.Void, description: "An admitted reader's last word (Invariant Q): it has the end, or is done with the record" }),
    expire: method({ input: B.inbox.expire, success: Schema.Void, description: "The record's deadline, from its waker (`holder`, JSON): it is deleted once its writer and its readers have released it" }),
    attached: method({
      input: B.inbox.attached,
      success: Schema.Struct({ lapsed: Schema.Boolean, left: Schema.Boolean }),
      description: "The actor's watch on a re-attached router (its agent id): whether its lease has lapsed (no look for `CALLER_LEASE`), or it has left"
    })
  }
})
/** A submitted invocation's record (an inbox kept for its receipt): its actor and method, and its retention (ms, its
 *  submission's, `Invocation.withRetention`, or the host's). */
const Kept = Schema.Struct({ actor: Schema.String, key: Schema.String, method: Schema.String, retention: Schema.Number })
/** A look at a submitted invocation's record (an inbox's `attach`): the record, if there is one, its elements from an
 *  offset, its end, its deadline once its end has stamped one, and whether it was past that deadline for a new attach. */
/** By sender (its `s`), what an actor has applied of its elements (`applied`, ticket 111), as a method answers it:
 *  a list, as Golem's schema model has no index signatures. */
const AppliedList = Schema.Array(Schema.Struct({ s: Schema.String, n: Schema.Number }))
type AppliedSeen = typeof AppliedList.Type
/** An inbox's `applied`, as `AppliedList`. */
const appliedList = (a: Readonly<Record<string, number>>): AppliedSeen => Object.entries(a).map(([k, n]) => ({ s: k, n }))
const Looked = Schema.Struct({ kept: Schema.NullOr(Kept), elements: Schema.Array(Schema.String), end: Schema.NullOr(Schema.String), until: Schema.optional(Schema.NullOr(Schema.Number)), past: Schema.Boolean,
  // (by sender, what the actor has applied of its elements, as it last said, `applied`: a reader's input bound, ticket 111)
  applied: Schema.optional(AppliedList) })
/**
 * What a caller holds is bounded (`shem/internal/bounds.ts`, as on every provider). A caller that reports what it reads
 * (its reply-to marked `reads`: a router's call, a call from a function's worker) polls its inbox for more only once it
 * has read all it had (`from`: what it has been given, which the inbox then drops), and says with each poll, and with a
 * touch (a poll that takes nothing) at least every `POLL_MAX` while it has not, what its consumer has read: `read`
 * elements of `readChars` characters, each element's characters those of its JSON as the wire carries it. A producer
 * whose next answer would leave the caller holding more waits, and tells the inbox (`waitRoom`) what it has answered
 * and what it would add; the first poll or touch after which the caller has room for that answers `room`, once per
 * wait, and the poller wakes the producer: an actor by a `~room` wire to its agent, a function's worker by completing
 * the promise it awaits. Until then each poll answers `waits`, and the poller says at once what its consumer reads. The
 * inbox itself calls nothing (a pool inbox never does, decision 415). A wait it has answered `room` for is kept until
 * its producer writes again (`push`, `pushAll`, `finish`) or waits anew (`waitRoom`), and answered `room` again
 * `WAKE_AGAIN` after: a wake that failed, or never landed (its poller's invocation ended first), is offered again to
 * whichever reader polls next, and a producer woken twice reads it as once (ticket 145).
 */
interface Waiting {
  /** whom to wake, as JSON: `{ actor, key }`, or `{ promise }` (a function's worker) */
  readonly wake: string
  /** what the producer has answered the caller, and what it would add */
  readonly n: number
  readonly chars: number
  readonly count: number
  readonly size: number
  /** when a poll last answered `room` for it, its wake not yet seen land (ticket 145) */
  readonly offered?: number
}
const WaitingSchema = Schema.Struct({ wake: Schema.String, n: Schema.Number, chars: Schema.Number, count: Schema.Number, size: Schema.Number, offered: Schema.optional(Schema.Number) })
/** A poll's `room`: whom to wake, and what the caller has read. */
const Room = Schema.Struct({ wake: Schema.String, n: Schema.Number, chars: Schema.Number })
/** The most characters of elements one poll answers (at least one element): the rest at the next, so no answer copied
 *  between Golem's host and an agent is larger than the bound's own elements make it. */
const POLL_CHARS = 1_000_000
/**
 * A stream's order in its inbox (decision 462): its producer numbers each element toward its caller (`i`, from 0, a
 * function call's in its run) and counts them on its end (`count`). The inbox keeps `elements` without a gap, in index
 * order (those from `base` on: element `base + n` is the `n`th), so every reader (a router's poll, a worker's take, a
 * waiter's read, a receipt's look) is given them in order, each once; an element that comes ahead of a gap waits in
 * `ahead` until the gap is filled, and one whose index it has, or that waits, is a re-send, dropped. An end that comes
 * before every element it counts waits in `heldEnd` and becomes the end once they are in, so the end is given only
 * after the last element it counts. An end with no count (one nobody stamps: a fence's, an interruption for a wire that
 * could not be sent) is the end at once; nothing comes after the end.
 */
type Order = { readonly ahead?: ReadonlyArray<{ readonly i: number; readonly value: string }>; readonly heldEnd?: { readonly end: string; readonly count: number } }
/** What a call's inbox holds of its elements. */
type Holding = Order & { readonly elements: ReadonlyArray<string>; readonly base?: number; readonly read?: number; readonly readChars?: number; readonly waiting?: Waiting; readonly keptUntil?: number; readonly polledBefore?: number }
/** How many elements an end counts (its wire's `count`, as JSON), or none. */
const countOf = (end: string): number | undefined => {
  try { const c = (JSON.parse(end) as { readonly count?: unknown }).count; return typeof c === "number" ? c : undefined } catch { return undefined }
}
/** The end, now that every element it counts is in: given, the producer's wait over. */
const withEnd = <S extends Holding & { readonly end?: string | null }>(s: S, end: string): S => {
  const { waiting: _, ahead: __, heldEnd: ___, ...rest } = s
  return { ...rest, end } as unknown as S
}
/** Elements come (`values`, each at its index in `at`), placed by their index (`Order`); an end held for them follows
 *  the last. Nothing is placed after the end. */
const placed = <S extends Holding & { readonly end?: string | null }>(s: S, values: ReadonlyArray<string>, at: ReadonlyArray<number>): S => {
  if (s.end !== undefined && s.end !== null) return s
  const elements = [...s.elements]
  let order: InOrder<string> = { next: (s.base ?? 0) + s.elements.length, ahead: (s.ahead ?? []).map((a) => [a.i, a.value] as const) }
  values.forEach((v, n) => {
    const i = at[n]
    if (i === undefined) return
    const got = arrive(order, i, v)
    if (got === undefined) return
    order = got.state
    elements.push(...got.ready)
  })
  const { ahead: _, ...rest } = s
  const next: S = { ...rest, elements, ...(order.ahead !== undefined && order.ahead.length > 0 ? { ahead: order.ahead.map(([i, value]) => ({ i, value })) } : {}) } as unknown as S
  return next.heldEnd !== undefined && order.next >= next.heldEnd.count ? withEnd(next, next.heldEnd.end) : next
}
/** The call's end comes (`end`, its wire as JSON): the end, or held until every element it counts is in (`Order`).
 *  The first end is kept. */
const ending = <S extends Holding & { readonly end?: string | null }>(s: S, end: string): S => {
  if ((s.end !== undefined && s.end !== null) || s.heldEnd !== undefined) return s
  const count = countOf(end)
  if (count === undefined || (s.base ?? 0) + s.elements.length >= count) return withEnd(s, end)
  // (its producer no longer waits for room: it has sent all it will)
  return { ...withWaiting(s, undefined), heldEnd: { end, count } }
}
/** (traced) how many elements an end that came before them waited for, `came.held` */
// (the ones not in: those ahead of the gap came already)
const heldFor = (s: Holding & { readonly end?: string | null }): number | undefined =>
  s.heldEnd !== undefined ? s.heldEnd.count - ((s.base ?? 0) + s.elements.length) - (s.ahead?.length ?? 0) : undefined
/** What a poll says: the caller has been given `from` elements (those before it are dropped), and has read `read` of
 *  `readChars` characters (none said: an earlier router's, whose call is not bounded). */
const polled = <S extends Holding>(s: S, from: number, read?: number, readChars?: number): S => {
  const base = s.base ?? 0
  const k = Math.min(Math.max(0, from - base), s.elements.length)
  const given = k === 0 ? s : { ...s, elements: s.elements.slice(k), base: base + k }
  return read === undefined || readChars === undefined ? given : { ...given, read: Math.max(s.read ?? 0, read), readChars: Math.max(s.readChars ?? 0, readChars) }
}
/** The call's elements from `from` on, at most `POLL_CHARS` characters of them (at least one element). */
const elementsFrom = (s: Holding, from: number): ReadonlyArray<string> => {
  const es = s.elements.slice(Math.max(0, from - (s.base ?? 0)))
  let chars = 0, n = 0
  while (n < es.length && (n === 0 || chars + es[n]!.length <= POLL_CHARS)) { chars += es[n]!.length; n++ }
  return es.slice(0, n)
}
/** The call's producer's wait, over if its caller now has room for what it would add: whom to wake, with what the
 *  caller has read; and the state without the wait. */
// (the wait kept, marked `offered`, until its producer writes, `resumed`: offered again `WAKE_AGAIN` after, ticket 145)
const roomIn = <S extends Holding>(s: S, now = Date.now()): readonly [typeof Room.Type | undefined, S] => {
  const w = s.waiting
  if (w === undefined) return [undefined, s]
  const n = s.read ?? 0, chars = s.readChars ?? 0
  if (!hasRoom(w.n - n, w.chars - chars, w.count, w.size)) return [undefined, s]
  if (w.offered !== undefined && now - w.offered < WAKE_AGAIN) return [undefined, s]
  return [{ wake: w.wake, n, chars }, { ...s, waiting: { ...w, offered: now } }]
}
/** A poll's answer (or a touch's, `touch`: nothing taken) and the call's state after it: the elements from `from` (at
 *  most `POLL_CHARS` of them), the end once they are all answered, and whether its producer's wait is over (`room`) or
 *  goes on (`waits`). */
const answered = <S extends Holding & { readonly end?: string | null }>(s: S, from: number, touch: boolean, read?: number, readChars?: number) => {
  const [room, x] = roomIn(polled(s, touch ? s.base ?? 0 : from, read, readChars))
  const elements = touch ? [] : elementsFrom(x, from)
  const more = !touch && elements.length < x.elements.length - Math.max(0, from - (x.base ?? 0))
  // (the end is in only once every element it counts is, `Order`: given with the last of them)
  const reply = { elements, end: touch || more ? null : x.end ?? null, ...(more ? { more } : {}), ...(room ? { room } : {}), ...(x.waiting !== undefined ? { waits: true } : {}) }
  return [reply, x] as const
}
/** How a caller polls its inbox: a touch, taking
 *  nothing; with what it has read (`Waiting`). */
// (`aside`: a touch by a router's touch fiber, traced only, for its test hook `touchFail`, ticket 145)
type PollAs = { readonly touch?: boolean; readonly aside?: boolean; readonly read?: { readonly n: number; readonly chars: number } }
/** A poll's answer to a caller: elements, the end once in, and whether its producer waits for room (`Waiting`). */
type Polled = { readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly waits?: boolean; readonly gone?: boolean }
/**
 * A caller's reading of its inbox (`Waiting`): what polls have given it (`gave`) and what its consumer has read of that
 * (`took`, in order). `wait` waits for a read that has the caller read all it was given (it may poll for more), or
 * that its producer waits on, or else until `POLL_MAX` has passed since it last polled or touched (`asked`, with
 * whether the producer waits; `POLL_MAX` from now while it has read all it was given: its poller polls meanwhile).
 */
const reading = () => {
  let given = 0, asked = Date.now(), waits = false
  const sizes: Array<number> = []
  const read = { n: 0, chars: 0 }
  let signal: (() => void) | undefined
  const caughtUp = () => read.n >= given
  return {
    gave: (elements: ReadonlyArray<string>) => { given += elements.length; for (const e of elements) sizes.push(e.length) },
    took: () => {
      read.n++; read.chars += sizes.shift() ?? 0
      if (waits || caughtUp()) { const go = signal; signal = undefined; go?.() }
    },
    read: () => ({ n: read.n, chars: read.chars }),
    caughtUp,
    /** a touch is due: `POLL_MAX` since the last poll or touch */
    due: () => Date.now() - asked >= POLL_MAX,
    asked: (stillWaits: boolean | undefined) => { asked = Date.now(); waits = stillWaits === true },
    wait: Effect.suspend(() => Effect.race(Effect.sleep(caughtUp() ? POLL_MAX : Math.max(1, asked + POLL_MAX - Date.now())),
      Effect.callback<void>((resume) => { signal = () => resume(Effect.void); return Effect.sync(() => { signal = undefined }) })))
  }
}
/** The call's state once its producer writes again (`push`, `pushAll`, `finish`): a wait it was answered `room` for is
 *  over, its wake having landed; one not answered yet is kept (ticket 145). */
const resumed = <S extends Holding>(s: S): S => s.waiting?.offered !== undefined ? withWaiting(s, undefined) : s
/** The call's state with a producer's wait (`waitRoom`), or with none (`wake` "", or `undefined`). */
const withWaiting = <S extends Holding>(s: S, w: Waiting | undefined): S => {
  const { waiting: _, ...rest } = s
  return (w === undefined || w.wake === "" ? rest : { ...rest, waiting: { wake: w.wake, n: w.n, chars: w.chars, count: w.count, size: w.size } }) as unknown as S
}
/** A call fenced, its caller taken as gone by its lease (`WATCH_PACE`): kept `END_KEPT` from `now` for a caller that
 *  was only stalled and resumes. One that had ended keeps its elements and its end; one still running (its invocation
 *  interrupted by the watch) has what was held for its caller dropped, and its end is the interrupted one, so a caller
 *  that comes back hears interruption. */
const fence = <S extends Holding & { readonly end?: string | null; readonly interrupted: boolean; readonly lastPoll: number }>(s: S, handle: string, now: number): S => {
  if (s.end !== undefined && s.end !== null) return { ...s, keptUntil: now + END_KEPT, polledBefore: s.lastPoll }
  // (what waited ahead of a gap, and an end held for it, go with what was held: its end is the fence's, `Order`)
  const { waiting: _, ahead: __, heldEnd: ___, ...rest } = s
  return { ...rest, keptUntil: now + END_KEPT, polledBefore: s.lastPoll, interrupted: true, elements: [], base: (s.base ?? 0) + s.elements.length,
    end: toJson({ t: "end", handle, exit: { _tag: "Interrupt" }, toCaller: true }) } as unknown as S
}
/** A call's inbox as a poll, a take or its writer's look at the lease (`lease`) at `now` finds it: fenced as of its
 *  lease's lapse if its caller's last poll was `CALLER_LEASE` or more before (its writer's looks run as Golem runs
 *  them, so under load one may come only after the caller's next poll), its invocation, if it runs, interrupted by its
 *  writer when its look hears the fence; else as it is. The lease is one rule whenever it is judged: a caller that stalled
 *  longer than its lease has its call fenced. Seen without it: in a parallel run, 2026-12-14, LS-1's router stalled
 *  12 s and was never fenced, its inbox's checks running 2.3 s to 3.1 s apart. */
const lapsed = (x: InboxState, now: number): InboxState =>
  x.watch === null || x.kept || x.closed || x.interrupted || x.keptUntil !== undefined || now - x.lastPoll < CALLER_LEASE ? x
    : fence(x, x.handle, x.lastPoll + CALLER_LEASE)
/** A call's inbox as a poll or a take at `now` finds it: if its writer, once armed (`writerSeen`), has given no sign of
 *  life for `MID_CALL_BOUND`, the call is over for its caller, as decision 485 has it on Cluster and Cloudflare: a caller
 *  that has had elements (any came) hears interruption after them, one that has had none `Unavailable` (`Unconfirmed`,
 *  ran: true). Its elements are kept for the caller; one held ahead of a gap, a producer's wait and an end held for
 *  elements to come are dropped, none coming. The call itself goes on where it runs, as one whose caller went away: its
 *  run's next look at the lease hears it fenced (`lease`). Else as it is: an end in, a call closed, fenced or kept. */
const writerLost = (x: InboxState, now: number): InboxState => {
  if (x.writerSeen === undefined || x.writerLostAt !== undefined || x.kept || x.closed || x.interrupted || x.keptUntil !== undefined
    || (x.end !== undefined && x.end !== null) || x.heldEnd !== undefined || now - x.writerSeen < MID_CALL_BOUND) return x
  const had = (x.base ?? 0) + x.elements.length + (x.ahead?.length ?? 0) > 0
  const { waiting: _, ahead: __, heldEnd: ___, ...rest } = x
  // (an actor call's writer is its actor's agent, decision 776: its watch names the actor; a function call's names none)
  const actor = x.watch?.actor !== undefined && x.watch.actor !== ""
  const why = `${actor ? "its actor's agent" : "its worker"} gave no sign of life for ${Math.round((now - x.writerSeen) / 1000)} s, past the mid-call bound (${MID_CALL_BOUND / 1000} s): frozen in a host call, or busy in its own code`
  return { ...rest, writerLostAt: now,
    end: toJson({ t: "end", handle: x.handle, exit: had ? { _tag: "Interrupt" } : unconfirmedExit(actor ? "actor" : "function", actor ? x.watch!.actor : x.watch?.key ?? "", why), toCaller: true }) } as InboxState
}
/** A submitted invocation's record as a look at `now` sees it (decision 776): its writer, the record's actor's agent,
 *  silent for `MID_CALL_BOUND` while the invocation runs, the look is answered the loss, as `writerLost` has it for any
 *  call's caller (interruption after elements, else `Unavailable` `Unconfirmed` for the actor), but the record keeps
 *  no such end: a writer that comes back and ends the invocation stores its real end, which a later look reads. */
const recordSeen = (x: InboxState, now: number): InboxState => {
  if (!x.kept) return x
  const lost = writerLost({ ...x, kept: undefined, watch: { actor: x.kept.actor, key: x.kept.key, router: "" } } as unknown as InboxState, now)
  return lost.writerLostAt === undefined ? x : { ...x, end: lost.end }
}
/** An inbox's state: the elements, and the watch on a router's caller (its last poll, the actor to interrupt if it
 *  goes away); a pool inbox's, its calls. */
interface InboxState {
  /** A function call's cancel (A.4): the promise its worker awaits for it (`cancelBy`, the writer's), and whether its
   *  reader asked for it before the promise came (`cancelCall`), so that it is completed once both are in */
  readonly cancel?: { readonly promise?: string; readonly wanted?: boolean }
  /** When the last `check` scheduled is due: Golem queues it then, so a poll queued before it, if its caller is there,
   *  runs first (the time `check` judges by). */
  readonly lookDue?: number
  /** (traced only) when its elements and its end came in */
  readonly came?: { readonly pushes: ReadonlyArray<number>; readonly finish?: number; readonly polls: number; readonly held?: number; readonly failed?: number }
  readonly handle: string
  /** its call's elements from `base` on, and what its caller has read */
  readonly elements: ReadonlyArray<string>
  readonly base?: number
  readonly read?: number
  readonly readChars?: number
  /** by sender (its port's `s`), how many of its elements the actor has applied, as it last said (`applied`, ticket 111) */
  readonly applied?: Readonly<Record<string, number>>
  readonly waiting?: Waiting
  /** fenced (`fence`), its caller's lease lapsed: kept until then for a caller that was only stalled and resumes */
  readonly keptUntil?: number
  /** when its caller last polled before it was fenced (`held`: what the fence was judged by) */
  readonly polledBefore?: number
  /** (an earlier revision's: fenced by a poll after the lease lapsed, its invocation to be interrupted by a `check`) */
  readonly interruptDue?: boolean
  /** its stream's order (`Order`) */
  readonly ahead?: ReadonlyArray<{ readonly i: number; readonly value: string }>
  readonly heldEnd?: { readonly end: string; readonly count: number }
  readonly lastPoll: number
  readonly watch: { readonly actor: string; readonly key: string; readonly router: string } | null
  readonly armed: boolean
  readonly interrupted: boolean
  readonly closed: boolean
  readonly checks: number
  /** Invariant R: whether the call's writer (the actor or worker that answers it) may still have a call to this inbox
   *  under way ("open", from its making) or has let it go (`letGo`, through a reaper); none for an inbox an earlier
   *  revision made. `due`: its deletion came due while the writer had not let go, and waits for it. */
  readonly writer?: string
  readonly due?: boolean
  /** Invariant R: the call's reader (its caller's agent id, `open`), which reads it by calls of its own, so it is
   *  deleted only once the reader has let it go (`close`) or Golem has no such agent, or has failed it; none for an
   *  inbox an earlier revision made, or one a take made (never opened: it answers `gone`). */
  readonly reader?: string
  readonly readerFreed?: boolean
  /** Invariant Q: its holders (its reader and its writer, and any other caller that named itself), each registered at
   *  its first call (`heldBy`); and its writer's word that the reader is gone (`letGo`'s `gone`: its agent ended, or
   *  its fenced call's time is up), which stands for the reader's `close` */
  readonly holders?: ReadonlyArray<{ readonly holder: typeof HolderSchema.Type; readonly from: number }>
  readonly readerGone?: boolean
  /** A submitted invocation's record (the inbox is kept for its receipt), its end once in (the wire, as JSON), and its
   *  readers (routers and callers in workers, admitted by its actor), by agent id, with each one's last look. */
  readonly kept?: typeof Kept.Type | null
  readonly end?: string | null
  readonly readers?: Readonly<Record<string, number>>
  /** a record's readers let go as readers past its deadline, their lease lapsed: each hears the record is gone, and
   *  still holds its agent until it leaves (Invariant Q) */
  readonly lapsedReaders?: ReadonlyArray<string>
  /** a record's readers that have left (`leave`), by agent id; its waker's `expire` come (`expired`); its invocation
   *  never sent (`unsent`: no writer will let it go) */
  readonly left?: ReadonlyArray<string>
  /** The readers whose last read (`readerAway`) failed for good, told once in `fork-failed` (`endedBy`, decision 587). */
  readonly unreadReaders?: ReadonlyArray<string>
  /** an empty record's lookers (no record kept: a look made the agent), by agent id, each a registered holder: it
   *  deletes itself once each has left or is away (Invariant Q). Reached only with `deleteHelpers` on (the
   *  coordinator's ruling 3, ticket 32): no first look of Shem's goes straight to a record (it goes through the
   *  actor's `look`, which calls none for a handle it holds no record of, and a cancel asks only once Golem's metadata
   *  has the record), so with deletion off no empty record is made. With it on, a look that races its record's
   *  deletion (a cancel's or the calls listing's `peek`, between finding the record and asking it) makes the agent
   *  again, and without this reclaim it would be kept for good (decision 535's reason). */
  readonly lookers?: ReadonlyArray<string>
  /** (traced only, for tests: every reader's later look taken as lapsed, `lapse`) */
  readonly lapseAll?: boolean
  readonly expired?: boolean
  readonly unsent?: boolean
  /** A function call's run, which its router fences (`fence`): begun by its worker, or refused by its router. */
  readonly run?: "begun" | "refused"
  /** Read by its reader (`read`): an inbox remade by a worker's ask after it was deleted is not, and refuses its run. */
  readonly opened?: boolean
  /** A started function call's writer's last sign of life (decision 719): its run's begin (`fence`), a look of its run's
   *  watch at the lease (`lease`, from a function's worker), or a push once that has armed it; none for any other call. */
  readonly writerSeen?: number
  /** When this inbox took its writer for lost, `MID_CALL_BOUND` after its last sign of life (`writerLost`). */
  readonly writerLostAt?: number
  /** A pool inbox's slots (decision 591), by index: each one's generation, and the call that holds it now (none: free).
   *  Each call's state is a single call's inbox's, these fields' own. */
  readonly slots?: Readonly<Record<string, { readonly gen: number; readonly call?: InboxState }>>
  /** A slot's call: its writer has said a word to it (a push, its end, a look at the lease, its release), so it holds the
   *  slot until its release; one never written to is freed by its reader's `close` of a call not sent, or once its
   *  reader has ended. And: freed by this invocation, its generation to rise (`viaSlot`). */
  readonly wrote?: boolean
  readonly freed?: boolean
  /** A pool inbox's refusals of methods addressed to a slot's earlier call (the last `STALE_KEPT`), for tests. */
  readonly staleSeen?: ReadonlyArray<string>
  /** A pool inbox's incarnation: a nonce drawn in its first turn and kept (decision 591, the coordinator's ruling). */
  readonly incarnation?: string
  /** A slot that is a function call's input (decision 591, F2), not an inbox: what its starter sent, the worker's read
   *  dropping what it has read (`readFrom`), the worker's `close` (with the starter it names, "" for none that calls
   *  it), and whether that starter has sent its `release`. */
  readonly input?: { readonly elements: ReadonlyArray<string>; readonly base?: number; readonly taken?: number; readonly closed?: { readonly starter: string }; readonly released?: boolean }
  /** When a slot's call claimed it. */
  readonly claimedAt?: number
  /** A worker pool's claim agent's worker slots (decision 598), by index: each one's generation, its worker's
   *  incarnation as last heard (`winc`), and the run that holds it now (none: free); when its watch is next due. */
  readonly workers?: Readonly<Record<string, WorkerSlot>>
  readonly workersDue?: number
  /** The reply inboxes of calls it ended for a worker gone, each let go once its reader has closed it or is gone. */
  readonly releasing?: ReadonlyArray<{ readonly inboxType: string; readonly inbox: string; readonly reader: string }>
}
/** A worker slot (decision 598): its generation, its worker's incarnation as last heard, and the run that holds it now:
 *  its call (`handle`, of `name`), where its end goes (`replyTo`, JSON), when it was claimed, the worker incarnation
 *  its address carried (`winc`, "" for none known), and once begun, when and by which incarnation (`began`, `by`), and
 *  for an actor's call its worker's last sign of life (`seen`, its `wBeat`, ticket 146). */
interface WorkerSlot {
  readonly gen: number
  readonly winc?: string
  /** Its worker's retirements so far (its name, `workerIdOf`), and the runs its worker has begun since (`WORKER_RETIRE`). */
  readonly r?: number
  readonly runs?: number
  /** When its last call ended (its run's last word, `wDone`, or ended by name, `endWorkerCall`) while its worker may
   *  still be in that call's invocation: not claimed again until Golem says the worker is idle (`WORKER_CLOSE`). */
  readonly closing?: number
  readonly call?: { readonly handle: string; readonly name: string; readonly kind: "actor" | "function"; readonly replyTo: string; readonly claimedAt: number; readonly winc: string; readonly began?: number; readonly by?: string; readonly seen?: number }
}
/** A helper's holder, as its state keeps it (Invariant Q; `Holder`, `selfHolder`). */
const HolderSchema = Schema.Struct({ id: Schema.String, component: Schema.String, name: Schema.String, durable: Schema.Boolean, reads: Schema.Boolean })
const Watch = Schema.NullOr(Schema.Struct({ actor: Schema.String, key: Schema.String, router: Schema.String }))
const Came = Schema.Struct({ pushes: Schema.Array(Schema.Number), finish: Schema.optional(Schema.Number), polls: Schema.Number, held: Schema.optional(Schema.Number), failed: Schema.optional(Schema.Number) })
/** `Order`, as a snapshot keeps it. */
const AheadSchema = Schema.optional(Schema.Array(Schema.Struct({ i: Schema.Number, value: Schema.String })))
const HeldEndSchema = Schema.optional(Schema.Struct({ end: Schema.String, count: Schema.Number }))
/** `InboxState`, as its snapshot keeps it. */
const InboxStateSchema = Schema.Struct({
  cancel: Schema.optional(Schema.Struct({ promise: Schema.optional(Schema.String), wanted: Schema.optional(Schema.Boolean) })),
  lookDue: Schema.optional(Schema.Number),
  came: Schema.optional(Came),
  handle: Schema.String, elements: Schema.Array(Schema.String), lastPoll: Schema.Number, watch: Watch,
  base: Schema.optional(Schema.Number), read: Schema.optional(Schema.Number), readChars: Schema.optional(Schema.Number), waiting: Schema.optional(WaitingSchema), applied: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  keptUntil: Schema.optional(Schema.Number),
  polledBefore: Schema.optional(Schema.Number),
  interruptDue: Schema.optional(Schema.Boolean),
  ahead: AheadSchema, heldEnd: HeldEndSchema,
  armed: Schema.Boolean, interrupted: Schema.Boolean, closed: Schema.Boolean, checks: Schema.Number,
  writer: Schema.optional(Schema.String), due: Schema.optional(Schema.Boolean),
  reader: Schema.optional(Schema.String), readerFreed: Schema.optional(Schema.Boolean),
  holders: Schema.optional(Schema.Array(Schema.Struct({ holder: HolderSchema, from: Schema.Number }))), readerGone: Schema.optional(Schema.Boolean),
  kept: Schema.optional(Schema.NullOr(Kept)), end: Schema.optional(Schema.NullOr(Schema.String)),
  // (a submitted invocation's record's readers, admitted by its actor, each with its last look: each holds the record
  // past its deadline while its lease is live, ticket 32, and holds its agent until it leaves, Invariant Q)
  readers: Schema.optional(Schema.Record(Schema.String, Schema.Number)), lapsedReaders: Schema.optional(Schema.Array(Schema.String)),
  // (`unreadReaders`: those whose last read failed for good, told once, `endedBy`, decision 587)
  unreadReaders: Schema.optional(Schema.Array(Schema.String)),
  left: Schema.optional(Schema.Array(Schema.String)), lookers: Schema.optional(Schema.Array(Schema.String)), lapseAll: Schema.optional(Schema.Boolean), expired: Schema.optional(Schema.Boolean), unsent: Schema.optional(Schema.Boolean),
  run: Schema.optional(Schema.Literals(["begun", "refused"])),
  opened: Schema.optional(Schema.Boolean),
  writerSeen: Schema.optional(Schema.Number), writerLostAt: Schema.optional(Schema.Number),
  slots: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ gen: Schema.Number, call: Schema.optional(Schema.suspend((): Schema.Codec<InboxState> => InboxStateSchema as never)) }))),
  wrote: Schema.optional(Schema.Boolean), freed: Schema.optional(Schema.Boolean),
  staleSeen: Schema.optional(Schema.Array(Schema.String)), claimedAt: Schema.optional(Schema.Number),
  incarnation: Schema.optional(Schema.String),
  workers: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ gen: Schema.Number, winc: Schema.optional(Schema.String), r: Schema.optional(Schema.Number), runs: Schema.optional(Schema.Number), closing: Schema.optional(Schema.Number),
    call: Schema.optional(Schema.Struct({ handle: Schema.String, name: Schema.String, kind: Schema.Literals(["actor", "function"]), replyTo: Schema.String, claimedAt: Schema.Number, winc: Schema.String, began: Schema.optional(Schema.Number), by: Schema.optional(Schema.String), seen: Schema.optional(Schema.Number) })) }))),
  workersDue: Schema.optional(Schema.Number),
  releasing: Schema.optional(Schema.Array(Schema.Struct({ inboxType: Schema.String, inbox: Schema.String, reader: Schema.String }))),
  input: Schema.optional(Schema.Struct({ elements: Schema.Array(Schema.String), base: Schema.optional(Schema.Number), taken: Schema.optional(Schema.Number), closed: Schema.optional(Schema.Struct({ starter: Schema.String })), released: Schema.optional(Schema.Boolean) }))
})
/**
 * A caller is taken as gone by one rule, as on every provider (shem/internal/bounds.ts, README, Disconnects): at once
 * once Golem has ended its router (its client gone: Golem interrupts the router), or its caller in a worker is done
 * with the call; otherwise once its lease has gone unrenewed for `CALLER_LEASE`. Each poll or touch of the call's
 * inbox renews it: a router, or a caller in a function's worker, polls or touches at least every `POLL_MAX` while the
 * call is open (and a worker's caller of a call that does not stream touches every `CALLER_RENEW`). A call whose
 * caller's lease lapsed is fenced (`fence`). The call's writer watches (Invariant Q): it reads its reader's agent
 * every `ROUTER_SWEEP` and its lease every `WATCH_PACE / 2` (`LEASE_EVERY`), from its own timers; a record looks at its
 * re-attached callers every `WATCH_PACE / 2`.
 */
const WATCH_PACE = 3000
const POLL_MAX = 250
/** How long after a poll answered `room` for a producer's wait, with no word from the producer since, the next poll
 *  answers it again: its wake failed, or never landed (ticket 145). Above a wake's usual landing, which is a sender's
 *  trigger; a wake offered while one is on its way costs a duplicate, which its producer reads as once. */
const WAKE_AGAIN = 5000
/** The longest one wait may last in an ephemeral agent: Golem traps one that waits (a sleep, a promise, a pollable)
 *  this long, `suspend.ephemeral_max_sleep`, "1m" by default (G27: read in Golem 1.6.4's source; measured as a router's
 *  client answered 502 after 60.04 s, G11). Not a setting of Shem's: every wait of its ephemeral agents stays well
 *  under it. */
const EPHEMERAL_WAIT = 60_000
/** How far under `EPHEMERAL_WAIT` every one wait of a router (an ephemeral agent) is bounded (decision 705): Golem
 *  bounds an ephemeral agent's poll with its own `EPHEMERAL_WAIT` timeout (G27, poll.rs), and a router's own timer for
 *  the same wait must never race it. At 60 s each, the router's timer won by the few milliseconds since the wait began,
 *  and lost would mean the router trapped, its call answered 502. 10 s: far over a timer's lateness on a loaded server
 *  as measured (ticket 32's D runs: timer-prompt at most 364 ms, interrupt-prompt at most 607 ms). scripts/scripts-check.mjs holds
 *  `ROUTER_WAIT`, `POLL_BOUND`, `ATTACH_BOUND` and `REQUEST_BUDGET` within `EPHEMERAL_WAIT - EPHEMERAL_MARGIN`. */
const EPHEMERAL_MARGIN = 10_000
/** The longest one wait of an ephemeral agent (a router, a waiter, the creator, the reaper) may last (decision 706):
 *  `EPHEMERAL_WAIT - EPHEMERAL_MARGIN`, 50 s. A wait that must last longer is several such waits (`startedStepped`, a
 *  poll asked again), each within it. */
const ROUTER_WAIT = EPHEMERAL_WAIT - EPHEMERAL_MARGIN
/**
 * How long a router waits for its call's inbox to answer one poll, the re-poll after a failure included (decision 614):
 * past it the router abandons its own wait (it times out its own fiber, sending nothing more into the inbox) and its
 * call ends `Unavailable` `Unconfirmed`. Provisional, 60 s, until measured: the slowest poll of a full run (each poll
 * over `POLL_SLOW`, traced, kept in ShemLog `poll-slow-<k>s`, said at a run's end by golem-server.mjs) and a margin.
 */
// (50 s, one router wait: `ROUTER_WAIT`, decisions 705 and 706; 60 s before, racing Golem's own timeout)
const POLL_BOUND = ROUTER_WAIT
/** A poll at least this slow is kept for the measure of `POLL_BOUND` (traced only). */
const POLL_SLOW = 1_000
/**
 * How often a router looks in its own oplog for Golem's cancel of its invocation (`cancelled`). Golem takes a client
 * gone by interrupting its router and cancelling the request's invocation, together; it drops the interrupt of a
 * router whose invocation it has picked up but not yet started ("Attempted interrupting worker which is idle"), and
 * then the router runs on, sending the call and renewing its caller's lease, until Golem stops it about 60 s later.
 * The cancel is still recorded in the router's oplog (`cancel-pending-invocation`) while the invocation is pending, so
 * a router that finds it there takes its caller for gone, stops its call, and ends (README, Disconnects).
 */
const CANCEL_LOOK = 1000
/** The pages (of 100 entries, Golem's) a router's look reads at most: each look's own reads add entries to the oplog
 *  it reads, so a look that read until none were left would never end. */
const CANCEL_PAGES = 3
/** How many failed router requests' causes the component's log keeps (`Shem<Scope>Log("router")`), the latest; an
 *  earlier one is dropped, and counted. */
const LOG_KEPT = 64
/**
 * The wires this component's callers (routers, workers, inboxes, watchers) send to actors' agents go through a fixed
 * pool of sender agents (`ShemSender("pool-2-<n>")`, `INBOX_POOL` of them, made and moved by a deploy, the reaper's
 * `pool`), one by the target agent's hash (`senderSlot`): a durable agent runs one invocation at a time, so every wire
 * to one agent from this component is sent in the order its senders handed it over, whoever they are, and a send costs
 * one invocation of an agent that exists, no new agent (README, Behaviour worth knowing; decision 498). The `2` is the
 * name the pool inboxes had before Invariant Q removed them; the senders keep it.
 */
const INBOX_POOL = 16
const POOL = "pool-2"
const senderSlot = (agent: string) => `${POOL}-${parseInt(sha256(agent).slice(0, 8), 16) % INBOX_POOL}`
/**
 * Decision 591: a call's inbox is a slot of one of its component's pool inboxes (`ShemInbox("pool-3-<n>")`, made once,
 * never deleted by Shem), named `pool-3-<n>~<incarnation>~<slot>~<gen>~<handle>` where a reply-to names an inbox: the
 * agent, its incarnation (a nonce it draws in its first turn and keeps in its state, so that one an operator deleted and
 * Golem made again, its generations starting over, is told apart: the coordinator's ruling), the slot, the slot's
 * generation when the call claimed it, and the call's handle. Every method given a slot acts on it only if its
 * incarnation, generation and handle are the slot's now (`SlotAt`); a slot is freed by the later of its reader's and its
 * writer's last word, and its generation then rises, so nothing addressed to an earlier call reaches a later one.
 */
const INBOX_POOL_NAME = "pool-3"
/** A component's function workers (decision 598): `pool.workers` of them, `w-3-<j>-<i>`, claimed through
 *  `WORKER_SLOTS` slots in each of its claim agents, `wpool-3-<j>`, inbox agents never deleted. */
const WORKER_POOL_NAME = "wpool-3"
const WORKER_SLOTS = 8
/** Worker slot `i` of claim agent `j`, in its `r`th retirement (`WORKER_RETIRE`): `w-3-<j>-<i>`, then `w-3-<j>-<i>-r<r>`. */
const workerIdOf = (j: number, i: number, r = 0): string => r === 0 ? `w-3-${j}-${i}` : `w-3-${j}-${i}-r${r}`
/** A pooled worker is retired after this many runs (ticket 32): its last run's address says so (`WorkerAt.last`), and
 *  the worker deletes itself once that run's closing work is done, as a per-call worker does (behind `deleteHelpers`,
 *  decision 503: with it off the retired worker is left, ticket 91); its slot moves to a worker of a fresh name in the
 *  turn that frees it after that run, so no claim reaches the retired one. Golem keeps every oplog entry of a live agent (G33: a pooled worker's stores about 3.3 KB a run, compressed,
 *  and none trimmed behind snapshots), so this bounds what one worker keeps to about 3.3 MB, and a full pool of 64 to
 *  about 210 MB, while the cost of making a worker again is spread over 1000 runs. */
const WORKER_RETIRE = 1000
/** A pooled run's address (decision 598): its claim agent, that agent's incarnation, the slot, its generation, and the
 *  worker's incarnation as the slot last heard of it ("" for none). */
type WorkerAt = { readonly agent: string; readonly inc: string; readonly i: number; readonly gen: number; readonly winc: string
  /** The worker's last run before it is retired (`WORKER_RETIRE`): it deletes itself after it. */
  readonly last?: boolean }
/** How long a claimed worker slot waits for its run to begin before its claim agent ends the call by name and frees it
 *  (decision 598): 3 `FIRST_START`, as a latch call's worker is given to start (Golem once took 71 s to make one under
 *  load, README); a run that begins later is refused, its slot's generation past. */
const WORKER_BEGIN = 180_000
/** How long a freed worker slot waits for its worker's last invocation to end before its claim agent takes it for left
 *  open and retires the worker (ticket 164). A run's end is its code's: Golem does not finish an invocation while a
 *  promise await it started is pending (G52), so a function whose own await (one Shem cannot see) was left by an
 *  interrupt keeps its worker in that invocation for good, and a run sent to it would queue behind it, never begun.
 *  So a slot freed by its run's last word (`wDone`), or whose call was ended by name, is claimed again only once Golem
 *  says its worker is idle (or gone), its metadata read at the claim; until then the claim passes it by. Past this,
 *  its worker is retired as at `WORKER_RETIRE`, the slot moving to a fresh name, and the old one is left, named in
 *  ShemLog `worker-left`: never deleted (decision 503), one left agent for each such invocation. 60 s, as
 *  `FIRST_START`: a worker's closing work after its last word is a few host calls. */
const WORKER_CLOSE = 60_000
/** A function worker's snapshot, every this many of its invocations (decision 591): it is never deleted, so replay
 *  starts from its last snapshot, not from its first run. */
/** A pooled worker snapshots at the end of every invocation (decision 698): so a resume replays at most its current
 *  run's own entries, never an earlier run's (DR-10's and fn-cancel-suspended's resumes replayed thousands from its
 *  creation, everyN(50) never reached). Golem offers no host call by which an agent snapshots itself when it chooses
 *  (the bug package's G71), so the bound is a policy's: every invocation. */
const WORKER_SNAPSHOT_EVERY = 1
/** A component's timer agents (decision 599): its timed function calls are kept in `timers-<i>`, function workers never
 *  deleted, each with no cap on its pending calls. */
const TIMER_AGENTS = 16
const POOL_DEFAULTS = { inboxes: 16, slots: 64, workers: 64 } as const
const poolSizes = (given: { readonly inboxes?: number; readonly slots?: number; readonly workers?: number } | undefined) => {
  const out = { ...POOL_DEFAULTS, ...given }
  for (const [k, v] of Object.entries(out)) if (!Number.isInteger(v) || v < 1) throw new Error(`host: pool.${k} is ${String(v)}, not a whole number of at least 1`)
  return out as { readonly inboxes: number; readonly slots: number; readonly workers: number }
}
/** A call's slot as a reply-to names it. */
export const slotName = (agent: string, inc: string, i: number, gen: number, handle: string): string => `${agent}~${inc}~${i}~${gen}~${handle}`
/** The slot a name names, if it is one (else a record's own agent, `rc-<uuid>`, or an earlier revision's inbox). */
export const slotOf = (name: string): { readonly agent: string; readonly inc: string; readonly i: number; readonly gen: number; readonly handle: string } | undefined => {
  const m = /^(pool-3-\d+)~([^~]+)~(\d+)~(\d+)~(.+)$/s.exec(name)
  return m === null ? undefined : { agent: m[1]!, inc: m[2]!, i: Number(m[3]), gen: Number(m[4]), handle: m[5]! }
}
/** The pool inbox a call's handle asks first (its hash), of `inboxes`; a full one sends it on to the next. */
const poolInboxOf = (handle: string, inboxes: number, k = 0): string => `${INBOX_POOL_NAME}-${(parseInt(sha256(handle).slice(0, 8), 16) + k) % inboxes}`
/** A pool inbox's client given a slot (decision 591): each method that addresses a slot given this one; the client as
 *  it is for a name that is no slot. Its methods are the inbox's own, so a client of it is a client of the inbox. */
const slotClient = (remote: any, s: ReturnType<typeof slotOf>): any => s === undefined ? remote : shadow(remote, Object.fromEntries([...SLOTTED].filter((k) => typeof remote[k] === "function").map((k) => {
  const m = remote[k], given = (input: unknown) => ({ ...(input as object), slot: { inc: s.inc, i: s.i, gen: s.gen, handle: s.handle } })
  const call: any = (input: unknown) => m(given(input))
  call.trigger = (input: unknown) => m.trigger(given(input))
  call.schedule = (when: unknown, input: unknown) => m.schedule(when, given(input))
  call.withScopeCard = (card: unknown) => (input: unknown) => m.withScopeCard(card)(given(input))
  return [k, call]
})))
/** The inbox methods that address a slot (their body has `slot`, src/wire-bodies.ts). */
const SLOTTED: ReadonlySet<string> = new Set(Object.keys(B.inbox).filter((k) => "slot" in (B.inbox as Record<string, object>)[k]!))
/** The words a call's writer says to its inbox: one makes the writer a holder of its slot until its release. */
const WRITER_WORDS: ReadonlySet<string> = new Set(["push", "pushAll", "applied", "finish", "waitRoom", "lease", "letGo", "refused", "fence", "inRead", "inClose"])
/** What a method addressed to a slot's earlier call answers (decision 591): what a call that is over answers, so that its
 *  caller stops (a poll's end interrupted, a take's `gone`, a lease closed and fenced, a fence refused). */
const SLOT_STALE: Readonly<Record<string, unknown>> = {
  read: [], poll: { elements: [], end: null, stale: true }, take: { elements: [], ended: false, gone: true },
  lease: { closed: true, fenced: true, ended: true, keptUntil: null, stale: true }, fence: { refused: true, begun: false }, waitRoom: "null", held: "null",
  inRead: { elements: [], stale: true }, inTaken: { taken: 0, stale: true }
}
/** For tests, traced: how late a call's worker says its input slot to its actor (early-input.mjs). */
const LATE_CANCEL_BY = 15_000
/** How many refusals of stale methods a pool inbox keeps for tests. */
const STALE_KEPT = 50
/** The slot a refused call's origin names (its `callId`, `refuseToOf`), if it is one. */
const slotIn = (callId: string): typeof SlotAt.Type | undefined => {
  try {
    const c = JSON.parse(callId) as { readonly slot?: { readonly inc?: unknown; readonly i?: unknown; readonly gen?: unknown; readonly handle?: unknown } }
    return typeof c.slot?.inc === "string" && typeof c.slot.i === "number" && typeof c.slot.gen === "number" && typeof c.slot.handle === "string" ? { inc: c.slot.inc, i: c.slot.i, gen: c.slot.gen, handle: c.slot.handle } : undefined
  } catch { return undefined }
}
/** How long the reaper's `pool` waits, in all, for the senders it updates to be on its revision. */
const POOL_UPDATE_BOUND = 60_000
/** How often a call's writer looks at its reader's agent (Invariant Q, the writer's watch: the coordinator's ruling,
 *  2026-12-16, point 1), a host call reading its metadata: one Golem has ended (a router whose caller went away) has
 *  the call interrupted, and its inbox let go. The pace the pool inboxes' sweep had, measured there: at 1.5 s, a call
 *  that came just after a sweep had its router ended by Golem 1,642 ms before its invocation was interrupted
 *  (deploy-check-1797186833680); at 0.5 s, with a look at the routers between sweeps, the end wire came 15 ms to
 *  143 ms after Golem's interrupt on servers running only test.sh (scripts/interrupt-prompt.mjs, its header). A read
 *  took 1.4 ms at the median and 306 ms at most in a deploy (3,210 reads, handover-prompt 2026-12-15). So a reader's
 *  end is acted on within `ROUTER_SWEEP` plus one read plus a wake-up's lateness (scripts/timer-prompt.mjs's bound)
 *  of Golem's ending it: interrupt-prompt's `PROMPT`. Every `LEASE_EVERY`-th look also reads the reader's lease from
 *  the inbox (`lease`). */
const ROUTER_SWEEP = 500
/** The longest sleep of a function run's own loops (its poll and its watch) while the run is live (decision 697): a
 *  longer gap is slept in steps of it, and the loop ends at the first step after its run has ended, so the run's end
 *  joins its loops within one step rather than interrupting a sleep (an interrupted durable sleep is a `Cancelled`
 *  entry, whose order against the run's other completions the scheduler decides: G69's fourth sighting). */
const RUN_STEP = 250
/** For tests, traced only: how long a run's end is held at a beat-hold point (`x-shem-test-beat-hold`, ticket 146's
 *  beat-replay.mjs), long enough for the script to see the point in the worker's oplog and interrupt it there, a few
 *  polls of 250 ms; under the slot's `MID_CALL_BOUND`, so the held run is never cut for its silence. */
export const BEAT_HOLD = 15_000
/** How many of the writer's looks (`ROUTER_SWEEP`) go by between two reads of its reader's lease (`lease`, a call of
 *  the inbox): `WATCH_PACE / 2`, the pace at which a single call's inbox looked at its lease before (`check`), whose
 *  fences scripts/leases.mjs's `SLACK` measured (LS-1, LS-3, LS-4). */
const LEASE_EVERY = Math.round(WATCH_PACE / 2 / ROUTER_SWEEP)
/** How long a call must have lasted for its reader, closing its inbox, to tell its writer (`~closed`): the start of the
 *  watch's first gap over `WATCH_PACE` (src/watch-pace.ts, `tellAfter`; 3,500 ms). */
const TELL_AFTER = tellAfter(ROUTER_SWEEP, WATCH_PACE)
/** How long after its call ends a helper agent is deleted (its last invocation has returned by then). */
const REAP_DELAY = 2000
/** How many actors' agents an agent remembers it knows to exist (`ensureMade`): past that, the one it used least
 *  recently is forgotten. */
const MADE_KNOWN = 1024
/** How long one REST call to Golem may take; how long a router spends starting a request's call, from when its
 *  request began, so that a request gets its answer (200 or 503) within the 60 s Golem gives a router, and its caller's
 *  own deadline is Shem's answer, not silence: Golem itself does not end a router that waits in an awaited call, one
 *  waiting 120 s answered at 121 s, 2026-12-15. */
const REST_TIMEOUT = 10_000, REQUEST_BUDGET = 40_000
/** How many times a helper asks Golem to delete it when Golem answers 500 (the deletion of an agent with an invocation
 *  under way can, G17), `REAP_DELAY` apart, the wait doubling: then it logs that it could not, and is left. */
const DELETE_TRIES = 5
// (an input agent's reads of its worker, `closeMayCome`: 2 s, 4 s, 8 s between them, as a DELETE's retries)
const CLOSE_READS = 4
/**
 * How long an outside caller's waiter (`ShemCall`'s `invoke` and `stream`, an ephemeral agent: Invariant Q, step 2e)
 * sleeps between two polls of its call's inbox once nothing comes: from 25 ms after a poll that took something, the
 * wait doubling to this. A cost knob, not a bound: each poll is one invocation of the call's inbox (deleted once the
 * call is over, so no storage stays), so a call that runs for long costs about one poll per `WAITER_POLL`; shorter
 * hears the end sooner, by up to the difference. Set to the router's ceiling (`POLL_MAX`), so a call answers as
 * promptly through a waiter as through the router. What bounds it is measured: each wait must stay well under
 * `EPHEMERAL_WAIT` (G27), and under the caller's lease (`CALLER_LEASE`), which each poll renews; the check below holds
 * it to a quarter of the smaller.
 */
const WAITER_POLL = POLL_MAX
if (WAITER_POLL > Math.min(EPHEMERAL_WAIT, CALLER_LEASE) / 4) throw new Error("WAITER_POLL must stay well under EPHEMERAL_WAIT and CALLER_LEASE")
/**
 * How long a caller waits for Golem to answer the first invocation of an agent its call needs (`startedBy`), from the
 * agent starting lags measured on Golem 1.6.4: about 0.3 ms from a call's arrival to the agent's start in the
 * executor's log, none of 1,106 creations over 0.53 s through three deploys of an aged server, and the longest, an
 * agent of a just-deployed revision waiting for that revision's load, 46.4 s (6.8 s to 46.4 s from about 24
 * revisions; the Golem report, section 3; `FIRST_START_MEASURED`). 60 s is that longest wait with a quarter more,
 * rounded up: a call that would start after a slow load still does, and one Golem holds before the agent starts (seen
 * once, never answered) is heard. A total, not one wait (decision 706): a durable agent waits it in one
 * (`startedDurable`); an ephemeral agent never waits longer than `ROUTER_WAIT` at once, so it waits it in steps where
 * its call may be asked again (`startedStepped`), else within its own deadline (`startedWithin`). A router's deadline,
 * its request's `REQUEST_BUDGET` (40 s), comes first, below the measured start: a routed call can end on a slow first
 * start that a durable caller would wait out (the request's budget, not a race).
 * A router's own wait ends sooner if its request's deadline (`REQUEST_BUDGET` from its start) comes first.
 */
const FIRST_START = 60_000
/** The longest agent start measured (46.4 s, an agent of a just-deployed revision waiting for its load, Golem 1.6.4):
 *  scripts-check.mjs holds `FIRST_START` at least a quarter over it (decision 706). */
const FIRST_START_MEASURED = 46_400
/**
 * The mid-call bound on Golem (decision 719, amending decision 485; ticket 81): how long a started function call's
 * writer, its worker, may lawfully give no sign of life. A live run's watch looks at its reader's lease at least every
 * `IN_RUN_CAP` (its gaps double from `ROUTER_SWEEP` to that cap, and from 2 s on it reads the lease every look), and a
 * worker that Golem stops (an executor restart, a recovery, a reload) comes back within `FIRST_START`, the bound on an
 * agent's start (derived from the 46.4 s measured, decision 706). Their sum, 68 s, as Cluster's is its first-call bound
 * plus a poll's wait. Past it the worker is taken as lost: frozen in a host call that never returns (ticket 81's run r5),
 * or busy in its own code so long that nothing of it runs, which a caller cannot tell apart.
 */
const MID_CALL_BOUND = FIRST_START + IN_RUN_CAP
/** How often, at most, an actor's agent busy with wires gives each call it writes to a sign of life (`heartbeat`,
 *  decision 776): half `IN_RUN_CAP`, so that one is never more than `IN_RUN_CAP` apart while the agent runs anything. */
const BEAT = IN_RUN_CAP / 2
/** How often a worker running an actor's call gives its claim slot a beat (`wBeat`, ticket 146). The slot's watch, looking
 *  every `WATCH_PACE`, takes the call for lost at `MID_CALL_BOUND` of silence from the last beat to land. A beat is a
 *  trigger, which lands within `FIRST_START` (the bound on its agent's start, as for every call of a live turn), so two
 *  beats land at most this plus `FIRST_START` apart: `IN_RUN_CAP - WATCH_PACE` (5 s) keeps that gap, 65 s, one
 *  `WATCH_PACE` under the bound, the longest period that does. Each beat grows the claim agent's oplog, so no shorter. */
const WORKER_BEAT = IN_RUN_CAP - WATCH_PACE
/**
 * How long a sender looks for an agent it had its creator make (`Sender`'s `create` and `makeInbox`, which trigger the
 * creator and never await it) to be there, in Golem's metadata, before it answers that it is not: the caller's call
 * then fails `NotStarted` (Unavailable, not run). From the trigger-to-visible times measured under the Golem suite's own
 * load (`x-shem-test-create-visible-ms`, creator-checks.mjs's creation-under-load: 150 creations, median 74 ms, p99
 * 1,082 ms, longest 1,109 ms, 2026-12-17) and Golem's creation hold in a deploy (7.9 s): the longer plus a quarter,
 * as for `FIRST_START`, 9.9 s, rounded up (README, Behaviour worth knowing).
 */
const CREATE_VISIBLE = 10_000
/** How often a sender looks for an agent it had made (`CREATE_VISIBLE`), and what it answers when it is not there. */
const CREATE_LOOK = 20, NOT_VISIBLE = "not-visible"
/** How much of its deadline a router keeps, when Golem has not answered a function call's run, for fencing that run
 *  (`fence`, one awaited call to the call's inbox, which its first read made: a started agent's call, which answers in
 *  milliseconds). */
const FENCE_RESERVE = 5_000
/** Golem did not answer the first invocation of an agent a call needs (`startedBy`): of that call's actor or function. */
// (`sent`: the wire's send was given up on, by its creator, which may yet dispatch it: the call may run, `sendWire`)
/** A first start's bound as a shared path takes it (decision 706): a durable caller's `DURABLE` (`FIRST_START`, one wait)
 *  or an ephemeral caller's deadline (a time, waited within `ROUTER_WAIT`). Required wherever it is taken. */
const DURABLE: unique symbol = Symbol("durable")
type StartBy = number | typeof DURABLE
class NotStarted extends Data.TaggedError("NotStarted")<{ readonly kind: "actor" | "function"; readonly name: string; readonly sent?: boolean }> {}
/** Golem's words for an agent it has left Failed: an earlier invocation of it failed (trapped), and Golem runs none of
 *  its invocations until an operator reverts or updates it (ticket 489). */
const FAILED_AGENT = "Previous invocation failed"
/** A wire its sender could not send, as the sender said (`deliverText`): an Error of the sender's text. Of an actor's
 *  agent Golem has left Failed (`FAILED_AGENT` in the text), `agentFailed` is set, so a caller hears it typed
 *  (`agentFailedIn`), never as the router's own 500. */
class SendFailed extends Error {
  readonly agentFailed: { readonly actor: string; readonly key: string } | undefined
  constructor(text: string, actor: string, key: string) {
    super(text)
    this.name = "SendFailed"
    this.agentFailed = text.includes(FAILED_AGENT) ? { actor, key } : undefined
  }
}
/** An actor whose Golem agent failed for good, as its caller hears a call to it (decision 1082, ticket 489):
 *  `Unavailable`, `NotHosted` (nothing hosts the actor now: Golem refused the invocation, so nothing of the call ran,
 *  `ran: false`, 503), naming the actor, its key and Golem's words. No provider leaves an actor so after a crash of its
 *  handler (Shem's actor host ends that call interrupted and goes on, decision 636, as Cluster's entity does); on Golem
 *  only a trap of Shem's own code in the agent does. */
const agentFailedIn = (cause: Cause.Cause<unknown>): ShemProvider.Unavailable | undefined => {
  for (const r of cause.reasons) {
    const e = Cause.isFailReason(r) ? r.error : Cause.isDieReason(r) ? r.defect : undefined
    if (e instanceof ShemProvider.Unavailable && e.reason._tag === "NotHosted" && e.reason.detail?.includes(FAILED_AGENT) === true) return e
    if (!(e instanceof SendFailed) || e.agentFailed === undefined) continue
    const { actor, key } = e.agentFailed
    return new ShemProvider.Unavailable({ kind: "actor", name: actor, reason: { _tag: "NotHosted", detail: `${actor}/${key}: Golem left its agent Failed (an earlier invocation of it failed, and Golem runs none until an operator reverts or updates the agent): ${e.message.slice(0, 600)}` }, ran: false })
  }
  return undefined
}
/** A wire not sent: its agent is not there and the wire creates none (Invariant R, `deliverTo`). */
class NoSuchActor extends Error {}
/**
 * A router request's trace, for tests only: with the component's trace setting `"1"` in its environment
 * (`traceVariable(scope)`: `SHEM_GOLEM_TRACE` for a host with no scope, `SHEM_GOLEM_TRACE_OTHER` for `other`), each router
 * request records when each step of its path happened (this clock, ms) and its response carries them in an
 * `x-shem-trace` header (JSON: `[step, ms since the request was received]`, the receipt's time in
 * `x-shem-trace-t0`, the router agent's id in `x-shem-trace-agent`), and a call's inbox returns, with each poll, when its elements and its end came in. Without it,
 * nothing is recorded and no header is added. scripts/deploy-check.mjs keeps the traces.
 */
/** An actor's agent as its metadata says (`targetOf`): absent, or present on a revision. */
type Target = { readonly _tag: "absent" } | { readonly _tag: "present"; readonly revision: number }
/** Present agents known to a sender, by `[actor, key]` (JSON), each with its latest revision known, in the order first
 *  noted; `rev`: the sender's own revision when it was filled. */
type TargetCache = { readonly rev: number; readonly known: Readonly<Record<string, number>> }
/** Where a sender keeps its `TargetCache`; and, an actor's agent, persisted with it: the inboxes whose call's end it
 *  has sent (`ended`, their Golem agent ids, the latest last, `ENDED_KEPT`). */
interface TargetMemo {
  readonly read: Effect.Effect<TargetCache | undefined>; readonly write: (c: TargetCache) => Effect.Effect<void>
  readonly ended?: { readonly read: Effect.Effect<ReadonlyArray<string>>; readonly write: (names: ReadonlyArray<string>) => Effect.Effect<void> }
}
/** How many inboxes whose call's end it sent an actor's agent keeps in its state (`inboxesEnded`): a push to one of
 *  them is a late element, lost, never a new creation (`inboxMade`). Past it, the earliest is forgotten, and a late
 *  push to it asks the creator, as any push to an inbox not known. Each a Golem agent id of under 100 characters
 *  (`Shem<Scope>Inbox("<handle>")`, a handle a prefix and a UUID), so at most about 13 KB of state. */
const ENDED_KEPT = 128
/** How many present agents a sender's cache keeps. */
const TARGETS_KEPT = 1024
type Mark = (step: string, at?: number) => void
const noMark: Mark = () => {}
/** How many entries a read of an agent's oplog asks for a page. */
const OPLOG_PAGE = 100
/** How many pages (of `OPLOG_PAGE` entries) of an actor agent's oplog `GET /<actor>/<key>/history` reads at most (ticket 69). */
const HISTORY_PAGES = 10_000
/** A listing's bound (decision 502): `workers/find` pages of `FIND_COUNT` agents, at most `FIND_PAGES` of them; and how many
 *  of the agents found a listing of calls asks at once. */
const FIND_COUNT = 200, FIND_PAGES = 50, LIST_LOOKS = 8
/** Golem's rendering of an agent id with one string parameter, as its REST API names agents. */
const agentIdText = (type: string, param: string) =>
  `${type}(${JSON.stringify(param).replace(/[\u007f-\u009f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))})`

// Promise ids carry 64-bit integers: JSON with bigints tagged `{ $bigint }`. A user's own object key starting
// with `$` is escaped (one more `$`), so no value of theirs reads as a tag (`{ "$bigint": "5" }` stays an object).
const isPlain = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype
const escapeKey = (k: string) => (k.startsWith("$") ? "$" + k : k)
const unescapeKey = (k: string) => (k.startsWith("$$") ? k.slice(1) : k)
const toJson = (v: unknown): string => JSON.stringify(v, (_k, x) =>
  typeof x === "bigint" ? { $bigint: x.toString() }
  : isPlain(x) ? Object.fromEntries(Object.entries(x).map(([k, y]) => [escapeKey(k), y]))
  : x)
const fromJson = (s: string): unknown => JSON.parse(s, (_k, x) => {
  if (!isPlain(x)) return x
  const keys = Object.keys(x)
  if (keys.length === 1 && keys[0] === "$bigint" && typeof x.$bigint === "string") return BigInt(x.$bigint)
  return keys.some((k) => k.startsWith("$$")) ? Object.fromEntries(Object.entries(x).map(([k, y]) => [unescapeKey(k), y])) : x
})
const bytes = (s: string) => new TextEncoder().encode(s)
const text = (b: Uint8Array) => new TextDecoder().decode(b)

type Outbox = Array<{ readonly to: Address; readonly wire: Wire; readonly at?: number }>
// (`timers`: the agent's timers still to fire, by their time then their arrival, `seq`; Golem's scheduler keeps no
// order between deliveries due at one millisecond, so the agent orders them, as Cloudflare's object does)
// (`id`: a timed call's timer id, `t-...`, which its cancel names (`cancelTimer`, decision 504): a `Trigger-At` the router
// kept here, or a `triggerAt` made in an agent; none for the actor's own timers, which no cancel reaches)
const PendingTimer = Schema.Struct({ at: Schema.Number, seq: Schema.Number, wire: Schema.String, id: Schema.optional(Schema.String) })
// (`local`: wires the agent sent itself still to deliver, left by an invocation that delivered its share)
// (`fns`: the handles of the function calls this actor started and has not released, Invariant Q: it holds their worker
// and input agents, and sends the input agent its release once it has handled the call's end, `releaseInput`;
// persisted, as a release made or not is a host call the replay must make again, so it is never kept in memory only)
// (`created`: a created id's creation (its `init`) has come, even if its actor could not start: it exists, as on memory)
// (`wakers`: until when each of the agent's wakers is asked to sleep, by its index: `Waker`)
// (`bound`: by call, what the actor has answered each caller that reports what it reads (its reply-to marked `reads`),
// `n` elements of `chars` characters, what it last heard the caller has read, and the caller's address; `parked`: wires
// waiting, unapplied, for room for what a caller holds, in order, each with what its turn would add by call (`need`;
// none for one behind a waiting wire of its own invocation, `key` its handle); `pseq` numbers them: see `deliverOne`)
const Bound = Schema.Struct({ n: Schema.Number, chars: Schema.Number, read: Schema.Number, readChars: Schema.Number, to: Schema.String })
const Parked = Schema.Struct({ id: Schema.Number, wire: Schema.String, key: Schema.optional(Schema.String), need: Schema.Record(Schema.String, Schema.Struct({ count: Schema.Number, chars: Schema.Number })) })
/** A call whose reader an actor watches (Invariant Q, `readers`). */
// (`unread`: the watch's last look at its reader failed for good, and was told, `endedBy`, decision 587)
const Watched = Schema.Struct({ id: Schema.String, looks: Schema.Number, ended: Schema.optional(Schema.Boolean), gone: Schema.optional(Schema.Boolean), fenced: Schema.optional(Schema.Boolean), told: Schema.optional(Schema.Boolean), unread: Schema.optional(Schema.Boolean) })
/** An actor's own timer wire for its watch on its calls' readers (Invariant Q, the writer watches). */
const WATCH_WIRE = JSON.stringify({ t: "~watch", p: PROTOCOL })
/** A submitted invocation's record its actor admits readers to (Invariant Q, step 2d, `receipts`): its inbox type, its
 *  retention (ms), its deadline once its end is sent (`until`: the actor lets it go then, and answers no new reader
 *  after), and the re-attached routers it watches while the invocation runs (by agent id: each a `Holder` as JSON, and
 *  how many looks it has had). */
const ReceiptHeld = Schema.Struct({ inboxType: Schema.String, retention: Schema.Number, until: Schema.optional(Schema.Number),
  routers: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ holder: Schema.String, looks: Schema.Number, unread: Schema.optional(Schema.Boolean) }))) })
/**
 * A trigger's reply-to when its caller gave the key (ticket 141; its invoke marked `scope: ""`, so its actor's table holds
 * it by (method, key), ticket 118, and a call or trigger with its key attaches to it or hears its kept end and runs
 * nothing): `sink`, what is sent to it goes nowhere
 * (`flushPlaced`), as a trigger answers no one. It has no inbox and no reader, so nothing watches or lets it go.
 */
const sinkReplyTo = (): Address => ({ kind: "client", id: toJson({ sink: true }) })
/** Whether a client's id is a keyed trigger's reply-to (`sinkReplyTo`). */
const isSink = (id: string): boolean => {
  try { return (fromJson(id) as { readonly sink?: unknown }).sink === true } catch { return false }
}
/** A kept wire as a listing of calls reads it (`keptCall`, which lists an `invoke` answered to no one): a keyed trigger's,
 *  its reply-to a sink (`sinkReplyTo`), as the trigger it is, answered to no one; any other as it is. Without it, a
 *  timed call or a queued trigger given an `Idempotency-Key` was left out of `GET /?calls` (calls.mjs's
 *  golem-calls-list and golem-calls-queued, from ticket 141's sink, bisect cb1). */
const asKept = (wire: unknown): unknown => {
  const w = wire as { readonly replyTo?: Address } | null
  return typeof w === "object" && w !== null && w.replyTo?.kind === "client" && isSink(w.replyTo.id) ? { ...w, replyTo: { kind: "void" } } : wire
}
/** The base of an outside call's invocation key, derived from the outside caller's idempotency key (`outsideKey`). */
const OUTSIDE_KEY_BASE = "shem-golem/outside"
/** The key a router's request gives its call (decision 714): its `Idempotency-Key` (given: the call is one per
 *  (actor, method, key), when it is not empty), else the `Shem-Key` Shem's own client passes on (the invocation's
 *  only), else a fresh one. */
const routerKeyOf = (headers: Readonly<Record<string, string | undefined>>): { readonly key: string; readonly given: boolean } => {
  const given = headers["idempotency-key"]
  return { key: given ?? headers[SHEM_KEY] ?? freshKey(), given: given !== undefined && given !== "" }
}
/** An actor's own timer wire for its records' deadlines (Invariant Q, step 2d): each record past its deadline let go. */
const RECEIPTS_WIRE = JSON.stringify({ t: "~receipts", p: PROTOCOL })
// (`cancels`: the function calls this actor started whose cancel goes through their worker's promise (A.4), by
// handle: the promise, once its worker has said it (`~cancelBy`), whether the function receives, its input slot, which
// the worker claims and says with the promise (decision 591, F2), the elements sent to it before then, in order,
// `pending`, and whether this actor asked for the cancel before the promise came)
const CancelSchema = Schema.Struct({ promise: Schema.optional(Schema.String), receives: Schema.optional(Schema.Boolean), wanted: Schema.optional(Schema.Boolean),
  input: Schema.optional(Schema.String), pending: Schema.optional(Schema.Array(Schema.String)) })
const State = Schema.Struct({ key: Schema.String, host: Schema.NullOr(Schema.String), timers: Schema.optional(Schema.Array(PendingTimer)), cancels: Schema.optional(Schema.Record(Schema.String, CancelSchema)), seq: Schema.optional(Schema.Number), local: Schema.optional(Schema.Array(Schema.String)), created: Schema.optional(Schema.Boolean), wakers: Schema.optional(Schema.Array(Schema.Number)),
  bound: Schema.optional(Schema.Record(Schema.String, Bound)), parked: Schema.optional(Schema.Array(Parked)), pseq: Schema.optional(Schema.Number),
  targets: Schema.optional(Schema.Struct({ rev: Schema.Number, known: Schema.Record(Schema.String, Schema.Number) })),
  fns: Schema.optional(Schema.Array(Schema.String)),
  // (Invariant Q, the writer's watch: the calls whose inbox this actor writes to, by invocation handle, each with its
  // reply-to (`id`, naming its reader), whether it has ended here, whether its reader is gone or its call fenced, and
  // how many looks it has had; `watchAt`, the watch's next look, one armed at a time)
  readers: Schema.optional(Schema.Record(Schema.String, Watched)), watchAt: Schema.optional(Schema.Number), watchGap: Schema.optional(Schema.Number), beatAt: Schema.optional(Schema.Number),
  // (Invariant Q, step 2d: the records of the invocations submitted to this actor, by handle, which it holds as their
  // writer and admits readers to until their deadline)
  receipts: Schema.optional(Schema.Record(Schema.String, ReceiptHeld)),
  // (ticket 32, fix 1: facts about this agent's history, kept in its state so that a replay from a snapshot sees them, as
  // memory would not: `inboxesEnded`, the inboxes whose call's end it sent (`inboxMade`, `ENDED_KEPT`); `refusedOpen`,
  // the fingerprint of the snapshot whose open invocations' callers it has answered `Unavailable` (`deliverOne`))
  inboxesEnded: Schema.optional(Schema.Array(Schema.String)), refusedOpen: Schema.optional(Schema.String) })
/** How many wires an agent sent itself one invocation delivers: the rest wait for a wake-up, behind what others sent
 *  meanwhile (an actor driving itself would otherwise hold its agent, and no caller nor timer would reach it). */
const LOCAL_BATCH = 1000
type State = typeof State.Type
/**
 * An actor agent's actor as `shem inspect` shows it (ticket 66), as JSON: its snapshot (`host`), its timers (the wires
 * it set itself, by their time) and its outbox (the wires it sent itself and has not yet delivered, `local`), split by
 * its implementation; `null` for an agent that holds no actor. Reads only: it changes nothing in the agent's state.
 */
const inspectAgent = (impl: AnyActorImpl, name: string, s: State): string => {
  if (s.host === null) return "null"
  const self: Address = { kind: "actor", actor: name, key: s.key }
  const wireOf = (text: string): Wire | undefined => { try { return fromJson(text) as Wire } catch { return undefined } }
  // (a timer of Shem's own, a control wire (`~watch`, `~receipts`: the writer's watch, the receipts' sweep), is not the
  // actor's: inspect shows none, as no other provider has them, decision 391; mutant inspect-control-timers)
  const timers = (s.timers ?? []).flatMap((t) => { const w = wireOf(t.wire); return w === undefined || (w as { readonly t?: unknown }).t?.toString().startsWith("~") === true ? [] : [{ at: t.at, wire: w, ...(t.id === undefined ? {} : { timer: t.id }) }] })
  const outbox = (s.local ?? []).flatMap((text) => { const w = wireOf(text); return w === undefined ? [] : [{ to: self, wire: w }] })
  return JSON.stringify(inspectedOf(impl as never, { actor: name, key: s.key } as ActorId<string>, JSON.parse(s.host) as HostSnapshot, timers, outbox))
}

/** The host services Golem's dispatcher provides to agent code (`RetryClient`,
 *  `QuotaClient`, ...): the SDK does not export their union, but its router's
 *  types carry it. A function Layer may require these and nothing else. */
export type GolemHostServices = Exclude<Effect.Services<NonNullable<HttpRouter.Options["openApi"]>>, Principal.Principal | Scope.Scope>

/** A router mount path, checked when it is a literal: each path of a union as Golem's `Http.mount`
 *  checks it, and no `{variable}` segment (a router's mount takes only literal ones; decisions 276, 277).
 *  A plain `string` is checked when the component loads. */
export type MountPath<H extends string> = string extends H ? H
  : H extends unknown ? H extends `${string}{${string}` ? { readonly "a router's mount path takes no {variable} segment": H } : Http.ValidMountPath<H> : never

/**
 * Host Shem actors and functions from this Golem component: defines one
 * agent type per actor type, plus the function worker and the waiter.
 * Call it once, at module load (Golem discovers agent types then).
 *
 * `functions`: the function implementations (`Fn.implement` Layers) for the
 * worker agent: every function the actors call (the types check it),
 * requiring at most Golem's host services, provided per call (provide
 * others, `budget` say, before passing them). Actors they create may be
 * hosted by another component.
 */
export const host = <const As extends ReadonlyArray<AnyActorImpl>, const H extends string = never>(options: HostOptions<As, GolemHostServices | ShemProvider.ShemProvider, unknown> & {
  /** This component's name among several hosting Shem (it scopes the
   *  helper agents: `ShemCall` becomes `Shem<Scope>Call`). */
  readonly scope?: string
  /** Serve `Http.handler`'s routes (`POST /<actor>/<key>/<method>`) at this
   *  mount (say `/shem`), through an HTTP router (`Shem<Scope>Http`), so
   *  Effect code elsewhere reaches these actors with Shem's `Http.provider`.
   *  Deploy the router in `golem.yaml` (`httpApi.deployments`). A literal
   *  path is checked (`MountPath`); a helper generic over the path takes a `string`. */
  readonly http?: MountPath<H>
  /** Golem's REST API, for deleting each call's helper agents once the call
   *  ends, and each submitted invocation's record once its retention has
   *  passed (Golem has no host call that deletes an agent): its URL and a
   *  token, read when a helper is deleted (so from the environment or a
   *  secret, not at module load; `cleanupFromEnv`). Required (ticket 32):
   *  without it records were kept for ever, so `host` refuses to start. */
  readonly cleanup: () => { readonly url: string; readonly token: string } | undefined
  /** How long a submitted invocation's record is kept after its end (24
   *  hours when left out), as `ShemProvider.ReceiptRetention` sets it where
   *  a Layer builds the provider (ticket 32). */
  readonly receiptRetention?: Duration.Input
  /** The longest a submission may ask its record be kept (`Invocation.withRetention`): 7 days when left out; one asking
   *  more is kept this long. A `receiptRetention` past it is refused. */
  readonly maxReceiptRetention?: Duration.Input
  /** The bounds of each actor's table of the calls it ran by key (decision 780, ticket 118): how many it keeps
   *  (`count`, 1024 when left out), their bytes in all (`bytes`, 1 MiB) and the most one end may take to be kept
   *  (`endBytes`, 64 KiB; a larger one is kept as having run, and a same-key call hears `Unconfirmed`), as
   *  `ShemProvider.CallTableBounds` sets them where a Layer builds the provider. */
  readonly callTableBounds?: Partial<TableBounds>
  /** The definitions of actor types other components of the application
   *  host, which this one reaches by name: its router (`http`) serves them
   *  as `Http.handler` serves the definitions it is given (an actor type it
   *  neither hosts nor lists here is 404), and its function implementations
   *  resolve them (`ShemProvider.remote({ actors })`). */
  readonly remote?: ReadonlyArray<ActorDefinitionBase<any, any, any>>
  /** Delete each call's helper agents once they are done with (off when left out; decision 503, ticket 32). A helper
   *  deletes itself at its closing gate (a worker once its run has ended, an input agent once its starter's release
   *  and its worker's close are in, a call's inbox once its writer has let it go and its reader has closed it or is
   *  gone, a record once its deadline has passed and each admitted reader has left or is away). Safe only on a Golem with G32 (a call into an agent being deleted aborts the server) and G38 (an RPC
   *  retry re-creates a self-deleted agent) fixed: until then each call leaves its helpers behind (the TODO ticket
   *  names when to turn this on). */
  readonly deleteHelpers?: boolean
  /** The inspection routes' verifier (decision 496: `GET /<actor>`, ticket 65), or a function giving it, read at each
   *  request (so from the environment or a secret, as `cleanup`): without one they answer 403; with one, what it
   *  refuses is 401. Listing actors needs `cleanup` too (501 without it): only its reaping keeps the agents Golem makes
   *  for ids never created out of the list. */
  readonly inspection?: ShemHttp.Verifier | (() => ShemHttp.Verifier | undefined)
  /** Golem's capacity for calls in flight (decision 591): the component's pool of inbox agents (`inboxes`, 16 by
   *  default), each holding `slots` calls at once (64), and its pool of function workers (`workers`, 64), each running
   *  one call at a time. Agents of the pools are made once and never deleted, so a call makes no agent of its own. A
   *  call that finds every slot, or every worker, held waits up to the first-call bound for one to come free, then ends
   *  `Unavailable` with the reason `Exhausted` (503 with `Retry-After` over HTTP): capacity, not semantics. */
  readonly pool?: { readonly inboxes?: number; readonly slots?: number; readonly workers?: number }
}, ..._check: HostedTogether<DeclaredRequirements<As> | Relabelled<As>>) => {   // (a loop harness's tool checks; an actor type listed twice is refused when it runs)
  // (a key it does not read is refused: a misspelled `http` or `scope` served no router, decision 286)
  refuseUnknownKeys("host", options, ["actors", "functions", "scope", "http", "cleanup", "remote", "receiptRetention", "maxReceiptRetention", "callTableBounds", "deleteHelpers", "inspection", "pool"])
  if (options.inspection !== undefined && typeof options.inspection !== "function") throw new Error("host: inspection is not a verifier, or a function giving one")
  /** Whether helpers delete themselves (`deleteHelpers`, decision 503): off, none is deleted. */
  const deleting = options.deleteHelpers === true
  /** The pools' sizes (decision 591), each a whole number of at least 1. */
  const pool = poolSizes(options.pool)
  // (a configuration that cannot keep the retention refused before any work: without Golem's REST API nothing deletes a
  // record, ticket 32)
  if ((options as { readonly cleanup?: unknown }).cleanup === undefined) throw new Error("host: cleanup is missing: Golem's REST API URL and token (cleanupFromEnv reads SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN), through which each submitted invocation's record is deleted once its retention has passed, and each call's helper agents once it ends")
  if (typeof options.cleanup !== "function") throw new Error("host: cleanup is not a function giving Golem's REST API URL and token")
  // (read when an agent starts, in Golem, `GOLEM_AGENT_ID` set: an agent that could not delete a record past its
  // retention refuses to start, naming what is missing; not where the module is loaded outside an agent, as the offline
  // checks load it, with no environment. Golem pre-initializes the module when it builds the component (wizer), with no
  // environment, and starts every agent from that: the module's load is no agent's start, so each Shem helper agent's
  // `init`, and each router request, reads it (`atStart`), as the load does where it runs in an agent; an actor's agent
  // does not, its permission card granting it only its own id)
  let readAtStart = false
  const readCleanup = (): void => {
    if (readAtStart || process.env.GOLEM_AGENT_ID === undefined) return
    let api: { readonly url: string; readonly token: string } | undefined
    try { api = options.cleanup() } catch (e) { throw new Error(`host: cleanup gives no REST API: ${e instanceof Error ? e.message : String(e)}`) }
    if (api === undefined || typeof api.url !== "string" || api.url === "" || typeof api.token !== "string" || api.token === "") throw new Error("host: cleanup gives no REST API URL and token")
    readAtStart = true
    ;(globalThis as Record<symbol, unknown>)[CLEANUP_READ_AT_START] = true
  }
  readCleanup()
  // (for the deploy probe, an agent of no Shem type: what a Shem agent's start reads, read in it)
  ;(globalThis as Record<symbol, unknown>)[READ_CLEANUP] = readCleanup
  /** The read of `cleanup` as an agent starts: a defect, naming what is unset, if it gives no REST API. */
  const atStart: Effect.Effect<void> = Effect.sync(readCleanup)
  /** How long a submitted invocation's record is kept after its end (ms). */
  const retention = receiptRetentionOption("host", options.receiptRetention)
  /** The longest a submission may ask its record be kept (ms, `Invocation.withRetention`). */
  const maxRetention = maxReceiptRetentionOption("host", options.maxReceiptRetention)
  checkRetentions("host", retention, maxRetention)
  /** Each actor's table of calls by key: its bounds (decision 780, ticket 118 stage 5), the defaults where not given. */
  const tableBounds: TableBounds = (() => {
    const b = options.callTableBounds
    if (b != null && (typeof b !== "object" || Array.isArray(b))) throw new Error(`host: callTableBounds ${String(b)} is not an object ({ count?, bytes?, endBytes? })`)
    refuseUnknownKeys("host: callTableBounds", b, ["count", "bytes", "endBytes"])
    try { return checkTableBounds({ ...DEFAULT_TABLE_BOUNDS, ...b }) } catch (e) { throw new Error(`host: ${(e as Error).message}`) }
  })()
  const prefix = "Shem" + pascal(options.scope ?? "")
  /** Whether this component's test trace is on (above): its own setting, named by its scope, which no agent of another
   *  component reads, though Golem gives an agent that one creates its own variables ahead of this component's. */
  const trace = traceVariable(options.scope), traced = () => process.env[trace] === "1"
  /** For tests, traced only (ticket 111's IB checks): the log a sender says, in its first element, it is to record each
   *  wait of its in (`x-shem-test-wait-log: <name>;`); none: undefined. */
  const waitLogOf = (value: unknown): string | undefined => {
    if (!traced()) return undefined
    let text = ""
    try { text = typeof value === "string" ? value : JSON.stringify(value) ?? "" } catch { text = "" }
    return /x-shem-test-wait-log: ([\w-]+);/.exec(text)?.[1]
  }
  /** A wait of a sender at the input bound (the element in hand does not fit, and it waits on its ask), recorded in its
   *  wait log `log` (traced only): what a check reads to tell a sender held at the bound from one only slow to send
   *  (ib-mut3, 2026-12-27: with the router's bound removed, it still sent one element in 4 s, and IB-G4 read it at 7
   *  untaken as if held). */
  const recordWait = (log: string | undefined): Effect.Effect<void> => log === undefined ? Effect.void
    : Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: log }), (c: any) => c.record.trigger({ at: Date.now(), agent: "", text: "wait" }))).pipe(Effect.ignore) as Effect.Effect<void>
  // (creation times, tests only, apart from the trace: `testTimesVariable`; never read from the wire)
  const testTimesVar = testTimesVariable(options.scope), testTimes = () => process.env[testTimesVar] === "1"
  turnTraced.push(traced)
  const helper = { call: `${prefix}Call`, fn: `${prefix}Function`, inbox: `${prefix}Inbox`, reaper: `${prefix}Reaper`, waker: `${prefix}Waker`, watcher: `${prefix}Watcher`, log: `${prefix}Log`, creator: `${prefix}Creator`, sender: `${prefix}Sender` }
  /** The types of Shem's ephemeral agents: a router; an outside caller's waiter; a phantom reaper. Each never replays,
   *  and once its request ends Golem archives its oplog instead of serving it. */
  const ephemeralTypes = [`${prefix}Http`, helper.call, helper.reaper]
  const agents = new Map<string, any>()
  /** An actor type's agent: implemented here, or another component's,
   *  reached by its name (every Shem actor agent has the same shape, so ids
   *  stay location transparent across components). */
  const agentOf = (actor: string) => agents.get(actor) ?? (agents.set(actor, actorAgent(actor)), agents.get(actor))
  const inboxes = new Map<string, any>()
  const inboxOf = (typeName: string) => inboxes.get(typeName) ?? (inboxes.set(typeName, inboxAgent(typeName)), inboxes.get(typeName))
  /** A client of the inbox a name names (decision 591): a slot's pool agent, each of whose methods that addresses a
   *  slot is given this one (`slot`), or, for a name that is no slot (a record's own agent), that agent as it is. */
  const inboxAt = (type: string, name: string): Effect.Effect<any, never, any> =>
    Effect.map(inboxOf(type).client.get({ handle: slotOf(name)?.agent ?? name }), (remote: any) => slotClient(remote, slotOf(name)))

  /** The streaming methods of each actor type: their callers get elements. */
  const streaming = new Map<string, ReadonlySet<string>>()
  /** A key from outside, respelled canonically for actor types hosted here
   *  (the same constructor argument reaches the same agent however it was spelled). */
  const hosted = new Map(options.actors.map((a) => [a.definition.name as string, a.definition]))
  for (const a of options.actors) if (!isImplementation(a)) throw new Error(`host: ${a.definition?.name ?? "an actor"} is not an implementation Actor.implement made of the definition it names`)
  // an actor type is hosted once (a second implementation would never run)
  if (hosted.size !== options.actors.length) throw new Error(`host: an actor type is listed twice (${options.actors.map((a) => a.definition.name).join(", ")})`)
  // the actor types other components host, by definition (an actor type is hosted in one place: here, or elsewhere)
  const remote = new Map<string, ActorDefinitionBase<any, any, any>>()
  if (options.remote !== undefined) {
    if (!Array.isArray(options.remote) || !options.remote.every((d) => d !== null && typeof d === "object" && (d as { kind?: unknown }).kind === "actor")) throw new Error("host: remote is not a list of actor definitions (Actor.define's)")
    for (const d of options.remote) {
      if (hosted.has(d.name)) throw new Error(`host: the actor type ${d.name} is hosted here, and listed in remote`)
      if (remote.has(d.name)) throw new Error(`host: the actor type ${d.name} is listed twice in remote`)
      remote.set(d.name, d)
    }
  }
  /** Every actor type this component knows the definition of: those it hosts, and those other components do (`remote`). */
  const known = new Map<string, ActorDefinitionBase<any, any, any>>([...remote, ...[...hosted].map(([n, d]) => [n, d as ActorDefinitionBase<any, any, any>] as const)])
  /** The user's actor whose Golem agent type this is (`agentName`), for a refusal heard where the call's own actor is
   *  not known (decision 585); a helper's type (an inbox, a worker) is no actor of theirs: undefined. */
  const whoOfAgent = (agentType: string): Who | undefined => {
    for (const a of known.keys()) if (agentName(a) === agentType) return { kind: "actor", name: a }
    return undefined
  }
  // two actor types whose Golem agent names are one cannot both be hosted: Golem compares names in kebab-case
  // (counter and Counter, abc and ABC or a-b-c), and an actor type may not take a helper agent's name (call, function,
  // inbox, http: `Shem<Scope>Call` and the others; adversarial pass 83, Golem refused the component)
  const agentNames = new Map<string, string>()
  for (const h of [helper.call, helper.fn, helper.inbox, helper.reaper, helper.log, helper.waker, helper.watcher, helper.creator, `${prefix}Http`]) agentNames.set(kebabName(h), `Shem's helper agent ${h}`)
  for (const name of known.keys()) {
    const other = agentNames.get(kebabName(agentName(name)))
    if (other !== undefined) throw new Error(`host: the actor type ${name} has the Golem agent name of ${other.startsWith("Shem's") ? other : `the actor type ${other}`} (${agentName(name)}: Golem compares agent names in kebab-case, ${kebabName(agentName(name))})`)
    agentNames.set(kebabName(agentName(name)), name)
  }
  /** An outside call's key and argument, or what is wrong with them (answered, not a trap). */
  // (an argument left out goes as its Schema writes undefined, as Cloudflare's router sends it: for one whose values
  // include null too, `{"$undefined":true}`, not null, decision 257)
  const prepare = (actor: string, key: string, method: string, argument: string): { readonly key: string; readonly argument: unknown } | { readonly error: string; readonly issues?: unknown } => {
    // (an actor type whose definition is not known here: no argument at all, which the hosting agent's host writes through its own
    // Schema, decision 258)
    const leftOut = () => { const d = known.get(actor); return d && Object.hasOwn(d.methods, method) ? encodeJson(methodOf(d, method).schemas.argument, undefined) : undefined }
    // (refused as Http.handler refuses it, with the same words and `issues`, which every Shem router sends)
    let k: string
    try { k = keyOf(actor, key) } catch { const d = known.get(actor); return { error: "the key does not match the actor's constructor", ...(d ? { issues: keyIssuesOf(d.constructorSchema as Schema.Top, key) } : {}) } }
    try { return { key: k, argument: argument === "" ? leftOut() : JSON.parse(argument) } }
    catch { return { error: "the body is not JSON" } }
  }
  const keyOf = (actor: string, key: string) => { const d = known.get(actor); return d ? canonicalId(d, { actor, key }).key : canonicalKey(key) }
  const functions = (options.functions ?? Layer.empty) as Layer.Layer<unknown>
  /** An outside caller's address (a `client`'s id): its promise, and its inbox. */
  type ClientId = { readonly promise?: unknown; readonly inbox?: unknown; readonly inboxType?: unknown; readonly endTo?: unknown; readonly record?: unknown }
  /** Whether a caller's end goes to its inbox rather than its promise: a router's request (ticket 26), marked
   *  `endTo: "inbox"`. A reply-to an earlier Shem version made is not read otherwise (decision 617). */
  const toInbox = (c: ClientId) => c.endTo === "inbox"
  /** Whether a caller is a submitted invocation's keeper, whose promise an interrupted invocation's end completes (ticket
   *  20): marked `record`, or, made by an earlier revision, a keeper by its inbox's handle (`rc-`, the record's). */
  const isRecord = (c: ClientId) => c.record === true || (c.record === undefined && typeof c.inbox === "string" && c.inbox.startsWith("rc-"))

  /** An outbox with each run of elements to one outside caller (by its inbox: not a promise's) as one entry, with each
   *  element's index in its stream (`at`, decision 462: every element toward a caller is numbered, by the actor's host
   *  or a function's executor; one that is not is a defect, logged and not sent). */
  const batched = (outbox: Outbox): ReadonlyArray<Outbox[number] | { readonly to: Extract<Address, { kind: "client" }>; readonly values: Array<string>; readonly at: Array<number> }> => {
    const out: Array<Outbox[number] | { readonly to: Extract<Address, { kind: "client" }>; readonly values: Array<string>; readonly at: Array<number> }> = []
    for (const o of outbox) {
      if (o.at !== undefined || o.to.kind !== "client" || o.wire.t !== "element") { out.push(o); continue }
      const i = o.wire.i
      if (i === undefined) { Effect.runSync(Effect.logError(`an element of ${o.wire.handle} toward its caller has no index (decision 462): not sent`)); continue }
      const last = out[out.length - 1]
      if (last !== undefined && "values" in last && last.to.id === o.to.id) { last.values.push(toJson(o.wire.value)); last.at.push(i); continue }
      out.push({ to: o.to, values: [toJson(o.wire.value)], at: [i] })
    }
    return out
  }
  /**
   * For tests, traced only (`traced()`, in the producer's component): an element to an outside caller whose reply-to
   * is marked `late` (its index; a router marks it for `x-shem-test-late-element`) is held back, across flushes, and
   * sent right after its stream's end, so its caller's inbox gets the end first, as a transport that reorders would
   * deliver them (decision 462; router-stream-late-element). (Held across flushes, not only within one outbox: an
   * actor's elements to a caller that reads go out as its room allows, apart from its end.) A function run's worker
   * holds its own the same way (`ShemFunction`, `lateHeld`). Golem delivers one sender's triggers in order, so nothing
   * else makes this order on Golem.
   */
  const lateHeldFor = new Map<string, Outbox>()
  // (the callers whose stream's end has gone out: an element of theirs after it passes, as the worker's `lateHeld` sends)
  const lateEnded = new Set<string>()
  const lateForTest = (outbox: Outbox): Outbox => {
    const marks = new Map<string, unknown>()
    const markOf = (id: string) => {
      if (!marks.has(id)) { try { marks.set(id, (fromJson(id) as { readonly late?: unknown }).late) } catch { marks.set(id, undefined) } }
      return marks.get(id)
    }
    const lateOf = (o: Outbox[number]) => o.to.kind === "client" && o.wire.t === "element" && o.wire.i !== undefined && markOf(o.to.id) === o.wire.i
    const out: Outbox = []
    for (const o of outbox) {
      const to = o.to
      if (to.kind === "client" && lateOf(o) && !lateEnded.has(to.id)) { lateHeldFor.set(to.id, [...(lateHeldFor.get(to.id) ?? []), o]); continue }
      out.push(o)
      if (to.kind === "client" && o.wire.t === "end") {
        if (markOf(to.id) !== undefined) lateEnded.add(to.id)
        const held = lateHeldFor.get(to.id)
        if (held !== undefined) { lateHeldFor.delete(to.id); out.push(...held) }
      }
    }
    return out
  }
  /** A wire to a call an earlier revision's router collected in a pool inbox (pool inboxes are gone, Invariant Q: each
   *  call has an inbox of its own): dropped, logged. */
  const poolGone = (call: string) => Effect.as(Effect.logError(`shem-golem: a wire to ${call}, a call of an earlier revision's pool inbox, dropped: pool inboxes are gone`), [] as Outbox)
  /** Perform a host's outgoing wires: triggers, schedules, promise completions. */
  // (a wire to the agent sending it never comes here: Golem refuses an agent's call to itself, so its agent keeps it)
  const flush = (outbox: Outbox, cache?: TargetMemo): Effect.Effect<void> => Effect.asVoid(flushPlaced(outbox, cache))
  /** The same; what it gives back is the answers due for invocations that could not be sent (each ends interrupted,
   *  for the sender to deliver: its own agent may be the caller). */
  // (a turn's elements to one outside caller, one after another, go to its inbox in one trigger, `pushAll`, in order:
  // one per element made a turn of 10,000 elements 10,000 of the inbox's invocations)
  // (`cache`: the sender's own, persisted, of the actors' agents it has seen there, `deliverTo`; each element with its
  // index in its stream, and each end with its count, as the host numbered them: the inbox puts them in order and holds
  // the end until they are in, `Order`, decision 462)
  const flushPlaced = (outbox: Outbox, cache?: TargetMemo): Effect.Effect<Outbox> => Effect.map(Effect.forEach(batched(traced() ? lateForTest(outbox) : outbox), (o): Effect.Effect<Outbox, unknown, any> => {
    // (a keyed trigger's elements and end: kept by its actor's table, sent nowhere, `sinkReplyTo`)
    if (o.to.kind === "client" && isSink(o.to.id)) return Effect.succeed([] as Outbox)
    if ("values" in o) return Effect.gen(function* () {
      const client = fromJson(o.to.id) as { readonly inbox: string; readonly inboxType: string; readonly call?: string; readonly made?: boolean }
      if (typeof client.call === "string") return yield* poolGone(client.call)
      // (made first, if need be and another component's, by the creator: never by this agent's push, `inboxMade`)
      const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made, cache)
      // (each write to a caller's inbox owned, Invariant Q: its writer lets it go once none is under way, `letGoInbox`)
      yield* owned(agentIdText(client.inboxType, client.inbox), inbox.pushAll.trigger({ values: o.values, at: o.at, holder: JSON.stringify(yield* selfHolder) }))
      return [] as Outbox
    // (a push its inbox refuses is the answer's loss, a pool call's or a call's own inbox's alike: one being deleted, its
    // call given up on, refuses it, "Cannot enqueue invocation to a deleting worker", and raised, that refusal trapped
    // the actor, which Golem then left Failed for good, router-deliver-late-element)
    }).pipe(Effect.scoped, Effect.catchCause((cause) =>
      Effect.as(Effect.logError(`an answer to an outside caller could not be delivered: ${Cause.pretty(cause)}`), [] as Outbox))) as Effect.Effect<Outbox, unknown, any>
    const { to, wire, at } = o
    switch (to.kind) {
      case "actor": {
        // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
        const key = respelled(hosted.get(to.actor), to.key)
        return Effect.gen(function* () {
          yield* deliverTo(cache, to.actor, key, at === undefined ? toJson(wire) : later(at, toJson(wire)), DURABLE)
          return [] as Outbox
        }).pipe(Effect.scoped,
          // a wire Golem refuses (its agent unreachable) is that wire's loss, not its sender's trap: an invocation
          // ends interrupted, as one to an actor that cannot start (adversarial pass 83)
          Effect.catchCause((cause) => Effect.as(Effect.logError(`a wire to ${to.actor}/${to.key} could not be sent: ${Cause.pretty(cause)}`),
            wire.t === "invoke" ? [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }] as Outbox : [])))
      }
      // (an actor's: it holds the call's worker and input agents, Invariant Q, its calls to them `owned`; the run carries
      // it as its `holder`, and the worker and the input agent reach their closing gates (deleted there with
      // `deleteHelpers` on, decision 503), the input agent once it has the actor's `release` too, sent once the actor has handled the call's end, `fns`)
      case "function": return Effect.gen(function* () {
        // (sent by this component's sender for it, awaited, `startedDurable`, `sendRun`: a trigger's host call holds its sender
        // until Golem has dispatched it, which no timeout of the sender's can end, so sent from this turn a dispatch Golem
        // never ends would hold this actor for good, every later invocation of it behind it; held so, the sender is, and
        // this call is given up on at `FIRST_START` and ends interrupted, logged: it may yet run. README, Behaviour worth
        // knowing. The run carries this actor as its `holder`, Invariant Q: the worker deletes itself after its last word)
        // (a send that fails otherwise ends the call interrupted too, logged: failed, the turn left its caller with no
        // end, for good)
        // (for tests, traced only: an argument that says `x-shem-test-stall-dispatch` has its sender not answered, as
        // a dispatch Golem does not end, actor-fn-dispatch-stall)
        // (the run's trigger is the sender's, not this actor's `owned` call: an owned call is uninterruptible, and
        // `startedDurable` must be able to give it up)
        const stallDispatch = wire.t === "call" && traced() && JSON.stringify(wire.argument ?? null).includes("x-shem-test-stall-dispatch")
        if (wire.t === "call") {
          const holder = yield* selfHolder
          // (its worker claimed first, decision 598: every one held for its bound ends the call `Exhausted`; a run not
          // sent, or not confirmed, lets its slot go, `workerUnsent`)
          return yield* Effect.catchCause(Effect.as(Effect.flatMap(claimWorker(wire.handle, { kind: "function", name: to.name }, wire.replyTo, DURABLE), (wk) =>
            startedDurable("function", to.name, stallDispatch ? Effect.never : sendRun(wk.worker, toJson({ ...wire, holder, worker: wk.at }))).pipe(Effect.onError(() => workerUnsent(wire.handle, wk.at)))), [] as Outbox), (cause) => {
            const x = exhaustedIn(cause)
            if (x !== undefined) return Effect.as(Effect.logError(`a call of ${to.name} could not be sent: ${x.message}`),
              [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: unavailableExit(x.kind, x.name, x.reason as never, false), toCaller: true } }] as Outbox)
            const e = notStartedOf(cause)
            return Effect.as(Effect.logError(`a call of ${to.name} could not be sent: ${e !== undefined ? notStarted(e, "its run was handed to Golem's sender, which did not answer in time").message : Cause.pretty(cause)}`),
              [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }] as Outbox)
          })
        }
        // a running call is busy (one invocation per agent): what its caller sends goes to the call's input slot, which
        // the worker polls, by its starter (`send`'s `inputs`, decision 591, F2); its interruption to the promise its
        // worker awaits, by its starter too (`send`'s `cancels`, A.4)
        if (wire.t === "end" && to.name !== Timer.Sleep.name) yield* Effect.logError(`shem-golem: a cancel of ${to.name}'s call ${wire.handle} reached the send: it goes to its worker's promise, by its starter's record (A.4), and is dropped`)
        if (wire.t === "element" && to.name !== Timer.Sleep.name) yield* Effect.logError(`shem-golem: an element of ${to.name}'s call ${wire.handle} reached the send: it goes to the call's input slot, by its starter (decision 591), and is dropped here`)
        return []
      }).pipe(Effect.scoped) as Effect.Effect<Outbox, unknown, any>
      case "client": {
        // (an outside caller that cannot be answered, a router's request gone with its promise, is that answer's
        // loss, not the actor's trap)
        const lost = (cause: Cause.Cause<unknown>) => Effect.as(Effect.logError(`an answer to an outside caller could not be delivered: ${Cause.pretty(cause)}`), [] as Outbox)
        // (a caller whose end goes to its inbox, a router's request, reads it from there: the end is handed to the inbox, a
        // durable agent, by trigger, after the elements, ticket 26)
        const client = fromJson(to.id) as { readonly promise: unknown; readonly inbox: string; readonly inboxType: string; readonly endTo?: string; readonly call?: string; readonly made?: boolean }
        // (a call an earlier revision's router collected in a pool inbox, by its handle: pool inboxes are gone, Invariant Q)
        if (typeof client.call === "string") return poolGone(client.call)
        if (wire.t === "end" && toInbox(client)) return Effect.gen(function* () {
          const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made, cache)
          yield* owned(agentIdText(client.inboxType, client.inbox), inbox.finish.trigger({ value: toJson(wire), holder: JSON.stringify(yield* selfHolder) }))
          // (its call over: a push after this is lost, `inboxMade`)
          yield* inboxDone(client.inboxType, client.inbox, cache)
          return [] as Outbox
        }).pipe(Effect.scoped, Effect.catchCause(lost)) as Effect.Effect<Outbox, unknown, any>
        // (a caller in a function's worker: its end by its promise, and to its inbox, whose watch keeps the end of a call
        // fenced after it ended, `fence`)
        if (wire.t === "end") return Effect.gen(function* () {
          const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made, cache)
          yield* owned(agentIdText(client.inboxType, client.inbox), inbox.finish.trigger({ value: toJson(wire), holder: JSON.stringify(yield* selfHolder) }))
          // (its call over: a push after this is lost, `inboxMade`)
          yield* inboxDone(client.inboxType, client.inbox, cache)
          yield* Agents.Promises.complete(client.promise as never, bytes(toJson(wire)))
          return [] as Outbox
        }).pipe(Effect.scoped, Effect.catchCause(lost)) as Effect.Effect<Outbox, unknown, any>
        if (wire.t !== "element") return Effect.succeed([])
        // an element: pushed to the call's inbox agent, with its index (triggers from one sender queue in order; the inbox
        // places it by its index all the same, `Order`)
        // (an inbox being deleted, its call given up on, refuses it, "Cannot enqueue invocation to a deleting worker": that
        // is the element's loss, as an end's above, not the actor's trap, which left it Failed for good,
        // router-deliver-late-element)
        return Effect.gen(function* () {
          const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made, cache)
          if (wire.i !== undefined) yield* owned(agentIdText(client.inboxType, client.inbox), inbox.push.trigger({ value: toJson(wire.value), i: wire.i, holder: JSON.stringify(yield* selfHolder) }))
          return [] as Outbox
        }).pipe(Effect.scoped, Effect.catchCause(lost)) as Effect.Effect<Outbox, unknown, any>
      }
      case "void": return Effect.succeed([])
    }
  }), (xs) => xs.flat()).pipe(Effect.orDie) as unknown as Effect.Effect<Outbox>

  for (const impl of options.actors) {
    const name = impl.definition.name
    const def = actorAgent(name, impl.definition.description).implement(steady({
      init: ({ key }: { key: string }) => Ref.make<State>({ key, host: null }),
      methods: (state: Ref.Ref<State>) => {
      // a wake-up at a timer's millisecond: the agent fires, then, every timer due, by time then arrival. Brought by a
      // waker that sleeps until then (`Waker`), as Golem's scheduler looks for due invocations only every 2 s and ran
      // a 100 ms timer's up to 4.1 s late; and scheduled too, into the same waker (its `wake` at that time, which Golem
      // keeps whatever becomes of the waker's sleep): whichever comes second finds nothing due and fires nothing. Both
      // go through the waker, never into the actor itself, so that a deploy's gate holds both (decision 670: a waker
      // puts its wake-up off while the gate is shut, `whileGated`; before, the schedule was the actor's own `deliver`)
      // (the agent's own wakers, made once, on its first timer, and kept: none is made on a later request's path, where
      // Golem holds an agent's creation while it loads a revision, 0.3 s to 0.7 s for each per-wake-up waker made by an
      // actor's invocation in a deploy check's deploy, its requests queued behind it. A waker sleeps for one wake-up at
      // a time, in order: a wake-up goes to the first whose last is due no later than it, so none waits behind a later
      // one; one more is made only when every one is asked to sleep past it, a sooner timer set after a later one)
      const wake = (at: number) => Effect.scoped(Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const key = agentKey(name, s0.key), due = Math.max(Math.ceil(at), 0)
        const busy = s0.wakers ?? [], free = busy.findIndex((until) => until <= due)
        const i = free >= 0 ? free : busy.length
        yield* Ref.update(state, (s) => ({ ...s, wakers: Object.assign([...(s.wakers ?? [])], { [i]: due }) }))
        // (an actor's own waker, keyed by its agent and index, never deleted: so a scheduled arrival meets no deletion,
        // G32, q-gate's rule 4)
        const waker = yield* Waker.client.get({ wake: sha256(JSON.stringify([name, key, i])) })
        yield* waker.wake.trigger({ actor: name, key, at: due })
        yield* waker.wake.schedule(due, { actor: name, key, at: due })
      }))
      // (the agents of actors this one has seen there, kept in its state, persisted: `deliverTo`)
      // (and, ticket 32's fix 1, the inboxes whose call's end it sent, `inboxMade`: facts about its history, in its state so that a replay from a snapshot sees them)
      const memo: TargetMemo = {
        read: Effect.map(Ref.get(state), (s) => s.targets), write: (c) => Ref.update(state, (s) => ({ ...s, targets: c })),
        ended: { read: Effect.map(Ref.get(state), (s) => s.inboxesEnded ?? []), write: (names) => Ref.update(state, (s) => ({ ...s, inboxesEnded: [...names] })) }
      }
      // (`ended`: the handle of a function call of this actor's whose end it has handled in this turn: it releases the
      // call's input agent once this turn's wires are sent, its last call to it, Invariant Q, `releaseInput`)
      // (`ended`: the handle of a function call whose end this turn handled; `callerEnded`: the caller of an invocation
      // that it ended itself, to which this actor answers nothing more)
      const send = (fanned: Outbox, local: Array<string>, ended?: string, callerEnded?: Address): Effect.Effect<void, any, any> => Effect.gen(function* () {
        // (a cancel of a function call it started goes to the promise the call's worker awaits for it, A.4: completed now
        // if the worker has said it (`~cancelBy`), else once it does; never to its input agent, which has no cancel)
        const cancelling = (o: Outbox[number]) => o.to.kind === "function" && o.to.name !== Timer.Sleep.name && o.wire.t === "end" && o.at === undefined
        const cancels = fanned.flatMap((o) => cancelling(o) && o.wire.t === "end" ? [o.wire.handle] : [])
        // (an element of a function call it started goes to the call's input slot (decision 591, F2): at once if its
        // worker has said it, else kept, in order, until it does, `~cancelBy`)
        const inputting = (o: Outbox[number]) => o.to.kind === "function" && o.to.name !== Timer.Sleep.name && o.wire.t === "element" && o.at === undefined
        const outbox = fanned.filter((o) => !inputting(o) && !(cancels.length > 0 && cancelling(o)))
        for (const h of cancels) {
          const c = (yield* Ref.get(state)).cancels?.[h]
          if (c?.wanted === true) continue
          yield* Ref.update(state, (s) => ({ ...s, cancels: { ...s.cancels, [h]: { ...s.cancels?.[h], wanted: true } } }))
          if (c?.promise !== undefined) yield* completeCancel(c.promise)
        }
        const key = (yield* Ref.get(state)).key
        const mine = (o: Outbox[number]) => o.to.kind === "actor" && o.to.actor === name && respelled(impl.definition, o.to.key) === key
        for (const o of outbox) if (mine(o)) { if (o.at !== undefined) yield* enqueue(o.at, toJson(o.wire)); else local.push(toJson(o.wire)) }
        // (the function calls it starts in this turn, owned before they are sent)
        const started = outbox.flatMap((o) => o.to.kind === "function" && o.wire.t === "call" ? [o.wire.handle] : [])
        if (started.length > 0) yield* Ref.update(state, (s) => ({ ...s, fns: [...new Set([...(s.fns ?? []), ...started])] }))
        // (its elements to its running calls: the slot said, sent there; not yet, kept, its bound held by the turn's
        // room, `roomForAll`; to a call no longer running, named and dropped, as a slot freed refuses one)
        for (const o of fanned) if (inputting(o) && o.wire.t === "element") {
          const h = o.wire.handle, value = toJson(o.wire.value), s1 = yield* Ref.get(state), at = s1.cancels?.[h]?.input
          if (at !== undefined) yield* sendToCall(at, o.wire.value, true)
          else if (!(s1.fns ?? []).includes(h)) yield* Effect.logWarning(`shem-golem: ${name} sent an element to its call ${h} of ${o.to.kind === "function" ? o.to.name : ""}, which is no longer running: dropped`)
          else yield* Ref.update(state, (s) => ({ ...s, cancels: { ...s.cancels, [h]: { ...s.cancels?.[h], pending: [...(s.cancels?.[h]?.pending ?? []), value] } } }))
        }
        // (the answers for invocations that could not be sent: delivered as the others, here or by trigger)
        const unsent: Outbox = yield* flushPlaced(outbox.filter((o) => !mine(o)), memo)
        if (unsent.length > 0) yield* send(unsent, local)
        if (ended !== undefined && ((yield* Ref.get(state)).fns ?? []).includes(ended)) {
          // (its input slot, if its worker claimed one and said it, released; one it says after this, for a call no
          // longer running, is released as it comes, `~cancelBy`)
          const input = (yield* Ref.get(state)).cancels?.[ended]?.input
          yield* Ref.update(state, (s) => {
            const { [ended]: _, ...rest } = s.cancels ?? {}
            return { ...s, fns: (s.fns ?? []).filter((h) => h !== ended), cancels: rest }
          })
          if (input !== undefined) yield* releaseInput(input)
        }
        // (Invariant R: an invocation's end, or its caller's, is this actor's last write to its caller's inbox, which it
        // then lets go; one that could not be sent was answered by `unsent`, sent so, which lets it go too)
        const lets = [...outbox.flatMap((o) => o.at === undefined && o.to.kind === "client" && o.wire.t === "end" && o.wire.toCaller ? [o.to.id] : []), ...(callerEnded?.kind === "client" ? [callerEnded.id] : [])]
        for (const id of new Set(lets)) yield* doneWriting(id)
      })
      // (a wire, then what an earlier invocation left, then what it sent this agent, in order, as the triggers it
      // would have been, at most `LOCAL_BATCH` of them: the rest are kept, and a wake-up delivers them)
      // (and then the wires waiting for room that now have it, `retryParked`, after each, as what they wait on may change)
      const deliverAll = (wires: ReadonlyArray<string>) => Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const local: Array<string> = [...(s0.local ?? [])]
        if (local.length > 0) yield* Ref.set(state, { ...s0, local: [] })
        for (const w of wires) yield* deliverOne(w, local)
        yield* retryParked(local)
        for (let n = 0; local.length > 0; n++) {
          if (n >= LOCAL_BATCH) {
            yield* Ref.update(state, (s) => ({ ...s, local }))
            return yield* wake(Date.now())
          }
          yield* deliverOne(local.shift()!, local)
          yield* retryParked(local)
        }
      })
      /** Whether each caller a turn would answer (`need`, by call) has room for what it adds, as far as the actor has
       *  heard what each has read: one it answers nothing has (it holds nothing of this actor's). */
      // (a need keyed `in:<handle>` is the elements a turn sends a function call it started whose input slot its worker
      // has not said yet (`~cancelBy`): kept, `pending`, within the bound a caller is held to (shem/internal/bounds.ts),
      // so the actor's state stays bounded and a turn past it waits, as one past a caller's room does; room once the
      // slot is said, or the call is over)
      const roomForAll = (bound: State["bound"], need: Readonly<Record<string, { readonly count: number; readonly chars: number }>>, cancels: State["cancels"]) =>
        Object.entries(need).every(([h, n]) => {
          if (h.startsWith("in:")) {
            const c = cancels?.[h.slice(3)]
            return c === undefined || c.input !== undefined || hasRoom((c.pending ?? []).length, (c.pending ?? []).reduce((k, v) => k + v.length, 0), n.count, n.chars)
          }
          const b = bound?.[h]; return b === undefined || hasRoom(b.n - b.read, b.chars - b.readChars, n.count, n.chars)
        })
      /**
       * The wires waiting for room tried again, in order, each only once it is the first of its invocation's (`key`) and
       * every caller it waits on has room: applied, or waiting again in its place (first).
       */
      const retryParked = (local: Array<string>) => Effect.gen(function* () {
        const tried = new Set<number>()
        for (;;) {
          const s = yield* Ref.get(state)
          const parked = s.parked ?? []
          const ready = parked.find((p, i) => !tried.has(p.id) && !parked.slice(0, i).some((q) => q.key !== undefined && q.key === p.key) && roomForAll(s.bound, p.need, s.cancels))
          if (ready === undefined) return
          tried.add(ready.id)
          yield* Ref.set(state, { ...s, parked: parked.filter((p) => p.id !== ready.id) })
          yield* deliverOne(ready.wire, local, ready.id)
        }
      })
      /** A wire kept unapplied, waiting for room (`need`, by call; none for one behind a waiting wire of its own
       *  invocation): last, or, tried again (`retried`, its number), first, where it was. */
      const park = (wire: string, key: string | undefined, need: Readonly<Record<string, { readonly count: number; readonly chars: number }>>, retried: number | undefined) =>
        Ref.update(state, (s) => {
          const id = retried ?? (s.pseq ?? 0) + 1
          const p = { id, wire, ...(key !== undefined ? { key } : {}), need }
          return { ...s, pseq: Math.max(s.pseq ?? 0, id), parked: retried !== undefined ? [p, ...(s.parked ?? [])] : [...(s.parked ?? []), p] }
        })
      /** Tell a caller's inbox that a wire waits for room for it (`waitRoom`): what the actor has answered it, and what
       *  the turn would add; the caller's poll that makes room for it has this agent woken (`~room`). */
      const askRoom = (to: string, call: string, b: typeof Bound.Type, n: { readonly count: number; readonly chars: number }, key: string) => Effect.gen(function* () {
        const c = fromJson(to) as { readonly inbox: string; readonly inboxType: string; readonly call?: string; readonly made?: boolean }
        const inbox = yield* inboxClient(c.inboxType, c.inbox, c.made, memo)
        yield* owned(agentIdText(c.inboxType, c.inbox), inbox.waitRoom.trigger({ call: undefined, holder: JSON.stringify(yield* selfHolder), wake: JSON.stringify({ actor: name, key }), n: b.n, chars: b.chars, count: n.count, size: n.chars, now: undefined }))
      }).pipe(Effect.scoped,
        // (an inbox Golem cannot reach is one its caller cannot read either: the wire waits until the call is interrupted)
        Effect.catchCause((cause) => Effect.logError(`could not tell ${call}'s caller that ${name} waits for room: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
      /**
       * A sender's `~inwait` (ticket 111, the input bound, src/input-meter.ts): it comes after the `n` elements of its
       * sender's (`s`) on invocation `handle` that it counts, so once it is applied (behind any wire of that invocation
       * still waiting for room, as each of them is) every one of them is: the actor tells the call's inbox, its caller's,
       * that it has applied `n`, which the sender's next poll or take is told. One for an invocation no longer served,
       * or of another protocol, says nothing: its sender has its end, or is refused, said.
       */
      const answerInwait = (wire: string, iw: Inwait, retried: number | undefined) => Effect.gen(function* () {
        const s = yield* Ref.get(state)
        if (iw.p !== PROTOCOL) return yield* Effect.logError(`shem-golem: ${name} refused a ~inwait of Shem's Golem protocol ${String(iw.p)}, not ${PROTOCOL}: its sender is not answered`)
        if (retried === undefined && (s.parked ?? []).some((q) => q.key === iw.handle)) return yield* park(wire, iw.handle, {}, undefined)
        if (s.host === null) return
        const quiet: Transport = { send: () => {}, schedule: () => {}, defect: (message) => { Effect.runSync(Effect.logError(message)) }, now: () => Date.now() }
        const caller = ActorHost.restore(impl as never, { actor: name, key: s.key } as never, quiet, JSON.parse(s.host) as HostSnapshot).callerOf(iw.handle)
        if (caller?.kind !== "client") return
        const c = fromJson(caller.id) as { readonly inbox: string; readonly inboxType: string; readonly made?: boolean }
        const inbox = yield* inboxClient(c.inboxType, c.inbox, c.made, memo)
        yield* owned(agentIdText(c.inboxType, c.inbox), inbox.applied.trigger({ s: iw.s, n: iw.n, holder: JSON.stringify(yield* selfHolder) }))
      }).pipe(Effect.scoped,
        // (an inbox Golem cannot reach is one its caller cannot read either: its sender waits until the call ends)
        Effect.catchCause((cause) => Effect.logError(`could not tell ${iw.handle}'s caller what ${name} has applied: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
      const enqueue = (at: number, wire: string, id?: string) => Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const seq = (s0.seq ?? 0) + 1
        yield* Ref.set(state, { ...s0, seq, timers: [...(s0.timers ?? []), { at, seq, wire, ...(id === undefined ? {} : { id }) }] })
        yield* wake(at)
      })
      /** The watch's next look armed, unless one is (Invariant Q, the writer watches): `ROUTER_SWEEP` on, an own timer.
       *  One armed at a time (decision 701), `watchAt` its time: a `~watch` timer among the actor's timers is the
       *  armed look, due or overdue (src/watch-pace.ts, `watchArmed`). Two ways armed a second look that then ran for
       *  good beside the first: a look out of turn (`~closed`), which cleared `watchAt` and left its timer (now kept,
       *  `watchReaders`; mutant `closed-clears-watch`), and an arming between the armed look's time and its wake-up,
       *  which "`watchAt` still ahead" took for unarmed (mutant `watch-armed-overdue`). watch-events.mjs's
       *  watch-armed-once reads every snapshot. An armed look is moved only by `pullWatch`, which takes it out first. */
      const watchArmed = (s: State) => armedIn(s, WATCH_WIRE, Date.now())
      const armWatch = Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        // (and while a submitted invocation runs, its record given a sign of life each look, decision 776)
        const routers = Object.values(s0.receipts ?? {}).some((r) => Object.keys(r.routers ?? {}).length > 0 || r.until === undefined)
        if ((Object.keys(s0.readers ?? {}).length === 0 && !routers) || watchArmed(s0)) return
        // (its gap backs off while it watches: `ROUTER_SWEEP` first, doubled each look to `WATCH_CAP`, src/watch-pace.ts)
        const at = Date.now() + (s0.watchGap ?? ROUTER_SWEEP)
        yield* Ref.update(state, (s) => ({ ...s, watchAt: at }))
        yield* enqueue(at, WATCH_WIRE)
      })
      /** The watch's armed look, if it is due later than `ROUTER_SWEEP` from now, taken back (its timer dropped), so
       *  that `armWatch` arms it again at the gap in force (decision 681). */
      const pullWatch = Ref.update(state, (s) => {
        if (s.watchAt === undefined || s.watchAt <= Date.now() + ROUTER_SWEEP) return s
        const { watchAt: _, ...rest } = s
        return { ...rest, timers: (s.timers ?? []).filter((t) => t.wire !== WATCH_WIRE) }
      })
      /** The writer's signs of life for the mid-call bound (decision 776): an invocation's arriving, its call's inbox read
       *  at once (`begin`); and, at most once each `BEAT`, each call this actor writes to and watches. Each a lease read
       *  marked as the writer's, awaited; its answer is the watch's to act on, at its next look. */
      const heartbeat = (begin: Extract<Wire, { t: "invoke" }> | undefined) => Effect.gen(function* () {
        // (a submission's record too, its writer this agent: its begin and its beat, decision 776)
        const id = begin?.replyTo.kind === "client" ? begin.replyTo.id : undefined
        const rec = id === undefined ? undefined : recordOf(id), single = id === undefined || rec !== undefined ? undefined : singleInbox(id)
        if (rec !== undefined) yield* leaseRead(rec.inboxType, rec.inbox, true)
        else if (single?.reader !== undefined) yield* leaseRead(single.inboxType, single.inbox, true)
        const s = yield* Ref.get(state), now = Date.now()
        if (now - (s.beatAt ?? 0) < BEAT) return
        yield* Ref.update(state, (x) => ({ ...x, beatAt: now }))
        for (const r of Object.values(s.readers ?? {})) {
          if (r.ended === true || r.gone === true || r.fenced === true) continue
          const w = singleInbox(r.id)
          if (w?.reader !== undefined) yield* leaseRead(w.inboxType, w.inbox, true)
        }
        yield* touchRecords(s)
      })
      /** Each record of a submitted invocation of this actor's that still runs (its deadline not set), given its
       *  writer's sign of life (`lease`, as this agent's): at each look of its watch, and each beat (decision 776). */
      const touchRecords = (s: State) => Effect.forEach(Object.entries(s.receipts ?? {}), ([inbox, r]) => r.until !== undefined ? Effect.void : Effect.asVoid(leaseRead(r.inboxType, inbox, true)), { discard: true })
      /** A call this actor writes to whose reader is named (a router, or a caller in a function's worker), watched from
       *  now on (`handle`, its invocation's). */
      const watchReader = (handle: string, replyTo: Address) => Effect.gen(function* () {
        if (replyTo.kind !== "client" || singleInbox(replyTo.id)?.reader === undefined) return
        // (a new call watched starts the gaps again: its reader's end without a word is looked for soon, and a look
        // armed further off than `ROUTER_SWEEP` is pulled forward (decision 681): the actor's one watch timer, armed
        // for a long call's backed-off gap (up to `WATCH_CAP`), would otherwise first look at this call's reader that
        // late. The pulled timer's waker still wakes at its old time and finds nothing due, as a schedule copy does,
        // decision 678)
        const fresh = (yield* Ref.get(state)).readers?.[handle] === undefined
        yield* Ref.update(state, (s) => s.readers?.[handle] !== undefined ? s : { ...s, watchGap: ROUTER_SWEEP, readers: { ...s.readers, [handle]: { id: replyTo.id, looks: 0 } } })
        if (fresh) yield* pullWatch
        yield* armWatch
      })
      /** A submitted invocation's record (Invariant Q, step 2d), held from its invocation's arrival: this actor admits
       *  its readers (`look`) until its deadline. */
      const keepReceipt = (replyTo: Address) => Effect.gen(function* () {
        const rec = replyTo.kind === "client" ? recordOf(replyTo.id) : undefined
        if (rec === undefined) return
        yield* Ref.update(state, (s) => s.receipts?.[rec.inbox] !== undefined ? s : { ...s, receipts: { ...s.receipts, [rec.inbox]: { inboxType: rec.inboxType, retention: rec.retention } } })
      })
      /** Each record past its deadline let go (Invariant Q, step 2d): this actor admits no reader to it from now on,
       *  and its `letGo` is its last word toward it. */
      const receiptsDue = Effect.gen(function* () {
        const now = Date.now()
        const due = Object.entries((yield* Ref.get(state)).receipts ?? {}).filter(([, r]) => r.until !== undefined && r.until <= now)
        if (due.length === 0) return
        yield* Ref.update(state, (s) => ({ ...s, receipts: Object.fromEntries(Object.entries(s.receipts ?? {}).filter(([h]) => !due.some(([d]) => d === h))) }))
        for (const [h, r] of due) yield* letGoRecord(r.inboxType, h)
      })
      /** This actor is done writing to a caller's inbox (its end sent, or its caller's end heard): it lets it go at once
       *  if it watches no reader there, or once its watch finds the reader gone (`gone`); else its watch lets it go once
       *  the reader has closed it, or is gone. */
      const doneWriting = (id: string) => Effect.gen(function* () {
        const single = singleInbox(id)
        if (single === undefined) return
        // (a submitted invocation's record (Invariant Q, step 2d): held, and its readers admitted, its retention from
        // now, then let go by this actor's own timer, `RECEIPTS_WIRE`)
        const rec = recordOf(id)
        if (rec !== undefined) {
          const until = Date.now() + rec.retention
          yield* Ref.update(state, (s) => {
            const { routers: _, ...r } = s.receipts?.[rec.inbox] ?? { inboxType: rec.inboxType, retention: rec.retention }
            return { ...s, receipts: { ...s.receipts, [rec.inbox]: { ...r, until: r.until ?? until } } }
          })
          return yield* enqueue(until, RECEIPTS_WIRE)
        }
        const s0 = yield* Ref.get(state)
        const found = Object.entries(s0.readers ?? {}).find(([, r]) => r.id === id)
        if (single.reader === undefined) return yield* letGoReaderless(single.inboxType, single.inbox)
        // (once its end is written, the watch on its reader decides only when the call's slot is freed, decision 591)
        if (found !== undefined && found[1].gone === true) {
          yield* Ref.update(state, (s) => ({ ...s, readers: Object.fromEntries(Object.entries(s.readers ?? {}).filter(([h]) => h !== found[0])) }))
          return yield* letGoInbox(single.inboxType, single.inbox, true)
        }
        const handle = found?.[0] ?? `end:${single.inbox}`
        yield* Ref.update(state, (s) => ({ ...s, readers: { ...s.readers, [handle]: { ...(s.readers?.[handle] ?? { id, looks: 0 }), ended: true } } }))
        yield* armWatch
      })
      /**
       * The writer's watch (Invariant Q, the coordinator's ruling, 2026-12-16, point 1): each look, from this actor's own
       * timers (`~watch`, one armed at a time, every `ROUTER_SWEEP` while it watches a call), reads each watched call's
       * reader's agent (`readerEnded`, a host call; the card grants `view` of the router and worker types only): one
       * ended has the call interrupted here, as its caller's end would (an `end` wire of its own, `local`), and its inbox
       * let go with `gone`. Every `LEASE_EVERY` looks, and every look once the call has ended or is fenced, it reads the
       * reader's lease from the inbox (`lease`): a lapsed one fences the call, which is interrupted here if it runs; an
       * ended call's inbox is let go once its reader has closed it, or its fenced time (`END_KEPT`) is up.
       */
      const watchReaders = (local: Array<string>) => Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const gap = s0.watchGap ?? ROUTER_SWEEP
        // (`watchAt` cleared only for a look its own timer brought, which the tick took out: a look out of turn,
        // `~closed`, leaves the armed look where it is, decision 701)
        yield* Ref.update(state, (s) => { const { watchAt: _, ...rest } = s; return watchArmed(s) ? { ...s, watchGap: nextGap(gap) } : { ...rest, watchGap: nextGap(gap) } })
        for (const [handle, r] of Object.entries(s0.readers ?? {})) {
          const single = singleInbox(r.id)
          const drop = Ref.update(state, (s) => ({ ...s, readers: Object.fromEntries(Object.entries(s.readers ?? {}).filter(([h]) => h !== handle)) }))
          const set = (x: typeof Watched.Type) => Ref.update(state, (s) => ({ ...s, readers: { ...s.readers, [handle]: x } }))
          if (single?.reader === undefined) { yield* drop; continue }
          // (its reader gone and its call interrupted a look ago, with no end heard here since (an invocation this actor no
          // longer serves): let go now)
          if (r.gone === true) { yield* drop; yield* letGoInbox(single.inboxType, single.inbox, true); continue }
          const looks = r.looks + 1
          const seen = yield* readerEnded(single.reader, `the inbox watch of ${single.inbox}`, r.unread === true)
          // (whether this watch has told a lasting failure to read its reader, kept with it, `endedBy`)
          const rk: typeof Watched.Type = (({ unread: _, ...x }) => seen.told ? { ...x, unread: true } : x)(r)
          if (seen.ended) {
            if (r.ended === true) { yield* drop; yield* letGoInbox(single.inboxType, single.inbox, true); continue }
            yield* set({ ...rk, looks, gone: true })
            local.push(toJson({ t: "end", handle, toCaller: false }))
            continue
          }
          // (the lease read every `LEASE_EVERY` looks, and on every look once the gaps have grown past `WATCH_PACE / 2`
          // or its reader has said it closed, `~closed`)
          if (r.ended !== true && r.fenced !== true && r.told !== true && gap < WATCH_PACE / 2 && looks % LEASE_EVERY !== 0) { yield* set({ ...rk, looks }); continue }
          const l = yield* leaseRead(single.inboxType, single.inbox, true)
          // (a slot freed under this call already (its reader ended with no word from this writer, decision 591): watched
          // no more, nothing to let go; its call interrupted, as a reader gone has it)
          if (l?.stale === true) {
            yield* drop
            if (r.ended !== true) local.push(toJson({ t: "end", handle, toCaller: false }))
            continue
          }
          // (a fenced call's time up lets go only a router's inbox: a caller in a worker, durable, may resume and read on,
          // and its read made again would queue behind the inbox's wait for its last word, so it is waited for until it
          // closes, or Golem has no such agent or has failed it)
          if (l !== undefined && r.ended === true && (l.closed || (!single.reader.durable && l.keptUntil !== null && Date.now() >= l.keptUntil))) {
            yield* drop
            yield* letGoInbox(single.inboxType, single.inbox, !l.closed)
            continue
          }
          yield* set({ ...rk, looks, ...(l?.fenced === true ? { fenced: true } : {}) })
          if (l?.fenced === true && r.ended !== true && r.fenced !== true) {
            local.push(toJson({ t: "end", handle, toCaller: false }))
          }
        }
        // (Invariant Q, step 2d: the routers re-attached to a record of this actor's while its invocation runs, admitted
        // by `look`: one Golem has ended, or whose lease has lapsed (every `LEASE_EVERY` looks, read from the record,
        // `attached`), has the invocation interrupted here, as a caller re-attached by receipt that goes away does on
        // memory; one that has left, or any once the invocation has ended, is watched no more)
        for (const [handle, rec] of Object.entries(s0.receipts ?? {})) {
          if (Object.keys(rec.routers ?? {}).length === 0) continue
          const keep: Record<string, { readonly holder: string; readonly looks: number; readonly unread?: boolean }> = {}
          let gone = false
          if (rec.until === undefined) for (const [rid, w] of Object.entries(rec.routers ?? {})) {
            const looks = w.looks + 1
            const seen = yield* readerEnded(JSON.parse(w.holder) as Holder, `the receipt watch of ${handle}`, w.unread === true)
            // (a router ended that had left first (its attach's bound passed, decision 517: it lets its record go, then
            // its request ends) is no caller gone: watched no more, the invocation running on. This rests on an order,
            // LEAVE-ORDER: the router's leave is accepted at the record before the router ends, and this read is sent
            // after it saw the end, so the record answers it after the leave. Its sources, Golem 1.6.5: a trigger
            // succeeds only once the target has committed it as pending ("An invocation is accepted only after its
            // `PendingAgentInvocation` entry is committed ... Never report acceptance to a caller ... before that
            // commit", golem-worker-executor/src/worker/AGENTS.md at v1.6.5; the effect-golem skill: "success means the
            // Golem host accepted the invocation"), and a durable agent runs its pending invocations one at a time,
            // the first pending first (`SelectedWork::next`, `status.pending_invocations.first()`,
            // golem-worker-executor/src/worker/invocation_loop/inner.rs at v1.6.5). Broken by the mutant
            // `leave-after-end`, its leave sent from a fiber after the answer: scripts/attach-past-budget.mjs's
            // attach-past-bound-running)
            if (seen.ended) {
              const a = yield* attachedRead(rec.inboxType, handle, rid)
              if (a?.left !== true) gone = true
              continue
            }
            if (looks % LEASE_EVERY === 0) {
              const a = yield* attachedRead(rec.inboxType, handle, rid)
              if (a?.left === true) continue
              if (a?.lapsed === true) { gone = true; continue }
            }
            keep[rid] = (({ unread: _, ...x }) => seen.told ? { ...x, looks, unread: true } : { ...x, looks })(w)
          }
          if (gone) local.push(toJson({ t: "end", handle, toCaller: false }))
          yield* Ref.update(state, (s) => s.receipts?.[handle] === undefined ? s : { ...s, receipts: { ...s.receipts, [handle]: { ...s.receipts[handle]!, routers: keep } } })
        }
        yield* touchRecords(s0)
        yield* armWatch
      })
      /** An agent that holds no actor (a created id never created; a key spelled otherwise than its definition spells
       *  it, whose wires go on to the agent that is) is never made by Shem: a sender reads an agent's metadata before it
       *  calls it, and sends no wire to one not there (`deliverTo`; ticket 24 by construction, Invariant R). One made
       *  all the same (by an earlier Shem, or by hand) is not deleted: a durable
       *  caller whose call to it Golem makes again when it replays it would fail for good. */
      const leave = (_s: State): Effect.Effect<void> => Effect.void
      /** One wire through the host; what it sends this agent itself is kept: a timer enqueued, any other wire
       *  queued in `local`, delivered once this one is done (Golem refuses an agent's call to itself).
       *
       *  What a caller holds is bounded (`shem/internal/bounds.ts`): a turn that would leave a caller that reports what
       *  it reads (`bound`) holding more than it has room for, as far as the actor has heard, is not applied: the actor
       *  stays as it was, nothing it sent goes, and the wire waits (`parked`), with the later wires of its invocation
       *  behind it (an interruption goes on), while the actor's other wires go on (decision 293). Its caller's inbox is
       *  told (`waitRoom`), and the caller's poll that makes room has this agent woken (`~room`, with what it has read),
       *  when the wire is tried again (`retryParked`; `retried`: the wire's number, as it waits). */
      const deliverOne = (wire: string, local: Array<string>, retried?: number, crash?: { readonly defect: unknown }) => Effect.gen(function* () {
          if (wire === WATCH_WIRE) return yield* watchReaders(local)
          if (wire === RECEIPTS_WIRE) return yield* receiptsDue
          const iw = inwaitOf(wire)
          if (iw !== undefined) return yield* answerInwait(wire, iw, retried)
          const s = yield* Ref.get(state)
          const outbox: Outbox = []
          const transport: Transport = {
            send: (to, w) => { outbox.push({ to, wire: w }) },
            schedule: (to, w, at) => { outbox.push({ to, wire: w, at }) },
            defect: (message) => { Effect.runSync(Effect.logError(message)) },
            now: () => Date.now(),
            tableBounds: () => tableBounds
          }
          const id = { actor: name, key: s.key }
          // an agent keyed by a hash that no wire has told its actor's key: there is no actor to run
          if (s.host === null && s.key.startsWith("h:")) {
            transport.defect(`${name}/${s.key}: a wire without its actor's key, dropped`)
            let w0: Wire | undefined
            try { w0 = fromJson(wire) as Wire } catch { /* nothing to answer */ }
            if (w0?.t === "invoke") yield* send([{ to: w0.replyTo, wire: { t: "end", handle: w0.handle, exit: { _tag: "Interrupt" }, toCaller: true } }], local)
            return
          }
          let pre: Wire | undefined
          try { pre = fromJson(wire) as Wire } catch { pre = undefined }
          // (a submitted invocation's invoke delivered again once it has ended (its record's deadline set, `doneWriting`):
          // its receipt holds its end, which its readers read there; it is not run again: a handle runs at most once,
          // ticket 32's `resend-ended` (the host forgets a handle once it has ended). Past the deadline the record is
          // gone, and a retry is another call, as the receipts' laws say)
          const rec = pre?.t === "invoke" && pre.replyTo.kind === "client" ? recordOf(pre.replyTo.id) : undefined
          if (pre?.t === "invoke" && s.host !== null && rec !== undefined && s.receipts?.[rec.inbox]?.until !== undefined) {
            return yield* Effect.log(`shem-golem: ${name}/${s.key}: a resent invoke of ${pre.handle}, which ended, answered by its receipt, ${rec.inbox}: not run again`)
          }
          // (the mid-call bound, decision 776: an invocation whose caller names its reader armed at its begin, before its
          // first turn, by a lease read, the writer's sign of life (`lease`), as a function's call is by its begin fence
          // or its worker's read; and every call this actor writes to given a sign of life by any wire this agent runs,
          // once `BEAT` has passed since the last: so a live actor busy with other wires (its watch's timer queued behind
          // them) is not taken for lost, and one whose turn blocks its own event loop gives none, as a frozen worker)
          yield* heartbeat(pre?.t === "invoke" ? pre : undefined)
          // one wire that cannot be handled is a defect, never the end of the actor (spec §7):
          // the agent keeps its state and its other callers
          let snapshot = ""
          let w: Wire | undefined
          // (the caller of an invocation whose end it sent, the turn's wire)
          let endedBy: Address | undefined
          // (what the turn does instead of hosting the wire, run after the `try`: its effects fail or are interrupted as
          // themselves, never into the `catch`, which is for a wire or snapshot that throws, decision 494)
          let instead: Effect.Effect<unknown, any, any> | undefined
          try {
            w = fromJson(wire) as Wire
            // a key not spelled as the definition spells it (a sender in another component, which has not the
            // definition, sorted its JSON only): the wire goes to the agent that is, and this one keeps nothing
            const canonical = respelled(impl.definition, s.key)
            // (this agent keeps nothing, so it goes, ticket 24)
            if (s.host === null && canonical !== s.key) instead = Effect.andThen(flush([{ to: { kind: "actor", actor: name, key: canonical }, wire: w }]), leave(s))
            else if (s.host === null && !s.key.startsWith("arg:") && w.t !== "init") {
              // a created id never created: as on every provider, nothing comes to exist and its caller hears interruption
              transport.defect(`no actor ${name}/${s.key}`)
              const ww = w
              instead = Effect.andThen(ww.t === "invoke" ? send([{ to: ww.replyTo, wire: { t: "end", handle: ww.handle, exit: { _tag: "Interrupt" }, toCaller: true } }], local) : Effect.void, leave(s))
            }
            // (behind a wire of its own invocation that waits for room, it waits too, in order; an interruption goes on)
            const behind = "handle" in w && typeof w.handle === "string" ? w.handle : undefined
            if (instead === undefined && retried === undefined && behind !== undefined && !(w.t === "end" && !w.toCaller) && (s.parked ?? []).some((p) => p.key === behind)) instead = park(wire, behind, {}, undefined)
            if (instead === undefined) {
              const host = s.host !== null
                ? ActorHost.restore(impl as never, id as never, transport, JSON.parse(s.host) as HostSnapshot)
                : ActorHost.start(impl as never, id as never, transport, w.t === "init" ? w.argument : undefined)
              // a caller's end of an invocation still served: the invocation ends interrupted, and a submitted one's record
              // must hear that end, as on memory (ticket 20: the host answers a caller's end with nothing, so the promise
              // the record's keeper awaits never completed, and a later attach waited for ever); unless the actor's own
              // end came first (then the invocation is no longer served) or comes in this turn. Only a record's promise (a
              // durable keeper's, marked `record`): a router request's promise belongs to an ephemeral agent whose
              // invocation has ended with its caller, and Golem's `complete_promise` on it never returns, so the actor's
              // agent would hang for good
              const caller = w.t === "end" && !w.toCaller ? host.callerOf(w.handle) : undefined
              endedBy = caller
              // (a wire whose turn crashed in this agent's own code, ticket 489: received as crashed, `receiveCrashed`)
              if (crash !== undefined) host.receiveCrashed(w, crash.defect)
              else host.receive(w)
              if (caller?.kind === "client" && w.t === "end" && (() => { try { return isRecord(fromJson(caller.id) as ClientId) } catch { return false } })()) {
                const handle = w.handle
                if (!outbox.some((o) => o.wire.t === "end" && o.wire.handle === handle && o.wire.toCaller))
                  outbox.push({ to: caller, wire: { t: "end", handle, exit: INTERRUPTED, toCaller: true } })
              }
              snapshot = JSON.stringify(host.snapshot())
            }
          } catch (e) {
            // (a snapshot the code now running cannot read, ticket 13: the actor is not hosted, its snapshot left as it
            // is; the callers of the invocations open in it hear `Unavailable`, once for that snapshot (`refusedOpen`,
            // its fingerprint, in the agent's state: a replay from a snapshot of the agent sees it, ticket 32's fix 1),
            // and so does an invoke; anything else is dropped and reported)
            if (e instanceof SnapshotUndecodable && w !== undefined) {
              outbox.length = 0
              let saved: HostSnapshot | undefined
              const open = sha256(s.host ?? "")
              if (s.refusedOpen !== open) {
                yield* Ref.update(state, (x) => ({ ...x, refusedOpen: open }))
                try { saved = JSON.parse(s.host!) as HostSnapshot } catch { /* none to end */ }
              }
              ActorHost.refuse(id as never, transport, saved, w, e.reason)
              if (outbox.length > 0) yield* send(outbox, local)
              return
            }
            transport.defect(`${name}/${s.key}: a wire could not be handled, and was dropped: ${String(e)}`)
            // (one that did not even parse: read as plain JSON, so an invocation is still answered)
            if (w === undefined) { try { w = JSON.parse(wire) as Wire } catch { /* nothing to answer */ } }
            // (a creation whose actor could not start is still a creation: its id exists, its calls end interrupted)
            if (w?.t === "init" && s.host === null) yield* Ref.set(state, { ...s, created: true })
            // a dropped invocation (its actor could not start, say) still answers: its caller hears interruption
            if (w?.t === "invoke") yield* send([{ to: w.replyTo, wire: { t: "end", handle: w.handle, exit: { _tag: "Interrupt" }, toCaller: true } }], local)
            return
          }
          if (instead !== undefined) return yield* instead
          // what this turn answers each caller that reports what it reads, by call (a receipt's record, a waiter's, an
          // actor's: unbounded), and the callers among them without room for it
          const need: Record<string, { count: number; chars: number }> = {}
          const to: Record<string, string> = {}
          for (const o of outbox) {
            if (o.at !== undefined || o.to.kind !== "client" || o.wire.t !== "element" || !o.wire.toCaller) continue
            let reads = false
            try { reads = (fromJson(o.to.id) as { readonly reads?: unknown }).reads === true } catch { /* not one */ }
            if (!reads) continue
            const n = need[o.wire.handle] ??= { count: 0, chars: 0 }
            n.count++; n.chars += toJson(o.wire.value).length
            to[o.wire.handle] = o.to.id
          }
          // (and what it sends function calls it started whose input slots are not said yet, `pending`'s bound)
          for (const o of outbox) {
            if (o.at !== undefined || o.to.kind !== "function" || o.to.name === Timer.Sleep.name || o.wire.t !== "element" || s.cancels?.[o.wire.handle]?.input !== undefined) continue
            const n = need[`in:${o.wire.handle}`] ??= { count: 0, chars: 0 }
            n.count++; n.chars += toJson(o.wire.value).length
          }
          const key = "handle" in w && typeof w.handle === "string" ? w.handle : undefined
          if (s.host !== null && !roomForAll(s.bound, need, s.cancels)) {
            // not applied: the actor as it was (its state not set), nothing sent; the wire waits, and each caller
            // without room is told
            yield* park(wire, key, need, retried)
            // (one waiting for what it keeps for a call's input to go, its slot not said yet: said, with what it keeps)
            for (const [h, n] of Object.entries(need)) if (h.startsWith("in:") && !roomForAll(undefined, { [h]: n }, s.cancels)) {
              const kept = s.cancels?.[h.slice(3)]?.pending ?? []
              yield* Effect.log(`shem-golem: ${name}/${s.key} waits to send its call ${h.slice(3)} ${n.count} elements: it keeps ${kept.length} (${kept.reduce((k, v) => k + v.length, 0)} characters) until the call's worker says its input slot`)
            }
            for (const [h, n] of Object.entries(need)) {
              const b = s.bound?.[h]
              if (b !== undefined && !hasRoom(b.n - b.read, b.chars - b.readChars, n.count, n.chars)) yield* askRoom(b.to, h, b, n, s.key)
            }
            return
          }
          const bound: Record<string, typeof Bound.Type> = { ...s.bound }
          for (const [h, n] of Object.entries(need)) {
            if (h.startsWith("in:")) continue
            const b = bound[h] ?? { n: 0, chars: 0, read: 0, readChars: 0, to: to[h]! }
            bound[h] = { ...b, n: b.n + n.count, chars: b.chars + n.chars }
          }
          // (an invocation ended, or its caller interrupted it: nothing more is answered it, and it holds nothing)
          for (const o of outbox) if (o.to.kind === "client" && o.wire.t === "end" && o.wire.toCaller) delete bound[o.wire.handle]
          if (w.t === "end" && !w.toCaller) delete bound[w.handle]
          const { bound: _, ...rest } = s
          // (a caller that ended its invocation itself has no use for what waits for room for it: dropped, and its
          // inbox let go once this turn is sent, unless this turn answers it an end, which does so)
          const ender = w.t === "end" && !w.toCaller && endedBy !== undefined && !outbox.some((o) => o.wire.t === "end" && o.wire.handle === w.handle && o.wire.toCaller) ? w.handle : undefined
          const parked = ender !== undefined ? (s.parked ?? []).filter((p) => p.key !== ender) : s.parked
          yield* Ref.set(state, { ...rest, host: snapshot, ...(w.t === "init" ? { created: true } : {}), ...(Object.keys(bound).length > 0 ? { bound } : {}), ...(parked !== undefined ? { parked } : {}) })
          // (for tests, traced only: a wire that says `x-shem-test-fail-invocation;` dies here, its turn's write made and
          // nothing yet sent, as a defect in this agent's own code would; the turn is dropped as a crashed turn is, and
          // its call ended interrupted (`crashedTurn`, ticket 489: router-failed-agent). Not when the wire is received
          // again as crashed: that ends its call)
          if (crash === undefined && traced() && wire.includes("x-shem-test-fail-invocation;")) return yield* Effect.die(new Error("x-shem-test-fail-invocation: this turn crashes, as asked"))
          // (a call whose caller names its reader: watched from now on, Invariant Q)
          if (w.t === "invoke") yield* watchReader(w.handle, w.replyTo)
          // (a submitted invocation's record: held, Invariant Q, step 2d)
          if (w.t === "invoke") yield* keepReceipt(w.replyTo)
          // (its record touched by the watch while it runs, decision 776)
          if (w.t === "invoke" && w.replyTo.kind === "client" && recordOf(w.replyTo.id) !== undefined) yield* armWatch
          yield* send(outbox, local, w.t === "end" && w.toCaller ? w.handle : undefined, ender !== undefined ? endedBy : undefined)
        })
      /** A wire method's work with this agent's beat under way (src/turn-beat.ts, decision 776; DR-5 on 1fa32a8f): each
       *  awaited host call of it (a lease read, a look, a creation, a trigger, a run's send, a promise completed, a wait
       *  for room told) comes after this agent's sign of life (`heartbeat`, at most once each `BEAT`), in the turn's
       *  order, so a live turn is never silent past the mid-call bound however many calls it makes, each bounded by
       *  `FIRST_START`. */
      const turned = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.provideService(e, TurnBeat, Effect.orDie(heartbeat(undefined)) as Effect.Effect<void>)
      /** The call a crashed turn carried, ended as core's host ends a crashed turn's (ticket 489, `crashedTurn`): its
       *  wire (a `~keyed` one's inner wire) received again by the host as crashed, with the agent's state as it was
       *  when the turn began. A wire that is none of the host's (a helper's `~tick`, a `~later`) carries no call. */
      const crashEnd = (method: string, args: ReadonlyArray<unknown>, defect: unknown): Effect.Effect<void, unknown, unknown> => Effect.gen(function* () {
        let wire: string
        if (method === "deliver") wire = (args[0] as { readonly wire: string }).wire
        else if (method === "refused") {
          const { callId, text } = args[0] as { readonly callId: string; readonly text: string }
          try { wire = refusedEnd(callId, text).wire } catch { return }
        } else return
        let w: { readonly t?: unknown; readonly wire?: unknown } | undefined
        try { w = JSON.parse(wire) as typeof w } catch { return }
        if (w?.t === "~keyed" && typeof w.wire === "string") { wire = w.wire; try { w = JSON.parse(wire) as typeof w } catch { return } }
        if (w?.t !== "invoke" && w?.t !== "element" && w?.t !== "end") return
        const local: Array<string> = []
        yield* deliverOne(wire, local, undefined, { defect })
        if (local.length > 0) yield* deliverAll(local)
      })
      return {
        [ON_DEFECT]: { caught: ["deliver", "refused", "refused-protocol"], end: crashEnd },
        // (decision 669: a deliver of another protocol refused (an old waker's wake-up, or this actor's own wake-up
        // scheduled on the old code: one-way, no caller to hear it), its timers armed again from its own state, by
        // wakers of this protocol, as a refused inner ~tick arms them (below))
        [ON_REFUSED]: (method: string) => method !== "deliver" ? Effect.void : Effect.gen(function* () {
          const timers = (yield* Ref.get(state)).timers ?? []
          if (timers.length > 0) yield* wake(Math.max(Math.min(...timers.map((t) => t.at)), Date.now() + 1))
        }),
        // (a call this actor made was refused by a callee of another protocol, decision 569: its end, Unavailable
        // ProtocolRefused, delivered here as any end of its calls is)
        refused: ({ callId, text }: { callId: string; text: string }) => Effect.suspend(() => {
          let end: ReturnType<typeof refusedEnd>
          try { end = refusedEnd(callId, text) } catch { return Effect.logError(`shem-golem: ${name} was told of a refused call it cannot read: ${callId.slice(0, 200)}`) }
          return turned(Effect.andThen(Effect.logWarning(`shem-golem: ${name}'s call was refused: ${text}`), deliverAll([end.wire])))
        }),
        deliver: ({ wire: given }: { wire: string }) => turned(Effect.gen(function* () {
          // (for tests, traced only: a wire that says `x-shem-test-gate: <name>;` is acted on only once the log `<name>`
          // has an entry, which the check records: this agent is busy in this invocation meanwhile, as an actor whose
          // turn waits is, so what is sent it waits unapplied, queued by Golem (IB-G1, scripts/input-bound.mjs, ticket 111).
          // The name ends at its ";": an element padded with "x" after it read as one name of a million characters, whose
          // log no call reaches, and the agent failed for good, ib-g1c, 2026-12-27)
          // (for tests, traced only: a wire that says `x-shem-test-trap-invocation;` ends this invocation interrupted, an
          // interruption raised out of it and no defect, so no crashed turn: Golem leaves this agent Failed, as its own
          // trap in a host call does (G43, ticket 502). router-failed-agent-trap: a later call answers Unavailable,
          // ticket 489)
          if (traced() && given.includes("x-shem-test-trap-invocation;")) return yield* Effect.interrupt
          const gated = traced() ? /x-shem-test-gate: ([\w-]+);/.exec(given) : null
          if (gated !== null) for (;;) {
            const got = JSON.parse((yield* Effect.orDie(Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: gated[1] }), (c: any) => c.recentJson({}))))) as string) as { readonly entries?: ReadonlyArray<unknown> }
            if ((got.entries ?? []).length > 0) break
            yield* Effect.sleep(1_000)
          }
          let wire = given
          let control: { readonly t?: unknown; readonly key?: unknown; readonly wire?: unknown; readonly at?: unknown; readonly p?: unknown; readonly id?: unknown } | undefined
          try { control = JSON.parse(wire) as typeof control } catch { control = undefined }
          // a wire to an agent keyed by its actor's key's hash, carrying that key: the agent keeps it, and the wire goes on
          if (control?.t === "~keyed" && typeof control.key === "string" && typeof control.wire === "string") {
            const s0 = yield* Ref.get(state)
            // (only the key the agent's own is the hash of: a forged one is not taken)
            if (s0.key !== control.key && s0.host === null && s0.key.startsWith("h:") && agentKey(name, control.key) === s0.key) yield* Ref.set(state, { ...s0, key: control.key })
            wire = control.wire
            try { control = JSON.parse(wire) as typeof control } catch { control = undefined }
          }
          // a helper's wire of another protocol (a helper of another Shem, left on its revision across a deploy): refused,
          // as Shem's Cluster provider refuses a runner of another protocol: nothing of it is acted on (no timer fired on
          // its say, no room taken from it, no waiting wire tried because of it), and the refusal is reported, naming both
          // protocols and the fix. The helper hears nothing (its wire was triggered, with no answer to have), and the
          // actor is not failed for it (a failed invocation would fail the actor's agent, which did nothing wrong): its
          // own timers are armed again from its own state, by helpers of its own protocol, so no work is lost
          if ((control?.t === "~tick" || control?.t === "~room") && control.p !== PROTOCOL) {
            yield* Effect.logError(`shem-golem: ${name} refused a ${String(control.t)} from a helper of Shem's Golem protocol ${control.p === undefined ? "before 1" : String(control.p)}, not ${PROTOCOL} (a helper of another Shem, left on its revision: move every agent to the current revision, npm run deploy's step 5); nothing of it is acted on, and its timers are armed again from its own state`)
            const timers = (yield* Ref.get(state)).timers ?? []
            if (timers.length > 0) yield* wake(Math.max(Math.min(...timers.map((t) => t.at)), Date.now() + 1))
            return
          }
          // a wire due later (`~later`, sent at a time by another agent): kept as a timer of this actor's own, run at its
          // time by its wake-ups
          if (control?.t === "~later") {
            if (control.p !== PROTOCOL || typeof control.at !== "number" || typeof control.wire !== "string" || (control.id !== undefined && typeof control.id !== "string")) {
              yield* Effect.logError(`shem-golem: ${name} refused a ~later of Shem's Golem protocol ${control.p === undefined ? "before 1" : String(control.p)}, not ${PROTOCOL} (or malformed): nothing of it is acted on`)
              return
            }
            return yield* enqueue(control.at, control.wire, control.id as string | undefined)
          }
          if (control?.t === "~tick") {
            const s0 = yield* Ref.get(state)
            const now = Date.now()
            const due = (s0.timers ?? []).filter((t) => Math.ceil(t.at) <= now).sort((a, b) => a.at - b.at || a.seq - b.seq)
            const rest = (s0.timers ?? []).filter((t) => !due.includes(t))
            yield* Ref.set(state, { ...s0, timers: rest })
            // (a wake-up that came early fires nothing: another, at its time; one of an earlier revision, which does not
            // carry its time, for the earliest left. One that comes late, the second of a pair, nothing: each timer's
            // own wake-ups are under way, and another pair for every such tick would multiply them)
            if (due.length === 0 && rest.length > 0) {
              if (typeof control.at === "number" && control.at > now) yield* wake(control.at)
              else if (typeof control.at !== "number") yield* wake(Math.max(Math.min(...rest.map((t) => t.at)), now + 1))
            }
            return yield* deliverAll(due.map((t) => t.wire))
          }
          // a reader that closed its inbox says so to its writer (`~closed`, the call's handle; the coordinator's ruling,
          // 2026-12-17): a look at once, its lease read, so a call's normal end is acted on promptly, the watch's
          // backed-off looks only the fallback for a reader gone without a word
          if (control?.t === "~closed") {
            const handle = (control as { readonly handle?: unknown }).handle
            const s0 = yield* Ref.get(state)
            if (typeof handle !== "string" || s0.readers?.[handle] === undefined) return
            yield* Ref.set(state, { ...s0, readers: { ...s0.readers, [handle]: { ...s0.readers[handle]!, told: true } } })
            const local: Array<string> = []
            yield* watchReaders(local)
            return yield* deliverAll(local)
          }
          // a function call's worker says the promise it awaits for a cancel (A.4): kept for the call while it runs, and
          // completed at once if this actor has already asked for the cancel; with its input slot, which the worker claimed
          // (decision 591, F2), the elements sent before it sent there; one for a call no longer running: its slot released
          if (control?.t === "~cancelBy") {
            const c = control as { readonly handle?: unknown; readonly promise?: unknown; readonly receives?: unknown; readonly input?: unknown; readonly p?: unknown }
            if (c.p !== PROTOCOL || typeof c.handle !== "string" || typeof c.promise !== "string" || typeof c.receives !== "boolean" || (c.input !== undefined && typeof c.input !== "string")) {
              yield* Effect.logError(`shem-golem: ${name} refused a ~cancelBy of Shem's Golem protocol ${c.p === undefined ? "before 1" : String(c.p)}, not ${PROTOCOL} (or malformed): nothing of it is acted on`)
              return
            }
            const s0 = yield* Ref.get(state)
            const input = c.input as string | undefined
            // (a call no longer running: its input slot released now, its end handled already)
            if (!(s0.fns ?? []).includes(c.handle)) return input === undefined ? undefined : yield* releaseInput(input)
            const was = s0.cancels?.[c.handle]
            const { pending: _, ...kept } = was ?? {}
            yield* Ref.set(state, { ...s0, cancels: { ...s0.cancels, [c.handle]: { ...kept, promise: c.promise, receives: c.receives, ...(input !== undefined ? { input } : {}) } } })
            // (the elements sent before it was said, in order)
            if (input !== undefined) for (const v of was?.pending ?? []) yield* sendToCall(input, fromJson(v), true)
            if (was?.wanted === true) yield* completeCancel(c.promise)
            return
          }
          // a caller's poll made room for what it holds (`askRoom`): what it has read, heard, and the waiting wires tried
          // again (one heard late, or twice, changes nothing: what it has read only grows)
          if (control?.t === "~room") {
            const room = control as { readonly handle?: unknown; readonly n?: unknown; readonly chars?: unknown }
            const s0 = yield* Ref.get(state)
            const b = typeof room.handle === "string" ? s0.bound?.[room.handle] : undefined
            if (b !== undefined && typeof room.n === "number" && typeof room.chars === "number")
              yield* Ref.set(state, { ...s0, bound: { ...s0.bound, [room.handle as string]: { ...b, read: Math.max(b.read, room.n), readChars: Math.max(b.readChars, room.chars) } } })
            return yield* deliverAll([])
          }
          return yield* deliverAll([wire])
        })),
        waiting: () => Effect.map(Ref.get(state), (s) => JSON.stringify({ parked: (s.parked ?? []).length, calls: [...new Set((s.parked ?? []).flatMap((p) => Object.keys(p.need)))] })),
        // (Invariant Q, step 2d: a reader's first look at a record of this actor's, admitted by this agent's own call
        // to it while the record is held here; none for a handle this actor holds no record of (never submitted to it,
        // or submitted before records were held so) or past its deadline (then let go, or about to be))
        look: ({ handle, from, method: m, reader }: { handle: string; from: number; method: string; reader: string }) => Effect.gen(function* () {
          // (for tests, traced only: an actor whose key says `x-shem-test-fail-look;` crashes in its `look`, a method its
          // readers await; the turn is dropped and the reader hears the defect, typed, the agent not failed
          // (`awaitedTurn`, ticket 489 part 2b: router-awaited-crash))
          if (traced() && (yield* Ref.get(state)).key.includes("x-shem-test-fail-look;")) return yield* Effect.die(new Error("x-shem-test-fail-look: this turn crashes, as asked"))
          const none = (past: boolean) => ({ kept: null, elements: [] as ReadonlyArray<string>, end: null, until: null, past })
          const r = (yield* Ref.get(state)).receipts?.[handle]
          if (r === undefined) return none(false)
          if (r.until !== undefined && Date.now() >= r.until) return none(true)
          const me = JSON.stringify(yield* selfHolder)
          const got = (yield* owned(agentIdText(r.inboxType, handle), Effect.scoped(Effect.flatMap(inboxAt(r.inboxType, handle), (c: any) =>
            c.admit({ from, actor: name, method: m, reader, holder: me }))))) as Look
          // (a router admitted while the invocation runs is watched: one gone has it interrupted, `watchReaders`)
          const rd = JSON.parse(reader) as Holder
          if (!rd.durable && got.kept !== null && got.kept.method === m && got.end === null && r.until === undefined) {
            yield* Ref.update(state, (s) => s.receipts?.[handle] === undefined ? s : { ...s, receipts: { ...s.receipts, [handle]: { ...s.receipts[handle]!, routers: { ...s.receipts[handle]!.routers, [rd.id]: { holder: reader, looks: 0 } } } } })
            yield* armWatch
          }
          return got
        }).pipe(refusalAnswered(name, "look")),
        exists: () => Effect.gen(function* () {
          const s = yield* Ref.get(state)
          const there = s.host !== null || s.created === true || s.key.startsWith("arg:")
          if (!there) yield* leave(s)
          return there
        }),
        // (nothing: its sender's next wire follows, and an agent that holds no actor leaves after that one)
        touch: () => Effect.void,
        inspect: () => Effect.map(Ref.get(state), (s) => inspectAgent(impl, name, s)),
        // (decision 504: a timed call kept here, `~later` with its id, dropped if it is still pending and is a call of
        // `method`: true; false if it fired (no longer among the timers), was cancelled before, never came, or is another
        // method's. Atomic against its firing: this agent runs one invocation at a time, and a timer fires only in a
        // `~tick` of its own)
        timed: () => Effect.map(Ref.get(state), (s) => JSON.stringify((s.timers ?? []).flatMap((t) => t.id === undefined ? [] : [{ at: t.at, wire: t.wire, id: t.id }]))),
        cancelTimer: ({ timer, method: m }: { timer: string; method: string }) => Effect.gen(function* () {
          const s0 = yield* Ref.get(state)
          const t = (s0.timers ?? []).find((x) => x.id === timer)
          if (t === undefined) return false
          const w = fromJson(t.wire) as Wire
          if (w.t !== "invoke" || w.method !== m) return false
          yield* Ref.set(state, { ...s0, timers: (s0.timers ?? []).filter((x) => x !== t) })
          return true
        })
      }
      },
      snapshot: Snapshot.ref<State>()
    } as never))
    agents.set(name, def)
  }
  for (const [name, d] of known) streaming.set(name, new Set(Object.entries(d.methods as Record<string, { schemas: { emits: Schema.Top } }>)
    .filter(([, m]) => m.schemas.emits.ast._tag !== "Never").map(([k]) => k)))

  /**
   * Deletes a router's agent once its request has ended, through Golem's REST API (`cleanup`): Golem has no host call
   * that deletes an agent, and an ephemeral agent too leaves a record behind. Each deletion is scheduled `REAP_DELAY`
   * after the request ends, when its last invocation has returned; one that fails (the API unreachable, say) is
   * retried, and the reaper deletes itself last. Routers are the only agents it deletes (Invariant Q: every other
   * helper deletes itself from its closing invocation, `selfDelete`; the coordinator rules on routers once Golem's
   * record of an ended ephemeral agent is measured). It also tells its component's latest revision (`revision`: a new
   * phantom of it is a new agent, on that revision), and makes and moves the component's senders (`pool`): deploy
   * tooling's alone (scripts/deploy.mjs), which makes those phantoms; no runtime code does (q-gate's rule 5 refuses any
   * other reaper phantom). A
   * phantom asked for `revision` or `pool` (or, traced, `probe`) is ended by Golem and deleted by no one, as an outside
   * caller's waiter is (step 2e).
   */
  const Reaper: any = helperAgent("reaper", {
    name: helper.reaper,
    description: "Deletes a Shem router's agent once its request has ended",
    mode: "ephemeral",
    id: {},
    methods: {
      reap: method({ input: B.reaper.reap, success: Schema.Void }),
      revision: method({ input: B.reaper.revision, success: Schema.String, description: "The revision this agent runs: its component's latest, for a new one" }),
      probe: method({ input: { actor: Schema.String, key: Schema.String, init: Schema.String }, success: Schema.String, description: "For tests, with its component's trace setting \"1\" (else \"untraced\"): whether an actor's agent exists, as its metadata says, before and after an `init` wire with that argument (JSON) is triggered to it (none for \"\")" }),
      pool: method({ input: B.reaper.pool, success: Schema.Number, description: "Makes this component's senders (any not made yet), updates each to this revision, and answers how many there are" }),
      gate: method({ input: {}, success: Schema.String, description: "For a deploy (decision 670): this revision's Shem protocol and the deploy gate's secret as it reads it, `{ protocol, text }` as JSON; typed, so that it answers on either protocol (the CLI cannot read a secret back)" }),
    },
    config: ShemDeployConfig
  }).implement(steady({
    init: () => atStart,
    methods: () => ({
      reap: ({ names, attempt }: { names: ReadonlyArray<string>; attempt: number }) => Effect.gen(function* () {
        const api = options.cleanup?.()
        if (api === undefined) return
        // (this component's: the helpers it deletes are its own; Golem gives each agent its component and agent ids)
        const component = process.env.GOLEM_COMPONENT_ID, self = process.env.GOLEM_AGENT_ID
        const remove = (name: string) => Effect.map(golemRest(api, `${component}/workers/${encodeURIComponent(name)}`, { method: "DELETE" }), (r) => r.status)
        const left: Array<string> = []
        // (in order, none after one not deleted)
        for (const name of names) {
          const status = left.length > 0 ? 0 : yield* remove(name)
          // (deleted, or never made)
          if (status !== 200 && status !== 404) left.push(name)
        }
        if (left.length > 0) {
          if (attempt < 5) yield* reap(left, attempt + 1)
          else yield* Effect.logError(`could not delete Shem's helper agents ${left.join(", ")}`)
        }
        // last, this reaper itself (its invocation ends with it)
        if (self !== undefined) yield* remove(self)
      }).pipe(Effect.orDie),
      revision: () => Effect.gen(function* () {
        // (ended by Golem, deleted by no one: its callers are outside Golem (the deploy) or a router's trigger, and the
        // reaper's own DELETE is kept for routers alone, Invariant Q)
        const me = yield* Agents.getSelfMetadata
        return String(me.componentRevision)
      }).pipe(Effect.orDie),
      probe: ({ actor, key, init }: { actor: string; key: string; init: string }) => !traced() ? Effect.succeed("untraced") : Effect.gen(function* () {
        const before = yield* targetOf(undefined, actor, key)
        if (init !== "") yield* sendWire(actor, key, { t: "init", argument: JSON.parse(init) } as Wire, Date.now() + ROUTER_WAIT)
        const after = yield* targetOf(undefined, actor, key)
        return JSON.stringify({ before, after })
      }).pipe(Effect.orDie),
      // (each of the component's senders made (`ready`), by scripts/deploy.mjs after a deploy, so that none is made on a
      // request's path during the next one; and, through Golem's REST API (`cleanup`), each on an earlier revision
      // updated to this one, by snapshot, and waited for, `POOL_UPDATE_BOUND` in all: a sender is never deleted, so
      // nothing else would move it. Every component's, a router's or not: its workers, inboxes and actors send through
      // them too, `Sender`. This reaper is not deleted (Golem ends it; the reaper's DELETE is kept for routers alone,
      // Invariant Q): one ended reaper per component per deploy, per-deploy growth)
      // (the gate's text as this agent reads it, unparsed: the deploy parses it with the same `gateOf`)
      gate: () => Effect.gen(function* () {
        const config: any = yield* (ShemDeployConfig as any)
        // (and who reads it, as the gate does, decision 677)
        return JSON.stringify({ protocol: PROTOCOL, text: Redacted.value(yield* config.shemDeploy.get) as string, ...gateReader() })
      }) as never,
      pool: () => Effect.gen(function* () {
        const slots = Array.from({ length: INBOX_POOL }, (_, i) => `${POOL}-${i}`)
        // (a sender of another protocol refuses `ready`, decision 566: it is there, all `ready` asks, and the update
        // below brings it to this revision; said, as every refusal is)
        for (const slot of slots) yield* Effect.scoped(Effect.flatMap(Sender.client.get({ slot }), (c: any) => c.ready({}))).pipe(
          Effect.catch((e) => e instanceof ShemProtocolRefused ? Effect.logWarning(`shem-golem: pool: ${slot}'s sender is there, of another protocol, to be updated: ${e.message}`) : Effect.fail(e)))
        const api = options.cleanup?.()
        if (api !== undefined) {
          const component = process.env.GOLEM_COMPONENT_ID
          const target = Number((yield* Agents.getSelfMetadata).componentRevision)
          const until = Date.now() + POOL_UPDATE_BOUND
          const pathOf = (type: string, handle: string) => `${component}/workers/${encodeURIComponent(agentIdText(type, handle))}`
          // (the revision, or why it could not be read: the last answer, kept for the error)
          const read = (at: string) => Effect.map(golemRest(api, at, { until }), (r) => r.status === 200 ? { rev: Number(r.json?.componentRevision) } : { rev: undefined, why: r.status === 0 ? `no answer: ${r.text.slice(0, 200)}` : `${r.status} ${r.text.slice(0, 200)}` })
          const revisionAt = (at: string) => Effect.map(read(at), (r) => r.rev)
          const agents = slots.map((slot) => [`${slot}'s sender`, pathOf(helper.sender, slot)] as const)
          // (an update call that got no answer within its `REST_TIMEOUT` (status 0) may still have reached Golem: whether
          // it did is the agent's revision, waited for below within `POOL_UPDATE_BOUND` like any other. Taken for a
          // refusal, it failed a deploy on a busy machine, 2026-12-14: Golem logged the update 9 s after it was sent, and
          // did it in 57 ms, after the call had been given up at 10 s)
          // (all at once, each agent's reads and update one after another: one after another, the 32 agents' reads took
          // over the whole bound at a load of 60 on 32 cores, each read about 1.6 s, 2026-12-14, and the last was cut
          // off by the bound, its agent long on the revision)
          const unanswered = new Map<string, string>()
          yield* Effect.forEach(agents, ([what, at]) => Effect.gen(function* () {
            const rev = yield* revisionAt(at)
            if (rev !== undefined && rev < target) {
              const asked = yield* golemRest(api, `${at}/update`, { body: { mode: "manual", targetRevision: target }, until })
              if (asked.status === 0) unanswered.set(what, asked.text.slice(0, 300))
              else if (asked.status !== 200) return yield* Effect.die(new Error(`${what} could not be updated to revision ${target}: ${asked.status} ${asked.text.slice(0, 300)}`))
            }
          }), { concurrency: "unbounded", discard: true })
          yield* Effect.forEach(agents, ([what, at]) => Effect.gen(function* () {
            for (;;) {
              const r = yield* read(at)
              if (r.rev === target) return
              if (Date.now() >= until) return yield* Effect.die(new Error(`${what} is ${r.rev === undefined ? `of a revision not read (${r.why})` : `on revision ${r.rev}`}, not ${target}, ${POOL_UPDATE_BOUND} ms after its update was asked for${unanswered.has(what) ? ` (the call asking for it got no answer: ${unanswered.get(what)})` : ""}`))
              yield* Effect.sleep("200 millis")
            }
          }), { concurrency: "unbounded", discard: true })
        }
        return INBOX_POOL
      }).pipe(Effect.orDie),
    })
  } as never))
  /** Sends wires to actors' agents for this component's callers, in the order they come (`senderSlot`, `sendWire`):
   *  each a trigger of the target's `deliver`, which Golem's host holds this agent in until it has dispatched it; its
   *  sender awaits it, bounded, as an awaited call it can give up on. A failed send is answered, not a defect, so that
   *  the agent goes on. Made with the pool (`pool`, by the deploy) and kept, updated as a pool inbox is. Its card lets
   *  it read no variable but its id, as the creator's, so an agent a send makes gets nothing from it. */
  // ---- listing Golem's agents (decision 502: an admin API, used by the inspection routes only, behind their gate, never
  // on a delivery, timer or other per-request path), through Golem's REST API (`cleanup`), as scripts/update-agents.mjs
  // pages it
  /** A component's id as Golem's REST API spells it: this component's, for a type it hosts (`own`), else the one Golem
   *  says implements the agent type `type`; `undefined` for a type no component implements. */
  const restComponentOf = (type: string, own: boolean): Effect.Effect<string | undefined, unknown> => Effect.gen(function* () {
    if (own) return uuidText(((yield* Agents.getSelfMetadata).agentId.componentId as unknown as { readonly uuid: { readonly highBits: bigint; readonly lowBits: bigint } }).uuid)
    const registered = yield* Reflection.getAgentType(type)
    return registered === undefined ? undefined : uuidText((registered.implementedBy as unknown as { readonly uuid: { readonly highBits: bigint; readonly lowBits: bigint } }).uuid)
  }) as Effect.Effect<string | undefined, unknown>
  /**
   * The agents of the agent type `type` (its id's name, as Shem names it or in kebab-case) of the component `component`,
   * each with its id's parameter (the text between its parentheses) and its creation time (ISO 8601, where Golem gives
   * one), through one listing of `workers/find`, paged by its cursor, `FIND_COUNT` agents a page, at most `FIND_PAGES`
   * pages: `"too many"` if more remain. The fetch has no AbortSignal and is never aborted (decision 502): one Golem does
   * not answer ends with the inspection request that asked. A status other than 200 fails.
   */
  const findAgents = (api: { readonly url: string; readonly token: string }, component: string, type: string): Effect.Effect<Array<{ readonly param: string; readonly created?: string }> | "too many", unknown> => Effect.gen(function* () {
    const kebab = kebabName(type)
    const out: Array<{ readonly param: string; readonly created?: string }> = []
    let cursor: unknown = undefined
    for (let page = 0; page < FIND_PAGES; page++) {
      const r = yield* Effect.tryPromise(() => fetch(`${api.url.replace(/\/+$/, "")}/v1/components/${component}/workers/find`, {
        method: "POST",
        headers: { authorization: `Bearer ${api.token}`, "content-type": "application/json" },
        body: JSON.stringify({ count: FIND_COUNT, precise: false, ...(cursor ? { cursor } : {}) })
      }).then(async (res) => ({ status: res.status, text: await res.text() })))
      if (r.status !== 200) return yield* Effect.fail(new Error(`Golem's workers/find answered ${r.status}: ${r.text.slice(0, 200)}`))
      const body = JSON.parse(r.text) as { readonly workers?: ReadonlyArray<{ readonly agentId?: { readonly agentId?: string }; readonly createdAt?: unknown }>; readonly cursor?: unknown }
      for (const w of body.workers ?? []) {
        const id = w.agentId?.agentId ?? ""
        const open = id.indexOf("(")
        if (open < 0 || !id.endsWith(")") || (id.slice(0, open) !== type && id.slice(0, open) !== kebab)) continue
        const at = typeof w.createdAt === "string" || typeof w.createdAt === "number" ? new Date(w.createdAt) : undefined
        out.push({ param: id.slice(open + 1, -1), ...(at === undefined || Number.isNaN(at.getTime()) ? {} : { created: at.toISOString() }) })
      }
      cursor = body.cursor
      if (!cursor) return out
    }
    return "too many" as const
  }) as Effect.Effect<Array<{ readonly param: string; readonly created?: string }> | "too many", unknown>
  /** An agent id's parameter as Shem writes it (a JSON string: a key, a handle, a timer's id), or none. */
  const paramText = (param: string): string | undefined => {
    try { const v = JSON.parse(param) as unknown; return typeof v === "string" ? v : undefined } catch { return undefined }
  }
  /**
   * The live actors of a type on Golem (ticket 65): its agents (`Shem<D>`), by one `workers/find` listing, each one's key
   * read from its id and its `created` from Golem's `createdAt` (Golem keeps no last-active time, so no `active`); an
   * agent whose id holds a hash of a long key (`agentKey`) is not listed (its key is only in its state). Wakes no agent.
   */
  const restActors = (api: { readonly url: string; readonly token: string }, actor: string): Effect.Effect<Array<ListedActor> | "too many", unknown> => Effect.gen(function* () {
    const type = agentName(actor)
    const component = yield* restComponentOf(type, hosted.has(actor))
    if (component === undefined) return []
    const found = yield* findAgents(api, component, type)
    if (found === "too many") return found
    return found.flatMap(({ param, created }) => {
      const key = paramText(param)
      return key !== undefined && isKey(key) ? [{ key, ...(created === undefined ? {} : { created }) }] : []
    })
  }) as Effect.Effect<Array<ListedActor> | "too many", unknown>
  /**
   * The calls this component keeps as agents (ticket 67), by one `workers/find` listing of each helper type: receipts,
   * its inboxes kept for them (`rc-` handles), each looked at as a cancel looks (`peekRecord`: no reader registered, no
   * element; past its deadline, not listed; running, or ended with its end's tag), `submitted` its agent's creation; and functions' timed calls, their
   * workers (`ft-t-` handles, `keepTimed`), each looked at (`timedLook`), those armed. Only agents the listing found are
   * asked (no agent is made for a name from outside), and none is deleted. Not here: an actor's timed calls (among its
   * own timers, listed one actor at a time, decision 562) and calls queued in Golem's invocation queue (its oplog, read
   * by the router's `queuedCalls`).
   */
  /** A router's look at a submitted invocation's record that reads no element and registers no reader (`peek`): its
   *  record and end, or none (never kept, or past its deadline). An empty agent the look made again (the record
   *  deleted since it was found) holds this router as a looker, so its `leave` follows, the empty agent's close (a
   *  failure logged, `closingFailed`). */
  const peekRecord = (handle: string): Effect.Effect<{ readonly kept: typeof Kept.Type | null; readonly end: string | null }, unknown> => Effect.gen(function* () {
    const me = JSON.stringify(yield* selfHolder)
    const r = (yield* Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (c: any) => c.peek({ holder: me })))) as { readonly kept: typeof Kept.Type | null; readonly end: string | null; readonly past: boolean }
    if (r.kept === null && !r.past)
      yield* Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (c: any) => c.leave.trigger({ holder: me }))).pipe(Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, handle), "leave", cause)))
    return r
  }) as unknown as Effect.Effect<{ readonly kept: typeof Kept.Type | null; readonly end: string | null }, unknown>
  const restCalls = (api: { readonly url: string; readonly token: string }, want: { readonly receipts: boolean; readonly timers: boolean }): Effect.Effect<Array<ListedCall> | "too many", unknown> => Effect.gen(function* () {
    const component = yield* restComponentOf(helper.inbox, true)
    if (component === undefined) return []
    const out: Array<ListedCall> = []
    if (want.receipts) {
      const found = yield* findAgents(api, component, helper.inbox)
      if (found === "too many") return found
      const receipts = found.flatMap(({ param, created }) => { const h = paramText(param); return h !== undefined && h.startsWith("rc-") ? [{ handle: h, created }] : [] })
      const looked = yield* Effect.forEach(receipts, ({ handle, created }) => Effect.map(refusalsTyped(peekRecord(handle), shemPart("record", helper.inbox, handle, "peek")),
        (r) => r.kept === null ? undefined
          : submittedCall(r.kept.actor, r.kept.key, r.kept.method, handle, r.end === null ? null : (fromJson(r.end) as Extract<Wire, { t: "end" }>).exit ?? { _tag: "Interrupt" }, { ...(created === undefined ? {} : { submitted: Date.parse(created) }) })), { concurrency: LIST_LOOKS })
      for (const c of looked) if (c !== undefined) out.push(c)
    }
    // (functions' timed calls: their workers, `ft-t-...`, each looked at (`timedLook`, never deleted), those armed;
    // an actor's are its own timers, listed one actor at a time, decision 562)
    if (want.timers) {
      // (each timer agent looked at, decision 599: its pending calls, none listed through Golem)
      const agents = Array.from({ length: TIMER_AGENTS }, (_, i) => `timers-${i}`)
      const looked = (yield* Effect.forEach(agents, (handle) => Effect.map(
        refusalsTyped(Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle }), (c: any) => c.timedLook({}))) as Effect.Effect<string, unknown>, shemPart("function worker", helper.fn, handle, "timedLook")),
        (text) => keeperTimedCalls(Object.fromEntries(Object.entries(JSON.parse(text) as NonNullable<TimedState["pending"]>).map(([h, e]) => [h, { ...e, wire: fromJson(e.wire) }])))), { concurrency: LIST_LOOKS })).flat()
      for (const c of looked) if (c !== undefined) out.push(c)
    }
    return out
  }) as Effect.Effect<Array<ListedCall> | "too many", unknown>
  /**
   * The agents of the component `component` with invocations queued (ticket 67): by `workers/find` listings, as
   * `findAgents` reads them, each agent's id as Golem renders it, kept where its metadata's `pendingInvocationCount` is
   * above 0. Bounded as `findAgents` is ("too many" past `FIND_PAGES` pages); no fetch is aborted (decision 502).
   */
  const findQueued = (api: { readonly url: string; readonly token: string }, component: string): Effect.Effect<Array<{ readonly id: string; readonly pending: number }> | "too many", unknown> => Effect.gen(function* () {
    const out: Array<{ readonly id: string; readonly pending: number }> = []
    let cursor: unknown = undefined
    for (let page = 0; page < FIND_PAGES; page++) {
      const r = yield* Effect.tryPromise(() => fetch(`${api.url.replace(/\/+$/, "")}/v1/components/${component}/workers/find`, {
        method: "POST",
        headers: { authorization: `Bearer ${api.token}`, "content-type": "application/json" },
        body: JSON.stringify({ count: FIND_COUNT, precise: false, ...(cursor ? { cursor } : {}) })
      }).then(async (res) => ({ status: res.status, text: await res.text() })))
      if (r.status !== 200) return yield* Effect.fail(new Error(`Golem's workers/find answered ${r.status}: ${r.text.slice(0, 200)}`))
      const body = JSON.parse(r.text) as { readonly workers?: ReadonlyArray<{ readonly agentId?: { readonly agentId?: string }; readonly pendingInvocationCount?: unknown }>; readonly cursor?: unknown }
      for (const w of body.workers ?? []) {
        const id = w.agentId?.agentId ?? ""
        const pending = Number(w.pendingInvocationCount ?? 0)
        if (id.indexOf("(") > 0 && id.endsWith(")") && pending > 0) out.push({ id, pending })
      }
      cursor = body.cursor
      if (!cursor) return out
    }
    return "too many" as const
  }) as Effect.Effect<Array<{ readonly id: string; readonly pending: number }> | "too many", unknown>
  /** How many invocations Golem has queued for the agent `name` of `component`, by its metadata (0 for an agent that is
   *  not there). No fetch is aborted (decision 502). */
  const queuedCount = (api: { readonly url: string; readonly token: string }, component: string, name: string): Effect.Effect<number, unknown> => Effect.gen(function* () {
    const r = yield* Effect.tryPromise(() => fetch(`${api.url.replace(/\/+$/, "")}/v1/components/${component}/workers/${encodeURIComponent(name)}`, {
      headers: { authorization: `Bearer ${api.token}` }
    }).then(async (res) => ({ status: res.status, text: await res.text() })))
    if (r.status === 404) return 0
    if (r.status !== 200) return yield* Effect.fail(new Error(`Golem's agent metadata answered ${r.status}: ${r.text.slice(0, 200)}`))
    return Number((JSON.parse(r.text) as { readonly pendingInvocationCount?: unknown }).pendingInvocationCount ?? 0)
  }) as Effect.Effect<number, unknown>
  /** Whether an agent (`name`, its Golem id) is there, by Golem's metadata, which makes nothing: of `actor`'s
   *  component, or, with none, of the component whose type its id names (`Reflection`). */
  const isThere = (actor: string | undefined, name: string): Effect.Effect<boolean, Error> => thereBy(name, Effect.map(metaOf(actor, name), (m) => m !== undefined), Date.now() + FIRST_START) as Effect.Effect<boolean, Error>
  /** An agent's metadata (undefined: Golem has no such agent), `isThere`'s read: its component's id found once. */
  const metaOf = (actor: string | undefined, name: string) => Effect.gen(function* () {
    const type = name.slice(0, name.indexOf("("))
    let componentId = componentOfType.get(type)
    if (componentId === undefined) {
      if (actor !== undefined ? hosted.has(actor) : type === helper.inbox) componentId = (yield* selfMeta).agentId.componentId
      else {
        missed(TURN, "componentOfType")
        const registered = yield* Reflection.getAgentType(type)
        if (registered === undefined) return undefined
        componentId = registered.implementedBy as ComponentIdOf
      }
      componentOfType.set(type, componentId!)
    }
    return yield* Agents.getAgentMetadata({ componentId, agentId: name } as never)
  })
  /** The creator triggered (`make`), then the agent looked for every `CREATE_LOOK` ms until it is there ("") or
   *  `CREATE_VISIBLE` (or `bound`, if positive) has passed (`NOT_VISIBLE`); or why the trigger failed. */
  const madeByCreator = (actor: string | undefined, name: string, bound: number, make: Effect.Effect<unknown, unknown, any>): Effect.Effect<string> => Effect.gen(function* () {
    const t0 = Date.now(), until = t0 + (bound > 0 ? bound : CREATE_VISIBLE)
    const sent = yield* Effect.exit(make)
    if (sent._tag === "Failure") return `could not have ${name} made: ${Cause.pretty(sent.cause).slice(0, 1000)}`
    for (;;) {
      // (a read that failed is no absence, `thereBy`: the sender's answer says so, by name)
      const seen = yield* Effect.exit(isThere(actor, name))
      if (seen._tag === "Failure") return `could not see whether ${name} was made: ${Cause.pretty(seen.cause).split("\n")[0]}`
      if (seen.value) {
        if (testTimes()) yield* Effect.log(`x-shem-test-create-visible-ms: ${Date.now() - t0} ${name}`)
        return ""
      }
      if (Date.now() >= until) {
        if (testTimes()) yield* Effect.log(`x-shem-test-create-not-visible-ms: ${Date.now() - t0} ${name}`)
        return `${NOT_VISIBLE}: ${name} not there ${Date.now() - t0} ms after its creator was asked`
      }
      yield* Effect.sleep(CREATE_LOOK)
    }
  }) as Effect.Effect<string>
  const Sender: any = helperAgent("sender", {
    name: helper.sender,
    description: "Sends wires to Shem actors' agents in the order they come, for this component's callers",
    mode: "durable",
    id: { slot: Schema.String },
    snapshotting: Snapshot.define({ schema: Schema.Struct({ slot: Schema.String }), policy: Snapshot.policy.everyN(1) }),
    methods: {
      ready: method({ input: B.sender.ready, success: Schema.Void, description: "Nothing: makes this agent, with the pool" }),
      deliver: method({ input: B.sender.deliver, success: Schema.String, description: "Sends a wire to an actor's agent (its type, and its agent's key): \"\", or why it could not" }),
      complete: method({ input: B.sender.complete, success: Schema.String, description: "Completes the promise a function's worker awaits for room, with what its caller has read: \"\", or why it could not" }),
      keep: method({ input: B.sender.keep, success: Schema.String, description: "Writes a failure a router met while it held a call into the log fork-failed, for the router: \"\"" }),
      keepSlow: method({ input: B.sender.keepSlow, success: Schema.String, description: "Writes a router's slow poll into its log poll-slow-<k>s, for the router (traced only): \"\"" }),
      run: method({ input: B.sender.run, success: Schema.String, description: "Sends a function call's run to its new worker, by trigger: \"\", or why it could not" }),
      create: method({ input: B.sender.create, success: Schema.String, description: "Has the creator make an actor's agent, by trigger, and looks for it: \"\", or why it is not there" }),
      makeInbox: method({ input: B.sender.makeInbox, success: Schema.String, description: "Has the creator make a call's inbox, by trigger, and looks for it: \"\", or why it is not there" })
    }
  }).implement(steady({
    init: ({ slot }: { slot: string }) => Ref.make<{ readonly slot: string }>({ slot }),
    methods: () => ({
      ready: () => Effect.void,
      // (a function's worker woken for room, `wakeProducer`: its promise completed here, a host call that holds this
      // sender until Golem has done it, never the poller that asked, a router holding its call among them (ticket 145);
      // completed already (the worker's end came first, or a wake offered again, `WAKE_AGAIN`): nothing)
      complete: ({ promise, value }: { promise: string; value: string }) =>
        Effect.map(Effect.exit(Agents.Promises.complete(fromJson(promise) as never, bytes(value))), (e) =>
          Exit.isSuccess(e) || e.cause.reasons.some((r: any) => r.error?._tag === "PromiseAlreadyCompletedError") ? ""
            : `could not complete the promise: ${Cause.pretty(e.cause).slice(0, 1000)}`),
      // (a function call's run, for a router or an actor, which await this call and can give up on it: a trigger's host
      // call holds this sender until Golem has dispatched it, not them. A trigger, never an awaited call: an awaited call
      // whose callee is deleted during it is retried by Golem, which makes the deleted agent again and runs the method
      // from its start, and a retry that meets the deletion under way aborts the server (G38); a worker has itself
      // deleted once its run has answered. This sender is never deleted, so the awaited call into it is never retried so)
      // (the run names this sender, `sentBy`: the worker's one holder by a call, Invariant Q)
      // (a router's failure met while it held a call, `heldFailed`: written into the log here, a host call that holds
      // this sender and makes the log on its first use, never the router; it never fails, `forkKept`)
      keep: ({ text }: { text: string }) => Effect.as(forkKept(text), ""),
      // (a router's slow poll, `handOffSlow`: written into its log here, for the same reason; it never fails)
      keepSlow: ({ who, ms }: { who: string; ms: number }) => Effect.as(slowKept(who, ms), ""),
      run: ({ handle, wire }: { handle: string; wire: string }) =>
        Effect.scoped(Effect.flatMap(selfHolder, (sentBy) => Effect.flatMap(ShemFunction.client.get({ handle }), (worker: any) => worker.run.trigger({ wire: toJson({ ...(fromJson(wire) as object), sentBy }) })))).pipe(
          Effect.as(""), Effect.catchCause((cause) => Effect.succeed(`could not send the run of ${handle}: ${Cause.pretty(cause).slice(0, 1000)}`))),
      // (an agent made by the creator, for a caller that awaits this call and can give up on it: the creator triggered,
      // never awaited, as the creator's instance may end at any time after it, and then looked for in Golem's metadata
      // until `CREATE_VISIBLE`, or `bound` (traced only: creator-bound-below-p50's mutant); this sender's card views
      // every actor type and inbox it makes, as an actor's does not. Not there in time: `NOT_VISIBLE`, which the caller
      // hears as `NotStarted`, its call not sent)
      create: ({ actor, key, bound }: { actor: string; key: string; bound: number }) =>
        madeByCreator(actor, agentIdText(agentName(actor), key), bound,
          Effect.scoped(Effect.flatMap(Creator.client.newPhantom({}), (c: any) => c.create.trigger({ actor, key })))),
      makeInbox: ({ type, handle, bound }: { type: string; handle: string; bound: number }) =>
        madeByCreator(undefined, agentIdText(type, handle), bound,
          Effect.scoped(Effect.flatMap(Creator.client.newPhantom({}), (c: any) => c.makeInbox.trigger({ type, handle })))),
      // (for tests, traced only: a wire that says `x-shem-test-late-deliver: <ms>` is held that long first, so that its
      // sender gives up on it and what comes after it waits: router-deliver-late)
      deliver: ({ actor, key, wire }: { actor: string; key: string; wire: string }) => Effect.gen(function* () {
        const late = traced() ? /x-shem-test-late-deliver: (\d+)/.exec(wire) : null
        if (late !== null) yield* Effect.sleep(Number(late[1]))
        // (traced only: how long the target's activation and the trigger's dispatch took, `x-shem-test-dispatch-ms`,
        // in this agent's oplog: what a relay's deadline must leave for, `DISPATCH_ALLOWANCE`)
        const t0 = Date.now()
        yield* Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key }), (target: any) => target.deliver.trigger({ wire })))
        if (traced()) yield* Effect.log(`x-shem-test-dispatch-ms: ${Date.now() - t0}`)
      }).pipe(Effect.as(""), Effect.catchCause((cause) => Effect.succeed(`could not send to ${actor}/${key}: ${Cause.pretty(cause).slice(0, 1000)}`)))
    }),
    snapshot: Snapshot.ref<{ readonly slot: string }>()
  } as never))
  /** Brings an actor's agent a timer's wake-up when it is due: it sleeps until then, in one invocation (not Golem's
   *  scheduler, which looks for due invocations every 2 s), never early by this host's clock, which the actor reads
   *  too. One of an actor's own, kept with it (its id the hash of the actor's agent and its index); a wake-up is
   *  scheduled as well, which a deploy that ends this sleep does not lose. And a submitted invocation's record's deadline
   *  (`expireAt`). A function call kept for later is its worker's own (`keepTimed`). */
  const Waker: any = helperAgent("waker", {
    name: helper.waker,
    description: "Sleeps until a Shem actor's timer is due, then sends its agent a wake-up; or until a submitted call's record's deadline, then expires it",
    mode: "durable",
    id: { wake: Schema.String },
    // (decision 670: a wake-up is new work, held while a deploy's gate is shut, `whileGated`)
    config: ShemDeployConfig,
    // (stateless: a snapshot of nothing, for a deploy's move, a manual update (decision 669), taken once the waker is
    // idle. A waker asleep then takes it when its sleep ends; its wake-up, sent on the old code, is refused by the moved
    // actor or record, which arms it again from its own state, and that waker's next invocation runs after the update)
    snapshotting: Snapshot.define({ schema: Schema.Struct({}), policy: Snapshot.policy.manual }),
    methods: {
      wake: method({ input: B.waker.wake, success: Schema.Void, description: "Sleep until `at`, then send the actor's agent a wake-up" }),
      expireAt: method({
        input: B.waker.expireAt,
        success: Schema.Void,
        description: "Sleep until `at`, a submitted invocation's record's deadline, then trigger the record's `expire` (`handle`, this component's inbox), this waker its holder; then, its closing invocation, delete this waker once its holder (`holder`, JSON, the record) has said its last word toward it"
      })
    }
  }).implement(steady({
    init: () => atStart,
    // (nothing to save; restored as `init` starts it)
    snapshot: Snapshot.strategy({ save: () => Effect.succeed({}), restore: () => atStart }),
    methods: () => ({
      wake: ({ actor, key, at }: { actor: string; key: string; at: number }) => Effect.gen(function* () {
        for (let left = at - Date.now(); left > 0; left = at - Date.now()) yield* Effect.sleep(left)
        // (decision 670: held, asleep, while a deploy's gate is shut; then sent, on this waker's code)
        yield* whileGated
        yield* Effect.scoped(Effect.flatMap(agentOf(actor)!.client.get({ key }), (c: any) => c.deliver.trigger({ wire: JSON.stringify({ t: "~tick", at, p: PROTOCOL }) })))
      }).pipe(Effect.orDie),
      // (a record's deadline, Invariant Q's step 2d: kept here, not in the record, whose readers' looks would queue
      // behind a sleep there; a durable sleep, which a deploy does not end)
      expireAt: ({ at, handle, holder }: { at: number; handle: string; holder: string }) => Effect.gen(function* () {
        const api = options.cleanup?.()
        const self = process.env.GOLEM_AGENT_ID
        const held = self === undefined ? undefined : heldBy(JSON.parse(holder) as Holder)
        for (let left = at - Date.now(); left > 0; left = at - Date.now()) yield* Effect.sleep(left)
        // (decision 670: a record's expiry held too while a deploy's gate is shut: Shem's own work, kept out of a drain)
        yield* whileGated
        const me = JSON.stringify(yield* selfHolder)
        yield* Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (record: any) => record.expire.trigger({ holder: me })))
        // (its closing invocation, once that trigger has returned: its one holder is the record)
        if (api !== undefined && held !== undefined) yield* selfDelete(api, self!)
      }).pipe(Effect.orDie)
    })
  } as never))
  /**
   * Invariant R's owners. A call a registered owner makes to a deletable agent (`agent`, its Golem agent id) runs
   * through `owned`: uninterruptibly, so that it ends only once Golem has recorded its result, and counted while it is
   * under way, from any fiber (`InFlight`, src/owned-gate.ts). A call whose result is recorded is answered from the
   * oplog when its caller is replayed, never made again (DR-1). The owner's release (`releaseInput`, `closeInbox`,
   * `letGoInbox`, a record's `leave`) is a trigger, its closing gate's half, sent only once none of its calls to that
   * helper is under way (`settled`): then the helper sees the release after every call of the owner's, so its gate
   * never fires with an owned call still to come (the ordering, src/owned-gate.ts; not a guard against G32).
   */
  let inFlight: InFlight = new Map()
  const idleWaiters = new Map<string, Array<Deferred.Deferred<void>>>()
  /** A call of an owner's to an agent it owns (an input agent, an inbox), made uninterruptibly: a cancel sent while
   *  the caller's fiber is being interrupted, a push to a running call, a run's trigger, is never cut off, so a run
   *  always hears its interrupt (Invariant R). */
  const owned = <A, E, R>(agent: string, call: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.uninterruptible(Effect.acquireUseRelease(
    Effect.sync(() => { inFlight = callBegun(inFlight, agent) }),
    () => call,
    () => Effect.suspend(() => {
      inFlight = callEnded(inFlight, agent)
      if (!mayRelease(inFlight, agent)) return Effect.void
      const ws = idleWaiters.get(agent) ?? []
      idleWaiters.delete(agent)
      return Effect.forEach(ws, (d) => Deferred.succeed(d, undefined), { discard: true })
    })))
  /** Once none of this owner's calls to `agent` is under way (traced: says so when it waits, for DR-7). Bounded by the
   *  calls themselves: each is an RPC with Golem's own bounds, and none waits on this owner. */
  const settled = (agent: string): Effect.Effect<void> => Effect.suspend(() => {
    if (mayRelease(inFlight, agent)) return Effect.void
    const d = Deferred.makeUnsafe<void>()
    idleWaiters.set(agent, [...(idleWaiters.get(agent) ?? []), d])
    return Effect.andThen(traced() ? Effect.log(`shem-golem: the release of ${agent} waits for ${inFlight.get(agent)} call(s) to it under way`) : Effect.void, Deferred.await(d))
  })
  /** A starter's release of the input slot of a function call it started (decision 591, F2), once it has handled the
   *  call's end, or (`unsent`) its run was not sent: a trigger of its `inRelease`, itself `owned`. With the worker's
   *  `inClose`, it is the slot's gate. A failed trigger is logged and counted (`closingFailed`). */
  const releaseInput = (input: string, unsent = false): Effect.Effect<void> => {
    const id = agentIdText(helper.inbox, input)
    return Effect.andThen(settled(id), Effect.flatMap(selfHolder, (h) => owned(id, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, input), (c: any) =>
      c.inRelease.trigger({ holder: JSON.stringify(h), ...(unsent ? { unsent } : {}) })))))).pipe(
      Effect.catchCause((cause) => closingFailed(id, "release", cause))) as Effect.Effect<void>
  }
  /** A reader's release of the inbox of a call it made, its last word toward it (Invariant Q): a direct trigger of its
   *  `close`, itself `owned`; it calls it no more. Then, for an actor's call (`writer`), the writer told (`~closed`, the
   *  coordinator's ruling, 2026-12-17; with `deleteHelpers` on or off, decision 632), so it looks at once and lets the inbox go, its
   *  watch's backed-off looks only the fallback for a reader gone without a word: by the reader, as an inbox calls no other agent (`wakeProducer`); a
   *  tell that fails is said, and the watch acts on it later. */
  // (`unsent`: the call was not sent, or was fenced so that it never runs: a slot no writer has said a word to is freed at
  // once, decision 591)
  const closeInbox = (handle: string, writer?: { readonly actor: string; readonly key: string; readonly since: number }, unsent = false): Effect.Effect<void> => {
    const id = agentIdText(helper.inbox, handle)
    const closed = Effect.andThen(settled(id), Effect.flatMap(selfHolder, (h) => owned(id, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (c: any) =>
      c.close.trigger({ holder: JSON.stringify(h), ...(unsent ? { unsent } : {}) })))))).pipe(
      Effect.catchCause((cause) => closingFailed(id, "close", cause))) as Effect.Effect<void>
    // (only a call that outlived the watch's quick looks, `TELL_AFTER` from its start, `since`: a shorter one's next look
    // comes within `WATCH_PACE`, and the tell would cost its sender an invocation for less, src/watch-pace.ts; with
    // `deleteHelpers` on or off, as a call's slot is freed by its writer's `letGo`, decision 591)
    return writer === undefined || writer.actor === "" ? closed
      : Effect.andThen(closed, Effect.suspend(() => Date.now() - writer.since < TELL_AFTER ? Effect.void : tellClosed(writer.actor, writer.key, slotOf(handle)?.handle ?? handle)))
  }
  /** The writer of call `handle` told its reader closed the call's inbox (`~closed`): through this component's sender,
   *  as `wakeProducer` wakes one. */
  // (in one wait, `ROUTER_WAIT`, whichever its caller's form: a reader may be a router or a waiter, ephemeral; past it
  // the tell is dropped and logged, the watch's fallback left to act, decision 706)
  const tellClosed = (actor: string, key: string, handle: string): Effect.Effect<void> => Effect.suspend(() =>
    deliverText(actor, key, wireTo(actor, key, JSON.stringify({ t: "~closed", handle, p: PROTOCOL })), Date.now() + ROUTER_WAIT)).pipe(
      Effect.catchCause((cause) => Effect.logWarning(`shem-golem: ${actor}/${key} not told its caller closed ${handle}: its watch acts later (${Cause.pretty(cause).split("\n")[0]})`))) as Effect.Effect<void>
  /** A writer's release of the inbox of a call it answers, its last word toward it (Invariant Q): a direct trigger of
   *  its `letGo`, itself `owned`; it calls it no more.
   *  `gone`: its reader is gone (its agent ended, or its fenced call's time is up), which stands for its `close`. */
  const letGoInbox = (inboxType: string, inbox: string, gone: boolean): Effect.Effect<void> => {
    const id = agentIdText(inboxType, inbox)
    return Effect.andThen(settled(id), Effect.flatMap(selfHolder, (h) => owned(id, Effect.scoped(Effect.flatMap(inboxAt(inboxType, inbox), (c: any) =>
      c.letGo.trigger({ holder: JSON.stringify(h), gone })))))).pipe(
      Effect.catchCause((cause) => closingFailed(id, "letGo", cause))) as Effect.Effect<void>
  }
  // A writer lets an inbox go in one of three ways only (ticket 32's gap 5; oplog-page-check's rule 4): with `gone` its own
  // watch on the reader found (`releaseWhenRead`, an actor's `~watch`); a record (`letGoRecord`), which closes by its
  // readers' `leave` or their being away (`recordClosing`), never by a reader's `close`; and a call whose reply-to names
  // no reader (`letGoReaderless`), a wire of an earlier revision's (every reply-to of this one names its reader), bounded
  // by the calls in flight at a deploy, as the input agent's old starter is. A bare `letGo` with neither left a call's
  // inbox for good once its reader ended before its `close`.
  /** A record's release, its writer's last word toward it (Invariant Q, step 2d). */
  const letGoRecord = (inboxType: string, inbox: string): Effect.Effect<void> => letGoInbox(inboxType, inbox, false)
  /** The release of a call's inbox whose reply-to names no reader (an earlier revision's wire): none to watch. */
  const letGoReaderless = (inboxType: string, inbox: string): Effect.Effect<void> => letGoInbox(inboxType, inbox, false)
  /** A submitted invocation's record, from its reply-to (`record`, with its `retention`: Invariant Q's step 2d; a
   *  record an earlier revision made carries none, and is let go at the end, as before). */
  const recordOf = (id: string): { readonly inboxType: string; readonly inbox: string; readonly retention: number } | undefined => {
    try {
      const c = fromJson(id) as ClientId & { readonly retention?: unknown }
      return c.record === true && typeof c.retention === "number" && typeof c.inbox === "string" && typeof c.inboxType === "string" ? { inboxType: c.inboxType, inbox: c.inbox, retention: c.retention } : undefined
    } catch { return undefined }
  }
  /** The actor's look at a router re-attached to a record (`attached`, awaited, `owned`: the actor is a holder of the
   *  record, and lets it go only after); `undefined` if it could not be read. */
  const attachedRead = (inboxType: string, handle: string, router: string): Effect.Effect<{ readonly lapsed: boolean; readonly left: boolean } | undefined> => Effect.flatMap(selfHolder, (h) =>
    owned(agentIdText(inboxType, handle), Effect.scoped(Effect.flatMap(inboxAt(inboxType, handle), (c: any) => c.attached({ holder: JSON.stringify(h), router }))))).pipe(
    Effect.catchCause((cause) => Effect.as(Effect.logWarning(`shem-golem: the routers re-attached to ${handle} could not be read: ${Cause.pretty(cause).split("\n")[0]}`), undefined))) as Effect.Effect<{ readonly lapsed: boolean; readonly left: boolean } | undefined>
  /** A reader's first look at a submitted invocation's record (`handle`), from `from`: through the record's actor's
   *  agent (`look`; Invariant Q, step 2d, the judge's record design), which admits the running agent (a router, or a
   *  caller in a function's worker) as a reader of the record, a holder it registers there by its own call, or answers
   *  that there is none. The actor's agent is never deleted; it is reached as a wire is, once the caller has checked
   *  that it exists. */
  type Look = { readonly kept: typeof Kept.Type | null; readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly until?: number | null; readonly past?: boolean; readonly applied?: AppliedSeen }
  const firstLook = (actor: string, key: string, handle: string, m: string, from: number): Effect.Effect<Look> => Effect.gen(function* () {
    const reader = JSON.stringify(yield* selfHolder)
    return (yield* Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key: agentKey(actor, key) }), (a: any) => a.look({ handle, from, method: m, reader })))) as Look
  }).pipe(Effect.orDie, (e) => refusalsTyped(e, { kind: "actor", name: actor, key, method: m })) as Effect.Effect<Look>
  /** A caller's inbox, of one call (an earlier revision's pool inbox collected many, by `call`): what its writer lets
   *  go; and its reader (`reader`, a `Holder`), if the caller named it: a router, or a caller in a function's worker,
   *  whose agent the writer watches (`readerEnded`, `leaseRead`). */
  const singleInbox = (id: string): { readonly inboxType: string; readonly inbox: string; readonly reader?: Holder } | undefined => {
    try {
      const c = fromJson(id) as { readonly inbox?: unknown; readonly inboxType?: unknown; readonly call?: unknown; readonly reader?: unknown }
      const reader = typeof c.reader === "object" && c.reader !== null && typeof (c.reader as Holder).id === "string" ? c.reader as Holder : undefined
      return typeof c.inbox === "string" && typeof c.inboxType === "string" && typeof c.call !== "string" ? { inboxType: c.inboxType, inbox: c.inbox, ...(reader !== undefined ? { reader } : {}) } : undefined
    } catch { return undefined }
  }
  /** Whether a call's reader has ended (the writer's watch, Invariant Q), by its metadata (a host call, no agent made):
   *  a router (ephemeral) once Golem has ended it (interrupted, failed, exited or idle, or deleted: its caller gone);
   *  a caller in a worker (durable) once Golem has no such agent, or has failed it, or it has exited (one interrupted or
   *  suspended may resume). A failed read saying it is gone is ended; any other is not, a permanent one logged once
   *  for this watch (`watch`; `told`, kept with it, whether it has, `endedBy`). */
  const readerEnded = (reader: Holder, watch: string, told: boolean): Effect.Effect<{ readonly ended: boolean; readonly told: boolean }> => endedBy(`${watch}'s reader ${reader.id}`, Agents.getAgentMetadata(fromJson(reader.id) as never), (meta: any) =>
    reader.durable ? meta === undefined || ["failed", "exited"].includes(meta.status) : routerEnded(meta), told, forkLogged) as unknown as Effect.Effect<{ readonly ended: boolean; readonly told: boolean }>
  /** The writer's look at its reader's lease (`lease`, awaited, `owned`: the writer is a holder of the inbox, and lets
   *  it go only after); `undefined` if it could not be read. */
  type Lease = { readonly closed: boolean; readonly fenced: boolean; readonly ended: boolean; readonly keptUntil: number | null; readonly stale?: boolean }
  // (`writer`: read by the call's writer, an actor's agent, whose read is its sign of life (`lease`), decision 776; a
  // worker's is known by its name; a claim agent's, after its worker is gone, is none)
  // (`leaseOf`: the read given its holder's text, `read`, on a client a loop made once for its run, ticket 146;
  // `leaseRead`: on a client made for this read)
  const leaseOf = (inboxType: string, inbox: string, read: (holder: string) => Effect.Effect<unknown, unknown, any>): Effect.Effect<Lease | undefined> => Effect.flatMap(selfHolder, (h) =>
    owned(agentIdText(inboxType, inbox), read(JSON.stringify(h)))).pipe(
    Effect.catchCause((cause) => Effect.as(Effect.logWarning(`shem-golem: the lease of ${inbox} could not be read: ${Cause.pretty(cause).split("\n")[0]}`), undefined))) as Effect.Effect<Lease | undefined>
  const leaseRead = (inboxType: string, inbox: string, writer = false): Effect.Effect<Lease | undefined> =>
    leaseOf(inboxType, inbox, (holder) => Effect.scoped(Effect.flatMap(inboxAt(inboxType, inbox), (c: any) => c.lease({ holder, ...(writer ? { writer: true } : {}) }))))
  /**
   * A writer's watch on a call's reader once it has written the call's end (Invariant Q, the coordinator's ruling,
   * 2026-12-16, point 1), in a worker's run: every `ROUTER_SWEEP`, the reader's agent and its lease, until the reader
   * has closed the inbox (then `letGo`), or is gone (its agent ended, or its fenced call kept `END_KEPT` past its time:
   * then `letGo` with `gone`). An actor's agent watches so from its own timers (`~watch`).
   */
  const releaseWhenRead = (inboxType: string, inbox: string, reader: Holder, gone: boolean): Effect.Effect<void> => Effect.scoped(Effect.gen(function* () {
    // (it decides only when the inbox may be deleted or its slot freed: with `deleteHelpers` off, at once for an inbox
    // of its own; a slot of a pool inbox is always released, decision 591)
    // (within this invocation: whether this watch has told a lasting failure to read its reader, `endedBy`)
    let told = false
    // (its client of the inbox made once for the watch, at its first lease read: made for each look, as the beat's
    // was, ticket 146)
    let leaseClient: any = undefined
    for (let gap = ROUTER_SWEEP; !gone; gap = nextGap(gap, IN_RUN_CAP)) {
      const seen: { readonly ended: boolean; readonly told: boolean } = yield* readerEnded(reader, `the release watch of ${inbox}`, told)
      told = seen.told
      if (seen.ended) { gone = true; break }
      leaseClient ??= yield* inboxAt(inboxType, inbox)
      const l = yield* leaseOf(inboxType, inbox, (holder) => leaseClient.lease({ holder }))
      // (a slot freed under this call already, decision 591: nothing to let go)
      if (l?.stale === true) return
      if (l?.closed === true) break
      // (a fenced call's time up lets go only a router's inbox: a durable reader may resume, `watchReaders`)
      if (l !== undefined && !reader.durable && l.keptUntil !== null && Date.now() >= l.keptUntil) { gone = true; break }
      // (backed off, src/watch-pace.ts)
      yield* Effect.sleep(gap)
    }
    yield* letGoInbox(inboxType, inbox, gone)
  })) as Effect.Effect<void>
  /** Delete these agents (Golem agent ids) once their last invocation has returned (`delay` from now: by default
   *  `REAP_DELAY`, longer on each retry). Since Invariant Q's step 2f its only use is a router's own agent, at its
   *  request's end (`routed`'s finalizer), left for the coordinator's ruling on routers; every other helper deletes
   *  itself (`selfDelete`). */
  // (traced, says so, naming them)
  const reap = (names: ReadonlyArray<string>, attempt = 0, delay = REAP_DELAY * (attempt + 1)): Effect.Effect<void> => options.cleanup === undefined ? Effect.void
    : Effect.andThen(traced() && attempt === 0 ? Effect.log(`shem-golem: asks for the deletion of ${names.join(", ")}`) : Effect.void, Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.reap.schedule(Date.now() + delay, { names, attempt }))).pipe(
      Effect.catchCause((cause) => Effect.logError(`could not schedule the deletion of ${names.join(", ")}: ${Cause.pretty(cause)}`)))) as Effect.Effect<void>
  /**
   * Makes actors' agents, and passes them no environment. Golem gives an agent made by a call (one to an agent that
   * does not exist yet) the variables its caller may read, ahead of its own component's, and it keeps them: one that
   * another component's router made read that component's settings, and one that its own component's made kept the
   * values of the revision it was made on. This one's card lets it read no variable (`cards`), so what it makes gets
   * nothing from it: its environment is its own component's, at its current revision, as an agent an HTTP request
   * or `golem agent new` makes is, and as an actor's is on every other provider (README, Permission cards). Each
   * caller has an actor's agent made through it, by its component's sender, before its first wire to it (`ensureMade`,
   * `Sender`'s `create`): triggered, never awaited, and it deletes nothing.
   */
  const Creator: any = helperAgent("creator", {
    name: helper.creator,
    description: "Makes a Shem actor's agent, passing it no environment",
    mode: "ephemeral",
    id: {},
    methods: {
      create: method({ input: B.creator.create, success: Schema.Void, description: "Makes the agent of this actor (its type, and its agent's key) if it does not exist" }),
      makeInbox: method({ input: B.creator.makeInbox, success: Schema.Void, description: "Makes a call's inbox (its agent type, and its handle) if it does not exist" })
    }
  }).implement(steady({
    init: () => Effect.void,
    methods: () => ({
      // (it deletes nothing, itself included: an ephemeral agent's instance ends with its invocation, and a scheduled
      // deletion of an agent an awaited call may still be retried into is G38's, G32's at worst; nothing awaits it,
      // `Sender`'s `create`, scripts/creator-gate.mjs)
      create: ({ actor, key }: { actor: string; key: string }) =>
        startedStepped("actor", actor, Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key }), (target: any) => target.touch({})))).pipe(Effect.asVoid, Effect.orDie),
      // (an awaited `read` into a call's inbox, a deletable agent (Invariant Q): asked only by a writer before it has
      // sent the call's end, so before its last word, which the inbox's deletion waits for; the read is the new agent's
      // first invocation, so it runs before anything the writer sends after it; never after the end, `inboxMade`)
      makeInbox: ({ type, handle }: { type: string; handle: string }) =>
        startedStepped("actor", type, Effect.scoped(Effect.flatMap(inboxAt(type, handle), (inbox: any) => inbox.read({ from: 0 })))).pipe(Effect.asVoid, Effect.orDie)
    })
  } as never))
  /** The actors' agents this agent knows to exist (made through `Creator`, or seen): by Golem agent id, the
   *  `MADE_KNOWN` it used last (a Map in the order of use: a hit moves its entry to the end, an entry past the bound
   *  leaves from the front). One forgotten costs only a look, or the creator's `touch` of an agent already there,
   *  which does nothing. Turn-scoped (ticket 32, fix 1, `TURN`): emptied at each invocation's start, so the look or
   *  the creator is asked at an agent's first use in each invocation, the same on a replay from a snapshot. */
  const made = turnScoped(TURN, "made", new Map<string, true>())
  const isMade = (name: string) => { if (!made.delete(name)) return false; made.set(name, true); return true }
  const remember = (name: string) => {
    made.delete(name)
    made.set(name, true)
    if (made.size > MADE_KNOWN) made.delete(made.keys().next().value!)
  }
  /**
   * Another component's inbox, which this agent (an actor answering a call, or a worker) pushes to: made first, if this
   * agent does not know it is there, by `Creator`, so that no push of this agent's makes it (Golem would give it this
   * agent's variables, as for an actor's agent above), even one that comes after it was deleted. An inbox is known
   * from the creator's making it until this agent sends its call's end (`inboxDone`): a push after that, a late
   * element, is lost (Invariant Q: the inbox is never made again). Its own component's inbox needs none (the same variables). `made`: the reply-to
   * says its reader made it before it sent the call (`claimInbox`), so it is there for every push until the call's
   * end, and none asks the creator; after the end (`ended`, bounded as `made` is), a push asks it as any other. So
   * a call costs no creator unless its reader did not make its inbox: 307 ms at the median for a function's call to
   * another component's actor, against 296 ms with no creator at all and 404 ms with one for every call's first push
   * (40 calls each, a loaded machine, 2026-12-15; a durable creator, one of a pool, 317 ms). A push between the
   * inbox's deletion and the end is left (README, Each agent's environment is its own component's).
   * (`ended`, a fact about this agent's history, not a cache (ticket 32, fix 1): an actor's agent keeps it in its state,
   * `inboxesEnded` through `memo.ended`, so that a replay from a snapshot sees it; any other agent, a function's worker,
   * whose one invocation is its run, or a router, ephemeral, in a turn-scoped Map, its life's whole)
   */
  const ended = turnScoped(TURN, "ended", new Map<string, true>())
  const endedOf = (name: string, memo?: TargetMemo): Effect.Effect<boolean> =>
    memo?.ended !== undefined ? Effect.map(memo.ended.read, (names) => names.includes(name)) : Effect.sync(() => ended.has(name))
  const inboxMade = (type: string, handle: string, readerMade = false, memo?: TargetMemo): Effect.Effect<void, unknown> => Effect.suspend(() => {
    // (a pool inbox needs none: its router polls it before it sends, so it is there before any push, and it is never
    // deleted, INBOX_POOL; nor a submitted invocation's record, kept before it is sent and never deleted, `submitted`)
    // (nor a slot of a pool inbox, decision 591: its reader claimed it before it sent the call, and it is never deleted;
    // a push after the call's end is refused there by its generation, never delivered)
    if (type === helper.inbox || handle.startsWith(`${POOL}-`) || handle.startsWith("rc-") || slotOf(handle) !== undefined) return Effect.void
    const name = agentIdText(type, handle)
    // (a push after this agent sent the call's end, a late element: lost, never a new creation, Invariant Q: the inbox
    // may be deleted, or being deleted, once its holders have said their last word, and made again it would be left)
    return Effect.flatMap(endedOf(name, memo), (gone): Effect.Effect<void, unknown> => {
      if (gone) return Effect.fail(new Error(`a push to ${name} after its call's end: lost`))
      if (isMade(name)) return Effect.void
      if (readerMade) return Effect.sync(() => remember(name))
      missed(TURN, "made")
      return Effect.andThen(throughSender("actor", type, `inbox/${name}`, (c) => c.makeInbox({ type, handle, bound: createBoundForTest ?? 0 }), DURABLE), Effect.sync(() => remember(name)))
    })
  }) as Effect.Effect<void, unknown>
  /** For tests, traced only: a router request's `x-shem-test-create-bound`, the sender's bound on its creations for it
   *  (`Sender`'s `create`), set below `CREATE_VISIBLE`'s measured median by creator-bound-below-p50. */
  let createBoundForTest: number | undefined
  /** An agent made through this component's sender for it (`Sender`'s `create`, `makeInbox`), awaited, `startedBy` by
   *  `by`: the sender triggers the creator and looks for the agent, so nothing awaits the creator. Not there within the
   *  sender's bound: `NotStarted`, for the call it was made for (not sent). */
  const throughSender = (kind: "actor", name: string, slotOf: string, ask: (sender: any) => Effect.Effect<string, unknown, any>, by: StartBy): Effect.Effect<void, unknown> =>
    Effect.flatMap(startedBy(kind, name, Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(slotOf) }), ask)) as Effect.Effect<string, unknown>, by),
      (answer) => answer === "" ? Effect.void : answer.startsWith(NOT_VISIBLE) ? Effect.fail(new NotStarted({ kind, name })) : Effect.fail(new Error(answer)))
  const inboxDone = (type: string, handle: string, memo?: TargetMemo): Effect.Effect<void> => Effect.suspend(() => {
    if (type === helper.inbox) return Effect.void
    const name = agentIdText(type, handle)
    made.delete(name)
    if (memo?.ended !== undefined) {
      const kept = memo.ended
      return Effect.flatMap(kept.read, (names) => kept.write([...names.filter((n) => n !== name), name].slice(-ENDED_KEPT)))
    }
    ended.set(name, true)
    if (ended.size > MADE_KNOWN) ended.delete(ended.keys().next().value!)
    return Effect.void
  })
  /**
   * A call's inbox, claimed by its reader before it sends the call (decision 591): a free slot of one of this component's
   * pool inboxes, asked in turn from the one the call's handle hashes to (`poolInboxOf`). Each claim is an awaited call
   * bounded by `claimStarted`, as the inbox's first read was (a pool inbox's first invocation starts it), `who` the call's
   * actor or function. A claim answers the slot already held for the handle, so one Golem makes again claims nothing
   * more. Every slot held: asked again, backing off from 50 ms to `WATCH_PACE`, until `by` or `FIRST_START`; then the
   * call ends `Unavailable` `Exhausted` (`ran: false`: nothing of it was sent), never an agent of its own. Traced,
   * `stall` (traced) waits twice `FIRST_START` before its claim, inside its bound (in 5 s sleeps: Golem traps an
   * ephemeral agent's one sleep past 60 s, "Ephemeral sleep too long", t1), as a first invocation Golem does not
   * answer (router-first-call-stall). Not by holding the pool inbox, as a call's own inbox was held before decision
   * 591: a pool inbox is shared, and its hold stalled the other calls in it, a late run's refusing fence among them
   * (c3). The name it answers is the call's inbox wherever a reply-to names one.
   */
  /** A pool claim's `NotStarted` (its claim agent cut by the call's bound) as `claimStep` rules it (decision 666): the
   *  call's `Exhausted` (`full`) once every claim agent of the pool was heard holding every slot; else the `NotStarted`. */
  const cutExhausted = <A, E, R>(heardAll: boolean, gap: number, lastRound: number, until: number, full: () => ShemProvider.Unavailable, e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.catch(e, (err) => err instanceof NotStarted && claimStep({ now: Date.now(), gap, lastRound, until, heardAll, cut: true }) === "exhausted" ? Effect.die(full()) : Effect.fail(err)) as Effect.Effect<A, E, R>
  // (`input`: a function call's input slot (F2), claimed under `in:<handle>` beside its reply inbox's slot)
  const claimInbox = (handle: string, who: { readonly kind: "actor" | "function"; readonly name: string }, by: StartBy, stall = false, input = false): Effect.Effect<string, unknown> => Effect.gen(function* () {
    const holder = JSON.stringify(yield* selfHolder), reader = process.env.GOLEM_AGENT_ID ?? ""
    const until = by === DURABLE ? Date.now() + FIRST_START : by
    // (Exhausted only once every pool inbox was heard holding every slot, `claimStep`, decision 666)
    let heardAll = false, lastRound = 0
    for (let gap = 50; ; gap = Math.min(gap * 2, WATCH_PACE)) {
      const roundStart = Date.now()
      for (let k = 0; k < pool.inboxes; k++) {
        const agent = poolInboxOf(handle, pool.inboxes, k)
        const got = (yield* cutExhausted(heardAll, gap, lastRound, until, () => exhausted(who, "inbox", pool.inboxes * pool.slots), refusalsTyped(claimStarted(who.kind, who.name, Effect.scoped(Effect.flatMap(inboxOf(helper.inbox).client.get({ handle: agent }), (c: any) =>
          Effect.andThen(traced() && stall && k === 0 ? Effect.repeat(Effect.sleep(5_000), { times: Math.ceil(2 * FIRST_START / 5_000) - 1 }) : Effect.void, c.claim({ handle, reader, holder, ...(input ? { input } : {}) })))), by, until), who))) as { readonly inc?: string; readonly i?: number; readonly gen?: number }
        if (got.inc !== undefined && got.i !== undefined && got.gen !== undefined) return slotName(agent, got.inc, got.i, got.gen, handle)
      }
      heardAll = true
      lastRound = Date.now() - roundStart
      if (claimStep({ now: Date.now(), gap, lastRound, until, heardAll, cut: false }) === "exhausted") return yield* Effect.die(exhausted(who, "inbox", pool.inboxes * pool.slots))
      yield* Effect.sleep(gap)
    }
  }) as Effect.Effect<string, unknown>
  /**
   * A function call's worker (decision 598): a free slot of one of this component's worker claim agents, asked in turn
   * from the one the call's handle hashes to, as `claimInbox` asks its pool inboxes, each claim an awaited call bounded
   * by `claimStarted`. Every slot held: asked again, backing off, until `by` or `FIRST_START`; then the call ends `Unavailable`
   * `Exhausted` (`resource: "worker"`, `ran: false`). `replyTo`: where the claim agent ends the call by name if its
   * worker never begins it, or is deleted under it. Answers the worker's id and the run's address.
   */
  const claimWorker = (handle: string, who: { readonly kind: "actor" | "function"; readonly name: string }, replyTo: Address, by: StartBy): Effect.Effect<{ readonly worker: string; readonly at: WorkerAt }, unknown> => Effect.gen(function* () {
    const until = by === DURABLE ? Date.now() + FIRST_START : by
    const agents = Math.ceil(pool.workers / WORKER_SLOTS)
    // (Exhausted only once every claim agent was heard holding every slot, `claimStep`, decision 666)
    let heardAll = false, lastRound = 0
    for (let gap = 50; ; gap = Math.min(gap * 2, WATCH_PACE)) {
      const roundStart = Date.now()
      for (let k = 0; k < agents; k++) {
        const j = (parseInt(sha256(handle).slice(0, 8), 16) + k) % agents
        const agent = `${WORKER_POOL_NAME}-${j}`
        const got = (yield* cutExhausted(heardAll, gap, lastRound, until, () => exhausted(who, "worker", pool.workers), refusalsTyped(claimStarted(who.kind, who.name, Effect.scoped(Effect.flatMap(inboxOf(helper.inbox).client.get({ handle: agent }), (c: any) =>
          c.wClaim({ handle, name: who.name, kind: who.kind, replyTo: toJson(replyTo) }))), by, until), who))) as { readonly inc?: string; readonly i?: number; readonly gen?: number; readonly winc?: string; readonly r?: number; readonly last?: boolean }
        if (got.inc !== undefined && got.i !== undefined && got.gen !== undefined && got.winc !== undefined)
          return { worker: workerIdOf(j, got.i, got.r ?? 0), at: { agent, inc: got.inc, i: got.i, gen: got.gen, winc: got.winc, ...(got.last === true ? { last: true } : {}) } }
      }
      heardAll = true
      lastRound = Date.now() - roundStart
      if (claimStep({ now: Date.now(), gap, lastRound, until, heardAll, cut: false }) === "exhausted") return yield* Effect.die(exhausted(who, "worker", pool.workers))
      yield* Effect.sleep(gap)
    }
  }) as Effect.Effect<{ readonly worker: string; readonly at: WorkerAt }, unknown>
  /** A starter's word that the run it claimed a worker slot for was not sent, or not confirmed (`wUnsent`): freed unless
   *  begun; a run that comes later is refused, its generation past (decision 598). */
  const workerUnsent = (handle: string, at: WorkerAt): Effect.Effect<void> => Effect.scoped(Effect.flatMap(inboxOf(helper.inbox).client.get({ handle: at.agent }), (c: any) =>
    c.wUnsent.trigger({ inc: at.inc, i: at.i, gen: at.gen, handle }))).pipe(Effect.catchCause((cause) => Effect.logError(`shem-golem: the claim of a worker for ${handle} could not be let go: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  /**
   * A first invocation of an agent, the one that starts it, ended if Golem has not answered it within its bound, failing
   * `NotStarted` for the call it was made for (decision 706, by its caller's form: a durable agent's `FIRST_START` in one
   * wait, `startedDurable`; an ephemeral agent's by its deadline, `startedWithin`, never longer than `ROUTER_WAIT` at
   * once, or, a call it may ask again, in such waits until `FIRST_START` in all, `startedStepped`)
   * (`kind` and `name`: that call's actor, or function). These are the calls a caller waits on before its call is
   * sent: its inbox's first read (`claimInbox`), the creator's making of an actor's agent or of an inbox (and the
   * creator's own call), and a router's function call's run on its new worker (`runFenced`). Each is an awaited call,
   * whose dispatch Golem runs aside, so ending the wait ends it (and Golem aborts the dispatch); a trigger is not
   * bounded: its host call holds the caller until Golem has dispatched it. Golem 1.6.4 once held two such calls, to one
   * new inbox, before the agent started, and never answered either (README, Behaviour worth knowing); nothing else
   * ends that wait: Golem does not end a router waiting in an awaited call, an actor's turn holds its agent (its
   * interrupt is a wire queued behind the turn), and a worker's lasts while its caller polls. Racing an awaited call
   * against a timeout traps no agent on 1.6.4, a router included (first-call-race-1.6.4, run-timeout.sh, 2026-12-15).
   * Whether the call ran is its caller's to say (`notStarted`): only where nothing of it was sent, or its run was
   * fenced (`fence`), did it not; where it may have, its caller hears `Unconfirmed` (decision 596).
   */
  const notStartedBy = (kind: "actor" | "function", name: string, ms: number) => <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E | NotStarted, R> =>
    Effect.timeoutOrElse(e, { duration: Math.max(0, ms), orElse: () => Effect.fail(new NotStarted({ kind, name })) })
  /** Two forms by where they wait (decision 706). `startedWithin`, an ephemeral agent's: by its deadline `by`, required,
   *  and never longer than `ROUTER_WAIT` at once (Golem traps an ephemeral agent's one wait of `EPHEMERAL_WAIT`, G27).
   *  `startedDurable`, a durable agent's: `FIRST_START` in one wait (no ephemeral limit). Ephemeral code never calls
   *  `startedDurable` nor passes `DURABLE` (scripts-check.mjs's first-start rule). */
  const startedWithin = <A, E, R>(kind: "actor" | "function", name: string, e: Effect.Effect<A, E, R>, by: number): Effect.Effect<A, E | NotStarted, R> => Effect.suspend(() =>
    notStartedBy(kind, name, Math.min(by, Date.now() + ROUTER_WAIT) - Date.now())(e))
  const startedDurable = <A, E, R>(kind: "actor" | "function", name: string, e: Effect.Effect<A, E, R>): Effect.Effect<A, E | NotStarted, R> => Effect.suspend(() =>
    notStartedBy(kind, name, FIRST_START)(e))
  /** An ephemeral agent's first invocation that may be asked again (its method idempotent: a `touch`, a `read` from 0, a
   *  claim, which answers the slot it already holds): asked in waits of at most `ROUTER_WAIT`, again until `FIRST_START`
   *  in all (or `by`, if sooner), then `NotStarted` (decision 706). */
  const startedStepped = <A, E, R>(kind: "actor" | "function", name: string, ask: Effect.Effect<A, E, R>, by?: number): Effect.Effect<A, E | NotStarted, R> => Effect.suspend(() => {
    const until = Math.min(by ?? Infinity, Date.now() + FIRST_START)
    const once: Effect.Effect<A, E | NotStarted, R> = Effect.suspend(() => notStartedBy(kind, name, Math.min(until, Date.now() + ROUTER_WAIT) - Date.now())(ask))
    return Effect.catchIf(once, (x): x is NotStarted => x instanceof NotStarted && Date.now() < until, () => startedStepped(kind, name, ask, until)) as Effect.Effect<A, E | NotStarted, R>
  })
  /** A shared path's first start, by its caller's form: `DURABLE` (a durable agent's, `startedDurable`) or a deadline
   *  (an ephemeral agent's, `startedWithin`). Required, so a new caller cannot forget it. */
  const startedBy = <A, E, R>(kind: "actor" | "function", name: string, e: Effect.Effect<A, E, R>, by: StartBy): Effect.Effect<A, E | NotStarted, R> =>
    by === DURABLE ? startedDurable(kind, name, e) : startedWithin(kind, name, e, by)
  /** A pool claim's start (`claimInbox`, `claimWorker`): a durable caller's in one wait; an ephemeral caller's in steps
   *  until the claim loop's `until`, its total (a claim answers the slot already held for its handle, so it may be asked
   *  again; decision 706). */
  const claimStarted = <A, E, R>(kind: "actor" | "function", name: string, e: Effect.Effect<A, E, R>, by: StartBy, until: number): Effect.Effect<A, E | NotStarted, R> =>
    by === DURABLE ? startedDurable(kind, name, e) : startedStepped(kind, name, e, until)
  /** A `NotStarted` as the call's caller hears it (decision 596): `NotStarted`, `ran: false`, where nothing of it was
   *  sent, or its run was fenced; else (`unknown`: what Golem did not confirm, so the call may have begun)
   *  `Unconfirmed`, `ran: true`. The router answers it as any end (`answerEnd`): 503 the first, 500 the second. */
  const notStarted = (e: NotStarted, unknown?: string) => new ShemProvider.Unavailable(unknown === undefined
    ? notStartedFields(e.kind, e.name, "Golem did not start an agent the call needs in time")
    : unconfirmedFields(e.kind, e.name, unknown))
  const notStartedOf = (cause: Cause.Cause<unknown>): NotStarted | undefined => {
    const e = Cause.findErrorOption(cause)
    return Option.isSome(e) && e.value instanceof NotStarted ? e.value : undefined
  }
  /** For tests, traced only: the run had `x-shem-test-stall-first` on its router's request (a worker's: one run per
   *  worker agent at a time, so its client calls read it), and each of its calls' inboxes is held (`hold`, twice `FIRST_START`) by a trigger sent before
   *  the first read, which starts it: the read waits behind the hold, a first invocation Golem does not answer, until
   *  `claimStarted` ends it (router-first-call-stall). */
  let stallFirstForTest = false
  /** A client of a call's inbox, of whichever component, made first if need be (`inboxMade`). */
  const inboxClient = (type: string, handle: string, readerMade?: boolean, memo?: TargetMemo): Effect.Effect<any, unknown, any> => Effect.andThen(inboxMade(type, handle, readerMade === true, memo), inboxAt(type, handle))
  /** The component of each actor type this agent has looked an agent of up (`ensureMade`). Turn-scoped, as `made`. */
  const componentOf = turnScoped(TURN, "componentOf", new Map<string, ComponentIdOf>())
  /** The component of each agent type a sender has looked an agent of up (`isThere`). Turn-scoped, as `made`. */
  const componentOfType = turnScoped(TURN, "componentOfType", new Map<string, ComponentIdOf>())
  /** This agent's own metadata, read once in a turn where something asks for its component or its revision
   *  (`ensureMade`, `isThere`): turn-scoped, as `made`. Golem changes neither within an invocation. */
  const selfKept = turnScoped(TURN, "self", new Map<"self", { readonly agentId: { readonly componentId: ComponentIdOf }; readonly componentRevision: bigint }>())
  const selfMeta: Effect.Effect<{ readonly agentId: { readonly componentId: ComponentIdOf }; readonly componentRevision: bigint }> = Effect.suspend(() => {
    const kept = selfKept.get("self")
    if (kept !== undefined) return Effect.succeed(kept)
    missed(TURN, "self")
    return Effect.tap(Agents.getSelfMetadata as Effect.Effect<any>, (m) => Effect.sync(() => { selfKept.set("self", m) }))
  })
  /**
   * Before its first wire to an actor: has the actor's agent made, if it does not exist, by `Creator`, which passes it
   * no environment, never by this agent's own call (whose variables Golem would give it, above). `look`: this agent
   * may read other agents' metadata (a helper agent, which keeps Golem's default card; an actor's card grants no such
   * read), so an agent already there is not asked; else, or if the look fails, the creator is (it makes nothing if the
   * agent exists). While remembered (`made`), an agent is not asked again: an actor's agent is deleted only when it
   * holds no actor and its id was given to no one (`leave`), so none is sent a wire after. One forgotten is asked
   * again, which makes nothing: the creator's `create` of an agent that exists touches it, and `touch` does nothing
   * (router-own-environment's `creator-again`).
   */
  const ensureMade = (actor: string, key: string, look: boolean, by: StartBy): Effect.Effect<void, unknown> => Effect.suspend(() => {
    const name = agentIdText(agentName(actor), agentKey(actor, key))
    if (isMade(name)) return Effect.void
    missed(TURN, "made")
    // (a failed read is not absence, decision 585's ruling: `thereBy`, never the creator asked for an agent that may be
    // there)
    const there: Effect.Effect<boolean, Error> = !look ? Effect.succeed(false) : thereBy(name, Effect.gen(function* () {
      let componentId = componentOf.get(actor)
      if (componentId === undefined) {
        // (this agent's own component: from its metadata, read once a turn, `selfMeta`)
        if (hosted.has(actor)) componentId = (yield* selfMeta).agentId.componentId
        else {
          missed(TURN, "componentOf")
          const registered = yield* Reflection.getAgentType(agentName(actor))
          if (registered === undefined) return false
          componentId = registered.implementedBy as ComponentIdOf
        }
        componentOf.set(actor, componentId!)
      }
      return (yield* Agents.getAgentMetadata({ componentId, agentId: name } as never)) !== undefined
    }), by === DURABLE ? Date.now() + FIRST_START : by) as Effect.Effect<boolean, Error>
    return Effect.gen(function* () {
      if (!(yield* there)) yield* throughSender("actor", actor, `${actor}/${agentKey(actor, key)}`, (c) => c.create({ actor, key: agentKey(actor, key), bound: createBoundForTest ?? 0 }), by)
      remember(name)
    })
  }) as Effect.Effect<void, unknown>
  /** Whether Golem ended a router (interrupted, failed or done, or deleted), by its metadata. */
  const routerEnded = (meta: { readonly status: string } | undefined) => meta === undefined || ["interrupted", "failed", "exited", "idle"].includes(meta.status)

  /** A provider that offers nothing (each member a defect saying so, from `where`): the base of the two below. */
  const refusing = (where: string): ShemProvider.Provider => {
    const no = (what: string) => Effect.die(new Error(`${where} cannot ${what}`))
    return {
      platform: "golem",
      host: () => no("host actors (host them with shem-golem's host)"),
      register: () => no("register functions (every function in host's functions is offered)"),
      start: () => no("start or create actors"),
      client: () => (() => no("call actors")) as never,
      call: () => no("call functions") as never,
      registry: no("list what is offered"),
      resolve: () => no("resolve definitions"),
      submit: () => no("submit invocations"),
      attach: () => no("attach to invocations"),
      trigger: () => no("trigger actors")
    }
  }
  /** The functions this component serves, by name: those its `functions` Layer provides (at its top, not only inside
   *  another's Layer), and not implemented from another definition than its actors request (as its worker agents run
   *  them). From the Layer built aside, over a provider that only learns what is built and resolves anything. */
  const catalog: Effect.Effect<ReadonlyMap<string, FunctionService>> = Effect.scoped(Effect.gen(function* () {
    const built: Array<FunctionService> = []
    const lister: ShemProvider.Provider = { ...refusing("a function's Layer, built to list this component's functions,"), resolve: () => Effect.void, implemented: (f) => { built.push(f) } }
    // (a Layer that fails offers nothing, as a worker built from it runs nothing; the failure logged)
    const builtLayer = yield* Effect.exit(Layer.build(Layer.provide(functions, Layer.succeed(ShemProvider.ShemProvider, lister))))
    if (Exit.isFailure(builtLayer)) yield* Effect.logError(`the functions' Layer failed: ${Cause.pretty(builtLayer.cause)}`)
    const ctx = (Exit.isSuccess(builtLayer) ? builtLayer.value : Context.empty()) as Context.Context<never>
    const others = otherFunctions(options.actors as never, ctx)
    const out = new Map<string, FunctionService>()
    for (const f of built) {
      const name = f.definition.name
      const top = Option.getOrUndefined(Context.getOption(ctx, fnKey(name)))
      if (top !== undefined && !others.has(name)) out.set(name, top)
    }
    return out as ReadonlyMap<string, FunctionService>
  })) as never

  /** How an invocation ended, when it cannot say: interrupted. */
  const INTERRUPTED = { _tag: "Interrupt" } as const
  /**
   * An invocation reached from a function's worker agent, as Shem's clients drive one (`effectCall`, `channelCall`):
   * `open` sends it (with the caller's idempotency key) and gives its poll, its elements from an offset and its end
   * once in, as this component's JSON (`null`: there is no such invocation, which ends interrupted); `send` sends it an
   * element (in order, once it is open), `interrupt` interrupts it, `done` runs once its end is in. Elements and the end
   * are decoded through `schemas` (none: left as JSON, as a provider's `call` answers). Each runs on the worker's own
   * services (`run`, `runPromise`).
   */
  const port = (run: <A, E>(e: Effect.Effect<A, E, any>) => Fiber.Fiber<A, E>, runPromise: <A, E>(e: Effect.Effect<A, E, any>) => Promise<A>, o: {
    readonly schemas?: { readonly result: Schema.Top; readonly error: Schema.Top; readonly emits: Schema.Top; readonly receives: Schema.Top }
    /** Whose answers these are (an actor type's): an end or an element that does not decode ends the call `Unavailable`
     *  naming it, as on every provider (ticket 13). */
    readonly who?: string
    // (`keyed`: the key is the one its caller gave, decision 714)
    // (`heard`: what the callee says it has applied of this sender's (`s`) elements, ticket 111: the call's inbox
    // answers it with each poll or take, `applied`, for an actor's)
    readonly open: (key: string, keyed: boolean, heard: (applied: AppliedSeen | undefined) => void) => Effect.Effect<((from: number, as?: PollAs) => Effect.Effect<Polled, unknown, any>) | null, unknown, any>
    readonly send: (value: unknown) => Effect.Effect<void, unknown, any>
    /** The input bound (ticket 111, src/input-meter.ts): ask the callee how far it has applied this sender's (`s`)
     *  first `n` elements, after them: an actor's `~inwait`, answered through the inbox (`heard`); a function call's
     *  input slot, read until its run has taken them (`taken`). None: the port does not apply (core sends unbounded). */
    readonly inwait?: (n: number, s: string, taken: (n: number) => void) => Effect.Effect<void, unknown, any>
    readonly interrupt: Effect.Effect<void, never, any>
    /** After `interrupt`, before `done`: what the caller waits for (an owned function call's end, Invariant R). */
    readonly interrupted?: Effect.Effect<void, never, any>
    readonly done: Effect.Effect<void, never, any>
    /** A re-attachment's: its last word toward its record once a look of its own has found the record gone for it
     *  (`gone`), sent once, after that look, and nothing after it (`done` never runs then). */
    readonly gone?: Effect.Effect<void, never, any>
    /** A re-attachment's: the end its caller hears when `open` finds no record (else interruption). */
    readonly missing?: () => WireExit
  }): InvocationPort => {
    let opened: (ok: boolean) => void = () => {}
    const isOpen = new Promise<boolean>((resolve) => { opened = resolve })
    let sent: Promise<unknown> = Promise.resolve()
    let reader: Fiber.Fiber<void, never> | undefined
    let ended = false
    // (an element whose send failed: the call ends interrupted, its caller hearing it, and no later one is sent; the
    // actor is sent its interrupt after it, `sendWire`)
    let gaveUp: (() => void) | undefined, broken = false
    const logged = (what: string) => (e: unknown) => { Effect.runSync(Effect.logError(`${what}: ${String(e)}`)) }
    // (what its caller has read, `read`: the inbox is polled for more only once it has read all it was given, and told
    // meanwhile what it has read, `Waiting`, `reading`)
    const r = reading()
    // (the input bound: this sender's meter, named `s` toward its callee, and whom to tell of each element applied)
    const meter = inputMeter(), me = freshKey()
    let applied: (() => void) | undefined
    // (traced only: the wait log its first element names, `waitLogOf`)
    let firstSized = true, waitLog: string | undefined
    // (an ask, after every element sent before it, in order)
    const ask = () => {
      const n = meter.ask()
      if (n === undefined || o.inwait === undefined) return
      const inwait = o.inwait
      sent = sent.then(() => isOpen).then((ok) => ok && !broken && !ended ? runPromise(inwait(n, me, heardCount)) : undefined)
        .catch((e) => { logged("an ask for what was applied could not be sent")(e) })
    }
    const heardCount = (n: number) => {
      const k = meter.heard(n)
      for (let i = 0; i < k; i++) applied?.()
      ask()
    }
    const heard = (a: AppliedSeen | undefined) => { const n = a?.find((x) => x.s === me)?.n; if (n !== undefined) heardCount(n) }
    return {
      read: () => r.took(),
      ...(o.inwait !== undefined ? {
        applies: true as const,
        // (measured as it is sent, encoded: what its callee holds; the element in hand, which an ask is due for if it
        // does not fit)
        size: (v: unknown) => {
          let n = 0
          try { n = JSON.stringify(o.schemas ? encodeJson(o.schemas.receives, v) : v)?.length ?? 0 } catch { n = 0 }
          if (firstSized) { firstSized = false; waitLog = waitLogOf(v) }
          meter.measured(n)
          ask()
          // (the element in hand does not fit: its caller waits for room (core's `forms.ts`), on the ask just made)
          if (waitLog !== undefined && !meter.room()) run(recordWait(waitLog))
          return n
        }
      } : {}),
      start: (events, key, keyed) => {
        applied = events.applied
        const end = (exit: WireExit) => {
          if (ended) return
          ended = true
          let mapped: WireExit = exit
          if (o.schemas) { try { mapped = mapExit(exit, o.schemas, decodeJson) } catch (e) { logged("an end that does not decode")(e); mapped = o.who === undefined ? INTERRUPTED : unavailableExit("actor", o.who, { _tag: "EndUndecodable", detail: String(e) }, true) } }
          events.end(mapped)
        }
        gaveUp = () => { if (reader) run(Fiber.interrupt(reader)); end(INTERRUPTED) }
        reader = run(Effect.gen(function* () {
          const poll = yield* o.open(key ?? freshKey(), keyed === true && key !== undefined, heard)
          opened(poll !== null)
          if (poll === null) {
            if (o.missing === undefined) return end(INTERRUPTED)
            // (no record: its typed error, which no method's Schema decodes)
            if (!ended) { ended = true; events.end(o.missing()) }
            return
          }
          events.found?.()
          // (a re-attachment's record gone for it, `gone`: past its deadline, its reader's lease lapsed (a reader stalled
          // longer than `CALLER_LEASE`), or no record there; its caller hears what a new attach hears, at once. Its last
          // word follows, once (`o.gone`, its `leave`): no look comes after it, as this fiber ends here, and `interrupt`
          // and `done` run nothing once `ended`. The record, which holds it until then, closes there (Invariant Q))
          const lost = Effect.suspend(() => {
            if (ended) return Effect.void
            ended = true
            events.end(o.missing ? o.missing() : INTERRUPTED)
            return Effect.uninterruptible(o.gone ?? Effect.void)
          })
          // polled every 25 ms while elements come, backing off to `POLL_MAX` when none do
          let from = 0, wait = 25
          while (!ended) {
            while (!r.caughtUp()) {
              yield* r.wait
              if (r.caughtUp()) break
              const touched = yield* poll(from, { touch: true, read: r.read() })
              if (touched.gone === true) return yield* lost
              r.asked(touched.waits)
            }
            const got = yield* poll(from, { read: r.read() })
            if (got.gone === true) return yield* lost
            r.asked(got.waits)
            r.gave(got.elements)
            for (const e of got.elements) {
              let v: unknown = fromJson(e)
              if (o.schemas) { try { v = decodeJson(o.schemas.emits, v) } catch (err) { logged("an element that does not decode")(err); return end(o.who === undefined ? INTERRUPTED : unavailableExit("actor", o.who, { _tag: "ElementUndecodable", from: "callee", detail: String(err) }, true)) } }
              if (!ended) events.element(v)
            }
            from += got.elements.length
            if (got.end !== null) { end((fromJson(got.end) as Extract<Wire, { t: "end" }>).exit ?? INTERRUPTED); break }
            wait = got.elements.length > 0 ? 25 : Math.min(POLL_MAX, wait * 2)
            yield* Effect.sleep(wait)
          }
          yield* o.done
        }).pipe(Effect.catchCause((cause) => Effect.sync(() => { logged("an invocation could not be followed")(Cause.pretty(cause)); opened(false); end(INTERRUPTED) }))))
      },
      send: (v) => {
        let value: unknown
        try { value = o.schemas ? encodeJson(o.schemas.receives, v) : v } catch (e) { return logged("an element that does not encode")(e) }
        sent = sent.then(() => isOpen).then((ok) => ok && !broken ? runPromise(o.send(value)) : undefined)
          .catch((e) => { broken = true; logged("an element could not be sent")(e); gaveUp?.() })
        if (o.inwait !== undefined) { meter.sent(); ask() }
      },
      // (sent after what was sent before; its follower stops, and what it held is deleted)
      interrupt: () => {
        sent = sent.then(() => isOpen).then((ok) => ok && !ended ? runPromise(Effect.andThen(Effect.andThen(Effect.andThen(reader ? Fiber.interrupt(reader) : Effect.void, o.interrupt), o.interrupted ?? Effect.void), o.done)) : undefined).catch(logged("an invocation could not be interrupted"))
      }
    }
  }

  /**
   * The provider a function implementation sees in its worker agent: the whole client API, through Golem (ticket 17),
   * as an outside caller's waiter reaches actors. A call or a function call is sent with a Golem promise this worker
   * creates as its reply-to, which the actor or the called function's worker completes at the end; its elements are
   * read from its inbox as they come, and what the caller sends goes as wires (to an actor) or to the call's input agent
   * (a function's), as interruption does. A creation is an `init` to a new `create:` key; a created id is checked with
   * its agent (`exists`); a submission's record is an inbox kept, as the router keeps one, and a re-attachment reads it.
   * Definitions resolve against what this component hosts, lists in `remote`, or serves (its functions). A function's
   * `triggerAt` (ticket 14) is kept by a worker of its own (`keepTimed`: armed, its run scheduled by Golem at the
   * time), which runs the call then, through the implementation its caller saw (by its place among those the worker
   * built, `built`: each worker builds the same Layer), with its key, unless it was cancelled first; the worker is kept,
   * as memory and SQLite keep the call in their store. `top`: the worker's built Layer, once built (for the registry).
   */
  /** The Golem promises a worker's invocation awaits (`awaitOwn`), each until its await returns. G52 (Golem 1.6.4): an
   *  invocation does not finish while a promise await it started is pending, even once its code has returned. So each
   *  `run` ends by completing, itself, every one still awaited (`releaseOwn`), with its marker (`ownReleased`), and its
   *  awaiter
   *  stops: `awaitOwn` interrupts its own fiber on that answer. A completion that finds the promise already completed
   *  (by its writer, meanwhile) is that, not a failure. scripts/await-watch.mjs (a run waiting for room) and leases.mjs's
   *  LS-6 (a call fenced) check it, mutant `own-promises-kept`; scripts-check.mjs that src awaits a Golem promise only
   *  through `awaitOwn` (mutant `await-raw`). TODO (ticket 97): drop the completion once Golem ends such an invocation
   *  itself.
   *
   *  No await is ever dropped by an interrupt (decision 692, the replay hang, the bug package's G69): an await whose
   *  fiber was interrupted while its host call was open had its completion delivered later, live, to a dropped awaiter,
   *  and how soon a replay dropped it depended on scheduling, so a later replay from the worker's creation could stop
   *  for good where the oplog has that delivery (run c: Start 2344, the run's cancel await, interrupted at its end).
   *  So the host await is uninterruptible, and whoever would stop its awaiter completes its promise instead
   *  (`releaseOne`, `releaseOwn`). An uninterruptible await that nothing completes would be a hang of its own; none is
   *  left so, because:
   *  1. each await is registered in `own` before its host call is asked for (`awaitOwn`); the host call itself starts
   *     later: an async import's future is queued and first polled by wasm-rquickjs's spawner (decision 713), so a
   *     release may complete the promise before the await's `get_promise_result` starts, and the await then answers the
   *     marker at once (lawful: scripts/await-dropped.mjs's judge allows it);
   *  2. once a promise's release has begun (`releaseOne`, its key in `releasedKeys`) or every release has (`releaseOwn`,
   *     `closed`), no await of it registers: `awaitOwn` interrupts its fiber instead, the host never asked. The mark is
   *     set before the completion is attempted and never cleared, and `awaitOwn` reads it in the same synchronous step
   *     as it registers (decision 707). So an own await never blocks on a successful release. One registered before the
   *     mark, its host call queued or started, would block if its completion failed and the run went on; on Golem 1.6.5
   *     that cannot happen: a completion of an own promise either answers (completed, or completed already) or traps
   *     the invocation, which Golem retries from its oplog, never handing the failure to this code (decision 718,
   *     ticket 138; scripts/complete-trap.mjs pins it live; scripts/own-release-check.mjs models the other case);
   *  3. `releaseOwn` runs on every exit of the worker's `run`: it is the run's `Effect.ensuring`, so success, failure, a
   *     defect and interruption all pass through it, and the paths that stop the call's run early (a cancel, a fence, its
   *     reader gone, its starter gone, a failed read) do so by `stopRun`, which completes the run's room await, if any,
   *     before it interrupts the run, so the run's end, and `releaseOwn`, is reached (scripts-check.mjs's own-release
   *     rule, mutants `own-release-skipped`, `stop-unreleased`);
   *  4. the run's cancel await is ended by completing its promise and joining its fiber, never by interrupting it;
   *  5. `releaseOwn` completes every await still registered, then waits until each has returned, so the invocation
   *     never finishes with one open; an await whose completion failed (said) is not waited on (that branch is
   *     unreachable on Golem 1.6.5, point 2, and kept for a Golem that would answer such a failure).
   *  The order of an await's completion and its delivery is then fixed by the code: scripts/await-dropped.mjs checks
   *  that no other host call of the run comes between them (`ownAnsweredAwaits`'s `between`). */
  type OwnAwait = { readonly promise: unknown; readonly done?: Deferred.Deferred<void> }
  type OwnPromises = { readonly pending: Map<string, OwnAwait>; readonly releasedKeys: Set<string>; closed: boolean }
  const ownPromises = (): OwnPromises => ({ pending: new Map(), releasedKeys: new Set(), closed: false })
  /** The value this worker completes one of its own promises with when it releases its await (`completeOwn`): it names
   *  the promise by its `PromiseId`'s oplog index, so the record says which await each completion answered
   *  (scripts/call-judges.mjs's `ownAnsweredAwaits` pairs them by it; an own promise is always this worker's, made by
   *  its `Agents.Promises.create`, so the index alone names it). The one constructor, and `isOwnReleased` the one test:
   *  scripts-check.mjs's own-marker rule refuses the marker's text anywhere else. */
  const ownReleased = (promise: unknown): Uint8Array =>
    bytes(JSON.stringify({ released: true, promise: String((promise as { readonly oplogIdx: bigint }).oplogIdx) }))
  /** Whether an await's answer is an own release (`ownReleased`), not its writer's value. */
  const isOwnReleased = (b: Uint8Array): boolean => {
    let o: unknown
    try { o = JSON.parse(text(b)) } catch { return false }
    return typeof o === "object" && o !== null && (o as { released?: unknown }).released === true && typeof (o as { promise?: unknown }).promise === "string"
  }
  const awaitOwn = (own: OwnPromises, promise: unknown): Effect.Effect<Uint8Array, unknown> => Effect.suspend(() => {
    const k = toJson(promise)
    if (own.closed || own.releasedKeys.has(k)) return Effect.interrupt
    const done = Deferred.makeUnsafe<void>()
    own.pending.set(k, { promise, done })
    return Effect.uninterruptible(Agents.Promises.await(promise as never)).pipe(
      Effect.ensuring(Effect.suspend(() => { if (own.pending.get(k)?.done === done) own.pending.delete(k); return Deferred.succeed(done, undefined) })),
      Effect.flatMap((b: Uint8Array) => isOwnReleased(b) ? Effect.interrupt : Effect.succeed(b))) as Effect.Effect<Uint8Array, unknown>
  })
  /** A promise of the worker's own held in `own` before anything awaits it (the run's cancel, told to its starter
   *  first), so that `releaseOwn` completes it even if nothing ever does. */
  const holdOwn = (own: OwnPromises, promise: unknown): void => { const k = toJson(promise); if (!own.pending.has(k)) own.pending.set(k, { promise }) }
  /** `promise` completed with its marker (`ownReleased`): whether it is completed now (by this, or by its writer before). */
  const completeOwn = (promise: unknown): Effect.Effect<boolean, never, any> => Effect.flatMap(Effect.exit(Agents.Promises.complete(promise as never, ownReleased(promise))), (e) =>
    Exit.isSuccess(e) || (e.cause.reasons.some((r: any) => r.error?._tag === "PromiseAlreadyCompletedError")) ? Effect.succeed(true)
      : Effect.as(Effect.logWarning(`shem-golem: a promise this worker awaited could not be completed (G52): ${Cause.pretty(e.cause)}`), false))
  /** One of `own`'s promises completed, and its await, if one is open, returned. */
  // (marked released first, whatever the completion's outcome: guard 2)
  const releaseOne = (own: OwnPromises, promise: unknown): Effect.Effect<void, never, any> => Effect.suspend(() => {
    own.releasedKeys.add(toJson(promise))
    const a = own.pending.get(toJson(promise))
    if (a === undefined) return Effect.void
    if (a.done === undefined) own.pending.delete(toJson(promise))
    return Effect.flatMap(completeOwn(a.promise), (ok) => ok && a.done !== undefined ? Deferred.await(a.done) : Effect.void)
  })
  const releaseOwn = (own: OwnPromises): Effect.Effect<void, never, any> => Effect.suspend(() => {
    own.closed = true
    const left = [...own.pending.values()]
    for (const a of left) if (a.done === undefined) own.pending.delete(toJson(a.promise))
    return Effect.forEach(left, (a) => Effect.flatMap(completeOwn(a.promise), (ok) => ok && a.done !== undefined ? Deferred.await(a.done) : Effect.void), { discard: true })
  })
  /** The function calls a worker owns that it has not released yet (Invariant R): its `run` ends only once there are
   *  none, so that no release is cut off by the end of its invocation (a release waits for its calls under way). */
  type Owning = { readonly open: Set<string>; idle?: Deferred.Deferred<void> }
  const owning = (): Owning => ({ open: new Set() })
  const ownsNoMore = (o: Owning, handle: string): Effect.Effect<void> => Effect.suspend(() => {
    o.open.delete(handle)
    if (o.open.size > 0 || o.idle === undefined) return Effect.void
    const idle = o.idle
    o.idle = undefined
    return Effect.asVoid(Deferred.succeed(idle, undefined))
  })
  const releasedAll = (o: Owning): Effect.Effect<void> => Effect.suspend(() => o.open.size === 0 ? Effect.void : Deferred.await(o.idle ??= Deferred.makeUnsafe<void>()))
  const workerProvider = (built: Array<FunctionService>, services: Context.Context<never>, top: { ctx?: Context.Context<never> }, owns: Owning, own: OwnPromises): ShemProvider.Provider => {
    const run = Effect.runForkWith(services) as <A, E>(e: Effect.Effect<A, E, any>) => Fiber.Fiber<A, E>
    const runPromise = Effect.runPromiseWith(services) as <A, E>(e: Effect.Effect<A, E, any>) => Promise<A>
    // (each of the provider's operations a user calls: a refusal it meets dies `Unavailable`, decision 584)
    const at = (e: Effect.Effect<unknown, unknown, any>, who?: Who) => refusalsTyped(Effect.provideContext(e, services), who ?? whoOfAgent) as Effect.Effect<any>
    const flows = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never" || m.schemas.receives.ast._tag !== "Never"
    /** An argument as the wire carries it (encoded), or nothing for one that takes none. */
    const encoded = (schema: Schema.Top, argument: unknown) => takesNothingOf(schema) || (argument === undefined && mayBeLeftOut(schema)) ? encodeJson(schema, undefined) : encodeJson(schema, argument)
    /** The functions resolved here (their definitions say whether they stream). */
    const resolved = new Map<string, Definition<Signature>>()
    let served: ReadonlyMap<string, FunctionService> | undefined
    /** A call (to an actor, or a function's worker) answered to a promise this worker makes, its elements in the inbox
     *  `handle`: `send` sends it, given the reply-to; the poll reads the inbox while the end has not come. */
    // (`reads`: the port polls only once its caller has read all it had, `from` what it has read, so what the caller holds
    // is bounded, `Waiting`; a poll that makes room for what its producer waits for wakes it)
    // (each take renews the caller's lease, `WATCH_PACE`, `watch` naming the invocation for the inbox's watch; a call
    // that does not stream touches every `CALLER_RENEW` until its end)
    // (`onEnd`: given the wait for the call's end, once it is sent)
    // (`named`: given the call's inbox once claimed, a slot of a pool inbox, decision 591, for the call's `done`)
    const awaited = (handle: string, streams: boolean, watch: { readonly actor: string; readonly key: string }, send: (replyTo: Address) => Effect.Effect<void, unknown>, onEnd?: (end: Effect.Effect<string>) => void, named?: (inbox: string) => void, heard?: (applied: AppliedSeen | undefined) => void) => Effect.gen(function* () {
      // (Invariant R, reader ownership: this caller makes the call's inbox and marks itself its reader, `open`, before
      // it sends the call, then reads it by calls of its own, each `owned`; the inbox is deleted only once this caller
      // has closed it (`close`, a direct trigger, its last word, Invariant Q), or once its writer's watch finds Golem has no such agent or has failed it. So no take of its own is under way, or made again
      // when Golem replays it, after the inbox is gone, which would fail it for good (G21). Gone (`gone`): the call is
      // over for it, interrupted: fenced while it ran (its lease lapsed while it was stopped), or closed, or the inbox
      // deleted by hand and made again by this take, which answers so; at most one take after, `CALLER_RENEW` or the
      // next poll. A take that failed took nothing, as far as it knows, and the next takes from where it is)
      const callee: Who = watch.actor !== "" ? { kind: "actor", name: watch.actor, key: watch.key } : { kind: "function", name: watch.key }
      // (this worker, the inbox's reader and a holder of it, Invariant Q, named in each call; and in the reply-to, so
      // that the call's writer watches it)
      const reader = yield* selfHolder
      const holder = JSON.stringify(reader)
      // (its inbox, a slot of a pool inbox claimed before the call is sent (decision 591), each claim bounded by
      // `FIRST_START`, decision 499, as a router's is; every slot held for its bound ends the call `Exhausted`, nothing
      // sent. Traced, `x-shem-test-stall-first` holds the first pool inbox asked, router-first-call-stall)
      const name = yield* claimInbox(handle, watch.actor !== "" ? { kind: "actor", name: watch.actor } : { kind: "function", name: watch.key }, DURABLE, traced() && stallFirstForTest && watch.actor !== "")
      named?.(name)
      const inboxId = agentIdText(helper.inbox, name)
      const inboxCall = <A>(f: (c: any) => Effect.Effect<A, unknown, any>) => owned(inboxId, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, name), f)))
      const promise = yield* Agents.Promises.create
      // (`made`: this reader made the inbox, `open`, before the call is sent, so no push makes it, nor asks the creator,
      // decision 500)
      // (a send that failed: the slot closed as unsent, decision 591, then the failure, as before)
      yield* Effect.onError(send({ kind: "client", id: toJson({ promise, inbox: name, inboxType: helper.inbox, reads: true, reader, made: true }) }), () => closeInbox(name, undefined, true))
      const ended = yield* Deferred.make<string>()
      // (an end that cannot be awaited (the promise's host call failed) ends the call interrupted, said, `forkFailed`:
      // never a caller waiting for an end that cannot come)
      yield* Effect.forkDetach(Effect.flatMap(awaitOwn(own, promise), (b) => Deferred.succeed(ended, text(b))).pipe(
        Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause)
          : Effect.andThen(forkFailed(`the end of call ${handle} could not be awaited, so the call ends interrupted`, cause), Deferred.succeed(ended, toJson({ t: "end", handle, exit: INTERRUPTED, toCaller: true }))))))
      if (onEnd !== undefined) onEnd(Deferred.await(ended))
      // (`ended`: the inbox has the call's end and has given every element before it (it holds an end that came before
      // some of them, `Order`, decision 462); `fenced`: the call was fenced as running, its caller's lease lapsed, the
      // end its caller hears, interrupted, as a router's poll does; nothing completes the promise then, LS-6)
      type Took = { readonly elements: ReadonlyArray<string>; readonly room?: typeof Room.Type; readonly waits?: boolean; readonly more?: boolean; readonly ended?: boolean; readonly fenced?: string; readonly gone?: boolean; readonly applied?: AppliedSeen }
      // (`tookOf`: what a take answered, `asked`, on a client made for it (`take`) or the touch loop's, made once for
      // it, ticket 146)
      const tookOf = (asked: Effect.Effect<unknown, unknown, any>): Effect.Effect<Took | null | undefined, never, any> =>
        Effect.match(refusalsTyped(asked, callee), {
          onFailure: () => undefined,
          // (what the actor has applied of its sender's elements, told to the port, the input bound: ticket 111)
          onSuccess: (r) => { heard?.((r as Took).applied); return (r as Took).gone === true ? null : r as Took }
        })
      const take = (args: { readonly from: number; readonly read: number; readonly readChars: number; readonly touch: boolean }): Effect.Effect<Took | null | undefined, never, any> =>
        tookOf(inboxCall((c) => c.take({ ...args, ...watch, holder })))
      const gone: Polled = { elements: [], end: toJson({ t: "end", handle, exit: INTERRUPTED, toCaller: true }), waits: false }
      // (the end, by the promise, given once the inbox has given every element it counts, and looked at before the inbox
      // is: the end goes to the inbox before the promise is completed, so a take after the promise sees it; a call that
      // does not stream has no elements, so its end is awaited, or the fence's)
      // (its touches, every `CALLER_RENEW` while the call goes on, on one client of the inbox made once for the loop, in
      // its scope: made for each touch, as the beat's was, it wrote a client's making every second, ticket 146)
      const touching = Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, name), (c: any) => Effect.gen(function* () {
        while (true) {
          const r = yield* tookOf(owned(inboxId, c.take({ from: 0, read: 0, readChars: 0, touch: true, ...watch, holder })))
          if (r === null) return gone
          if (r !== undefined && r.fenced !== undefined) return { elements: [], end: r.fenced, waits: false } as Polled
          yield* Effect.sleep(CALLER_RENEW)
        }
      }))) as Effect.Effect<Polled, never, any>
      return (from: number, as: PollAs = {}): Effect.Effect<Polled, unknown, any> => streams ? Effect.gen(function* () {
        const done = yield* Deferred.isDone(ended)
        const read = as.read ?? { n: 0, chars: 0 }
        const got = yield* take({ from, read: read.n, readChars: read.chars, touch: as.touch === true })
        if (got === null) return as.touch === true ? { elements: [], end: null, waits: false } : gone
        if (got === undefined) return { elements: [], end: null, waits: false }
        if (got.room !== undefined) yield* wakeProducer(handle, got.room)
        return { elements: got.elements, end: as.touch !== true && got.ended ? (done ? yield* Deferred.await(ended) : got.fenced ?? null) : null, waits: got.waits === true }
      }) : Effect.raceFirst(Effect.map(Deferred.await(ended), (end) => ({ elements: [] as ReadonlyArray<string>, end, waits: false })), touching)
    })
    const p: ShemProvider.Provider = {
      ...refusing("a function running in a Golem worker agent"),
      start: (actor, how) => at(Effect.gen(function* () {
        const d = known.get(actor)
        if (d === undefined) return yield* Effect.die(new Error(`no actor type ${actor} is hosted by this component or listed in host's remote`))
        if ("create" in how) {
          const ctor = (how.definition ?? d).constructorSchema as Schema.Top
          const key = `create:${freshKey()}`
          yield* Effect.orDie(sendWire(actor, key, { t: "init", argument: takesNothingOf(ctor) ? undefined : encodeJson(ctor, how.create) }, DURABLE))
          return { actor, key } as ActorId<string>
        }
        const key = respelled(d, how.id.key)
        if (!(yield* exists(actor, key))) return yield* Effect.die(new Error(`no actor ${actor}/${key}`))
        return { actor, key } as ActorId<string>
      })),
      client: (d, id) => ((message: { readonly _tag: string; readonly argument: unknown }) => {
        const m = methodOf(d, message._tag)
        const key = respelled(d, id.key)
        const handle = `wk-${freshKey()}`, since = Date.now()
        // (the call's inbox, once claimed: a slot of a pool inbox, decision 591; a call never opened claimed none)
        let inbox: string | undefined
        const ip = port(run, runPromise, {
          schemas: m.schemas, who: id.actor,
          open: (k, keyed, heard) => Effect.suspend(() => {
            const argument = encoded(m.schemas.argument, message.argument)
            return awaited(handle, m.schemas.emits.ast._tag !== "Never", { actor: id.actor, key }, (replyTo) => sendWire(id.actor, key, { t: "invoke", handle, method: message._tag, argument, key: k, replyTo, ...(keyed === true ? { scope: "" } : {}) }, DURABLE), undefined, (n) => { inbox = n }, heard)
          }),
          send: (value) => sendWire(id.actor, key, { t: "element", handle, value, toCaller: false }, DURABLE),
          // (after its elements, by the same sender, so the actor applies it after them: `answerInwait`)
          ...(m.schemas.receives.ast._tag !== "Never" ? { inwait: (n: number, s: string) => deliverTo(undefined, id.actor, key, inwaitWire(handle, s, n), DURABLE, true) } : {}),
          interrupt: interrupt(id.actor, key, handle, DURABLE),
          done: Effect.suspend(() => inbox === undefined ? Effect.void : closeInbox(inbox, { actor: id.actor, key, since }))
        })
        return flows(m) ? channelCall(ip) : effectCall(ip)
      }) as never,
      // a function this component serves, resolved: called in a new worker agent, JSON in and out
      call: (name, argument) => {
        const f = resolved.get(name)
        if (f === undefined) return Effect.die(new Error(`a function running in a Golem worker agent cannot call ${name}: resolve it first (ShemProvider.remote({ functions: [...] }))`)) as never
        const handle = `wf-${freshKey()}`
        // (a call of a function that receives has an input slot (decision 591, F2), for what this caller sends it,
        // claimed before its run is sent and named in it, which this caller releases at the end; one of a function that
        // does not has none, A.4: its cancel goes through its inbox)
        const inbound = f.schemas.receives.ast._tag !== "Never"
        // (this worker holds the call's worker and input slot, Invariant Q: the run carries it as its holder, and it
        // releases the input slot once the call's end is in, after every send of its to it still under way, from any
        // fiber, has ended, `releaseInput`. A call it interrupts answers it the interrupted end too, which it waits for,
        // its input slot held until then, however long: the call may still be in an uninterruptible part, so the slot is
        // never released on the assumption that it ended, and a wait past each mid-call bound is said (ticket 425;
        // before, past `FIRST_START` it released the slot all the same, the callee perhaps still running). A call that could not be opened releases it as unsent: freed at once, and a run Golem
        // queued all the same is refused there, its slot stale)
        let end: Effect.Effect<string> | undefined
        // (the call's inbox and input slot, once claimed: slots of pool inboxes, decision 591)
        let inbox: string | undefined, input: string | undefined
        const ip = port(run, runPromise, {
          interrupted: Effect.suspend(() => {
            if (end === undefined) return Effect.void
            // (the end waited for, its input slot held until it is in, reported at each mid-call bound: ticket 425)
            const since = Date.now()
            // (in 5 s sleeps, as `stall`'s: Golem traps an ephemeral agent's one sleep past 60 s)
            let bounds = 0
            const said = Effect.forever(Effect.andThen(Effect.sleep(Duration.millis(5_000)), Effect.suspend(() => {
              if (Date.now() - since < (bounds + 1) * MID_CALL_BOUND) return Effect.void
              bounds++
              return Effect.logWarning(runUnendedWords(name, handle, Date.now() - since, "its input slot"))
            })))
            return Effect.asVoid(Effect.raceFirst(Effect.andThen(traced() ? Effect.log(`shem-golem: waits for the end of its interrupted call ${handle}`) : Effect.void, end), said))
          }),
          // (a call that could not be opened released at once: its `done` never runs)
          open: (k) => Effect.andThen(Effect.sync(() => { owns.open.add(handle) }),
            Effect.onError(Effect.andThen(
              inbound ? Effect.map(claimInbox(`in:${handle}`, { kind: "function", name }, DURABLE, false, true), (n) => { input = n }) : Effect.void,
              Effect.suspend(() => awaited(handle, f.schemas.emits.ast._tag !== "Never", { actor: "", key: name }, (replyTo) => sendCall(name, handle, argument, k, replyTo, true, DURABLE, input), (e) => { end = e }, (n) => { inbox = n }))),
              () => Effect.ensuring(Effect.suspend(() => input !== undefined ? releaseInput(input, true) : Effect.void), ownsNoMore(owns, handle)))),
          // (core sends only to a call of a function that receives, which has its input slot once opened)
          send: (value) => Effect.suspend(() => sendToCall(input!, value, true)),
          // (its input slot read, aside, until its run has taken the `n` sent before: what the worker says, `inTaken`)
          ...(inbound ? { inwait: (n: number, _s: string, taken: (n: number) => void) => Effect.sync(() => { run(takenBy(input!, n, taken)) }) } : {}),
          // (through the call's inbox, its slot once claimed; a call not opened has none and nothing to interrupt)
          interrupt: Effect.suspend(() => inbox === undefined ? Effect.void : interrupt("", name, inbox, DURABLE, true)),
          done: Effect.andThen(Effect.suspend(() => inbox === undefined ? Effect.void : closeInbox(inbox)),
            Effect.ensuring(Effect.suspend(() => input !== undefined ? releaseInput(input) : Effect.void), ownsNoMore(owns, handle))) as Effect.Effect<void>
        })
        return (flows(f) ? channelCall(ip) : effectCall(ip)) as never
      },
      registry: Effect.suspend(() => {
        const ctx = top.ctx ?? Context.empty()
        const fns = built.flatMap((f) => Option.toArray(Context.getOption(ctx as Context.Context<never>, fnKey(f.definition.name))))
        return Effect.succeed(makeRegistry(p, [...new Map(fns.map((f) => [f.definition.name, f])).values()], [...known.values()]))
      }),
      // what this component hosts or lists in remote (an actor type), or serves (a function), from the same definition
      resolve: (r) => at(Effect.gen(function* () {
        const name = r.definition.name
        if (r.kind === "function") served ??= yield* catalog
        const found = r.kind === "actor" ? known.get(name) : served!.get(name)?.definition
        if (found === undefined) return yield* Effect.fail(new ShemProvider.Unavailable({ kind: r.kind, name, reason: r.kind === "actor" ? { _tag: "NotHosted", detail: "not hosted by this component or listed in host's remote" } : { _tag: "NotRegistered", detail: "not among this component's functions" }, ran: false }))
        if (fingerprint(found as never) !== fingerprint(r.definition as never)) return yield* Effect.fail(new ShemProvider.Unavailable({ kind: r.kind, name, reason: { _tag: "DefinitionDiffers" }, ran: false }))
        if (r.kind === "function") resolved.set(name, r.definition)
      })) as never,
      submit: (d, id, message, key, asked, keyed) => at(Effect.suspend(() => {
        const m = methodOf(d, message._tag)
        return Effect.orDie(submitted(id.actor, respelled(d, id.key), message._tag, encoded(m.schemas.argument, message.argument), key ?? freshKey(), DURABLE, asked, keyed === true && key !== undefined))
      }), { kind: "actor", name: id.actor, key: id.key, method: message._tag }),
      // a submitted invocation's record (its inbox, kept), read from: its elements, then its end; a handle never submitted,
      // or another method's, or a record deleted past its retention, fails with ReceiptNotFound (ticket 32)
      attach: (d, method, handle, id) => {
        const m = methodOf(d, method)
        let record: typeof Kept.Type | undefined
        // (this caller, the record's reader (Invariant Q, step 2d): its first look goes through the record's actor's
        // agent, which admits it to the record as a holder (`firstLook`): a first call of its own to a record deleted
        // past its deadline would make the agent again (G21). Its later looks are its own calls, `owned`; then it
        // leaves, its release, after which the record may delete itself)
        const recordId = agentIdText(helper.inbox, handle)
        const look = (from: number): Effect.Effect<Look, unknown> => refusalsTyped(Effect.flatMap(selfHolder, (h) =>
          owned(recordId, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (c: any) => c.attach({ from, holder: JSON.stringify(h) }))))), { kind: "actor", name: d.name, key: id?.key, method }) as Effect.Effect<Look, unknown>
        // (its release, its last word toward the record: triggered, never awaited (G38), and nothing after it; a replay
        // of this caller finds the trigger stored and sends it no more. A failed trigger is logged and counted)
        const leave = Effect.andThen(settled(recordId), Effect.flatMap(selfHolder, (h) => owned(recordId, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (c: any) => c.leave.trigger({ holder: JSON.stringify(h) })))))).pipe(
          Effect.catchCause((cause) => closingFailed(recordId, "leave", cause))) as Effect.Effect<void>
        const ip = port(run, runPromise, {
          schemas: m.schemas, who: d.name,
          open: (_k, _keyed, heard) => Effect.gen(function* () {
            // (a receipt names its actor; one that does not is no record of this caller's to find)
            if (id === undefined) return null
            const first = yield* firstLook(d.name, respelled(d, id.key), handle, method, 0)
            if (first.kept === null || first.kept.actor !== d.name || first.kept.method !== method) return null
            record = first.kept
            // (a later look that finds no record: the record was deleted under this reader, `gone`)
            // (each look says what the actor has applied of this reader's elements, the input bound, ticket 111)
            return (from: number, as?: PollAs) => Effect.map(look(as?.touch === true ? Number.MAX_SAFE_INTEGER : from), (l): Polled => { heard(l.applied); return l.kept === null ? { elements: [], end: null, gone: true } : l })
          }),
          send: (value) => sendWire(record!.actor, record!.key, { t: "element", handle, value, toCaller: false }, DURABLE),
          ...(m.schemas.receives.ast._tag !== "Never" ? { inwait: (n: number, s: string) => deliverTo(undefined, record!.actor, record!.key, inwaitWire(handle, s, n), DURABLE, true) } : {}),
          interrupt: Effect.suspend(() => interrupt(record!.actor, record!.key, handle, DURABLE)),
          done: leave,
          // (told the record is gone for it (its lease lapsed past the deadline): its `leave` all the same, its last
          // word, sent once after that look, as `done` is after the end; the record holds it until then)
          gone: leave,
          missing: () => receiptNotFound(id ?? { actor: d.name, key: "" } as ActorId<string>, method, handle)
        })
        return flows(m) ? channelCall(ip) : effectCall(ip)
      },
      // fire and forget: an invocation answered to no one, now or at its time (a Golem scheduled invocation)
      // (`keyed`: the key is the one its caller gave: the trigger, or the timer when it fires, is one call with that
      // key's calls, its reply-to a sink its actor keeps it by, `sinkReplyTo`, ticket 141)
      trigger: (d, id, message, when, key, keyed) => at(Effect.suspend(() => {
        const m = methodOf(d, message._tag)
        // (at a time: kept by the target's agent with a timer id, answered as the reference's, so a cancel reaches it,
        // decision 504; drawn by `freshKey`, which a replay draws again the same)
        const timer = when === undefined ? undefined : timerIdOf()
        return Effect.as(Effect.orDie(sendWire(id.actor, respelled(d, id.key), { t: "invoke", handle: `wt-${freshKey()}`, method: message._tag, argument: encoded(m.schemas.argument, message.argument), key: key ?? freshKey(), replyTo: keyed === true && key !== undefined ? sinkReplyTo() : { kind: "void" }, ...(keyed === true && key !== undefined ? { scope: "" } : {}) }, DURABLE, when?.getTime(), undefined, timer)), timer)
      }), { kind: "actor", name: id.actor, key: id.key, method: message._tag }),
      // (a timed call's cancel, from an agent, as the router's route asks it, decision 504: its actor's agent, or a
      // function's keeper; an actor this component does not know is no timer of its)
      cancelTimer: (target, timer) => at(Effect.suspend(() => {
        if (!("fn" in target) && !known.has(target.actor)) return Effect.succeed(TIMER_NOT_PENDING)
        let t: TimerTarget = target
        if (!("fn" in target)) { try { t = { ...target, key: keyOf(target.actor, target.key) } } catch { return Effect.succeed(TIMER_NOT_PENDING) } }
        return Effect.map(Effect.orDie(cancelKept(t, timer)), (c) => c ? TIMER_CANCELLED : TIMER_NOT_PENDING)
      }), "fn" in target ? { kind: "function", name: target.fn } : { kind: "actor", name: target.actor, key: target.key, method: target.method }),
      implemented: (f) => { built.push(f) },
      // (kept by its own worker, armed, its run scheduled at `at`, `keepTimed`: this worker its keeper; the timer's id
      // answered, so `Invocation.cancelTimer` reaches it)
      triggerFunction: (f, argument, at, key) => Effect.gen(function* () {
        const index = built.indexOf(f)
        return yield* keepTimed({ t: "call", name: f.definition.name, argument, key, replyTo: { kind: "void" }, implementation: index }, at.getTime(), yield* selfHolder)
      }).pipe(Effect.orDie, (e) => refusalsTyped(e, { kind: "function", name: f.definition.name })) as Effect.Effect<string>
    }
    return p
  }

  /** A function call, run in its own agent; the answer is triggered back. */
  /** A timed function call's worker, as it keeps the call (decision 504's function half, ticket 32): armed with its
   *  time and wire (`arm`), then cancelled (`cancelTimed`) or fired (its scheduled `run`). */
  type TimedState = { readonly pending?: Readonly<Record<string, { readonly at: number; readonly wire: string; readonly kept: number }>>; readonly winc?: string; readonly last?: { readonly inc: string; readonly gen: number } }
  /** `TimedState`, as a worker's snapshot keeps it: a timer agent's pending calls (`pending`, by handle, decision 599:
   *  each removed when it fires or is cancelled, so its size is the pending count); a pooled worker's incarnation (`winc`, drawn at its first run) and
   *  the last run it accepted (`last`: its claim agent's incarnation and the slot's generation, decision 598). */
  const TimedStateSchema = Schema.Struct({ pending: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ at: Schema.Number, wire: Schema.String, kept: Schema.Number }))),
    winc: Schema.optional(Schema.String), last: Schema.optional(Schema.Struct({ inc: Schema.String, gen: Schema.Number })) })
  /**
   * A function call's worker, one of its component's pool (decision 598), or a timer agent (decision 599). A timed call
   * (a router's `Trigger-At`, a function's `triggerAt` in a worker) is kept in its timer agent, `timers-<i>` by its
   * timer's hash (`timerAgentOf`): `arm` (awaited, so the call is recorded before the 202), then the agent's `run`
   * scheduled by Golem at the call's time (its lateness the scheduler's, decision 509). That run removes the entry,
   * then claims a worker and runs the call there (`fired`), as any call. Its cancel is `cancelTimed`, an awaited call:
   * `true` while it is pending, removing it, so the run finds none; `false` once the run removed it. Golem cannot cancel
   * a scheduled invocation later (G55), so the entry is the cancel. A timer agent is never deleted (its run skips
   * `selfDelete`), so the scheduled `run`, which Golem may deliver twice, and an awaited cancel meet no deletion
   * (Invariant Q, rules 4 and 10; G32, G38).
   */
  const ShemFunction: any = helperAgent("fn", {
    name: helper.fn,
    description: "Runs one Shem function call",
    mode: "durable",
    id: { handle: Schema.String },
    // (decision 670: a timer agent's kept call coming due is new work, put off while a deploy's gate is shut)
    config: ShemDeployConfig,
    // (a pooled worker is never deleted, decision 591: a snapshot every `WORKER_SNAPSHOT_EVERY` invocation bounds its
    // replay to its current run's, decision 698)
    snapshotting: Snapshot.define({ schema: TimedStateSchema, policy: Snapshot.policy.everyN(WORKER_SNAPSHOT_EVERY) }),
    methods: {
      run: method({ input: B.fn.run, success: Schema.Void }),
      arm: method({ input: B.fn.arm, success: Schema.Void, description: "A timer agent keeps a timed call (its time and wire, JSON, under the wire's handle) before its run is scheduled: once (a second arm changes nothing)" }),
      cancelTimed: method({ input: B.fn.cancelTimed, success: Schema.Boolean, description: "Drops the timed call kept here under `handle` if it is pending and is a call of function `name`: whether it did" }),
      timedLook: method({ input: B.fn.timedLook, success: Schema.String, description: "The timed calls pending here (each one's time, wire and when it was kept, by handle), as JSON, for shem calls; reads only" })
    }
  }).implement(steady({
    init: () => Effect.andThen(atStart, Ref.make<TimedState>({})),
    methods: (timedState: Ref.Ref<TimedState>) => ({
      // (decision 669: a timer agent's `run` of another protocol refused (scheduled on the old code), each kept call
      // now due scheduled again, by this protocol: its run is once, `run`'s check of the pending entry)
      [ON_REFUSED]: (method: string) => method !== "run" ? Effect.void : Effect.gen(function* () {
        const due = Object.values((yield* Ref.get(timedState)).pending ?? {}).filter((e) => e.at <= Date.now())
        // (its own handle, from its Golem agent id, `ShemFunction("timers-<i>")`)
        const id = process.env.GOLEM_AGENT_ID ?? ""
        if (due.length > 0) yield* rearmTimed(JSON.parse(id.slice(id.indexOf("(") + 1, -1)) as string, due.map((e) => e.wire))
      }),
      // (a timer agent's, decision 599: a timed call kept under its handle until it fires or is cancelled)
      arm: ({ at, wire }: { at: number; wire: string }) => Ref.update(timedState, (x) => {
        const handle = (fromJson(wire) as { readonly handle: string }).handle
        return x.pending?.[handle] !== undefined ? x : { ...x, pending: { ...x.pending, [handle]: { at, wire, kept: Date.now() } } }
      }),
      cancelTimed: ({ name, handle }: { name: string; handle: string }) => Effect.gen(function* () {
        const x = yield* Ref.get(timedState)
        const e = x.pending?.[handle]
        if (e === undefined || (fromJson(e.wire) as { readonly name?: string }).name !== name) return false
        const { [handle]: _, ...rest } = x.pending!
        yield* Ref.set(timedState, { ...x, pending: rest })
        return true
      }),
      timedLook: () => Effect.map(Ref.get(timedState), (x) => JSON.stringify(x.pending ?? {})),
      // (`own`: the Golem promises this invocation awaits, completed at its end, whatever its end, G52, `awaitOwn`)
      run: ({ wire }: { wire: string }) => { const own = ownPromises(); return Effect.gen(function* () {
        // (`implementation`: a call a function's `triggerAt` kept, the place of the implementation its caller saw among
        // those its worker built)
        // (`triggered`: a call the router kept for a `Trigger-At` or `Prefer: respond-async` request, run by the
        // implementation this component serves, ticket 21)
        // (`holder`: the run's starter, which holds this worker and its input agent, Invariant Q: an actor's or a
        // worker's agent, durable, which sends the input agent its release once it has handled the call's end
        // (`releaseInput`) and hears the interrupted end of a call it interrupted; a router, ephemeral, which releases
        // nothing: it ends; or the keeper of a timed call (`timed`), which never calls the input agent. A wire of
        // an earlier revision has none: this worker and its input agent are then left, logged)
        const call = fromJson(wire) as Extract<Wire, { t: "call" }> & { readonly implementation?: number; readonly triggered?: boolean; readonly holder?: Holder; readonly sentBy?: Holder; readonly timed?: boolean; readonly fired?: boolean; readonly input?: string; readonly worker?: WorkerAt }
        // (a timed call's scheduled run: none if it was cancelled, or has begun before, Golem's scheduler being
        // at-least-once; marked fired first, so a cancel after this answers false)
        const timed = call.timed === true
        // (a timer agent's scheduled run, decision 599: its entry removed first, so a second delivery (Golem's scheduler
        // is at-least-once) or a cancel after it finds none; then the call claims a worker, as any call, and runs there,
        // `fired`. Every worker held for its bound: `Exhausted`, logged, as a timed call that fails is)
        if (timed) {
          const x = yield* Ref.get(timedState)
          if (x.pending?.[call.handle] === undefined) return
          // (decision 670: while a deploy's gate is shut, put off, its entry kept: its run scheduled again into this
          // timer agent for the gate's lease end, or `GATE_RECHECK` on, whichever is first, `rearmTimed`)
          const gate = yield* readGate
          if (gate.gated) {
            const id = process.env.GOLEM_AGENT_ID ?? ""
            yield* rearmTimed(JSON.parse(id.slice(id.indexOf("(") + 1, -1)) as string, [wire], Math.min(gate.until, Date.now() + GATE_RECHECK))
            return
          }
          const rest = { ...x.pending }
          delete rest[call.handle]
          yield* Ref.set(timedState, { ...x, pending: rest })
          const { timed: _t, ...due } = call
          const dispatched = yield* Effect.exit(Effect.flatMap(claimWorker(call.handle, { kind: "function", name: call.name }, call.replyTo, DURABLE), (wk) => Effect.scoped(Effect.gen(function* () {
            const worker = yield* ShemFunction.client.get({ handle: wk.worker })
            yield* worker.run.trigger({ wire: toJson({ ...due, fired: true, worker: wk.at }) })
          }))))
          if (dispatched._tag === "Failure") yield* Effect.logError(`shem-golem: the timed call ${call.handle} of ${call.name} did not run: ${exhaustedIn(dispatched.cause)?.message ?? Cause.pretty(dispatched.cause)}`)
          return
        }
        // (a pooled worker's run, decision 598: refused, named in ShemLog `worker-stale`, if addressed to another
        // incarnation of this worker (one deleted by hand and made again: its slot is told, `wSeen`, and ends the call by
        // name), or at a generation not past the last it accepted from that claim agent; else recorded, then asked of
        // its slot (`wBegin`), which refuses a run its starter has given up on (`wUnsent`) or that its watch ended. Its
        // slot is freed by its last word, `wDone`, whatever its end)
        const wk = call.worker
        const workerDone: Effect.Effect<void> = wk === undefined ? Effect.void : Effect.scoped(Effect.flatMap(inboxOf(helper.inbox).client.get({ handle: wk.agent }), (c: any) =>
          c.wDone.trigger({ inc: wk.inc, i: wk.i, gen: wk.gen, handle: call.handle }))).pipe(Effect.catchCause((cause) => Effect.logError(`shem-golem: the run of ${call.handle} could not free its worker slot: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
        if (wk !== undefined) {
          const x0 = yield* Ref.get(timedState)
          const winc = x0.winc ?? (yield* Ref.updateAndGet(timedState, (y) => ({ ...y, winc: freshKey() }))).winc!
          const why = wk.winc !== "" && wk.winc !== winc ? `incarnation ${wk.winc}, not this worker's ${winc}`
            : wk.winc === "" && x0.last !== undefined ? `incarnation: addressed to a worker not yet heard of, and this one, ${winc}, has run`
            : x0.last !== undefined && x0.last.inc === wk.inc && wk.gen <= x0.last.gen ? `generation ${wk.gen}, not past ${x0.last.gen}, the last it accepted`
            : undefined
          if (why !== undefined) {
            const text = `the run of ${call.handle} (${call.name}) to ${process.env.GOLEM_AGENT_ID ?? "this worker"}, slot ${wk.i} of ${wk.agent} at generation ${wk.gen}, ${why}: refused, not run`
            yield* Effect.logError(`shem-golem: worker-stale: ${text}`)
            yield* Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "worker-stale" }), (c: any) => c.record.trigger({ at: Date.now(), agent: process.env.GOLEM_AGENT_ID ?? "", text }))).pipe(Effect.ignore)
            if (why.startsWith("incarnation")) yield* Effect.scoped(Effect.flatMap(inboxOf(helper.inbox).client.get({ handle: wk.agent }), (c: any) => c.wSeen.trigger({ i: wk.i, winc }))).pipe(Effect.ignore)
            return
          }
          yield* Ref.update(timedState, (y) => ({ ...y, last: { inc: wk.inc, gen: wk.gen } }))
          const begun = yield* Effect.exit(startedDurable("function", call.name, Effect.scoped(Effect.flatMap(inboxOf(helper.inbox).client.get({ handle: wk.agent }), (c: any) =>
            c.wBegin({ inc: wk.inc, i: wk.i, gen: wk.gen, winc, handle: call.handle })))))
          if (begun._tag === "Failure") {
            // (its slot did not answer in time: nothing of it runs; freed, and its caller told, `NotStarted`)
            yield* Effect.logError(`shem-golem: the run of ${call.handle} (${call.name}) is not run: its worker slot, ${wk.i} of ${wk.agent}, did not answer its begin`)
            yield* workerDone
            yield* flush([{ to: call.replyTo, wire: { t: "end", handle: call.handle, exit: notStartedExit("function", call.name, `its worker slot, ${wk.i} of ${wk.agent}, did not answer its begin`), toCaller: true } as never }])
            return
          }
          if (!(begun.value as { readonly ok: boolean }).ok) return
        }
        const triggered = call.implementation !== undefined || call.triggered === true
        const starter = call.holder
        const api = options.cleanup?.()
        const self = process.env.GOLEM_AGENT_ID
        // (where its starter's calls toward it begin, read at its first call, this run, P2; a run its starter had its
        // component's sender send, `Sender`'s `run`, names that sender, `sentBy`: the one agent whose call toward this
        // worker is the run, so its last word, not the starter's, which makes no call to it, decision 499)
        const runHolder = call.sentBy ?? starter
        const starterHeld = runHolder === undefined || self === undefined ? undefined : heldBy(runHolder)
        // (a timed call's starter kept it and is gone, a router, or holds nothing of it: it never calls the input agent)
        // (`fired`: a timed call's run, decision 599: its starter, its keeper, holds nothing of it)
        const unheld = timed || call.fired === true
        const releases = starter !== undefined && starter.durable && !unheld
        const me = JSON.stringify(yield* selfHolder)
        // (its input slot (decision 591, F2), if its starter claimed one, a router or a caller in a worker; an actor's
        // call's is claimed by this worker below, the actor told it by `~cancelBy`)
        let inputAt: string | undefined = call.input
        // (a router's call, whose run the router fences if Golem does not answer it, `fence`: begun only if its inbox
        // says the router has not fenced it, asked before anything of the run, its Layer included; one fenced, or whose
        // inbox does not answer, runs nothing and answers nothing (its caller heard 503): it closes its input agent and
        // deletes itself after its starter's last word, as after a run, Invariant Q)
        // (`fence` is an awaited call into the router's call inbox, a deletable agent; it is there: the inbox is deleted
        // only at the later of its reader's `close` and its writer's `letGo`, and this worker, its writer, has sent none.
        // Refused, the worker lets it go by its watch on the router, its last word toward it, so the router's close, or its
        // end, then deletes it; an ask Golem did
        // not answer leaves its `Start` open, and the inbox is held, never deleted under it)
        const fenceAt = call.replyTo.kind === "client" ? (() => { try { const c = fromJson(call.replyTo.id) as { readonly fence?: unknown; readonly inbox?: unknown }; return c.fence === true && typeof c.inbox === "string" ? c.inbox : undefined } catch { return undefined } })() : undefined
        if (fenceAt !== undefined) {
          const begun = yield* Effect.exit(startedDurable("function", call.name, Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, fenceAt), (c: any) => c.fence({ as: "begin" })))))
          if (begun._tag === "Failure" || (begun.value as { readonly refused: boolean }).refused) {
            yield* Effect.logWarning(`a call of ${call.name} was not run: ${begun._tag === "Failure" ? "its inbox did not answer" : "its router gave up on it before it began"}`)
            yield* workerDone
            // (refused: let go by the writer's watch, `releaseWhenRead`, as after a run: once the router has closed the
            // inbox, or is gone, `letGo`'s `gone`. A bare `letGo` left the inbox for good when the router ended before
            // its close: nothing then said its reader was gone, `closing` (ticket 32's gap 5, router-first-call-stall))
            const reader = call.replyTo.kind !== "client" ? undefined : (() => { try { const r = (fromJson(call.replyTo.id) as { readonly reader?: Holder }).reader; return typeof r?.id === "string" ? r : undefined } catch { return undefined } })()
            if (begun._tag === "Success") yield* (reader !== undefined ? releaseWhenRead(helper.inbox, fenceAt, reader, false) : letGoReaderless(helper.inbox, fenceAt))
            if (starter === undefined || self === undefined || starterHeld === undefined) return
            // (its input slot, if its caller claimed one, a call of a function that receives (none else, A.4), closed:
            // this run never read it)
            if (inputAt !== undefined)
              yield* Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, inputAt), (c: any) => c.inClose.trigger({ holder: me, starter: unheld ? "" : JSON.stringify(starter) })))
            if (api !== undefined && !timed && (wk === undefined || wk.last === true)) yield* selfDelete(api, self)
            return
          }
        }
        // each call is its own durable worker agent, so its Layer is built per call, over the worker's provider (which
        // keeps a `triggerAt` its implementation makes, and learns each implementation built)
        const built: Array<FunctionService> = []
        const top: { ctx?: Context.Context<never> } = {}
        const services = yield* Effect.context<never>()
        // (a Layer that fails, a definition it resolves not offered here, say, runs nothing: the call is answered, ended
        // interrupted, the failure logged)
        const owns = owning()
        const builtLayer = yield* Effect.exit(Layer.build(Layer.provide(functions, Layer.succeed(ShemProvider.ShemProvider, workerProvider(built, services, top, owns, own)))))
        if (Exit.isFailure(builtLayer)) yield* Effect.logError(`the functions' Layer failed, so ${call.name} has no implementation: ${Cause.pretty(builtLayer.cause)}`)
        const ctx = Exit.isSuccess(builtLayer) ? builtLayer.value : Context.empty()
        top.ctx = ctx as Context.Context<never>
        // (a name implemented from another definition than these actors request is not hosted: as `host` refuses it; a
        // triggered call runs the implementation its caller saw)
        const other = triggered ? undefined : otherFunctions(options.actors as never, ctx as Context.Context<never>).get(call.name)
        if (other !== undefined) yield* Effect.logError(other)
        const seen = call.implementation !== undefined ? built[call.implementation] : undefined
        const f = other !== undefined ? undefined
          : seen?.definition.name === call.name ? seen
          : Option.getOrUndefined(Context.getOption(ctx as Context.Context<never>, fnKey(call.name))) ?? (triggered ? [...built].reverse().find((g) => g.definition.name === call.name) : undefined)
        // elements (a streaming function's) and the end are triggered back as they come (a triggered call's go nowhere:
        // a failure is logged, as one run in its caller's process was)
        const input = callInput()
        // (elements go out in batches, one trigger for a run of them, `pushAll`, in order: one trigger per
        // element made a run of 10,000 elements 10,000 of the inbox's invocations, about 10 ms each. A batch goes once
        // the run yields (its flusher), once it holds 1,000 elements or `POLL_CHARS` characters, before the run waits
        // for room, and before the end; one flush at a time, each taking what is held then)
        const held: Array<Outbox[number]> = []
        let heldChars = 0, flushing = false, lost: Cause.Cause<unknown> | undefined
        const lock = Semaphore.makeUnsafe(1)
        // (a batch the flusher could not send fails the next drain, and so the run, as a failed send always did)
        const drain: Effect.Effect<void> = lock.withPermits(1)(Effect.suspend(() => {
          if (lost !== undefined) return Effect.die(Cause.squash(lost))
          if (held.length === 0) return Effect.void
          const out = held.splice(0)
          heldChars = 0
          return flush(out)
        }))
        const hold = (w: Wire, size: number): Effect.Effect<void> => Effect.suspend(() => {
          held.push({ to: call.replyTo, wire: w })
          heldChars += size
          if (held.length >= 1000 || heldChars >= POLL_CHARS) return drain
          if (flushing) return Effect.void
          flushing = true
          return Effect.asVoid(Effect.forkDetach(Effect.ensuring(Effect.andThen(Effect.yieldNow, drain).pipe(Effect.catchCause((c) => Effect.sync(() => { lost = c }))), Effect.sync(() => { flushing = false }))))
        })
        // (for tests, traced only: the element of the index its caller's reply-to marks `late` (`lateForTest`) is held
        // here, across flushes, and sent after the run's end, router-fn-stream-late-element)
        const late = traced() && call.replyTo.kind === "client" ? (() => { try { return (fromJson(call.replyTo.id) as { readonly late?: unknown }).late } catch { return undefined } })() : undefined
        // (and `x-shem-test-stall-first`, for this run's calls, `startedDurable`)
        stallFirstForTest = traced() && call.replyTo.kind === "client" && (() => { try { return (fromJson(call.replyTo.id) as { readonly stallFirst?: unknown }).stallFirst === true } catch { return false } })()
        const lateHeld: Array<Outbox[number]> = []
        const answered = (w: Wire) => triggered && w.t === "end" && w.exit?._tag === "Failure" ? Effect.andThen(drain, Effect.logWarning(`a triggered call of ${call.name} failed`, w.exit.error))
          : w.t === "element" && late !== undefined && w.i === late ? Effect.sync(() => { lateHeld.push({ to: call.replyTo, wire: w }) })
          : w.t === "element" ? hold(w, toJson(w.value).length) : Effect.andThen(drain, flush([{ to: call.replyTo, wire: w }, ...lateHeld.splice(0)]))
        // what its caller holds is bounded, if it reports what it reads (`reads`: a router, or a caller in a worker): an
        // element it has no room for, as far as this worker has heard, waits; the caller's inbox is told (`waitRoom`), and
        // the caller's poll that makes room completes the promise this worker awaits, with what the caller has read
        const caller = call.replyTo.kind === "client" ? (() => { try { return fromJson(call.replyTo.id) as { readonly reads?: unknown; readonly inbox: string; readonly inboxType: string; readonly call?: string; readonly made?: boolean } } catch { return undefined } })() : undefined
        let sent = { n: 0, chars: 0 }, read = { n: 0, chars: 0 }, waited = false
        // (the room await open now, if any, and whether the run is being stopped: `stopRun` completes that await before
        // it interrupts the run, and no room await starts once it has begun, decision 692)
        let roomWait: unknown, stopping = false
        // (the run's own loops end at their next step once this is set, at the run's end, and are joined: never
        // interrupted, decision 697)
        let loopsDone = false
        /** `ms` slept in steps of `RUN_STEP` at most, ending early once `loopsDone` is set: whether the loop goes on. */
        const stepped = (ms: number): Effect.Effect<boolean> => Effect.gen(function* () {
          for (let left = ms; left > 0 && !loopsDone; left -= RUN_STEP) yield* Effect.sleep(Math.min(left, RUN_STEP))
          return !loopsDone
        })
        // (awaited: the inbox answers what its caller has read if that already makes room, and calls no agent)
        const toCallerInbox = (o: { readonly wake: string; readonly count: number; readonly size: number }) => owned(agentIdText(caller!.inboxType, caller!.inbox), Effect.scoped(Effect.flatMap(inboxClient(caller!.inboxType, caller!.inbox, caller!.made), (c: any) =>
          c.waitRoom({ call: undefined, holder: me, wake: o.wake, n: sent.n, chars: sent.chars, count: o.count, size: o.size, now: true })))) as Effect.Effect<string, unknown>
        const answer = (w: Wire): Effect.Effect<void> => caller?.reads !== true || w.t !== "element" ? answered(w) : Effect.gen(function* () {
          const size = toJson(w.value).length
          while (!hasRoom(sent.n - read.n, sent.chars - read.chars, 1, size)) {
            yield* drain   // (its caller given all it was sent before it waits)
            const promise = yield* Agents.Promises.create
            const now = JSON.parse(yield* toCallerInbox({ wake: JSON.stringify({ promise: toJson(promise) }), count: 1, size })) as { readonly n: number; readonly chars: number } | null
            if (now === null) waited = true
            // (set, checked and awaited in one synchronous step: a `stopRun` either sees `roomWait` or is seen here)
            if (now === null) { if (stopping) return yield* Effect.interrupt; roomWait = promise }
            const got = now ?? JSON.parse(text(yield* Effect.ensuring(awaitOwn(own, promise), Effect.sync(() => { roomWait = undefined })))) as { readonly n: number; readonly chars: number }
            read = { n: Math.max(read.n, got.n), chars: Math.max(read.chars, got.chars) }
          }
          yield* answered(w)
          sent = { n: sent.n + 1, chars: sent.chars + size }
        }).pipe(Effect.orDie) as Effect.Effect<void>
        // (A.4: a call of a function that receives has an input agent, for what its caller sends, which this worker
        // polls; one of a function that does not has none. Either is cancelled through a promise this worker makes and
        // awaits beside the run (`cancelOf`), told to its starter with its first answer: an actor by a `~cancelBy`
        // wire, a router or a caller in a worker by its call's inbox (`cancelBy`), whose cancel completes it, so the run is
        // interrupted as soon as that completion lands, no poll between. `own` holds it, so the run's end completes it
        // (`releaseOwn`) and its invocation finishes (G52). A triggered or timed call has no starter that cancels it)
        const inbound = f !== undefined && f.definition.schemas.receives.ast._tag !== "Never"
        const tellTo = triggered || timed || starter === undefined ? undefined
          : call.replyTo.kind === "actor" ? call.replyTo
          : call.replyTo.kind === "client" && recordOf(call.replyTo.id) === undefined ? singleInbox(call.replyTo.id) : undefined
        const cancelOf = tellTo === undefined ? undefined : yield* Agents.Promises.create
        // (an actor's call of a function that receives: its input slot claimed here, the actor told it with the
        // promise, and sending its elements there from then on; it releases it once it has handled the call's end)
        // (for tests, traced: a call whose argument holds "x-shem-test-late-cancelby" says its slot 15 s late, so its
        // actor keeps what it sends meanwhile; early-input.mjs)
        if (inbound && inputAt === undefined && tellTo !== undefined && "kind" in tellTo && traced() && JSON.stringify(call.argument ?? null).includes("x-shem-test-late-cancelby")) yield* Effect.sleep(LATE_CANCEL_BY)
        if (inbound && inputAt === undefined && tellTo !== undefined && "kind" in tellTo) inputAt = yield* claimInbox(`in:${call.handle}`, { kind: "function", name: call.name }, DURABLE, false, true)
        if (cancelOf !== undefined && tellTo !== undefined) {
          holdOwn(own, cancelOf)
          const promise = toJson(cancelOf)
          if ("kind" in tellTo) yield* deliverText(tellTo.actor, tellTo.key, wireTo(tellTo.actor, tellTo.key, JSON.stringify({ t: "~cancelBy", handle: call.handle, promise, receives: inbound, ...(inputAt !== undefined ? { input: inputAt } : {}), p: PROTOCOL })), DURABLE)
          else yield* owned(agentIdText(tellTo.inboxType, tellTo.inbox), Effect.scoped(Effect.flatMap(inboxAt(tellTo.inboxType, tellTo.inbox), (c: any) => c.cancelBy.trigger({ promise, holder: me }))))
        }
        // (a call no begin fence armed, its caller in a worker: its mid-call bound armed here, before anything of the run,
        // by a lease read, the writer's first sign of life (`lease`), as the router's begin fence arms a router's call.
        // Before, its watch's first lease read armed it, about 3.5 s in, and a run frozen before then (busy in its own
        // code, or in a host call that never returns: no fiber of it runs) left its call unbounded, decision 776)
        const armAt = fenceAt === undefined && call.replyTo.kind === "client" && !triggered && recordOf(call.replyTo.id) === undefined ? singleInbox(call.replyTo.id) : undefined
        if (armAt?.reader !== undefined) yield* leaseRead(armAt.inboxType, armAt.inbox)
        const run = executeCall(f, call, answer, (m) => { Effect.runSync(Effect.logError(m)) }, input)
        const policy = f?.definition.meta?.golem?.retry
        // under the definition's Golem retry policy, if any (the dispatcher provides Golem's RetryClient)
        const running = yield* Effect.forkChild(policy ? Effect.orDie(Retry.withPolicy(policy, run)) : run)
        // (the run stopped early, by a cancel, a fence, its reader or starter gone, or a failed read: its room await, if
        // open, completed first, so that the interrupt lands, decision 692; every interrupt of the run goes through here,
        // scripts-check.mjs's own-release rule)
        const stopRun: Effect.Effect<void, never, any> = Effect.suspend(() => {
          stopping = true
          return Effect.andThen(roomWait === undefined ? Effect.void : releaseOne(own, roomWait), Fiber.interrupt(running))
        })
        // meanwhile: the call's input agent, for elements its caller sends, if its function receives (A.4: none else)
        // (polled every 50 ms while things arrive, backing off to a second when nothing
        // does: each poll is a durable host call, recorded in the worker's oplog; each `owned`, so that interrupting the
        // poller waits for a read under way, and none is open at the input agent's `close`)
        // (and a starter that may end while the run goes on, a router whose request waits for the end, looked at every
        // `CALLER_RENEW`, a host call: one ended, as `busyStatus` says, interrupts the run as a cancel does)
        let fencedCaller = false
        // (a read of the input agent that failed (input-read-failed): the run ends at once, interrupted, its caller
        // answered the interrupted end, and the read's cause said, `forkFailed`; never a poller that stops with no word, the run waiting for input that cannot come)
        let readFailed: Cause.Cause<unknown> | undefined
        const watched = starter !== undefined && !starter.durable && !triggered
        // (its input read only from a slot: a triggered or timed call has none, nothing sending to it)
        const reads = inbound && inputAt !== undefined
        // (its client of the input slot made once for the run, in the poll's scope: made for each read, as the beat's
        // was, it wrote a client's making, `new`, `activate`, `get_agent_type`, `get-environment`, every read, ticket 146)
        const poll = Effect.scoped(Effect.gen(function* () {
          let from = 0, taken = 0, told = 0
          let wait = reads ? 50 : CALLER_RENEW
          let looked = Date.now()
          let inClient: any = undefined
          while (true) {
            if (!(yield* stepped(wait))) return
            let got = 0
            if (reads) {
              inClient ??= yield* inboxAt(helper.inbox, inputAt!)
              const sent = (yield* owned(agentIdText(helper.inbox, inputAt!), inClient.inRead({ from, taken, holder: me }))) as { elements: ReadonlyArray<string>; readonly stale?: boolean }
              // (its slot freed under it, decision 591: what it was sent is gone, so the run ends, input-read-failed)
              if (sent.stale === true) return yield* Effect.fail(new Error(`${call.name}'s call ${call.handle}: its input slot ${inputAt} was freed under its run`))
              // (each taken by the run counted, said at the next read: its starter's input bound, `inTaken`, ticket 111)
              for (const e of sent.elements) input.offer(fromJson(e), () => { taken++ })
              from += sent.elements.length
              got = sent.elements.length
            }
            if (watched && Date.now() - looked >= CALLER_RENEW) {
              looked = Date.now()
              const there = yield* Effect.exit(Agents.getAgentMetadata(fromJson(starter!.id) as never))
              if (Exit.isSuccess(there) && (there.value === undefined || !busyStatus(there.value.status))) return yield* stopRun
            }
            // (what its run took since the last read is news to a starter held back: read again soon)
            if (reads) wait = got > 0 || taken > told ? 50 : Math.min(1000, wait * 2)
            told = taken
          }
        })).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.gen(function* () {
          readFailed = cause
          yield* forkFailed(`${call.name}'s call ${call.handle}: its input could not be read, so the run ends`, cause)
          yield* stopRun
        })))
        const poller = reads || watched ? yield* Effect.forkChild(poll) : undefined
        // (an actor's call, ticket 146: its worker's sign of life to its claim slot every `WORKER_BEAT` while the run goes on,
        // as the writer's lease reads are a client's call's (decision 776); the slot's watch ends the call, by name, once
        // they stop for `MID_CALL_BOUND`. A beat that fails is said and the next one tried: never the run's end)
        // (each beat one sleep of `WORKER_BEAT` and one trigger, on a client of its claim agent made once for the run: a
        // beat stepped at `RUN_STEP` with its client made each time wrote 142 entries, 614 KB as served, in the worker,
        // run bc6, ticket 146's redesign. Never interrupted (decision 697): the run's end wakes it, `wakeBeat`, which
        // ends its sleep's timer itself, so the end is not held by a beat's sleep; Golem records that timer's wait as
        // one `Cancelled`, its record of a dropped call (a guest's race's loser, replayed at the same point), once a run)
        let beatsDone = false
        let wakeBeat: (() => void) | undefined
        // (for tests, traced only: an argument that says `x-shem-test-beat-hold: <point>;` has its run's end held for
        // `BEAT_HOLD` just after the beater's timer is ended (`after-cancel`) or just after it is joined (`after-join`),
        // so beat-replay.mjs interrupts the worker there, the `Cancelled` in the invocation it replays)
        const beatHold = traced() ? /x-shem-test-beat-hold: ([\w-]+);/.exec(JSON.stringify(call.argument ?? null))?.[1] : undefined
        const beatSleep = Effect.callback<void>((resume) => {
          if (beatsDone) return resume(Effect.void)
          const timer = setTimeout(() => { wakeBeat = undefined; resume(Effect.void) }, WORKER_BEAT)
          wakeBeat = () => { wakeBeat = undefined; clearTimeout(timer); resume(Effect.void) }
        })
        const beater = wk === undefined || call.replyTo.kind !== "actor" ? undefined : yield* Effect.forkChild(Effect.scoped(Effect.gen(function* () {
          let claim: any = undefined
          while (true) {
            yield* beatSleep
            if (beatsDone) return
            // (its client of the slot made once, at its first beat, kept for the run; one not made is tried again at the next)
            yield* Effect.catchCause(Effect.gen(function* () {
              claim ??= yield* inboxOf(helper.inbox).client.get({ handle: wk.agent })
              yield* claim.wBeat.trigger({ i: wk.i, gen: wk.gen })
            }) as Effect.Effect<void, unknown>,
              (cause) => Effect.logError(`shem-golem: the run of ${call.handle} could not give its worker slot its beat: ${Cause.pretty(cause)}`))
          }
        })))
        // (the cancel: its promise completed by its starter's cancel, through its record of it, interrupts the run as
        // soon as it lands; completed by this worker's own end, `releaseOwn`, it lands after the run and does nothing)
        // (a cancel that cannot be awaited (the promise's host call failed) ends the run too, said, `forkFailed`: never a
        // run that can no longer be cancelled with no word)
        const canceller = cancelOf === undefined ? undefined : yield* Effect.forkChild(Effect.andThen(awaitOwn(own, cancelOf), stopRun).pipe(
          Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.gen(function* () {
            readFailed = cause
            yield* forkFailed(`${call.name}'s call ${call.handle}: its cancel could not be awaited, so the run ends`, cause)
            yield* stopRun
          }))))
        // (the writer's watch, Invariant Q, the coordinator's ruling, 2026-12-16, point 1: a call whose caller names its
        // reader (a router, or a caller in another worker) has that reader's agent read every `ROUTER_SWEEP`, and its
        // lease every `LEASE_EVERY` looks: a reader ended interrupts the run, as its caller's end would; a lease lapsed
        // fences the call, and interrupts the run, its caller answered the interrupted end. No agent but the inbox's
        // holders calls the input agent: the cancel is this run's own)
        const replyInbox = call.replyTo.kind === "client" && !triggered ? singleInbox(call.replyTo.id) : undefined
        let readerGoneSeen = false
        // (within this run: whether its watch has told a lasting failure to read its reader, `endedBy`)
        let watchTold = false
        const watcher = replyInbox?.reader === undefined ? undefined : yield* Effect.forkChild(Effect.scoped(Effect.gen(function* () {
          // (backed off as an actor's watch is, src/watch-pace.ts: `ROUTER_SWEEP` doubled to `WATCH_CAP`, the lease read
          // every look once the gaps pass `WATCH_PACE / 2`, so a long run is looked at O(log N + N / cap) times)
          // (its client of the reply inbox made once for the run, at its first lease read, in the watch's scope: made
          // for each read, as the beat's was, ticket 146)
          let leaseClient: any = undefined
          for (let looks = 1, gap = ROUTER_SWEEP; ; looks++, gap = nextGap(gap, IN_RUN_CAP)) {
            if (!(yield* stepped(gap))) return
            const seen = yield* readerEnded(replyInbox.reader!, `the run watch of ${call.handle}`, watchTold)
            watchTold = seen.told
            if (seen.ended) { readerGoneSeen = true; return yield* stopRun }
            if (gap < WATCH_PACE / 2 && looks % LEASE_EVERY !== 0) continue
            leaseClient ??= yield* inboxAt(replyInbox.inboxType, replyInbox.inbox)
            const l = yield* leaseOf(replyInbox.inboxType, replyInbox.inbox, (holder) => leaseClient.lease({ holder }))
            if (l?.fenced === true) { fencedCaller = true; return yield* stopRun }
          }
        })))
        const exit = yield* Fiber.await(running)
        // (the run's own loops ended at their next step and joined, never interrupted: no sleep or read of theirs is cut,
        // decision 697; scripts-check.mjs's run-loops rule)
        loopsDone = true
        if (poller !== undefined) yield* Fiber.await(poller)
        if (watcher !== undefined) yield* Fiber.await(watcher)
        // (the beater woken now, its timer ended, and joined: no beat after the run, and no wait on its sleep)
        beatsDone = true
        wakeBeat?.()
        if (beatHold === "after-cancel") yield* Effect.sleep(BEAT_HOLD)
        if (beater !== undefined) yield* Fiber.await(beater)
        if (beatHold === "after-join") yield* Effect.sleep(BEAT_HOLD)
        // (the cancel await ended by its promise completed, and its fiber joined: never interrupted, decision 692)
        if (canceller !== undefined && cancelOf !== undefined) yield* Effect.andThen(releaseOne(own, cancelOf), Fiber.await(canceller))
        yield* drain
        // (the calls it owns released, each once its sends to them still under way have ended)
        yield* releasedAll(owns)
        // (its own promises still awaited completed, so that its invocation can finish, G52, `awaitOwn`)
        yield* releaseOwn(own)
        // (interrupted while it waited for room: its caller's inbox no longer waits on it)
        if (waited && Exit.isFailure(exit) && Exit.hasInterrupts(exit)) yield* Effect.ignore(toCallerInbox({ wake: "", count: 0, size: 0 }))
        // (interrupted for a caller whose lease lapsed, which may resume: it is answered the interrupted end, as an actor
        // answers an interrupted invocation's; a caller that ended the call itself is done with it)
        // (a durable starter that ended the call itself hears the interrupted end too, which an actor's host ignores:
        // the end is when it releases the input agent)
        if ((fencedCaller || releases || readFailed !== undefined) && Exit.isFailure(exit) && Exit.hasInterrupts(exit)) yield* Effect.ignore(flush([{ to: call.replyTo, wire: { t: "end", handle: call.handle, exit: INTERRUPTED, toCaller: true } }]))
        // a failure to answer the caller (not the implementation's: those are answered) traps,
        // so Golem retries the worker
        if (Exit.isFailure(exit) && !Exit.hasInterrupts(exit)) return yield* Effect.failCause((exit as Exit.Failure<unknown, unknown>).cause)
        // (Invariant Q: done writing to its caller's inbox, whatever it answered: a record let go at once (it closes by
        // its readers' leave); one that names no reader too (an earlier revision's wire); else once its reader has closed
        // it, or is gone, by the writer's watch, `releaseWhenRead`, a triggered call's too)
        const single = call.replyTo.kind === "client" ? singleInbox(call.replyTo.id) : undefined
        if (single !== undefined) yield* (call.replyTo.kind === "client" && recordOf(call.replyTo.id) !== undefined ? letGoRecord(single.inboxType, single.inbox)
          : single.reader === undefined ? letGoReaderless(single.inboxType, single.inbox) : releaseWhenRead(single.inboxType, single.inbox, single.reader, readerGoneSeen))
        // answered, its closing invocation (Invariant Q): its input agent closed, its last word toward it, carrying this
        // worker and the starter (none for a waker, which never calls it); then this worker, its run over, deletes itself
        // where `deleteHelpers` is on. A failure above traps, so Golem runs it again, and it deletes nothing
        yield* workerDone
        if (starter === undefined || self === undefined || starterHeld === undefined) return yield* Effect.logWarning(`shem-golem: ${agentIdText(helper.fn, call.handle)} has no holder (a run of an earlier revision's wire): it and its input agent are left`)
        // (its reads of the input agent ended first: the close comes after every one of them, `settled`; a call of a
        // function that receives only, A.4: no other has one)
        if (inputAt !== undefined) {
          const at = inputAt
          yield* settled(agentIdText(helper.inbox, at))
          yield* Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, at), (c: any) => c.inClose.trigger({ holder: me, starter: unheld ? "" : JSON.stringify(starter) })))
        }
        // (a timed call's worker is kept: a second delivery of its scheduled run, or a cancel, may still come)
        // (a pooled worker after its last run before it is retired, `WORKER_RETIRE`: its slot has a fresh name already)
        if (api !== undefined && !timed && (wk === undefined || wk.last === true)) yield* selfDelete(api, self)
      }).pipe(Effect.scoped, Effect.ensuring(releaseOwn(own)), Effect.orDie) }
    })
  } as never))

  /** An external call's elements, in order, readable while the call runs (`read({ from })`) and collected by the
   *  waiter at the end; for a router's call, or a caller's in a function's worker, the watch on its caller too: it
   *  polls (`poll`, `take`) while it waits, each poll renewing its lease, and a caller gone has its invocation
   *  interrupted, as `Http.handler` interrupts an aborted request's: at once if Golem has ended its router (a
   *  disconnected request ends the router's invocation without running a finalizer), else once its lease has lapsed
   *  (`WATCH_PACE`), when the call is fenced and kept `END_KEPT` (`fence`). Once its caller has the end (`close`), or is
   *  gone and its invocation interrupted (or its fenced call's time is up), it has itself deleted. */
  const ShemInbox: any = inboxOf(helper.inbox).implement(steady({
    init: ({ handle }: { handle: string }) => Effect.andThen(atStart, Ref.make<InboxState>({ handle, elements: [], lastPoll: 0, watch: null, armed: false, interrupted: false, closed: false, checks: 0, writer: "open" })),
    methods: (st: Ref.Ref<InboxState>) => {
      /** A caller named (`holder`, JSON; "" for none) registered as a holder at its first call (Invariant Q, P2). */
      const register = (holder: string): Effect.Effect<void> => Effect.gen(function* () {
        if (holder === "") return
        const h = JSON.parse(holder) as Holder
        if (((yield* Ref.get(st)).holders ?? []).some((x) => x.holder.id === h.id)) return
        const held = heldBy(h)
        yield* Ref.update(st, (x) => ({ ...x, holders: [...(x.holders ?? []), held] }))
      })
      /** The slot this invocation acts on (decision 591), while it does (`viaSlot`); none: the agent's own state. */
      let slotNow: typeof SlotAt.Type | undefined
      /** This pool inbox's own handle, kept beside its slots. */
      let poolName = ""
      const poolSelf = () => agentIdText(helper.inbox, poolName)
      /**
       * A method given a slot (decision 591) runs on that slot's call, as a single call's inbox runs on its own state, only
       * if the slot is held now by that call at that generation; else it is refused, named (`staleNamed`: logged, and
       * kept for tests, `stale`), and answers what a call that is over answers (`SLOT_STALE`): nothing is delivered to
       * the slot's later call, nor taken from it. A call's writer saying any word (`WRITER_WORDS`) holds the slot until
       * its release (`wrote`). Its last word freeing the slot (`closing`: `freed`), its generation rises in the same
       * invocation.
       */
      const viaSlot = <A>(method: string, at: typeof SlotAt.Type, run: () => Effect.Effect<A, any, any>): Effect.Effect<A, any, any> => Effect.gen(function* () {
        const whole = yield* incarnate
        poolName = whole.handle
        const held = whole.slots?.[String(at.i)]
        // (refused, and named, if addressed to another incarnation (this inbox deleted by hand and made again since, its
        // generations started over) or to an earlier call of the slot: src/pool-slot.ts)
        const w = slotWord(whole.incarnation!, held, at)
        for (const reason of w.named) yield* staleNamed(method, at, held, whole.incarnation!, reason)
        const on = w.held
        // (a poll says why: its inbox deleted and made again since, `incarnation`, its caller hears `Unconfirmed`)
        if (on === undefined) return (method === "poll" ? { ...(SLOT_STALE.poll as object), staleReason: w.named[0] } : SLOT_STALE[method]) as A
        yield* Ref.set(st, WRITER_WORDS.has(method) && on.call.wrote !== true ? { ...on.call, wrote: true } : on.call)
        slotNow = at
        const out = yield* Effect.exit(run())
        slotNow = undefined
        const { freed, ...call } = yield* Ref.get(st)
        yield* Ref.set(st, { ...whole, slots: { ...whole.slots, [String(at.i)]: slotSettled(on, call, freed === true) } })
        return yield* out
      })
      /** This pool inbox's state, its incarnation drawn in its first turn if not yet (`freshKey`, recorded by Golem). */
      const incarnate = Effect.gen(function* () {
        const x = yield* Ref.get(st)
        if (x.incarnation !== undefined) return x
        return yield* Ref.updateAndGet(st, (y) => ({ ...y, incarnation: freshKey() }))
      })
      /** This claim agent's index, `j` of `wpool-3-<j>` (decision 598). */
      const claimIndex = () => Number(poolName.slice(WORKER_POOL_NAME.length + 1))
      /** A worker slot's word refused, named in ShemLog `worker-stale` and logged (decision 598). */
      const workerStale = (method: string, i: number, gen: number, handle: string, why: string) => {
        const text = `${method} to worker slot ${i} of ${poolSelf()} for ${handle} at generation ${gen}, ${why}: refused`
        return Effect.andThen(Effect.logError(`shem-golem: worker-stale: ${text}`),
          Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "worker-stale" }), (c: any) => c.record.trigger({ at: Date.now(), agent: poolSelf(), text }))).pipe(Effect.ignore)) as Effect.Effect<void>
      }
      /** Worker slot `i` freed, at generation `gen`, its worker's incarnation `winc` (none: not known): one more run begun
       *  if its call had begun, and at the `WORKER_RETIRE`th its worker retired, in this same turn, so the next claim of
       *  the slot names a worker of a fresh name, never the one retired (its name queued, `retired`, for the watch to
       *  delete once Golem says it is idle). */
      const freedSlot = (x: InboxState, i: number, w: WorkerSlot, gen: number, winc: string | undefined, closing: boolean): InboxState => {
        const runs = (w.runs ?? 0) + (w.call?.began !== undefined ? 1 : 0), r = w.r ?? 0
        const kept = (n: number, rr: number, inc: string | undefined, c: boolean): InboxState => ({ ...x, workers: { ...x.workers, [String(i)]: { gen, ...(inc !== undefined ? { winc: inc } : {}), ...(rr > 0 ? { r: rr } : {}), ...(n > 0 ? { runs: n } : {}), ...(c ? { closing: Date.now() } : {}) } } })
        // (its worker may still be in the call's invocation: claimed again once Golem says it is idle, `WORKER_CLOSE`)
        if (runs < WORKER_RETIRE) return kept(runs, r, winc, closing)
        // (its worker retired: the next claim names a fresh one, its incarnation not yet heard)
        return kept(0, r + 1, undefined, false)
      }
      /** Whether the run a slot is claimed for now is its worker's last before it is retired (`WORKER_RETIRE`). */
      const lastRun = (w: WorkerSlot): boolean => (w.runs ?? 0) + 1 >= WORKER_RETIRE
      /** A worker slot freed by its run's worker (`wDone`) or by its starter (`wUnsent`: only if not begun), its
       *  generation risen, if it is held by that call at that generation; else refused, named. */
      const freeWorker = (method: string, inc: string, i: number, gen: number, handle: string, unsent: boolean) => Effect.gen(function* () {
        const whole = yield* incarnate
        poolName = whole.handle
        const w = whole.workers?.[String(i)]
        if (inc !== whole.incarnation || w?.call === undefined || w.gen !== gen || w.call.handle !== handle)
          return yield* workerStale(method, i, gen, handle, inc !== whole.incarnation ? `incarnation ${inc}, not this claim agent's ${whole.incarnation}` : "generation")
        if (unsent && w.call.began !== undefined) return
        // (a run's last word comes from inside its invocation, which may yet not end, G52: `closing`; a run not sent,
        // or refused at its begin, ran nothing)
        yield* Ref.update(st, (x) => freedSlot(x, i, w, gen + 1, w.winc, !unsent))
      })
      /** A held worker slot's call ended by name (`exit`, to its reply-to; for a reply inbox, let go as its writer, the
       *  worker being gone), its slot freed, its generation risen, its worker's incarnation `winc` (none: not known). */
      /** Whether a slot's call is an actor's (its end goes to the actor by wire): its worker's signs of life are its
       *  beats to the slot (`wBeat`, ticket 146), its mid-call bound the slot's watch's to keep. */
      const actorCalled = (c: { readonly replyTo: string }) => { try { return (fromJson(c.replyTo) as Address).kind === "actor" } catch { return false } }
      const endWorkerCall = (i: number, exit: unknown, winc: string | undefined) => Effect.gen(function* () {
        const x = yield* Ref.get(st)
        const w = x.workers?.[String(i)]
        const c = w?.call
        if (w === undefined || c === undefined) return
        yield* Effect.logWarning(`shem-golem: worker slot ${i} of ${poolSelf()}: the call ${c.handle} of ${c.name} is ended: ${JSON.stringify(exit)}`)
        const to = fromJson(c.replyTo) as Address
        yield* flush([{ to, wire: { t: "end", handle: c.handle, exit, toCaller: true } as never }])
        const single = to.kind === "client" ? singleInbox(to.id) : undefined
        // (its reply inbox let go for the worker, its writer, as the worker would: a record at once, one naming no reader
        // at once, else by this claim agent's watch on its reader, one look a watch, `releaseStep`)
        if (single !== undefined) {
          if (to.kind === "client" && recordOf(to.id) !== undefined) yield* letGoRecord(single.inboxType, single.inbox)
          else yield* (single.reader === undefined ? letGoReaderless(single.inboxType, single.inbox) : Effect.void)
        }
        const releasing = single?.reader !== undefined && !(to.kind === "client" && recordOf(to.id) !== undefined) ? [{ inboxType: single.inboxType, inbox: single.inbox, reader: JSON.stringify(single.reader) }] : []
        yield* Ref.update(st, (y) => ({ ...freedSlot(y, i, w, w.gen + 1, winc, true), releasing: [...(y.releasing ?? []), ...releasing] }))
      })
      /** One look of the watch on the reader of a reply inbox let go for a worker gone (`endWorkerCall`), as the writer's
       *  watch looks (`releaseWhenRead`): its reader ended, or its fenced call's time up, `letGo` with `gone`; its inbox
       *  closed, `letGo`; its slot freed under it, nothing. Whether it is done. */
      const releaseStep = (r: { readonly inboxType: string; readonly inbox: string; readonly reader: string }): Effect.Effect<boolean> => Effect.gen(function* () {
        const reader = JSON.parse(r.reader) as Holder
        let gone = (yield* readerEnded(reader, `the release watch of ${r.inbox}`, true)).ended
        if (!gone) {
          const l = yield* leaseRead(r.inboxType, r.inbox)
          if (l?.stale === true) return true
          gone = l !== undefined && !reader.durable && l.keptUntil !== null && Date.now() >= l.keptUntil
          if (!gone && l?.closed !== true) return false
        }
        yield* letGoInbox(r.inboxType, r.inbox, gone)
        return true
      }) as Effect.Effect<boolean>
      /** The watch on held worker slots, scheduled once at a time, `WATCH_PACE` on, while any is held. `self`: this claim
       *  agent's own name (`wpool-3-<j>`), as its caller read it from its own state before any slot was acted on. */
      // (scheduled by that explicit name, never by the state's `handle`: inside `viaSlot` the state is a slot's call,
      // whose handle is the call's, and a schedule by it would make an agent `ShemInbox("<call handle>")`, the
      // coordinator's ruling)
      const watchWorkers = (self: string) => Effect.gen(function* () {
        const x = yield* Ref.get(st)
        if (x.workersDue !== undefined || (!Object.values(x.workers ?? {}).some((w) => w.call !== undefined) && (x.releasing ?? []).length === 0)) return
        const due = Date.now() + WATCH_PACE
        yield* Ref.update(st, (y) => ({ ...y, workersDue: due }))
        // (a scheduled invocation into itself, which Golem accepts, unlike an RPC; a claim agent is never deleted)
        yield* Effect.scoped(Effect.gen(function* () {
          const me = yield* inboxOf(helper.inbox).client.get({ handle: self })
          yield* me.wWatch.schedule(due, {})
        }))
      })
      // (the text names the agent, the slot, the write's incarnation, generation and handle, the slot's own incarnation
      // and generation (and its call's handle, if held), and the reason, "incarnation" or "generation", the
      // coordinator's ruling; pool-slots' checks read it)
      const staleNamed = (method: string, at: typeof SlotAt.Type, held: { readonly gen: number; readonly call?: InboxState } | undefined, inc: string, reason: "incarnation" | "generation") => Effect.gen(function* () {
        const now = held === undefined || held.call === undefined ? `free at generation ${held?.gen ?? 0}` : `held by ${held.call.handle} at generation ${held.gen}`
        const text = `${method} to slot ${at.i} of ${poolSelf()} for ${at.handle} at incarnation ${at.inc} generation ${at.gen}; the slot: incarnation ${inc}, ${now}; reason: ${reason}: refused, not delivered`
        yield* Effect.logError(`shem-golem: inbox-stale: ${text}`)
        // (named in ShemLog `inbox-stale`, decision 591, as a worker's refusal is in `worker-stale`)
        yield* Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "inbox-stale" }), (c: any) => c.record.trigger({ at: Date.now(), agent: poolSelf(), text }))).pipe(Effect.ignore)
        yield* Ref.update(st, (x) => ({ ...x, staleSeen: [...(x.staleSeen ?? []), `${Date.now()} ${text}`].slice(-STALE_KEPT) }))
      })
      /** A pool inbox's slots whose call's reader has ended with no word from a writer (it claimed the slot, then ended
       *  before or without sending the call): freed, as no writer holds them; a writer that comes later is refused
       *  (decision 591). Read only when every slot is held, by each reader's metadata, a host call. */
      const sweepUnwritten = Effect.gen(function* () {
        const whole = yield* Ref.get(st)
        let slots = { ...whole.slots }, freedAny = false
        for (const [i, held] of Object.entries(slots)) {
          const c = held.call
          if (c === undefined || c.wrote === true || Date.now() - (c.claimedAt ?? 0) < FIRST_START) continue
          // (its reader, the holder its claim registered first)
          const h = c.holders?.[0]?.holder
          if (h === undefined) continue
          const seen = yield* readerEnded(h, `the slot sweep of ${agentIdText(helper.inbox, whole.handle)}`, true)
          if (!seen.ended) continue
          yield* Effect.logWarning(`shem-golem: slot ${i} of ${agentIdText(helper.inbox, whole.handle)}, claimed by ${c.handle}, is freed: its reader ended with no word from a writer`)
          slots = { ...slots, [i]: { gen: held.gen + 1 } }
          freedAny = true
        }
        if (freedAny) yield* Ref.set(st, { ...whole, slots })
      })
      /** An input slot's gate (F2): closed by its worker, and released by a durable starter; then freed. */
      const closingInput = Effect.gen(function* () {
        const i = (yield* Ref.get(st)).input
        if (i?.closed === undefined) return
        const starter = i.closed.starter === "" ? undefined : JSON.parse(i.closed.starter) as Holder
        if (starter?.durable === true && i.released !== true) return
        if (traced()) yield* Effect.log(`shem-golem: slot ${slotNow?.i} of ${poolSelf()} is freed by ${(yield* Ref.get(st)).handle}'s worker and starter`)
        yield* Ref.update(st, (y) => ({ ...y, freed: true }))
      })
      /**
       * Its closing invocation, if this is it (Invariant Q): a call's inbox (not a record, step 2d) whose writer has let
       * it go (`letGo`) and whose reader has closed it, or is gone by the writer's word (`letGo`'s `gone`), whichever
       * came later, deletes itself (`selfDelete`, with `deleteHelpers` on). Nothing is scheduled into it and no agent but
       * a holder calls it.
       */
      const closing = Effect.gen(function* () {
        const x = yield* Ref.get(st)
        if (!mayFree(x)) return
        // (a slot of a pool inbox is freed, its generation to rise, decision 591: never deleted)
        if (slotNow !== undefined) {
          if (traced()) yield* Effect.log(`shem-golem: slot ${slotNow.i} of ${poolSelf()} is freed by ${x.handle}'s reader and writer`)
          return yield* Ref.update(st, (y) => ({ ...y, freed: true }))
        }
        if (traced()) yield* Effect.log(`shem-golem: ${agentIdText(helper.inbox, x.handle)} closes, released by its reader and its writer`)
        const api = options.cleanup?.(), self = process.env.GOLEM_AGENT_ID
        if (api !== undefined && self !== undefined) yield* selfDelete(api, self)
      })
      /** A record's look: none (`past`: past its deadline, for a new reader). */
      const noRecord = (past: boolean) => ({ kept: null, elements: [] as ReadonlyArray<string>, end: null, until: null, past })
      /** A record's look: its elements from an offset, its end, and its deadline once its end has stamped one. */
      const looked = (x: InboxState, from: number) => ({ kept: x.kept ?? null, elements: x.elements.slice(from), end: x.end ?? null, until: x.kept && x.keptUntil !== undefined ? x.keptUntil : null, past: false, ...(x.applied !== undefined ? { applied: appliedList(x.applied) } : {}) })
      /** A record's deadline handed to a waker of its own (`expireAt`, keyed `rc:` and its handle), which sleeps until
       *  then and triggers its `expire` (the coordinator's ruling, 2026-12-16, point 2): never a schedule into the
       *  record, which an at-least-once scheduler may deliver during its deletion (G32). The record is the waker's one
       *  holder, and the waker one of the record's, registered at its `expire`. */
      // (its `expire` decides only when the record may be deleted: the deadline itself is kept by `keptUntil`, which
      // `admit` and `attach` read, and by the actor's `receipts`. With `deleteHelpers` off no waker is made. Armed again
      // after an old waker's `expire` was refused (`rearm`, decision 669), it is a waker of its own, keyed by this
      // protocol too: the old one deletes itself once it has triggered, and is never asked again)
      const expireAt = (at: number, rearm = false) => !deleting ? Effect.void : Effect.scoped(Effect.gen(function* () {
        const handle = (yield* Ref.get(st)).handle
        const me = JSON.stringify(yield* selfHolder)
        const waker = yield* Waker.client.get({ wake: rearm ? `rc:${handle}:p${PROTOCOL}` : `rc:${handle}` })
        yield* waker.expireAt.trigger({ at: Math.max(Math.ceil(at), 0), handle, holder: me })
      }))
      /**
       * A record's closing invocation, if this is it (Invariant Q, step 2d): its deadline has come (its waker's
       * `expire`), its actor has let it go (`letGo`; or its invocation was never sent, `unsent`), and each reader the
       * actor admitted has left (`leave`) or is away (a router Golem has ended, a worker Golem has no more),
       * whichever came last. It then deletes itself (`selfDelete`, with `deleteHelpers` on).
       * A reader that holds on (one Golem failed, say) leaves it kept, listed in `/~held`.
       */
      /** `readerAway`, whether this record has told a lasting failure to read that reader kept in its state
       *  (`unreadReaders`, `endedBy`, decision 587). */
      const awayKept = (h: Holder, watch: string): Effect.Effect<boolean> => Effect.gen(function* () {
        const was = ((yield* Ref.get(st)).unreadReaders ?? []).includes(h.id)
        const seen = yield* readerAway(h, watch, was)
        if (seen.told !== was) yield* Ref.update(st, (s) => ({ ...s, unreadReaders: seen.told ? [...(s.unreadReaders ?? []), h.id] : (s.unreadReaders ?? []).filter((r) => r !== h.id) }))
        return seen.ended
      })
      const recordClosing = Effect.gen(function* () {
        const x = yield* Ref.get(st)
        if (!x.kept || x.expired !== true || !(x.writer === "released" || x.unsent === true)) return
        const self = agentIdText(helper.inbox, x.handle)
        for (const r of Object.keys(x.readers ?? {})) {
          if ((x.left ?? []).includes(r)) continue
          const h = (x.holders ?? []).find((y) => y.holder.id === r)?.holder
          if (h !== undefined && (yield* awayKept(h, `the record close of ${self}`))) continue
          if (traced()) yield* Effect.andThen(Effect.log(`shem-golem: ${self} holds back its deletion until its reader leaves`), heldBack(self, "held"))
          return
        }
        if (traced()) yield* Effect.log(`shem-golem: ${self} closes, its deadline come and released by its writer and its readers`)
        const api = options.cleanup?.(), me = process.env.GOLEM_AGENT_ID
        if (api !== undefined && me !== undefined) yield* selfDelete(api, me)
      })
      /**
       * An empty record's closing invocation, if this is it (Invariant Q): no record kept, and each of its lookers (each
       * look that found none, `attach`, registered it) has left (`leave`, the last word its reader sends after its
       * `noRecord`) or is away. It then deletes itself as any helper does (`selfDelete`, with `deleteHelpers` on):
       * never on its first leave alone, as another looker's look may be under way. A look made by no reader of Shem's (none comes) leaves it kept, listed in
       * `/~held` as it waits.
       */
      const emptyClosing = Effect.gen(function* () {
        const x = yield* Ref.get(st)
        if (x.kept || (x.lookers ?? []).length === 0) return
        const self = agentIdText(helper.inbox, x.handle)
        for (const l of x.lookers ?? []) {
          if ((x.left ?? []).includes(l)) continue
          const h = (x.holders ?? []).find((y) => y.holder.id === l)?.holder
          if (h !== undefined && (yield* awayKept(h, `the empty record close of ${self}`))) continue
          return
        }
        if (traced()) yield* Effect.log(`shem-golem: ${self} closes, an empty record left by its lookers`)
        const api = options.cleanup?.(), me = process.env.GOLEM_AGENT_ID
        if (api !== undefined && me !== undefined) yield* selfDelete(api, me)
      })
      // (an end come: the end, or held, `Order`; traced, when it came, and how many elements it was held for)
      const finished = <S extends Holding & { readonly end?: string | null; readonly came?: InboxState["came"] }>(c: S, value: string): S => {
        const x = ending(c, value)
        const held = heldFor(x)
        return traced() ? { ...x, came: { pushes: [], polls: 0, ...c.came, finish: Date.now(), ...(held !== undefined ? { held } : {}) } } : x
      }
      // (traced only, for router-own-environment: an inbox that an agent made which may not read this component's trace
      // variable, such as another component's actor pushing to it first, holds the variables Golem gave it from that
      // agent and not the trace variable; its reader is told so, every time. Made by its reader, it holds all of this
      // component's, the trace among them; made by a router's request or the CLI, none)
      // (turn-scoped, as `made`: its first use in a turn reads the agent's metadata, the same on a replay)
      const madeBy = turnScoped(TURN, "madeBy", new Map<"by", string | null>())
      const ownMade = (): Effect.Effect<void> => !traced() ? Effect.void : Effect.flatMap(
        madeBy.has("by") ? Effect.succeed(madeBy.get("by")!) : Effect.map(Effect.orDie(Agents.getSelfMetadata), (m: any) => {
          missed(TURN, "madeBy")
          const vars = Object.keys(Object.fromEntries(m.env ?? [])).sort()
          const by = vars.length === 0 || vars.includes(trace) ? null : `inbox made by an agent that may not read ${trace}, which gave it ${vars.join(", ")}`
          madeBy.set("by", by)
          return by
        }),
        (by) => by === null ? Effect.void : Effect.die(new Error(by))) as Effect.Effect<void>
      /** The call whose end this inbox waits for refused by a callee of another protocol (decision 569): its end,
       *  Unavailable ProtocolRefused, kept as `finish` keeps a writer's, and the writer's last word, as `letGo` gives
       *  it, for none will come; a caller in a worker waits by its promise too, completed with the same end. */
      const refusedCall = (callId: string, text: string) => Effect.gen(function* () {
        let end: ReturnType<typeof refusedEnd>
        try { end = refusedEnd(callId, text) } catch { return yield* Effect.logError(`shem-golem: an inbox was told of a refused call it cannot read: ${callId.slice(0, 200)}`) }
        const now = Date.now()
        yield* Effect.logWarning(`shem-golem: ${agentIdText(helper.inbox, (yield* Ref.get(st)).handle)}'s call was refused: ${text}`)
        const before = yield* Ref.getAndUpdate(st, (x) => x.end || x.heldEnd !== undefined ? x : { ...finished(x, end.wire), ...(x.kept && x.keptUntil === undefined ? { keptUntil: now + (x.kept.retention ?? retention) } : {}) })
        if (!before.end && before.heldEnd === undefined && before.kept && before.keptUntil === undefined) yield* expireAt(now + (before.kept.retention ?? retention))
        if (end.promise !== undefined) yield* Agents.Promises.complete(end.promise as never, bytes(end.wire)).pipe(
          Effect.catchCause((cause) => Effect.logError(`shem-golem: a refused call's promise could not be completed: ${Cause.pretty(cause).slice(0, 300)}`)))
        const x = yield* Ref.updateAndGet(st, (y) => ({ ...y, writer: "released" as const }))
        if (x.kept) return yield* recordClosing
        yield* closing
      })
      /** Whether a holder (`register`'s text) is a function's worker: only its run's watch looks at a lease while its call
       *  runs (an actor's watch, a claim agent's release watch and a worker's release after its end look too, and arm
       *  nothing: a long actor turn is lawful), decision 719. */
      const isWorker = (holder: string): boolean => { try { return (JSON.parse(holder) as { readonly name?: unknown }).name?.toString().startsWith(`${helper.fn}(`) === true } catch { return false } }
      /** A push's sign of life, once the bound is armed (`writerSeen`), decision 719. */
      const seenNow = (x: InboxState) => x.writerSeen !== undefined && x.writerLostAt === undefined ? { writerSeen: Date.now() } : {}
      const plain: Record<string, (input: any) => Effect.Effect<any, any, any>> = {
        // (a pool inbox's slot, named by the call's origin, `refuseTo`'s `callId`, decision 591: the refusal acts on it
        // only if it is held by that call at that generation)
        refused: ({ callId, text }: { callId: string; text: string }) => {
          const at = slotIn(callId)
          return (at === undefined ? refusedCall(callId, text) : viaSlot("refused", at, () => refusedCall(callId, text))).pipe(Effect.orDie)
        },
        push: ({ value, i, holder }: { value: string; i: number; holder: string }) => Effect.andThen(register(holder), Ref.update(st, (x) => ({ ...placed(resumed(x), [value], [i]), ...seenNow(x), ...(traced() ? { came: { polls: 0, ...x.came, pushes: [...x.came?.pushes ?? [], Date.now()] } } : {}) }))),
        // (`opened`: its reader has read it, so a run's begin is not refused for want of a reader, `fence`)
        read: ({ from }: { from: number }) => Effect.andThen(ownMade(), Effect.map(Ref.updateAndGet(st, (x) => x.opened === true ? x : { ...x, opened: true }), (x) => x.elements.slice(Math.max(0, from - (x.base ?? 0))))),
        // (a router's poll: what it has been given, `from`, dropped, and what it has read heard; a touch takes nothing;
        // either may end a producer's wait, `room`. A poll after the lease lapsed fences the call as of the lapse,
        // `lapsed`: its writer's next look at the lease interrupts it)
        poll: ({ from, actor, key, router, touch, read, readChars, holder, failed }: { from: number; actor: string; key: string; router: string; touch?: boolean; read?: number; readChars?: number; holder: string; failed?: number }) => Effect.gen(function* () {
          yield* register(holder)
          yield* ownMade()
          const now = Date.now()
          // (its writer lost past the mid-call bound: the call's end is the loss's, `writerLost`, decision 719)
          const x0 = writerLost(lapsed(yield* Ref.get(st), now), now)
          const [reply, x] = answered(x0, from, touch === true, read, readChars)
          // (traced: how many failures its router has handed off, `failed`, kept for `held`)
          const came0 = traced() && touch !== true ? { pushes: [], ...x.came, polls: (x.came?.polls ?? 0) + 1 } : x.came
          const came = traced() && failed !== undefined ? { pushes: [], polls: 0, ...came0, failed: Math.max(came0?.failed ?? 0, failed) } : came0
          yield* Ref.set(st, { ...x, lastPoll: now, watch: { actor, key, router }, armed: true, ...(came !== undefined ? { came } : {}) })
          return { ...reply, ...(x.applied !== undefined ? { applied: appliedList(x.applied) } : {}), ...(traced() ? { came: { ...x.came, polled: now } } : {}) }
        }).pipe(Effect.orDie),
        // (a function's worker's poll, as a router's: its caller is in the worker, and its end comes by its promise;
        // `actor`, `key`: watched, as a router's call is, each take renewing the lease)
        take: ({ from, read, readChars, touch, actor, key, holder }: { from: number; read: number; readChars: number; touch?: boolean; actor?: string; key?: string; holder: string }) => Effect.gen(function* () {
          yield* ownMade()
          const now = Date.now()
          const watched = actor !== undefined && key !== undefined
          const was = yield* Ref.get(st), x0 = writerLost(watched ? lapsed(was, now) : was, now)
          // (made by this take, never opened by a reader (deleted under its reader by hand, and reached again): over for
          // the caller, as an attach of a record that is not there is; nothing else ends that caller's reads, as no
          // writer has this inbox, so it counts as let go by one. The caller, registered, is its one holder: its `close`,
          // once it has heard `gone`, deletes it, after its last word)
          yield* register(holder)
          if (was.reader === undefined && was.lastPoll === 0 && was.writer === "open" && was.elements.length === 0 && (was.end ?? null) === null) {
            yield* Ref.update(st, (y) => ({ ...y, closed: true, writer: "released" }))
            return { elements: [], ended: false, gone: true }
          }
          // (fenced while it ran, its invocation interrupted, or closed: over for the caller, who hears interruption)
          if (x0.closed || (x0.keptUntil !== undefined && x0.interrupted)) {
            if (x0 !== was) yield* Ref.set(st, x0)
            return { elements: [], ended: false, gone: true }
          }
          const [{ end, ...reply }, x] = answered(x0, from, touch === true, read, readChars)
          yield* Ref.set(st, watched ? { ...x, lastPoll: now, watch: x.watch ?? { actor, key, router: "" }, armed: true } : x)
          // (whether a poll would have answered the end: the take's caller has every element its end counts, `Order`;
          // its writer lost, decision 719, the loss's end given as a fence's is, `fenced`, for no promise will bring one: to a
          // touch (a call that does not stream, `touching`), or once every element before it is given)
          return { ...reply, ended: end !== null, ...(x.applied !== undefined ? { applied: appliedList(x.applied) } : {}), ...(x.writerLostAt !== undefined && (end !== null || touch === true) ? { fenced: x.end! } : {}) }
        }).pipe(Effect.orDie),
        // (a call no longer held, its caller having the end, is waited on by no one)
        // (`now`, from a producer that awaits this call, a function's worker: a caller that has already read enough has
        // room now, so what it has read is answered and nothing waits; else `null`, the wait kept for the caller's next
        // poll, which wakes the producer, as it does an actor, which triggers this)
        waitRoom: (w: { call?: string; now?: boolean; holder: string } & Waiting) => Effect.andThen(register(w.holder), Ref.modify(st, (x): readonly [string, InboxState] => {
          const n = x.read ?? 0, chars = x.readChars ?? 0
          if (w.now === true && w.wake !== "" && hasRoom(w.n - n, w.chars - chars, w.count, w.size)) return [JSON.stringify({ n, chars }), x]
          return ["null", withWaiting(x, w)]
        })),
        // (a function call's run, which its router fences: begun or refused, whichever comes first, the inbox's order
        // deciding; asked by the worker before it runs anything, and by the router, its reader, which closes it after)
        // (a run begun arms the mid-call bound, its begin the writer's first sign of life, `writerSeen`, decision 719:
        // every run a router fences is watched by its worker, which looks at the lease, `lease`)
        fence: ({ as }: { as: "begin" | "refuse" | "look" }) => Ref.modify(st, (x) => {
          const run = as === "look" ? x.run : x.run ?? (as === "begin" && x.opened === true ? "begun" : "refused")
          const arms = as === "begin" && run === "begun" && x.run === undefined
          return [{ refused: run === "refused", begun: run === "begun" }, as === "look" ? x : { ...x, run, ...(arms ? { writerSeen: Date.now() } : {}) }] as const
        }),
        // (the cancel's two halves, in this inbox's order: the second completes the worker's promise, `completeCancel`)
        cancelBy: ({ promise, holder }: { promise: string; holder: string }) => Effect.gen(function* () {
          yield* register(holder)
          const x = yield* Ref.updateAndGet(st, (y) => ({ ...y, cancel: { ...y.cancel, promise } }))
          if (x.cancel?.wanted === true) yield* completeCancel(promise)
        }),
        cancelCall: ({ holder }: { holder: string }) => Effect.gen(function* () {
          yield* register(holder)
          const x = yield* Ref.get(st)
          if (x.cancel?.wanted === true) return
          yield* Ref.set(st, { ...x, cancel: { ...x.cancel, wanted: true } })
          if (x.cancel?.promise !== undefined) yield* completeCancel(x.cancel.promise)
        }),
        // (its reader's release, its last word (Invariant Q): it makes no call to this inbox after; the later of it and the writer's `letGo` deletes this inbox)
        // (`unsent`: its reader did not send the call, or does not know it was sent and fenced it so that it never runs:
        // a slot no writer has said a word to is then freed now, no writer to wait for, decision 591; a writer that
        // comes later is refused there)
        close: ({ holder, unsent }: { holder: string; unsent?: boolean }) => Effect.gen(function* () {
          yield* register(holder)
          const x = yield* Ref.updateAndGet(st, (y) => ({ ...y, closed: true, readerFreed: true, ...(unsent === true && slotNow !== undefined && y.wrote !== true ? { writer: "released" } : {}) }))
          if (traced()) yield* Effect.log(`shem-golem: ${agentIdText(helper.inbox, x.handle)} is let go by its reader`)
          yield* closing
        }).pipe(Effect.orDie),
        open: ({ reader, holder }: { reader: string; holder: string }) => Effect.andThen(register(holder), Ref.update(st, (x) => x.reader !== undefined ? x : { ...x, reader })),
        // (its writer's release, its last word (Invariant Q), sent once its reader has closed this inbox or is gone, by
        // the writer's own watch: the later of it and the reader's `close` deletes this inbox)
        letGo: ({ holder, gone }: { holder: string; gone: boolean }) => Effect.gen(function* () {
          yield* register(holder)
          const x = yield* Ref.updateAndGet(st, (y) => ({ ...y, writer: "released", ...(gone ? { readerGone: true } : {}) }))
          if (traced()) yield* Effect.log(`shem-golem: ${agentIdText(helper.inbox, x.handle)} is let go by its writer${gone ? ", its reader gone" : ""}`)
          // (a record closes once its deadline has come and its readers have left too, step 2d)
          if (x.kept) return yield* recordClosing
          yield* closing
        }).pipe(Effect.orDie),
        // (the writer's look at its reader's lease (Invariant Q, the writer watches), judged as of now: a lease lapsed
        // fences the call (`lapsed`), and the writer interrupts it if it runs)
        // (from a function's worker, a run's watch, while the call runs: its sign of life, `writerSeen`, decision 719, which
        // arms the mid-call bound for a call no fence armed; its writer lost already, the call is fenced for it)
        // (and from an actor's agent, its writer, `writer`: its begin, and its heartbeat while it runs, decision 776)
        lease: ({ holder, writer }: { holder: string; writer?: boolean }) => Effect.gen(function* () {
          yield* register(holder)
          const now = Date.now()
          const was = yield* Ref.get(st), lapsedNow = lapsed(was, now)
          const alive = (isWorker(holder) || writer === true) && lapsedNow.run !== "refused" && lapsedNow.writerLostAt === undefined && (lapsedNow.end ?? null) === null && lapsedNow.heldEnd === undefined
          const x = alive ? { ...lapsedNow, writerSeen: now } : lapsedNow
          if (x !== was) yield* Ref.set(st, x)
          return { closed: x.readerFreed === true, fenced: x.keptUntil !== undefined || x.writerLostAt !== undefined, ended: x.end !== undefined && x.end !== null, keptUntil: x.keptUntil ?? null }
        }).pipe(Effect.orDie),
        // (as a look now finds it: a lease lapsed shows its fence, as of the lapse, `lapsed`, which every look applies the
        // same; shown, not stored, so a check's read changes nothing and never waits for a writer's look, leases.mjs's LS-1)
        held: ({ call }: { call: string }) => Effect.map(Ref.get(st), (x) => {
          const c: InboxState | undefined = call === "" ? lapsed(x, Date.now()) : undefined
          return JSON.stringify(c === undefined ? null : { read: c.read ?? 0, readChars: c.readChars ?? 0, lastPoll: c.lastPoll ?? 0, waits: c.waiting !== undefined,
            ...(c.keptUntil !== undefined ? { keptUntil: c.keptUntil, polledBefore: c.polledBefore ?? 0, interrupted: c.interrupted === true, ended: c.end !== undefined && c.end !== null } : {}),
            ...(c.writerSeen !== undefined ? { writerSeen: c.writerSeen } : {}), ...(c.writerLostAt !== undefined ? { writerLostAt: c.writerLostAt } : {}),
            ...(c.came?.failed !== undefined ? { failed: c.came.failed } : {}) })
        }),
        // (each placed by its index, an end held for it following the last, `Order`)
        pushAll: ({ values, at, holder }: { values: ReadonlyArray<string>; at: ReadonlyArray<number>; holder: string }) => Effect.andThen(register(holder), Ref.update(st, (x) => ({ ...placed(resumed(x), values, at), ...seenNow(x), ...(traced() ? { came: { polls: 0, ...x.came, pushes: [...x.came?.pushes ?? [], ...values.map(() => Date.now())] } } : {}) }))),
        // (an actor's answer to a sender's `~inwait`: what it has applied of that sender's elements, which only grows)
        applied: ({ s, n, holder }: { s: string; n: number; holder: string }) => Effect.andThen(register(holder), Ref.update(st, (x) => (x.applied?.[s] ?? 0) >= n ? x : { ...x, applied: { ...x.applied, [s]: n } })),
        // (for tests, traced only: holds this inbox's queue `millis`; a check asks for it with golem agent invoke)
        hold: ({ millis }: { millis: number }) => !traced() ? Effect.void : Effect.sleep(millis),
        // (for tests, traced only: a fenced call's time up now, as if `END_KEPT` had passed; its writer's next look at
        // the lease lets it go)
        timeUp: () => !traced() ? Effect.void : Ref.update(st, (x) => x.keptUntil === undefined || x.kept ? x : { ...x, keptUntil: Date.now() }),
        // (for tests, traced only, on a pool inbox given a call's handle: its slot freed under it, its generation bumped,
        // so its parties' next words are stale; fn-cancel's input-read-failed)
        drop: () => !traced() ? Effect.void : Ref.update(st, (x) => ({ ...x, freed: true })),
        // (for tests, traced only: a record's readers lapsed now, as past its deadline a lease after their last look,
        // its deadline itself untouched; receipt-retention-router-lapsed)
        lapse: () => !traced() ? Effect.void : Ref.update(st, (x) => x.kept ? { ...x, lapseAll: true } : x),
        // (a submitted invocation's record, made by its submitter, a registered holder, before its invocation is sent;
        // its end, from its keeper, once it is in)
        keep: ({ actor, key, method: m, retention: r, holder }: { actor: string; key: string; method: string; retention: number; holder: string }) =>
          Effect.andThen(register(holder), Ref.update(st, (x) => x.kept ? x : { ...x, kept: { actor, key, method: m, retention: r } })),
        // (the submitter's invocation not sent: its deadline its retention from now (one it may have reached after all
        // registers as the writer, and lets it go, before then), and no writer's release awaited)
        unsent: ({ holder }: { holder: string }) => Effect.gen(function* () {
          yield* register(holder)
          const now = Date.now()
          const before = yield* Ref.getAndUpdate(st, (x) => x.kept && x.keptUntil === undefined ? { ...x, unsent: true, keptUntil: now + x.kept.retention } : { ...x, unsent: true })
          if (before.kept && before.keptUntil === undefined) yield* expireAt(now + before.kept.retention)
        }).pipe(Effect.orDie),
        // (a record's end stamps its deadline, its retention on, and its waker is set for it (Invariant Q, step 2d: a
        // waker of its own sleeps until then and triggers `expire`; nothing is scheduled into the record))
        finish: ({ value, holder }: { value: string; holder: string }) => Effect.gen(function* () {
          yield* register(holder)
          const now = Date.now()
          // (the end, or held until every element it counts is in, `Order`, decision 462; the first end kept)
          const before = yield* Ref.getAndUpdate(st, (x) => x.end || x.heldEnd !== undefined ? x : { ...finished(resumed(x), value), ...(x.kept && x.keptUntil === undefined ? { keptUntil: now + (x.kept.retention ?? retention) } : {}) })
          if (!before.end && before.heldEnd === undefined && before.kept && before.keptUntil === undefined) yield* expireAt(now + (before.kept.retention ?? retention))
        }).pipe(Effect.orDie),
        // (a reader's first look, through the record's actor (Invariant Q, the judge's record design: a first look sent
        // straight here would be a first delivery from no holder), which registers the reader; past the deadline, none
        // for a new reader, on every provider alike (ticket 32); another method's record answered as itself, for the
        // caller to refuse, its reader not registered)
        admit: ({ from, actor, method: m, reader, holder }: { from: number; actor: string; method: string; reader: string; holder: string }) => Effect.gen(function* () {
          yield* register(holder)
          const now = Date.now()
          const x = yield* Ref.get(st)
          if (!x.kept || x.kept.actor !== actor) return noRecord(false)
          if (x.expired === true || (x.keptUntil !== undefined && x.keptUntil <= now)) return noRecord(true)
          if (x.kept.method !== m) return { kept: x.kept, elements: [], end: null, until: null, past: false }
          const r = JSON.parse(reader) as Holder
          if (!(x.holders ?? []).some((y) => y.holder.id === r.id)) {
            const held = heldBy(r)
            yield* Ref.update(st, (y) => ({ ...y, holders: [...(y.holders ?? []), held] }))
          }
          // (admitted again after it left: held again, until it leaves again)
          const y = yield* Ref.updateAndGet(st, (y) => ({ ...y, readers: { ...y.readers, [r.id]: now }, left: (y.left ?? []).filter((l) => l !== r.id), lapsedReaders: (y.lapsedReaders ?? []).filter((l) => l !== r.id) }))
          // (its writer silent past the mid-call bound: this look answered the loss, kept nowhere, `recordSeen`)
          return looked(recordSeen(y, now), from)
        }).pipe(Effect.orDie),
        // (an admitted reader's later look, its lease renewed; past the deadline, one whose lease has lapsed (no look
        // for `CALLER_LEASE`) is let go as a reader: the record is gone for it, as on every provider, and its agent
        // still held until it leaves)
        attach: ({ from, holder }: { from: number; holder: string }) => Effect.gen(function* () {
          const now = Date.now()
          const id = (JSON.parse(holder) as Holder).id
          const x = yield* Ref.get(st)
          // (no record kept: this look made the agent, an empty record (a handle never kept, or a record already
          // deleted), or found one so made. The looker is registered as a holder (P2) and as one of its lookers: the
          // `leave` its reader sends after this answer (`gone`, the port's; `close`, a router's) is its last word,
          // and the empty record closes there once every looker has left or is away (`emptyClosing`), never on the
          // first leave alone, so that a second look under way is not cut off by the deletion (G32))
          if (!x.kept) {
            yield* register(holder)
            yield* Ref.update(st, (y) => (y.lookers ?? []).includes(id) ? y : { ...y, lookers: [...(y.lookers ?? []), id] })
            return noRecord(false)
          }
          const last = x.readers?.[id]
          if (last === undefined || (x.lapsedReaders ?? []).includes(id)) return noRecord(false)
          if ((x.keptUntil !== undefined && now >= x.keptUntil && now - last >= CALLER_LEASE) || x.lapseAll === true) {
            // (gone for it: the reader, told so, looks no more and sends its `leave`, its last word, after this answer
            // (the port's `gone`, a router's `close`), and the record, which still holds it until then, closes there,
            // never inside this awaited look (G38). Not a `leave` of the record's own: Golem refuses an agent's RPC to
            // itself ("RPC calls to the same agent are not supported"), and the record trapped and Failed (72ccb77b).
            // Ticket 32's 04:05Z run: a record whose reader lapsed after its `expire` and never left was kept for good)
            yield* Ref.update(st, (y) => ({ ...y, lapsedReaders: [...new Set([...(y.lapsedReaders ?? []), id])] }))
            return noRecord(false)
          }
          return looked(recordSeen(yield* Ref.updateAndGet(st, (y) => ({ ...y, readers: { ...y.readers, [id]: now } })), now), from)
        }).pipe(Effect.orDie),
        // (a look by a router that reads no element and is no reader (the calls listing, a cancel): the record and its
        // end, nothing registered, so nothing to release; past the deadline, none (`past`), as on every provider. An
        // empty agent, made by this look (the record deleted since its looker found it), registers its looker as attach
        // does, and its looker sends the `leave` that closes it (`peekRecord`): never a close inside this awaited look)
        peek: ({ holder }: { holder: string }) => Effect.gen(function* () {
          const x = yield* Ref.get(st)
          if (!x.kept) {
            const id = (JSON.parse(holder) as Holder).id
            yield* register(holder)
            yield* Ref.update(st, (y) => (y.lookers ?? []).includes(id) ? y : { ...y, lookers: [...(y.lookers ?? []), id] })
            return noRecord(false)
          }
          if ((x.keptUntil !== undefined && Date.now() >= x.keptUntil) || x.lapseAll === true) return noRecord(true)
          return looked(recordSeen(x, Date.now()), Number.MAX_SAFE_INTEGER)
        }).pipe(Effect.orDie),
        // (an admitted reader's release, its last word (Invariant Q), sent once its looks have ended; or a router's, as
        // its request ends)
        leave: ({ holder }: { holder: string }) => Effect.gen(function* () {
          yield* register(holder)
          const id = (JSON.parse(holder) as Holder).id
          yield* Ref.update(st, (x) => ({ ...x, left: [...new Set([...(x.left ?? []), id])] }))
          yield* recordClosing
          yield* emptyClosing
        }).pipe(Effect.orDie),
        // (its deadline, from its waker (Invariant Q, the coordinator's ruling, point 2): it closes once its writer and
        // its readers have released it)
        expire: ({ holder }: { holder: string }) => Effect.gen(function* () {
          yield* register(holder)
          yield* Ref.update(st, (x) => ({ ...x, expired: true }))
          yield* recordClosing
        }).pipe(Effect.orDie),
        // (the actor's watch on a re-attached router (by its agent id): its lease lapsed, or it has left)
        attached: ({ holder, router }: { holder: string; router: string }) => Effect.gen(function* () {
          yield* register(holder)
          const x = yield* Ref.get(st)
          const last = x.readers?.[router]
          return { lapsed: last !== undefined && Date.now() - last >= CALLER_LEASE, left: last === undefined || (x.left ?? []).includes(router) }
        }).pipe(Effect.orDie),
        // (a free slot for a call, its reader the caller, decision 591: the one held for the handle already, if any (a
        // claim Golem made again), else the lowest free one, at its generation; every slot held: those whose reader has
        // ended with no word from a writer are freed first, `sweepUnwritten`; none free then, none)
        // (`input`: a function call's input slot (F2), no inbox: its reader and writer words already said, so it is freed
        // by its own gate, `closingInput`)
        claim: ({ handle, reader, holder, input }: { handle: string; reader: string; holder: string; input?: boolean }) => Effect.gen(function* () {
          const find = (x: InboxState) => {
            const slots = x.slots ?? {}
            for (const [i, held] of Object.entries(slots)) if (held.call?.handle === handle) return { i: Number(i), gen: held.gen, again: true }
            for (let i = 0; i < pool.slots; i++) if (slots[String(i)]?.call === undefined) return { i, gen: slots[String(i)]?.gen ?? 0, again: false }
            return undefined
          }
          const inc = (yield* incarnate).incarnation!
          let got = find(yield* Ref.get(st))
          if (got === undefined) { yield* sweepUnwritten; got = find(yield* Ref.get(st)) }
          if (got === undefined) return {}
          if (got.again) return { inc, i: got.i, gen: got.gen }
          const call: InboxState = { handle, elements: [], lastPoll: 0, watch: null, armed: false, interrupted: false, closed: false, checks: 0, writer: "open", reader, opened: true, claimedAt: Date.now(),
            ...(input === true ? { input: { elements: [] }, writer: "released" as const, closed: true, readerFreed: true } : {}) }
          const at = { inc, i: got.i, gen: got.gen }
          yield* Ref.update(st, (x) => ({ ...x, slots: { ...x.slots, [String(at.i)]: { gen: at.gen, call } } }))
          yield* viaSlot("claim", { ...at, handle }, () => register(holder))
          return at
        }).pipe(Effect.orDie),
        stale: () => Effect.map(Ref.get(st), (x) => x.staleSeen ?? []),
        // (a worker pool's claim agent, decision 598: its slots are its own state's `workers`, apart from its inbox
        // slots; each worker runs one call at a time, its run's address the slot's (claim agent, incarnation, index,
        // generation) and the worker's incarnation as last heard)
        wClaim: ({ handle, name, kind, replyTo }: { handle: string; name: string; kind: "actor" | "function"; replyTo: string }) => Effect.gen(function* () {
          const whole = yield* incarnate
          poolName = whole.handle
          const inc = whole.incarnation!, slots = whole.workers ?? {}
          for (const [i, w] of Object.entries(slots)) if (w.call?.handle === handle) return { inc, i: Number(i), gen: w.gen, winc: w.call.winc, r: w.r ?? 0, ...(lastRun(w) ? { last: true } : {}) }
          const j = Number(whole.handle.slice(WORKER_POOL_NAME.length + 1))
          const size = Math.min(WORKER_SLOTS, pool.workers - j * WORKER_SLOTS)
          for (let i = 0; i < size; i++) {
            let w = slots[String(i)]
            if (w?.call !== undefined) continue
            // (its worker may still be in its last call's invocation (G52, `WORKER_CLOSE`): claimed only once Golem says
            // it is idle or gone, else passed by; past the bound, retired, the slot on a fresh name, the old one left)
            if (w?.closing !== undefined) {
              const worker = agentIdText(helper.fn, workerIdOf(j, i, w.r ?? 0))
              const status = yield* Effect.orElseSucceed(Effect.map(metaOf(undefined, worker), (m) => m === undefined ? "gone" : String(m.status)), () => "unread")
              const { closing: endedAt, ...rest } = w
              if (status === "idle" || status === "gone") w = rest
              else if (Date.now() - endedAt < WORKER_CLOSE) continue
              else {
                const text = `${worker}, worker slot ${i} of ${agentIdText(helper.inbox, whole.handle)}, still ${status} ${Date.now() - endedAt} ms after its last call ended (over ${WORKER_CLOSE} ms): left, its slot moved to ${workerIdOf(j, i, (w.r ?? 0) + 1)}`
                yield* Effect.logWarning(`shem-golem: worker-left: ${text}`)
                yield* Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "worker-left" }), (c: any) => c.record.trigger({ at: Date.now(), agent: agentIdText(helper.inbox, whole.handle), text }))).pipe(Effect.ignore)
                w = { gen: w.gen, r: (w.r ?? 0) + 1 }
              }
              const freed = w
              yield* Ref.update(st, (x) => ({ ...x, workers: { ...x.workers, [String(i)]: freed } }))
            }
            const gen = w?.gen ?? 0, winc = w?.winc ?? ""
            yield* Ref.update(st, (x) => ({ ...x, workers: { ...x.workers, [String(i)]: { ...w, gen, call: { handle, name, kind, replyTo, claimedAt: Date.now(), winc } } } }))
            yield* watchWorkers(whole.handle)
            return { inc, i, gen, winc, r: w?.r ?? 0, ...(w !== undefined && lastRun(w) ? { last: true } : {}) }
          }
          return {}
        }),
        wBegin: ({ inc, i, gen, winc, handle }: { inc: string; i: number; gen: number; winc: string; handle: string }) => Effect.gen(function* () {
          const whole = yield* incarnate
          poolName = whole.handle
          const w = whole.workers?.[String(i)]
          const why = inc !== whole.incarnation ? `incarnation ${inc}, not this claim agent's ${whole.incarnation}`
            : w?.call === undefined || w.gen !== gen || w.call.handle !== handle ? `generation: the slot ${w?.call === undefined ? `free at generation ${w?.gen ?? 0}` : `held by ${w.call.handle} at generation ${w.gen}`}`
            : w.call.began !== undefined ? (w.call.by === winc ? undefined : `incarnation ${winc}: begun by ${w.call.by}`)
            : w.call.winc !== "" && w.call.winc !== winc ? `incarnation ${winc}, not the worker ${w.call.winc} its address named`
            : undefined
          if (why !== undefined) {
            yield* workerStale("wBegin", i, gen, handle, why)
            return { ok: false, why }
          }
          if (w!.call!.began === undefined) yield* Ref.update(st, (x) => ({ ...x, workers: { ...x.workers, [String(i)]: { ...w!, gen, winc, call: { ...w!.call!, began: Date.now(), by: winc } } } }))
          return { ok: true }
        }),
        wDone: ({ inc, i, gen, handle }: { inc: string; i: number; gen: number; handle: string }) => freeWorker("wDone", inc, i, gen, handle, false),
        wUnsent: ({ inc, i, gen, handle }: { inc: string; i: number; gen: number; handle: string }) => freeWorker("wUnsent", inc, i, gen, handle, true),
        // (a worker's sign of life while it runs an actor's call (ticket 146, decision 776's for a call whose caller is an
        // actor, which has no inbox to hold it): kept on its slot if the slot still holds that run, begun, at that
        // generation; else nothing, a beat of a run its slot has ended)
        wBeat: ({ i, gen }: { i: number; gen: number }) => Effect.gen(function* () {
          const whole = yield* incarnate
          poolName = whole.handle
          const w = whole.workers?.[String(i)]
          if (w?.call === undefined || w.gen !== gen || w.call.began === undefined) return
          yield* Ref.update(st, (x) => ({ ...x, workers: { ...x.workers, [String(i)]: { ...w, call: { ...w.call!, seen: Date.now() } } } }))
        }),
        // (a worker remade since its slot heard of it (deleted by hand): the run its slot holds was addressed to, or run
        // by, the worker that is gone, so it is ended by name; the slot keeps the incarnation now there)
        wSeen: ({ i, winc }: { i: number; winc: string }) => Effect.gen(function* () {
          const whole = yield* incarnate
          poolName = whole.handle
          const w = whole.workers?.[String(i)]
          const c = w?.call
          if (c !== undefined && (c.began !== undefined ? c.by !== winc : c.winc !== "" && c.winc !== winc))
            return yield* endWorkerCall(i, c.began !== undefined
              ? unconfirmedExit("function", c.name, `its worker, ${workerIdOf(claimIndex(), i, w!.r ?? 0)}, was deleted during its run and made again`)
              : notStartedExit("function", c.name, `its worker, ${workerIdOf(claimIndex(), i, w!.r ?? 0)}, was deleted before it began the run`), winc)
          if (w !== undefined && c === undefined) yield* Ref.update(st, (x) => ({ ...x, workers: { ...x.workers, [String(i)]: { ...w, winc } } }))
        }),
        // (each held slot looked at: a run begun whose worker Golem no longer has (deleted by hand) ends `Unconfirmed`, by
        // name; a run not begun within `WORKER_BEGIN` ends `NotStarted`; each slot freed, its generation risen, so a run
        // that comes later is refused. Scheduled every `WATCH_PACE` while a slot is held; never deleted, so its
        // schedules are sound, decision 591)
        wWatch: () => Effect.gen(function* () {
          const whole = yield* incarnate
          poolName = whole.handle
          yield* Ref.update(st, (x) => ({ ...x, workersDue: undefined }))
          const left: Array<{ readonly inboxType: string; readonly inbox: string; readonly reader: string }> = []
          for (const r of whole.releasing ?? []) if (!(yield* releaseStep(r))) left.push(r)
          yield* Ref.update(st, (x) => ({ ...x, releasing: [...left, ...(x.releasing ?? []).slice((whole.releasing ?? []).length)] }))
          for (const [k, w] of Object.entries(whole.workers ?? {})) {
            const c = w.call, i = Number(k)
            if (c === undefined) continue
            const worker = workerIdOf(claimIndex(), i, w.r ?? 0)
            if (c.began !== undefined) {
              const there = yield* Effect.orElseSucceed(isThere(undefined, agentIdText(helper.fn, worker)), () => true)
              const silent = actorCalled(c) ? Date.now() - (c.seen ?? c.began) : 0
              if (!there) yield* endWorkerCall(i, unconfirmedExit("function", c.name, `its worker, ${worker}, was deleted during its run`), undefined)
              // (an actor's call, ticket 146: its worker silent past the mid-call bound, from its begin or its last beat,
              // is taken for lost, as `writerLost` takes a client's call's writer; its late end, at a risen generation, is
              // stale)
              else if (silent >= MID_CALL_BOUND) yield* endWorkerCall(i, unconfirmedExit("function", c.name, `its worker, ${worker}, gave no sign of life for ${Math.round(silent / 1000)} s, past the mid-call bound (${MID_CALL_BOUND / 1000} s): frozen in its run, or stopped and not back`), undefined)
            } else if (Date.now() - c.claimedAt > WORKER_BEGIN)
              yield* endWorkerCall(i, notStartedExit("function", c.name, `its worker, ${worker}, did not begin the run within ${WORKER_BEGIN} ms`), w.winc)
          }
          yield* watchWorkers(whole.handle)
        }),
        // (and its releases still to send, which a deploy's drain waits for, decision 670)
        workers: () => Effect.map(Ref.get(st), (x) => JSON.stringify({ incarnation: x.incarnation, workers: x.workers ?? {}, releasing: (x.releasing ?? []).length })),
        // (and, for a function call's input slot, how many elements its starter has sent to it and its run has taken:
        // the input bound's state, read by scripts/input-bound.mjs, ticket 111)
        slots: () => Effect.map(incarnate, (x) => JSON.stringify({ incarnation: x.incarnation, slots: Object.fromEntries(Object.entries(x.slots ?? {}).map(([i, h]) => [i, { gen: h.gen, ...(h.call === undefined ? {} : { handle: h.call.handle }), ...(h.call?.input === undefined ? {} : { input: { sent: (h.call.input.base ?? 0) + h.call.input.elements.length, taken: h.call.input.taken ?? 0 } }) }])) })),
        // (a function call's input slot, F2: what its starter sends, in order)
        inPush: ({ value, holder }: { value: string; holder: string }) => Effect.andThen(register(holder), Ref.update(st, (x) => x.input === undefined ? x : ({ ...x, input: { ...x.input, elements: [...x.input.elements, value] } }))),
        // (what its worker has read, before `from`, dropped: it reads in order. A read past all it was sent is refused by
        // name: what the worker read is no longer here, and the run ends naming it, input-read-failed)
        // (a slot freed under its run, or its pool inbox remade, answers stale, `viaSlot`: never a read past what it was sent)
        // (`taken`: what its run has taken, which its starter reads, `inTaken`: only grows)
        inRead: ({ from, taken, holder }: { from: number; taken?: number; holder: string }) => Effect.andThen(register(holder),
          Ref.modify(st, (y) => { const r = readFrom(y.input ?? { elements: [] }, from); return [{ elements: r.elements }, { ...y, input: taken !== undefined && taken > (r.kept.taken ?? 0) ? { ...r.kept, taken } : r.kept }] as const })),
        inTaken: ({ holder }: { holder: string }) => Effect.andThen(register(holder), Effect.map(Ref.get(st), (y) => ({ taken: y.input?.taken ?? 0 }))),
        // (the worker's last word: its call has ended, `starter` its starter, JSON, "" for none that calls this slot)
        inClose: ({ holder, starter }: { holder: string; starter: string }) => Effect.gen(function* () {
          yield* register(holder)
          yield* Ref.update(st, (x) => ({ ...x, input: { ...(x.input ?? { elements: [] }), closed: { starter } } }))
          yield* closingInput
        }),
        // (a durable starter's release, once it has handled the call's end: the gate's other half; `unsent`, its run
        // not sent, no close to come: freed now, and a run Golem queued all the same is refused here as stale)
        inRelease: ({ holder, unsent }: { holder: string; unsent?: boolean }) => Effect.gen(function* () {
          yield* register(holder)
          yield* Ref.update(st, (x) => { const i = x.input ?? { elements: [] }; return { ...x, input: { ...i, released: true, ...(unsent === true && i.closed === undefined ? { closed: { starter: "" } } : {}) } } })
          yield* closingInput
        })
      }
      // (each method given a slot runs on it, `viaSlot`; a test's `held`, `timeUp` or `drop` given a call's handle
      // (`call`) on a pool inbox runs on the slot that call holds now)
      const byCall = (k: string) => (input: any) => Effect.gen(function* () {
        const x = yield* Ref.get(st)
        const found = typeof input?.call === "string" && input.call !== "" ? Object.entries(x.slots ?? {}).find(([, h]) => h.call?.handle === input.call) : undefined
        if (found === undefined) return yield* plain[k]!(input)
        return yield* viaSlot(k, { inc: x.incarnation ?? "", i: Number(found[0]), gen: found[1].gen, handle: input.call }, () => plain[k]!({ ...input, call: "" }))
      })
      return {
        ...Object.fromEntries(Object.entries(plain).map(([k, f]) => [k,
          SLOTTED.has(k) ? (input: any) => input?.slot === undefined ? f(input) : viaSlot(k, input.slot, () => f(input))
          : k === "held" || k === "timeUp" || k === "drop" ? byCall(k) : f])),
        // (decision 669: an input of another protocol refused, one-way, so no caller hears it: a record's `expire` (an
        // old waker's), its expiry armed again from its own deadline, by a waker of this protocol; a claim agent's
        // `wWatch` (scheduled on the old code), its watch scheduled again)
        [ON_REFUSED]: (method: string) => Effect.gen(function* () {
          const x = yield* Ref.get(st)
          if (method === "expire" && x.kept && x.keptUntil !== undefined && x.expired !== true) yield* expireAt(x.keptUntil, true)
          if (method === "wWatch") {
            yield* Ref.update(st, (y) => ({ ...y, workersDue: undefined }))
            yield* watchWorkers(x.handle)
          }
        })
      }
    },
    snapshot: Snapshot.ref<InboxState>()
  } as never))
  /** Send a wire to an actor, from outside it (its agent's `deliver`; with `at`, one its agent keeps until then,
   *  `~later`), by `deliverTo` through this component's sender for the agent (`deliverText`, awaited, `startedBy` by
   *  `by`). A send that
   *  failed or was given up on with its sender holding it fails, its call's interrupt sent after it (`interruptAfter`);
   *  one to no such actor sends nothing more. */
  /**
   * A timed call's cancel (ticket 71), by where it is kept: an actor method's by its actor's agent, among its own timers
   * (decision 504: `cancelTimer`, atomic against its firing); a function's by its timed worker (`cancelTimed`, a record its `run` reads first, G55). Whether it was pending
   * and is now dropped. The target's agent is asked only once Golem's metadata says it is there (`isThere`, which makes
   * nothing): the id is the caller's, so no agent is made for one never kept (decision 503). `target`: an actor's key
   * canonical. A keeper of another protocol that refuses the cancel (an agent a deploy left on an earlier revision,
   * decision 566) fails it with its `ShemProtocolRefused`, which `Invocation.cancelTimer` dies with as `Unavailable`
   * (`refusalsTyped`, the provider's `at`), and the router's cancel route answers 503 (old-agent-skew-nested-refused;
   * mutants refusal-untyped, route-refusal-500).
   */
  const cancelKept = (target: TimerTarget, timer: string): Effect.Effect<boolean, unknown> => Effect.gen(function* () {
    if ("fn" in target) {
      const handle = timedHandleOf(timer)
      if (handle === undefined || !(yield* isThere(undefined, agentIdText(helper.fn, timerAgentOf(timer))))) return false
      return (yield* Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle: timerAgentOf(timer) }), (c: any) => c.cancelTimed({ name: target.fn, handle })))) as boolean
    }
    const agentKeyOf = agentKey(target.actor, target.key)
    if (!(yield* isThere(target.actor, agentIdText(agentName(target.actor), agentKeyOf)))) return false
    return (yield* Effect.scoped(Effect.flatMap(agentOf(target.actor).client.get({ key: agentKeyOf }), (c: any) => c.cancelTimer({ timer, method: target.method })))) as boolean
  }) as Effect.Effect<boolean, unknown>
  /** The worker of the timed function call kept under timer `timer` (`t-...`): `ft-` and the timer's id, so `ft-t-...`, never
   *  a call run now's worker (`ft-` and a fresh key); none for an id no timer has. */
  const timedHandleOf = (timer: string): string | undefined => timer.startsWith("t-") ? `ft-${timer}` : undefined
  /** The timer agent that keeps the timed call under timer `timer` (decision 599): `timers-<i>`, by its id's hash, one
   *  of `TIMER_AGENTS`, a function worker never deleted. */
  const timerAgentOf = (timer: string): string => `timers-${parseInt(sha256(timer).slice(0, 8), 16) % TIMER_AGENTS}`
  /**
   * A timed function call kept (decision 504's function half): its worker, named by a fresh timer (`timedHandleOf`),
   * made and armed with the call (awaited), then its own `run` scheduled by Golem at `at`. `call`: the call's wire but
   * its handle; `holder`: the keeper, as the run's starter. The timer's id. The worker is never deleted (`ShemFunction`).
   */
  const keepTimed = (call: Record<string, unknown>, at: number, holder: Holder): Effect.Effect<string, unknown> => Effect.scoped(Effect.gen(function* () {
    const timer = timerIdOf()
    const handle = timedHandleOf(timer)!
    const wire = toJson({ ...call, handle, timed: true, holder })
    const when = Math.max(Math.ceil(at), 0)
    const worker = yield* ShemFunction.client.get({ handle: timerAgentOf(timer) })
    yield* worker.arm({ at: when, wire })
    // (one line: the q-gate's rule 4 reads the schedule's target, a timed call's timer agent, from it)
    yield* worker.run.schedule(when, { wire })
    return timer
  })) as Effect.Effect<string, unknown>
  /** Decision 669: a timer agent's due calls' runs scheduled again into it, now, by this protocol (its `ON_REFUSED`, on
   *  refusing a `run` of another protocol scheduled on the old code): a scheduled invocation, which Golem accepts into
   *  the agent itself, into a timer agent, never deleted (as `keepTimed`'s). */
  const rearmTimed = (agent: string, wires: ReadonlyArray<string>, at = Date.now()): Effect.Effect<void, unknown> => Effect.scoped(Effect.gen(function* () {
    const worker = yield* ShemFunction.client.get({ handle: agent })
    for (const wire of wires) yield* worker.run.schedule(at, { wire })
  })) as Effect.Effect<void, unknown>
  // (`timer`: a timed call's id, kept with it by its actor, decision 504: what its cancel names)
  const sendWire = (actor: string, key: string, wire: Wire, by: StartBy, at?: number, cache?: TargetMemo, timer?: string): Effect.Effect<void, unknown> => Effect.gen(function* () {
    const sent = yield* Effect.exit(deliverTo(cache, actor, key, at === undefined ? toJson(wire) : later(at, toJson(wire), timer), by, true))
    if (Exit.isSuccess(sent)) return
    // (failed, or given up on with its sender holding it: the call's interrupt, after it; for an invocation never sent,
    // an end the actor ignores. None for a wire to no such actor, which nothing holds)
    const none = Cause.findErrorOption(sent.cause)
    if (at === undefined && !(Option.isSome(none) && none.value instanceof NoSuchActor) && (wire.t === "invoke" || (wire.t === "element" && !wire.toCaller))) yield* interruptAfter(actor, key, wire.handle)
    return yield* Effect.failCause(sent.cause)
  }) as Effect.Effect<void, unknown>
  /** A call whose invoke or element its sender gave up on, its sender for the agent holding it (`deliverText`): its
   *  interrupt goes to that sender too, after it, so that the actor hears it after whatever of the call the sender
   *  still sends, never before (an end before its invocation is ignored, and the invocation then ran unended). Asked
   *  of Golem's scheduler, which hands it to the sender within a round (about 2 s), not awaited: an awaited send would
   *  wait behind the one held, and one given up on while still queued is cancelled by Golem. */
  const interruptAfter = (actor: string, key: string, handle: string): Effect.Effect<void> => Effect.suspend(() => {
    const agent = agentKey(actor, key)
    return Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(`${actor}/${agent}`) }), (c: any) =>
      c.deliver.schedule(Date.now(), { actor, key: agent, wire: wireTo(actor, key, toJson({ t: "end", handle, toCaller: false })) }))) as Effect.Effect<void, unknown>
  }).pipe(Effect.catchCause((cause) => Effect.logError(`could not interrupt ${actor}/${key}'s ${handle} after a send given up on: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  /** Send this text to an actor's agent's `deliver` now, through this component's sender for the agent (`Sender`):
   *  awaited, `startedBy` by `by`. A trigger's host call holds its sender until Golem has dispatched it, and Golem's
   *  interrupt does not end that wait (an awaited call's dispatch it races against its interrupt, a trigger's not), so
   *  sent from here a dispatch Golem does not end held the router, the watcher or the worker sending it for good; held
   *  so, the sender is, and the send fails `NotStarted`, `sent` (the sender may yet send it, after what it holds and
   *  before what comes after). A send given up on so ends its call, at its sender's caller: nothing more of the call is
   *  sent but its interrupt, which the sender sends after it (README, Behaviour worth knowing). A schedule is a request
   *  to Golem's scheduler, not a dispatch, and is not sent so. */
  // (for tests, traced only: a text that says `x-shem-test-stall-deliver` is never handed to the sender, as if it held
  // it, router-deliver-stall)
  /** A function call's run (its wire's text) sent to its new worker `handle` by this component's sender for it
   *  (`Sender`'s `run`, a trigger), awaited here: the caller can give up on it, and Golem never retries it into a
   *  deleted agent, as it would an awaited call to the worker itself (G38). Fails with why it could not be sent. */
  const sendRun = (handle: string, wire: string): Effect.Effect<void, unknown> =>
    Effect.flatMap(Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(`run/${handle}`) }), (c: any) => c.run({ handle, wire }))) as Effect.Effect<string, unknown>,
      (failed) => failed === "" ? Effect.void : Effect.fail(new Error(failed)))
  const deliverText = (actor: string, key: string, text: string, by: StartBy): Effect.Effect<void, unknown> => Effect.suspend(() => {
    const agent = agentKey(actor, key)
    const send: Effect.Effect<void, unknown> = traced() && text.includes("x-shem-test-stall-deliver") ? Effect.never
      : Effect.flatMap(Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(`${actor}/${agent}`) }), (c: any) => c.deliver({ actor, key: agent, wire: text }))) as Effect.Effect<string, unknown>,
        // (an agent Golem has left Failed: `SendFailed`'s `agentFailed`, typed for the caller, ticket 489)
        (failed) => failed === "" ? Effect.void : Effect.fail(new SendFailed(failed, actor, key)))
    return Effect.catch(startedBy("actor", actor, send, by),
      (e) => Effect.fail(e instanceof NotStarted ? new NotStarted({ kind: e.kind, name: e.name, sent: true }) : e))
  })
  /**
   * A wire (its JSON) to an actor's agent, so that no agent is ever made that holds no actor (Invariant R): an agent of
   * an id that is not a creation's is never reached by a call, since Golem makes the agent a call reaches, and one made
   * so, deleted, fails for good the durable caller whose call to it is made again when Golem replays it (ticket 32).
   * The agent's metadata is read first (`targetOf`, a host call: no agent made); one there gets the wire at once, as
   * an `init` (a creation, which makes it) and an argument id's first wire (which starts its actor) do, its key spelled
   * as its definition spells it (an actor type this component does not know: its JSON sorted). A wire to any other agent not there is sent to no one, and this fails, as a wire Golem
   * refuses does: there is no such actor. Each agent the metadata shows there is noted in `cache`, given by a sender
   * that persists it.
   *
   * No relay (Invariant Q, step 2f): such a wire once went through its component's reaper (`forward`), which looked
   * again. A creation is in its agent's metadata once its `init`'s trigger has returned (DR-2, also during a deploy),
   * so a sender that learnt an id after its creation finds it there; only a send not ordered after the creation can
   * miss it, which the relay's later look did not rule out either.
   */
  // (a metadata that cannot be read: the wire sent at once, as before Invariant R, and that said)
  // (traced only, a key marked `x-shem-test-send-hold-<ms>`: the sender waits that long once it has read the agent
  // absent, before it fails, so a check can stop it there, DR-5: in a durable sender only, as an ephemeral one may not
  // wait 60 s, G27)
  // (`viaSender`: sent by this component's sender for the agent, `deliverText`, bounded by `by`: a caller outside the
  // actor, decision 498; else by this agent's own trigger, an actor's to another, in its turn's order)
  // (a creation, or an argument id's first wire, has the agent made first by the creator, `ensureMade`, so that no
  // wire makes it with its sender's variables, decision 500)
  const deliverTo = (cache: TargetMemo | undefined, actor: string, given: string, json: string, by: StartBy, viaSender = false): Effect.Effect<void, unknown> => Effect.gen(function* () {
    const key = respelled(known.get(actor) as never, given)
    const direct = (viaSender ? deliverText(actor, key, wireTo(actor, key, json), by) : Effect.scoped(Effect.gen(function* () {
      const target = yield* agentOf(actor).client.get({ key: agentKey(actor, key) })
      yield* target.deliver.trigger({ wire: wireTo(actor, key, json) })
    }))) as Effect.Effect<void, unknown>
    // (an argument key starts its actor whether or not this component has the type's definition: one hosted elsewhere
    // and not in `remote` is spelled as its JSON sorted, `respelled`, and its agent hands a wire on to the agent its
    // definition spells, then goes. Not only a known type's: the relay that sent the rest on went in step 2f, and
    // `cross-component` then answered -1, ticket 32's first server run)
    const creates = key.startsWith("arg:") || (() => { try { return (JSON.parse(json) as { readonly t?: unknown }).t === "init" } catch { return false } })()
    if (creates) return yield* Effect.andThen(ensureMade(actor, key, true, by), direct)
    const t = yield* Effect.exit(targetOf(cache, actor, key))
    if (Exit.isFailure(t)) {
      yield* Effect.logError(`could not read whether ${actor}/${key} exists, so the wire is sent at once: ${Cause.pretty(t.cause)}`)
      return yield* direct
    }
    if (t.value._tag === "present") return yield* direct
    const hold = traced() ? /x-shem-test-send-hold-(\d+)/.exec(key) : null
    if (hold !== null) yield* Effect.sleep(Duration.millis(Number(hold[1])))
    return yield* Effect.fail(new NoSuchActor(`no wire sent to ${actor}/${key}: no such actor`))
  }) as Effect.Effect<void, unknown>
  /**
   * Whether an actor's agent exists, and on which revision: read from its metadata (`getAgentMetadata`, a host call,
   * recorded: it makes no agent and calls none, so no replay of it can fail its caller, ticket 32), through `cache`
   * when given. A cache keeps present agents only, by actor and key, each with the latest revision known (a lower
   * bound: an agent only ever moves to a later one), at most `TARGETS_KEPT`, the earliest kept dropped first; an
   * absent one is read again each time (its creation may come). A cache lives where its agent's state is persisted
   * (an actor's state, snapshotted), or in memory in an agent Golem recovers by replaying all of it: one in memory
   * only, in an agent restored from a snapshot, would skip a read its replay makes, and the replay would diverge.
   */
  // (an actor type no component hosts: absent)
  const targetOf = (cache: TargetMemo | undefined, actor: string, key: string): Effect.Effect<Target> => Effect.gen(function* () {
    const name = JSON.stringify([actor, agentKey(actor, key)])
    const c = cache === undefined ? undefined : yield* cache.read
    const hit = c?.known[name]
    if (hit !== undefined) return { _tag: "present", revision: hit } as Target
    let componentId: ComponentIdOf | undefined
    if (hosted.has(actor) && process.env.GOLEM_COMPONENT_ID !== undefined) componentId = { uuid: uuidOf(process.env.GOLEM_COMPONENT_ID) }
    else componentId = (yield* Reflection.getAgentType(agentName(actor)))?.implementedBy
    if (componentId === undefined) return { _tag: "absent" } as Target
    const meta = yield* Agents.getAgentMetadata({ componentId, agentId: agentIdText(agentName(actor), agentKey(actor, key)) } as never)
    if (meta === undefined) return { _tag: "absent" } as Target
    const revision = Number(meta.componentRevision)
    if (cache !== undefined) yield* noteRevision(cache, actor, key, revision)
    return { _tag: "present", revision } as Target
  }).pipe(Effect.orDie) as Effect.Effect<Target>
  /** Whether an actor's agent is there and Golem has left it Failed (its status read from its metadata, a host call that
   *  makes no agent, as `targetOf` reads it): an invocation of it failed, and Golem runs none of its invocations until
   *  an operator reverts or updates it (ticket 489). A read that fails is not a failure of the agent: false. */
  const actorAgentFailed = (actor: string, key: string): Effect.Effect<boolean> => Effect.gen(function* () {
    let componentId: ComponentIdOf | undefined
    if (hosted.has(actor) && process.env.GOLEM_COMPONENT_ID !== undefined) componentId = { uuid: uuidOf(process.env.GOLEM_COMPONENT_ID) }
    else componentId = (yield* Reflection.getAgentType(agentName(actor)))?.implementedBy
    if (componentId === undefined) return false
    const meta = yield* Agents.getAgentMetadata({ componentId, agentId: agentIdText(agentName(actor), agentKey(actor, key)) } as never)
    return (meta as { readonly status?: unknown } | undefined)?.status === "failed"
  }).pipe(Effect.catchCause(() => Effect.succeed(false))) as Effect.Effect<boolean>
  /** A present agent's revision noted in `cache` (only ever raised; a new entry the latest kept). */
  const noteRevision = (cache: TargetMemo, actor: string, key: string, revision: number): Effect.Effect<void> => Effect.gen(function* () {
    const name = JSON.stringify([actor, agentKey(actor, key)])
    const c = (yield* cache.read) ?? { rev: 0, known: {} }
    const was = c.known[name]
    if (was !== undefined && was >= revision) return
    const known = { ...c.known, [name]: revision }
    const names = Object.keys(known)
    for (let i = 0; names.length - i > TARGETS_KEPT; i++) delete known[names[i]!]
    yield* cache.write({ rev: c.rev, known })
  })
  /** A poll's `room` (`Waiting`): the producer that waited for room for what the caller of call `handle` holds, woken: an
   *  actor by a `~room` wire to its agent, a function's worker by completing the promise it awaits, each told what the
   *  caller has read. By the poller: an inbox calls no other agent. Both through this component's sender for it, by an
   *  awaited call, so the poller makes no host call that holds it, nor makes an agent: the senders are made by the
   *  deploy (ticket 145). A wake that fails is said; its inbox answers `room` again (`WAKE_AGAIN`). */
  // (`test`, traced only, a router's `x-shem-test-wake-hold: <ms>` and `x-shem-test-wake-fail-once`: the wake held that
  // long, or its send failed, as a wake slowed or lost: wake-paths.mjs)
  const wakeProducer = (handle: string, room: typeof Room.Type, test: { readonly hold?: number; readonly fail?: boolean } = {}): Effect.Effect<void> => Effect.suspend((): Effect.Effect<void, unknown> => {
    const w = JSON.parse(room.wake) as { readonly actor?: unknown; readonly key?: unknown; readonly promise?: unknown }
    const read = { n: room.n, chars: room.chars }
    let wake: Effect.Effect<void, unknown>
    if (typeof w.promise === "string") {
      const promise = w.promise
      wake = Effect.flatMap(Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(`room/${handle}`) }), (c: any) => c.complete({ promise, value: JSON.stringify(read) }))) as Effect.Effect<string, unknown>,
        (failed) => failed === "" ? Effect.void : Effect.fail(new Error(failed)))
    } else if (typeof w.actor === "string" && typeof w.key === "string") {
      const actor = w.actor, key = w.key
      // (in one wait, `ROUTER_WAIT`: an inbox wakes its producer for whichever reader polls it, a router or a waiter
      // among them; past it dropped and logged, decision 706)
      wake = deliverText(actor, key, wireTo(actor, key, JSON.stringify({ t: "~room", handle, ...read, p: PROTOCOL })), Date.now() + ROUTER_WAIT) as Effect.Effect<void, unknown>
    } else return Effect.void
    const sent = traced() && test.fail === true ? Effect.fail(new Error("an injected failure of a wake's send (x-shem-test-wake-fail-once)")) : wake
    return traced() && test.hold !== undefined && test.hold > 0 ? Effect.andThen(Effect.sleep(test.hold), sent) : sent
  }).pipe(Effect.catchCause((cause) => Effect.logError(`could not wake what waits for room for ${handle}'s caller: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  /** A function call's cancel (A.4): its worker's promise completed, which the worker awaits beside the run (`cancelOf`)
   *  and then interrupts it. Completed twice (the worker's own completion at its end, `releaseOwn`, came first) is
   *  nothing; any other failure is logged, and the call runs on to its end. */
  const completeCancel = (promise: string): Effect.Effect<void> => Effect.flatMap(Effect.exit(Agents.Promises.complete(fromJson(promise) as never, bytes(JSON.stringify({ cancelled: true })))), (e) =>
    Exit.isSuccess(e) || e.cause.reasons.some((r: any) => r.error?._tag === "PromiseAlreadyCompletedError") ? Effect.void
      : Effect.logError(`shem-golem: a function call's cancel could not be completed: ${Cause.pretty(e.cause)}`)) as Effect.Effect<void>
  /** Interrupt an invocation an outside caller made (its caller went away): an actor's (`actor`, `key`), or, for
   *  `actor` "" (no actor's name), a function call's (`key` its name), through the call's inbox (`handle`, its slot of
   *  a pool inbox of this component's, decision 591), whose `cancelCall` completes the promise its worker awaits for a cancel (A.4); the caller is the
   *  inbox's reader, one of its holders (Invariant Q). */
  // (`owner`: by the call's durable starter, a caller in a worker, whose calls to its inbox are `owned`; a router's
  // stop, the other, ends with its request)
  // (`by`, its caller's form: a router's or a waiter's stop `Date.now() + ROUTER_WAIT`, taken when it runs)
  const interrupt = (actor: string, key: string, handle: string, by: StartBy, owner = false): Effect.Effect<void> => (actor === ""
    ? Effect.flatMap(selfHolder, (h) => {
      const sent = Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (c: any) => c.cancelCall.trigger({ holder: JSON.stringify(h) })))
      return owner ? owned(agentIdText(helper.inbox, handle), sent) : sent
    })
    : sendWire(actor, key, { t: "end", handle, toCaller: false }, by)).pipe(
    Effect.catchCause((cause) => Effect.logError(`could not interrupt ${actor === "" ? `the call of ${key}` : `${actor}/${key}`}'s ${handle}: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  const uuidText = (u: { readonly highBits: bigint; readonly lowBits: bigint }) => {
    const hex = u.highBits.toString(16).padStart(16, "0") + u.lowBits.toString(16).padStart(16, "0")
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  const uuidOf = (text: string) => {
    const hex = text.replace(/-/g, "")
    return { highBits: BigInt(`0x${hex.slice(0, 16)}`), lowBits: BigInt(`0x${hex.slice(16)}`) }
  }
  /** A REST call to Golem (`cleanup`), bounded by `REST_TIMEOUT` and by `until` (a time): its status (0 for none, a
   *  timeout or a network error) and JSON body. A POST when it has a body, else a GET (or `method`). `path` is under
   *  `/v1/components/`, or under `/v1` if it starts with `/`. */
  const golemRest = (api: { readonly url: string; readonly token: string }, path: string, o: { readonly body?: unknown; readonly method?: string; readonly until?: number } = {}) =>
    Effect.promise(() => fetch(`${api.url.replace(/\/+$/, "")}/v1${path.startsWith("/") ? path : `/components/${path}`}`, {
      method: o.method ?? (o.body === undefined ? "GET" : "POST"),
      headers: { authorization: `Bearer ${api.token}`, ...(o.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
      signal: AbortSignal.timeout(Math.max(1, Math.min(REST_TIMEOUT, (o.until ?? Infinity) - Date.now())))
    }).then(async (r) => { const t = await r.text(); let json: any; try { json = JSON.parse(t) } catch { json = undefined }; return { status: r.status, json, text: t } },
      (e) => ({ status: 0, json: undefined as any, text: `${String(e)}${e?.cause !== undefined ? ` (cause: ${String(e.cause)})` : ""}` })))
  /** Whether Golem's REST API says the agent is not there: a 404, or the 400 "does not exist" Golem 1.6.4 answers for a
   *  deleted agent's oplog (its other routes answer 404; G44 in the bug package). */
  const agentGone = (r: { readonly status: number; readonly text: string }) => isAgentGone(r.status, r.text)
  /** A page of an agent's oplog through the REST API (`base`, its `…/workers/<name>`): its status, and its entries,
   *  each with a body (P4, `src/oplog-page.ts`): an entry the page omits for its size (over 1 MiB) is marked `omitted`,
   *  its type kept (`bodied`). Before, a reader that met one threw on `entry.type`, failing its helper's invocation for
   *  good (ticket 32's first server run, `client-api`: a worker's big entry). Golem's route for one entry alone answers
   *  404 (G40), so its body is not read. */
  const oplogPage = (api: { readonly url: string; readonly token: string }, base: string, from: number, count: number) => Effect.gen(function* () {
    const r = yield* golemRest(api, `${base}/oplog?count=${count}&from=${from}`)
    // (an agent not there reads as 404, whichever Golem answered, `agentGone`)
    if (r.status !== 200) return { status: agentGone(r) ? 404 : r.status, entries: [] as ReadonlyArray<OplogEntry> }
    const got: Array<PageEntry> = [...((r.json?.entries ?? []) as ReadonlyArray<PageEntry>)]
    // (a page Golem cut short at its response budget, read on to the last index asked for, `pageRest`; a part that
    // fails fails the page, so no reader takes a short page as whole)
    for (let rest = pageRest(from, count, got); rest !== undefined; rest = pageRest(from, count, got)) {
      const more = yield* golemRest(api, `${base}/oplog?count=${rest.count}&from=${rest.from}`)
      if (more.status !== 200) return { status: more.status === 404 ? 500 : more.status, entries: [] as ReadonlyArray<OplogEntry> }
      const next = (more.json?.entries ?? []) as ReadonlyArray<PageEntry>
      // (an empty part: the oplog ends there; one that does not go past what is read: refused, never read again)
      if (next.length === 0) break
      if (Math.max(...next.map((e) => e.oplogIndex)) < rest.from) return { status: 500, entries: [] as ReadonlyArray<OplogEntry> }
      got.push(...next)
    }
    return { status: 200, entries: bodied(got) as ReadonlyArray<OplogEntry> }
  })
  type OplogEntry = { readonly oplogIndex: number; readonly entry: Record<string, any> }
  /** A helper's holder: the agent that holds it, by its id (JSON, for Golem's host API), its component's id and its
   *  agent id as text (for the REST API), and whether it is durable (an ephemeral one, a router, never replays, and its
   *  oplog is archived, not served, once its request ends). `reads` and `absentOnly` are kept in the stored shape; no
   *  reader acts on them since decision 509 removed the mover. */
  type Holder = { readonly id: string; readonly component: string; readonly name: string; readonly durable: boolean; readonly reads: boolean; readonly absentOnly?: boolean }
  /** Whether an agent, read by Golem's host API, is in an invocation or may go on with one: what an ephemeral holder
   *  that has ended its request is not. */
  const busyStatus = (status: string | undefined) => status === "running" || status === "suspended" || status === "interrupted" || status === "retrying"
  /** The running agent as a holder of a helper (Invariant Q): its id, and whether it is durable (a record tells its
   *  readers apart by it, and judges one away by it, `readerAway`). */
  const selfHolder: Effect.Effect<Holder> = Effect.map(Agents.getSelfMetadata, (self: any) => ({
    id: toJson(self.agentId), component: uuidText(self.agentId.componentId.uuid), name: self.agentId.agentId,
    durable: !ephemeralTypes.some((t) => self.agentId.agentId.startsWith(`${t}(`)), reads: false
  })) as Effect.Effect<Holder>
  /** A holder of a helper, as the helper registers it at its first call: a record's readers are told apart by it
   *  (`recordClosing`). `from` is kept for the stored shape of agents an earlier revision made; it is not read. */
  type Held = { readonly holder: Holder; readonly from: number }
  /**
   * A helper's deletion of itself, from its closing invocation (decision 503): only where `deleteHelpers` is on, and
   * then at once, its own DELETE retried on a 500 (G17) `DELETE_TRIES` times; off, it is left (traced: listed in
   * `/~held` as kept). No proof of its holders' last word is read: deleting is safe only on a Golem with G32 and G38
   * fixed, which is what the switch waits for.
   */
  const selfDelete = (api: { readonly url: string; readonly token: string }, self: string) => Effect.gen(function* () {
    if (!deleting) return
    const path = `${process.env.GOLEM_COMPONENT_ID}/workers/${encodeURIComponent(self)}`
    for (let attempt = 0; ; attempt++) {
      const r = yield* golemRest(api, path, { method: "DELETE" })
      if (r.status === 200 || r.status === 404) return
      if (r.status !== 500 || attempt + 1 >= DELETE_TRIES) return yield* Effect.logError(`${self} could not delete itself (${r.status === 0 ? r.text : `${r.status} ${r.text.slice(0, 200)}`}): left`)
      yield* Effect.sleep(REAP_DELAY * 2 ** attempt)
    }
  }) as Effect.Effect<void>
  /** A holder as a helper registers it at its first call. */
  const heldBy = (holder: Holder): Held => ({ holder, from: 1 })
  /** Whether a record's reader is away for good: a router Golem has ended, or a durable reader Golem has no more
   *  (one failed is not: an operator may revert it). A failed read saying it is gone is away; any other is not, a
   *  permanent one logged once for this watch (`watch`; `told`, kept with it, whether it has, `endedBy`). */
  const readerAway = (reader: Holder, watch: string, told: boolean): Effect.Effect<{ readonly ended: boolean; readonly told: boolean }> => endedBy(`${watch}'s reader ${reader.id}`, Agents.getAgentMetadata(fromJson(reader.id) as never), (meta: any) =>
    reader.durable ? meta === undefined : routerEnded(meta), told, forkLogged) as unknown as Effect.Effect<{ readonly ended: boolean; readonly told: boolean }>
  /** The component's log of its routers' failures: each router is an ephemeral agent deleted when its request ends,
   *  its own log with it, so a router that answers 500 hands the cause here first. Keeps the latest `LOG_KEPT`, and
   *  how many it dropped: bounded, however many fail. */
  type LogState = { readonly entries: ReadonlyArray<{ readonly at: number; readonly agent: string; readonly text: string }>; readonly dropped: number; readonly probed?: string }
  /** `LogState`, as its snapshot keeps it. */
  const LogStateSchema = Schema.Struct({ entries: Schema.Array(Schema.Struct({ at: Schema.Number, agent: Schema.String, text: Schema.String })), dropped: Schema.Number, probed: Schema.optional(Schema.String) })
  /** For tests: a client of this component's log type with a method none has (`ShemLog.closingProbe`). */
  const AbsentLog: any = defineAgent({ name: helper.log, description: "A log, as a client with a method it lacks (tests only)", mode: "durable", id: { name: Schema.String },
    methods: { absent: method({ input: {}, success: Schema.Void, description: "No log has it" }) } })
  const ShemLog: any = helperAgent("log", {
    name: helper.log,
    description: "Keeps the latest causes of this component's routers' failed requests",
    mode: "durable",
    id: { name: Schema.String },
    // (a snapshot only for a deploy's move, a manual update (decision 669): never an automatic one, whose replay of its
    // inputs the protocol guard would refuse across a protocol change)
    snapshotting: Snapshot.define({ schema: LogStateSchema, policy: Snapshot.policy.manual }),
    methods: {
      record: method({ input: B.log.record, success: Schema.Void, description: "A router's failure: its cause, kept with the latest" }),
      keyProbe: method({ input: { millis: Schema.Number }, success: Schema.Void, description: "For tests, traced only: draws a fresh key, says it, sleeps, draws another and keeps both (scripts/fresh-key-replay.mjs)" }),
      keyBump: method({ input: {}, success: Schema.Number, description: "For tests, traced only: counts a bump in this instance's memory, outside the agent's state, and answers the count" }),
      closingProbe: method({ input: {}, success: Schema.Void, description: "For tests, only in a log named closing-probe-<run>: a closing call that fails, to a method no log has, through closingFailed, traced or not (test.sh's closing-none-failed, scripts/closing-log.mjs)" }),
      recentJson: method({ input: {}, success: Schema.String, description: "The same as recent, as JSON: read from the CLI, for a component whose router serves no log, untraced (test.sh's closing-none-failed)" }),
      probed: method({ input: {}, success: Schema.String, description: "For tests: the keys keyProbe kept, JSON, \"\" before" }),
      recent: method({ input: B.log.recent, success: Schema.Struct({ entries: Schema.Array(Schema.Struct({ at: Schema.Number, agent: Schema.String, text: Schema.String })), dropped: Schema.Number }), description: "The failures kept, the latest last, and how many were dropped" })
    }
  }).implement(steady({
    init: () => Ref.make<LogState>({ entries: [], dropped: 0 }),
    methods: (st: Ref.Ref<LogState>) => ({
      record: ({ at, agent, text }: { at: number; agent: string; text: string }) => Ref.update(st, (x) => {
        const entries = [...x.entries, { at, agent, text: text.slice(0, 8000) }]
        const over = Math.max(0, entries.length - LOG_KEPT)
        return { entries: entries.slice(over), dropped: x.dropped + over }
      }),
      // (a turn interrupted in its sleep and replayed from its oplog must draw the same first key as the original: the
      // one it said before the interrupt)
      keyProbe: ({ millis }: { millis: number }) => !traced() ? Effect.void : Effect.gen(function* () {
        const k1 = freshKey()
        // (with the other sources a key could come from, said and kept alike: the check reports whether Golem records them)
        const sources = { perf: performance.now(), now: Date.now(), uuid: crypto.randomUUID() }
        // (said on stdout, which Golem keeps in the oplog as it is said: the original's line stays, a replay's is not
        // written again)
        console.log(`shem-golem: key-probe first ${k1} sources ${JSON.stringify(sources)}`)
        yield* Effect.sleep(millis)
        const k2 = freshKey()
        // (and the bumps this instance has seen: fewer than before the interrupt says it was rebuilt from a snapshot)
        yield* Ref.update(st, (x) => ({ ...x, probed: JSON.stringify({ k1, k2, bumps: probeBumps, sources }) }))
      }).pipe(Effect.orDie),
      keyBump: () => Effect.sync(() => traced() ? ++probeBumps : 0),
      probed: () => Effect.map(Ref.get(st), (x) => x.probed ?? ""),
      // (to this log type's `absent`, which no revision implements: Golem refuses it, and closingFailed counts it; only
      // a probe's own log runs it, by its name, not by the trace, so that an untraced component's count is checked)
      closingProbe: () => !(process.env.GOLEM_AGENT_ID ?? "").includes('("closing-probe-') ? Effect.void : Effect.scoped(Effect.flatMap(AbsentLog.client.get({ name: "closing-probe-target" }), (c: any) =>
        c.absent.trigger({}))).pipe(Effect.catchCause((cause) => closingFailed(`${helper.log}("closing-probe-target")`, "closing-probe", cause))) as Effect.Effect<void>,
      recentJson: () => Effect.map(Ref.get(st), (x) => JSON.stringify({ entries: x.entries, dropped: x.dropped })),
      recent: () => Effect.map(Ref.get(st), (x) => ({ entries: x.entries, dropped: x.dropped }))
    }),
    snapshot: Snapshot.ref<LogState>()
  } as never))
  /** For tests: an agent whose deletion waits (an inbox for its writer, `deleteSelf`), noted in the log "held-back" ("held"), and again once it is let go
   *  ("freed"). */
  const heldBack = (agent: string, text: "held" | "freed") => Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "held-back" }), (c: any) => c.record.trigger({ at: Date.now(), agent, text }))).pipe(Effect.ignore) as Effect.Effect<void>
  /** A closing call (a release, a close, a leave, a let-go: a trigger toward a helper's closing gate) that failed:
   *  logged as an error, and counted in the log "closing-failed", traced or not (`/~log/closing-failed`, or its
   *  `recentJson` from the CLI), which the suites check is empty. Never swallowed: a gate that misses its call leaves its helper behind for good once deletion is
   *  on (the actor's card without `settle`, ticket 32's run on 88c2b070, left 35 input agents). */
  /** A forked fiber's failure, said (decision 584's ruling 3: no fiber nobody joins fails with no word): at error level,
   *  and kept in the component's log "fork-failed" (`POST /~log/fork-failed`, traced), naming the agent and what failed. */
  const forkFailed = (what: string, cause: Cause.Cause<unknown>): Effect.Effect<void> =>
    Effect.suspend(() => forkLogged(`${what}: ${Cause.pretty(cause).split("\n").slice(0, 3).join(" ")}`))
  /** A failure kept in the log `fork-failed` (and the agent's own log), by its text. */
  const forkLogged = (text: string): Effect.Effect<void> => Effect.andThen(Effect.logError(`shem-golem: ${text}`), forkKept(text)) as Effect.Effect<void>
  /** A failure's text written into the log `fork-failed`: a trigger, a host call that holds this agent's whole instance
   *  until Golem has dispatched it, and makes the log on its first use. */
  // (traced, a text that says `x-shem-test-log-block-<ms>`: the instance blocked that long first, as a slow host call
  // blocks it, wake-paths.mjs WP-5)
  const forkKept = (text: string): Effect.Effect<void> => Effect.suspend(() => {
    const block = traced() ? /x-shem-test-log-block-(\d+)/.exec(text) : null
    if (block !== null) { const until = Date.now() + Number(block[1]); while (Date.now() < until) { /* blocked */ } }
    return Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "fork-failed" }), (c: any) => c.record.trigger({ at: Date.now(), agent: process.env.GOLEM_AGENT_ID ?? "", text }))).pipe(
      Effect.catchCause((c) => Effect.logError(`shem-golem: could not keep a forked fiber's failure in the log: ${Cause.pretty(c).split("\n")[0]}`)))
  }) as Effect.Effect<void>
  /** A slow poll written into its log, ShemLog `poll-slow-<k>s`, `k` the power of two of whole seconds at or below it
   *  (each log keeps its latest `LOG_KEPT`, so the slowest is never pushed out by faster ones), for the measure of
   *  `POLL_BOUND`: a trigger, a host call that holds this agent's instance until Golem has dispatched it; a failure is
   *  ignored (traced only, a diagnostic). The logs are made by golem-server.mjs after its deploy. Written by a sender
   *  for a router (`handOffSlow`), never by the router. */
  const slowKept = (who: string, ms: number): Effect.Effect<void> =>
    Effect.ignore(Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: `poll-slow-${2 ** Math.floor(Math.log2(ms / 1000))}s` }),
      (c: any) => c.record.trigger({ at: Date.now(), agent: who, text: String(ms) })))) as Effect.Effect<void>
  /** A router's failure met while it holds a call: said at once, and handed off at once to a sender (its `keep`, by an
   *  awaited call forked aside), which writes it into the log `fork-failed`. Never written by the router: the write is a
   *  host call that holds its whole instance (and makes the log on its first use), and a router that does not poll for
   *  `CALLER_LEASE` has its call fenced as gone, live or not. Never kept in the router to write later: Golem cancels a
   *  router whose client has gone, before it could (ticket 145). A hand-off that fails is said. */
  // (`heldHandedOff`: how many this router has handed off, told to its call's inbox on each poll, traced only, `failed`:
  // its `held` says it, so wake-paths.mjs's WP-5 and WP-6 know a failure was met)
  let heldHandedOff = 0
  const heldFailed = (what: string, cause: Cause.Cause<unknown>): Effect.Effect<void> => Effect.suspend(() => {
    const text = `${what}: ${Cause.pretty(cause).split("\n").slice(0, 3).join(" ")}`
    heldHandedOff++
    const keep = Effect.flatMap(Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(`keep/${text}`) }), (c: any) => c.keep({ text }))) as Effect.Effect<string, unknown>,
      (failed) => failed === "" ? Effect.void : Effect.fail(new Error(failed))).pipe(
      Effect.catchCause((c) => Effect.logError(`shem-golem: a router's failure could not be handed to its sender for the log: ${Cause.pretty(c).split("\n")[0]}`)))
    return Effect.andThen(Effect.logError(`shem-golem: ${text}`), Effect.asVoid(Effect.forkDetach(keep)))
  })
  const closingFailed = (agent: string, what: string, cause: Cause.Cause<unknown>): Effect.Effect<void> =>
    Effect.andThen(Effect.logError(`shem-golem: ${what} to ${agent} failed: it is left (${Cause.pretty(cause).split("\n")[0]})`),
      Effect.flatMap(revisionOf(agent), (revision) =>
        Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "closing-failed" }), (c: any) => c.record.trigger({ at: Date.now(), agent, text: `${what} (revision ${revision})` }))).pipe(Effect.ignore))) as Effect.Effect<void>
  /** The revision an agent is on, as its metadata says (its component found by reflection on its type), or "unread":
   *  kept with a closing failure as it happens, so a check can tell a call to an agent the earlier Shem made by its
   *  revision even once the agent is gone (scripts/closing-log.mjs). Two host calls, made only on a failure. */
  const revisionOf = (agent: string): Effect.Effect<string> => Effect.gen(function* () {
    const registered = yield* Reflection.getAgentType(agent.slice(0, agent.indexOf("(")))
    if (registered === undefined) return "unread"
    const meta = yield* Agents.getAgentMetadata({ componentId: registered.implementedBy, agentId: agent } as never)
    return meta === undefined ? "unread" : String((meta as any).componentRevision)
  }).pipe(Effect.catchCause(() => Effect.succeed("unread"))) as Effect.Effect<string>
  type ComponentIdOf = { readonly uuid: { readonly highBits: bigint; readonly lowBits: bigint } }
  /** A wire due at `at`, as its actor's agent takes it now and keeps until then, a timer of its own (`~later`). */
  const later = (at: number, wire: string, id?: string): string => JSON.stringify({ t: "~later", at: Math.max(Math.ceil(at), 0), wire, p: PROTOCOL, ...(id === undefined ? {} : { id }) })
  /** Whether the actor an id names exists, as a provider's `start` answers for an id: an argument id always names one
   *  (its first wire starts it), a created id only once its creation has come (its agent says; one Golem cannot reach,
   *  of an actor type no component hosts, does not). */
  // (asked of its agent only once its metadata shows it there, so that asking makes no agent, Invariant R: an agent
  // Golem has not made holds no actor; one there may be a creation's that could not start, which its agent says)
  const exists = (actor: string, given: string): Effect.Effect<boolean> => given.startsWith("arg:") ? Effect.succeed(true)
    : Effect.gen(function* () {
      const key = respelled(known.get(actor) as never, given)
      if (key.startsWith("arg:")) return true
      if ((yield* targetOf(undefined, actor, key))._tag === "absent") return false
      return (yield* Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key: agentKey(actor, key) }), (target: any) => target.exists({})))) as boolean
    }).pipe(
      // (a refusal is not absence, decision 584: an actor of another protocol is there, and its caller hears it refused,
      // `Unavailable`, never "no such actor"; old-agent-skew-exists-refused, mutant refusal-as-absent)
      Effect.catchCause((cause) => {
        const refused = refusalIn(cause, { kind: "actor", name: actor, key: given })
        if (refused !== undefined) return Effect.die(refused)
        return Effect.as(Effect.logError(`could not ask whether ${actor}/${given} exists: ${Cause.pretty(cause)}`), false)
      })) as Effect.Effect<boolean>
  /** A call of a function (`argument` its JSON), sent to a new worker agent under `handle`, answered to `replyTo`; the
   *  sender its holder (`holder` in the wire, Invariant Q), and its input slot (`input`, decision 591, F2) named, if it
   *  has one. `owner`: sent by a durable agent (a function's worker), which releases the call's input slot once it has
   *  its end (`releaseInput`), its calls to it `owned`; else by a router, ephemeral, which releases nothing: it ends. */
  const sendCall = (name: string, handle: string, argument: unknown, key: string, replyTo: Address, owner: boolean, by: StartBy, input?: string): Effect.Effect<void, unknown> => {
    // (its worker claimed first, decision 598)
    return Effect.flatMap(claimWorker(handle, { kind: "function", name }, replyTo, by), (wk) => {
      const sent = Effect.flatMap(selfHolder, (holder) => Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle: wk.worker }), (worker: any) => worker.run.trigger({ wire: toJson({ t: "call", handle, name, argument, key, replyTo, ...(input !== undefined ? { input } : {}), holder, worker: wk.at }) }))))
      return owner ? owned(agentIdText(helper.fn, wk.worker), sent) : sent
    }) as Effect.Effect<void, unknown>
  }
  /** An element sent to a running function call (`value` its JSON), through the call's input slot (`input`, a slot of
   *  a pool inbox, decision 591, F2), the sender named as one of its holders; by its durable starter (`owner`), or by an
   *  ephemeral router. Traced, an owner's element marked `x-shem-test-await-owned` is sent by an awaited call, which a
   *  held pool inbox keeps under way (deletion-replay's DR-7). */
  /** A function call's starter held back by its input bound (ticket 111): its input slot read, polled every 25 ms
   *  backing off to `POLL_MAX`, until its run has taken the `n` elements sent before the ask (`inTaken`, which its
   *  worker says with each read), each step told (`taken`). A slot freed under it (its call over) ends the look. */
  const takenBy = (input: string, n: number, taken: (n: number) => void): Effect.Effect<void> => Effect.gen(function* () {
    const holder = JSON.stringify(yield* selfHolder)
    let seen = 0
    for (let wait = 25; ; wait = Math.min(POLL_MAX, wait * 2)) {
      const got = (yield* owned(agentIdText(helper.inbox, input), Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, input), (c: any) => c.inTaken({ holder }))))) as { readonly taken: number; readonly stale?: boolean }
      if (got.stale === true) return
      if (got.taken > seen) { seen = got.taken; taken(seen); wait = 25 }
      if (seen >= n) return
      yield* Effect.sleep(wait)
    }
  }).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(`shem-golem: what the run of ${input} has taken could not be read: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  const sendToCall = (input: string, value: unknown, owner: boolean): Effect.Effect<void, unknown> => {
    const json = toJson(value)
    const sent = Effect.flatMap(selfHolder, (h) => Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, input), (c: any) =>
      owner && traced() && json.includes("x-shem-test-await-owned") ? c.inPush({ value: json, holder: JSON.stringify(h) }) : c.inPush.trigger({ value: json, holder: JSON.stringify(h) }))))
    return (owner ? owned(agentIdText(helper.inbox, input), sent) : sent) as Effect.Effect<void, unknown>
  }
  /**
   * A function call's run on its new worker, sent by a router, which answers the request only once it has begun: the
   * call's inbox is made first (its first read, `opened`); the run is sent aside, in the request's scope, by this
   * component's sender for it (`sendRun`: a trigger's host call holds its caller until Golem has dispatched it, so a
   * dispatch that never ends would hold the router for ever, and an awaited call to the worker itself is retried by
   * Golem into a worker deleted during it, made again and run from its start, G38; held so, the sender is); the router
   * looks in the inbox until the worker has begun it (`fence`), by `by`. Then, if not begun, its wait on the sender is
   * ended and the router refuses the run in the inbox, by `fenceBy`: begun first, the call goes on
   * as any other ("begun"); refused first, it did not run and never will (`ran: false`): the worker asks the inbox
   * before it runs anything, and finds the refusal, or, its slot freed since, a stale slot, which refuses it too
   * (decision 591). The inbox is the call's slot of a pool inbox (`inbox`, its name), the worker the call's `handle`.
   * A fence that does not answer may have run (`ran: true`). For tests (`hook`, traced only): "unsent", the run not
   * sent; "unlooked", its begin not looked for.
   */
  const runFenced = (name: string, handle: string, inboxName: string, wire: string, by: number, fenceBy: number, mark: Mark, hook?: "unsent" | "unlooked" | "held"): Effect.Effect<"begun" | { readonly ran: boolean }, never, any> => Effect.gen(function* () {
    const inbox = (f: (c: any) => Effect.Effect<any, unknown, any>) => Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, inboxName), f))
    const made = yield* Effect.exit(startedWithin("function", name, inbox((c) => c.read({ from: 0 })), by))
    if (made._tag === "Failure") return { ran: false }
    const run = yield* Effect.forkScoped(hook === "unsent" || hook === "held" ? Effect.never
      : sendRun(handle, wire).pipe(
        Effect.catchCause((cause) => Effect.logError(`a call of ${name} could not be run: ${Cause.pretty(cause)}`))))
    for (let wait = 25; Date.now() < by; wait = Math.min(POLL_MAX, wait * 2)) {
      if (hook !== "unlooked") {
        const looked = yield* Effect.exit(startedWithin("function", name, inbox((c) => c.fence({ as: "look" })), by))
        if (looked._tag === "Success" && (looked.value as { readonly begun: boolean }).begun) return "begun" as const
      }
      yield* Effect.sleep(Math.max(0, Math.min(wait, by - Date.now())))
    }
    yield* Fiber.interrupt(run)
    // (for tests, traced only, `held`: the inbox held past `fenceBy` first, so the refusing fence is not answered in
    // time, as a pool inbox Golem does not serve; its check runs in a part of its own, as the hold stalls every call of
    // that pool inbox, router-unconfirmed)
    if (hook === "held") yield* Effect.ignore(inbox((c) => c.hold.trigger({ millis: 2 * Math.max(0, fenceBy - Date.now()) + 10_000 })))
    const refused = yield* Effect.exit(startedWithin("function", name, inbox((c) => c.fence({ as: "refuse" })), fenceBy))
    if (refused._tag === "Success" && (refused.value as { readonly begun: boolean }).begun) {
      mark("run: begun after its deadline")
      // (begun after all: its answer comes as any other's; the run's wait was ended, so its end is the inbox's alone)
      return "begun" as const
    }
    mark(`run: not begun, ${refused._tag === "Failure" ? "its fence unanswered" : "refused"}`)
    return { ran: refused._tag === "Failure" }
  })
  /** An invocation submitted, its outcome kept for its receipt (`argument` encoded): its record is the call's inbox, kept
   *  for its retention, made before the invocation is sent; the actor hands it the call's elements and its end, as to any
   *  call's inbox (`endTo: "inbox"`; an interrupted invocation's end too, ticket 20, `isRecord`). Its receipt's handle;
   *  one that could not be sent fails (its record released by its submitter, `unsent`). */
  // (`asked`: the retention its submission asks for, ms, `Invocation.withRetention`)
  // (no keeper, Invariant Q's step 2e: the record's holders are its submitter, its actor, its readers and its waker; a
  // keeper that awaited a promise only to hand the end on was one more agent to delete, and the actor hands the end
  // to the record itself)
  // (`keyed`: its key is the one its caller gave, decision 714: its invoke is marked `scope: ""`, so its actor's table
  // holds it by (method, key), and a call or submission with the key within the table's window is this one)
  const submitted = (actor: string, key: string, m: string, argument: unknown, idempotencyKey: string, by: StartBy, asked?: number, keyed = false): Effect.Effect<string, unknown> => Effect.scoped(Effect.gen(function* () {
    const kept = `rc-${freshKey()}`
    // (its submitter, this agent, a registered holder of the record, Invariant Q: `keep` and, if the invocation could
    // not be sent, `unsent` are its calls to it)
    const holder = JSON.stringify(yield* selfHolder)
    const keptFor = retentionFor(asked, retention, maxRetention)
    yield* Effect.flatMap(inboxAt(helper.inbox, kept), (c: any) => c.keep({ actor, key, method: m, retention: keptFor, holder }))
    // (`record`: an interrupted invocation's end goes to it too, ticket 20; `retention`: how long after its end the actor
    // admits its readers (Invariant Q, step 2d), then lets it go)
    const replyTo: Address = { kind: "client", id: toJson({ inbox: kept, inboxType: helper.inbox, endTo: "inbox", record: true, retention: keptFor }) }
    const invoked = yield* Effect.exit(sendWire(actor, key, { t: "invoke", handle: kept, method: m, argument, key: idempotencyKey, replyTo, ...(keyed ? { scope: "" } : {}) }, by))
    if (invoked._tag === "Failure") {
      // (the record released by its submitter, its last word, and kept its retention from now: an invocation that
      // reached its actor all the same is the actor's to let go before then)
      yield* Effect.flatMap(inboxAt(helper.inbox, kept), (c: any) => c.unsent.trigger({ holder })).pipe(Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, kept), "unsent", cause)))
      return yield* Effect.failCause(invoked.cause)
    }
    return kept
  })) as Effect.Effect<string, unknown>

  /**
   * An outside caller's call through a waiter (`ShemCall`'s `invoke` and `stream`; Invariant Q, step 2e, the
   * coordinator's ruling on point 3, option (b)). The waiter is ephemeral: an outside caller (Golem's CLI, its REST API,
   * a bridge) may invoke it again during a deletion, which would abort Golem's server (G32), so it is never deleted;
   * Golem ends it. Its state is the call's own inbox, of which it is the reader (named in the reply-to, `reader`, so the
   * actor, the writer, watches it and interrupts the call if Golem ends it first): it sends the invocation, then polls
   * the inbox, each poll renewing its lease, sleeping between polls from 25 ms up to `WAITER_POLL` (never a wait of a
   * promise, which an ephemeral agent may hold only under 60 s, G27), until the end; then it closes the inbox, its last
   * word, and the inbox deletes itself once the actor has let it go too (with `deleteHelpers` on). A call that could not
   * be sent ends interrupted, and makes no inbox.
   */
  /**
   * The outside caller's idempotency key of this waiter's invocation (Golem's: `golem agent invoke --idempotency-key`,
   * or a REST call's, the same on each retry). The guest has no host call that names it, and the caller passes it
   * nowhere else, so it is read where Golem puts it:
   * - first the invocation context's attributes (`golem:api/context`, no REST read): an attribute whose key names an
   *   idempotency key, if Golem sets one (to be measured on a server: traced, the attribute keys are logged once);
   * - else the waiter's own oplog through the REST API (`cleanup`), the invocation's `AgentInvocationStarted` entry.
   *   A page leaves out an entry over 1 MiB (an argument that big), and Golem's route for one entry answers 404 (G40),
   *   so its key cannot be read then.
   * `undefined` where neither gives it: logged, and, traced, counted in the log "outside-key-unread"
   * (`/~log/outside-key-unread`); the call is then made with a fresh key, and a retry of it is another call.
   * TODO ticket 99: read it from the per-entry route once Golem serves it (G40), or from a host call for
   * the invocation's idempotency key (a feature request in the bug package).
   */
  const contextKey = (): string | undefined => {
    try {
      const attributes = GolemContext.currentContext().getAttributes(true)
      if (traced() && !contextKeysSaid) { contextKeysSaid = true; console.log(`shem-golem: the invocation context's attributes: ${attributes.map((a) => a.key).join(", ") || "(none)"}`) }
      const k = attributes.find((a) => /idempotency/i.test(a.key))?.value.val
      return typeof k === "string" && k !== "" ? k : undefined
    } catch { return undefined }
  }
  let contextKeysSaid = false
  const outsideKey: Effect.Effect<string | undefined> = Effect.gen(function* () {
    const fromContext = contextKey()
    if (fromContext !== undefined) return fromContext
    const api = options.cleanup?.(), me = process.env.GOLEM_AGENT_ID
    const unread = (why: string): Effect.Effect<void> => Effect.andThen(Effect.logWarning(`shem-golem: ${me ?? "a waiter"} could not read its invocation's idempotency key (${why}): a retry of its call is another call`),
      traced() ? Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "outside-key-unread" }), (c: any) => c.record.trigger({ at: Date.now(), agent: me ?? "", text: why }))).pipe(Effect.ignore) : Effect.void) as Effect.Effect<void>
    if (api === undefined || me === undefined) { yield* unread("no REST API given"); return undefined }
    const r = yield* oplogPage(api, `${process.env.GOLEM_COMPONENT_ID}/workers/${encodeURIComponent(me)}`, 1, OPLOG_PAGE)
    const started = r.entries.filter(({ entry }) => entry?.type === "AgentInvocationStarted")
    const last = started.at(-1)?.entry
    const k = last?.invocation?.idempotencyKey
    if (typeof k === "string" && k !== "") return k
    yield* unread(last?.omitted === true ? "its invocation's entry is over 1 MiB, left out of the page (G40)" : `the page read ${r.status}`)
    return undefined
  })
  /** For tests, traced only: a router's first poll of its call fails as a host call would (`fail`,
   *  router-poll-failed), or its inbox is held past `POLL_BOUND` first, so that poll is not answered in time (`hold`,
   *  router-poll-bounded). */
  // (and, for each wake this router's polls ask, `wakeHold` and `wakeFailOnce` (wake-paths.mjs), and its first touch
  // failed, `touchFail`, the failure's log write blocking this router's instance that many ms: ticket 145)
  type PollTest = { readonly fail?: boolean; readonly hold?: boolean; readonly wakeHold?: number; readonly wakeFailOnce?: boolean; readonly touchFail?: number }
  const pollTestOf = (request: HttpServerRequest.HttpServerRequest): PollTest => !traced() ? {}
    : { fail: request.headers["x-shem-test-poll-fail"] === "1", hold: request.headers["x-shem-test-poll-held"] === "1",
      wakeHold: Number(request.headers["x-shem-test-wake-hold"] ?? 0), wakeFailOnce: request.headers["x-shem-test-wake-fail-once"] === "1",
      touchFail: Number(request.headers["x-shem-test-touch-fail"] ?? 0) }
  /** A router's poll of its call's inbox while the call is in flight: src/poll-within.ts (decisions 613, 614, 615,
   *  709), with the test hooks (`hold`, `fail`), the slow polls traced (`pollSlow`), and the inbox's metadata read
   *  (`isThere`, only after a poll and its re-ask are both refused). */
  const pollWithin = (poll: Effect.Effect<unknown, unknown, any>, inbox: string, test: PollTest = {}, slot = true): Effect.Effect<PollAnswer> => Effect.gen(function* () {
    const at = slotOf(inbox), who = agentIdText(helper.inbox, at?.agent ?? inbox)
    if (test.hold === true) yield* Effect.ignore(Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, inbox), (c: any) => c.hold.trigger({ millis: 2 * POLL_BOUND + 10_000 }))))
    return yield* pollAsked({ poll, ...(test.fail === true ? { first: Effect.fail(new Error("an injected host error (x-shem-test-poll-fail)")) } : {}),
      there: isThere(undefined, who), who, slot: slot && at !== undefined, bound: POLL_BOUND,
      took: (ms) => traced() && ms >= POLL_SLOW ? handOffSlow(who, ms) : Effect.void })
  }) as unknown as Effect.Effect<PollAnswer>
  /** A poll at least `POLL_SLOW` slow (traced only), handed off as it answers to a sender (its `keepSlow`, by an awaited
   *  call forked aside, as `heldFailed` hands off a failure), which writes it into its log (`slowKept`). Never written
   *  by the router: each write is host calls that hold the router's whole instance, and a router that does not poll for
   *  `CALLER_LEASE` has its call fenced as gone, live or not. Writing the log at each slow poll made it, the first time,
   *  for 20 s on a slow server, and both calls of ticket 139's run r2 were fenced; on a slow server even a write into a
   *  log that is there took about 1 s, so each slow poll made the next one slow (its run mc-d2). Never kept to write
   *  later either: a router whose client leaves before its call ends never writes what it kept (MC-11 on 750fd8e0,
   *  ticket 163). A hand-off that fails is said. */
  const handOffSlow = (who: string, ms: number): Effect.Effect<void> => Effect.suspend(() => {
    const keep = Effect.flatMap(Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(`slow/${who}`) }), (c: any) => c.keepSlow({ who, ms }))) as Effect.Effect<string, unknown>,
      (failed) => failed === "" ? Effect.void : Effect.fail(new Error(failed))).pipe(
      Effect.catchCause((c) => Effect.logError(`shem-golem: a router's slow poll could not be handed to its sender for the log: ${Cause.pretty(c).split("\n")[0]}`)))
    return Effect.asVoid(Effect.forkDetach(keep))
  })
  /** The end of a call whose poll was not answered (`unconfirmed`, decision 615) or refused (decision 613): its pool
   *  inbox deleted under it (`incarnation`), or the poll failed or went unanswered, `Unconfirmed`, `ran: true`, as
   *  for a worker deleted mid-run; else (its slot freed under it, decision 591) interrupted. */
  const staleEnd = (got: PollAnswer, inbox: string, handle: string, kind: "actor" | "function", name: string) => {
    const at = slotOf(inbox)
    return toJson({ t: "end", handle, exit: got.unconfirmed !== undefined ? unconfirmedExit(kind, name, got.unconfirmed)
      : got.staleReason === "incarnation" && at !== undefined
      ? unconfirmedExit(kind, name, `its inbox, Shem's ${agentIdText(helper.inbox, at.agent)} incarnation ${at.inc}, was deleted`)
      : INTERRUPTED, toCaller: true })
  }
  type WaiterCall = { readonly ended: unknown } | {
    readonly next: (from: number) => Effect.Effect<{ readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly more: boolean }, unknown>
    readonly close: Effect.Effect<void>
  }
  const waiterCall = (actor: string, key: string, m: string, argument: unknown): Effect.Effect<WaiterCall, unknown> => Effect.gen(function* () {
    // (its inbox fresh for every waiter, a retry's too: a deletable agent's name is never derived from the outside key,
    // which a retry timed to the first inbox's deletion would otherwise call into, G32; only the invocation's key is,
    // which the actor's table recognises, `scope: ""`)
    const handle = `ext-${freshKey()}`, since = Date.now()
    const reader = yield* selfHolder
    const holder = JSON.stringify(reader), router = process.env.GOLEM_AGENT_ID ?? ""
    const golemKey = yield* outsideKey
    // (its inbox, a slot of a pool inbox claimed before the call is sent, decision 591)
    // (its claim stepped, `claimStarted`: in waits of `ROUTER_WAIT`, asked again until `FIRST_START` in all, decision 706)
    const inbox = yield* claimInbox(handle, { kind: "actor", name: actor }, Date.now() + FIRST_START)
    const replyTo = { kind: "client", id: toJson({ inbox, inboxType: helper.inbox, endTo: "inbox", reader }) }
    const invocationKey = golemKey !== undefined ? Idempotency.derive(OUTSIDE_KEY_BASE, golemKey, actor, key, m) : freshKey()
    // (sent as any sender sends, `deliverTo`; one not sent, no such actor, ends interrupted)
    const sent = yield* Effect.exit(deliverTo(undefined, actor, key, toJson({ t: "invoke", handle, method: m, argument, key: invocationKey, replyTo, ...(golemKey !== undefined ? { scope: "" } : {}) }), Date.now() + ROUTER_WAIT))
    if (Exit.isFailure(sent)) { yield* closeInbox(inbox, undefined, true); return { ended: INTERRUPTED } }
    let wait = 25
    // (a poll that took something, or left more to take, is followed at once; one that took nothing after a sleep, the
    // sleep doubling up to `WAITER_POLL`)
    const next = (from: number) => Effect.gen(function* () {
      const got = (yield* pollWithin(Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, inbox), (c: any) =>
        c.poll({ from, actor, key, router, touch: undefined, read: undefined, readChars: undefined, holder }))), inbox)) as PollAnswer & { readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly more?: boolean }
      // (its poll failed or unanswered, or its inbox deleted under it: `Unconfirmed`, named; its slot freed under it,
      // decision 591: over, interrupted)
      if (got.stale === true || got.unconfirmed !== undefined) return { elements: [], end: staleEnd(got, inbox, handle, "actor", actor), more: false }
      if (got.end === null && got.elements.length === 0) { yield* Effect.sleep(wait); wait = Math.min(WAITER_POLL, wait * 2) }
      else wait = 25
      return { elements: got.elements, end: got.end, more: got.more === true }
    }) as Effect.Effect<{ readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly more: boolean }, unknown>
    return { next, close: closeInbox(inbox, { actor, key, since }) }
  }) as Effect.Effect<WaiterCall, unknown>
  /** An end's exit, as a waiter answers it (none: interrupted). */
  const exitOf = (end: string) => (fromJson(end) as Extract<Wire, { t: "end" }>).exit ?? INTERRUPTED

  /** An external caller's wait (Invariant Q, step 2e): an ephemeral agent per call, which polls its call's inbox
   *  (`waiterCall`), and is never deleted: Golem ends it. */
  const ShemCall: any = defineAgent({
    name: helper.call,
    description: "Invokes a Shem actor's method and waits for its end",
    mode: "ephemeral",
    id: { handle: Schema.String },
    methods: {
      invoke: method({
        input: { actor: Schema.String, key: Schema.String, method: Schema.String, argument: Schema.String },
        success: Schema.String,
        description: "The method's argument and exit as JSON (encoded through their Schemas); a streaming method's exit also has its elements"
      }),
      stream: method({
        input: { actor: Schema.String, key: Schema.String, method: Schema.String, argument: Schema.String },
        success: WitTypes.AgentStream(Schema.String),
        description: "The invocation live: a JSON line per element as it arrives, then a line with the exit"
      })
    }
  }).implement(steady({
    init: ({ handle }: { handle: string }) => Effect.andThen(atStart, Effect.succeed(handle)),
    methods: () => ({
      stream: ({ actor, key: given, method: m, argument }: { actor: string; key: string; method: string; argument: string }) => Effect.gen(function* () {
        const request = prepare(actor, given, m, argument)
        if ("error" in request) return Stream.make(JSON.stringify(request))
        const call = yield* waiterCall(actor, request.key, m, request.argument)
        if ("ended" in call) return Stream.make(JSON.stringify(call.ended))
        const lines = (es: ReadonlyArray<string>) => Stream.fromIterable(es.map((e) => JSON.stringify({ element: fromJson(e) })))
        // (the end once every element it counts is read: the inbox gives them in order, without a gap, `Order`, and one
        // may come after the end, decision 462)
        const loop = (from: number): Stream.Stream<string> => Stream.unwrap(Effect.gen(function* () {
          const got = yield* call.next(from)
          if (got.end !== null) {
            yield* call.close
            return Stream.concat(lines(got.elements), Stream.make(JSON.stringify(exitOf(got.end))))
          }
          return Stream.concat(lines(got.elements), loop(from + got.elements.length))
        }).pipe(Effect.orDie))
        return loop(0)
      }).pipe(Effect.orDie),
      invoke: ({ actor, key: given, method: m, argument }: { actor: string; key: string; method: string; argument: string }) => Effect.gen(function* () {
        const request = prepare(actor, given, m, argument)
        if ("error" in request) return JSON.stringify(request)
        const call = yield* waiterCall(actor, request.key, m, request.argument)
        if ("ended" in call) return JSON.stringify(call.ended)
        // its elements, in order, then its end (an inbox answers the end only with its last element)
        const elements: Array<unknown> = []
        let end: string | null = null
        while (end === null) {
          const got = yield* call.next(elements.length)
          for (const e of got.elements) elements.push(fromJson(e))
          end = got.end
        }
        yield* call.close
        const exit = exitOf(end)
        // whether the method streams is known for actor types hosted here; for others, by whether it sent any element
        const known = streaming.get(actor)
        if (known ? !known.has(m) : elements.length === 0) return JSON.stringify(exit)
        return JSON.stringify({ ...exit, elements })
      }).pipe(Effect.orDie)
    })
  } as never))

  if (options.http !== undefined) {
    // Http.handler's routes, answered through a waiter agent per request, as Http.handler answers
    // the body streamed in chunks of at most 128 KiB: effect-golem writes each chunk as one stream element, and one
    // element of a body over about 2 MB ran out of the host's fuel for copying it to the host ("too much data is being
    // copied between the host and the guest"), trapping the router after the invocation had run (adversarial pass 95)
    const chunked = (text: string, status: number, contentType: string) => {
      const bytes = new TextEncoder().encode(text), size = 128 * 1024
      return HttpServerResponse.stream(Stream.fromIterable(Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size))), { status, contentType })
    }
    const respond = (status: number, body: unknown) => chunked(JSON.stringify(body), status, "application/json")
    /** A call's end, answered with the status and headers core's one mapping gives it (decision 635: `endStatus`, as
     *  `Http.handler` and every provider answer it), never one chosen here: 200 a result, 422 an error, 409
     *  interrupted, 500 a defect; an `Unavailable` 503 if its call did not run (`Retry-After` for `Exhausted`), 500 if
     *  it may have. scripts/q-gate.mjs's rule 17 refuses a literal end status in this router. */
    const answerEnd = (end: EndJson) => {
      const { status, headers } = endStatus(end)
      const r = respond(status, "result" in end ? end.result ?? null : end)
      return Object.keys(headers).length === 0 ? r : HttpServerResponse.setHeaders(r as HttpServerResponse.HttpServerResponse, headers)
    }
    /** A call that ended `Unavailable` before or while it was sent (a pool all in use, an agent not started, an outcome
     *  not confirmed), answered as any end is (`answerEnd`), its body `Http.handler`'s (`unavailableEnd`). */
    const unavailableResponse = (u: ShemProvider.Unavailable) => answerEnd(unavailableEnd(u))
    /** A router's 500, its cause logged and handed to the component's log (`ShemLog`), which outlives the router; the
     *  body says only what failed, nothing of the cause. */
    const failed500 = (what: string, defect: string, cause: Cause.Cause<unknown>) => Effect.gen(function* () {
      const agent = process.env.GOLEM_AGENT_ID ?? "an agent outside Golem"
      const text = `${what}: ${Cause.pretty(cause)}`
      yield* Effect.logError(`${text} (the router ${agent}; kept in ${helper.log}("router"))`)
      yield* Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "router" }), (c: any) => c.record.trigger({ at: Date.now(), agent, text }))).pipe(
        Effect.catchCause((c) => Effect.logError(`could not keep the router's failure in its log: ${Cause.pretty(c)}`)))
      return respond(500, { defect })
    })
    /** A text's UTF-8 in pieces of at most 128 KiB (one stream element each, as `chunked` writes them). */
    const pieces = (text: string): ReadonlyArray<Uint8Array> => {
      const bytes = new TextEncoder().encode(text), size = 128 * 1024
      return Array.from({ length: Math.max(1, Math.ceil(bytes.length / size)) }, (_, i) => bytes.subarray(i * size, (i + 1) * size))
    }
    // (an `Unavailable` end as Http.handler answers it, a defect naming what could not be reached: its caller over
    // Http.provider hears `Unavailable`, ticket 13)
    const httpEnd = (exit: { _tag: string; value?: unknown; error?: unknown } & Partial<UnavailableFields>) =>
      exit._tag === "Success" ? { result: exit.value } : exit._tag === "Failure" ? { error: exit.error }
        : exit._tag === "Unavailable" ? { defect: unavailableOf(exit).message, unavailable: unavailableFields(exit as UnavailableFields) }
        : { interrupted: true as const }
    type MethodSchemas = { readonly argument: Schema.Top; readonly receives: Schema.Top }
    /** A method's argument (JSON text, empty for none) refused as Http.handler refuses it, or nothing. */
    const argumentRefused = (sc: MethodSchemas | undefined, m: string, argument: string) => {
      if (!sc) return undefined
      const none = takesNothingOf(sc.argument)
      if (none && argument.trim() !== "" && argument.trim() !== "null") return respond(400, { error: `${m} takes no argument` })
      // an empty body is no argument, which the Schema decides about (as Http.handler does)
      try { if (!none && !(argument.trim() === "" && mayBeLeftOut(sc.argument))) decodeJson(sc.argument, argument.trim() === "" ? undefined : JSON.parse(argument)) }
      catch {
        // (`issues`, Standard Schema's shape, as Http.handler sends them; a body that is not JSON said so, as it says it)
        let given: unknown
        try { given = argument.trim() === "" ? null : JSON.parse(argument) } catch { return respond(400, { error: "the body is not JSON" }) }
        return respond(400, { error: "the argument does not match the method's Schema", issues: issuesOf(sc.argument, given) })
      }
      return undefined
    }
    /** An NDJSON body's lines, pumped aside for as long as the request lasts: `line` takes each that is not blank (one
     *  that is not a JSON object stops the pump, and `stopped` hears why); `ended` once it is over. */
    const pumpLines = (request: HttpServerRequest.HttpServerRequest, line: (o: { argument?: unknown; element?: unknown }, text: string) => Effect.Effect<void, string>, stopped: (why: string) => Effect.Effect<void>, ended: Effect.Effect<unknown> = Effect.void) =>
      Effect.forkScoped(Stream.runForEach(request.stream.pipe(Stream.decodeText, Stream.splitLines), (text) => Effect.gen(function* () {
        if (text.trim() === "") return
        let o: { argument?: unknown; element?: unknown }
        try { o = JSON.parse(text); if (o === null || typeof o !== "object") throw new Error("not an object") }
        catch { return yield* Effect.fail(`a body line is not a JSON object: ${text.slice(0, 200)}`) }
        yield* line(o, text)
      })).pipe(Effect.catchCause((cause) => stopped(Cause.pretty(cause))), Effect.andThen(ended)))
    /**
     * An invocation answered to its HTTP caller as Http.handler answers: its elements and its end polled from its inbox (`poll`, each poll also telling the inbox its caller is still there), as JSON, or
     * as NDJSON with each element as it comes for a method or function that streams or receives (`streams`). `close`
     * once the caller has the end; `stop` when it goes away first (its response's stream dropped).
     */
    // (NDJSON written only as Golem takes it from the response, which it does as the client reads: the inbox is polled
    // for more only once all a poll gave is written, and each poll, and each touch meanwhile, says how many elements
    // (and characters) Golem has taken, so what its client has not read holds its producer back, as through
    // Http.handler: `Waiting`, `reading`, `bounds.ts`)
    /**
     * Whether Golem has cancelled this router's invocation, its client gone (`CANCEL_LOOK`): looked for in its own
     * oplog at most once each `CANCEL_LOOK` (the first a `CANCEL_LOOK` in, so a call answered at once looks not at
     * all), from where the last look stopped, and true for good once found. The search is a pattern whose own text it
     * does not match (`[a]`): each search is recorded in the oplog with its pattern. A look that fails (the oplog
     * unreadable) finds nothing: the lease and the watch still let the caller go.
     */
    // (`inject`, for tests only (router-cancel): ms after which the search also yields a cancel of this invocation,
    // shaped as Golem writes it, so the router's reaction is tested without Golem's race, which a test cannot make)
    const cancelled = (mark: Mark, inject?: number) => Effect.sync(() => {
      let found = false, at = Date.now()
      const injectAt = inject === undefined ? undefined : at + inject
      let reader: Oplog.OplogSearchReader | undefined
      const injected = (): ReadonlyArray<readonly [bigint, { readonly tag: string }]> => injectAt !== undefined && Date.now() >= injectAt
        ? [[0n, { tag: "cancel-pending-invocation", val: { timestamp: { seconds: BigInt(Math.floor(injectAt / 1000)), nanoseconds: 0 }, idempotencyKey: "injected-by-router-cancel" } } as { readonly tag: string }]] : []
      return Effect.gen(function* () {
        if (found || Date.now() - at < CANCEL_LOOK) return found
        at = Date.now()
        if (reader === undefined) reader = yield* Oplog.searchReader({ agentId: (yield* Agents.getSelfMetadata).agentId, text: "/^cancel-invoc[a]tion$/" })
        for (let page = 0; page < CANCEL_PAGES && !found; page++) {
          const real = yield* reader.next
          const got = [...(real ?? []), ...(page === 0 ? injected() : [])]
          if (got.some(([, entry]) => entry.tag === "cancel-pending-invocation")) found = true
          if (real === undefined) break
        }
        if (found) {
          mark("router: found Golem's cancel of its invocation")
          // (said in Golem's log of this router: the case is Golem's, and rare)
          yield* Effect.logWarning("Golem cancelled this router's invocation, its client gone, and its interrupt did not stop the router: the call is stopped here")
        }
        return found
      }).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.as(Effect.sync(() => mark(`router: its oplog not searched: ${Cause.pretty(cause).split("\n")[0]}`)), found))) as Effect.Effect<boolean>   // (in the router's invocation, which has the host's services, as `poll`)
    })

    const answering = (o: {
      readonly poll: (from: number, as?: PollAs) => Effect.Effect<Polled>
      readonly close: Effect.Effect<void>
      readonly stop: Effect.Effect<void>
      readonly streams: boolean
      /** A re-attachment's: what it answers once a poll finds its record gone for it (`gone`), after `close`, its last
       *  word, sent once; no poll comes after it. As `Http.handler` answers it on every provider: 404 with this body,
       *  `{"error":{"_tag":"ReceiptNotFound",...}}`, or, mid-stream, this body as its end line (decision 391). */
      readonly lost?: () => unknown
      /** false: no look for Golem's cancel (`cancelled`; for tests only, the control of `router-cancel`) */
      readonly looks?: boolean
      /** ms after which the look finds an injected cancel (`cancelled`; for tests only, router-cancel) */
      readonly injectCancel?: number
      /** A re-attachment's bound (`ATTACH_BOUND`, decision 517): past it with no end, it lets its record go (`close`, its
       *  invocation running on) and answers "still running", 202 `{"running": ...}`, or that as its stream's last line,
       *  with the elements it wrote and `received()`, those its caller sent that reached the invocation. */
      readonly bound?: number
      /** When the request began (ms): `bound` counts from it, not from this wait's start (ticket 392: counted from here,
       *  a first look answered between turns, 45 s in, gave the attach a whole bound more, 95 s in all) */
      readonly since?: number
      readonly received?: () => number
    }, mark: Mark = noMark) => Effect.gen(function* () {
      const r = reading()
      const t0 = o.since ?? Date.now()
      const pastBound = () => o.bound !== undefined && Date.now() - t0 >= o.bound
      // (its polls come from two fibers, the reading loop and the touch below: its close, the inbox's or record's
      // closing gate's half, is sent only once none is under way, so it is queued after every one of them, the
      // ordering of src/owned-gate.ts; an interrupted poll has been queued or not by the time it ends)
      let polls: InFlight = new Map()
      const pollsDone = Effect.runSync(Ref.make<Array<Deferred.Deferred<void>>>([]))
      // (a touch begins only while the call has not ended, checked in the same step that counts it: none begins once
      // `ended` is set, which comes before every close)
      const ownPoll = <A>(call: Effect.Effect<A>, touch = false): Effect.Effect<A | undefined> => Effect.acquireUseRelease(
        Effect.sync(() => { if (touch && ended) return false; polls = callBegun(polls, ""); return true }),
        (begun) => begun ? call : Effect.succeed(undefined),
        (begun) => !begun ? Effect.void : Effect.suspend(() => { polls = callEnded(polls, ""); return mayRelease(polls, "") ? Effect.flatMap(Ref.getAndSet(pollsDone, []), (ws) => Effect.forEach(ws, (d) => Deferred.succeed(d, undefined), { discard: true })) : Effect.void }))
      const close = Effect.suspend(() => mayRelease(polls, "") ? o.close : Effect.andThen(Effect.flatMap(Deferred.make<void>(), (d) => Effect.andThen(Ref.update(pollsDone, (ws) => [...ws, d]), Deferred.await(d))), o.close))
      const pollOf = (from: number, touch: boolean, aside = false) => Effect.map(o.poll(from, { read: r.read(), ...(touch ? { touch } : {}), ...(aside ? { aside } : {}) }), (got) => { r.asked(got.waits); return got })
      const poll = (from: number) => ownPoll(pollOf(from, false)) as Effect.Effect<Polled>
      const touchPoll = (from: number, aside = false) => Effect.asVoid(ownPoll(pollOf(from, true, aside), true))
      const gone = o.looks === false ? Effect.succeed(false) : yield* cancelled(mark, o.injectCancel)
      // (its caller gone and Golem's interrupt of this router dropped: the call stopped here, as a caller that goes
      // away stops it, and the router ends; no one reads its answer)
      const left = Effect.andThen(Effect.sync(() => mark("router: Golem cancelled its invocation, its caller gone")), o.stop)
      const endOf = (end: string) => httpEnd((fromJson(end) as Extract<Wire, { t: "end" }>).exit ?? { _tag: "Interrupt" })
      // polled every 25 ms while things arrive, backing off to `POLL_MAX` when nothing does
      const next = (wait: number, got: boolean) => got ? 25 : Math.min(POLL_MAX, wait * 2)
      // (a call that neither streams nor receives: until its end)
      let from = 0, wait = 25
      // (its record gone for it: its last word, then the caller told so, `lost`)
      const lostAnswer = Effect.andThen(Effect.andThen(Effect.sync(() => mark("router: its record gone for it")), close), Effect.sync(() => respond(404, o.lost!())))
      let first = yield* poll(0)
      while (!o.streams && first.end === null) {
        if (first.gone === true && o.lost !== undefined) return yield* lostAnswer
        if (yield* gone) { yield* left; return interrupted(false) }
        if (pastBound()) {
          mark("router: its attach's bound passed: still running")
          // (its leave accepted at the record before the answer, which ends the router: LEAVE-ORDER)
          yield* close
          return respond(202, { running: { elements: 0, received: o.received?.() ?? 0 } })
        }
        yield* Effect.sleep(wait)
        first = yield* poll(0)
        wait = next(wait, false)
      }
      if (first.gone === true && o.lost !== undefined) return yield* lostAnswer
      if (!o.streams && first.elements.length === 0 && first.end !== null) {
        mark("router: has the end")
        yield* close
        mark("router: inbox closed")
        const end = endOf(first.end)
        return answerEnd(end)
      }
      // NDJSON, as Http.handler streams: each element as it arrives, then the end; an element is read once Golem takes
      // the piece after its last
      const line = (v: unknown) => Stream.fromIterable(pieces(JSON.stringify(v) + "\n"))
      let ended = false
      // (between two pieces of what a poll gave, a touch once one is due: the fiber below that touches does not run
      // while the router writes, and its lease lapsed. Seen so: in a parallel run, 2026-12-14, HB-CH1's router wrote the
      // 16,000,000 characters of one poll from 00:30:10.3 to 00:30:22.9 on a busy machine, polling and touching not once,
      // and its call was fenced; on a server running nothing else the same write takes about 4 s)
      const touchDue = Effect.suspend(() => !ended && r.due() && !r.caughtUp() ? touchPoll(from) : Effect.void)
      const elementLine = (v: unknown) => Stream.flatMap(Stream.fromIterable(pieces(JSON.stringify(v) + "\n")), (p) =>
        Stream.concat(Stream.succeed(p), Stream.fromEffectDrain(touchDue)))
      const lines = (es: ReadonlyArray<string>) => Stream.flatMap(Stream.fromIterable(es), (e) =>
        Stream.concat(elementLine({ element: fromJson(e) }), Stream.fromEffectDrain(Effect.sync(() => r.took()))))
      const loop = (got: Polled): Stream.Stream<Uint8Array> => Stream.unwrap(Effect.gen(function* () {
        from += got.elements.length
        r.gave(got.elements)
        if (got.end !== null) {
          ended = true
          yield* close
          return Stream.concat(lines(got.elements), line(endOf(got.end)))
        }
        if (got.gone === true && o.lost !== undefined) {
          ended = true
          mark("router: its record gone for it")
          yield* close
          return Stream.concat(lines(got.elements), line(o.lost()))
        }
        if (got.elements.length === 0 && (yield* gone)) { ended = true; yield* left; return Stream.empty }
        // (past its attach's bound: what it was given written, then "still running", its record let go, decision 517)
        if (pastBound()) {
          ended = true
          mark("router: its attach's bound passed: still running")
          // (its leave accepted at the record before the last line, after which the router ends: LEAVE-ORDER)
          yield* close
          return Stream.concat(lines(got.elements), line({ running: { elements: from, received: o.received?.() ?? 0 } }))
        }
        if (got.elements.length === 0) yield* Effect.sleep(wait)
        wait = next(wait, got.elements.length > 0)
        return Stream.concat(lines(got.elements), Stream.unwrap(Effect.map(poll(from), loop)))
      }))
      // (the caller still there while its client reads slowly, and what it reads said: a touch at least every
      // `POLL_MAX`, and after each read while its producer waits, for as long as it has not written all it was given)
      // (a touch that fails is said, `forkFailed`; the stream's own polls read the same inbox, so the response ends on
      // their failure, not this one's)
      yield* Effect.forkScoped(Effect.gen(function* () {
        while (!ended) {
          yield* r.wait
          if (!ended && !r.caughtUp()) yield* touchPoll(from, true)
        }
      }).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : heldFailed(`a router's touch of its call's inbox failed: the touches stop`, cause))))
      // a caller that goes away (the response's stream fails or is dropped) interrupts the invocation at once
      const body = Stream.onExit(loop(first), () => ended ? Effect.void : o.stop)
      return HttpServerResponse.stream(body, { status: 200, contentType: "application/x-ndjson" })
    })
    /**
     * A router's sender of a call's elements within the input bound (ticket 111, src/input-meter.ts): each element, as
     * its body gives it, sent only once its callee has room for it, so a callee that applies slowly holds the request's
     * body back, and its client with it. `inwait` asks the callee how far it has applied (after the elements, an
     * actor's `~inwait`, answered through the call's inbox, `heard`; aside, a function call's input slot, `taken`);
     * one ask at a time, from the body's own fiber, so each comes after every element it counts.
     */
    const routerMeter = (inwait: (n: number, s: string, taken: (n: number) => void) => Effect.Effect<void, unknown>) => {
      const meter = inputMeter(), me = freshKey()
      let wake = Effect.runSync(Deferred.make<void>())
      const taken = (n: number) => { if (meter.heard(n) > 0) Effect.runSync(Deferred.succeed(wake, undefined)) }
      const asked = Effect.suspend(() => { const n = meter.ask(); return n === undefined ? Effect.void : inwait(n, me, taken) })
      // (traced only: the wait log its first element names, `waitLogOf`)
      let firstSent = true, waitLog: string | undefined
      return {
        heard: (a: AppliedSeen | undefined) => { const n = a?.find((x) => x.s === me)?.n; if (n !== undefined) taken(n) },
        send: (value: unknown, one: Effect.Effect<void, unknown>): Effect.Effect<void, unknown> => Effect.gen(function* () {
          let size = 0
          try { size = JSON.stringify(value)?.length ?? 0 } catch { size = 0 }
          if (firstSent) { firstSent = false; waitLog = waitLogOf(value) }
          meter.measured(size)
          for (;;) {
            yield* asked
            if (meter.room()) break
            yield* recordWait(waitLog)
            yield* Deferred.await(wake)
            wake = yield* Deferred.make<void>()
          }
          yield* one
          meter.sent()
          yield* asked
        })
      }
    }
    /** The interrupted end of a call that is no invocation (a receipt never submitted), answered as Http.handler does. */
    const interrupted = (ndjson: boolean) => ndjson
      ? HttpServerResponse.stream(Stream.fromIterable(pieces(JSON.stringify({ interrupted: true }) + "\n")), { status: 200, contentType: "application/x-ndjson" })
      : answerEnd({ interrupted: true })
    /**
     * A call's argument from its request (JSON text, empty for none). For a method or function that receives, the body
     * is NDJSON, read as it arrives: a line `{"argument": ...}` first (none: no argument), then a line
     * `{"element": ...}` per element, each given to `element` once `sent` is done (the invocation is sent), in order
     * (triggers from one sender arrive in order). A body that is not that is refused (`refused`), as Http.handler does.
     */
    // (`gaveUp`: an element whose send failed ends the call, its caller hearing interruption; no later one is sent)
    const readArgument = (request: HttpServerRequest.HttpServerRequest, receives: boolean, what: string, element: (value: unknown) => Effect.Effect<void, unknown>, gaveUp: Effect.Effect<void> = Effect.void): Effect.Effect<{ readonly argument: string; readonly sent: Deferred.Deferred<void> } | { readonly refused: HttpServerResponse.HttpServerResponse }, unknown, any> => Effect.gen(function* () {
      const sent = yield* Deferred.make<void>()
      if (!receives) return { argument: yield* request.text, sent }
      const opening = yield* Deferred.make<{ readonly text: string } | { readonly error: string }>()
      let firstLine = true
      // (for tests, traced only: a request with `x-shem-test-read-log: <name>` has each element line this router takes
      // from its body recorded in the log `<name>`, in order, so that a check counts what the router has read, not what
      // its client has written: IB-G4, scripts/input-bound.mjs, ticket 111)
      const readLog = traced() ? request.headers["x-shem-test-read-log"] : undefined
      yield* pumpLines(request, (o, line) => Effect.gen(function* () {
        if (firstLine) {
          firstLine = false
          if (Object.hasOwn(o, "argument")) return yield* Deferred.succeed(opening, { text: o.argument === undefined ? "" : JSON.stringify(o.argument) })
          yield* Deferred.succeed(opening, { text: "" })
        }
        if (!Object.hasOwn(o, "element")) return yield* Effect.fail(`a body line after the first is not an element: ${line.slice(0, 200)}`)
        if (readLog !== undefined) yield* (Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: readLog }), (c: any) => c.record.trigger({ at: Date.now(), agent: "", text: "read" }))).pipe(Effect.ignore) as Effect.Effect<void>)
        yield* Deferred.await(sent)
        const done = yield* Effect.exit(element(o.element))
        if (done._tag === "Failure") { yield* gaveUp; return yield* Effect.fail(`an element could not be sent: ${Cause.pretty(done.cause).slice(0, 300)}`) }
      }), (why) => Effect.andThen(Deferred.succeed(opening, { error: `the body is not NDJSON of an argument and elements: ${why}` }),
        Effect.logError(`${what}: the body stopped: ${why}`)), Deferred.succeed(opening, { text: "" }))
      // (a body that ends with no line: no argument)
      const opened = yield* Deferred.await(opening)
      if ("error" in opened) return { refused: respond(400, { error: opened.error }) }
      return { argument: opened.text, sent }
    })
    /** A call's elements from an offset, polled from its inbox `handle` (each poll telling the inbox its caller is still
     *  there: one gone has its call interrupted, `actor` and `key` saying whose, `actor` "" for a function's), with its
     *  end if it has come (handed to the inbox after every element). */
    // (the end goes to the inbox, a durable agent, as the elements do, by trigger: the router's agent is ephemeral, its
    // invocation ends with a caller that goes away, and Golem's `complete_promise` on a promise it owned then never
    // returns, so an actor completing it hung for good, ticket 26. The reply-to is marked `endTo: "inbox"` and carries
    // no promise: the router makes none (decision 509: it stored one per request, never completed nor awaited, G31), as
    // Golem traps an ephemeral agent whose wait for a promise lasts 60 s (`suspend.ephemeral_max_sleep`), a wait that
    // interrupting it does not end: a router that awaited its promise aside was killed 60 s into any response its client
    // had not read to the end)
    // (`heard`: what the actor has applied of this router's elements, as each poll answers it: the input bound, ticket 111)
    const following = (handle: string, actor: string, key: string, router: string, mark: Mark = noMark, test: PollTest = {}, heard?: (applied: AppliedSeen | undefined) => void) => Effect.gen(function* () {
      let polls = 0, wakes = 0, touched = false, looked = Date.now()
      // (this router, a holder of the call's inbox, Invariant Q: its reader, which names itself in each call)
      const holder = JSON.stringify(yield* selfHolder)
      // (`from`: what the router has been given; `read`: what it has written, as its client takes it; `touch`: a poll
      // that takes nothing, from a router that has not written all it was given, `Waiting`)
      return (from: number, o: PollAs = {}) => Effect.gen(function* () {
        const touch = o.touch === true
        // (traced: its first touch failed, its failure's log write to block this router's instance, `forkKept`)
        if (touch && o.aside === true && (test.touchFail ?? 0) > 0 && !touched) { touched = true; return yield* Effect.fail(new Error(`an injected failure of a router's touch of ${handle} (x-shem-test-touch-fail; x-shem-test-log-block-${test.touchFail})`)) }
        const asked = Date.now()
        const read = { touch, read: o.read?.n, readChars: o.read?.chars }
        // (the first poll's test hooks only, traced: router-poll-failed, router-poll-bounded)
        const hooks = polls === 0 && !touch ? test : {}
        const got = (yield* pollWithin(Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, handle), (c: any) =>
          c.poll({ from, actor, key, router, ...read, holder, ...(traced() && heldHandedOff > 0 ? { failed: heldHandedOff } : {}) }))), handle, hooks)) as PollAnswer & { readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly stale?: boolean; readonly arm?: boolean; readonly room?: typeof Room.Type; readonly waits?: boolean; readonly more?: boolean; readonly came?: { readonly pushes?: ReadonlyArray<number>; readonly finish?: number; readonly polls?: number; readonly polled?: number; readonly held?: number } }
        // (what its producer waited for room for, this router's reads have made: it is woken)
        // (its inbox deleted under it: `Unconfirmed`, named, decision 613; its slot freed under it, decision 591 (it was
        // taken as gone): over, interrupted)
        if (got.stale === true || got.unconfirmed !== undefined) return { elements: [] as ReadonlyArray<string>, end: staleEnd(got, handle, slotOf(handle)?.handle ?? handle, actor === "" ? "function" : "actor", actor === "" ? key : actor), waits: false }
        heard?.((got as { readonly applied?: AppliedSeen }).applied)
        // (the wake forked, never awaited here: a poll that waited on it held this router's next poll for as long as the
        // wake took, up to `ROUTER_WAIT`, past its caller's lease (ticket 145). It ends with this router's invocation at
        // the latest; one that fails or is cut short so is answered `room` again, `WAKE_AGAIN`)
        if (got.room !== undefined) yield* Effect.forkDetach(wakeProducer(slotOf(handle)?.handle ?? handle, got.room, { hold: test.wakeHold, fail: test.wakeFailOnce === true && wakes++ === 0 }))
        if (touch) return { elements: [] as ReadonlyArray<string>, end: null, waits: got.waits === true }
        // (an actor's call with no end yet: every `WATCH_PACE`, its actor's agent's status, a host call. One Golem has
        // left Failed, its invocation trapped, runs no more of the call and sends it no end, so the call ends
        // interrupted now, as a crash ends it in Shem's actor host, decision 636 (ticket 489; mutant
        // failed-agent-unwatched): before, its caller heard nothing until its request's own limit)
        if (actor !== "" && got.end === null && Date.now() - looked >= WATCH_PACE) {
          looked = Date.now()
          const failed = yield* actorAgentFailed(actor, key)
          if (failed) {
            yield* Effect.logWarning(`shem-golem: ${actor}/${key}'s agent is Failed (an invocation of it failed, so Golem runs none of the call): the call ${handle} ends interrupted`)
            mark(`poll ${polls}: the actor's agent is Failed: the call ends interrupted`)
            return { elements: got.elements, end: toJson({ t: "end", handle, exit: { _tag: "Interrupt" }, toCaller: true }), waits: false }
          }
        }
        // (traced: every poll that took over 100 ms, the first, and the one with the end; with the inbox's times)
        polls++
        if (polls === 1 || got.end !== null || Date.now() - asked > 100) {
          // (the first names its inbox's slot: scripts/mid-call.mjs reads the call's `held` by it)
          if (polls === 1) mark(`poll: of ${handle}`)
          mark(`poll ${polls}: asked`, asked)
          if (got.came?.polled !== undefined) mark(`poll ${polls}: inbox ran it (its poll ${got.came.polls})`, got.came.polled)
          mark(`poll ${polls}: answered${got.end !== null ? " with the end" : ""}`)
        }
        if (got.end !== null) {
          for (const [i, t] of (got.came?.pushes ?? []).entries()) mark(`inbox: element ${i} came`, t)
          if (got.came?.finish !== undefined) mark("inbox: the end came", got.came.finish)
          // (an end that came before elements it counts, held until they were in: decision 462, router-stream-late-element)
          if (got.came?.held !== undefined) mark(`inbox: the end came before ${got.came.held} of its elements, held for them`)
        }
        return { elements: got.elements, end: got.end, waits: got.waits === true }
      }) as Effect.Effect<Polled>
    })
    /** The reply-to of a router's call: its inbox, which keeps its elements and its end. (`reads`: the router polls only
     *  as it has written what it had, so what its caller holds is bounded, `Waiting`.) */
    // (`reader`: this router, its inbox's reader, whose agent the call's writer watches, Invariant Q; `made`: the router
    // made it first, `claimInbox`; `late`: for tests, traced only, the index of an element its producer sends after its
    // end, `lateForTest`)
    const inboxReply = (handle: string, reader: Holder, late?: number, pushFirst?: boolean, stallFirst?: boolean, fence?: boolean): Address => ({ kind: "client", id: toJson({ inbox: handle, inboxType: helper.inbox, endTo: "inbox", reads: true, reader, made: true, ...(fence === true ? { fence } : {}), ...(late !== undefined ? { late } : {}), ...(pushFirst === true ? { pushFirst } : {}), ...(stallFirst === true ? { stallFirst } : {}) }) })
    /**
     * `POST /fn/<name>`: a call of a function this component serves (its `functions`), run in a worker agent as an
     * actor's call of it is, answered as Http.handler answers (ticket 18): JSON, or NDJSON for a function that streams or
     * receives (its body NDJSON then, read as it arrives); the caller's idempotency key becomes the call's; a caller
     * that goes away interrupts it. A function's other routes (`/fn/<name>/...`) go here too; a path that is none of
     * them is left to the actors' routes, as Http.handler leaves it (`undefined`).
     */
    /** For tests, traced only: the index `x-shem-test-late-element` names, the element its producer is to send after its
     *  end (`lateForTest`), or none. */
    const lateOf = (request: HttpServerRequest.HttpServerRequest): number | undefined => {
      const header = traced() ? request.headers["x-shem-test-late-element"] : undefined
      return header !== undefined && Number.isInteger(Number(header)) ? Number(header) : undefined
    }
    const functionRoute = (request: HttpServerRequest.HttpServerRequest, rest: ReadonlyArray<string>, router: string, deadline: number, mark: Mark = noMark) => Effect.gen(function* () {
      if (rest.length !== 1) return undefined
      const name = rest[0]!
      const at = timeOf(request)
      if (at === null) return respond(400, { error: "Trigger-At is not an RFC 3339 date-time (2026-12-24T09:00:00Z)" })
      const svc = (yield* catalog).get(name)
      if (svc === undefined) return respond(404, { error: `no function ${JSON.stringify(name)}` })
      const f = svc.definition
      const receives = f.schemas.receives.ast._tag !== "Never", streams = f.schemas.emits.ast._tag !== "Never"
      // (a function that streams or receives has no triggered calls: refused, not run now in place of then)
      if (at !== undefined && (streams || receives)) return respond(400, { error: `${name} streams or receives, so it cannot be triggered` })
      // (what the caller sends goes to the call's input slot (decision 591, F2), which its worker polls: claimed before
      // the body is read, as its elements go there as they come; one Golem does not start in time, or every slot held
      // for its bound, ends the request 503 as the inbox's claim does. A request answered before its run is sent
      // releases it as unsent: freed at once)
      // (for tests, traced only: `x-shem-test-handle`, the call's handle, `http-` and its value, so that a check can put
      // calls in the pool inbox and worker claim agent it names, both chosen by the handle's hash: scripts/mid-call.mjs)
      const testHandle = traced() ? request.headers["x-shem-test-handle"] : undefined
      const handle = `http-${testHandle ?? freshKey()}`
      let input: string | undefined
      if (receives) {
        const got = yield* Effect.exit(claimInbox(`in:${handle}`, { kind: "function", name }, deadline, false, true))
        if (got._tag === "Failure") {
          const x = exhaustedIn(got.cause)
          if (x !== undefined) return unavailableResponse(x)
          const e = notStartedOf(got.cause)
          if (e !== undefined) return unavailableResponse(notStarted(e))
          return yield* Effect.orDie(Effect.failCause(got.cause))
        }
        input = got.value
      }
      const unsentInput = Effect.suspend(() => input === undefined ? Effect.void : releaseInput(input, true))
      // (within the input bound: its input slot read aside while its run has not taken what was sent, ticket 111)
      const inMeter = routerMeter((n, _s, taken) => Effect.asVoid(Effect.forkChild(takenBy(input!, n, taken))))
      const read = yield* readArgument(request, receives, name, (value) => inMeter.send(value, sendToCall(input!, value, false)))
      if ("refused" in read) { yield* unsentInput; return read.refused }
      const refused = argumentRefused(f.schemas, name, read.argument)
      if (refused) { yield* unsentInput; return refused }
      // (no argument, or none given where it may be left out: as its Schema writes undefined)
      let argument: unknown
      try { argument = takesNothingOf(f.schemas.argument) || read.argument.trim() === "" ? encodeJson(f.schemas.argument, undefined) : JSON.parse(read.argument) }
      catch { yield* unsentInput; return respond(400, { error: "the argument does not match the method's Schema" }) }
      // a call triggered (`Prefer: respond-async`), at the time a `Trigger-At` header gives (else now): kept as a
      // function's `triggerAt` is, by its own worker (`keepTimed`, this router its keeper), whose run Golem schedules then,
      // with the caller's key, through the implementation this component serves; one for
      // now is triggered at once, this router its holder. 202 once kept (ticket 21: the router ran it at once, and
      // answered at its end). Its worker does not take this router's end for a cancel (`triggered`)
      if (!streams && !receives && (at !== undefined || triggeredBy(request))) {
        const kept = yield* Effect.exit(Effect.scoped(Effect.gen(function* () {
          const ft = `ft-${freshKey()}`
          const holder = yield* selfHolder
          const call = { t: "call", name, argument, key: routerKeyOf(request.headers).key, replyTo: { kind: "void" }, triggered: true }
          if (at === undefined) {
            // (its worker claimed first, decision 598: every one held for its bound, 503 `Exhausted`)
            const wk = yield* claimWorker(ft, { kind: "function", name }, { kind: "void" } as Address, deadline)
            yield* (yield* ShemFunction.client.get({ handle: wk.worker })).run.trigger({ wire: toJson({ ...call, handle: ft, holder, worker: wk.at }) })
          }
          else yield* keepTimed(call, at.getTime(), holder)
        })))
        if (kept._tag === "Failure") {
          const x = exhaustedIn(kept.cause)
          if (x !== undefined) return unavailableResponse(x)
          return yield* failed500(`a triggered call of ${name} could not be kept`, "the call could not be kept", kept.cause)
        }
        return accepted(at)
      }
      // (for tests, traced only: `x-shem-test-late-element`, as for an actor's call: its run holds that element and sends
      // it after its end, and the call is answered once its end is in, router-fn-stream-late-element)
      const late = lateOf(request)
      // (the call's inbox claimed first, a slot of a pool inbox (decision 591), so that its run can be fenced there; one
      // Golem does not start in time ends the request 503, nothing sent, as does every slot held for its bound,
      // `Exhausted`)
      const claimed = yield* Effect.exit(claimInbox(handle, { kind: "function", name }, deadline))
      if (claimed._tag === "Failure") {
        yield* unsentInput
        const x = exhaustedIn(claimed.cause)
        if (x !== undefined) return unavailableResponse(x)
        const e = notStartedOf(claimed.cause)
        if (e !== undefined) return unavailableResponse(notStarted(e))
        return yield* Effect.orDie(Effect.failCause(claimed.cause))
      }
      const inbox = claimed.value
      // (for tests, traced only: `x-shem-test-stall-first` "sent", the run sent but its begin not looked for, so that the
      // router refuses it at its deadline and finds it begun; "late", the run not sent, refused at the deadline, and the
      // inbox left for the check (`x-shem-test-late`: the worker's handle and its wire), which starts the run itself, as
      // Golem might after its caller gave up, router-first-call-stall)
      const stall = traced() ? request.headers["x-shem-test-stall-first"] : undefined
      const callKey = routerKeyOf(request.headers).key
      // (this router the call's starter and its inbox's reader, Invariant Q: named in the wire, `holder`, and the reply-to)
      const me = yield* selfHolder
      const replyTo = inboxReply(inbox, me, late, traced() && request.headers["x-shem-test-push-first"] === "1", stall === "1", true)
      // (its worker claimed, decision 598: every one held for its bound ends the request 503 `Exhausted`, its inbox and
      // input slot let go as unsent)
      const claimedW = yield* Effect.exit(claimWorker(handle, { kind: "function", name }, replyTo, deadline))
      if (claimedW._tag === "Failure") {
        yield* closeInbox(inbox, undefined, true)
        yield* unsentInput
        const x = exhaustedIn(claimedW.cause)
        if (x !== undefined) return unavailableResponse(x)
        const e = notStartedOf(claimedW.cause)
        if (e !== undefined) return unavailableResponse(notStarted(e))
        return yield* Effect.orDie(Effect.failCause(claimedW.cause))
      }
      const wk = claimedW.value
      const wire = toJson({ t: "call", handle, name, argument, key: callKey, replyTo, ...(input !== undefined ? { input } : {}), holder: me, worker: wk.at })
      // (`fence-held`: as "late", and the refusing fence held past its bound, `runFenced`'s `held`: the call is answered
      // `Unconfirmed`, router-unconfirmed)
      // (its follower made before the run is sent: `selfHolder`, a host call, fails nothing once the run may have begun,
      // decision 615)
      const followed = yield* following(inbox, "", name, router, mark, pollTestOf(request))
      const fenced = yield* runFenced(name, wk.worker, inbox, wire, deadline - FENCE_RESERVE, deadline, mark, stall === "late" ? "unsent" : stall === "sent" ? "unlooked" : stall === "fence-held" ? "held" : undefined)
      if (fenced !== "begun") {
        // (its fence unanswered, the run may yet begin: `Unconfirmed`, decision 596; refused, `NotStarted`)
        const refused = unavailableResponse(notStarted(new NotStarted({ kind: "function", name }), fenced.ran ? "its run's refusing fence was not answered by its deadline, so whether the run began is not known" : undefined))
        // (the late run's header names its worker, which the check runs it on; its slot is left to the run's begin, or
        // to the claim agent's watch)
        if (stall === "late" || stall === "fence-held") return HttpServerResponse.setHeaders(refused as HttpServerResponse.HttpServerResponse, { "x-shem-test-late": encodeURIComponent(JSON.stringify({ handle, worker: wk.worker, wire })) })
        yield* workerUnsent(handle, wk.at)
        yield* closeInbox(inbox, undefined, true)
        yield* unsentInput
        return refused
      }
      yield* Deferred.succeed(read.sent, undefined)
      return yield* answering({
        poll: followed,
        close: closeInbox(inbox),
        stop: interrupt("", name, inbox, Date.now() + ROUTER_WAIT),
        streams: late !== undefined && !receives ? false : streams || receives
      }, mark)
    })
    /** A `Trigger-At` time, read by the one rule every server reads (`Http.parseRfc3339`: an RFC 3339 date-time,
     *  strictly), or `null` for anything else. */
    const rfc3339 = (text: string): Date | null => ShemHttp.parseRfc3339(text) ?? null
    /** A `Prefer: respond-async` request's 202, as `Http.handler` answers it: `Preference-Applied: respond-async`, and,
     *  for one with `Trigger-At`, the time kept (as `toISOString` prints it). */
    const accepted = (at: Date | undefined) => HttpServerResponse.setHeaders(respond(202, null),
      { "preference-applied": "respond-async", ...(at !== undefined ? { "trigger-at": at.toISOString() } : {}) })
    /** Whether a request asks to be answered once its call is sent, not at its end (`Prefer: respond-async`). */
    const triggeredBy = (request: HttpServerRequest.HttpServerRequest) => /(^|[\s,;])respond-async($|[\s,;=])/i.test(request.headers["prefer"] ?? "")
    /** A request's `Trigger-At` time: none (`undefined`), or `null` for one that is not an RFC 3339 date-time. */
    const timeOf = (request: HttpServerRequest.HttpServerRequest): Date | null | undefined => {
      const header = request.headers["trigger-at"]
      return header === undefined ? undefined : rfc3339(header)
    }
    /**
     * The inspection routes on this router (decision 496), answered as `Http.handler` answers them: their verifier
     * (`inspection`, read at each request) applied as `Http.verified` applies it (401 for what it refuses, 403 with
     * none), then `GET /<actor>`, the type's live actors (ticket 65): its agents, by one `workers/find` listing through
     * Golem's REST API (`restActors`, decision 502: only here, behind the gate), a page of them in key order, each with
     * its creation time. Only with `cleanup` (501 without it: the REST API, and the reaping that keeps the agents Golem
     * makes for ids never created out of the list). `undefined`: not an inspection route.
     */
    /** `GET /<actor>?methods`: the actor type's methods and their Schemas (ticket 459), from its definition alone, as
     *  Http.handler answers it (`methodsBody`): no agent is asked or made. Its status is core's mapping's for a result
     *  (`answerEnd`), never a literal chosen here (rule 17). */
    const methodsOne = (d: ActorDefinitionBase<any, any, any>) => HttpServerResponse.setHeaders(answerEnd({ result: methodsBody(d) }) as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
    /** `GET /<actor>?modes`: the actor type's modes and the moves its `next` tables declare (ticket 511), from the
     *  implementation this component hosts, as Http.handler answers it (`modesBody`): no agent is asked or made. A type
     *  another component hosts (`remote`) is known here by its definition only: 501, as Http.handler over a provider
     *  that does not host it answers (`notHosted`). */
    const modesOne = (d: ActorDefinitionBase<any, any, any>) => {
      const impl = options.actors.find((a) => a.definition.name === d.name)
      if (impl === undefined) return HttpServerResponse.setHeaders(respond(501, notHosted("golem", d.name, "modes")) as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
      return HttpServerResponse.setHeaders(answerEnd({ result: modesBody(impl as never) }) as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
    }
    /** `GET /<actor>?permissions`: the type's static graph (ticket 512), `Actor.permissions` of the implementation this
     *  component hosts, as Http.handler answers it (`permissionsBody`): no agent is asked or made; 501 as for modes. */
    const permissionsOne = (d: ActorDefinitionBase<any, any, any>) => {
      const impl = options.actors.find((a) => a.definition.name === d.name)
      if (impl === undefined) return HttpServerResponse.setHeaders(respond(501, notHosted("golem", d.name, "permissions")) as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
      return HttpServerResponse.setHeaders(answerEnd({ result: permissionsBody(impl as never) }) as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
    }
    /**
     * `GET /<actor>/<key>`: one actor, read-only (ticket 66), by its agent's `inspect`, asked only once Golem's metadata
     * says the agent is there (`isThere`, which makes nothing): an id never created, or an argument key never called,
     * is 404 and no agent is made for it. 400 for a key its constructor refuses, as calls say it.
     */
    const inspectOne = (d: ActorDefinitionBase<any, any, any>, key: string) => Effect.gen(function* () {
      let id: ActorId<string>
      try { id = canonicalId(d, { actor: d.name, key } as ActorId<string>) } catch { return respond(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, key) }) }
      const missing = () => respond(404, { error: `no actor ${JSON.stringify(d.name)} with key ${JSON.stringify(id.key)}` })
      const agentKeyOf = agentKey(d.name, id.key)
      if (!(yield* isThere(d.name, agentIdText(agentName(d.name), agentKeyOf)))) return missing()
      const read = yield* Effect.exit(Effect.scoped(Effect.flatMap(agentOf(d.name).client.get({ key: agentKeyOf }), (target: any) => target.inspect({}))) as Effect.Effect<string, unknown>)
      if (read._tag === "Failure") {
        // (an actor of another protocol refused the look: 503, decision 584, old-agent-skew-inspect-refused)
        const refused = refusalIn(read.cause, { kind: "actor", name: d.name, key: id.key })
        if (refused !== undefined) return unavailableResponse(refused)
        yield* Effect.logError(`inspecting ${d.name}/${id.key} failed: ${Cause.pretty(read.cause)}`)
        return respond(500, { defect: "the actor could not be inspected" })
      }
      const doc = JSON.parse(read.value) as Record<string, unknown> | null
      if (doc === null) return missing()
      return HttpServerResponse.setHeaders(respond(200, { ...doc, key: id.key }) as unknown as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
    })
    /** A listing past its bound (decision 502): refused whole, never answered in part. */
    /** A listing past what one listing reads (`FIND_PAGES * FIND_COUNT`, 10000 agents): not a call's end and not
     *  transient, so 501 Unsupported with what to use instead, never a 503 (only `endStatus` answers 503). */
    const tooMany = (what: "calls" | "actors") => ({ error: `the component has more agents than a listing reads (${FIND_PAGES * FIND_COUNT})`, unsupported: what, instead: "golem agent list" })
    /**
     * `GET /?calls`: the calls kept (ticket 67), as `Http.handler` answers it (400 for a query it cannot read, 404 for an
     * actor or function it does not know, 400 for a key its constructor refuses): receipts and timed calls from this
     * component's helper agents (`restCalls`, one `workers/find` listing of each helper type: decision 502), triggers
     * queued in an actor agent's invocation queue (`queuedCalls`, from its oplog), and, for one
     * actor, the invocations it serves now (`open`, by its agent's `inspect`, once Golem's metadata says the agent is
     * there); filtered, ordered and paged by `callPageFrom`. 501 without `cleanup` (no REST API to list with); 503 past
     * the listing's bound.
     */
    const callsRoute = (url: URL) => Effect.gen(function* () {
      const noStore = (r: unknown) => HttpServerResponse.setHeaders(r as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
      const asked = callsOf(url)
      if (typeof asked === "string") return respond(400, { error: asked })
      let scope = asked.scope
      if (scope.fn !== undefined && (yield* catalog).get(scope.fn) === undefined) return respond(404, { error: `no function ${JSON.stringify(scope.fn)}` })
      const d = scope.actor === undefined ? undefined : known.get(scope.actor)
      if (scope.actor !== undefined && d === undefined) return respond(404, { error: `no actor ${JSON.stringify(scope.actor)}` })
      if (d !== undefined && scope.key !== undefined) {
        try { scope = { ...scope, key: canonicalId(d, { actor: d.name, key: scope.key } as ActorId<string>).key } }
        catch { return respond(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, asked.scope.key!) }) }
      }
      const api = options.cleanup?.()
      if (api === undefined)
        return noStore(respond(501, { error: "listing the calls kept on Golem needs cleanup (Golem's REST API URL and token): its receipts and timed calls are agents, listed through it", unsupported: "calls", instead: "host({ cleanup: ShemGolem.cleanupFromEnv }) with SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN; or shem inspect <actor> <key> for one actor's timers and the invocations it serves" }))
      const kinds = asked.kinds
      // (functions' timed calls, their workers, only for a listing that can hold them: never one actor's, whose timed
      // calls are its own timers, read from it below (`inScope`), so a function worker's refusal never answers for the
      // actor, old-agent-skew-actor-calls-refused, decision 589)
      const want = { receipts: kinds.length === 0 || kinds.includes("submitted"), timers: scope.actor === undefined && asked.state !== "ended" && (kinds.length === 0 || kinds.includes("timed")) }
      // (calls queued in Golem's invocation queue for actors: triggers, never ended, not to a function; and those of a
      // protocol this Shem does not read, `unread`)
      const queued = scope.fn === undefined && asked.state !== "ended" && (kinds.length === 0 || kinds.includes("triggered") || kinds.includes("unread"))
      const listed = yield* Effect.exit(Effect.flatMap(restCalls(api, want), (kept) => kept === "too many" || !queued ? Effect.succeed(kept)
        : Effect.map(queuedCalls(api, scope), (more) => more === "too many" ? more : [...kept, ...more])))
      if (listed._tag === "Failure") {
        // (an agent of another protocol among those listed refused its look: 503, as the guard answers it, decision 584)
        const refused = refusalIn(listed.cause, whoOfAgent)
        if (refused !== undefined) return noStore(unavailableResponse(refused))
        yield* Effect.logError(`listing the calls kept failed: ${Cause.pretty(listed.cause)}`)
        return respond(500, { defect: "the calls could not be listed" })
      }
      if (listed.value === "too many") return noStore(respond(501, tooMany("calls")))
      const all = [...listed.value]
      // (one actor: the invocations it serves now, as inspect shows them, and the timed calls it keeps among its own
      // timers, decision 504, ticket 67; none for one that is not there. An actor's timed calls are listed only so, one
      // actor at a time: `callPageFrom` says so on a wider listing, on every provider)
      const open = kinds.length === 0 || kinds.includes("open"), timed = kinds.length === 0 || kinds.includes("timed")
      if (d !== undefined && scope.key !== undefined && (open || timed) && asked.state !== "ended") {
        const key = scope.key
        const agentKeyOf = agentKey(d.name, key)
        if (yield* isThere(d.name, agentIdText(agentName(d.name), agentKeyOf))) {
          if (open) {
            const read = yield* Effect.exit(Effect.scoped(Effect.flatMap(agentOf(d.name).client.get({ key: agentKeyOf }), (target: any) => target.inspect({}))) as Effect.Effect<string, unknown>)
            // (an actor of another protocol refused the look: 503, never listed as serving nothing, decision 584,
            // old-agent-skew-actor-calls-refused)
            const refusedOpen = read._tag === "Failure" ? refusalIn(read.cause, { kind: "actor", name: d.name, key }) : undefined
            if (refusedOpen !== undefined) return noStore(unavailableResponse(refusedOpen))
            if (read._tag === "Success") {
              const doc = JSON.parse(read.value) as { readonly serving?: ReadonlyArray<{ readonly handle: string; readonly method: string }> } | null
              if (doc !== null) all.push(...openCalls(d.name, key, doc.serving ?? []))
            }
          }
          if (timed) {
            const read = yield* Effect.exit(Effect.scoped(Effect.flatMap(agentOf(d.name).client.get({ key: agentKeyOf }), (target: any) => target.timed({}))) as Effect.Effect<string, unknown>)
            if (read._tag === "Failure") {
              const refused = refusalIn(read.cause, { kind: "actor", name: d.name, key })
              if (refused !== undefined) return noStore(unavailableResponse(refused))
              yield* Effect.logError(`listing ${d.name}'s timed calls failed: ${Cause.pretty(read.cause)}`)
              return respond(500, { defect: "the calls could not be listed" })
            }
            all.push(...actorTimedCalls(d.name, key, (JSON.parse(read.value) as ReadonlyArray<{ readonly at: number; readonly wire: string; readonly id: string }>).map((t) => ({ ...t, wire: asKept(fromJson(t.wire)) }))))
          }
        }
      }
      return noStore(respond(200, callPageFrom(all, { ...asked, scope })))
    })
    /**
     * `GET /?events` (ticket 68): Golem's router has no process-wide stream of its agents' events (each actor's agent's
     * oplog records the wires delivered to it, as its `deliver` invocations; no log line is written for them, decision
     * 502), so it answers 501, naming `shem events <actor> <key> --golem`, which follows one agent's oplog through
     * `golem agent oplog`.
     */
    const eventsRoute = () => HttpServerResponse.setHeaders(respond(501, {
      error: "Golem has no process-wide stream of its agents' events: each actor's agent's oplog records the wires delivered to it",
      unsupported: "events",
      instead: "shem events <actor> <key> --golem (one actor's deliveries, from its agent's oplog through golem agent oplog)"
    }) as unknown as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
    /**
     * `GET /<actor>/<key>/history` (ticket 69): one actor's turns, from its agent's oplog, read through Golem's REST
     * API with the router's `cleanup` credentials (`actorOplog`: nothing is listed, no agent woken) and mapped to Shem's wires
     * (`historyOfOplog`), a page of them by turn. Asked only once Golem's metadata says the agent is there (`isThere`,
     * which makes nothing): an id never created is 404 and no agent is made for it. 400 for a key its constructor
     * refuses or a page it cannot read; 501 without `cleanup` (criterion 7: the route is configured with the rest of
     * the router's reads of other agents). Reads only: no invocation of the actor's agent.
     */
    const historyOne = (d: ActorDefinitionBase<any, any, any>, key: string, url: URL) => Effect.gen(function* () {
      let id: ActorId<string>
      try { id = canonicalId(d, { actor: d.name, key } as ActorId<string>) } catch { return respond(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, key) }) }
      const page = historyQueryOf(url)
      if (typeof page === "string") return respond(400, { error: page })
      const noStore = (r: unknown) => HttpServerResponse.setHeaders(r as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
      const api = options.cleanup?.()
      if (api === undefined)
        return noStore(respond(501, { error: "an actor's history on Golem needs cleanup (Golem's REST API URL and token), as the router's other reads of its agents do", unsupported: "history", instead: "host({ cleanup: ShemGolem.cleanupFromEnv }) with SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN; or shem history <actor> <key> --golem" }))
      const name = agentIdText(agentName(d.name), agentKey(d.name, id.key))
      if (!(yield* isThere(d.name, name))) return respond(404, { error: `no actor ${JSON.stringify(d.name)} with key ${JSON.stringify(id.key)}` })
      // (the oplog read, mapped and its page's body written as one step: a failure anywhere in it, the host's or the
      // mapping's, is this 500, logged, and named in its body, which only a caller the gate let through sees)
      const read = yield* Effect.exit(Effect.flatMap(actorOplog(api, d.name, name), (docs) => Effect.sync(() => {
        const mapped = historyOfOplog(docs)
        const shown = historyPageFrom(mapped.turns, page)
        return JSON.parse(JSON.stringify({ actor: d.name, key: id.key, turns: shown.turns, next: shown.next, ...(mapped.starts === undefined ? {} : { starts: mapped.starts }) })) as unknown
      })))
      if (read._tag === "Failure") {
        yield* Effect.logError(`reading ${d.name}/${id.key}'s history failed: ${Cause.pretty(read.cause)}`)
        const why = Cause.squash(read.cause)
        return respond(500, { defect: `the actor's history could not be read: ${String((why as { message?: unknown })?.message ?? why).split("\n")[0]!.slice(0, 300)}` })
      }
      return noStore(respond(200, read.value))
    })
    /**
     * One known agent's whole oplog (`name`, an agent id as Golem renders it, which `isThere` has found, of the actor
     * type `actor`), through Golem's REST API (`GET .../workers/<name>/oplog`, the router's `cleanup` credentials, as
     * ticket 65's listing reads `workers/find`), each entry in the CLI's JSON shape (`oplogDocumentOfRest`). Not through
     * the host's oplog API: Golem checks a host read of another agent's oplog against an `oplog(<agent>) : read` grant,
     * and the router keeps Golem's default card, which grants a read of its own oplog only (ticket 69's Log). Paged by
     * index, `OPLOG_PAGE` entries a page, at most `HISTORY_PAGES` pages, until a page comes back empty. The fetch has no
     * AbortSignal and is never aborted (decision 502). A status other than 200 fails.
     */
    const actorOplog = (api: { readonly url: string; readonly token: string }, actor: string, name: string) => Effect.gen(function* () {
      const component = yield* restComponentOf(agentName(actor), hosted.has(actor))
      if (component === undefined) return [] as Array<OplogDocument>
      const docs: Array<OplogDocument> = []
      let from = 1
      for (let page = 0; page < HISTORY_PAGES; page++) {
        const r = yield* Effect.tryPromise(() => fetch(`${api.url.replace(/\/+$/, "")}/v1/components/${component}/workers/${encodeURIComponent(name)}/oplog?from=${from}&count=${OPLOG_PAGE}`, {
          headers: { authorization: `Bearer ${api.token}` }
        }).then(async (res) => ({ status: res.status, text: await res.text() })))
        if (r.status !== 200) return yield* Effect.fail(new Error(`Golem's oplog answered ${r.status}: ${r.text.slice(0, 200)}`))
        const items = ((JSON.parse(r.text) as { readonly entries?: ReadonlyArray<unknown> }).entries ?? [])
        const got = items.flatMap((x) => { const d = oplogDocumentOfRest(x); return d === undefined ? [] : [d] })
        if (got.length === 0) return docs
        docs.push(...got)
        from = Math.max(...got.map((d) => d.index)) + 1
      }
      return yield* Effect.fail(new Error(`its oplog has more than ${HISTORY_PAGES * OPLOG_PAGE} entries`))
    }) as Effect.Effect<Array<OplogDocument>, unknown>
    /**
     * Calls queued in Golem's invocation queue for Shem's actors (ticket 67): the actor agents with invocations queued
     * (Golem's `pendingInvocationCount` above 0: for one actor, its agent's metadata; else one `workers/find` listing of
     * each component the scope's actor types are in, `findQueued`), each one's oplog read (`actorOplog`) and its queued
     * `deliver`s not yet started (`queuedOfOplog`) listed as `keptCall` lists a kept wire: a trigger no caller waits on as
     * `triggered`, `pending`, with its idempotency key and its queued time as `submitted` (a request a caller waits on is
     * no kept call; a receipt's is listed as `submitted` from its inbox). Reads only: no agent is invoked, made or
     * deleted, and no fetch is aborted (decision 502).
     */
    const queuedCalls = (api: { readonly url: string; readonly token: string }, scope: { readonly actor?: string; readonly key?: string }): Effect.Effect<Array<ListedCall> | "too many", unknown> => Effect.gen(function* () {
      // (each with Golem's count of its pending invocations, which bounds those whose body Golem left out, G59;
      // TODO(ticket 107): a bound, not a match, until Golem's page gives such an entry its key)
      const agents: Array<{ readonly actor: string; readonly name: string; readonly key?: string; readonly pending: number }> = []
      if (scope.actor !== undefined && scope.key !== undefined) {
        const component = yield* restComponentOf(agentName(scope.actor), hosted.has(scope.actor))
        const name = agentIdText(agentName(scope.actor), agentKey(scope.actor, scope.key))
        const pending = component === undefined ? 0 : yield* queuedCount(api, component, name)
        if (pending > 0) agents.push({ actor: scope.actor, name, key: scope.key, pending })
      } else {
        const byComponent = new Map<string, Array<string>>()
        for (const actor of scope.actor !== undefined ? [scope.actor] : [...known.keys()]) {
          const component = yield* restComponentOf(agentName(actor), hosted.has(actor))
          if (component !== undefined) byComponent.set(component, [...(byComponent.get(component) ?? []), actor])
        }
        for (const [component, actors] of byComponent) {
          const found = yield* findQueued(api, component)
          if (found === "too many") return found
          for (const { id, pending } of found) {
            const type = id.slice(0, id.indexOf("("))
            const actor = actors.find((a) => agentName(a) === type || kebabName(agentName(a)) === type)
            if (actor === undefined) continue
            const key = paramText(id.slice(id.indexOf("(") + 1, -1))
            agents.push({ actor, name: id, ...(key !== undefined && isKey(key) ? { key } : {}), pending })
          }
        }
      }
      const read = yield* Effect.forEach(agents, ({ actor, name, key, pending }) => Effect.map(actorOplog(api, actor, name), (docs) => queuedCallsOfOplog(docs, actor, name, key, pending, asKept)), { concurrency: LIST_LOOKS })
      return read.flat()
    }) as Effect.Effect<Array<ListedCall> | "too many", unknown>
    /**
     * `POST /<actor>/<key>/<method>/receipts/<handle>/cancel` (ticket 70): a submitted invocation cancelled through
     * Shem's own interruption, the one a re-attached caller going away causes (`interrupt`, the end handed to the actor),
     * not Golem's `cancel-invocation`, which drops only a queued call. Its record (its inbox) is looked at by `peek`
     * (`peekRecord`: no reader registered, no element read; past its deadline, none); an end it has is answered at once, nothing interrupted; else the
     * actor is interrupted and the record looked at until its end is in (as an attach polls it), answered 200 with
     * `{"cancelled", "end"}`. A handle never submitted (no inbox there, by Golem's metadata: nothing asked), or another method's or
     * actor type's, answers `NOT_SUBMITTED`, as attach answers interrupted. 400, 404 and 503 as attach answers them.
     */
    const cancelRoute = (path: CancelPath | "bad", deadline: number, mark: Mark) => Effect.gen(function* () {
      if (path === "bad") return respond(400, { error: "the path is not URI-encoded" })
      const d = known.get(path.actor)
      if (!d) return respond(404, { error: `no actor ${JSON.stringify(path.actor)}` })
      if (!Object.hasOwn(d.methods, path.method)) return respond(404, { error: `${d.name} has no method ${JSON.stringify(path.method)}`, unavailable: { kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method: path.method }, ran: true } satisfies UnavailableFields })
      let id: string
      try { id = keyOf(path.actor, path.key) } catch { return respond(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema as Schema.Top, path.key) }) }
      if (!(yield* exists(path.actor, id))) return respond(404, { error: `no actor ${JSON.stringify(path.actor)} with key ${JSON.stringify(id)}` })
      const h = path.handle
      // (the handle is the caller's: its inbox is asked only once Golem's metadata says it is there, so no agent is
      // made, and none deleted, for a handle never submitted, decision 503)
      if (!(yield* isThere(undefined, agentIdText(helper.inbox, h)))) return respond(200, NOT_SUBMITTED)
      // (each look bounded and never failing, `pollWithin`: one failed or unanswered ends the cancel `Unconfirmed`, its
      // call's outcome not known, never the router's 500, decision 615)
      const unconfirmedCancel = (detail: string) => answerEnd(httpEnd(unconfirmedExit("actor", path.actor, detail)))
      const look = Effect.map(pollWithin(peekRecord(h), h, {}, false), (x) => x as PollAnswer & { readonly kept: typeof Kept.Type | null; readonly end: string | null })
      const first = yield* look
      if (first.unconfirmed !== undefined) return unconfirmedCancel(first.unconfirmed)
      if (first.kept === null || first.kept.actor !== path.actor || first.kept.method !== path.method) return respond(200, NOT_SUBMITTED)
      const endOf = (end: string) => endJsonOf((fromJson(end) as Extract<Wire, { t: "end" }>).exit ?? { _tag: "Interrupt" })
      if (first.end !== null) return respond(200, cancelledOf(true, endOf(first.end)))
      yield* interrupt(first.kept.actor, first.kept.key, h, Date.now() + ROUTER_WAIT)
      // (looked at every 25 ms, backing off to `POLL_MAX`, as an attach polls: until the end the interruption brings)
      for (let wait = 25; ; wait = Math.min(POLL_MAX, wait * 2)) {
        yield* Effect.sleep(wait)
        const got = yield* look
        if (got.unconfirmed !== undefined) return unconfirmedCancel(got.unconfirmed)
        if (got.end !== null) return respond(200, cancelledOf(false, endOf(got.end)))
        // (no record now: it ended and was deleted past its deadline between two looks)
        if (got.kept === null) return respond(200, NOT_SUBMITTED)
      }
    })
    /**
     * Timed triggers on this router (ticket 71): `POST /<actor>/<key>/<method>` or `POST /fn/<name>` with a valid
     * `Trigger-At` (with or without `Prefer: respond-async`), checked as the call routes check it, kept where the call
     * runs (decision 504: an actor method's among its actor's own timers, a `~later` with the timer's id; a function's
     * by its own worker, `keepTimed`) and answered 202 with the timer's
     * reference as the body and its id in `Shem-Timer`, beside `Preference-Applied` and the `Trigger-At` kept; and
     * `POST /<actor>/<key>/<method>/timers/<id>/cancel`, `POST /fn/<name>/timers/<id>/cancel`, its cancel
     * (`timedCancel`). `undefined`: none of these, or a refusal the call routes make before they read the body (no
     * such actor, method or function; one that streams or receives; a path or key that does not decode), left to them.
     */
    const timedRoute = (request: HttpServerRequest.HttpServerRequest, deadline: number) => Effect.gen(function* () {
      const dropping = timerCancelPathOf(request.url)
      if (dropping !== undefined) return yield* timedCancel(dropping)
      const at = timeOf(request)
      if (!(at instanceof Date)) return undefined
      let parts: Array<string>
      try { parts = new URL(request.url, "http://shem").pathname.split("/").filter(Boolean).map(decodeURIComponent); if (parts.length === 3) parts[1] = keyOfSegment(parts[1]!) } catch { return undefined }
      const routerKey = routerKeyOf(request.headers), idempotencyKey = routerKey.key
      // ---- a function's, as `functionRoute` checks it: its run, kept for a new worker, as that route's triggered call
      if (parts.length === 2 && parts[0] === "fn") {
        const name = parts[1]!
        const svc = (yield* catalog).get(name)
        if (svc === undefined) return undefined
        const f = svc.definition
        if (f.schemas.receives.ast._tag !== "Never" || f.schemas.emits.ast._tag !== "Never") return undefined
        const text = yield* request.text
        const refused = argumentRefused(f.schemas, name, text)
        if (refused) return refused
        let argument: unknown
        try { argument = takesNothingOf(f.schemas.argument) || text.trim() === "" ? encodeJson(f.schemas.argument, undefined) : JSON.parse(text) }
        catch { return respond(400, { error: "the argument does not match the method's Schema" }) }
        // (kept by its own worker, armed, its run scheduled at the time: `keepTimed`)
        const kept = yield* Effect.exit(Effect.flatMap(selfHolder, (me) => keepTimed({ t: "call", name, argument, key: idempotencyKey, replyTo: { kind: "void" }, triggered: true }, at.getTime(), me)))
        if (kept._tag === "Failure") {
          yield* Effect.logError(`a timed call of ${name} could not be kept: ${Cause.pretty(kept.cause)}`)
          return respond(500, { defect: "the call could not be kept" })
        }
        return timerAccepted({ fn: name }, kept.value, at)
      }
      // ---- an actor method's, as the call route checks it: its invoke, answered to no one, for the actor's agent
      if (parts.length !== 3 || parts[0] === undefined || parts[2] === undefined || parts[0] === "" || parts[2] === "") return undefined
      const [actor, key, m] = parts as [string, string, string]
      const d = known.get(actor)
      if (!d || !Object.hasOwn(d.methods, m)) return undefined
      const sc = (d.methods as Record<string, { schemas: MethodSchemas }>)[m]!.schemas
      if (sc.receives.ast._tag !== "Never" || (streaming.get(actor)?.has(m) ?? false)) return undefined
      const text = yield* request.text
      const refused = argumentRefused(sc, m, text)
      if (refused) return refused
      const prepared = prepare(actor, key, m, text)
      if ("error" in prepared) return respond(400, prepared)
      if (!(yield* exists(actor, prepared.key))) return respond(404, { error: `no actor ${JSON.stringify(actor)} with key ${JSON.stringify(prepared.key)}` })
      // (its agent made now, as the call route's scheduled `deliver` had it made: one of an actor type no component
      // hosts is 404, one Golem does not start in time 503, as that route answers them)
      const made = yield* Effect.exit(startedWithin("actor", actor, ensureMade(actor, prepared.key, true, deadline), deadline))
      if (made._tag === "Failure") {
        const e = notStartedOf(made.cause)
        if (e !== undefined) return unavailableResponse(notStarted(e))
        if (hosted.has(actor)) return yield* Effect.die(made.cause)
        return respond(404, { error: `no actor ${JSON.stringify(actor)}` })
      }
      // (kept among the actor's own timers, decision 504: a `~later` with the timer's id, by this component's sender for
      // the agent, awaited, so a cancel this 202 lets the caller make is enqueued at the agent after it)
      // (its `Idempotency-Key` given: one call with that key's calls when it fires, `sinkReplyTo`, ticket 141)
      const wire: Wire = { t: "invoke", handle: `wt-${freshKey()}`, method: m, argument: prepared.argument, key: idempotencyKey, replyTo: routerKey.given ? sinkReplyTo() : { kind: "void" }, ...(routerKey.given ? { scope: "" } : {}) }
      const timer = timerIdOf()
      const target: TimerTarget = { actor, key: prepared.key, method: m }
      const kept = yield* Effect.exit(sendWire(actor, prepared.key, wire, deadline, at.getTime(), undefined, timer))
      if (kept._tag === "Failure") {
        yield* Effect.logError(`a timed call of ${actor}.${m} could not be kept: ${Cause.pretty(kept.cause)}`)
        return respond(500, { defect: "the call could not be kept" })
      }
      return timerAccepted(target, timer, at)
    })
    /**
     * `POST /<actor>/<key>/<method>/timers/<id>/cancel`, `POST /fn/<name>/timers/<id>/cancel` (ticket 71), answered as
     * `Http.handler` answers them: 400 for a path not URI-encoded or a key that does not decode, 404 for no such actor,
     * method or function, else 200 with what the timer's agent says: `{"cancelled": true}` if it was pending for this
     * target and is now dropped (its `fire` then forwards nothing), else `{"cancelled": false}` (it fired, was cancelled
     * before, never existed, or is another target's). No actor is looked up or started, and no body read. An id with no
     * agent (never made, or deleted after its `fire`) is not asked, by Golem's metadata: no agent is made for it.
     */
    /** 202 for a timed call kept: its reference as the body, its id in `Shem-Timer`. */
    const timerAccepted = (target: TimerTarget, timer: string, at: Date) => HttpServerResponse.setHeaders(respond(202, timerRefOf(target, timer)),
      { "preference-applied": "respond-async", "trigger-at": at.toISOString(), [SHEM_TIMER]: timer })
    const timedCancel = (path: TimerCancelPath | "bad") => Effect.gen(function* () {
      if (path === "bad") return respond(400, { error: "the path is not URI-encoded" })
      let target = path.target
      if ("fn" in target) {
        if ((yield* catalog).get(target.fn) === undefined) return respond(404, { error: `no function ${JSON.stringify(target.fn)}` })
      } else {
        const d = known.get(target.actor)
        if (!d) return respond(404, { error: `no actor ${JSON.stringify(target.actor)}` })
        if (!Object.hasOwn(d.methods, target.method)) return respond(404, { error: `${d.name} has no method ${JSON.stringify(target.method)}`, unavailable: { kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method: target.method }, ran: false } satisfies UnavailableFields })
        try { target = { ...target, key: keyOf(target.actor, target.key) } } catch { return respond(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema as Schema.Top, target.key) }) }
      }
      const asked = yield* Effect.exit(cancelKept(target, path.timer))
      // (a keeper of another protocol refused it: 503, Unavailable ProtocolRefused, as a call not started is answered)
      const refused = asked._tag === "Failure" ? refusalIn(asked.cause, "fn" in target ? { kind: "function", name: target.fn } : { kind: "actor", name: target.actor, key: target.key, method: target.method }) : undefined
      if (refused !== undefined) return unavailableResponse(refused)
      if (asked._tag === "Failure") {
        yield* Effect.logError(`the timer ${path.timer} could not be cancelled: ${Cause.pretty(asked.cause)}`)
        return respond(500, { defect: "the timer could not be cancelled" })
      }
      return respond(200, asked.value ? TIMER_CANCELLED : TIMER_NOT_PENDING)
    })
    const inspectionRoute = (request: HttpServerRequest.HttpServerRequest) => Effect.gen(function* () {
      const url = new URL(request.url, "http://shem")
      const path = inspectionPath(request.method, url)
      if (path === undefined) return undefined
      // (the gate, before anything of the route is read: Http.handler's, inspectionGate; scripts/inspection-gate.mjs
      // checks that nothing in this router answers an inspection route before it)
      const web = new Request(url, { method: "GET", headers: Object.entries(request.headers).filter(([, v]) => typeof v === "string") as Array<[string, string]> })
      const refused = yield* inspectionGate(inspectionVerifierOf(options.inspection), web)
      if (refused !== undefined) return respond(refused.status, refused.body)
      const noStore = (r: unknown) => HttpServerResponse.setHeaders(r as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
      if (path._tag === "Calls") return yield* callsRoute(url)
      if (path._tag === "Events") return eventsRoute()
      const d = known.get(path.actor)
      if (!d) return respond(404, { error: `no actor ${JSON.stringify(path.actor)}` })
      if (path._tag === "Inspect") return yield* inspectOne(d, path.key)
      if (path._tag === "History") return yield* historyOne(d, path.key, url)
      // (an actor type's methods and their Schemas, from its definition alone, as Http.handler answers it: ticket 459)
      if (path._tag === "Methods") return methodsOne(d)
      // (its modes, from the implementation hosted here, as Http.handler answers them: ticket 511)
      if (path._tag === "Modes") return modesOne(d)
      if (path._tag === "Permissions") return permissionsOne(d)
      const page = pageOf(url)
      if (typeof page === "string") return respond(400, { error: page })
      if (options.cleanup?.() === undefined)
        return noStore(respond(501, { error: "listing actors on Golem needs cleanup (Golem's REST API URL and token): without its reaping, the agents Golem makes for ids never created would be listed", unsupported: "actors", instead: "host({ cleanup: ShemGolem.cleanupFromEnv }) with SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN; or golem agent list" }))
      const listed = yield* Effect.exit(restActors(options.cleanup()!, d.name))
      if (listed._tag === "Failure") {
        yield* Effect.logError(`listing ${d.name}'s actors failed: ${Cause.pretty(listed.cause)}`)
        return respond(500, { defect: "the actors could not be listed" })
      }
      if (listed.value === "too many") return noStore(respond(501, tooMany("actors")))
      return noStore(respond(200, actorsBody(d.name, pageFrom(listed.value, page))))
    })
    const route = Effect.gen(function* () {
      if (!traced()) return yield* routed(noMark)
      const t0 = Date.now(), steps: Array<[string, number]> = [["received", 0]]
      const response = yield* routed((step, at = Date.now()) => { steps.push([step, at - t0]) })
      steps.push(["response returned", Date.now() - t0])
      return HttpServerResponse.setHeaders(response as HttpServerResponse.HttpServerResponse, { "x-shem-trace": JSON.stringify(steps), "x-shem-trace-t0": String(t0),
        // (the router agent's own id, as Golem's server log names it: scripts/deploy-check.mjs finds its creation there)
        ...(process.env.GOLEM_AGENT_ID === undefined ? {} : { "x-shem-trace-agent": process.env.GOLEM_AGENT_ID }) })
    })
    const routed = (mark: Mark) => Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      // (by when its actor's agent is made addressable, or the request refused: within Golem's 60 s for the request)
      const deadline = Date.now() + REQUEST_BUDGET
      // this request's router agent (Golem keeps an ephemeral agent's record too) is deleted once it has answered, with
      // `deleteHelpers` on only (decision 503's switch, the coordinator's ruling: an interrupt landing on a router during
      // its deletion could abort the server, G32). Off, one router record is left per request, ticket 91
      // (its request's scope closes when the response is consumed; a request whose caller goes away ends without it)
      const router = process.env.GOLEM_AGENT_ID
      if (router !== undefined && deleting) yield* Effect.addFinalizer(() => reap([router]))
      yield* atStart
      // (for tests, traced only: the router dies here, as one whose call to an agent of its own failed would: its
      // answer, router-defect)
      if (traced() && request.headers["x-shem-test-die"] !== undefined) return yield* Effect.die(new Error(`x-shem-test-die ${request.headers["x-shem-test-die"]}`))
      // (an inspection route, `GET` only, behind its gate: decision 496)
      if (request.method === "GET") { const inspected = yield* inspectionRoute(request); if (inspected !== undefined) return inspected }
      if (request.method !== "POST") return respond(405, { error: "use POST /<actor>/<key>/<method>, /<actor>, /<actor>/<key>/<method>/receipts[/<handle>] or /fn/<name>" })
      // (on any POST, a `Trigger-At` that is no time is refused first, before the path is decoded or anything looked up,
      // whatever the path, as every server refuses it; a valid one is read only by an actor's method and a function, and
      // ignored on every other route)
      if (timeOf(request) === null) return respond(400, { error: "Trigger-At is not an RFC 3339 date-time (2026-12-24T09:00:00Z)" })
      { const cancelling = cancelPathOf(request.url); if (cancelling !== undefined) return yield* cancelRoute(cancelling, deadline, mark) }
      { const timed = yield* timedRoute(request, deadline); if (timed !== undefined) return timed }
      // (for tests, traced only: the sender's bound on this request's creations, `createBoundForTest`)
      const bound = traced() ? Number(request.headers["x-shem-test-create-bound"] ?? "") : NaN
      createBoundForTest = bound > 0 ? bound : undefined
      let parts: Array<string>
      try { parts = new URL(request.url, "http://shem").pathname.split("/").filter(Boolean).map(decodeURIComponent); if (parts.length >= 3 && parts.length <= 5) parts[1] = keyOfSegment(parts[1]!) } catch { return respond(400, { error: "the path is not URI-encoded" }) }
      // ---- POST /~log, traced only: the component's log of its routers' failures (router-defect)
      // ---- POST /~held, traced only: the agents whose deletion waits (a record for its readers), as the log
      // "held-back" counts them (a holder
      // that never lets go leaks what it holds, Invariant Q)
      if (traced() && parts.length === 1 && parts[0] === "~held") {
        const log = (yield* Effect.orDie(Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "held-back" }), (c: any) => c.recent({}))))) as { readonly entries: ReadonlyArray<{ readonly agent: string; readonly text: string }>; readonly dropped: number }
        const held = new Set<string>()
        for (const e of log.entries) { if (e.text === "held") held.add(e.agent); else held.delete(e.agent) }
        return respond(200, { held: [...held], dropped: log.dropped })
      }
      if (traced() && parts.length === 1 && parts[0] === "~log")
        return respond(200, yield* Effect.orDie(Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: "router" }), (c: any) => c.recent({})))))
      // ---- POST /~log/<name>, traced only: a component log's entries (`ShemLog`), the latest last
      if (traced() && parts.length === 2 && parts[0] === "~log")
        return respond(200, yield* Effect.orDie(Effect.scoped(Effect.flatMap(ShemLog.client.get({ name: parts[1] }), (c: any) => c.recent({})))))
      // ---- POST /fn/<name>: a function (ticket 18)
      if (parts.length >= 2 && parts[0] === "fn") {
        const answered = yield* functionRoute(request, parts.slice(1), router ?? "", deadline, mark)
        if (answered !== undefined) return answered
      }
      // an actor type is one this component hosts or lists in `remote` (an actor type it does not know is 404, as one
      // Http.handler is not given)
      // ---- POST /<actor>: an actor of the type created, its argument the constructor's; answered its key (ticket 15)
      if (parts.length === 1) {
        const actor = parts[0]!
        const d = known.get(actor)
        if (!d) return respond(404, { error: `no actor ${JSON.stringify(actor)}` })
        const body = yield* request.text
        let given: unknown
        try { given = body === "" ? undefined : JSON.parse(body) } catch { return respond(400, { error: "the body is not JSON" }) }
        // (the constructor's argument as its wire carries it, encoded: checked against its definition)
        const ctor = d.constructorSchema as Schema.Top
        const none = takesNothingOf(ctor)
        if (given !== undefined && given !== null && none) return respond(400, { error: `the actor ${actor}'s constructor takes no argument` })
        let argument: unknown
        try { argument = none ? undefined : given === undefined && mayBeLeftOut(ctor) ? encodeJson(ctor, undefined) : (decodeJson(ctor, given), given) }
        catch { return respond(400, { error: "the argument does not match the actor's constructor", issues: issuesOf(ctor, given ?? null) }) }
        // a created id, as an actor's creation makes one: its agent starts the actor from this first wire
        const key = `create:${freshKey()}`
        const sent = yield* Effect.exit(sendWire(actor, key, { t: "init", argument }, Date.now() + ROUTER_WAIT))
        // (one that cannot be sent, of an actor type no component hosts, say: 500, as Http.handler answers a failed creation)
        if (sent._tag === "Failure") {
          return yield* failed500(`the creation of a ${actor} could not be sent`, "the actor could not be created", sent.cause)
        }
        return respond(200, { key })
      }
      const [actor, key, m, receipts, handle] = parts
      // (each part named when it is not there, as Http.handler names it: a path of no route's shape, the actor, its method)
      if (parts.length < 3 || parts.length > 5 || !actor || key === undefined || !m || (parts.length > 3 && receipts !== "receipts") || (parts.length === 5 && !handle))
        return respond(404, { error: "not a route: use POST /<actor>/<key>/<method>, /<actor>, /<actor>/<key>/<method>/receipts[/<handle>] or /fn/<name>" })
      const d = known.get(actor)
      // a method is one the definition declares (not one of Object's: "constructor", "__proto__")
      if (!d) return respond(404, { error: `no actor ${JSON.stringify(actor)}` })
      // (a method this code's definition does not have, one a deploy removed, say: 404, and its caller over Http.provider
      // hears `Unavailable`, as Http.handler answers, ticket 13)
      // (a call did not run; a submitted invocation's receipt may have)
      if (!Object.hasOwn(d.methods, m)) return respond(404, { error: `${d.name} has no method ${JSON.stringify(m)}`, unavailable: { kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method: m }, ran: parts.length > 3 } satisfies UnavailableFields })
      const sc = (d.methods as Record<string, { schemas: MethodSchemas }>)[m]!.schemas
      const receives = sc.receives.ast._tag !== "Never"
      const streams = streaming.get(actor)?.has(m) ?? false
      /** The actor an id names is there, as Http.handler starts it: an argument id always, a created id once created. */
      const missing = (k: string) => Effect.map(exists(actor, k), (there) => there ? undefined : respond(404, { error: `no actor ${JSON.stringify(actor)} with key ${JSON.stringify(k)}` }))
      /** An invocation Golem could not send: of an actor type this component does not host, 404, as Http.handler answers
       *  an actor it cannot start; of one it hosts, a defect. */
      // (one whose inbox or actor's agent Golem did not start in time, `startedBy`: 503, Unavailable; its invocation is
      // sent only after both, so it did not run)
      const unsent = (cause: Cause.Cause<unknown>) => {
        const x = exhaustedIn(cause) ?? agentFailedIn(cause)
        if (x !== undefined) return Effect.succeed(unavailableResponse(x))
        const e = notStartedOf(cause)
        if (e !== undefined) return Effect.succeed(unavailableResponse(notStarted(e, e.sent === true ? "its invocation was handed to Golem's sender, which did not answer in time: it may yet be delivered" : undefined)))
        // (the cause kept as it is, never died with as a value: a refusal in it, a pool inbox of another protocol met
        // during a deploy's move, is then answered 503 by `guarded`, `ProtocolRefused`; died with whole, it was the
        // router's 500, DG13, decision 669)
        return hosted.has(actor) ? Effect.failCause(cause) : Effect.succeed(respond(404, { error: `no actor ${JSON.stringify(actor)}` }))
      }

      // ---- POST /<actor>/<key>/<method>/receipts: submitted, its outcome kept for its receipt; answered the receipt
      // once kept (ticket 15). Its argument is a call's (a method that receives is sent its elements by a re-attach).
      if (parts.length === 4) {
        const argument = yield* request.text
        const refused = argumentRefused(sc, m, argument)
        if (refused) return refused
        const prepared = prepare(actor, key, m, argument)
        if ("error" in prepared) return respond(400, prepared)
        const absent = yield* missing(prepared.key)
        if (absent) return absent
        // (`Receipt-Retention`: how long its record is kept after its end, whole milliseconds; one that is none, 400)
        const asked = request.headers["receipt-retention"]
        if (asked !== undefined && !/^[0-9]{1,15}$/.test(asked)) return respond(400, { error: "Receipt-Retention is not a whole number of milliseconds" })
        const submitKey = routerKeyOf(request.headers)
        const kept = yield* Effect.exit(submitted(actor, prepared.key, m, prepared.argument, submitKey.key, Date.now() + ROUTER_WAIT, asked === undefined ? undefined : Number(asked), submitKey.given))
        if (kept._tag === "Failure") return yield* unsent(kept.cause)
        return respond(202, { actor: { actor, key: prepared.key }, method: m, handle: kept.value })
      }

      // ---- POST /<actor>/<key>/<method>/receipts/<handle>: re-attached to a submitted invocation, answered as its call
      // is, from its record: its elements so far, then the rest and its end, as often as asked (ticket 15)
      if (parts.length === 5) {
        const h = handle!
        // (a receipt's call takes no argument: its invocation has one; a method that receives: element lines only)
        if (!receives) {
          const body = (yield* request.text).trim()
          if (body !== "" && body !== "null") return respond(400, { error: "a receipt's call takes no argument" })
        }
        // (the receipt's actor, as Http.handler starts it)
        let id: string
        try { id = keyOf(actor, key) } catch { return respond(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema as Schema.Top, key) }) }
        const absent = yield* missing(id)
        if (absent) return absent
        // (its first look through the actor's agent, which admits this router as a reader of the record (Invariant Q,
        // step 2d) and watches it while the invocation runs: one Golem ends, its caller gone, has the invocation
        // interrupted; each later look, its own, says this caller is still there)
        const reader = JSON.stringify(yield* selfHolder)
        // (a first look that fails, its call perhaps in flight, ends `Unconfirmed` with its failure, never the router's
        // 500 (decision 615); a refusal is the route's, 503 `ProtocolRefused`)
        // (bounded at ATTACH_BOUND, decision 517: an actor in a long turn answers its look after the turn. Past the
        // bound the router lets the record go (its leave, accepted at the record before it answers, LEAVE-ORDER at the
        // actor's receipt watch, so a look admitted after it finds this router left, and the watch does not take its
        // end for a caller gone) and answers "still running",
        // nothing received yet; the look under way may still admit it, and is let go with it)
        const leaveFirst = Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, h), (c: any) => c.leave.trigger({ holder: reader }))).pipe(Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, h), "leave", cause))) as Effect.Effect<void>
        // (the attach's one bound, from here: its first look and its wait after it together, ticket 392)
        const asked = Date.now()
        const firstTimed = yield* Effect.timeoutOption(Effect.exit(firstLook(actor, id, h, m, 0)), ATTACH_BOUND)
        if (Option.isNone(firstTimed)) {
          yield* leaveFirst
          // (decision 776: the actor's agent busy past the bound, its writer perhaps frozen in a turn: the record
          // itself peeked, and a writer silent past the mid-call bound answered as the loss, `recordSeen`; a call
          // that streams or receives, whose elements a peek does not read, hears "still running" as before)
          if (!streams && !receives) {
            const p = yield* Effect.exit(peekRecord(h))
            const end = Exit.isSuccess(p) && p.value.kept !== null && p.value.kept.actor === actor && p.value.kept.method === m ? p.value.end : null
            if (end !== null) return answerEnd(httpEnd((fromJson(end) as Extract<Wire, { t: "end" }>).exit as never))
          }
          const running = { running: { elements: 0, received: 0 } }
          return streams || receives
            ? HttpServerResponse.stream(Stream.fromIterable(pieces(JSON.stringify(running) + "\n")), { status: 200, contentType: "application/x-ndjson" })
            : respond(202, running)
        }
        const firstExit = firstTimed.value
        if (Exit.isFailure(firstExit)) {
          if (Cause.hasInterruptsOnly(firstExit.cause) || unavailableRefusal(firstExit.cause) !== undefined) return yield* Effect.failCause(firstExit.cause)
          return answerEnd(httpEnd(unconfirmedExit("actor", actor, `its first look at receipt ${h}, through ${actor}, failed: ${Cause.pretty(firstExit.cause).split("\n")[0]!.slice(0, 300)}`)))
        }
        const first = firstExit.value
        const look = (from: number) => Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, h), (c: any) =>
          c.attach({ from, holder: reader }))) as Effect.Effect<{ readonly kept: typeof Kept.Type | null; readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly past?: boolean }>
        const record = first.kept
        // a handle never submitted, or a record past its deadline, or another method's, is no invocation of this one:
        // 404 tagged ReceiptNotFound, as Http.handler answers (ticket 32)
        if (record === null || record.actor !== actor || record.method !== m) {
          return respond(404, { error: { _tag: "ReceiptNotFound", actor: { actor, key: id }, method: m, handle: h } })
        }
        // what the re-attached caller sends goes to the invocation, in order
        // (each counted once sent, for the "still running" its bound may answer: its caller sends the rest again)
        let received = 0
        // (within the input bound, as a call's router: its `~inwait` after its elements, answered through the record, ticket 111)
        const inMeter = routerMeter((n, s) => deliverTo(undefined, record.actor, record.key, inwaitWire(h, s, n), Date.now() + ROUTER_WAIT, true))
        if (receives) yield* pumpLines(request, (o, line) => Object.hasOwn(o, "element")
          ? Effect.tap(Effect.orDie(inMeter.send(o.element, Effect.suspend(() => sendWire(record.actor, record.key, { t: "element", handle: h, value: o.element, toCaller: false }, Date.now() + ROUTER_WAIT)))), () => Effect.sync(() => { received++ }))
          : Effect.fail(`a body line is not an element: ${line.slice(0, 200)}`), (why) => Effect.logError(`${actor}.${m}: the body stopped: ${why}`))
        return yield* answering({
          // (the record holds the elements and the end, together: an end it has comes after every element)
          // (a receipt's record keeps every element, so its re-attached caller holds what it does not read, unbounded:
          // a touch, a look that takes nothing, says only that it is there while its client reads slowly)
          // (a later look that finds no record: gone for this router, its lease lapsed past the deadline, `gone`)
          // (each look bounded and never failing, `pollWithin`: one failed or unanswered ends the call `Unconfirmed`, decision
          // 615)
          poll: (from, as) => Effect.map(pollWithin(look(as?.touch === true ? Number.MAX_SAFE_INTEGER : from), h, {}, false), (l0): Polled => {
            const l = l0 as PollAnswer & { readonly kept: typeof Kept.Type | null; readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly applied?: AppliedSeen }
            inMeter.heard(l.applied)
            if (l.unconfirmed !== undefined) return { elements: [], end: toJson({ t: "end", handle: h, exit: unconfirmedExit("actor", actor, l.unconfirmed), toCaller: true }) }
            return l.kept === null ? { elements: [], end: null, gone: true } : l
          }),
          // (its release, its last word: it has the end, or is told its record is gone for it (`lost`), or its request
          // ends; the record holds it until then, or until Golem has ended it; a failure logged, `closingFailed`)
          close: Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, h), (c: any) => c.leave.trigger({ holder: reader }))).pipe(Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, h), "leave", cause))) as Effect.Effect<void>,
          stop: Effect.suspend(() => interrupt(record.actor, record.key, h, Date.now() + ROUTER_WAIT)),
          streams: streams || receives,
          lost: () => ({ error: { _tag: "ReceiptNotFound", actor: { actor, key: id }, method: m, handle: h } }),
          bound: ATTACH_BOUND,
          since: asked,
          received: () => received
        })
      }

      // ---- POST /<actor>/<key>/<method>: a call
      // (with `Trigger-At`: the method's `triggerAt`, kept until it runs; one that streams or receives has none)
      const at = timeOf(request)
      if (at === null) return respond(400, { error: "Trigger-At is not an RFC 3339 date-time (2026-12-24T09:00:00Z)" })
      if (at !== undefined && (streams || receives)) return respond(400, { error: `${m} streams or receives, so it cannot be triggered` })
      // (an `Idempotency-Key` given makes the call one per (actor, method, key) within the table's window, decision 714:
      // its invoke says so, `scope: ""`, as an outside caller's waiter's does, and the actor attaches a retry to it)
      const routerKey = routerKeyOf(request.headers)
      const invocation = { handle: `http-${freshKey()}`, key: "", idempotencyKey: routerKey.key }
      // (an element given up on: the call's end, interrupted, written to its inbox, as a fence writes one, so that its
      // caller hears it; the actor is sent its interrupt after it, `sendWire`. Set once the call's inbox is known)
      let gaveUp: Effect.Effect<void> = Effect.void
      // (within the input bound: its `~inwait` by the same sender as its elements, its answer through the call's inbox, ticket 111)
      const inMeter = routerMeter((n, s) => deliverTo(undefined, actor, invocation.key, inwaitWire(invocation.handle, s, n), Date.now() + ROUTER_WAIT, true))
      const read = yield* readArgument(request, receives, `${actor}.${m}`, (value) => inMeter.send(value, Effect.suspend(() => sendWire(actor, invocation.key, { t: "element", handle: invocation.handle, value, toCaller: false }, Date.now() + ROUTER_WAIT))), Effect.suspend(() => gaveUp))
      if ("refused" in read) return read.refused
      const refused = argumentRefused(sc, m, read.argument)
      if (refused) return refused
      const prepared = prepare(actor, key, m, read.argument)
      if ("error" in prepared) return respond(400, prepared)           // a key or argument that does not decode
      invocation.key = prepared.key
      const absent = yield* missing(prepared.key)
      if (absent) return absent
      // fire and forget (`Prefer: respond-async`): answered 202 once sent, not at the call's end, so a caller that goes
      // away does not interrupt it; with `Trigger-At`, a Golem scheduled invocation of the actor's agent at that time,
      // kept by Golem until it runs (so the caller may go at once), as an actor's `triggerAt` is kept here (ticket 25)
      // (its `Idempotency-Key` given: one call with that key's calls, `sinkReplyTo`, ticket 141)
      if (!streams && !receives && (at !== undefined || triggeredBy(request))) {
        const sent = yield* Effect.exit(sendWire(actor, prepared.key, { t: "invoke", handle: `wt-${freshKey()}`, method: m, argument: prepared.argument, key: invocation.idempotencyKey, replyTo: routerKey.given ? sinkReplyTo() : { kind: "void" }, ...(routerKey.given ? { scope: "" } : {}) }, Date.now() + ROUTER_WAIT, at?.getTime()))
        if (sent._tag === "Failure") return yield* unsent(sent.cause)
        return accepted(at)
      }
      // the invocation: its elements and its end go to the call's inbox, which this request polls (a durable agent's
      // stream does not pass to a router; no promise, ticket 26); the caller's
      // idempotency key becomes the invocation's (with none, a fresh one), as Http.handler has it
      mark("invoke: sending")
      // (a slot of a pool inbox, claimed before anything is sent, decision 591: this router its reader, the actor its
      // writer, which watches it; every slot held for its bound ends the request 503, `Exhausted`, nothing sent)
      // (for tests, traced only: `x-shem-test-stall-first` holds the first pool inbox asked, router-first-call-stall)
      const claimed = yield* Effect.exit(claimInbox(invocation.handle, { kind: "actor", name: actor }, deadline, request.headers["x-shem-test-stall-first"] === "1"))
      if (claimed._tag === "Failure") return yield* unsent(claimed.cause)
      const inbox = claimed.value
      const poll = yield* following(inbox, actor, prepared.key, router ?? "", mark, pollTestOf(request), inMeter.heard)
      const me = yield* selfHolder
      // (an element given up on: the call's end, interrupted, written to its inbox, by trigger, this router a holder of
      // it: an awaited call into an agent that may delete itself is never made, G38)
      gaveUp = Effect.scoped(Effect.flatMap(inboxAt(helper.inbox, inbox), (c: any) =>
        c.finish.trigger({ value: toJson({ t: "end", handle: invocation.handle, exit: { _tag: "Interrupt" }, toCaller: true }), holder: JSON.stringify(me) }))).pipe(
        Effect.catchCause((cause) => closingFailed(agentIdText(helper.inbox, inbox), "finish", cause))) as unknown as Effect.Effect<void>
      // (for tests, traced only: `x-shem-test-late-element: <i>` has the producer, if its component is traced too, send
      // the element of index i after the stream's end, when both are of one turn, `lateForTest`: its caller still hears
      // every element in order and the end after the last, router-stream-late-element)
      const late = lateOf(request)
      const invoked = yield* Effect.exit(sendWire(actor, prepared.key, { t: "invoke", handle: invocation.handle, method: m, argument: prepared.argument, key: invocation.idempotencyKey, replyTo: inboxReply(inbox, me, late), ...(routerKey.given ? { scope: "" } : {}) }, deadline))
      mark(`invoke: sent (${invocation.handle}, in ${inbox})`)
      if (invoked._tag === "Failure") { yield* closeInbox(inbox, undefined, true); return yield* unsent(invoked.cause) }
      yield* Deferred.succeed(read.sent, undefined)
      // (the call's start, for its close's tell, `TELL_AFTER`)
      const since = Date.now()
      // (for tests, traced only: the router waits `x-shem-test-unpolled` ms between the send and its first poll, so that
      // Golem ends it there, its caller gone: interrupt-prompt; or so that a hold's window is wide: watch-held)
      const unpolled = traced() ? Number(request.headers["x-shem-test-unpolled"] ?? 0) : 0
      if (unpolled > 0) yield* Effect.sleep(unpolled)
      // (for tests, traced only: the router stalls `x-shem-test-stall` ms before its first poll after one that gave it
      // elements, neither polling nor touching meanwhile, as a caller that stalls once it has had something: its lease,
      // `WATCH_PACE`)
      const stall = traced() ? Number(request.headers["x-shem-test-stall"] ?? 0) : 0
      let given = false, stalled = false, stalledUntil = 0
      const stalling = (from: number, as: PollAs = {}) => Effect.gen(function* () {
        if (given && !stalled && as.touch !== true) { stalled = true; stalledUntil = Date.now() + stall; mark(`stall: ${stall} ms`) }
        const left = stalledUntil - Date.now()
        if (left > 0) yield* Effect.sleep(left)
        const got = yield* poll(from, as)
        if (got.elements.length > 0) given = true
        return got
      })
      return yield* answering({
        poll: stall > 0 ? stalling : poll,
        close: closeInbox(inbox, { actor, key: prepared.key, since }),
        stop: Effect.suspend(() => interrupt(actor, prepared.key, invocation.handle, Date.now() + ROUTER_WAIT)),
        // (for tests, traced only: a call marked `late` that does not receive is answered once its end is in, its
        // elements and its end as NDJSON still, so that the trace header carries what its inbox says of the end,
        // router-stream-late-element)
        streams: late !== undefined && !receives ? false : streams || receives,
        // (for tests, traced only: `x-shem-test-no-cancel-look` makes this router not look for Golem's cancel, the
        // control of router-cancel)
        looks: !(traced() && request.headers["x-shem-test-no-cancel-look"] === "1"),
        // (for tests, traced only: `x-shem-test-inject-cancel: <ms>` has this router's look find a cancel of its
        // invocation, as Golem records one, that many ms in: router-cancel)
        ...(traced() && request.headers["x-shem-test-inject-cancel"] !== undefined ? { injectCancel: Number(request.headers["x-shem-test-inject-cancel"]) } : {})
      }, mark)
    }).pipe(Effect.orDie)   // in the request's scope, which lasts until the response (a stream) is consumed
    // (a defect of the router itself, as one whose call to an agent of its own fails, is answered 500 with a defect, as
    // Http.handler answers a defect: left to effect-golem, a handler that fails fails the router's invocation, and
    // Golem answers 502 "Raw HTTP upstream failed" with nothing of Shem's (router-defect). An interruption, its caller
    // gone, is left as it is: no one reads its answer)
    // (a refusal a route met, by a callee of another protocol, is answered 503, `Unavailable` `ProtocolRefused`, as a
    // call not started is, decision 584: never the router's 500; mutant router-refusal-500)
    // (decision 670: every request is new work, refused 503 `Deploying` with its `Retry-After` while a deploy's gate is
    // shut, before anything of it is read or sent: one read of the gate, `readGate`)
    const gated = Effect.flatMap(readGate, (g) => g.gated
      ? Effect.succeed(unavailableResponse(new ShemProvider.Unavailable({ kind: "shem", name: g.why === "deploying" ? "deploy" : "deploy (its move not done)", reason: { _tag: "Deploying", retryAfter: g.retryAfter }, ran: false })))
      : route)
    const guarded = Effect.catchCause(gated, (cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
      // (an actor whose agent Golem left Failed: its typed end, wherever the router met it, never the router's 500,
      // ticket 489; mutant failed-agent-500)
      const x = exhaustedIn(cause) ?? agentFailedIn(cause)
      if (x !== undefined) return Effect.succeed(unavailableResponse(x))
      const refused = refusalIn(cause, whoOfAgent) ?? unavailableRefusal(cause)
      return refused !== undefined ? Effect.succeed(unavailableResponse(refused)) : failed500("the router failed", "the router failed", cause)
    })
    HttpRouter.define(`${prefix}Http`, { mount: Http.mount(options.http as string), config: ShemDeployConfig } as never).implement(
      Routes.toHttpEffect(Routes.add("*", "/*", turnEffect("http", guarded)) as never) as never)
  }

  return { agentName, helper }
}
