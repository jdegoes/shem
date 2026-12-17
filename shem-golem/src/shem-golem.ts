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
 * - **External callers wait in a waiter agent** (`ShemCall`, one per call):
 *   it creates a Golem promise, triggers the invocation with the promise as
 *   its reply-to, and awaits it; the actor completes the promise when the
 *   invocation ends. A streaming method's elements go, in order, to an inbox
 *   agent (`ShemInbox`, keyed by the call's handle), readable while the call
 *   runs; the waiter returns them with the exit.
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
 *   end (which a `ShemCall` keeper awaits and hands over), polled by each
 *   re-attached caller.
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
 * - **A function's `triggerAt`** (made in a worker) is a Golem scheduled
 *   invocation of a new worker agent, kept by Golem until the call has ended.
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
 *  `SHEM_GOLEM_API_TOKEN` (set them in `golem.yaml`, the token from a secret; read when a helper is deleted). */
export const cleanupFromEnv = (): { readonly url: string; readonly token: string } | undefined => {
  const url = process.env.SHEM_GOLEM_API_URL, token = process.env.SHEM_GOLEM_API_TOKEN
  return url && token ? { url, token } : undefined
}

declare module "shem/meta" {
  interface Function {
    /** On Golem: the host retry policy a function's calls run under (a function's only: an actor's
     *  methods run in its agent, decision 278). */
    readonly golem?: { readonly retry?: Retry.NamedPolicyInput }
  }
}
import { Cause, Context, Data, Deferred, Effect, Exit, Fiber, Layer, Option, Ref, Schema, Scope, Semaphore, Stream } from "effect"
import { Agents, defineAgent, Http, HttpRouter, method, Oplog, Principal, Quota, Reflection, Retry, Snapshot, WitTypes } from "@golemcloud/effect-golem"
import { HttpRouter as Routes, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Budget, Http as ShemHttp, Idempotency, ShemProvider, Timer } from "shem"
import { CALLER_LEASE, CALLER_RENEW, END_KEPT, ActorHost, SnapshotUndecodable, unavailableExit, unavailableFields, unavailableOf, type UnavailableFields, callInput, canonicalId, canonicalKey, executeCall, fingerprint, fnKey, fromJson as decodeJson, hasRoom, issuesOf, keyIssuesOf, isImplementation, keyOfSegment, makeRegistry, mapExit, otherFunctions, respelled, mayBeLeftOut, methodOf, takesNothingOf, toJson as encodeJson } from "shem/provider"
import { channelCall, effectCall } from "shem/internal/forms"
import type { InvocationPort } from "shem/internal/forms"
import { arrive } from "shem/internal/heard"
import type { InOrder } from "shem/internal/heard"
import { traceVariable } from "./cards.js"
import type { ActorDefinitionBase, ActorId, ActorImpl, AnyActorImpl, Address, DeclaredRequirements, Definition, FunctionService, HostSnapshot, Relabelled, HostedTogether, HostOptions, Signature, Transport, Wire, WireExit } from "shem/provider"
import { refuseUnknownKeys } from "shem/internal/function"
import { actorsBody, inspectionGate, inspectionPath, inspectionVerifierOf, isKey, pageFrom, pageOf } from "shem/provider"
import type { ListedActor, ListedCall } from "shem/provider"
import { callPageFrom, callsOf, keptCall, openCalls, submittedCall } from "shem/provider"
import { inspectedOf } from "shem/provider"
import { historyOfOplog, historyPageFrom, historyQueryOf, oplogDocumentOfRest, queuedOfOplog, type OplogDocument } from "shem/provider"
import { cancelledOf, cancelPathOf, endJsonOf, NOT_SUBMITTED, type CancelPath } from "shem/provider"
import { freshTimerId, SHEM_TIMER, TIMER_CANCELLED, TIMER_NOT_PENDING, timerCancelPathOf, timerRefOf, type TimerCancelPath, type TimerTarget } from "shem/provider"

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
/**
 * The version of the provider's own wires between its helpers and an actor's agent (ticket 13, decision 409's
 * extension 9, as Cluster's `PROTOCOL`): a waker's wake-up (`~tick`) and an inbox's room (`~room`) carry it. Golem
 * keeps a helper on the revision it was made with, so one made by another Shem may send to an actor after a deploy:
 * the actor drops a wire of another protocol (or of none, a Shem before this one), says so, and acts from its own
 * state instead (its timers re-armed, its waiting wires tried again), as a runner of another protocol is refused on
 * Cluster. Raise it whenever those wires change.
 */
export const PROTOCOL = 1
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
const wireTo = (actor: string, key: string, wire: string): string =>
  agentKey(actor, key) === key ? wire : JSON.stringify({ t: "~keyed", key, wire })

/** An actor type's agent definition (inert until implemented): the same in
 *  every component, so one component's actor is a client in another. */
const actorAgent = (name: string, description?: string) => defineAgent({
  name: agentName(name),
  description: description ?? `Shem actor ${name}`,
  mode: "durable",
  id: { key: Schema.String },
  snapshotting: Snapshot.define({ schema: State, policy: Snapshot.policy.everyN(1) }),
  methods: {
    deliver: method({ input: Deliver, success: Schema.Void, description: "Deliver one Shem wire" }),
    // (asked of a created id, by a router or a function's worker, as a provider's `start` answers for an id: an argument
    // id always names an actor, a created one only once its creation has come, even if its actor could not start)
    exists: method({ input: {}, success: Schema.Boolean, description: "Whether this actor exists (a created id: its creation has come)" }),
    // (asked by its creator, `ShemCreator`, which may read no variable, so Golem gives the agent it makes none of its
    // creator's: only its own component's environment, as an agent an HTTP request or `golem agent new` makes, `ensureMade`)
    touch: method({ input: {}, success: Schema.Void, description: "Makes this actor's agent and does nothing else (its creator passes it no environment)" }),
    // (what a test's handshake reads, as the other providers' tests read their internals: `scripts/held-bound.mjs`)
    // (for tests' handshakes, scripts/held-bound.mjs: how many, and the calls whose callers they wait on, as JSON)
    waiting: method({ input: {}, success: Schema.String, description: "The wires that wait, unapplied, for room for what a caller of this actor holds (for tests)" }),
    // (asked by a router for `GET /<actor>/<key>`, ticket 66, only of an agent Golem's metadata says is there: read-only)
    inspect: method({ input: {}, success: Schema.String, description: "This actor as shem inspect shows it, as JSON (null: it holds no actor); reads only" })
  }
})
/** An inbox agent's definition, by type name (one per hosting component): the same in every component, so an actor
 *  of one pushes to the inbox of another. */
const inboxAgent = (typeName: string) => defineAgent({
  name: typeName,
  description: "The elements a Shem invocation streams to an external caller",
  mode: "durable",
  id: { handle: Schema.String },
  // (a pool inbox is never deleted: a snapshot after each invocation cuts its history, so it recovers, and is updated
  // to its component's current revision, from its state, never by replaying all it ever did)
  snapshotting: Snapshot.define({ schema: InboxStateSchema, policy: Snapshot.policy.everyN(1) }),
  methods: {
    // (`i`: the element's index in its stream, as its producer numbered it, decision 462)
    push: method({ input: { value: Schema.String, i: Schema.Number }, success: Schema.Void }),
    read: method({ input: { from: Schema.Number }, success: Schema.Array(Schema.String), description: "Elements from an offset, as JSON" }),
    poll: method({
      // (`from`: what the router has been given; `read`, `readChars`: what it has written, as its client takes it;
      // `touch`: a poll that takes nothing, from a router that has not written all it was given: `Waiting`)
      input: { from: Schema.Number, actor: Schema.String, key: Schema.String, router: Schema.String, touch: Schema.optional(Schema.Boolean), read: Schema.optional(Schema.Number), readChars: Schema.optional(Schema.Number) },
      // (`came`: with its component's trace setting "1" only (`traceVariable`), when this inbox ran the poll, and when its elements and its end came in)
      // (`room`: the producer waiting for room for what this caller holds now has it, `waitRoom`: the poller wakes it;
      // `waits`: it still waits; `more`: elements past those answered, `POLL_CHARS`, the end answered only with the last)
      success: Schema.Struct({ elements: Schema.Array(Schema.String), end: Schema.NullOr(Schema.String),
        came: Schema.optional(Schema.Struct({ pushes: Schema.optional(Schema.Array(Schema.Number)), finish: Schema.optional(Schema.Number), polls: Schema.optional(Schema.Number), polled: Schema.optional(Schema.Number), held: Schema.optional(Schema.Number) })),
        room: Schema.optional(Room), waits: Schema.optional(Schema.Boolean), more: Schema.optional(Schema.Boolean) }),
      description: "Elements from an offset and the end once in, for a router's call; each poll says its caller is still there"
    }),
    take: method({
      // (`actor`, `key`: the invocation, watched as a router's is, each take renewing its caller's lease; none: unwatched)
      input: { from: Schema.Number, read: Schema.Number, readChars: Schema.Number, touch: Schema.optional(Schema.Boolean), actor: Schema.optional(Schema.String), key: Schema.optional(Schema.String) },
      // (`ended`: the inbox has the call's end and has given every element before it, as `poll` would answer the end;
      // `fenced`: the call was fenced as running, its caller's lease lapsed: the end its caller hears, interrupted)
      success: Schema.Struct({ elements: Schema.Array(Schema.String), room: Schema.optional(Room), waits: Schema.optional(Schema.Boolean), more: Schema.optional(Schema.Boolean), ended: Schema.Boolean, fenced: Schema.optional(Schema.String) }),
      description: "Elements from an offset, and what the caller has read, for a caller in a function's worker (as `poll`); each take renews its caller's lease"
    }),
    waitRoom: method({
      input: { call: Schema.optional(Schema.String), wake: Schema.String, n: Schema.Number, chars: Schema.Number, count: Schema.Number, size: Schema.Number, now: Schema.optional(Schema.Boolean) },
      success: Schema.String,
      description: "The call's producer, having answered n elements of chars characters, waits until its caller has room for count more of size characters (wake \"\": it no longer waits)"
    }),
    close: method({ input: {}, success: Schema.Void, description: "The call's caller has the end, or is done with it" }),
    // (for tests' handshakes, scripts/held-bound.mjs: what a call's caller has said it read, when it last polled, and
    // whether its producer waits for room, as JSON; `call`: a pool inbox's, "" a single call's inbox)
    held: method({ input: { call: Schema.String }, success: Schema.String, description: "What a call's caller has read, as JSON (for tests)" }),
    // a pool inbox's (INBOX_POOL): the same for one call of many, by its handle
    // (`i`, `at`: each element's index in its stream, as `push`'s)
    pushCall: method({ input: { call: Schema.String, value: Schema.String, i: Schema.Number }, success: Schema.Void, description: "An element of a call this pool inbox collects" }),
    pushAll: method({ input: { values: Schema.Array(Schema.String), at: Schema.Array(Schema.Number) }, success: Schema.Void, description: "Elements, in order, as JSON" }),
    pushCallAll: method({ input: { call: Schema.String, values: Schema.Array(Schema.String), at: Schema.Array(Schema.Number) }, success: Schema.Void, description: "Elements, in order, of a call this pool inbox collects" }),
    finishCall: method({ input: { call: Schema.String, value: Schema.String }, success: Schema.Void, description: "The end of a call this pool inbox collects" }),
    pollCall: method({
      input: { call: Schema.String, from: Schema.Number, actor: Schema.String, key: Schema.String, router: Schema.String, sending: Schema.optional(Schema.Boolean), touch: Schema.optional(Schema.Boolean), read: Schema.optional(Schema.Number), readChars: Schema.optional(Schema.Number) },
      success: Schema.Struct({ elements: Schema.Array(Schema.String), end: Schema.NullOr(Schema.String),
        came: Schema.optional(Schema.Struct({ pushes: Schema.optional(Schema.Array(Schema.Number)), finish: Schema.optional(Schema.Number), polls: Schema.optional(Schema.Number), polled: Schema.optional(Schema.Number), held: Schema.optional(Schema.Number) })),
        // (`arm`: no watch on this pool inbox's callers is under way, and the poller is to start one, a reaper's
        // `poolWatch`: a pool inbox itself calls nothing, so none of its invocations ever waits on another agent)
        arm: Schema.optional(Schema.Boolean),
        // (`room`: as `poll`'s; the poller wakes the producer, for the same reason)
        room: Schema.optional(Room), waits: Schema.optional(Schema.Boolean), more: Schema.optional(Schema.Boolean) }),
      description: "A call's elements from an offset and its end once in; each poll says its caller is still there"
    }),
    closeCall: method({ input: { call: Schema.String }, success: Schema.Void, description: "A call's router's caller has the end" }),
    checkCall: method({ input: { call: Schema.String, collect: Schema.Boolean }, success: Schema.Void, description: "An earlier pool's watch on a call's caller (scheduled): now only drops what is over" }),
    sweep: method({
      // (`alive`: calls whose router Golem still runs, not gone for want of polls)
      // (`judge` false: no call is gone for want of polls, only those in `gone`)
      input: { at: Schema.Number, id: Schema.String, gone: Schema.optional(Schema.Array(Schema.String)), alive: Schema.optional(Schema.Array(Schema.String)), judge: Schema.optional(Schema.Boolean) },
      success: Schema.Struct({ interrupt: Schema.Array(Schema.Struct({ actor: Schema.String, key: Schema.String, call: Schema.String, fenced: Schema.Boolean, why: Schema.optional(Schema.String) })), reap: Schema.Array(Schema.String), watching: Schema.Boolean, backstop: Schema.Boolean, routers: Schema.optional(Schema.Array(Schema.Struct({ call: Schema.String, router: Schema.String, lastPoll: Schema.Number }))) }),
      description: "A pool inbox's watch, for its watcher: drops the calls that are over, marks those whose caller is gone, and answers whose invocations to interrupt and which routers to delete"
    }),
    calls: method({ input: {}, success: Schema.Array(Schema.String), description: "The calls this pool inbox holds, by handle" }),
    check: method({ input: {}, success: Schema.Void, description: "The watch on a router's caller (scheduled)" }),
    hold: method({ input: { millis: Schema.Number }, success: Schema.Void, description: "For tests, with its component's trace setting \"1\" (else nothing): holds this inbox's invocations for a time" }),
    fence: method({
      input: { as: Schema.Literals(["begin", "refuse", "look"]) },
      success: Schema.Struct({ refused: Schema.Boolean, begun: Schema.Boolean }),
      description: "A router's function call's run: its worker begins it, unless its router has refused it (or no reader opened this inbox); its router refuses it, unless it has begun; or looks"
    }),
    keep: method({
      input: { actor: Schema.String, key: Schema.String, method: Schema.String },
      success: Schema.Void,
      description: "Make this inbox a submitted invocation's record, kept for its receipt"
    }),
    finish: method({ input: { value: Schema.String }, success: Schema.Void, description: "A submitted invocation's end, or a router's call's, as JSON" }),
    attach: method({
      input: { from: Schema.Number, router: Schema.String, actor: Schema.String, method: Schema.String },
      success: Schema.Struct({ kept: Schema.NullOr(Kept), elements: Schema.Array(Schema.String), end: Schema.NullOr(Schema.String) }),
      description: "A submitted invocation's record and its elements from an offset, for a router's re-attached caller; each look says it is still there"
    }),
    leave: method({ input: { router: Schema.String }, success: Schema.Void, description: "A re-attached caller has the end" }),
    watchers: method({ input: {}, success: Schema.Array(Schema.String), description: "The routers of the re-attached callers this inbox watches" }),
    release: method({
      input: { routers: Schema.Array(Schema.String) },
      success: Schema.NullOr(Schema.Struct({ actor: Schema.String, key: Schema.String })),
      description: "Re-attached callers whose routers Golem has ended: no longer watched; answers the invocation to interrupt, if any was"
    })
  }
})
/** A submitted invocation's record (an inbox kept for its receipt): its actor and method. */
const Kept = Schema.Struct({ actor: Schema.String, key: Schema.String, method: Schema.String })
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
 * inbox itself calls nothing (a pool inbox never does, decision 415).
 */
interface Waiting {
  /** whom to wake, as JSON: `{ actor, key }`, or `{ promise }` (a function's worker) */
  readonly wake: string
  /** what the producer has answered the caller, and what it would add */
  readonly n: number
  readonly chars: number
  readonly count: number
  readonly size: number
}
const WaitingSchema = Schema.Struct({ wake: Schema.String, n: Schema.Number, chars: Schema.Number, count: Schema.Number, size: Schema.Number })
/** A poll's `room`: whom to wake, and what the caller has read. */
const Room = Schema.Struct({ wake: Schema.String, n: Schema.Number, chars: Schema.Number })
/** The most characters of elements one poll answers (at least one element): the rest at the next, so no answer copied
 *  between Golem's host and an agent is larger than the bound's own elements make it. */
const POLL_CHARS = 1_000_000
/** One call's state in a pool inbox (`INBOX_POOL`): what a single call's inbox keeps for it. */
interface CallState {
  /** what it holds of the call's elements: those from `base` on; what its caller has read (`Waiting`) */
  readonly elements: ReadonlyArray<string>
  readonly base?: number
  readonly read?: number
  readonly readChars?: number
  readonly waiting?: Waiting
  readonly end?: string
  readonly lastPoll: number
  readonly watch: { readonly actor: string; readonly key: string; readonly router: string } | null
  readonly armed: boolean
  readonly interrupted: boolean
  readonly closed: boolean
  /** (an earlier pool's) a check that drops it if no router ever polls it is scheduled */
  readonly collect?: boolean
  /** when it is dropped if no router has polled it by then (`CALL_KEPT` after its first element or end came) */
  readonly collectAt?: number
  readonly came?: { readonly pushes: ReadonlyArray<number>; readonly finish?: number; readonly polls: number; readonly held?: number }
  /** watched before its invocation is sent: gone only once Golem ends its router, not for want of polls (the send may
   *  wait seconds on Golem's creation hold), until its first poll after the send */
  readonly sending?: boolean
  /** fenced (`fence`), its caller's lease lapsed: kept until then for a caller that was only stalled and resumes */
  readonly keptUntil?: number
  /** when its caller last polled before it was fenced (`held`: what the fence was judged by) */
  readonly polledBefore?: number
  /** its stream's elements that came ahead of a gap, and an end that came before every element it counts (`Order`) */
  readonly ahead?: ReadonlyArray<{ readonly i: number; readonly value: string }>
  readonly heldEnd?: { readonly end: string; readonly count: number }
}
const noCall: CallState = { elements: [], lastPoll: 0, watch: null, armed: false, interrupted: false, closed: false }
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
/** What an inbox holds of one call's elements (a pool inbox's call, or a single call's inbox). */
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
const roomIn = <S extends Holding>(s: S): readonly [typeof Room.Type | undefined, S] => {
  const w = s.waiting
  if (w === undefined) return [undefined, s]
  const n = s.read ?? 0, chars = s.readChars ?? 0
  if (!hasRoom(w.n - n, w.chars - chars, w.count, w.size)) return [undefined, s]
  const { waiting: _, ...rest } = s
  return [{ wake: w.wake, n, chars }, rest as unknown as S]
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
/** How a caller polls its inbox: watched before its invocation is sent (`sending`, a router's); a touch, taking
 *  nothing; with what it has read (`Waiting`). */
type PollAs = { readonly sending?: boolean; readonly touch?: boolean; readonly read?: { readonly n: number; readonly chars: number } }
/** A poll's answer to a caller: elements, the end once in, and whether its producer waits for room (`Waiting`). */
type Polled = { readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly waits?: boolean }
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
/** A single call's inbox as a poll or take at `now` finds it: fenced as of its lease's lapse if its caller's last poll
 *  was `CALLER_LEASE` or more before (no `check` judged it in that time: each runs when Golem's scheduler runs it, so
 *  under load one may come only after the caller's next poll), its invocation, if it runs, to be interrupted by the
 *  next `check` (`interruptDue`); else as it is. The lease is one rule whenever it is judged: a caller that stalled
 *  longer than its lease has its call fenced. Seen without it: in a parallel run, 2026-12-14, LS-1's router stalled
 *  12 s and was never fenced, its inbox's checks running 2.3 s to 3.1 s apart. */
const lapsed = (x: InboxState, now: number): InboxState =>
  x.watch === null || x.kept || x.closed || x.interrupted || x.keptUntil !== undefined || now - x.lastPoll < CALLER_LEASE ? x
    : { ...fence(x, x.handle, x.lastPoll + CALLER_LEASE), ...(x.end === undefined || x.end === null ? { interruptDue: true } : {}) }
/** An inbox's state: the elements, and the watch on a router's caller (its last poll, the actor to interrupt if it
 *  goes away); a pool inbox's, its calls. */
interface InboxState {
  /** a pool inbox's calls, by handle */
  readonly calls?: Readonly<Record<string, CallState>>
  /** a pool inbox's: until when the watch on its callers last started is taken to be under way (`poolWatch`) */
  readonly watchDue?: number
  /** The watch under way on a pool inbox's callers (`poolWatch`): the handle of the call whose poll started it. A watch
   *  with another id, one started while this one seemed gone, sweeps once more and stops. */
  readonly watchId?: string
  /** When the next backstop of the watch (`BACKSTOP`) is due to be asked for. */
  readonly backstopDue?: number
  /** When the last `check` scheduled is due: Golem queues it then, so a poll queued before it, if its caller is there,
   *  runs first (the time `check` judges by: see `sweep`). */
  readonly lookDue?: number
  /** (traced only) when its elements and its end came in */
  readonly came?: { readonly pushes: ReadonlyArray<number>; readonly finish?: number; readonly polls: number; readonly held?: number }
  readonly handle: string
  /** its call's elements from `base` on, and what its caller has read, as a pool inbox's call's (`CallState`) */
  readonly elements: ReadonlyArray<string>
  readonly base?: number
  readonly read?: number
  readonly readChars?: number
  readonly waiting?: Waiting
  /** fenced (`fence`), its caller's lease lapsed: kept until then for a caller that was only stalled and resumes */
  readonly keptUntil?: number
  /** when its caller last polled before it was fenced (`held`: what the fence was judged by) */
  readonly polledBefore?: number
  /** fenced by a poll that came after its caller's lease had lapsed (`lapsed`), the call running: its invocation is
   *  interrupted by the next `check` */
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
  /** A submitted invocation's record (the inbox is kept for its receipt, never deleted), its end once in (the wire, as
   *  JSON), and its re-attached callers (routers' agents) with each one's last look. */
  readonly kept?: typeof Kept.Type | null
  readonly end?: string | null
  readonly watchers?: Readonly<Record<string, number>>
  /** A function call's run, which its router fences (`fence`): begun by its worker, or refused by its router. */
  readonly run?: "begun" | "refused"
  /** Read by its reader (`read`): an inbox remade by a worker's ask after it was deleted is not, and refuses its run. */
  readonly opened?: boolean
}
const Watch = Schema.NullOr(Schema.Struct({ actor: Schema.String, key: Schema.String, router: Schema.String }))
const Came = Schema.Struct({ pushes: Schema.Array(Schema.Number), finish: Schema.optional(Schema.Number), polls: Schema.Number, held: Schema.optional(Schema.Number) })
/** `Order`, as a snapshot keeps it. */
const AheadSchema = Schema.optional(Schema.Array(Schema.Struct({ i: Schema.Number, value: Schema.String })))
const HeldEndSchema = Schema.optional(Schema.Struct({ end: Schema.String, count: Schema.Number }))
/** `InboxState`, as its snapshot keeps it. */
const InboxStateSchema = Schema.Struct({
  calls: Schema.optional(Schema.Record(Schema.String, Schema.Struct({
    elements: Schema.Array(Schema.String), end: Schema.optional(Schema.String), lastPoll: Schema.Number, watch: Watch,
    armed: Schema.Boolean, interrupted: Schema.Boolean, closed: Schema.Boolean, collect: Schema.optional(Schema.Boolean),
    collectAt: Schema.optional(Schema.Number), came: Schema.optional(Came), sending: Schema.optional(Schema.Boolean),
    base: Schema.optional(Schema.Number), read: Schema.optional(Schema.Number), readChars: Schema.optional(Schema.Number), waiting: Schema.optional(WaitingSchema),
    keptUntil: Schema.optional(Schema.Number),
    polledBefore: Schema.optional(Schema.Number),
    ahead: AheadSchema, heldEnd: HeldEndSchema
  }))),
  watchDue: Schema.optional(Schema.Number), lookDue: Schema.optional(Schema.Number), watchId: Schema.optional(Schema.String), backstopDue: Schema.optional(Schema.Number),
  came: Schema.optional(Came),
  handle: Schema.String, elements: Schema.Array(Schema.String), lastPoll: Schema.Number, watch: Watch,
  base: Schema.optional(Schema.Number), read: Schema.optional(Schema.Number), readChars: Schema.optional(Schema.Number), waiting: Schema.optional(WaitingSchema),
  keptUntil: Schema.optional(Schema.Number),
  polledBefore: Schema.optional(Schema.Number),
  interruptDue: Schema.optional(Schema.Boolean),
  ahead: AheadSchema, heldEnd: HeldEndSchema,
  armed: Schema.Boolean, interrupted: Schema.Boolean, closed: Schema.Boolean, checks: Schema.Number,
  kept: Schema.optional(Schema.NullOr(Kept)), end: Schema.optional(Schema.NullOr(Schema.String)),
  watchers: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  run: Schema.optional(Schema.Literals(["begun", "refused"])),
  opened: Schema.optional(Schema.Boolean)
})
/**
 * A caller is taken as gone by one rule, as on every provider (shem/internal/bounds.ts, README, Disconnects): at once
 * once Golem has ended its router (its client gone: Golem interrupts the router), or its caller in a worker is done
 * with the call; otherwise once its lease has gone unrenewed for `CALLER_LEASE`. Each poll or touch of the call's
 * inbox renews it: a router, or a caller in a function's worker, polls or touches at least every `POLL_MAX` while the
 * call is open (and a worker's caller of a call that does not stream touches every `CALLER_RENEW`). A call whose
 * caller's lease lapsed is fenced (`fence`). `WATCH_PACE` is the watch's own pace: a single call's inbox looks every
 * `WATCH_PACE / 2`; a pool inbox's watch is taken as lapsed after `2 * WATCH_PACE` without a sweep, and a backstop of
 * it is asked for every `WATCH_PACE`.
 */
const WATCH_PACE = 3000
const POLL_MAX = 250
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
/** How often a single call's inbox kept for a fenced call looks whether its time is up (a caller that comes back and
 *  reads its end closes it; it is deleted at the look after). */
const KEPT_LOOK = 60_000
/**
 * A router's actor calls are collected in a fixed pool of inbox agents (`INBOX_POOL` of them, `pool-2-0` to
 * `pool-2-15`, each a durable agent of the router's component's inbox type that holds many calls, each by its own
 * handle), made once and kept: Golem holds the creation of every agent while its server compiles or loads code during a
 * deploy, and an existing agent is not held, so a call answered during a deploy is read at once from an inbox that is
 * already there instead of waiting for a new one's creation (17 s measured). Made at a deploy's end
 * (`scripts/deploy.mjs` asks the reaper's `pool`, which also updates each to the deployed revision), or by the first
 * call to reach one. A call's slot is its handle's hash; one agent runs one invocation at a time, and each of a pool
 * inbox's invocations is a short update of its state that calls no other agent and schedules nothing (the watch on its
 * callers is a reaper's, `poolWatch`), so 16 keep a call's polls from queueing behind others' past a few milliseconds.
 * The `2` is the pool's version (the first, `pool-1`, scheduled and made calls from its own invocations): a change to
 * its methods that an earlier revision's pool would not understand takes a new one, and the reaper's `pool` deletes an
 * earlier version's inboxes once they hold no call.
 */
const INBOX_POOL = 16
const POOL = "pool-2"
const poolSlot = (handle: string) => `${POOL}-${parseInt(sha256(handle).slice(0, 8), 16) % INBOX_POOL}`
/**
 * The wires this component's callers (routers, workers, inboxes, watchers) send to actors' agents go through a fixed
 * pool of sender agents (`ShemSender("pool-2-<n>")`, as many as the pool inboxes, made and moved by a deploy with
 * them), one by the target agent's hash (`senderSlot`): a durable agent runs one invocation at a time, so every wire to
 * one agent from this component is sent in the order its senders handed it over, whoever they are, and a send costs
 * one invocation of an agent that exists, no new agent (README, Behaviour worth knowing).
 */
const senderSlot = (agent: string) => `${POOL}-${parseInt(sha256(agent).slice(0, 8), 16) % INBOX_POOL}`
/** How long a call's state is kept in a pool inbox when no router polls it (an end or element for a call whose router
 *  never polled, or that came after its call was over): then it is dropped. */
const CALL_KEPT = 60_000
/** How long a pool inbox's watch, once started, is taken to be under way without a sweep (`poolWatch` sweeps every
 *  `ROUTER_SWEEP`): past it, the next poll starts another, which becomes the inbox's watch (`watchId`); the one it
 *  replaces, if it runs after all (its reaper held by a deploy, say), sweeps once and stops, and its sweep drops or
 *  interrupts nothing twice. */
const WATCH_DUE = 2 * WATCH_PACE
/** How often a pool inbox's watch looks at its watched calls' routers between two sweeps (`watchCallers`). */
const ROUTER_LOOK = 100
/** How often a pool inbox's watch sweeps (`watchCallers`), which is also how soon it learns the routers of calls that
 *  came since its last sweep: at 1.5 s, a call that came just after a sweep had its router ended
 *  by Golem 1,642 ms before its invocation was interrupted (deploy-check-1797186833680). */
const ROUTER_SWEEP = 500
/** How long a call's router may go without polling before a call's own inbox's `check` reads whether Golem has ended
 *  it: a router polls at least every `POLL_MAX` and its poll's run, so one that has not for longer may have been. (A
 *  pool inbox's watch reads its routers whether or not they have polled, `routersEnded`.) */
const ROUTER_STALE = 300
/** How often, while a pool inbox watches a call, a scheduled watch (`poolWatch` on a new phantom, which Golem keeps
 *  through a deploy) is asked for beside the one under way, which sleeps between sweeps in one invocation that a deploy
 *  may end: each sweeps, so a gone caller is found within it of Golem's running it, and one that finds the watch
 *  lapsed (no sweep for `WATCH_DUE`) carries it on. Seen without it: a watch ended by a deploy's switch, its calls left
 *  unswept, two gone callers' invocations never interrupted. */
const BACKSTOP = WATCH_PACE
/** How long one invocation of a pool inbox's watcher watches (`Watcher`'s `watch`) before it asks the slot's other
 *  watcher to take the watch over (`TAKEOVER`), and ends once that one has: so that what Golem queued for it meanwhile
 *  runs: the reaper's `pool` (the watcher's `ready`) and the update a deploy asks for. A watch that went on while
 *  calls kept coming held both: in a parallel run (`npm run test:parallel`, the machine's load about 28), 2026-12-14,
 *  deploy-check's streams kept `pool-2-1`'s watch running for over 4 min, the deploy's `pool` waited in that watcher's
 *  `ready` from 23:04:16 on, and the check was stopped as hung. (The watcher cannot trigger its own `watch` again:
 *  Golem 1.6.4 refuses an RPC call to the same agent, "RPC calls to the same agent are not supported", and the
 *  watcher, which traps on it, is left failed.) */
const WATCH_SLICE = 5000
/** The prefix of a watch's id in its last sweep (`sweep`), sent by watchers of an earlier revision (this one's take
 *  over, `TAKEOVER`): after it, the inbox has no watch under way, so the next poll starts one. In the id, not a field of its own, so that an inbox of an earlier revision, which has no such
 *  field, takes it for another watch's id: it sweeps, and the watch lapses after `WATCH_DUE`, as before. */
const RELEASE = "release:"
/** The prefix of a watch's id in its first sweep when it takes the watch over from the watch under way (`sweep`): it
 *  becomes the inbox's watch at once, and the one it replaces is told to stop at its next sweep. A slot has two
 *  watchers, made with the pool (`pool`), the second's slot marked `PARTNER`; a watch turn that has run `WATCH_SLICE`
 *  with calls still watched triggers the other's `watch` with such an id, and goes on watching until its sweep says
 *  the other has taken over (asking again every `WATCH_SLICE` if it has not): no moment has no live watch, and nothing
 *  is made on the way from one turn to the next. Before, a turn let the watch go (`RELEASE`) and, with calls still
 *  watched, a new phantom reaper carried it on 500 ms later: a router Golem interrupted 30 ms before the release had
 *  its call ended 2,071 ms after the interrupt, the phantom started 1.6 s after its trigger while a deploy's `pool`
 *  made reapers (a parallel run, 2026-12-14, deploy-disconnect-prompt, bound 1,000 ms), and 1,337 ms in an earlier
 *  one. */
const TAKEOVER = "takeover:"
/** The mark of a slot's second watcher (`TAKEOVER`): `ShemWatcher("pool-2-3+")` watches `pool-2-3`'s callers. */
const PARTNER = "+"
/** The pool inbox a watcher watches, and the slot's other watcher (`TAKEOVER`). */
const watchedInbox = (slot: string) => slot.endsWith(PARTNER) ? slot.slice(0, -PARTNER.length) : slot
const partnerOf = (slot: string) => slot.endsWith(PARTNER) ? slot.slice(0, -PARTNER.length) : `${slot}${PARTNER}`
/** How long the reaper's `pool` waits, in all, for the pool inboxes it updates to be on its revision. */
const POOL_UPDATE_BOUND = 60_000
/** How long after its call ends a helper agent is deleted (its last invocation has returned by then). */
const REAP_DELAY = 2000
/** How many actors' agents an agent remembers it knows to exist (`ensureMade`): past that, the one it used least
 *  recently is forgotten. */
const MADE_KNOWN = 1024
/** How long one REST call to Golem may take; how long a router spends making an actor's agent addressable, from when
 *  its request began (reading another component's revision, and the move, so that a request gets its answer, 200 or
 *  503, within the 60 s Golem gives a router's wait for a promise, and its caller's own deadline is Shem's answer, not
 *  silence: Golem itself does not end a router that waits in an awaited call, one waiting 120 s answered at 121 s,
 *  2026-12-15); how much of that a move keeps for resuming an agent it interrupted (its last REST call, made by the
 *  deadline). */
const REST_TIMEOUT = 10_000, MOVE_BUDGET = 40_000, RESUME_RESERVE = 5_000
/**
 * How long a caller waits for Golem to answer the first invocation of an agent its call needs (`started`), from the
 * agent starting lags measured on Golem 1.6.4: about 0.3 ms from a call's arrival to the agent's start in the
 * executor's log, none of 1,106 creations over 0.53 s through three deploys of an aged server, and the longest, an
 * agent of a just-deployed revision waiting for that revision's load, 46.4 s (6.8 s to 46.4 s from about 24
 * revisions; the Golem report, section 3). 60 s is that longest wait with a quarter more: a call that would start
 * after a slow load still does, and one Golem holds before the agent starts (seen once, never answered) is heard.
 * A router's own wait ends sooner if its request's deadline (`MOVE_BUDGET` from its start) comes first.
 */
const FIRST_START = 60_000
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
/** Golem did not answer the first invocation of an agent a call needs (`started`): of that call's actor or function. */
// (`sent`: the wire's send was given up on, by its creator, which may yet dispatch it: the call may run, `sendWire`)
class NotStarted extends Data.TaggedError("NotStarted")<{ readonly kind: "actor" | "function"; readonly name: string; readonly sent?: boolean }> {}
/**
 * A router request's trace, for tests only: with the component's trace setting `"1"` in its environment
 * (`traceVariable(scope)`: `SHEM_GOLEM_TRACE` for a host with no scope, `SHEM_GOLEM_TRACE_Other` for `other`), each router
 * request records when each step of its path happened (this clock, ms) and its response carries them in an
 * `x-shem-trace` header (JSON: `[step, ms since the request was received]`, the receipt's time in
 * `x-shem-trace-t0`, the router agent's id in `x-shem-trace-agent`), and a call's inbox returns, with each poll, when its elements and its end came in. Without it,
 * nothing is recorded and no header is added. scripts/deploy-check.mjs keeps the traces.
 */
type Mark = (step: string, at?: number) => void
const noMark: Mark = () => {}
/** How often a settler is looked at (`watch`) until it can be deleted, and how many looks at most (ten minutes). */
const SETTLE_LOOK = 10_000, SETTLE_LOOKS = 60
/** How many times a mover tries again to resume an agent a move left interrupted (`resume`, scheduled 2 s, 4 s, ...
 *  apart) and to delete itself (`retire`), before it logs that it could not. */
const MOVER_TRIES = 5
/** How a move reads an agent's oplog: pages of so many entries, back from its last, at most so many pages. */
const OPLOG_PAGE = 100, OPLOG_PAGES = 20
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

const Deliver = { wire: Schema.String }
type Outbox = Array<{ readonly to: Address; readonly wire: Wire; readonly at?: number }>
// (`timers`: the agent's timers still to fire, by their time then their arrival, `seq`; Golem's scheduler keeps no
// order between deliveries due at one millisecond, so the agent orders them, as Cloudflare's object does)
const PendingTimer = Schema.Struct({ at: Schema.Number, seq: Schema.Number, wire: Schema.String })
// (`local`: wires the agent sent itself still to deliver, left by an invocation that delivered its share)
// (`created`: a created id's creation (its `init`) has come, even if its actor could not start: it exists, as on memory)
// (`wakers`: until when each of the agent's wakers is asked to sleep, by its index: `Waker`)
// (`bound`: by call, what the actor has answered each caller that reports what it reads (its reply-to marked `reads`),
// `n` elements of `chars` characters, what it last heard the caller has read, and the caller's address; `parked`: wires
// waiting, unapplied, for room for what a caller holds, in order, each with what its turn would add by call (`need`;
// none for one behind a waiting wire of its own invocation, `key` its handle); `pseq` numbers them: see `deliverOne`)
const Bound = Schema.Struct({ n: Schema.Number, chars: Schema.Number, read: Schema.Number, readChars: Schema.Number, to: Schema.String })
const Parked = Schema.Struct({ id: Schema.Number, wire: Schema.String, key: Schema.optional(Schema.String), need: Schema.Record(Schema.String, Schema.Struct({ count: Schema.Number, chars: Schema.Number })) })
const State = Schema.Struct({ key: Schema.String, host: Schema.NullOr(Schema.String), timers: Schema.optional(Schema.Array(PendingTimer)), seq: Schema.optional(Schema.Number), local: Schema.optional(Schema.Array(Schema.String)), created: Schema.optional(Schema.Boolean), wakers: Schema.optional(Schema.Array(Schema.Number)),
  bound: Schema.optional(Schema.Record(Schema.String, Bound)), parked: Schema.optional(Schema.Array(Parked)), pseq: Schema.optional(Schema.Number) })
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
  const timers = (s.timers ?? []).flatMap((t) => { const w = wireOf(t.wire); return w === undefined ? [] : [{ at: t.at, wire: w }] })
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
   *  ends (Golem has no host call that deletes an agent): its URL and a
   *  token, read when a helper is deleted (so from the environment or a
   *  secret, not at module load). Without it, helper agents stay. */
  readonly cleanup?: () => { readonly url: string; readonly token: string } | undefined
  /** The definitions of actor types other components of the application
   *  host, which this one reaches by name: its router (`http`) serves them
   *  as `Http.handler` serves the definitions it is given (an actor type it
   *  neither hosts nor lists here is 404), and its function implementations
   *  resolve them (`ShemProvider.remote({ actors })`). */
  readonly remote?: ReadonlyArray<ActorDefinitionBase<any, any, any>>
  /** The inspection routes' verifier (decision 496: `GET /<actor>`, ticket 65), or a function giving it, read at each
   *  request (so from the environment or a secret, as `cleanup`): without one they answer 403; with one, what it
   *  refuses is 401. Listing actors needs `cleanup` too (501 without it): only its reaping keeps the agents Golem makes
   *  for ids never created out of the list. */
  readonly inspection?: ShemHttp.Verifier | (() => ShemHttp.Verifier | undefined)
}, ..._check: HostedTogether<DeclaredRequirements<As> | Relabelled<As>>) => {   // (a loop harness's tool checks; an actor type listed twice is refused when it runs)
  // (a key it does not read is refused: a misspelled `http` or `scope` served no router, decision 286)
  refuseUnknownKeys("host", options, ["actors", "functions", "scope", "http", "cleanup", "remote", "inspection"])
  if (options.inspection !== undefined && typeof options.inspection !== "function") throw new Error("host: inspection is not a verifier, or a function giving one")
  if (options.cleanup !== undefined && typeof options.cleanup !== "function") throw new Error("host: cleanup is not a function giving Golem's REST API URL and token")
  const prefix = "Shem" + pascal(options.scope ?? "")
  /** Whether this component's test trace is on (above): its own setting, named by its scope, which no agent of another
   *  component reads, though Golem gives an agent that one creates its own variables ahead of this component's. */
  const trace = traceVariable(options.scope), traced = () => process.env[trace] === "1"
  const helper = { call: `${prefix}Call`, fn: `${prefix}Function`, inbox: `${prefix}Inbox`, input: `${prefix}FunctionInput`, reaper: `${prefix}Reaper`, mover: `${prefix}Mover`, settler: `${prefix}Settler`, waker: `${prefix}Waker`, watcher: `${prefix}Watcher`, creator: `${prefix}Creator`, sender: `${prefix}Sender` }
  const agents = new Map<string, any>()
  /** An actor type's agent: implemented here, or another component's,
   *  reached by its name (every Shem actor agent has the same shape, so ids
   *  stay location transparent across components). */
  const agentOf = (actor: string) => agents.get(actor) ?? (agents.set(actor, actorAgent(actor)), agents.get(actor))
  const inboxes = new Map<string, any>()
  const inboxOf = (typeName: string) => inboxes.get(typeName) ?? (inboxes.set(typeName, inboxAgent(typeName)), inboxes.get(typeName))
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
  // two actor types whose Golem agent names are one cannot both be hosted: Golem compares names in kebab-case
  // (counter and Counter, abc and ABC or a-b-c), and an actor type may not take a helper agent's name (call, function,
  // inbox, function-input, http: `Shem<Scope>Call` and the others; adversarial pass 83, Golem refused the component)
  const agentNames = new Map<string, string>()
  for (const h of [helper.call, helper.fn, helper.inbox, helper.input, helper.reaper, helper.mover, helper.settler, helper.waker, helper.watcher, helper.creator, `${prefix}Http`]) agentNames.set(kebabName(h), `Shem's helper agent ${h}`)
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
  /** Whether a caller's end goes to its inbox rather than its promise: a router's request (ticket 26). Marked
   *  `endTo: "inbox"`, or, made by an earlier revision of this code (kept in an actor's state across a deploy), a
   *  router's request by its inbox's handle (`http-`): its promise belongs to the router's ephemeral agent, and
   *  completing it hangs or traps the actor once that request's caller has gone. */
  const toInbox = (c: ClientId) => c.endTo === "inbox" || (c.endTo === undefined && c.record === undefined && typeof c.inbox === "string" && c.inbox.startsWith("http-"))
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
  /** Perform a host's outgoing wires: triggers, schedules, promise completions. */
  // (a wire to the agent sending it never comes here: Golem refuses an agent's call to itself, so its agent keeps it)
  const flush = (outbox: Outbox): Effect.Effect<void> => Effect.asVoid(flushPlaced(outbox))
  /** The same; what it gives back is the answers due for invocations that could not be sent (each ends interrupted,
   *  for the sender to deliver: its own agent may be the caller). */
  // (a turn's elements to one outside caller, one after another, go to its inbox in one trigger, `pushAll`, in order:
  // one per element made a turn of 10,000 elements 10,000 of the inbox's invocations)
  // (each element with its index in its stream, and each end with its count, as the host numbered them: the inbox
  // puts them in order and holds the end until they are in, `Order`, decision 462)
  const flushPlaced = (outbox: Outbox): Effect.Effect<Outbox> => Effect.map(Effect.forEach(batched(traced() ? lateForTest(outbox) : outbox), (o): Effect.Effect<Outbox, unknown, any> => {
    if ("values" in o) return Effect.gen(function* () {
      const client = fromJson(o.to.id) as { readonly inbox: string; readonly inboxType: string; readonly call?: string; readonly made?: boolean }
      const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made)
      if (typeof client.call === "string") yield* inbox.pushCallAll.trigger({ call: client.call, values: o.values, at: o.at })
      else yield* inbox.pushAll.trigger({ values: o.values, at: o.at })
      return [] as Outbox
    // (a push its inbox refuses is the answer's loss, a pool call's or a call's own inbox's alike: one being deleted, its
    // call given up on, refuses it, "Cannot enqueue invocation to a deleting worker", and raised, that refusal trapped
    // the actor, which Golem then left Failed for good, router-deliver-late-element)
    }).pipe(Effect.scoped, Effect.catchCause((cause) =>
      Effect.as(Effect.logError(`an answer to an outside caller could not be delivered: ${Cause.pretty(cause)}`), [] as Outbox))) as Effect.Effect<Outbox, unknown, any>
    const { to, wire, at } = o
    switch (to.kind) {
      case "actor": {
        const def = agentOf(to.actor)
        // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
        const key = respelled(hosted.get(to.actor), to.key)
        return Effect.gen(function* () {
          // (made, if it is not, by the creator: never with this agent's variables, `ensureMade`)
          yield* ensureMade(to.actor, key, false)
          const target = yield* def.client.get({ key: agentKey(to.actor, key) })
          const json = wireTo(to.actor, key, toJson(wire))
          if (at === undefined) yield* target.deliver.trigger({ wire: json })
          else yield* target.deliver.schedule(Math.max(Math.ceil(at), 0), { wire: json })
          return [] as Outbox
        }).pipe(Effect.scoped,
          // a wire Golem refuses (its agent unreachable) is that wire's loss, not its sender's trap: an invocation
          // ends interrupted, as one to an actor that cannot start (adversarial pass 83)
          Effect.catchCause((cause) => Effect.as(Effect.logError(`a wire to ${to.actor}/${to.key} could not be sent: ${Cause.pretty(cause)}`),
            wire.t === "invoke" ? [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }] as Outbox : [])))
      }
      case "function": return Effect.gen(function* () {
        // (sent by this component's sender for it, awaited, `started`, `sendRun`: a trigger's host call holds its sender
        // until Golem has dispatched it, which no timeout of the sender's can end, so sent from this turn a dispatch Golem
        // never ends would hold this actor for good, every later invocation of it behind it; held so, the sender is, and
        // this call is given up on at `FIRST_START` and ends interrupted, logged: it may yet run. README, Behaviour worth
        // knowing)
        // (a send that fails otherwise ends the call interrupted too, logged: failed, the turn left its caller with no
        // end, for good)
        // (for tests, traced only: an argument that says `x-shem-test-stall-dispatch` has its sender not answered, as
        // a dispatch Golem does not end, actor-fn-dispatch-stall)
        const stallDispatch = wire.t === "call" && traced() && JSON.stringify(wire.argument ?? null).includes("x-shem-test-stall-dispatch")
        if (wire.t === "call") return yield* Effect.catchCause(Effect.as(started("function", to.name, stallDispatch ? Effect.never : sendRun(wire.handle, toJson(wire))), [] as Outbox), (cause) => {
          const e = notStartedOf(cause)
          return Effect.as(Effect.logError(`a call of ${to.name} could not be sent: ${e !== undefined ? notStarted(e, true).message : Cause.pretty(cause)}`),
            [{ to: wire.replyTo, wire: { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true } }] as Outbox)
        })
        // a running call is busy (one invocation per agent): what its caller sends, and
        // its interruption, go to the call's input agent, which the worker polls
        if (wire.t !== "element" && wire.t !== "end") return []
        // (a timer is no call: nothing runs to interrupt, nor to send elements to)
        if (to.name === Timer.Sleep.name) return []
        const input = yield* ShemFunctionInput.client.get({ handle: wire.handle })
        if (wire.t === "element") yield* input.push.trigger({ value: toJson(wire.value) })
        else yield* input.cancel.trigger({ fenced: false })
        return []
      }).pipe(Effect.scoped) as Effect.Effect<Outbox, unknown, any>
      case "client": {
        // (an outside caller that cannot be answered, a router's request gone with its promise, is that answer's
        // loss, not the actor's trap)
        const lost = (cause: Cause.Cause<unknown>) => Effect.as(Effect.logError(`an answer to an outside caller could not be delivered: ${Cause.pretty(cause)}`), [] as Outbox)
        // (a caller whose end goes to its inbox, a router's request, reads it from there: the end is handed to the inbox, a
        // durable agent, by trigger, after the elements, ticket 26)
        const client = fromJson(to.id) as { readonly promise: unknown; readonly inbox: string; readonly inboxType: string; readonly endTo?: string; readonly call?: string; readonly made?: boolean }
        // (a call collected in a pool inbox, by its handle: its elements and its end go there, INBOX_POOL)
        if (typeof client.call === "string" && (wire.t === "end" || wire.t === "element")) return Effect.gen(function* () {
          const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made)
          if (wire.t === "end") yield* inbox.finishCall.trigger({ call: client.call, value: toJson(wire) })
          else if (wire.i !== undefined) yield* inbox.pushCall.trigger({ call: client.call, value: toJson(wire.value), i: wire.i })
          return [] as Outbox
        }).pipe(Effect.scoped, Effect.catchCause(lost)) as Effect.Effect<Outbox, unknown, any>
        if (wire.t === "end" && toInbox(client)) return Effect.gen(function* () {
          const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made)
          yield* inbox.finish.trigger({ value: toJson(wire) })
          // (its call over: a push after this goes through the creator again, `inboxMade`)
          yield* inboxDone(client.inboxType, client.inbox)
          // (a router of an earlier revision awaits its promise, not its inbox: the promise is completed too, but by an
          // settler, which may hang in it where this agent must not, ticket 26)
          if (client.endTo === undefined) {
            const promise = toJson(client.promise)
            const settler = yield* Settler.client.get({ promise: sha256(promise) })
            yield* settler.settle.trigger({ promise, value: toJson(wire) })
          }
          return [] as Outbox
        }).pipe(Effect.scoped, Effect.catchCause(lost)) as Effect.Effect<Outbox, unknown, any>
        // (a caller in a function's worker: its end by its promise, and to its inbox, whose watch keeps the end of a call
        // fenced after it ended, `fence`)
        if (wire.t === "end") return Effect.gen(function* () {
          const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made)
          yield* inbox.finish.trigger({ value: toJson(wire) })
          yield* inboxDone(client.inboxType, client.inbox)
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
          const inbox = yield* inboxClient(client.inboxType, client.inbox, client.made)
          if (wire.i !== undefined) yield* inbox.push.trigger({ value: toJson(wire.value), i: wire.i })
          return [] as Outbox
        }).pipe(Effect.scoped, Effect.catchCause(lost)) as Effect.Effect<Outbox, unknown, any>
      }
      case "void": return Effect.succeed([])
    }
  }), (xs) => xs.flat()).pipe(Effect.orDie) as unknown as Effect.Effect<Outbox>

  for (const impl of options.actors) {
    const name = impl.definition.name
    const def = actorAgent(name, impl.definition.description).implement({
      init: ({ key }: { key: string }) => Ref.make<State>({ key, host: null }),
      methods: (state: Ref.Ref<State>) => {
      // a wake-up at a timer's millisecond: the agent fires, then, every timer due, by time then arrival. Brought by a
      // waker that sleeps until then (`Waker`), as Golem's scheduler looks for due invocations only every 2 s and ran
      // a 100 ms timer's up to 4.1 s late; and scheduled too, which Golem keeps through a deploy that may end the
      // waker's sleep: whichever comes second finds nothing due and fires nothing (an agent cannot call itself)
      // (the agent's own wakers, made once, on its first timer, and kept: none is made on a later request's path, where
      // Golem holds an agent's creation while it loads a revision, 0.3 s to 0.7 s for each per-wake-up waker made by an
      // actor's invocation in a deploy check's deploy, its requests queued behind it. A waker sleeps for one wake-up at
      // a time, in order: a wake-up goes to the first whose last is due no later than it, so none waits behind a later
      // one; one more is made only when every one is asked to sleep past it, a sooner timer set after a later one)
      const wake = (at: number) => Effect.scoped(Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const key = agentKey(name, s0.key), due = Math.max(Math.ceil(at), 0)
        const me = yield* agentOf(name)!.client.get({ key })
        yield* me.deliver.schedule(due, { wire: JSON.stringify({ t: "~tick", at: due, p: PROTOCOL }) })
        const busy = s0.wakers ?? [], free = busy.findIndex((until) => until <= due)
        const i = free >= 0 ? free : busy.length
        yield* Ref.update(state, (s) => ({ ...s, wakers: Object.assign([...(s.wakers ?? [])], { [i]: due }) }))
        const waker = yield* Waker.client.get({ wake: sha256(JSON.stringify([name, key, i])) })
        yield* waker.wake.trigger({ actor: name, key, at: due })
      }))
      const send = (outbox: Outbox, local: Array<string>): Effect.Effect<void, any, any> => Effect.gen(function* () {
        const key = (yield* Ref.get(state)).key
        const mine = (o: Outbox[number]) => o.to.kind === "actor" && o.to.actor === name && respelled(impl.definition, o.to.key) === key
        for (const o of outbox) if (mine(o)) { if (o.at !== undefined) yield* enqueue(o.at, toJson(o.wire)); else local.push(toJson(o.wire)) }
        // (the answers for invocations that could not be sent: delivered as the others, here or by trigger)
        const unsent: Outbox = yield* flushPlaced(outbox.filter((o) => !mine(o)))
        if (unsent.length > 0) yield* send(unsent, local)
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
      const roomForAll = (bound: State["bound"], need: Readonly<Record<string, { readonly count: number; readonly chars: number }>>) =>
        Object.entries(need).every(([h, n]) => { const b = bound?.[h]; return b === undefined || hasRoom(b.n - b.read, b.chars - b.readChars, n.count, n.chars) })
      /**
       * The wires waiting for room tried again, in order, each only once it is the first of its invocation's (`key`) and
       * every caller it waits on has room: applied, or waiting again in its place (first).
       */
      const retryParked = (local: Array<string>) => Effect.gen(function* () {
        const tried = new Set<number>()
        for (;;) {
          const s = yield* Ref.get(state)
          const parked = s.parked ?? []
          const ready = parked.find((p, i) => !tried.has(p.id) && !parked.slice(0, i).some((q) => q.key !== undefined && q.key === p.key) && roomForAll(s.bound, p.need))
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
        const inbox = yield* inboxClient(c.inboxType, c.inbox, c.made)
        yield* inbox.waitRoom.trigger({ call: typeof c.call === "string" ? c.call : undefined, wake: JSON.stringify({ actor: name, key }), n: b.n, chars: b.chars, count: n.count, size: n.chars, now: undefined })
      }).pipe(Effect.scoped,
        // (an inbox Golem cannot reach is one its caller cannot read either: the wire waits until the call is interrupted)
        Effect.catchCause((cause) => Effect.logError(`could not tell ${call}'s caller that ${name} waits for room: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
      const enqueue = (at: number, wire: string) => Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const seq = (s0.seq ?? 0) + 1
        yield* Ref.set(state, { ...s0, seq, timers: [...(s0.timers ?? []), { at, seq, wire }] })
        yield* wake(at)
      })
      /** An agent that holds no actor (a created id never created, asked about or sent a wire; a key spelled otherwise
       *  than its definition spells it, whose wires go on to the agent that is) has itself deleted, as a helper is, once
       *  this invocation has returned: Golem makes an agent to address it, and on every other provider a lookup or a call
       *  of an id never created stores nothing (ticket 24). A created id's creation is the first wire sent to its fresh
       *  key, before its id is given to anyone, so no creation comes after this. Without `cleanup`, it stays. */
      // (its id read only when it leaves: an agent made by an earlier revision, which read nothing here, replays its
      // history on this one when it is updated)
      const leave = (s: State): Effect.Effect<void> => {
        if (s.host !== null || s.created === true || (s.timers ?? []).length > 0 || (s.local ?? []).length > 0) return Effect.void
        const self = process.env.GOLEM_AGENT_ID
        return self === undefined ? Effect.void : reap([self])
      }
      /** One wire through the host; what it sends this agent itself is kept: a timer enqueued, any other wire
       *  queued in `local`, delivered once this one is done (Golem refuses an agent's call to itself).
       *
       *  What a caller holds is bounded (`shem/internal/bounds.ts`): a turn that would leave a caller that reports what
       *  it reads (`bound`) holding more than it has room for, as far as the actor has heard, is not applied: the actor
       *  stays as it was, nothing it sent goes, and the wire waits (`parked`), with the later wires of its invocation
       *  behind it (an interruption goes on), while the actor's other wires go on (decision 293). Its caller's inbox is
       *  told (`waitRoom`), and the caller's poll that makes room has this agent woken (`~room`, with what it has read),
       *  when the wire is tried again (`retryParked`; `retried`: the wire's number, as it waits). */
      /** Whether the callers of the invocations open in a snapshot this code cannot read have heard `Unavailable`. */
      let refusedOpen = false
      const deliverOne = (wire: string, local: Array<string>, retried?: number) => Effect.gen(function* () {
          const s = yield* Ref.get(state)
          const outbox: Outbox = []
          const transport: Transport = {
            send: (to, w) => { outbox.push({ to, wire: w }) },
            schedule: (to, w, at) => { outbox.push({ to, wire: w, at }) },
            defect: (message) => { Effect.runSync(Effect.logError(message)) },
            now: () => Date.now()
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
          // one wire that cannot be handled is a defect, never the end of the actor (spec §7):
          // the agent keeps its state and its other callers
          let snapshot: string
          let w: Wire | undefined
          try {
            w = fromJson(wire) as Wire
            // a key not spelled as the definition spells it (a sender in another component, which has not the
            // definition, sorted its JSON only): the wire goes to the agent that is, and this one keeps nothing
            const canonical = respelled(impl.definition, s.key)
            // (this agent keeps nothing, so it goes, ticket 24)
            if (s.host === null && canonical !== s.key) { yield* flush([{ to: { kind: "actor", actor: name, key: canonical }, wire: w }]); return yield* leave(s) }
            if (s.host === null && !s.key.startsWith("arg:") && w.t !== "init") {
              // a created id never created: as on every provider, nothing comes to exist and its caller hears interruption
              transport.defect(`no actor ${name}/${s.key}`)
              if (w.t === "invoke") yield* send([{ to: w.replyTo, wire: { t: "end", handle: w.handle, exit: { _tag: "Interrupt" }, toCaller: true } }], local)
              return yield* leave(s)
            }
            // (behind a wire of its own invocation that waits for room, it waits too, in order; an interruption goes on)
            const behind = "handle" in w && typeof w.handle === "string" ? w.handle : undefined
            if (retried === undefined && behind !== undefined && !(w.t === "end" && !w.toCaller) && (s.parked ?? []).some((p) => p.key === behind)) return yield* park(wire, behind, {}, undefined)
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
            host.receive(w)
            if (caller?.kind === "client" && w.t === "end" && (() => { try { return isRecord(fromJson(caller.id) as ClientId) } catch { return false } })()) {
              const handle = w.handle
              if (!outbox.some((o) => o.wire.t === "end" && o.wire.handle === handle && o.wire.toCaller))
                outbox.push({ to: caller, wire: { t: "end", handle, exit: INTERRUPTED, toCaller: true } })
            }
            snapshot = JSON.stringify(host.snapshot())
          } catch (e) {
            // (a snapshot the code now running cannot read, ticket 13: the actor is not hosted, its snapshot left as it
            // is; the callers of the invocations open in it hear `Unavailable`, once per run of this agent, and so does
            // an invoke; anything else is dropped and reported)
            if (e instanceof SnapshotUndecodable && w !== undefined) {
              outbox.length = 0
              let saved: HostSnapshot | undefined
              if (!refusedOpen) { refusedOpen = true; try { saved = JSON.parse(s.host!) as HostSnapshot } catch { /* none to end */ } }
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
          const key = "handle" in w && typeof w.handle === "string" ? w.handle : undefined
          if (s.host !== null && !roomForAll(s.bound, need)) {
            // not applied: the actor as it was (its state not set), nothing sent; the wire waits, and each caller
            // without room is told
            yield* park(wire, key, need, retried)
            for (const [h, n] of Object.entries(need)) {
              const b = s.bound?.[h]
              if (b !== undefined && !hasRoom(b.n - b.read, b.chars - b.readChars, n.count, n.chars)) yield* askRoom(b.to, h, b, n, s.key)
            }
            return
          }
          const bound: Record<string, typeof Bound.Type> = { ...s.bound }
          for (const [h, n] of Object.entries(need)) {
            const b = bound[h] ?? { n: 0, chars: 0, read: 0, readChars: 0, to: to[h]! }
            bound[h] = { ...b, n: b.n + n.count, chars: b.chars + n.chars }
          }
          // (an invocation ended, or its caller interrupted it: nothing more is answered it, and it holds nothing)
          for (const o of outbox) if (o.to.kind === "client" && o.wire.t === "end" && o.wire.toCaller) delete bound[o.wire.handle]
          if (w.t === "end" && !w.toCaller) delete bound[w.handle]
          const { bound: _, ...rest } = s
          yield* Ref.set(state, { ...rest, host: snapshot, ...(w.t === "init" ? { created: true } : {}), ...(Object.keys(bound).length > 0 ? { bound } : {}) })
          yield* send(outbox, local)
        })
      return {
        deliver: ({ wire: given }: { wire: string }) => Effect.gen(function* () {
          let wire = given
          let control: { readonly t?: unknown; readonly key?: unknown; readonly wire?: unknown; readonly at?: unknown; readonly p?: unknown } | undefined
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
        }),
        waiting: () => Effect.map(Ref.get(state), (s) => JSON.stringify({ parked: (s.parked ?? []).length, calls: [...new Set((s.parked ?? []).flatMap((p) => Object.keys(p.need)))] })),
        exists: () => Effect.gen(function* () {
          const s = yield* Ref.get(state)
          const there = s.host !== null || s.created === true || s.key.startsWith("arg:")
          if (!there) yield* leave(s)
          return there
        }),
        // (nothing: its sender's next wire follows, and an agent that holds no actor leaves after that one)
        touch: () => Effect.void,
        inspect: () => Effect.map(Ref.get(state), (s) => inspectAgent(impl, name, s))
      }
      },
      snapshot: Snapshot.ref<State>()
    } as never)
    agents.set(name, def)
  }
  for (const [name, d] of known) streaming.set(name, new Set(Object.entries(d.methods as Record<string, { schemas: { emits: Schema.Top } }>)
    .filter(([, m]) => m.schemas.emits.ast._tag !== "Never").map(([k]) => k)))

  /**
   * Deletes helper agents whose call has ended, through Golem's REST API
   * (`cleanup`): Golem has no host call that deletes an agent. Each deletion
   * is scheduled `REAP_DELAY` after the call ends, when the helper's last
   * invocation has returned; one that fails (the API unreachable, say) is
   * retried. An ephemeral agent too leaves a record behind (each router
   * request's, each reaper's), so the reaper deletes itself last. It also
   * looks at a settler until it can be deleted (`watch`, see `Settler`), and
   * tells its component's latest revision (`revision`: a new phantom of it is
   * a new agent, on that revision), which `npm run deploy` reads, and another
   * component's router without `cleanup` (`revisionOf`).
   */
  const Reaper: any = defineAgent({
    name: helper.reaper,
    description: "Deletes the helper agents of a Shem call that has ended",
    mode: "ephemeral",
    id: {},
    methods: {
      reap: method({ input: { names: Schema.Array(Schema.String), attempt: Schema.Number }, success: Schema.Void }),
      watch: method({
        input: { settler: Schema.String, owner: Schema.String, look: Schema.Number },
        success: Schema.Void,
        description: "Delete a settler once it is done, or once the router whose promise it completes has ended; else look again later"
      }),
      revision: method({ input: {}, success: Schema.String, description: "The revision this agent runs: its component's latest, for a new one" }),
      pool: method({ input: {}, success: Schema.Number, description: "Makes this component's pool of inbox agents (any not made yet), updates each to this revision, deletes an earlier pool's that hold no call, and answers how many there are" }),
      attachWatch: method({ input: { handle: Schema.String }, success: Schema.Void, description: "The watch on a submitted invocation's re-attached callers: one whose router Golem has ended has the invocation interrupted" }),
      poolWatch: method({ input: { slot: Schema.String, id: Schema.String, after: Schema.optional(Schema.Number) }, success: Schema.Void, description: "The watch on a pool inbox's callers: its sweep, and what that asks for done; again every 1.5 s while the inbox watches a call. After `after` ms, if given" }),
      hold: method({
        input: { slots: Schema.Array(Schema.String), millis: Schema.Number },
        success: Schema.Void,
        description: "For tests, with its component's trace setting \"1\" (else nothing): holds each pool inbox given for a time, and runs its watch, its sweep queued just behind the hold"
      })
    }
  }).implement({
    init: () => Effect.void,
    methods: () => ({
      reap: ({ names, attempt }: { names: ReadonlyArray<string>; attempt: number }) => Effect.gen(function* () {
        const api = options.cleanup?.()
        if (api === undefined) return
        // (this component's: the helpers it deletes are its own; Golem gives each agent its component and agent ids)
        const component = process.env.GOLEM_COMPONENT_ID, self = process.env.GOLEM_AGENT_ID
        const remove = (name: string) => Effect.map(golemRest(api, `${component}/workers/${encodeURIComponent(name)}`, { method: "DELETE" }), (r) => r.status)
        const left: Array<string> = []
        for (const name of names) {
          const status = yield* remove(name)
          // (deleted, or never made: a function's input agent exists only once polled)
          if (status !== 200 && status !== 404) left.push(name)
        }
        if (left.length > 0) {
          if (attempt < 5) yield* reap(left, attempt + 1)
          else yield* Effect.logError(`could not delete Shem's helper agents ${left.join(", ")}`)
        }
        // last, this reaper itself (its invocation ends with it)
        if (self !== undefined) yield* remove(self)
      }).pipe(Effect.orDie),
      watch: ({ settler, owner, look }: { settler: string; owner: string; look: number }) => Effect.gen(function* () {
        const api = options.cleanup?.()
        if (api === undefined) return
        const component = process.env.GOLEM_COMPONENT_ID, self = process.env.GOLEM_AGENT_ID
        const path = `${component}/workers/${encodeURIComponent(settler)}`
        const read = yield* golemRest(api, path)
        // (done: its invocation returned, or it is gone; busy: running, waiting in a host call, or to be resumed)
        const done = read.status === 404 || (read.status === 200 && ["Idle", "Failed", "Exited"].includes(String(read.json?.status)))
        let remove = done
        if (!done && read.status === 200) {
          // (a settler still busy whose router has ended: its completion, if under way, never returns now. A router whose
          // metadata cannot be read may still wait: the settler is kept, and looked at again)
          const o = yield* Effect.exit(Agents.getAgentMetadata(fromJson(owner) as never))
          remove = Exit.isSuccess(o) && o.value?.status !== "running" && o.value?.status !== "suspended"
          if (Exit.isFailure(o)) yield* Effect.logWarning(`could not read the metadata of the router ${owner}, whose promise ${settler} completes: looked at again`)
          if (!remove && look + 1 >= SETTLE_LOOKS) {
            yield* Effect.logError(`${settler} has not completed its router's promise in ${SETTLE_LOOKS * SETTLE_LOOK / 60_000} minutes while that router waits: deleted`)
            remove = true
          }
        }
        const gone = read.status === 404 || (remove && [200, 404].includes((yield* golemRest(api, path, { method: "DELETE" })).status))
        if (!gone) {
          if (look + 1 < SETTLE_LOOKS) yield* watchLater(settler, owner, look + 1)
          else yield* Effect.logError(`could not delete ${settler} (${read.status === 0 ? read.text : `status ${read.status}`})`)
        }
        // last, this reaper itself
        if (self !== undefined) yield* golemRest(api, `${component}/workers/${encodeURIComponent(self)}`, { method: "DELETE" })
      }).pipe(Effect.orDie),
      revision: () => Effect.gen(function* () {
        const me = yield* Agents.getSelfMetadata
        // (deleted once this invocation has returned)
        const self = process.env.GOLEM_AGENT_ID
        if (self !== undefined) yield* reap([self])
        return String(me.componentRevision)
      }).pipe(Effect.orDie),
      // (each pool inbox asked how many calls it holds, which makes one not made yet; by scripts/deploy.mjs, after a
      // deploy, so that none is made on a request's path during the next one)
      // (and, through Golem's REST API (`cleanup`), each pool inbox on an earlier revision updated to this one, by
      // snapshot, and waited for, `POOL_UPDATE_BOUND` in all: a pool inbox is never deleted, so nothing else would move
      // it; and an earlier pool's inboxes that hold no call deleted, those that exist only: asking one would make it)
      // (and each of the component's senders, every component's, a router's or not: its workers, inboxes and watchers send
      // wires through them too, `Sender`; made and updated as the inboxes are)
      pool: () => Effect.gen(function* () {
        const self = process.env.GOLEM_AGENT_ID
        // (only a component with a router has a pool of inboxes and watchers)
        const routed = options.http !== undefined
        const slots = Array.from({ length: INBOX_POOL }, (_, i) => `${POOL}-${i}`)
        for (const slot of slots) yield* Effect.scoped(Effect.flatMap(Sender.client.get({ slot }), (c: any) => c.ready({})))
        if (routed) for (const slot of slots) yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: slot }), (c: any) => c.calls({})))
        const api = options.cleanup?.()
        // (each slot's watcher made, kept, never deleted: one deleted and made again in a deploy was made by the next
        // router's trigger, held by Golem's creation hold, 7.9 s in deploy-check-1797185648574; updated below, as the
        // inboxes are)
        // (each slot's two, `TAKEOVER`)
        const watchers = routed ? slots.flatMap((slot) => [slot, partnerOf(slot)]) : []
        for (const slot of watchers) yield* Effect.scoped(Effect.flatMap(Watcher.client.get({ slot }), (c: any) => c.ready({})))
        if (api !== undefined) {
          const component = process.env.GOLEM_COMPONENT_ID
          const target = Number((yield* Agents.getSelfMetadata).componentRevision)
          const until = Date.now() + POOL_UPDATE_BOUND
          const pathOf = (type: string, handle: string) => `${component}/workers/${encodeURIComponent(agentIdText(type, handle))}`
          const path = (handle: string) => pathOf(helper.inbox, handle)
          // (the revision, or why it could not be read: the last answer, kept for the error)
          const read = (at: string) => Effect.map(golemRest(api, at, { until }), (r) => r.status === 200 ? { rev: Number(r.json?.componentRevision) } : { rev: undefined, why: r.status === 0 ? `no answer: ${r.text.slice(0, 200)}` : `${r.status} ${r.text.slice(0, 200)}` })
          const revisionAt = (at: string) => Effect.map(read(at), (r) => r.rev)
          const revisionOf = (handle: string) => revisionAt(path(handle))
          // (each slot's sender, and, with a router, its inbox and its two watchers)
          const agents = slots.flatMap((slot) => [[`${slot}'s sender`, pathOf(helper.sender, slot)] as const,
            ...(routed ? [[slot, path(slot)], [`${slot}'s watcher`, pathOf(helper.watcher, slot)], [`${slot}'s second watcher`, pathOf(helper.watcher, partnerOf(slot))]] as const : [])])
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
          for (let i = 0; i < (routed ? INBOX_POOL : 0); i++) {
            const old = `pool-1-${i}`
            if ((yield* revisionOf(old)) === undefined) continue
            const held = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: old }), (c: any) => c.calls({})))) as ReadonlyArray<string>
            if (held.length === 0) yield* golemRest(api, path(old), { method: "DELETE", until })
          }
        }
        if (self !== undefined) yield* reap([self])
        return INBOX_POOL
      }).pipe(Effect.orDie),
      // (every `ROUTER_LOOK`, the re-attached callers' routers, while it has any: the inbox's own `check`, scheduled,
      // stays for a caller whose router is not ended but stopped looking)
      attachWatch: ({ handle }: { handle: string }) => Effect.gen(function* () {
        const self = process.env.GOLEM_AGENT_ID
        for (;;) {
          const routers = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.watchers({})))) as ReadonlyArray<string>
          if (routers.length === 0) break
          const gone = (yield* routersEnded(routers.map((router) => ({ call: router, router, lastPoll: 0 })))).ended
          if (gone.length > 0) {
            const kept = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.release({ routers: gone })))) as { actor: string; key: string } | null
            if (kept !== null) yield* interrupt(kept.actor, kept.key, handle, false, "attachWatch")
            yield* reap(gone)
          }
          yield* Effect.sleep(ROUTER_LOOK)
        }
        if (self !== undefined) yield* reap([self])
      }).pipe(Effect.orDie),
      // (one invocation, a sweep every `ROUTER_SWEEP` while the inbox watches a call: the time between two is this
      // agent's sleep, not Golem's scheduler, which looks for due invocations every 2 s and was seen 10 s late in a deploy)
      // (`after`: asked for by an earlier revision's hand-over only, `TAKEOVER`)
      poolWatch: ({ slot, id, after }: { slot: string; id: string; after?: number }) => Effect.gen(function* () {
        const self = process.env.GOLEM_AGENT_ID
        if (after !== undefined) yield* Effect.sleep(after)
        yield* watchCallers(slot, id)
        if (self !== undefined) yield* reap([self])
      }).pipe(Effect.orDie),
      // (for tests, traced only: each slot's inbox held `millis`, as Golem held one 16.1 s on a snapshot's status
      // checkpoint (README, Pool), and its watch run at once, so that its sweep is queued just behind the hold, before
      // the next poll of a caller that was between two polls: the order a hold may give a reaper's sweep)
      hold: ({ slots, millis }: { slots: ReadonlyArray<string>; millis: number }) => !traced() ? Effect.void : Effect.gen(function* () {
        const self = process.env.GOLEM_AGENT_ID
        yield* Effect.forEach(slots, (slot) => Effect.gen(function* () {
          yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: slot }), (c: any) => c.hold.trigger({ millis })))
          yield* watchCallers(slot, `hold-${slot}`)
        }), { concurrency: "unbounded", discard: true })
        if (self !== undefined) yield* reap([self])
      }).pipe(Effect.orDie)
    })
  } as never)
  /**
   * Completes the promise of a router of an earlier revision, which awaits it (`following`), not its inbox: an end the
   * current code hands to the inbox is handed here too. Completed only while the router's request is open (its agent
   * running, or suspended awaiting the promise), since Golem's `complete_promise` never returns once its ephemeral
   * owner has ended. If the router ends between that check and the completion, this settler, not an actor, waits in
   * it, and the check cannot be made one step with the completion (Golem has no completion conditional on its owner).
   * So, before it completes, the settler has a reaper look at it (`watch`) every `SETTLE_LOOK`: it is deleted once it
   * is done, or once that router is neither running nor suspended (a completion under way then never returns), never
   * while it may still complete for a router that waits (after `SETTLE_LOOKS` looks, ten minutes, it is deleted all
   * the same, and that logged). Without `cleanup` nothing deletes it: it stays, as every helper agent does, and one
   * left waiting in `complete_promise` waits there, holding up nothing (actors trigger it; nothing awaits it). One per
   * promise (its id the promise's hash), durable, so not a phantom (an ephemeral agent always is): an actor's card
   * names it by type (`ShemSettler(*)`), which Golem matches only to a name that ends with its constructor's arguments,
   * never a phantom's `…()[uuid]` (golem-common's `AgentOwnerLeafPattern`; a trigger to a phantom reaper was denied,
   * observed on Golem 1.6.1, not re-tried on 1.6.4).
   */
  /** The watch on one pool inbox's callers (`watchCallers`), made with the pool (`pool`, by the deploy) and kept, so
   *  that a router starts it by invoking an agent that exists: a watch on a phantom made at its time waited for Golem's
   *  creation hold in a deploy (11 s in deploy-check-1797185007851, a gone caller's invocation interrupted 9.7 s after
   *  it went). One watch at a time: a router's trigger queued behind a watch under way finds it the inbox's watch
   *  still, sweeps and stops. */
  const Watcher: any = defineAgent({
    name: helper.watcher,
    description: "Watches a Shem pool inbox's callers",
    mode: "durable",
    id: { slot: Schema.String },
    // (never deleted: updated to its component's current revision by snapshot, as a pool inbox is, so that a router's
    // trigger never makes one in a deploy, when Golem holds the making of agents)
    snapshotting: Snapshot.define({ schema: Schema.Struct({ slot: Schema.String }), policy: Snapshot.policy.everyN(1) }),
    methods: {
      ready: method({ input: {}, success: Schema.Void, description: "Nothing: makes this agent, with the pool" }),
      watch: method({ input: { id: Schema.String }, success: Schema.Void, description: "Watch the pool inbox's callers while it has a call to watch" })
    }
  }).implement({
    init: ({ slot }: { slot: string }) => Ref.make<{ readonly slot: string }>({ slot }),
    methods: (st: Ref.Ref<{ readonly slot: string }>) => ({
      ready: () => Effect.void,
      // (for `WATCH_SLICE`, then until the slot's other watcher has taken over, `TAKEOVER`)
      watch: ({ id }: { id: string }) => Effect.flatMap(Ref.get(st), ({ slot }) => watchCallers(watchedInbox(slot), id, Date.now() + WATCH_SLICE, partnerOf(slot))).pipe(Effect.orDie)
    }),
    snapshot: Snapshot.ref<{ readonly slot: string }>()
  } as never)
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
   * its inboxes kept for them (`rc-` handles), each looked at as a cancel looks (`attach` with no router: no watcher, no
   * element; running, or ended with its end's tag), `submitted` its agent's creation; and timed calls, its timer agents
   * (`ShemTimer`, made by the router's `Trigger-At`), each looked at (`look`), those not yet fired nor cancelled. Only
   * agents the listing found are asked (no agent is made for a name from outside), and none is deleted. Not here: an
   * actor's own timers (in its snapshot, `inspect`), calls queued in Golem's invocation queue (its oplog, read by the
   * router's `queuedCalls`), and a `triggerAt` made inside an agent (ticket 71's Log).
   */
  const restCalls = (api: { readonly url: string; readonly token: string }, want: { readonly receipts: boolean; readonly timers: boolean }): Effect.Effect<Array<ListedCall> | "too many", unknown> => Effect.gen(function* () {
    const component = yield* restComponentOf(helper.inbox, true)
    if (component === undefined) return []
    const out: Array<ListedCall> = []
    if (want.receipts) {
      const found = yield* findAgents(api, component, helper.inbox)
      if (found === "too many") return found
      const receipts = found.flatMap(({ param, created }) => { const h = paramText(param); return h !== undefined && h.startsWith("rc-") ? [{ handle: h, created }] : [] })
      const looked = yield* Effect.forEach(receipts, ({ handle, created }) => Effect.map(
        Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.attach({ from: Number.MAX_SAFE_INTEGER, router: "", actor: "", method: "" }))) as Effect.Effect<{ readonly kept: typeof Kept.Type | null; readonly end: string | null }, unknown>,
        (r) => r.kept === null ? undefined
          : submittedCall(r.kept.actor, r.kept.key, r.kept.method, handle, r.end === null ? null : (fromJson(r.end) as Extract<Wire, { t: "end" }>).exit ?? { _tag: "Interrupt" }, { ...(created === undefined ? {} : { submitted: Date.parse(created) }) })), { concurrency: LIST_LOOKS })
      for (const c of looked) if (c !== undefined) out.push(c)
    }
    if (want.timers) {
      const found = yield* findAgents(api, component, timerType)
      if (found === "too many") return found
      const timers = found.flatMap(({ param, created }) => { const t = paramText(param); return t !== undefined ? [{ timer: t, created }] : [] })
      const looked = yield* Effect.forEach(timers, ({ timer, created }) => Effect.map(
        Effect.scoped(Effect.flatMap(ShemTimer.client.get({ timer }), (c: any) => c.look({}))) as Effect.Effect<string, unknown>,
        (text) => {
          const x = JSON.parse(text) as TimerState
          if (x.target === undefined || x.call === undefined || x.at === undefined || x.done !== undefined) return undefined
          const t = JSON.parse(x.target) as { readonly actor: string; readonly key: string } | { readonly fn: string }
          const to = "fn" in t ? { kind: "function", name: t.fn } : { kind: "actor", actor: t.actor, key: t.key }
          return keptCall(to, fromJson(x.call) as never, x.at, created === undefined ? undefined : Date.parse(created), timer)
        }), { concurrency: LIST_LOOKS })
      for (const c of looked) if (c !== undefined) out.push(c)
    }
    return out
  }) as Effect.Effect<Array<ListedCall> | "too many", unknown>
  /**
   * The agents of the component `component` with invocations queued (ticket 67): by `workers/find` listings, as
   * `findAgents` reads them, each agent's id as Golem renders it, kept where its metadata's `pendingInvocationCount` is
   * above 0. Bounded as `findAgents` is ("too many" past `FIND_PAGES` pages); no fetch is aborted (decision 502).
   */
  const findQueued = (api: { readonly url: string; readonly token: string }, component: string): Effect.Effect<Array<string> | "too many", unknown> => Effect.gen(function* () {
    const out: Array<string> = []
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
        if (id.indexOf("(") > 0 && id.endsWith(")") && Number(w.pendingInvocationCount ?? 0) > 0) out.push(id)
      }
      cursor = body.cursor
      if (!cursor) return out
    }
    return "too many" as const
  }) as Effect.Effect<Array<string> | "too many", unknown>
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
  const isThere = (actor: string | undefined, name: string): Effect.Effect<boolean> => Effect.gen(function* () {
    const type = name.slice(0, name.indexOf("("))
    let componentId = componentOfType.get(type)
    if (componentId === undefined) {
      if (actor !== undefined ? hosted.has(actor) : type === helper.inbox) componentId = (yield* Agents.getSelfMetadata).agentId.componentId as ComponentIdOf
      else {
        const registered = yield* Reflection.getAgentType(type)
        if (registered === undefined) return false
        componentId = registered.implementedBy as ComponentIdOf
      }
      componentOfType.set(type, componentId!)
    }
    return (yield* Agents.getAgentMetadata({ componentId, agentId: name } as never)) !== undefined
  }).pipe(Effect.catchCause(() => Effect.succeed(false))) as Effect.Effect<boolean>
  /** The creator triggered (`make`), then the agent looked for every `CREATE_LOOK` ms until it is there ("") or
   *  `CREATE_VISIBLE` (or `bound`, if positive) has passed (`NOT_VISIBLE`); or why the trigger failed. */
  const madeByCreator = (actor: string | undefined, name: string, bound: number, make: Effect.Effect<unknown, unknown, any>): Effect.Effect<string> => Effect.gen(function* () {
    const t0 = Date.now(), until = t0 + (bound > 0 ? bound : CREATE_VISIBLE)
    const sent = yield* Effect.exit(make)
    if (sent._tag === "Failure") return `could not have ${name} made: ${Cause.pretty(sent.cause).slice(0, 1000)}`
    for (;;) {
      if (yield* isThere(actor, name)) {
        if (traced()) yield* Effect.log(`x-shem-test-create-visible-ms: ${Date.now() - t0}`)
        return ""
      }
      if (Date.now() >= until) {
        if (traced()) yield* Effect.log(`x-shem-test-create-not-visible-ms: ${Date.now() - t0}`)
        return `${NOT_VISIBLE}: ${name} not there ${Date.now() - t0} ms after its creator was asked`
      }
      yield* Effect.sleep(CREATE_LOOK)
    }
  }) as Effect.Effect<string>
  const Sender: any = defineAgent({
    name: helper.sender,
    description: "Sends wires to Shem actors' agents in the order they come, for this component's callers",
    mode: "durable",
    id: { slot: Schema.String },
    snapshotting: Snapshot.define({ schema: Schema.Struct({ slot: Schema.String }), policy: Snapshot.policy.everyN(1) }),
    methods: {
      ready: method({ input: {}, success: Schema.Void, description: "Nothing: makes this agent, with the pool" }),
      deliver: method({ input: { actor: Schema.String, key: Schema.String, wire: Schema.String }, success: Schema.String, description: "Sends a wire to an actor's agent (its type, and its agent's key): \"\", or why it could not" }),
      run: method({ input: { handle: Schema.String, wire: Schema.String }, success: Schema.String, description: "Sends a function call's run to its new worker, by trigger: \"\", or why it could not" }),
      create: method({ input: { actor: Schema.String, key: Schema.String, bound: Schema.Number }, success: Schema.String, description: "Has the creator make an actor's agent, by trigger, and looks for it: \"\", or why it is not there" }),
      makeInbox: method({ input: { type: Schema.String, handle: Schema.String, bound: Schema.Number }, success: Schema.String, description: "Has the creator make a call's inbox, by trigger, and looks for it: \"\", or why it is not there" })
    }
  }).implement({
    init: ({ slot }: { slot: string }) => Ref.make<{ readonly slot: string }>({ slot }),
    methods: () => ({
      ready: () => Effect.void,
      // (a function call's run, for a router or an actor, which await this call and can give up on it: a trigger's host
      // call holds this sender until Golem has dispatched it, not them. A trigger, never an awaited call: an awaited call
      // whose callee is deleted during it is retried by Golem, which makes the deleted agent again and runs the method
      // from its start, and a retry that meets the deletion under way aborts the server (G38); a worker has itself
      // deleted once its run has answered. This sender is never deleted, so the awaited call into it is never retried so)
      run: ({ handle, wire }: { handle: string; wire: string }) =>
        Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle }), (worker: any) => worker.run.trigger({ wire }))).pipe(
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
  } as never)
  /** Brings an actor's agent a timer's wake-up when it is due: it sleeps until then, in one invocation (not Golem's
   *  scheduler, which looks for due invocations every 2 s), never early by this host's clock, which the actor reads
   *  too. One of an actor's own, kept with it (its id the hash of the actor's agent and its index); a wake-up is
   *  scheduled as well, which a deploy that ends this sleep does not lose. */
  const Waker: any = defineAgent({
    name: helper.waker,
    description: "Sleeps until a Shem actor's timer is due, then sends its agent a wake-up",
    mode: "durable",
    id: { wake: Schema.String },
    methods: {
      wake: method({ input: { actor: Schema.String, key: Schema.String, at: Schema.Number }, success: Schema.Void, description: "Sleep until `at`, then send the actor's agent a wake-up" })
    }
  }).implement({
    init: () => Effect.void,
    methods: () => ({
      wake: ({ actor, key, at }: { actor: string; key: string; at: number }) => Effect.gen(function* () {
        for (let left = at - Date.now(); left > 0; left = at - Date.now()) yield* Effect.sleep(left)
        yield* Effect.scoped(Effect.flatMap(agentOf(actor)!.client.get({ key }), (c: any) => c.deliver.trigger({ wire: JSON.stringify({ t: "~tick", at, p: PROTOCOL }) })))
      }).pipe(Effect.orDie)
    })
  } as never)
  const Settler: any = defineAgent({
    name: helper.settler,
    description: "Completes an earlier revision's router's promise if its request is still open",
    mode: "durable",
    id: { promise: Schema.String },
    methods: {
      settle: method({ input: { promise: Schema.String, value: Schema.String }, success: Schema.Void, description: "Complete a router's promise if its request is still open" })
    }
  }).implement({
    init: () => Effect.void,
    methods: () => ({
      settle: ({ promise, value }: { promise: string; value: string }) => Effect.gen(function* () {
        const self = process.env.GOLEM_AGENT_ID
        const p = fromJson(promise) as { readonly agentId: { readonly componentId: unknown; readonly agentId: string } }
        // (a router whose metadata cannot be read may still wait: its promise is completed, under the reaper's watch)
        const read = yield* Effect.exit(Agents.getAgentMetadata(p.agentId as never))
        const owner = Exit.isSuccess(read) ? read.value : undefined
        if (Exit.isSuccess(read) && owner?.status !== "running" && owner?.status !== "suspended") {
          if (self !== undefined) yield* reap([self])
          return
        }
        // (looked at, and deleted once done or once its router has ended, even if it never returns from the completion)
        if (self !== undefined) yield* watchLater(self, toJson(p.agentId), 0)
        yield* Effect.ignore(Agents.Promises.complete(p as never, bytes(value)))
      })
    })
  } as never)
  /** Delete these helper agents (Golem agent ids) once their last invocation has returned (`delay` from now: by default
   *  `REAP_DELAY`, longer on each retry). */
  const reap = (names: ReadonlyArray<string>, attempt = 0, delay = REAP_DELAY * (attempt + 1)): Effect.Effect<void> => options.cleanup === undefined ? Effect.void
    : Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.reap.schedule(Date.now() + delay, { names, attempt }))).pipe(
      Effect.catchCause((cause) => Effect.logError(`could not schedule the deletion of ${names.join(", ")}: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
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
  const Creator: any = defineAgent({
    name: helper.creator,
    description: "Makes a Shem actor's agent, passing it no environment",
    mode: "ephemeral",
    id: {},
    methods: {
      create: method({ input: { actor: Schema.String, key: Schema.String }, success: Schema.Void, description: "Makes the agent of this actor (its type, and its agent's key) if it does not exist" }),
      makeInbox: method({ input: { type: Schema.String, handle: Schema.String }, success: Schema.Void, description: "Makes a call's inbox (its agent type, and its handle) if it does not exist" })
    }
  }).implement({
    init: () => Effect.void,
    methods: () => ({
      // (it deletes nothing, itself included: an ephemeral agent's instance ends with its invocation, and a scheduled
      // deletion of an agent an awaited call may still be retried into is G38's, G32's at worst; nothing awaits it,
      // `Sender`'s `create`, scripts/creator-gate.mjs)
      create: ({ actor, key }: { actor: string; key: string }) =>
        started("actor", actor, Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key }), (target: any) => target.touch({})))).pipe(Effect.asVoid, Effect.orDie),
      makeInbox: ({ type, handle }: { type: string; handle: string }) =>
        started("actor", type, Effect.scoped(Effect.flatMap(inboxOf(type).client.get({ handle }), (inbox: any) => inbox.read({ from: 0 })))).pipe(Effect.asVoid, Effect.orDie)
    })
  } as never)
  /** The actors' agents this agent knows to exist (made through `Creator`, or seen): by Golem agent id, the
   *  `MADE_KNOWN` it used last (a Map in the order of use: a hit moves its entry to the end, an entry past the bound
   *  leaves from the front). One forgotten costs only a look, or the creator's `touch` of an agent already there,
   *  which does nothing. */
  const made = new Map<string, true>()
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
   * element, asks the creator again. Its own component's inbox needs none (the same variables). `made`: the reply-to
   * says its reader made it before it sent the call (`inboxFirst`), so it is there for every push until the call's
   * end, and none asks the creator; after the end (`ended`, bounded as `made` is), a push asks it as any other. So
   * a call costs no creator unless its reader did not make its inbox: 307 ms at the median for a function's call to
   * another component's actor, against 296 ms with no creator at all and 404 ms with one for every call's first push
   * (40 calls each, a loaded machine, 2026-12-15; a durable creator, one of a pool, 317 ms). A push between the
   * inbox's deletion and the end is left (README, Each agent's environment is its own component's).
   */
  const ended = new Map<string, true>()
  const inboxMade = (type: string, handle: string, readerMade = false): Effect.Effect<void, unknown> => Effect.suspend(() => {
    // (a pool inbox needs none: its router polls it before it sends, so it is there before any push, and it is never
    // deleted, INBOX_POOL; nor a submitted invocation's record, kept before it is sent and never deleted, `submitted`)
    if (type === helper.inbox || handle.startsWith(`${POOL}-`) || handle.startsWith("rc-")) return Effect.void
    const name = agentIdText(type, handle)
    if (isMade(name)) return Effect.void
    if (readerMade && !ended.has(name)) return Effect.sync(() => remember(name))
    return Effect.andThen(throughSender("actor", type, `inbox/${name}`, (c) => c.makeInbox({ type, handle, bound: createBoundForTest ?? 0 })), Effect.sync(() => remember(name)))
  }) as Effect.Effect<void, unknown>
  /** For tests, traced only: a router request's `x-shem-test-create-bound`, the sender's bound on its creations for it
   *  (`Sender`'s `create`), set below `CREATE_VISIBLE`'s measured median by creator-bound-below-p50. */
  let createBoundForTest: number | undefined
  /** An agent made through this component's sender for it (`Sender`'s `create`, `makeInbox`), awaited, `started` by
   *  `by`: the sender triggers the creator and looks for the agent, so nothing awaits the creator. Not there within the
   *  sender's bound: `NotStarted`, for the call it was made for (not sent). */
  const throughSender = (kind: "actor", name: string, slotOf: string, ask: (sender: any) => Effect.Effect<string, unknown, any>, by?: number): Effect.Effect<void, unknown> =>
    Effect.flatMap(started(kind, name, Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(slotOf) }), ask)) as Effect.Effect<string, unknown>, by),
      (answer) => answer === "" ? Effect.void : answer.startsWith(NOT_VISIBLE) ? Effect.fail(new NotStarted({ kind, name })) : Effect.fail(new Error(answer)))
  const inboxDone = (type: string, handle: string): Effect.Effect<void> => Effect.sync(() => {
    if (type === helper.inbox) return
    const name = agentIdText(type, handle)
    made.delete(name)
    ended.set(name, true)
    if (ended.size > MADE_KNOWN) ended.delete(ended.keys().next().value!)
  })
  /** For tests, traced only: the worker's run had `x-shem-test-push-first` on its router's request (one run per worker
   *  agent at a time, so its client calls read it), and the wait it asks for: until this component's inbox `handle`
   *  is there, made by another agent, looked at by Golem's metadata (which makes nothing), at most 30 s. */
  let pushFirstForTest = false
  const madeElsewhere = (handle: string): Effect.Effect<void> => Effect.gen(function* () {
    const componentId = (yield* Agents.getSelfMetadata).agentId.componentId
    const agentId = agentIdText(helper.inbox, handle)
    for (let i = 0; i < 1500; i++) {
      if ((yield* Agents.getAgentMetadata({ componentId, agentId } as never)) !== undefined) return
      yield* Effect.sleep(20)
    }
  }).pipe(Effect.orDie) as Effect.Effect<void>
  /**
   * Before an inbox of this component is given as the reply-to of a call to an actor hosted by another component: has
   * the inbox made by this agent (its reader, of this component), so it is there before any push, and the reply-to
   * says so (`made`): the pusher then needs no creator for it until the call's end (`inboxMade`). A call to an actor
   * hosted here needs none.
   */
  const inboxFirst = (handle: string, actor: string, by?: number, stall = false): Effect.Effect<void, unknown> => hosted.has(actor) ? Effect.void
    : started("actor", actor, Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) =>
      Effect.andThen(traced() && stall ? c.hold.trigger({ millis: 2 * FIRST_START }) : Effect.void, c.read({ from: 0 })))), by) as Effect.Effect<void, unknown>
  /**
   * A first invocation of an agent, the one that starts it, ended if Golem has not answered it within `FIRST_START`
   * (or by `by`, a router's request deadline, if that comes first), failing `NotStarted` for the call it was made for
   * (`kind` and `name`: that call's actor, or function). These are the calls a caller waits on before its call is
   * sent: its inbox's first read (`inboxFirst`), the creator's making of an actor's agent or of an inbox (and the
   * creator's own call), and a router's function call's run on its new worker (`runFenced`). Each is an awaited call,
   * whose dispatch Golem runs aside, so ending the wait ends it (and Golem aborts the dispatch); a trigger is not
   * bounded: its host call holds the caller until Golem has dispatched it. Golem 1.6.4 once held two such calls, to one
   * new inbox, before the agent started, and never answered either (README, Behaviour worth knowing); nothing else
   * ends that wait: Golem does not end a router waiting in an awaited call, an actor's turn holds its agent (its
   * interrupt is a wire queued behind the turn), and a worker's lasts while its caller polls. Racing an awaited call
   * against a timeout traps no agent on 1.6.4, a router included (first-call-race-1.6.4, run-timeout.sh, 2026-12-15).
   * Whether the call ran is its caller's to say (`notStarted`): only where nothing of it was sent, or its run was
   * fenced (`fence`), did it not.
   */
  const started = <A, E, R>(kind: "actor" | "function", name: string, e: Effect.Effect<A, E, R>, by?: number): Effect.Effect<A, E | NotStarted, R> => Effect.suspend(() =>
    Effect.timeoutOrElse(e, { duration: Math.max(0, Math.min(by ?? Infinity, Date.now() + FIRST_START) - Date.now()), orElse: () => Effect.fail(new NotStarted({ kind, name })) }))
  /** A `NotStarted` as the call's caller hears it: `Unavailable`, saying whether the call ran (`ran`: false only where
   *  nothing of it was sent, or its run was fenced), and the router's 503. */
  const notStarted = (e: NotStarted, ran: boolean) => new ShemProvider.Unavailable({ kind: e.kind, name: e.name,
    reason: { _tag: "NotStarted", detail: "Golem did not start an agent the call needs in time" }, ran })
  /** A router's 503 for it: its message, whether it ran, and the `Unavailable` its client rebuilds (`Http`). */
  const notStartedBody = (u: ShemProvider.Unavailable) => ({ error: u.message, ran: u.ran, unavailable: unavailableFields(u) })
  const notStartedOf = (cause: Cause.Cause<unknown>): NotStarted | undefined => {
    const e = Cause.findErrorOption(cause)
    return Option.isSome(e) && e.value instanceof NotStarted ? e.value : undefined
  }
  /** For tests, traced only: the run had `x-shem-test-stall-first` on its router's request (a worker's, as for
   *  `pushFirstForTest`), and each of its calls' inboxes is held (`hold`, twice `FIRST_START`) by a trigger sent before
   *  the first read, which starts it: the read waits behind the hold, a first invocation Golem does not answer, until
   *  `started` ends it (router-first-call-stall). */
  let stallFirstForTest = false
  /** A client of a call's inbox, of whichever component, made first if need be (`inboxMade`). */
  const inboxClient = (type: string, handle: string, readerMade?: boolean): Effect.Effect<any, unknown, any> => Effect.andThen(inboxMade(type, handle, readerMade === true), inboxOf(type).client.get({ handle }))
  const componentOf = new Map<string, ComponentIdOf>()
  /** The component of each agent type a sender has looked an agent of up (`isThere`). */
  const componentOfType = new Map<string, ComponentIdOf>()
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
  const ensureMade = (actor: string, key: string, look: boolean, by?: number): Effect.Effect<void, unknown> => Effect.suspend(() => {
    const name = agentIdText(agentName(actor), agentKey(actor, key))
    if (isMade(name)) return Effect.void
    const there: Effect.Effect<boolean> = !look ? Effect.succeed(false) : Effect.gen(function* () {
      let componentId = componentOf.get(actor)
      if (componentId === undefined) {
        if (hosted.has(actor)) componentId = (yield* Agents.getSelfMetadata).agentId.componentId as ComponentIdOf
        else {
          const registered = yield* Reflection.getAgentType(agentName(actor))
          if (registered === undefined) return false
          componentId = registered.implementedBy as ComponentIdOf
        }
        componentOf.set(actor, componentId!)
      }
      return (yield* Agents.getAgentMetadata({ componentId, agentId: name } as never)) !== undefined
    }).pipe(Effect.catchCause(() => Effect.succeed(false))) as Effect.Effect<boolean>
    return Effect.gen(function* () {
      if (!(yield* there)) yield* throughSender("actor", actor, `${actor}/${agentKey(actor, key)}`, (c) => c.create({ actor, key: agentKey(actor, key), bound: createBoundForTest ?? 0 }), by)
      remember(name)
    })
  }) as Effect.Effect<void, unknown>
  /** A pool inbox's sweep for watch `id`, as of now, and what it asks for done: the invocations of callers gone
   *  interrupted, their routers' agents deleted; answers whether the watch goes on (the inbox watches a call, and `id`
   *  is its watch). */
  type Swept = { readonly watching: boolean; readonly routers: ReadonlyArray<{ readonly call: string; readonly router: string; readonly lastPoll: number }> }
  const sweepPool = (slot: string, id: string, gone: ReadonlyArray<string> = [], alive: ReadonlyArray<string> = [], judge = true): Effect.Effect<Swept, unknown> => Effect.gen(function* () {
    const at = Date.now()
    const r = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: slot }), (c: any) => c.sweep({ at, id, gone, alive, judge })))) as { readonly interrupt: ReadonlyArray<{ actor: string; key: string; call: string; fenced?: boolean; why?: string }>; readonly reap: ReadonlyArray<string>; readonly watching: boolean; readonly backstop: boolean; readonly routers?: Swept["routers"]; readonly handover?: boolean }
    for (const i of r.interrupt) yield* interrupt(i.actor, i.key, i.call, i.fenced === true, i.why ?? "sweep")
    if (r.reap.length > 0) yield* reap(r.reap)
    if (r.backstop) yield* watchPool(slot, `${slot}@${at}`, BACKSTOP)
    return { watching: r.watching, routers: r.routers ?? [] }
  }) as Effect.Effect<Swept, unknown>
  /** The calls among these whose router agent Golem has ended (interrupted, failed or done, or deleted), read from
   *  Golem's host API (the routers are this component's agents): Golem interrupts a router whose caller went away,
   *  `cleanup_timeout` (2 s by default) after, and nothing reaches the router before that (README, Disconnects). Not
   *  through the REST API, which took up to 2.1 s to answer in a deploy's switch window. */
  // (every watched router, each read a host call, one at a time (the host API's metadata read is synchronous, and its
  // enumeration, `getAgents`, scans all the component's agents), from the one after the last the previous look read,
  // up to the first Golem has ended, which is swept at once: no router waits behind live ones read again ahead of it,
  // nor for a missed poll. Before, only routers that had not polled for `ROUTER_STALE` by the last sweep's account,
  // the stalest first: a router interrupted just after a poll was not read for up to 300 ms, and once the sweep's
  // account was 300 ms old every look read every live router again from the stalest, ahead of the one just
  // interrupted. A read took 1.4 ms at the median, 10.9 ms at the 99th percentile, 306 ms at most, in a deploy on a
  // quiet machine (3,210 reads, handover-prompt 2026-12-15); the stale filter was for 300 ms to 850 ms reads in an
  // earlier deploy, deploy-check-1797189110404, which took a look of every router 3,545 ms to find one ended)
  /** Whether Golem ended a router (interrupted, failed or done, or deleted), by its metadata. */
  const routerEnded = (meta: { readonly status: string } | undefined) => meta === undefined || ["interrupted", "failed", "exited", "idle"].includes(meta.status)
  /** Whether Golem still runs this router, a component's agent by its id (`false` if that cannot be read). */
  const routerRuns = (router: string): Effect.Effect<boolean> => Effect.flatMap(Agents.getSelfMetadata, (self) =>
    Effect.map(Agents.getAgentMetadata({ componentId: self.agentId.componentId, agentId: router } as never), (meta) => !routerEnded(meta as never))).pipe(
    Effect.catchCause(() => Effect.succeed(false))) as unknown as Effect.Effect<boolean>
  type Looked = { readonly ended: ReadonlyArray<string>; readonly alive: ReadonlyArray<string>; readonly last?: string | undefined }
  /** Which of these calls' routers Golem has ended, read in turn from the one after `after` (the last router the
   *  previous look read), up to the first ended; `last`: the last router read. */
  const routersEnded = (routers: Swept["routers"], after?: string): Effect.Effect<Looked> => {
    const start = after === undefined ? 0 : routers.findIndex((r) => r.router === after) + 1
    const order = [...routers.slice(start), ...routers.slice(0, start)]
    return order.length === 0 ? Effect.succeed({ ended: [], alive: [], last: after }) : Effect.flatMap(Agents.getSelfMetadata, (self) => Effect.gen(function* () {
      const alive: Array<string> = []
      for (const { call, router } of order) {
        const meta = yield* Agents.getAgentMetadata({ componentId: self.agentId.componentId, agentId: router } as never)
        if (routerEnded(meta)) return { ended: [call], alive, last: router }
        alive.push(call)
      }
      return { ended: [], alive, last: order[order.length - 1]!.router }
    })).pipe(Effect.catchCause(() => Effect.succeed({ ended: [], alive: [], last: after }))) as unknown as Effect.Effect<Looked>
  }
  /** A watch on a pool inbox's callers, in one invocation: a sweep every `ROUTER_SWEEP` while it watches a call, and
   *  between two, every `ROUTER_LOOK`, a look at the watched calls' routers: one Golem has ended is swept as gone at
   *  once, until a sweep says it watches no call or another watch is the inbox's. Past `until`, with calls still
   *  watched, the other watcher (`partner`) is asked to take over (`TAKEOVER`), every `WATCH_SLICE` until it has. An id
   *  `TAKEOVER` + id takes the watch over in its first sweep.
   *
   *  Its worst case, from Golem's interrupt of a watched call's router to the end wire (the interrupt's trigger): the
   *  look under way reads it, or else the next does, since each reads every router from the one after the last the
   *  one before read (n routers, at most 2n - 1 reads, each a host call, Golem's); one `ROUTER_LOOK` sleep between two
   *  looks; at most two sweeps (one due before the look that finds it, and the one that sweeps it as gone), each an
   *  invocation of the inbox; the takeover's trigger, if one was due. Shem's own part is so `ROUTER_LOOK` and two
   *  sweeps' runs (handover-prompt's bound). A router is in the watch's account by then: Golem interrupts it its
   *  `cleanup_timeout` (2 s) after its caller went, more than `ROUTER_SWEEP` after its first poll. */
  const watchCallers = (slot: string, id: string, until = Infinity, partner?: string): Effect.Effect<void, unknown> => Effect.gen(function* () {
    // (the first sweep judges no call gone for want of polls, only those whose router Golem has ended; after it, a call
    // whose caller's lease lapsed is fenced, whether or not Golem still runs its router: a router polls or touches at
    // least every `POLL_MAX` while it runs its call)
    let r = yield* sweepPool(slot, id, [], [], false)
    const own = id.startsWith(TAKEOVER) ? id.slice(TAKEOVER.length) : id
    let asked: number | undefined, last: string | undefined
    while (r.watching) {
      const next = Date.now() + ROUTER_SWEEP
      let ended: ReadonlyArray<string> = []
      while (ended.length === 0 && Date.now() < next) {
        yield* Effect.sleep(Math.max(0, Math.min(ROUTER_LOOK, next - Date.now())))
        const looked = yield* routersEnded(r.routers, last)
        ended = looked.ended
        last = looked.last
      }
      // (past `until`, the other watcher asked to take over, a trigger to an agent that exists: this one watches on
      // meanwhile, and stops at the first sweep after it has)
      if (partner !== undefined && Date.now() >= until && (asked === undefined || Date.now() - asked >= WATCH_SLICE)) {
        asked = Date.now()
        yield* Effect.scoped(Effect.flatMap(Watcher.client.get({ slot: partner }), (c: any) => c.watch.trigger({ id: `${TAKEOVER}${partner}@${asked}` }))).pipe(
          Effect.catchCause((cause) => Effect.logError(`could not ask ${partner} to take ${slot}'s watch over: ${Cause.pretty(cause)}`)))
      }
      r = yield* sweepPool(slot, own, ended)
    }
  }) as Effect.Effect<void, unknown>
  const watchAttached = (handle: string): Effect.Effect<void> =>
    Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.attachWatch.schedule(Date.now(), { handle }))).pipe(
      Effect.catchCause((cause) => Effect.logError(`could not schedule the watch on ${handle}'s re-attached callers: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  /** Have a reaper watch a pool inbox's callers (`poolWatch`), its first sweep `WATCH_PACE / 2` from now. Scheduled on
   *  a new phantom, which Golem makes only when the time comes: nothing is made on the caller's path (a router's), so
   *  no deploy holds it. */
  const watchPool = (slot: string, id: string, after = WATCH_PACE / 2): Effect.Effect<void> =>
    // (`after` given, if only as undefined: the client refuses an input without an optional field's key, "failed to
    // encode input: SchemaError(Missing key at ["after"])")
    Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.poolWatch.schedule(Date.now() + after, { slot, id, after: undefined }))).pipe(
      Effect.catchCause((cause) => Effect.logError(`could not schedule the watch on ${slot}'s callers: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  /** Have a reaper look at a settler `SETTLE_LOOK` from now (`owner`: the router's agent id, as JSON), its `look`th. */
  const watchLater = (settler: string, owner: string, look: number): Effect.Effect<void> => options.cleanup === undefined ? Effect.void
    : Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.watch.schedule(Date.now() + SETTLE_LOOK, { settler, owner, look }))).pipe(
      Effect.catchCause((cause) => Effect.logError(`could not schedule a look at ${settler}: ${Cause.pretty(cause)}`))) as Effect.Effect<void>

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
    readonly open: (key: string) => Effect.Effect<((from: number, as?: PollAs) => Effect.Effect<Polled, unknown, any>) | null, unknown, any>
    readonly send: (value: unknown) => Effect.Effect<void, unknown, any>
    readonly interrupt: Effect.Effect<void, never, any>
    readonly done: Effect.Effect<void, never, any>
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
    return {
      read: () => r.took(),
      start: (events, key) => {
        const end = (exit: WireExit) => {
          if (ended) return
          ended = true
          let mapped: WireExit = exit
          if (o.schemas) { try { mapped = mapExit(exit, o.schemas, decodeJson) } catch (e) { logged("an end that does not decode")(e); mapped = o.who === undefined ? INTERRUPTED : unavailableExit("actor", o.who, { _tag: "EndUndecodable", detail: String(e) }, true) } }
          events.end(mapped)
        }
        gaveUp = () => { if (reader) run(Fiber.interrupt(reader)); end(INTERRUPTED) }
        reader = run(Effect.gen(function* () {
          const poll = yield* o.open(key ?? Idempotency.fresh())
          opened(poll !== null)
          if (poll === null) return end(INTERRUPTED)
          // polled every 25 ms while elements come, backing off to `POLL_MAX` when none do
          let from = 0, wait = 25
          while (!ended) {
            while (!r.caughtUp()) { yield* r.wait; if (!r.caughtUp()) r.asked((yield* poll(from, { touch: true, read: r.read() })).waits) }
            const got = yield* poll(from, { read: r.read() })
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
      },
      // (sent after what was sent before; its follower stops, and what it held is deleted)
      interrupt: () => {
        sent = sent.then(() => isOpen).then((ok) => ok && !ended ? runPromise(Effect.andThen(Effect.andThen(reader ? Fiber.interrupt(reader) : Effect.void, o.interrupt), o.done)) : undefined).catch(logged("an invocation could not be interrupted"))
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
   * `triggerAt` (ticket 14) is kept as a Golem scheduled invocation of a new worker agent, which runs the call, at its
   * time, through the implementation its caller saw (by its place among those the worker built, `built`: each worker
   * builds the same Layer), with its key; Golem keeps the schedule and the worker until the call has ended, as memory
   * and SQLite keep it in their store. `top`: the worker's built Layer, once built (for the registry).
   */
  const workerProvider = (built: Array<FunctionService>, services: Context.Context<never>, top: { ctx?: Context.Context<never> }): ShemProvider.Provider => {
    const run = Effect.runForkWith(services) as <A, E>(e: Effect.Effect<A, E, any>) => Fiber.Fiber<A, E>
    const runPromise = Effect.runPromiseWith(services) as <A, E>(e: Effect.Effect<A, E, any>) => Promise<A>
    const at = (e: Effect.Effect<unknown, unknown, any>) => Effect.provideContext(e, services) as Effect.Effect<any>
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
    type Taken = { readonly elements: ReadonlyArray<string>; readonly room?: typeof Room.Type; readonly waits?: boolean; readonly more?: boolean; readonly ended: boolean; readonly fenced?: string }
    const awaited = (handle: string, streams: boolean, watch: { readonly actor: string; readonly key: string }, send: (replyTo: Address) => Effect.Effect<void, unknown>) => Effect.gen(function* () {
      const promise = yield* Agents.Promises.create
      // (for tests, traced only: the run's router had `x-shem-test-push-first`, so the inbox is not made here and the
      // first take waits until another agent has made it, the producer's first push or its creator, so the push comes
      // first, router-own-environment's inbox variant; a call to a function, `actor` "", goes to a worker of this
      // component, which makes nothing elsewhere)
      const pushFirst = traced() && pushFirstForTest && watch.actor !== "" && !hosted.has(watch.actor)
      if (watch.actor !== "" && !pushFirst) yield* inboxFirst(handle, watch.actor, undefined, stallFirstForTest)
      yield* send({ kind: "client", id: toJson({ promise, inbox: handle, inboxType: helper.inbox, reads: true, ...(pushFirst ? {} : { made: true }) }) })
      if (pushFirst) yield* madeElsewhere(handle)
      const ended = yield* Deferred.make<string>()
      yield* Effect.forkDetach(Effect.flatMap(Agents.Promises.await(promise), (b) => Deferred.succeed(ended, text(b))))
      // (the end, by the promise, given once the inbox has given every element it counts (`ended`: it holds an end that
      // came before some of them, `Order`, decision 462), and looked at before the inbox is: the end goes to the inbox
      // before the promise is completed, so a take after the promise sees it; a call that does not stream has no
      // elements, so its end is awaited)
      // (or, its caller's lease lapsed while the call ran, the fence's: a take after it says so, `fenced`, and the caller
      // hears interruption, as a router's poll does; nothing completes the promise then, so a caller back from a stall
      // longer than its lease waited for good, LS-6)
      return (from: number, as: PollAs = {}): Effect.Effect<Polled, unknown, any> => streams ? Effect.gen(function* () {
        const done = yield* Deferred.isDone(ended)
        const read = as.read ?? { n: 0, chars: 0 }
        const got = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) =>
          c.take({ from, read: read.n, readChars: read.chars, touch: as.touch === true, ...watch })))) as Taken
        if (got.room !== undefined) yield* wakeProducer(handle, got.room)
        return { elements: got.elements, end: as.touch !== true && got.ended ? (done ? yield* Deferred.await(ended) : got.fenced ?? null) : null, waits: got.waits === true }
      }) : Effect.raceFirst(Effect.map(Deferred.await(ended), (end) => ({ elements: [] as ReadonlyArray<string>, end })),
        Effect.gen(function* () {
          for (;;) {
            const got = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) =>
              c.take({ from: 0, read: 0, readChars: 0, touch: true, ...watch })))) as Taken
            if (got.fenced !== undefined) return { elements: [] as ReadonlyArray<string>, end: got.fenced }
            yield* Effect.sleep(CALLER_RENEW)
          }
        }))
    })
    const p: ShemProvider.Provider = {
      ...refusing("a function running in a Golem worker agent"),
      start: (actor, how) => at(Effect.gen(function* () {
        const d = known.get(actor)
        if (d === undefined) return yield* Effect.die(new Error(`no actor type ${actor} is hosted by this component or listed in host's remote`))
        if ("create" in how) {
          const ctor = (how.definition ?? d).constructorSchema as Schema.Top
          const key = `create:${Idempotency.fresh()}`
          yield* Effect.orDie(sendWire(actor, key, { t: "init", argument: takesNothingOf(ctor) ? undefined : encodeJson(ctor, how.create) }))
          return { actor, key } as ActorId<string>
        }
        const key = respelled(d, how.id.key)
        if (!(yield* exists(actor, key))) return yield* Effect.die(new Error(`no actor ${actor}/${key}`))
        return { actor, key } as ActorId<string>
      })),
      client: (d, id) => ((message: { readonly _tag: string; readonly argument: unknown }) => {
        const m = methodOf(d, message._tag)
        const key = respelled(d, id.key)
        const handle = `wk-${Idempotency.fresh()}`
        const ip = port(run, runPromise, {
          schemas: m.schemas, who: id.actor,
          open: (k) => Effect.suspend(() => {
            const argument = encoded(m.schemas.argument, message.argument)
            return awaited(handle, m.schemas.emits.ast._tag !== "Never", { actor: id.actor, key }, (replyTo) => sendWire(id.actor, key, { t: "invoke", handle, method: message._tag, argument, key: k, replyTo }))
          }),
          send: (value) => sendWire(id.actor, key, { t: "element", handle, value, toCaller: false }),
          interrupt: interrupt(id.actor, key, handle),
          done: Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.close.trigger({}))).pipe(Effect.ignore) as Effect.Effect<void>
        })
        return flows(m) ? channelCall(ip) : effectCall(ip)
      }) as never,
      // a function this component serves, resolved: called in a new worker agent, JSON in and out
      call: (name, argument) => {
        const f = resolved.get(name)
        if (f === undefined) return Effect.die(new Error(`a function running in a Golem worker agent cannot call ${name}: resolve it first (ShemProvider.remote({ functions: [...] }))`)) as never
        const handle = `wf-${Idempotency.fresh()}`
        const ip = port(run, runPromise, {
          open: (k) => awaited(handle, f.schemas.emits.ast._tag !== "Never", { actor: "", key: name }, (replyTo) => sendCall(name, handle, argument, k, replyTo)),
          send: (value) => sendToCall(handle, value),
          interrupt: interrupt("", name, handle),
          done: Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.close.trigger({}))).pipe(Effect.ignore) as Effect.Effect<void>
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
      submit: (d, id, message, key) => at(Effect.suspend(() => {
        const m = methodOf(d, message._tag)
        return Effect.orDie(submitted(id.actor, respelled(d, id.key), message._tag, encoded(m.schemas.argument, message.argument), key ?? Idempotency.fresh()))
      })),
      // a submitted invocation's record (its inbox, kept), read from: its elements, then its end; a handle never submitted,
      // or another method's, is no invocation of this one, and ends interrupted
      attach: (d, method, handle) => {
        const m = methodOf(d, method)
        let record: typeof Kept.Type | undefined
        const look = (from: number) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) =>
          c.attach({ from, router: "", actor: d.name, method }))) as Effect.Effect<{ readonly kept: typeof Kept.Type | null; readonly elements: ReadonlyArray<string>; readonly end: string | null }, unknown>
        const ip = port(run, runPromise, {
          schemas: m.schemas, who: d.name,
          open: () => Effect.gen(function* () {
            const first = yield* look(0)
            if (first.kept === null || first.kept.actor !== d.name || first.kept.method !== method) {
              if (first.kept === null) yield* reap([agentIdText(helper.inbox, handle)])
              return null
            }
            record = first.kept
            return look
          }),
          send: (value) => sendWire(record!.actor, record!.key, { t: "element", handle, value, toCaller: false }),
          interrupt: Effect.suspend(() => interrupt(record!.actor, record!.key, handle)),
          done: Effect.void
        })
        return flows(m) ? channelCall(ip) : effectCall(ip)
      },
      // fire and forget: an invocation answered to no one, now or at its time (a Golem scheduled invocation)
      trigger: (d, id, message, when, key) => at(Effect.suspend(() => {
        const m = methodOf(d, message._tag)
        return Effect.orDie(sendWire(id.actor, respelled(d, id.key), { t: "invoke", handle: `wt-${Idempotency.fresh()}`, method: message._tag, argument: encoded(m.schemas.argument, message.argument), key: key ?? Idempotency.fresh(), replyTo: { kind: "void" } }, when?.getTime()))
      })),
      implemented: (f) => { built.push(f) },
      triggerFunction: (f, argument, at, key) => Effect.scoped(Effect.gen(function* () {
        const handle = `ft-${Idempotency.fresh()}`
        const worker = yield* ShemFunction.client.get({ handle })
        const index = built.indexOf(f)
        yield* worker.run.schedule(Math.max(Math.ceil(at.getTime()), 0), {
          wire: toJson({ t: "call", handle, name: f.definition.name, argument, key, replyTo: { kind: "void" }, implementation: index })
        })
      })).pipe(Effect.orDie) as Effect.Effect<void>
    }
    return p
  }

  /** A function call, run in its own agent; the answer is triggered back. */
  const ShemFunction: any = defineAgent({
    name: helper.fn,
    description: "Runs one Shem function call",
    mode: "durable",
    id: { handle: Schema.String },
    methods: { run: method({ input: Deliver, success: Schema.Void }) }
  }).implement({
    init: () => Effect.void,
    methods: () => ({
      run: ({ wire }: { wire: string }) => Effect.gen(function* () {
        // (`implementation`: a call a function's `triggerAt` kept, the place of the implementation its caller saw among
        // those its worker built)
        // (`triggered`: a call the router kept for a `Trigger-At` or `Prefer: respond-async` request, run by the
        // implementation this component serves, ticket 21)
        const call = fromJson(wire) as Extract<Wire, { t: "call" }> & { readonly implementation?: number; readonly triggered?: boolean }
        const triggered = call.implementation !== undefined || call.triggered === true
        // (a router's call, whose run the router fences if Golem does not answer it, `fence`: begun only if its inbox
        // says the router has not fenced it, asked before anything of the run, its Layer included; one fenced, or whose
        // inbox does not answer, runs nothing, answers nothing (its caller heard 503), and is deleted)
        const fenceAt = call.replyTo.kind === "client" ? (() => { try { const c = fromJson(call.replyTo.id) as { readonly fence?: unknown; readonly inbox?: unknown }; return c.fence === true && typeof c.inbox === "string" ? c.inbox : undefined } catch { return undefined } })() : undefined
        if (fenceAt !== undefined) {
          const begun = yield* Effect.exit(started("function", call.name, Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: fenceAt }), (c: any) => c.fence({ as: "begin" })))))
          if (begun._tag === "Failure" || (begun.value as { readonly refused: boolean }).refused) {
            yield* Effect.logWarning(`a call of ${call.name} was not run: ${begun._tag === "Failure" ? "its inbox did not answer" : "its router gave up on it before it began"}`)
            return yield* reap([agentIdText(helper.fn, call.handle), agentIdText(helper.input, call.handle), agentIdText(helper.inbox, fenceAt)])
          }
        }
        // each call is its own durable worker agent, so its Layer is built per call, over the worker's provider (which
        // keeps a `triggerAt` its implementation makes, and learns each implementation built)
        const built: Array<FunctionService> = []
        const top: { ctx?: Context.Context<never> } = {}
        const services = yield* Effect.context<never>()
        // (a Layer that fails, a definition it resolves not offered here, say, runs nothing: the call is answered, ended
        // interrupted, the failure logged)
        const builtLayer = yield* Effect.exit(Layer.build(Layer.provide(functions, Layer.succeed(ShemProvider.ShemProvider, workerProvider(built, services, top)))))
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
        // (elements go out in batches, one trigger for a run of them, `pushAll` or `pushCallAll`, in order: one trigger per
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
        // (and `x-shem-test-push-first`, for this run's calls, `madeElsewhere`; `x-shem-test-stall-first`, `started`)
        pushFirstForTest = traced() && call.replyTo.kind === "client" && (() => { try { return (fromJson(call.replyTo.id) as { readonly pushFirst?: unknown }).pushFirst === true } catch { return false } })()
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
        // (awaited: the inbox answers what its caller has read if that already makes room, and calls no agent)
        const toCallerInbox = (o: { readonly wake: string; readonly count: number; readonly size: number }) => Effect.scoped(Effect.flatMap(inboxClient(caller!.inboxType, caller!.inbox, caller!.made), (c: any) =>
          c.waitRoom({ call: typeof caller!.call === "string" ? caller!.call : undefined, wake: o.wake, n: sent.n, chars: sent.chars, count: o.count, size: o.size, now: true }))) as Effect.Effect<string, unknown>
        const answer = (w: Wire): Effect.Effect<void> => caller?.reads !== true || w.t !== "element" ? answered(w) : Effect.gen(function* () {
          const size = toJson(w.value).length
          while (!hasRoom(sent.n - read.n, sent.chars - read.chars, 1, size)) {
            yield* drain   // (its caller given all it was sent before it waits)
            const promise = yield* Agents.Promises.create
            const now = JSON.parse(yield* toCallerInbox({ wake: JSON.stringify({ promise: toJson(promise) }), count: 1, size })) as { readonly n: number; readonly chars: number } | null
            if (now === null) waited = true
            const got = now ?? JSON.parse(text(yield* Agents.Promises.await(promise))) as { readonly n: number; readonly chars: number }
            read = { n: Math.max(read.n, got.n), chars: Math.max(read.chars, got.chars) }
          }
          yield* answered(w)
          sent = { n: sent.n + 1, chars: sent.chars + size }
        }).pipe(Effect.orDie) as Effect.Effect<void>
        const run = executeCall(f, call, answer, (m) => { Effect.runSync(Effect.logError(m)) }, input)
        const policy = f?.definition.meta?.golem?.retry
        // under the definition's Golem retry policy, if any (the dispatcher provides Golem's RetryClient)
        const running = yield* Effect.forkChild(policy ? Effect.orDie(Retry.withPolicy(policy, run)) : run)
        // meanwhile: the call's input agent, for elements its caller sends and for interruption
        // (polled every 50 ms while things arrive, backing off to a second when nothing
        // does: each poll is a durable host call, recorded in the worker's oplog)
        let fencedCaller = false
        const poll = Effect.gen(function* () {
          let from = 0
          let wait = 50
          while (true) {
            yield* Effect.sleep(wait)
            const sent = (yield* Effect.scoped(Effect.flatMap(ShemFunctionInput.client.get({ handle: call.handle }), (c: any) => c.read({ from })))) as { elements: ReadonlyArray<string>; cancelled: boolean; fenced?: boolean }
            for (const e of sent.elements) input.offer(fromJson(e))
            from += sent.elements.length
            if (sent.cancelled) { fencedCaller = sent.fenced === true; return yield* Fiber.interrupt(running) }
            wait = sent.elements.length > 0 ? 50 : Math.min(1000, wait * 2)
          }
        })
        const poller = yield* Effect.forkChild(poll)
        const exit = yield* Fiber.await(running)
        yield* Fiber.interrupt(poller)
        yield* drain
        // (interrupted while it waited for room: its caller's inbox no longer waits on it)
        if (waited && Exit.isFailure(exit) && Exit.hasInterrupts(exit)) yield* Effect.ignore(toCallerInbox({ wake: "", count: 0, size: 0 }))
        // (interrupted for a caller whose lease lapsed, which may resume: it is answered the interrupted end, as an actor
        // answers an interrupted invocation's; a caller that ended the call itself is done with it)
        if (fencedCaller && Exit.isFailure(exit) && Exit.hasInterrupts(exit)) yield* Effect.ignore(flush([{ to: call.replyTo, wire: { t: "end", handle: call.handle, exit: INTERRUPTED, toCaller: true } }]))
        // a failure to answer the caller (not the implementation's: those are answered) traps,
        // so Golem retries the worker
        if (Exit.isFailure(exit) && !Exit.hasInterrupts(exit)) return yield* Effect.failCause((exit as Exit.Failure<unknown, unknown>).cause)
        // answered: this worker and its input agent are deleted once this invocation has returned
        yield* reap([agentIdText(helper.fn, call.handle), agentIdText(helper.input, call.handle)])
      }).pipe(Effect.scoped, Effect.orDie)
    })
  } as never)

  /** What a running function call is sent (elements) and whether it was
   *  interrupted: a call's worker is busy, so this agent holds them for it. */
  const ShemFunctionInput: any = defineAgent({
    name: helper.input,
    description: "What a running Shem function call receives, and its interruption",
    mode: "durable",
    id: { handle: Schema.String },
    methods: {
      push: method({ input: { value: Schema.String }, success: Schema.Void }),
      // (`fenced`: its caller taken as gone by its lease, which may resume and is answered the interrupted end)
      cancel: method({ input: { fenced: Schema.Boolean }, success: Schema.Void }),
      read: method({ input: { from: Schema.Number }, success: Schema.Struct({ elements: Schema.Array(Schema.String), cancelled: Schema.Boolean, fenced: Schema.Boolean }) })
    }
  }).implement({
    init: () => Ref.make<{ readonly elements: ReadonlyArray<string>; readonly cancelled: boolean; readonly fenced?: boolean }>({ elements: [], cancelled: false }),
    methods: (st: Ref.Ref<{ readonly elements: ReadonlyArray<string>; readonly cancelled: boolean; readonly fenced?: boolean }>) => ({
      push: ({ value }: { value: string }) => Ref.update(st, (x) => ({ ...x, elements: [...x.elements, value] })),
      cancel: ({ fenced }: { fenced: boolean }) => Ref.update(st, (x) => ({ ...x, cancelled: true, ...(fenced === true ? { fenced } : {}) })),
      read: ({ from }: { from: number }) => Effect.map(Ref.get(st), (x) => ({ elements: x.elements.slice(from), cancelled: x.cancelled, fenced: x.fenced === true }))
    })
  } as never)

  /** An external call's elements, in order, readable while the call runs (`read({ from })`) and collected by the
   *  waiter at the end; for a router's call, or a caller's in a function's worker, the watch on its caller too: it
   *  polls (`poll`, `take`) while it waits, each poll renewing its lease, and a caller gone has its invocation
   *  interrupted, as `Http.handler` interrupts an aborted request's: at once if Golem has ended its router (a
   *  disconnected request ends the router's invocation without running a finalizer), else once its lease has lapsed
   *  (`WATCH_PACE`), when the call is fenced and kept `END_KEPT` (`fence`). Once its caller has the end (`close`), or is
   *  gone and its invocation interrupted (or its fenced call's time is up), it has itself deleted. */
  const ShemInbox: any = inboxOf(helper.inbox).implement({
    init: ({ handle }: { handle: string }) => Ref.make<InboxState>({ handle, elements: [], lastPoll: 0, watch: null, armed: false, interrupted: false, closed: false, checks: 0 }),
    methods: (st: Ref.Ref<InboxState>) => {
      // (the watch's next look, scheduled: only the first poll and `check` schedule one, so at most one is pending, and
      // the agent is deleted only from a check, with none pending: a check pending on a deleted agent would remake it)
      const look = (at: number) => Effect.scoped(Effect.gen(function* () {
        yield* Ref.update(st, (x) => ({ ...x, lookDue: Math.ceil(at) }))
        const me = yield* ShemInbox.client.get({ handle: (yield* Ref.get(st)).handle })
        yield* me.check.schedule(Math.ceil(at), {})
      }))
      // A pool inbox's invocations only read and update its state: none calls another agent or schedules one (an
      // invocation that did waited with every poll of its slot queued behind it, as Golem held that call during a
      // deploy). What is over is dropped as it is seen; the watch on the callers is a reaper's (`poolWatch`), which
      // `sweep` answers.
      const dropCall = (call: string) => Ref.update(st, (x) => ({ ...x, calls: Object.fromEntries(Object.entries(x.calls ?? {}).filter(([k]) => k !== call)) }))
      // (calls no router polled within `CALL_KEPT` of their coming, closed ones, and fenced ones whose time is up: dropped)
      const pruned = (calls: Readonly<Record<string, CallState>> | undefined, now: number) =>
        Object.fromEntries(Object.entries(calls ?? {}).filter(([, c]) => !c.closed && !(c.watch === null && (c.collectAt ?? Infinity) <= now) && !((c.keptUntil ?? Infinity) <= now)))
      // (an element or end for a call: one no router has polled yet is dropped `CALL_KEPT` later unless one does)
      const arrived = (call: string, f: (c: CallState) => CallState) => Ref.update(st, (x) => {
        const now = Date.now()
        const c = x.calls?.[call] ?? noCall
        // (a fenced call that was running holds nothing more for its caller: it hears interruption)
        if (c.keptUntil !== undefined && c.interrupted) return { ...x, calls: pruned(x.calls, now) }
        return { ...x, calls: { ...pruned(x.calls, now), [call]: { ...f(c), ...(c.watch === null && c.collectAt === undefined ? { collectAt: now + CALL_KEPT } : {}) } } }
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
      let madeBy: string | null | undefined
      const ownMade = (): Effect.Effect<void> => !traced() ? Effect.void : Effect.flatMap(
        madeBy !== undefined ? Effect.succeed(madeBy) : Effect.map(Effect.orDie(Agents.getSelfMetadata), (m: any) => {
          const vars = Object.keys(Object.fromEntries(m.env ?? [])).sort()
          return madeBy = vars.length === 0 || vars.includes(trace) ? null : `inbox made by an agent that may not read ${trace}, which gave it ${vars.join(", ")}`
        }),
        (by) => by === null ? Effect.void : Effect.die(new Error(by))) as Effect.Effect<void>
      return {
        push: ({ value, i }: { value: string; i: number }) => Ref.update(st, (x) => ({ ...placed(x, [value], [i]), ...(traced() ? { came: { polls: 0, ...x.came, pushes: [...x.came?.pushes ?? [], Date.now()] } } : {}) })),
        // (`opened`: its reader has read it, so a run's begin is not refused for want of a reader, `fence`)
        read: ({ from }: { from: number }) => Effect.andThen(ownMade(), Effect.map(Ref.updateAndGet(st, (x) => x.opened === true ? x : { ...x, opened: true }), (x) => x.elements.slice(Math.max(0, from - (x.base ?? 0))))),
        // (a router's poll: what it has been given, `from`, dropped, and what it has read heard; a touch takes nothing;
        // either may end a producer's wait, `room`)
        poll: ({ from, actor, key, router, touch, read, readChars }: { from: number; actor: string; key: string; router: string; touch?: boolean; read?: number; readChars?: number }) => Effect.gen(function* () {
          yield* ownMade()
          const now = Date.now()
          const was = yield* Ref.get(st), x0 = lapsed(was, now)
          // (fenced by this poll, `lapsed`: a check asked for at once, to interrupt its invocation; once only)
          const fencedNow = x0 !== was && x0.interruptDue === true
          const [reply, x] = answered(x0, from, touch === true, read, readChars)
          yield* Ref.set(st, { ...x, lastPoll: now, watch: { actor, key, router }, armed: true, ...(traced() && touch !== true ? { came: { pushes: [], ...x.came, polls: (x.came?.polls ?? 0) + 1 } } : {}) })
          if (!x0.armed || fencedNow) yield* look(fencedNow ? now : now + WATCH_PACE / 2)
          return { ...reply, ...(traced() ? { came: { ...x.came, polled: now } } : {}) }
        }).pipe(Effect.orDie),
        // (a function's worker's poll, as a router's: its caller is in the worker, and its end comes by its promise;
        // `actor`, `key`: watched, as a router's call is, each take renewing the lease)
        take: ({ from, read, readChars, touch, actor, key }: { from: number; read: number; readChars: number; touch?: boolean; actor?: string; key?: string }) => Effect.gen(function* () {
          yield* ownMade()
          const now = Date.now()
          const watched = actor !== undefined && key !== undefined
          const was = yield* Ref.get(st), x0 = watched ? lapsed(was, now) : was
          const fencedNow = x0 !== was && x0.interruptDue === true
          const [{ end, ...reply }, x] = answered(x0, from, touch === true, read, readChars)
          yield* Ref.set(st, watched ? { ...x, lastPoll: now, watch: x.watch ?? { actor, key, router: "" }, armed: true } : x)
          if (watched && (!x0.armed || fencedNow)) yield* look(fencedNow ? now : now + WATCH_PACE / 2)
          // (whether a poll would have answered the end: the take's caller has every element its end counts, `Order`)
          // (`fenced`: the call was fenced as running, its caller's lease lapsed, `fence`: the end its caller hears, the
          // interrupted one, which no promise brings, LS-6)
          return { ...reply, ended: end !== null, ...(x.keptUntil !== undefined && x.interrupted && typeof x.end === "string" ? { fenced: x.end } : {}) }
        }).pipe(Effect.orDie),
        // (a call no longer held, its caller having the end, is waited on by no one)
        // (`now`, from a producer that awaits this call, a function's worker: a caller that has already read enough has
        // room now, so what it has read is answered and nothing waits; else `null`, the wait kept for the caller's next
        // poll, which wakes the producer, as it does an actor, which triggers this)
        waitRoom: (w: { call?: string; now?: boolean } & Waiting) => Ref.modify(st, (x): readonly [string, InboxState] => {
          const c: Holding | undefined = w.call !== undefined ? x.calls?.[w.call] : x
          if (c === undefined) return ["null", x]
          const n = c.read ?? 0, chars = c.readChars ?? 0
          if (w.now === true && w.wake !== "" && hasRoom(w.n - n, w.chars - chars, w.count, w.size)) return [JSON.stringify({ n, chars }), x]
          return ["null", w.call !== undefined ? { ...x, calls: { ...x.calls, [w.call]: withWaiting(x.calls![w.call]!, w) } } : withWaiting(x, w)]
        }),
        // (a function call's run, which its router fences: begun or refused, whichever comes first, the inbox's order
        // deciding; a refused run's inbox is kept, never deleted, so that a start Golem makes later still finds it)
        fence: ({ as }: { as: "begin" | "refuse" | "look" }) => Ref.modify(st, (x) => {
          const run = as === "look" ? x.run : x.run ?? (as === "begin" && x.opened === true ? "begun" : "refused")
          return [{ refused: run === "refused", begun: run === "begun" }, as === "look" ? x : { ...x, run }] as const
        }),
        // (deleted by its next look, `check`; one never watched, which has none pending, at once)
        close: () => Effect.gen(function* () {
          const x = yield* Ref.updateAndGet(st, (y) => ({ ...y, closed: true }))
          if (!x.armed) yield* reap([agentIdText(helper.inbox, x.handle)])
        }).pipe(Effect.orDie),
        held: ({ call }: { call: string }) => Effect.map(Ref.get(st), (x) => {
          const c: Holding & { readonly lastPoll?: number; readonly interrupted?: boolean; readonly end?: string | null } | undefined = call === "" ? x : x.calls?.[call]
          return JSON.stringify(c === undefined ? null : { read: c.read ?? 0, readChars: c.readChars ?? 0, lastPoll: c.lastPoll ?? 0, waits: c.waiting !== undefined,
            ...(c.keptUntil !== undefined ? { keptUntil: c.keptUntil, polledBefore: c.polledBefore ?? 0, interrupted: c.interrupted === true, ended: c.end !== undefined && c.end !== null } : {}) })
        }),
        // a pool inbox's: each call's state by its handle, kept as a single call's inbox keeps it, and dropped where
        // that inbox is deleted (no agent is deleted: the pool stays)
        // (each placed by its index, an end held for it following the last, `Order`)
        pushCall: ({ call, value, i }: { call: string; value: string; i: number }) => arrived(call, (c) => ({ ...placed(c, [value], [i]), ...(traced() ? { came: { polls: 0, ...c.came, pushes: [...c.came?.pushes ?? [], Date.now()] } } : {}) })),
        pushAll: ({ values, at }: { values: ReadonlyArray<string>; at: ReadonlyArray<number> }) => Ref.update(st, (x) => ({ ...placed(x, values, at), ...(traced() ? { came: { polls: 0, ...x.came, pushes: [...x.came?.pushes ?? [], ...values.map(() => Date.now())] } } : {}) })),
        pushCallAll: ({ call, values, at }: { call: string; values: ReadonlyArray<string>; at: ReadonlyArray<number> }) => arrived(call, (c) => ({ ...placed(c, values, at), ...(traced() ? { came: { polls: 0, ...c.came, pushes: [...c.came?.pushes ?? [], ...values.map(() => Date.now())] } } : {}) })),
        // (an end: its producer no longer waits, and answers nothing more; held until every element it counts is in)
        finishCall: ({ call, value }: { call: string; value: string }) => arrived(call, (c) => c.end !== undefined || c.heldEnd !== undefined ? c : finished(c, value)),
        // (`arm` when no watch is under way, `watchDue` past, whichever call polls: the router starts one, its id this
        // call's handle, and until `watchDue` no other poll is asked to; a watch that stopped without its last sweep,
        // its reaper lost, is so started again by the next poll)
        // (as `poll`: what the router has been given, `from`, dropped, and what it has read heard; a touch takes nothing)
        pollCall: ({ call, from, actor, key, router, sending, touch, read, readChars }: { call: string; from: number; actor: string; key: string; router: string; sending?: boolean; touch?: boolean; read?: number; readChars?: number }) => Effect.gen(function* () {
          const now = Date.now()
          const x = yield* Ref.get(st)
          const [reply, before] = answered(x.calls?.[call] ?? noCall, from, touch === true, read, readChars)
          const arm = (x.watchDue ?? 0) <= now
          yield* Ref.set(st, { ...x, ...(arm ? { watchDue: now + WATCH_DUE, watchId: call } : {}), calls: { ...pruned(x.calls, now), [call]: { ...before, lastPoll: now, watch: { actor, key, router }, armed: true, sending: sending === true, ...(traced() && touch !== true ? { came: { pushes: [], ...before.came, polls: (before.came?.polls ?? 0) + 1 } } : {}) } } })
          return { ...reply, ...(arm ? { arm: true } : {}), ...(traced() ? { came: { ...before.came, polled: now } } : {}) }
        }).pipe(Effect.orDie),
        // (its caller has the end: nothing more to keep)
        closeCall: ({ call }: { call: string }) => dropCall(call),
        // (an earlier pool's scheduled look, `pool-1`: what is over is dropped, nothing else done)
        checkCall: () => Ref.update(st, (x) => ({ ...x, calls: pruned(x.calls, Date.now()) })),
        // the watch, run by a reaper every `ROUTER_SWEEP` while a call is watched (`poolWatch`): a call whose router Golem
        // has ended is gone, and its invocation is interrupted, as an aborted request's is; a sweep later (what it pushed
        // meanwhile in), or once a gone caller's call has ended, it is dropped and its router's agent deleted (a router
        // gone without its finalizer, as a single call's inbox has it deleted). A call whose caller's lease has lapsed
        // (no poll for `CALLER_LEASE`) is fenced (`fence`): interrupted if it runs, and kept `END_KEPT` (its router, which
        // may only have stalled, deletes its own agent when its request ends). Judged
        // as of `at`, when the reaper asked for it, not when it runs: Golem runs an agent's invocations in the order they
        // came, so a caller still there has a poll queued before it (it polls at least every `POLL_MAX`), and one whose
        // poll waited behind it while Golem held this inbox, as it may for seconds (README, Pool), is not taken for gone
        // (a watch whose id is not the current one, `watchId`, sweeps and is told to stop, one watch per inbox, unless the
        // current one has lapsed, when it becomes the current one; `backstop`: ask for a scheduled watch, `BACKSTOP` on)
        // (`gone`: calls whose router Golem has ended, its caller gone, as the watcher read from Golem: taken for gone at
        // once; `routers`: each call still watched, with its router, for the watcher to look at)
        // (an id `RELEASE` + id: an earlier revision's watch's last sweep, after which no watch is under way; `TAKEOVER` +
        // id: a watch that takes over from the one under way, which its next sweep tells to stop)
        sweep: ({ at, id: asked, gone: ended, alive, judge }: { at: number; id: string; gone?: ReadonlyArray<string>; alive?: ReadonlyArray<string>; judge?: boolean }) => Ref.modify(st, (x) => {
          const release = asked.startsWith(RELEASE), takeover = asked.startsWith(TAKEOVER)
          const id = release ? asked.slice(RELEASE.length) : takeover ? asked.slice(TAKEOVER.length) : asked
          const now = Date.now(), asOf = Math.min(at, now), endedNow = new Set(ended ?? []), aliveNow = new Set(alive ?? [])
          // (`why`, traced only: what judged the call gone, carried on its end wire, handover-prompt)
          const interrupt: Array<{ actor: string; key: string; call: string; fenced: boolean; why?: string }> = []
          const why = (what: string, c: CallState) => traced() ? { why: `${what}: sweep ${asked} at ${at}, now ${now}, last poll ${c.lastPoll}, gone [${(ended ?? []).join(" ")}]` } : {}
          const reapThem: Array<string> = []
          const calls: Record<string, CallState> = {}
          void aliveNow
          for (const [call, c] of Object.entries(pruned(x.calls, now))) {
            if (c.watch === null || c.keptUntil !== undefined) { calls[call] = c; continue }
            const told = endedNow.has(call)
            const lapsed = judge !== false && c.sending !== true && asOf - c.lastPoll >= CALLER_LEASE
            if (c.interrupted || (told && c.end !== undefined)) { if (c.watch.router !== "") reapThem.push(c.watch.router); continue }
            if (told) { interrupt.push({ actor: c.watch.actor, key: c.watch.key, call, fenced: false, ...why("told", c) }); calls[call] = { ...c, interrupted: true }; continue }
            if (lapsed) {
              if (c.end === undefined) interrupt.push({ actor: c.watch.actor, key: c.watch.key, call, fenced: true, ...why("lapsed", c) })
              calls[call] = fence(c, call, now)
              continue
            }
            calls[call] = c
          }
          // (a watch's last sweep, `RELEASE`, lets it go: the next poll starts another; `handover`: calls were still
          // watched, so an earlier revision's watcher has a phantom carry on if no poll comes)
          const watched = Object.values(calls).some((c) => c.watch !== null && c.keptUntil === undefined)
          const watching = !release && watched
          const routers = Object.entries(calls).flatMap(([call, c]) => c.watch !== null && !c.interrupted && c.keptUntil === undefined && c.watch.router !== "" ? [{ call, router: c.watch.router, lastPoll: c.lastPoll }] : [])
          const backstop = watching && (x.backstopDue ?? 0) <= now
          const next = { ...x, calls, ...(backstop ? { backstopDue: now + BACKSTOP } : {}) }
          if (!takeover && x.watchId !== undefined && x.watchId !== id && (x.watchDue ?? 0) > now) return [{ interrupt, reap: reapThem, watching: false as boolean, backstop, routers: [] as Array<{ call: string; router: string; lastPoll: number }>, handover: false as boolean }, next] as const
          const { watchDue: _, watchId: __, ...rest } = next
          return [{ interrupt, reap: reapThem, watching, backstop, routers, handover: release && watched }, { ...rest, ...(watching ? { watchDue: now + WATCH_DUE, watchId: id } : {}) }] as const
        }),
        calls: () => Effect.map(Ref.get(st), (x) => Object.keys(x.calls ?? {})),
        // (for tests, traced only: holds this inbox's queue `millis`; a reaper's `hold` asks for it)
        hold: ({ millis }: { millis: number }) => !traced() ? Effect.void : Effect.sleep(millis),
        // (a submitted invocation's record, made before its invocation is sent; its end, from its keeper, once it is in)
        keep: ({ actor, key, method: m }: { actor: string; key: string; method: string }) => Ref.update(st, (x) => x.kept ? x : { ...x, kept: { actor, key, method: m } }),
        finish: ({ value }: { value: string }) => Ref.update(st, (x) => x.end || x.heldEnd !== undefined ? x : finished(x, value)),
        // (each look of a re-attached caller says it is still there: one gone, `check` interrupts its invocation, as a
        // caller re-attached by receipt that goes away interrupts it on memory)
        // (only a caller of the record's actor type and method is watched: another's is no caller of this invocation)
        attach: ({ from, router, actor, method: m }: { from: number; router: string; actor: string; method: string }) => Effect.gen(function* () {
          const now = Date.now()
          const watched = (x: InboxState) => x.kept && x.kept.actor === actor && x.kept.method === m && router !== ""
          const before = yield* Ref.getAndUpdate(st, (x) => watched(x) ? { ...x, watchers: { ...x.watchers, [router]: now }, armed: true } : x)
          if (watched(before) && !before.armed) yield* look(now + WATCH_PACE / 2)
          return { kept: before.kept ?? null, elements: before.elements.slice(from), end: before.end ?? null }
        }).pipe(Effect.orDie),
        leave: ({ router }: { router: string }) => Ref.update(st, (x) => ({ ...x, watchers: Object.fromEntries(Object.entries(x.watchers ?? {}).filter(([r]) => r !== router)) })),
        watchers: () => Effect.map(Ref.get(st), (x) => Object.keys(x.watchers ?? {})),
        // (as `check` does for callers that stopped looking, at once: their invocation is interrupted by the watcher)
        release: ({ routers }: { routers: ReadonlyArray<string> }) => Ref.modify(st, (x) => {
          const were = Object.keys(x.watchers ?? {}).filter((r) => routers.includes(r))
          const watchers = Object.fromEntries(Object.entries(x.watchers ?? {}).filter(([r]) => !routers.includes(r)))
          return [were.length > 0 && x.kept ? { actor: x.kept.actor, key: x.kept.key } : null, { ...x, watchers, armed: Object.keys(watchers).length > 0 }] as const
        }),
        // (judged as of when it was due, as `sweep` is as of when it was asked for)
        check: () => Effect.gen(function* () {
          const x = yield* Ref.updateAndGet(st, (y) => ({ ...y, checks: y.checks + 1 }))
          const now = Date.now(), asOf = Math.min(now, x.lookDue ?? now)
          if (x.kept) {
            // a submitted invocation's record is kept (never deleted); its re-attached callers that stopped looking are
            // gone: their invocation is interrupted, and their routers' agents deleted
            // (at once once Golem has ended its router; else once its lease has lapsed, no look for `CALLER_LEASE`)
            const gone: Array<string> = []
            for (const [r, t] of Object.entries(x.watchers ?? {})) if (asOf - t >= CALLER_LEASE || (asOf - t >= ROUTER_STALE && !(yield* routerRuns(r)))) gone.push(r)
            const left = Object.keys(x.watchers ?? {}).filter((r) => !gone.includes(r))
            yield* Ref.update(st, (y) => ({ ...y, watchers: Object.fromEntries(Object.entries(y.watchers ?? {}).filter(([r]) => !gone.includes(r))), armed: left.length > 0 }))
            if (gone.length > 0) {
              yield* interrupt(x.kept.actor, x.kept.key, x.handle, false, "check: kept")
              yield* reap(gone)
            }
            if (left.length > 0) yield* look(now + WATCH_PACE / 2)
            return
          }
          // over (its caller has the end, or is gone and its invocation was interrupted a look ago, so what it pushed
          // meanwhile is in; or a check that found no call, on an agent remade by one): deleted, no look scheduled
          // (a router gone without its finalizer is deleted with it)
          if (x.watch === null || x.closed) return yield* reap([agentIdText(helper.inbox, x.handle)])
          // (fenced by a poll after its lease lapsed, `lapsed`: its invocation interrupted now)
          if (x.interruptDue === true && x.watch !== null) {
            yield* Ref.update(st, (y) => { const { interruptDue: _, ...rest } = y; return rest })
            yield* interrupt(x.watch.actor, x.watch.key, x.handle, true, "check: lapsed")
          }
          // fenced: kept for a caller that was only stalled until its time is up, then deleted
          if (x.keptUntil !== undefined) return yield* (now >= x.keptUntil ? reap([agentIdText(helper.inbox, x.handle)]) : look(Math.min(x.keptUntil, now + KEPT_LOOK)))
          // gone at once once Golem has ended its router (its caller gone); a caller in a worker has no router
          const told = x.watch.router !== "" && !x.interrupted && asOf - x.lastPoll >= ROUTER_STALE && !(yield* routerRuns(x.watch.router))
          // (a call that ended with its caller gone: nothing to interrupt)
          if (x.interrupted || (told && x.end)) return yield* reap([agentIdText(helper.inbox, x.handle), ...(x.watch.router === "" ? [] : [x.watch.router])])
          if (told) {
            // the caller went away: its invocation is interrupted, as an aborted request's is
            yield* Ref.update(st, (y) => ({ ...y, interrupted: true }))
            yield* interrupt(x.watch.actor, x.watch.key, x.handle, false, "check: told")
          } else if (asOf - x.lastPoll >= CALLER_LEASE) {
            // its lease lapsed: fenced, interrupted if it runs, and kept `END_KEPT`
            const f = fence(x, x.handle, now)
            yield* Ref.set(st, f)
            if (x.end === undefined || x.end === null) yield* interrupt(x.watch.actor, x.watch.key, x.handle, true, "check: lapsed")
            return yield* look(Math.min(f.keptUntil!, now + KEPT_LOOK))
          }
          yield* look(now + WATCH_PACE / 2)
        }).pipe(Effect.orDie)
      }
    },
    snapshot: Snapshot.ref<InboxState>()
  } as never)
  /** Send a wire to an actor, from outside it (a trigger of its agent's `deliver`; with `at`, one scheduled then). */
  // (sent now: by this component's sender for the agent, awaited, `started` by `by`, `deliverText`)
  const sendWire = (actor: string, key: string, wire: Wire, at?: number, by?: number): Effect.Effect<void, unknown> => Effect.scoped(Effect.gen(function* () {
    yield* ensureMade(actor, key, true, by)
    const text = wireTo(actor, key, toJson(wire))
    if (at !== undefined) {
      const target = yield* agentOf(actor).client.get({ key: agentKey(actor, key) })
      return yield* target.deliver.schedule(Math.max(Math.ceil(at), 0), { wire: text })
    }
    const sent = yield* Effect.exit(deliverText(actor, key, text, by))
    if (sent._tag === "Success") return
    // (failed, or given up on with its sender holding it: the call's interrupt, after it, `interruptAfter`; for an
    // invocation never sent, an end the actor ignores)
    if (wire.t === "invoke" || (wire.t === "element" && !wire.toCaller)) yield* interruptAfter(actor, key, wire.handle)
    return yield* Effect.failCause(sent.cause)
  })) as Effect.Effect<void, unknown>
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
   *  awaited, `started` by `by`. A trigger's host call holds its sender until Golem has dispatched it, and Golem's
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
  /**
   * A timed trigger made through the router (ticket 71: `POST /<actor>/<key>/<method>` or `POST /fn/<name>` with
   * `Trigger-At`, `timedRoute`), kept by an agent of its own, named by the timer's id (`freshTimerId`, unguessable):
   * `arm` keeps the call (its wire) and its target, and a Golem scheduled invocation of its `fire` at the time forwards
   * the call then, unless its `cancel` came first: an actor method's wire scheduled to the actor's agent's `deliver`
   * now (as `sendWire` schedules one), a function's run scheduled to its new worker now (as the router's triggered call
   * was). Golem runs one agent's invocations one at a time, so `cancel` and `fire` are exclusive: exactly one of them
   * finds the timer pending. Its state is durable (Golem's oplog, and a snapshot after each invocation, so an update to
   * a later revision restores it), so a cancel answered `true` holds after any restart, and a `fire` delivered twice
   * forwards once. The agent is kept after it fires or is cancelled (helpers' deletion waits for ticket 32's
   * `deleteHelpers` switch, decision 503); an id never armed answers not pending.
   */
  const timerType = `${prefix}Timer`
  for (const name of known.keys()) if (kebabName(agentName(name)) === kebabName(timerType))
    throw new Error(`host: the actor type ${name} has the Golem agent name of Shem's helper agent ${timerType} (Golem compares agent names in kebab-case, ${kebabName(timerType)})`)
  const TimerStateSchema = Schema.Struct({ target: Schema.optional(Schema.String), call: Schema.optional(Schema.String), at: Schema.optional(Schema.Number), done: Schema.optional(Schema.Literals(["fired", "cancelled"])) })
  type TimerState = typeof TimerStateSchema.Type
  /** A timer's target as its agent keeps and compares it: one spelling for one target (the key canonical). */
  const timerTargetText = (t: TimerTarget): string => "fn" in t ? JSON.stringify({ fn: t.fn }) : JSON.stringify({ actor: t.actor, key: t.key, method: t.method })
  /** A fired timer's call forwarded, scheduled now (a request to Golem's scheduler, not a dispatch that could hold the
   *  timer's agent): an actor method's invoke to its actor's agent, a function's run to its new worker. */
  const forwardTimed = (target: string, call: string): Effect.Effect<void, unknown> => Effect.suspend(() => {
    const t = JSON.parse(target) as { readonly actor: string; readonly key: string } | { readonly fn: string }
    if ("actor" in t) return sendWire(t.actor, t.key, fromJson(call) as Wire, Date.now())
    const handle = (JSON.parse(call) as { readonly handle: string }).handle
    return Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle }), (worker: any) => worker.run.schedule(Date.now(), { wire: call }))) as Effect.Effect<void, unknown>
  })
  const ShemTimer: any = defineAgent({
    name: timerType,
    description: "A Shem timed trigger made through the router: forwards its call at its time, unless cancelled first",
    mode: "durable",
    id: { timer: Schema.String },
    snapshotting: Snapshot.define({ schema: TimerStateSchema, policy: Snapshot.policy.everyN(1) }),
    methods: {
      arm: method({ input: { target: Schema.String, call: Schema.String, at: Schema.Number }, success: Schema.Void, description: "Keep the call (its wire) and its target, both JSON; its fire is scheduled at `at` (once: an armed timer keeps its first)" }),
      fire: method({ input: {}, success: Schema.Void, description: "Forward the call now, unless it was cancelled (scheduled at its time)" }),
      cancel: method({ input: { target: Schema.String }, success: Schema.Struct({ cancelled: Schema.Boolean, armed: Schema.Boolean }), description: "Drop the call if it is pending and its target is this one; `armed`: whether this timer was ever made" }),
      look: method({ input: {}, success: Schema.String, description: "This timer as it stands, as JSON (its target, call, time and whether it fired or was cancelled), for a listing of calls (ticket 67): reads only" })
    }
  }).implement({
    init: () => Ref.make<TimerState>({}),
    methods: (st: Ref.Ref<TimerState>) => ({
      arm: ({ target, call, at }: { target: string; call: string; at: number }) => Ref.update(st, (x) => x.target !== undefined ? x : { target, call, at }),
      fire: () => Effect.gen(function* () {
        const x = yield* Ref.get(st)
        if (x.target !== undefined && x.call !== undefined && x.done === undefined) {
          yield* Ref.set(st, { ...x, done: "fired" })
          yield* forwardTimed(x.target, x.call)
        }
        // (kept, not deleted: helpers' deletion waits for ticket 32's deleteHelpers switch, decision 503)
      }).pipe(Effect.orDie),
      cancel: ({ target }: { target: string }) => Effect.gen(function* () {
        const x = yield* Ref.get(st)
        if (x.target === undefined) return { cancelled: false, armed: false }
        if (x.done !== undefined || x.target !== target) return { cancelled: false, armed: true }
        yield* Ref.set(st, { ...x, done: "cancelled" })
        return { cancelled: true, armed: true }
      }),
      look: () => Effect.map(Ref.get(st), (x) => JSON.stringify(x))
    }),
    snapshot: Snapshot.ref<TimerState>()
  } as never)
  const deliverText = (actor: string, key: string, text: string, by?: number): Effect.Effect<void, unknown> => Effect.suspend(() => {
    const agent = agentKey(actor, key)
    const send: Effect.Effect<void, unknown> = traced() && text.includes("x-shem-test-stall-deliver") ? Effect.never
      : Effect.flatMap(Effect.scoped(Effect.flatMap(Sender.client.get({ slot: senderSlot(`${actor}/${agent}`) }), (c: any) => c.deliver({ actor, key: agent, wire: text }))) as Effect.Effect<string, unknown>,
        (failed) => failed === "" ? Effect.void : Effect.fail(new Error(failed)))
    return Effect.catch(started("actor", actor, send, by),
      (e) => Effect.fail(e instanceof NotStarted ? new NotStarted({ kind: e.kind, name: e.name, sent: true }) : e))
  })
  /** A poll's `room` (`Waiting`): the producer that waited for room for what the caller of call `handle` holds, woken: an
   *  actor by a `~room` wire to its agent, a function's worker by completing the promise it awaits, each told what the
   *  caller has read. By the poller: an inbox calls no other agent. */
  const wakeProducer = (handle: string, room: typeof Room.Type): Effect.Effect<void> => Effect.suspend((): Effect.Effect<void, unknown> => {
    const w = JSON.parse(room.wake) as { readonly actor?: unknown; readonly key?: unknown; readonly promise?: unknown }
    if (typeof w.promise === "string") return Effect.asVoid(Agents.Promises.complete(fromJson(w.promise) as never, bytes(JSON.stringify({ n: room.n, chars: room.chars })))) as Effect.Effect<void, unknown>
    if (typeof w.actor !== "string" || typeof w.key !== "string") return Effect.void
    const actor = w.actor, key = w.key
    return deliverText(actor, key, wireTo(actor, key, JSON.stringify({ t: "~room", handle, n: room.n, chars: room.chars, p: PROTOCOL })))
  }).pipe(Effect.catchCause((cause) => Effect.logError(`could not wake what waits for room for ${handle}'s caller: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  /** Interrupt an invocation an outside caller made (its caller went away): an actor's (`actor`, `key`), or, for
   *  `actor` "" (no actor's name), a function call's (`key` its name), through the call's input agent. */
  // (`fenced`: its caller's lease lapsed; a function's worker then answers it the interrupted end, for a caller that
  // comes back, as an actor answers every interrupted invocation)
  // (`why`, traced only: carried on the end wire, so that the actor's oplog says who ended the call and why)
  const interrupt = (actor: string, key: string, handle: string, fenced = false, why?: string): Effect.Effect<void> => (actor === ""
    ? Effect.scoped(Effect.flatMap(ShemFunctionInput.client.get({ handle }), (c: any) => c.cancel.trigger({ fenced })))
    : sendWire(actor, key, { t: "end", handle, toCaller: false, ...(traced() && why !== undefined ? { why } : {}) } as Wire)).pipe(
    Effect.catchCause((cause) => Effect.logError(`could not interrupt ${actor === "" ? `the call of ${key}` : `${actor}/${key}`}'s ${handle}: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
  /**
   * Moving an actor's agent made by an earlier revision to its component's current one (Golem keeps an agent on the
   * revision it was made with until it is updated). An agent of a revision from before ticket 26 completes a router
   * request's promise, and hangs for good in that host call once the request's caller has gone (Golem never returns
   * `complete_promise` on a promise whose ephemeral owner has ended); one from before ticket 20 leaves a receipt
   * interrupted by its attach without an end. So the router asks a `ShemMover` to move the agent before addressing
   * it, and refuses the request if it is not moved (503, carrying `Unavailable`, `NotMoved`, the call not run). A
   * request is never sent to an agent left on a revision earlier than both its component's current deployment's and
   * this router's own (a router that is not of the current deployment moves nothing, `moved`); where the current
   * deployment cannot be read, never to one earlier than this router's own: the read is tried again while the request's
   * time allows, then the request is refused. This is the backstop of decision 409 (a deploy step moves every agent;
   * ticket 13).
   *
   * One mover per agent (its id the agent's hash), a durable agent: Golem runs its invocations one at a time, so
   * concurrent requests to one agent wait for one move, and the next finds the agent moved; and a router that ends
   * mid-move (its caller gone) leaves the move to finish, not an agent interrupted.
   *
   * Every request is answered within Golem's 60 s, however many come at once. A router has `MOVE_BUDGET` from when its
   * request began for all of it: reading another component's revision (bounded REST calls, until the deadline:
   * `revisionOf`) and the move (an awaited call raced against a timeout,
   * `Effect.timeout`, traps a Golem router: observed, 502; so the bound is the mover's). A move ends by its request's
   * deadline: each REST call is bounded by `REST_TIMEOUT` and by the time left, its steps end `RESUME_RESERVE` before
   * the deadline, and resuming an agent it interrupted is its last call, made by the deadline. A request that asked
   * while an earlier move was under way learns that move's outcome when its turn comes (the agent moved, or why it was
   * not) instead of making the move again, so each waits at most for the move under way when it asked; one that asks
   * after a failed move ended makes a move of its own. An update already pending for the agent is not asked for again.
   *
   * A mover is deleted only by itself, in its own invocation (`retire`, scheduled `REAP_DELAY` after each move, so run
   * between moves and never during one), and only if no move came since, none is queued and it has no resume left to
   * make. A request that reaches it in that last instant, queued behind `retire`, is lost with it, or Golem refuses it
   * while the deletion goes on: its router asks a new mover again, a second apart, at most three more times, while at
   * least 5 s of its time is left. No move is ever cut off by a mover's deletion. A `retire` that Golem's REST API
   * refuses is tried again, `MOVER_TRIES` times in all, then logged (and the mover stays).
   *
   * - An agent not running is updated by snapshot (`manual`: the earlier revision saves its state, this one loads it).
   *   An automatic update of such an agent made under the earlier cards was refused its snapshot (`permission-denied`,
   *   observed on Golem 1.6.1, not re-tried on 1.6.4; likely, not confirmed in Golem's source, because that card has no self-view, which
   *   restoring with `Snapshot.ref` needs), and then replayed the whole history, which this revision does not replay
   *   alike.
   * - A running (or interrupted) agent is interrupted, and the end of its oplog read, page by page back from its last
   *   entry (`OPLOG_PAGE` entries a page, at most `OPLOG_PAGES` pages), until the last entry of its history: one not in
   *   a region a revert dropped or a jump skipped (the regions of the `Revert` and `Jump` entries read: each comes after
   *   its region, so any region that reaches into the entries read has its entry among them) and not a control entry (an interruption, a resume, a pending invocation or update, a log, an error). It is stuck when
   *   that entry is the `Start` of a `complete_promise`: a host call that never returned, closed by neither an `End`
   *   nor a `Cancelled`. Such an agent is reverted to just before that start, which drops it and the control entries
   *   after it, nothing else (an invocation queued to it stays queued, checked by `old-agent-queued-invocation-kept`);
   *   interrupted again (a revert resumes it), updated automatically and resumed. Interrupted and resumed so, the
   *   update loads the agent's last snapshot (observed, and checked by `old-agent-hung-recovers`: Golem records the
   *   update as snapshot-assisted; why this automatic update loads it and an idle agent's does not is not
   *   established) and replays the stuck invocation's history after it on this revision, which must make the same
   *   host calls as the earlier one up to that `complete_promise` (`deliver`'s clock reads), and then goes on on this
   *   revision, which sends its end to the inbox. A running agent that is not stuck is resumed and updated by
   *   snapshot once its invocation ends.
   * - The revert is checked, then made: just before it, the agent's last oplog index (its metadata) must be the one
   *   read, or the entries since only invocations queued to it. Golem's revert takes the index to keep
   *   (`RevertToOplogIndex`) or a count of invocations (`RevertLastInvocations`), never an index it expects to be the
   *   last (golem:api's `revert-agent-target`; its REST API takes the same), so the check and the revert cannot be one
   *   step. What could come between them: nothing from Shem (only an agent's mover interrupts, resumes, reverts or
   *   updates it, one move at a time), and nothing from the agent, which is interrupted and appends no history; only
   *   an invocation queued to it (kept by the revert, as above), or an operator acting on it through Golem. The move
   *   then reads the `Revert` entry it made: if its dropped region reached past the entries checked over anything but
   *   queued invocations, the move fails, saying so, and the agent is left for its operator.
   * - An agent a move interrupted is resumed before the move ends, as its last REST call; if that call fails, the
   *   mover tries again by a scheduled invocation of its own (`resume`, `MOVER_TRIES` times, 2 s, 4 s, ... apart), which
   *   resumes the agent if it is still interrupted, and logs if it could not. The next move of the agent resumes it too.
   * - Without `cleanup` (no REST API), an agent not running is updated by snapshot through Golem's host API (asked for
   *   once by its mover); a running one is not moved.
   */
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
  /** Entries that are not history: they do not make an agent's last host call any other than it was. */
  const controlEntries = new Set(["Interrupted", "Resumed", "Suspend", "Restart", "PendingAgentInvocation", "CancelPendingInvocation",
    "PendingUpdate", "FailedUpdate", "Log", "Error", "GrowMemory", "RecoverySucceeded", "NoOp", "Revert", "Jump"])
  /** Entries an agent's oplog may gain while it is interrupted without anyone acting on it: invocations queued to it. */
  const queuedEntries = new Set(["PendingAgentInvocation", "CancelPendingInvocation"])
  type OplogEntry = { readonly oplogIndex: number; readonly entry: Record<string, any> }
  type Region = { readonly start: number; readonly end: number }
  const isRegion = (r: any): r is Region => typeof r?.start === "number" && typeof r?.end === "number"
  /** The regions of an agent's oplog that are not its history, as the entries given say: dropped by a revert, skipped
   *  by a jump. */
  const regionsOf = (entries: ReadonlyArray<OplogEntry>): ReadonlyArray<Region> =>
    entries.flatMap(({ entry }) => entry.type === "Revert" ? [entry.droppedRegion] : entry.type === "Jump" ? [entry.jump] : []).filter(isRegion)
  /** The last entry of an agent's history among these entries (see `Mover`), if any. */
  const lastHistory = (entries: ReadonlyArray<OplogEntry>, regions: ReadonlyArray<Region>): OplogEntry | undefined =>
    [...entries].reverse().find(({ oplogIndex, entry }) => !regions.some((r) => oplogIndex >= r.start && oplogIndex <= r.end) && !controlEntries.has(entry.type))
  /** The index of the `Start` of a `complete_promise` an agent is stuck in (see `Mover`), if any: `entries` the end of its
   *  oplog, back to at least the last entry of its history. */
  const stuckAt = (entries: ReadonlyArray<OplogEntry>, regions: ReadonlyArray<Region>): number | undefined => {
    const last = lastHistory(entries, regions)
    if (last === undefined || last.entry.type !== "Start" || last.entry.functionName !== "golem::api::complete_promise") return undefined
    // (a revert or a jump after it would be dropped with it, which would undo what it dropped or skipped)
    if (entries.some(({ oplogIndex, entry }) => oplogIndex > last.oplogIndex && (entry.type === "Revert" || entry.type === "Jump"))) return undefined
    return last.oplogIndex
  }
  /** What a router asks a mover: move the agent `name` of `component` to revision `target`, asked at `asked`, to be
   *  answered by `until`. */
  type MoveAsk = { readonly component: string; readonly name: string; readonly target: number; readonly asked: number; readonly until: number }
  /** A mover's state: how many moves it was asked for, its last move's outcome (`null`: moved), and the target of the
   *  update by snapshot it asked Golem's host API for (without `cleanup`), and how many resumes it has still to make. */
  type MoverState = { readonly moves: number; readonly last?: { readonly target: number; readonly ended: number; readonly why: string | null }; readonly updating?: number; readonly resuming?: number }
  const Mover: any = defineAgent({
    name: helper.mover,
    description: "Moves a Shem actor's agent made by an earlier revision to the current one, one move at a time",
    mode: "durable",
    id: { agent: Schema.String },
    methods: {
      move: method({
        input: { ask: Schema.String },
        success: Schema.String,
        description: "Move the agent as asked (JSON: component, name, target revision, when asked, deadline); `null` once moved, else why not, as JSON"
      }),
      retire: method({ input: { moves: Schema.Number, attempt: Schema.Number }, success: Schema.Void, description: "Delete this mover if it made no move since that many and none is queued" }),
      resume: method({ input: { component: Schema.String, name: Schema.String, attempt: Schema.Number }, success: Schema.Void, description: "Resume an agent a move left interrupted, if it still is" })
    }
  }).implement({
    init: ({ agent }: { agent: string }) => Effect.map(Ref.make<MoverState>({ moves: 0 }), (st) => ({ agent, st })),
    methods: ({ agent: self, st }: { agent: string; st: Ref.Ref<MoverState> }) => {
      /** Schedule this mover's `retire` (it runs between moves: Golem runs a durable agent's invocations one at a time). */
      const retireLater = (moves: number, attempt: number) => options.cleanup === undefined ? Effect.void
        : Effect.scoped(Effect.flatMap(Mover.client.get({ agent: self }), (me: any) => me.retire.schedule(Date.now() + REAP_DELAY * (attempt + 1), { moves, attempt }))).pipe(
          Effect.catchCause((cause) => Effect.logError(`could not schedule the deletion of ${helper.mover} ${self}: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
      /** Schedule a resume of an agent a move left interrupted (counted until made, so the mover is not deleted first). */
      const resumeLater = (component: string, name: string, attempt: number) => Effect.scoped(Effect.flatMap(Mover.client.get({ agent: self }),
        (me: any) => me.resume.schedule(Date.now() + REAP_DELAY * (attempt + 1), { component, name, attempt }))).pipe(
          Effect.andThen(Ref.update(st, (x) => ({ ...x, resuming: (x.resuming ?? 0) + 1 }))),
          Effect.catchCause((cause) => Effect.logError(`could not schedule a resume of ${name}, left interrupted: ${Cause.pretty(cause)}`))) as Effect.Effect<void>
      /** One move, by `a.until`: `null` once moved, else why not. */
      const moving = (a: MoveAsk, meta: { readonly status: string; readonly componentRevision: bigint }, s: MoverState) => Effect.gen(function* () {
        const api = options.cleanup?.()
        const agentId = { componentId: { uuid: uuidOf(a.component) }, agentId: a.name }
        const target = a.target
        // (its steps end `RESUME_RESERVE` before the deadline: a resume, if it interrupted the agent, is made by then)
        const stepsUntil = a.until - RESUME_RESERVE
        const left = () => stepsUntil - Date.now()
        const busy = `it is still in a call, and its update by snapshot is asked for only once it is idle`
        const outOfTime = `its update to revision ${target} did not end within the ${MOVE_BUDGET / 1000} s its request waits`
        yield* Effect.logWarning(`${a.name} runs revision ${meta.componentRevision}: moving it to ${target}`)
        if (api === undefined) {
          // (asked for once it is idle, and once by this mover, so none is left pending behind a call that does not end)
          for (let now: typeof meta | undefined = meta; s.updating !== target;) {
            if (now?.status === "idle") {
              yield* Agents.updateAgent({ agentId: agentId as never, targetRevision: BigInt(target), mode: "snapshot-based" })
              yield* Ref.update(st, (x) => ({ ...x, updating: target }))
              break
            }
            if (now?.status !== "running" && now?.status !== "suspended" && now?.status !== "interrupted" && now?.status !== "retrying")
              return `it is ${now?.status ?? "gone"}, and without cleanup (Golem's REST API) it is not moved`
            if (left() < 1000) return `${busy} (without cleanup, Golem's REST API, it is not interrupted)`
            yield* Effect.sleep("500 millis")
            now = yield* Agents.getAgentMetadata(agentId as never)
          }
          while (left() > 500) {
            yield* Effect.sleep("500 millis")
            const now = yield* Agents.getAgentMetadata(agentId as never)
            if (now !== undefined && now.componentRevision >= BigInt(target)) return null
          }
          return outOfTime
        }
        const path = `${a.component}/workers/${encodeURIComponent(a.name)}`
        const step = function* (what: string, sub: string, body?: unknown) {
          const r = yield* golemRest(api, `${path}${sub}`, { body, until: stepsUntil })
          if (r.status !== 200) throw new Error(`${what}: ${r.status === 0 ? r.text : `${r.status} ${r.text.slice(0, 300)}`}`)
          return r.json
        }
        /** Resumes it; one Golem has already set running is resumed (Golem refuses to resume a running agent, and the
         *  update asked for just before can start it first: an automatic update of an interrupted agent re-instantiates
         *  it, seen on the main server, 2026-12-12, between `update_worker` and `resume_worker`). */
        const resumeIt = function* () {
          const r = yield* golemRest(api, `${path}/resume`, { body: {}, until: stepsUntil })
          if (r.status === 200) return
          const x = yield* step("reading the agent", "")
          if (x?.status === "Running") return
          throw new Error(`resuming it: ${r.status === 0 ? r.text : `${r.status} ${r.text.slice(0, 300)}`} (now ${x?.status})`)
        }
        const forTarget = (w: any) => ((w?.updates ?? []) as ReadonlyArray<{ readonly type?: string; readonly targetRevision?: number; readonly details?: string }>)
          .filter((u) => u.targetRevision === target)
        /** Whether an automatic update to the target is pending (Golem lists those; an update by snapshot is an
         *  invocation, never asked for but of an idle agent). */
        const automaticPending = (w: any) => forTarget(w).some((u) => u.type === "PendingUpdate")
        const failedWith = (w: any) => `it has failed: ${String(w?.lastError ?? "").split("\n")[0]!.slice(0, 200)}`
        /** Entries `from`..`to` of its oplog (and any after `to`, appended meanwhile, on its last page), bounded. */
        const entriesFrom = function* (from: number, to: number) {
          const all: Array<OplogEntry> = []
          for (let page = 0; from <= to; page++) {
            if (page >= OPLOG_PAGES) throw new Error(`reading its oplog: more than ${OPLOG_PAGES * OPLOG_PAGE} entries since the ones checked`)
            const entries = ((yield* step("reading its oplog", `/oplog?count=${OPLOG_PAGE}&from=${from}`))?.entries ?? []) as ReadonlyArray<OplogEntry>
            all.push(...entries)
            if (entries.length === 0) break
            from = Math.max(...entries.map((e) => e.oplogIndex)) + 1
          }
          return all
        }
        /** The end of its oplog, back from `last` to the last entry of its history (or its first entry), bounded. Any
         *  region a revert dropped or a jump skipped that reaches into it has its `Revert` or `Jump` in it (the entry
         *  comes after its region). */
        const oplogEnd = function* (last: number) {
          const entries: Array<OplogEntry> = []
          for (let to = last, page = 0; to >= 1; to -= OPLOG_PAGE, page++) {
            if (page >= OPLOG_PAGES) throw new Error(`reading its oplog: no entry of its history in its last ${OPLOG_PAGES * OPLOG_PAGE}`)
            const from = Math.max(1, to - OPLOG_PAGE + 1)
            const got = ((yield* step("reading its oplog", `/oplog?count=${to - from + 1}&from=${from}`))?.entries ?? []) as ReadonlyArray<OplogEntry>
            entries.unshift(...got.filter((e) => e.oplogIndex >= from && e.oplogIndex <= to))
            if (lastHistory(entries, regionsOf(entries)) !== undefined) break
          }
          return entries
        }
        let interrupted = false
        try {
          const w = yield* step("reading the agent", "")
          const before = forTarget(w).filter((u) => u.type === "FailedUpdate").length
          if (meta.status === "exited") return "it has exited"
          if (meta.status !== "idle") {
            // (running, retrying, suspended or interrupted: interrupted while its oplog is read; a failed one stays as it is)
            if (meta.status !== "interrupted" && meta.status !== "failed") yield* step("interrupting it", "/interrupt", {})
            interrupted = meta.status !== "failed"
            const read = yield* step("reading the agent", "")
            const last = Number(read?.lastOplogIndex)
            if (!Number.isInteger(last) || last < 1) throw new Error(`reading the agent: no last oplog index (${JSON.stringify(read?.lastOplogIndex)})`)
            const entries = yield* oplogEnd(last)
            const stuck = stuckAt(entries, regionsOf(entries))
            if (stuck !== undefined) {
              // (checked just before the revert: nothing appended since it was read but invocations queued to it)
              const now = yield* step("reading the agent", "")
              const checked = Number(now?.lastOplogIndex)
              const since = checked > last ? yield* entriesFrom(last + 1, checked) : []
              const grown = since.filter((e) => !queuedEntries.has(e.entry.type))
              if (grown.length > 0) return `its oplog grew while it was being moved (${grown.map((e) => e.entry.type).join(", ")})`
              yield* step("reverting it to before its stuck complete_promise", "/revert", { type: "RevertToOplogIndex", lastOplogIndex: stuck - 1 })
              interrupted = true
              // (what the revert dropped: only the entries checked and invocations queued since)
              const reverted = yield* step("reading the agent", "")
              const after = yield* entriesFrom(checked + 1, Number(reverted?.lastOplogIndex))
              const revert = after.find((e) => e.entry.type === "Revert" && isRegion(e.entry.droppedRegion) && e.entry.droppedRegion.start === stuck)
              if (revert === undefined) return `its revert to before oplog index ${stuck} is not in its oplog`
              const unchecked = after.filter((e) => e.oplogIndex <= revert.entry.droppedRegion.end && !queuedEntries.has(e.entry.type))
              if (unchecked.length > 0) {
                const which = unchecked.map((e) => `${e.oplogIndex} ${e.entry.type}`).join(", ")
                yield* Effect.logError(`${a.name}: its revert dropped oplog entries appended after they were checked (${which})`)
                return `its revert dropped oplog entries appended after they were checked (${which}): it is left for its operator`
              }
              yield* golemRest(api, `${path}/interrupt`, { body: {}, until: stepsUntil })   // (a revert resumes it; one that is not running is fine)
              if (!automaticPending(reverted)) yield* step("asking for its automatic update", "/update", { mode: "automatic", targetRevision: target })
              yield* resumeIt()
              interrupted = false
            } else {
              if (meta.status === "failed") return failedWith(read)
              if (interrupted) yield* resumeIt()
              interrupted = false
              // (its update by snapshot asked for only once it is idle: never left pending behind a call that does not end)
              for (;;) {
                if (left() < 1000) return busy
                yield* Effect.sleep("500 millis")
                const x = yield* step("reading the agent", "")
                if (x?.status === "Idle") break
                if (x?.status === "Failed" || x?.status === "Exited") return failedWith(x)
              }
              if (!automaticPending(w)) yield* step("asking for its update by snapshot", "/update", { mode: "manual", targetRevision: target })
            }
          } else if (!automaticPending(w)) yield* step("asking for its update by snapshot", "/update", { mode: "manual", targetRevision: target })
          while (left() > 500) {
            const x = yield* step("reading the agent", "")
            const now = forTarget(x)
            if (now.some((u) => u.type === "SuccessfulUpdate")) return null
            const failed = now.filter((u) => u.type === "FailedUpdate")
            if (failed.length > before) return `its update to revision ${target} failed: ${(failed[failed.length - 1]!.details ?? "").split("\n")[0]}`
            if (x?.status === "Failed" || x?.status === "Exited") return failedWith(x)
            yield* Effect.sleep("500 millis")
          }
          return outOfTime
        } finally {
          // (resumed by any end, even out of time, by the deadline; if that fails, again later, by this mover)
          if (interrupted) {
            const r = yield* golemRest(api, `${path}/resume`, { body: {}, until: a.until })
            if (r.status !== 200) {
              yield* Effect.logWarning(`${a.name}: resuming it after its move failed (${r.status === 0 ? r.text : `${r.status} ${r.text.slice(0, 200)}`}): trying again`)
              yield* resumeLater(a.component, a.name, 0)
            }
          }
        }
      })
      return {
        move: ({ ask }: { ask: string }) => Effect.gen(function* () {
          const a = JSON.parse(ask) as MoveAsk
          const s = yield* Ref.updateAndGet(st, (x) => ({ ...x, moves: x.moves + 1 }))
          const meta = yield* Agents.getAgentMetadata({ componentId: { uuid: uuidOf(a.component) }, agentId: a.name } as never)
          let why: string | null
          if (meta === undefined || meta.componentRevision >= BigInt(a.target)) why = null
          // (asked while the last move was under way, which failed: its outcome, not the same move again)
          else if (s.last !== undefined && s.last.why !== null && s.last.target === a.target && a.asked < s.last.ended) why = s.last.why
          else if (Date.now() >= a.until - RESUME_RESERVE - 1000) why = `its request waited the ${MOVE_BUDGET / 1000} s it may for earlier moves`
          else {
            why = yield* moving(a, meta, s).pipe(Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause).split("\n")[0]!)))
            yield* Ref.update(st, (x) => ({ ...x, last: { target: a.target, ended: Date.now(), why } }))
          }
          yield* retireLater(s.moves, 0)
          return JSON.stringify(why)
        }).pipe(Effect.catchCause((cause) => Effect.succeed(JSON.stringify(Cause.pretty(cause).split("\n")[0]!)))),
        retire: ({ moves, attempt }: { moves: number; attempt: number }) => Effect.gen(function* () {
          const s = yield* Ref.get(st)
          // (a move came since: it scheduled its own; a mover made anew by this scheduled call, none, is deleted too)
          if (s.moves !== moves && s.moves !== 0) return
          // (a resume still to make: the last one schedules a retire)
          if ((s.resuming ?? 0) > 0) return
          const api = options.cleanup?.()
          const component = process.env.GOLEM_COMPONENT_ID, me = process.env.GOLEM_AGENT_ID
          if (api === undefined || component === undefined || me === undefined) return
          const path = `${component}/workers/${encodeURIComponent(me)}`
          const read = yield* golemRest(api, path)
          if (read.status === 200 && read.json?.pendingInvocationCount === 0) {
            // (this invocation ends with it; none queued, and none other runs while it does)
            const gone = yield* golemRest(api, path, { method: "DELETE" })
            if (gone.status === 200 || gone.status === 404) return
          } else if (read.status === 200) return   // (moves queued: the last schedules its own)
          if (attempt + 1 < MOVER_TRIES) yield* retireLater(moves, attempt + 1)
          else yield* Effect.logError(`could not delete ${helper.mover} ${self}: Golem's REST API refused it ${MOVER_TRIES} times`)
        }).pipe(Effect.orDie),
        resume: ({ component, name, attempt }: { component: string; name: string; attempt: number }) => Effect.gen(function* () {
          const api = options.cleanup?.()
          const path = `${component}/workers/${encodeURIComponent(name)}`
          // (only if still interrupted: a later move may have resumed it, or it may be gone)
          const read = api === undefined ? { status: 0, json: undefined as any, text: "no cleanup" } : yield* golemRest(api, path)
          const resumed = read.status === 404 || (read.status === 200 && read.json?.status !== "Interrupted")
            || (api !== undefined && read.status === 200 && (yield* golemRest(api, `${path}/resume`, { body: {} })).status === 200)
          const s = yield* Ref.updateAndGet(st, (x) => ({ ...x, resuming: Math.max(0, (x.resuming ?? 0) - 1) }))
          if (!resumed) {
            if (attempt + 1 < MOVER_TRIES) return yield* resumeLater(component, name, attempt + 1)
            yield* Effect.logError(`could not resume ${name}, left interrupted by its move: Golem's REST API refused it ${MOVER_TRIES} times`)
          }
          // (none left to make: this mover may be deleted, as after a move)
          if ((s.resuming ?? 0) === 0) yield* retireLater(s.moves, 0)
        }).pipe(Effect.orDie)
      }
    }
  } as never)
  /**
   * The current revision of another component (what a new agent of it runs: its revision in the environment's current
   * deployment), or why it could not be read, by `until`. Through Golem's REST API (`cleanup`): the environment's
   * current deployment (the environment from this agent's metadata), and the component's revision in it, two calls each
   * bounded by `REST_TIMEOUT` and by `until`; no agent is made, and if those calls fail it is not read (the request is refused,
   * 503): a new agent of that component, which would run it, could be deleted only through that same REST API.
   * Without `cleanup` (where no helper agent is ever deleted: the router's own ephemeral agent and each call's inbox
   * stay too), Golem's host API gives no component's revision, so `revision` is triggered on a new phantom of that
   * component's reaper, and the revision that agent was made on is read from its metadata, looked at every 250 ms until
   * `until` (a triggered call is not awaited: an awaited call cannot be bounded in a router); that agent stays, as every
   * helper does without `cleanup`.
   */
  const revisionOf = (componentId: { readonly uuid: { readonly highBits: bigint; readonly lowBits: bigint } }, until: number): Effect.Effect<bigint | string> =>
    Effect.map(deployed(componentId, until), (d) => typeof d === "string" ? d : d.target)
  /**
   * `revisionOf`, and, through the REST API, the revision of this router's own component in that same deployment
   * (`own`: `undefined` without `cleanup`, where it is not read).
   */
  const deployed = (componentId: { readonly uuid: { readonly highBits: bigint; readonly lowBits: bigint } }, until: number): Effect.Effect<{ readonly target: bigint; readonly own: bigint | undefined } | string> => Effect.gen(function* () {
    const component = uuidText(componentId.uuid)
    const api = options.cleanup?.()
    if (api === undefined) {
      // (that component's reaper: the ephemeral agent type it implements with both `reap` and `revision`, a Shem helper)
      const types = yield* Reflection.getAllAgentTypes
      const reaper = types.find((t) => t.mode === "ephemeral" && uuidText(t.implementedBy.uuid) === component
        && t.methods.some((m) => m.name === "reap") && t.methods.some((m) => m.name === "revision"))
      if (reaper === undefined || reaper.mode !== "ephemeral") return "Golem's REST API is not given (cleanup), and the component has no Shem reaper that tells its revision"
      const sent = yield* Effect.exit(Effect.scoped(Effect.flatMap(Effect.flatMap(reaper.client.newPhantom({}), (c) => c.method("revision")), (m) => m.trigger({}))))
      if (Exit.isFailure(sent)) return `its reaper could not be asked: ${Cause.pretty(sent.cause).split("\n")[0]}`
      const probe = { componentId, agentId: sent.value.agentId }
      while (Date.now() < until) {
        const meta = yield* Agents.getAgentMetadata(probe as never)
        if (meta !== undefined) return { target: meta.componentRevision, own: undefined }
        yield* Effect.sleep("250 millis")
      }
      return `its reaper ${sent.value.agentId} was not made by the request's deadline`
    }
    const said = (r: { readonly status: number; readonly text: string }) => r.status === 0 ? r.text : `${r.status} ${r.text.slice(0, 200)}`
    // (two calls: the environment, this agent's own, from its metadata, and its current deployment's components, each
    // found by its id: every component of an application is in its environment)
    const env = uuidText((yield* Agents.getSelfMetadata).environmentId.uuid)
    const e = yield* golemRest(api, `/envs/${env}`, { until })
    const d = e.json?.currentDeployment?.deploymentRevision
    const listed = typeof d === "number" ? yield* golemRest(api, `/envs/${env}/deployments/${d}/components`, { until }) : undefined
    const values = (listed?.json?.values ?? []) as ReadonlyArray<{ readonly id?: unknown; readonly revision?: unknown }>
    const revision = values.find((x) => x.id === component)?.revision
    const own = values.find((x) => x.id === process.env.GOLEM_COMPONENT_ID)?.revision
    if (typeof revision === "number") return { target: BigInt(revision), own: typeof own === "number" ? BigInt(own) : undefined }
    return `Golem's REST API did not say (${listed !== undefined ? `its deployment's components: ${said(listed)}` : `its environment: ${said(e)}`})`
  }).pipe(Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause).split("\n")[0]!))) as Effect.Effect<{ readonly target: bigint; readonly own: bigint | undefined } | string>
  /**
   * Why the agent of an actor cannot be addressed, or `undefined` if it can: moved to its component's current revision
   * if an earlier one made it (by its `ShemMover`), by `until` (its request's start and `MOVE_BUDGET`). The current
   * revision is this agent's own for an actor type this component hosts; for another component's, that component's
   * current one (`revisionOf`), and an agent of a component whose revision cannot be read is refused (503), never sent
   * the request.
   */
  const current = (actor: string, key: string, until: number, mark: Mark = noMark, seen: { pooled?: boolean } = {}): Effect.Effect<string | undefined> => Effect.gen(function* () {
    const at: { rev?: bigint; componentId?: ComponentIdOf } = {}
    const why = yield* moved(actor, key, until, mark, seen, at)
    // (an actor's agent left on a revision that is not this router's nor known to be past it, as when this router runs a
    // revision its environment's current deployment does not (made just before a switch): whether that revision's code
    // answers a pool inbox, read from its component revision's metadata through the REST API, one call bounded by `until`:
    // it does if its inbox type has `pushCall`. Without `cleanup`, or if it cannot be read, the call gets an inbox of its
    // own, as for earlier code)
    if (why === undefined && seen.pooled !== true && at.rev !== undefined && at.componentId !== undefined) {
      const api = options.cleanup?.()
      if (api !== undefined) {
        const r = yield* golemRest(api, `/components/${uuidText(at.componentId.uuid)}/revisions/${at.rev}`, { until })
        const streams = (r.json?.metadata?.agentMethodStreams ?? {}) as Record<string, Record<string, unknown>>
        seen.pooled = Object.values(streams).some((methods) => methods !== null && typeof methods === "object" && "pushCall" in methods && "pollCall" in methods)
        mark(`pool: revision ${at.rev} ${seen.pooled ? "answers" : "does not answer"} a pool inbox (${r.status})`)
      }
    }
    return why
  })
  type ComponentIdOf = { readonly uuid: { readonly highBits: bigint; readonly lowBits: bigint } }
  /** `current`'s move: why the actor's agent cannot be addressed, or `undefined`; `at` the revision it is left on. */
  const moved = (actor: string, key: string, until: number, mark: Mark, seen: { pooled?: boolean }, at: { rev?: bigint; componentId?: ComponentIdOf }): Effect.Effect<string | undefined> => Effect.gen(function* () {
    const self = yield* Agents.getSelfMetadata
    let componentId = self.agentId.componentId
    let target = self.componentRevision
    if (!hosted.has(actor)) {
      const registered = yield* Reflection.getAgentType(agentName(actor))
      if (registered === undefined) return undefined
      componentId = registered.implementedBy
    }
    const name = agentIdText(agentName(actor), agentKey(actor, key))
    const agentId = { componentId, agentId: name }
    const meta = yield* Agents.getAgentMetadata(agentId)
    // (an agent not yet made is made on the current revision: nothing to move, and another component's revision is not
    // read)
    mark(`actor-metadata rev ${meta?.componentRevision} router rev ${self.componentRevision}`)
    if (meta === undefined) return undefined
    at.rev = meta.componentRevision
    at.componentId = componentId
    // (an actor this component hosts already on this router's revision, or past it: nothing to read, nothing to move)
    // (`seen.pooled`: the actor's agent runs this router's code or later, so it answers a pool inbox, INBOX_POOL; one
    // that runs earlier code, or another component's not read to be on its current deployment, gets an inbox of its own)
    if (hosted.has(actor) && meta.componentRevision >= target) return (seen.pooled = true, mark("move: none (hosted, current)"), undefined)
    // the actor is never moved ahead of its component's current deployment, and only by a router of that deployment:
    // during a deploy (`npm run deploy` switches back to the earlier deployment while it loads the new code), a router
    // made on the new revision, or one that reads the environment in the moment the new deployment is current, would
    // otherwise move the actor to code not yet loaded, and it and every request to it would wait for the load. With
    // `cleanup`, the current deployment's revisions of the actor's component and of this router's are read through the
    // REST API (bounded by `until`); a router whose own revision is not its component's there (it runs code that
    // deployment does not, newer or older) moves nothing, and the actor is served where it is. One of this component
    // behind this router whose deployment cannot be read is not served on its earlier revision: the read is tried
    // again, half a second apart, while `RESUME_RESERVE` of the request's time is left, then the request is refused.
    // Without `cleanup` the deployment is not read for this component's actors (they move to this router's revision),
    // and another component's is read through its reaper (`revisionOf`).
    if (!hosted.has(actor) || options.cleanup?.() !== undefined) {
      // (Golem's REST API took 1.1 s to 2.1 s for these reads in a deploy's switch window, deploy-check-1797185007851 and
      // -1797185648574: on the path of a request to an actor of this component only when the actor is behind its router,
      // the first after a deploy. Not replaced by the pool inboxes' revision, which says a revision is loaded, not that
      // it is current: a router across a rollback would move the actor ahead of its deployment, move-guard-new-router)
      mark("deployment-read: start")
      let d = yield* deployed(componentId, until)
      for (let tries = 1; typeof d === "string" && hosted.has(actor) && Date.now() < until - RESUME_RESERVE; tries++) {
        mark(`deployment-read: ${d.slice(0, 80)}; again (${tries})`)
        yield* Effect.sleep("500 millis")
        d = yield* deployed(componentId, until)
      }
      mark(`deployment-read: end ${typeof d === "string" ? d.slice(0, 80) : `target ${d.target} own ${d.own}`}`)
      if (typeof d === "string") return hosted.has(actor)
        ? `${name} runs revision ${meta.componentRevision}, earlier than this router's ${self.componentRevision}, and its component's current deployment could not be read to know whether to move it: ${d}`
        : `the revision of ${actor}'s component could not be read: ${d}`
      if (d.own !== undefined && d.own !== self.componentRevision) return undefined
      target = d.target
      if (!hosted.has(actor) && d.own === self.componentRevision) seen.pooled = meta.componentRevision >= target
    }
    if (hosted.has(actor)) seen.pooled = meta.componentRevision >= self.componentRevision
    if (meta.componentRevision >= target) return (mark("move: none"), undefined)
    mark(`move: asked, ${meta.componentRevision} to ${target}`)
    const ask = JSON.stringify({ component: uuidText(componentId.uuid), name, target: Number(target), asked: Date.now(), until } satisfies MoveAsk)
    const move = Effect.scoped(Effect.flatMap(Mover.client.get({ agent: sha256(`${uuidText(componentId.uuid)}/${name}`) }),
      (m: any) => m.move({ ask }) as Effect.Effect<string>)).pipe(
      Effect.map((r) => ({ why: JSON.parse(r) as string | null })),
      Effect.catchCause((cause) => Effect.succeed({ lost: Cause.pretty(cause).split("\n")[0]! })))
    let got: { readonly why: string | null } | { readonly lost: string } = yield* move
    // (a mover deleted with this request queued to it, or that refused it as being deleted: a new one, a second apart,
    // at most three more times, while 5 s are left; Golem makes it once the deletion is done)
    for (let tries = 1; "lost" in got && tries < 4 && Date.now() < until - 5000; tries++) {
      yield* Effect.sleep("1 second")
      got = yield* move
    }
    const after = yield* Agents.getAgentMetadata(agentId)
    mark(`move: ended, on ${after?.componentRevision}`)
    at.rev = after?.componentRevision
    if (after !== undefined) seen.pooled = hosted.has(actor) ? after.componentRevision >= self.componentRevision : (seen.pooled !== undefined && after.componentRevision >= target)
    if (after === undefined || after.componentRevision >= target) return undefined
    const why = "lost" in got ? got.lost : got.why
    return `${name} runs revision ${after.componentRevision}, earlier than the current ${target}, and could not be moved to it: ${why ?? "it was not moved"}`
  }).pipe(Effect.catchCause((cause) => Effect.succeed(`the actor's agent could not be checked: ${Cause.pretty(cause).split("\n")[0]}`))) as Effect.Effect<string | undefined>
  /** Whether the actor an id names exists, as a provider's `start` answers for an id: an argument id always names one
   *  (its first wire starts it), a created id only once its creation has come (its agent says; one Golem cannot reach,
   *  of an actor type no component hosts, does not). */
  const exists = (actor: string, key: string): Effect.Effect<boolean> => key.startsWith("arg:") ? Effect.succeed(true)
    : Effect.scoped(Effect.flatMap(agentOf(actor).client.get({ key: agentKey(actor, key) }), (target: any) => target.exists({}))).pipe(
      Effect.catchCause((cause) => Effect.as(Effect.logError(`could not ask whether ${actor}/${key} exists: ${Cause.pretty(cause)}`), false))) as Effect.Effect<boolean>
  /** A call of a function (`argument` its JSON), sent to a new worker agent under `handle`, answered to `replyTo`. */
  const sendCall = (name: string, handle: string, argument: unknown, key: string, replyTo: Address): Effect.Effect<void, unknown> =>
    Effect.scoped(Effect.flatMap(ShemFunction.client.get({ handle }), (worker: any) => worker.run.trigger({ wire: toJson({ t: "call", handle, name, argument, key, replyTo }) }))) as Effect.Effect<void, unknown>
  /**
   * A function call's run on its new worker, sent by a router, which answers the request only once it has begun: the
   * call's inbox is made first (its first read, `opened`); the run is sent aside, in the request's scope, by this
   * component's sender for it (`sendRun`: a trigger's host call holds its caller until Golem has dispatched it, so a
   * dispatch that never ends would hold the router for ever, and an awaited call to the worker itself is retried by
   * Golem into a worker deleted during it, made again and run from its start, G38; held so, the sender is); the router
   * looks in the inbox until the worker has begun it (`fence`), by `by`. Then, if not begun, its wait on the sender is
   * ended and the router refuses the run in the inbox, by `fenceBy`: begun first, the call goes on
   * as any other ("begun"); refused first, it did not run and never will (`ran: false`): the worker asks the inbox
   * before it runs anything, and finds the refusal, or, once the inbox is deleted, an inbox remade by its own ask,
   * which no reader opened, which refuses it too. A fence that does not answer may have run (`ran: true`). For tests
   * (`hook`, traced only): "unsent", the run not sent; "unlooked", its begin not looked for.
   */
  const runFenced = (name: string, handle: string, wire: string, by: number, fenceBy: number, mark: Mark, hook?: "unsent" | "unlooked"): Effect.Effect<"begun" | { readonly ran: boolean }, never, any> => Effect.gen(function* () {
    const inbox = (f: (c: any) => Effect.Effect<any, unknown, any>) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), f))
    const made = yield* Effect.exit(started("function", name, inbox((c) => c.read({ from: 0 })), by))
    if (made._tag === "Failure") return { ran: false }
    const run = yield* Effect.forkScoped(hook === "unsent" ? Effect.never
      : sendRun(handle, wire).pipe(
        Effect.catchCause((cause) => Effect.logError(`a call of ${name} could not be run: ${Cause.pretty(cause)}`))))
    for (let wait = 25; Date.now() < by; wait = Math.min(POLL_MAX, wait * 2)) {
      if (hook !== "unlooked") {
        const looked = yield* Effect.exit(started("function", name, inbox((c) => c.fence({ as: "look" })), by))
        if (looked._tag === "Success" && (looked.value as { readonly begun: boolean }).begun) return "begun" as const
      }
      yield* Effect.sleep(Math.max(0, Math.min(wait, by - Date.now())))
    }
    yield* Fiber.interrupt(run)
    const refused = yield* Effect.exit(started("function", name, inbox((c) => c.fence({ as: "refuse" })), fenceBy))
    if (refused._tag === "Success" && (refused.value as { readonly begun: boolean }).begun) {
      mark("run: begun after its deadline")
      // (begun after all: its answer comes as any other's; the run's wait was ended, so its end is the inbox's alone)
      return "begun" as const
    }
    mark(`run: not begun, ${refused._tag === "Failure" ? "its fence unanswered" : "refused"}`)
    return { ran: refused._tag === "Failure" }
  })
  /** An element sent to a running function call (`value` its JSON), through the call's input agent. */
  const sendToCall = (handle: string, value: unknown): Effect.Effect<void, unknown> =>
    Effect.scoped(Effect.flatMap(ShemFunctionInput.client.get({ handle }), (c: any) => c.push.trigger({ value: toJson(value) }))) as Effect.Effect<void, unknown>
  /** An invocation submitted, its outcome kept for its receipt (`argument` encoded): its record is the call's inbox, kept
   *  (never deleted), made before the invocation is sent; its end completes a promise of the call's keeper (a waiter
   *  agent), which hands it to the record once it comes. Its receipt's handle; one that could not be sent fails (its
   *  record and keeper deleted). */
  const submitted = (actor: string, key: string, m: string, argument: unknown, idempotencyKey: string): Effect.Effect<string, unknown> => Effect.scoped(Effect.gen(function* () {
    const kept = `rc-${Idempotency.fresh()}`
    const keeper = (yield* ShemCall.client.get({ handle: kept })) as any
    const promise = (yield* keeper.open({})) as string
    yield* Effect.flatMap(ShemInbox.client.get({ handle: kept }), (c: any) => c.keep({ actor, key, method: m }))
    // (`record`: its promise is a durable keeper's, which an interrupted invocation's end completes, ticket 20)
    const replyTo: Address = { kind: "client", id: toJson({ promise: fromJson(promise), inbox: kept, inboxType: helper.inbox, record: true }) }
    const invoked = yield* Effect.exit(sendWire(actor, key, { t: "invoke", handle: kept, method: m, argument, key: idempotencyKey, replyTo }))
    if (invoked._tag === "Failure") {
      yield* reap([agentIdText(helper.call, kept), agentIdText(helper.inbox, kept)])
      return yield* Effect.failCause(invoked.cause)
    }
    yield* keeper.keep.trigger({ promise, inbox: kept })
    return kept
  })) as Effect.Effect<string, unknown>

  /** An external caller's wait: a promise the actor completes when the invocation ends. For a submitted invocation (a
   *  router's `.../receipts`), the keeper of its end: it makes the promise (`open`), awaits it (`keep`, triggered: an
   *  agent awaits only its own promises), and hands the end to the invocation's inbox, its record, which keeps it. */
  const ShemCall: any = defineAgent({
    name: helper.call,
    description: "Invokes a Shem actor's method and waits for its end",
    mode: "durable",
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
      }),
      open: method({ input: {}, success: Schema.String, description: "A promise for a submitted invocation's end, as JSON" }),
      keep: method({ input: { promise: Schema.String, inbox: Schema.String }, success: Schema.Void, description: "Await that promise, and hand the end to the invocation's record" })
    }
  }).implement({
    init: ({ handle }: { handle: string }) => Effect.succeed(handle),
    methods: (self: string) => ({
      open: () => Effect.map(Agents.Promises.create, (p) => toJson(p)).pipe(Effect.orDie),
      keep: ({ promise, inbox }: { promise: string; inbox: string }) => Effect.gen(function* () {
        const end = text(yield* Agents.Promises.await(fromJson(promise) as never))
        // (its inbox is this component's: a router submits only through its own component's helpers)
        yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: inbox }), (c: any) => c.finish.trigger({ value: end })))
        // its end handed on: this keeper is deleted once this invocation has returned (the record stays)
        yield* reap([agentIdText(helper.call, self)])
      }).pipe(Effect.orDie),
      stream: ({ actor, key: given, method: m, argument }: { actor: string; key: string; method: string; argument: string }) => Effect.gen(function* () {
        const def = agentOf(actor)
        const request = prepare(actor, given, m, argument)
        if ("error" in request) return Stream.concat(Stream.make(JSON.stringify(request)), Stream.fromEffectDrain(reap([agentIdText(helper.call, self)])))
        const key = request.key
        const promise = yield* Agents.Promises.create
        const handle = `ext-${Idempotency.derive(toJson(promise), actor, key, m)}`
        const replyTo = { kind: "client", id: toJson({ promise, inbox: handle, inboxType: helper.inbox, made: true }) }
        yield* ensureMade(actor, key, true)
        yield* inboxFirst(handle, actor)
        yield* Effect.scoped(Effect.flatMap(def.client.get({ key: agentKey(actor, key) }), (target: any) =>
          target.deliver.trigger({ wire: wireTo(actor, key, toJson({ t: "invoke", handle, method: m, argument: request.argument, key: Idempotency.derive(handle, toJson(promise)), replyTo })) })))
        // the end, awaited aside; meanwhile the inbox is read for new elements
        const ended = yield* Deferred.make<string>()
        yield* Effect.forkDetach(Effect.flatMap(Agents.Promises.await(promise), (b) => Deferred.succeed(ended, text(b))))
        const read = (from: number) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.read({ from }))) as Effect.Effect<ReadonlyArray<string>>
        const lines = (es: ReadonlyArray<string>) => Stream.fromIterable(es.map((e) => JSON.stringify({ element: fromJson(e) })))
        // (the end once every element it counts is read: the inbox gives them in order, without a gap, `Order`, and one
        // may come after the end, decision 462)
        const loop = (from: number): Stream.Stream<string> => Stream.unwrap(Effect.gen(function* () {
          const done = yield* Deferred.isDone(ended)          // checked before reading: a read after the end sees every element
          const es = yield* read(from)
          const end = done ? fromJson(yield* Deferred.await(ended)) as Extract<Wire, { t: "end" }> : undefined
          if (end !== undefined && from + es.length >= (end.count ?? 0)) {
            // read in full: this waiter and the inbox are deleted once this invocation has returned
            yield* reap([agentIdText(helper.call, self), agentIdText(helper.inbox, handle)])
            return Stream.concat(lines(es), Stream.make(JSON.stringify(end.exit ?? { _tag: "Interrupt" })))
          }
          if (es.length === 0) yield* Effect.sleep(50)
          return Stream.concat(lines(es), loop(from + es.length))
        }).pipe(Effect.orDie))
        return loop(0)
      }).pipe(Effect.orDie),
      invoke: ({ actor, key: given, method: m, argument }: { actor: string; key: string; method: string; argument: string }) => Effect.gen(function* () {
        const def = agentOf(actor)
        const request = prepare(actor, given, m, argument)
        if ("error" in request) return yield* Effect.as(reap([agentIdText(helper.call, self)]), JSON.stringify(request))
        const key = request.key
        const promise = yield* Agents.Promises.create
        const handle = `ext-${Idempotency.derive(toJson(promise), actor, key, m)}`
        yield* ensureMade(actor, key, true)
        const target = yield* def.client.get({ key: agentKey(actor, key) })
        const replyTo = { kind: "client", id: toJson({ promise, inbox: handle, inboxType: helper.inbox, made: true }) }
        yield* inboxFirst(handle, actor)
        yield* target.deliver.trigger({ wire: wireTo(actor, key, toJson({ t: "invoke", handle, method: m, argument: request.argument, key: Idempotency.derive(handle, toJson(promise)), replyTo })) })
        const end = fromJson(text(yield* Agents.Promises.await(promise))) as Extract<Wire, { t: "end" }>
        const exit = end.exit ?? { _tag: "Interrupt" }
        // answered: this waiter and the inbox (if the call had one) are deleted once this invocation has returned
        yield* reap([agentIdText(helper.call, self), agentIdText(helper.inbox, handle)])
        // whether the method streams is known for actor types hosted here; for others, look
        const known = streaming.get(actor)
        if (known && !known.has(m)) return JSON.stringify(exit)
        // its elements, read after the pushes that preceded the end, until every one the end counts is in (one may come
        // after the end, decision 462: the inbox gives them in order, without a gap, `Order`)
        const inbox = yield* ShemInbox.client.get({ handle })
        let elements = (yield* inbox.read({ from: 0 })) as ReadonlyArray<string>
        while (elements.length < (end.count ?? 0)) {
          yield* Effect.sleep(50)
          elements = [...elements, ...((yield* inbox.read({ from: elements.length })) as ReadonlyArray<string>)]
        }
        if (!known && elements.length === 0) return JSON.stringify(exit)
        return JSON.stringify({ ...exit, elements: elements.map((e) => fromJson(e)) })
      }).pipe(Effect.scoped, Effect.orDie)
    })
  } as never)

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
      }).pipe(Effect.catch((e) => Effect.as(Effect.sync(() => mark(`router: its oplog not searched: ${String((e as { message?: unknown })?.message ?? e)}`)), found))) as Effect.Effect<boolean>   // (in the router's invocation, which has the host's services, as `poll`)
    })

    const answering = (o: {
      readonly poll: (from: number, as?: PollAs) => Effect.Effect<Polled>
      readonly close: Effect.Effect<void>
      readonly stop: Effect.Effect<void>
      readonly streams: boolean
      /** false: no look for Golem's cancel (`cancelled`; for tests only, the control of `router-cancel`) */
      readonly looks?: boolean
      /** ms after which the look finds an injected cancel (`cancelled`; for tests only, router-cancel) */
      readonly injectCancel?: number
    }, mark: Mark = noMark) => Effect.gen(function* () {
      const r = reading()
      const poll = (from: number, touch = false) => Effect.map(o.poll(from, { read: r.read(), ...(touch ? { touch } : {}) }), (got) => { r.asked(got.waits); return got })
      const gone = o.looks === false ? Effect.succeed(false) : yield* cancelled(mark, o.injectCancel)
      // (its caller gone and Golem's interrupt of this router dropped: the call stopped here, as a caller that goes
      // away stops it, and the router ends; no one reads its answer)
      const left = Effect.andThen(Effect.sync(() => mark("router: Golem cancelled its invocation, its caller gone")), o.stop)
      const endOf = (end: string) => httpEnd((fromJson(end) as Extract<Wire, { t: "end" }>).exit ?? { _tag: "Interrupt" })
      // polled every 25 ms while things arrive, backing off to `POLL_MAX` when nothing does
      const next = (wait: number, got: boolean) => got ? 25 : Math.min(POLL_MAX, wait * 2)
      // (a call that neither streams nor receives: until its end)
      let from = 0, wait = 25
      let first = yield* poll(0)
      while (!o.streams && first.end === null) {
        if (yield* gone) { yield* left; return interrupted(false) }
        yield* Effect.sleep(wait)
        first = yield* poll(0)
        wait = next(wait, false)
      }
      if (!o.streams && first.elements.length === 0 && first.end !== null) {
        mark("router: has the end")
        yield* o.close
        mark("router: inbox closed")
        const end = endOf(first.end)
        return "result" in end ? respond(200, end.result ?? null) : "error" in end ? respond(422, end) : "unavailable" in end ? respond(500, end) : respond(409, end)
      }
      // NDJSON, as Http.handler streams: each element as it arrives, then the end; an element is read once Golem takes
      // the piece after its last
      const line = (v: unknown) => Stream.fromIterable(pieces(JSON.stringify(v) + "\n"))
      let ended = false
      // (between two pieces of what a poll gave, a touch once one is due: the fiber below that touches does not run
      // while the router writes, and its lease lapsed. Seen so: in a parallel run, 2026-12-14, HB-CH1's router wrote the
      // 16,000,000 characters of one poll from 00:30:10.3 to 00:30:22.9 on a busy machine, polling and touching not once,
      // and its call was fenced; on a server running nothing else the same write takes about 4 s)
      const touchDue = Effect.suspend(() => !ended && r.due() && !r.caughtUp() ? Effect.asVoid(poll(from, true)) : Effect.void)
      const elementLine = (v: unknown) => Stream.flatMap(Stream.fromIterable(pieces(JSON.stringify(v) + "\n")), (p) =>
        Stream.concat(Stream.succeed(p), Stream.fromEffectDrain(touchDue)))
      const lines = (es: ReadonlyArray<string>) => Stream.flatMap(Stream.fromIterable(es), (e) =>
        Stream.concat(elementLine({ element: fromJson(e) }), Stream.fromEffectDrain(Effect.sync(() => r.took()))))
      const loop = (got: Polled): Stream.Stream<Uint8Array> => Stream.unwrap(Effect.gen(function* () {
        from += got.elements.length
        r.gave(got.elements)
        if (got.end !== null) {
          ended = true
          yield* o.close
          return Stream.concat(lines(got.elements), line(endOf(got.end)))
        }
        if (got.elements.length === 0 && (yield* gone)) { ended = true; yield* left; return Stream.empty }
        if (got.elements.length === 0) yield* Effect.sleep(wait)
        wait = next(wait, got.elements.length > 0)
        return Stream.concat(lines(got.elements), Stream.unwrap(Effect.map(poll(from), loop)))
      }))
      // (the caller still there while its client reads slowly, and what it reads said: a touch at least every
      // `POLL_MAX`, and after each read while its producer waits, for as long as it has not written all it was given)
      yield* Effect.forkScoped(Effect.gen(function* () {
        while (!ended) {
          yield* r.wait
          if (!ended && !r.caughtUp()) yield* poll(from, true)
        }
      }))
      // a caller that goes away (the response's stream fails or is dropped) interrupts the invocation at once
      const body = Stream.onExit(loop(first), () => ended ? Effect.void : o.stop)
      return HttpServerResponse.stream(body, { status: 200, contentType: "application/x-ndjson" })
    })
    /** The interrupted end of a call that is no invocation (a receipt never submitted), answered as Http.handler does. */
    const interrupted = (ndjson: boolean) => ndjson
      ? HttpServerResponse.stream(Stream.fromIterable(pieces(JSON.stringify({ interrupted: true }) + "\n")), { status: 200, contentType: "application/x-ndjson" })
      : respond(409, { interrupted: true })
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
      yield* pumpLines(request, (o, line) => Effect.gen(function* () {
        if (firstLine) {
          firstLine = false
          if (Object.hasOwn(o, "argument")) return yield* Deferred.succeed(opening, { text: o.argument === undefined ? "" : JSON.stringify(o.argument) })
          yield* Deferred.succeed(opening, { text: "" })
        }
        if (!Object.hasOwn(o, "element")) return yield* Effect.fail(`a body line after the first is not an element: ${line.slice(0, 200)}`)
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
    // returns, so an actor completing it hung for good, ticket 26. The reply-to still carries a promise, marked
    // `endTo: "inbox"`, the shape an actor reads; the router never awaits it: an actor's agent made by an earlier
    // revision is moved to this one before the router sends it anything (`current`), and Golem traps an ephemeral agent
    // whose wait for a promise lasts 60 s (`suspend.ephemeral_max_sleep`), a wait that interrupting it does not end: a
    // router that awaited its promise aside was killed 60 s into any response its client had not read to the end)
    const following = (promise: unknown, handle: string, actor: string, key: string, router: string, mark: Mark = noMark, pool?: string) => Effect.gen(function* () {
      void promise
      let polls = 0
      // (`from`: what the router has been given; `read`: what it has written, as its client takes it; `touch`: a poll
      // that takes nothing, from a router that has not written all it was given, `Waiting`)
      return (from: number, o: PollAs = {}) => Effect.gen(function* () {
        const touch = o.touch === true
        const asked = Date.now()
        const read = { touch, read: o.read?.n, readChars: o.read?.chars }
        const got = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: pool ?? handle }), (c: any) =>
          pool !== undefined ? c.pollCall({ call: handle, from, actor, key, router, sending: o.sending === true, ...read }) : c.poll({ from, actor, key, router, ...read })))) as { readonly elements: ReadonlyArray<string>; readonly end: string | null; readonly arm?: boolean; readonly room?: typeof Room.Type; readonly waits?: boolean; readonly more?: boolean; readonly came?: { readonly pushes?: ReadonlyArray<number>; readonly finish?: number; readonly polls?: number; readonly polled?: number; readonly held?: number } }
        // (no watch on the pool inbox's callers under way: this router starts one, a reaper's sweep scheduled, as the
        // inbox itself calls nothing)
        if (pool !== undefined && got.arm === true) {
          yield* Effect.scoped(Effect.flatMap(Watcher.client.get({ slot: pool }), (c: any) => c.watch.trigger({ id: handle }))).pipe(
            Effect.catchCause(() => watchPool(pool, handle, 0)))
          mark(`pool: watch on ${pool} started`)
        }
        // (what its producer waited for room for, this router's reads have made: it is woken)
        if (got.room !== undefined) yield* wakeProducer(handle, got.room)
        if (touch) return { elements: [] as ReadonlyArray<string>, end: null, waits: got.waits === true }
        // (traced: every poll that took over 100 ms, the first, and the one with the end; with the inbox's times)
        polls++
        if (polls === 1 || got.end !== null || Date.now() - asked > 100) {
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
    // (`late`: for tests, traced only, the index of an element its producer sends after its end, `lateForTest`)
    const inboxReply = (promise: unknown, handle: string, late?: number, pushFirst?: boolean, stallFirst?: boolean, fence?: boolean): Address => ({ kind: "client", id: toJson({ promise, inbox: handle, inboxType: helper.inbox, endTo: "inbox", reads: true, made: true, ...(fence === true ? { fence } : {}), ...(late !== undefined ? { late } : {}), ...(pushFirst === true ? { pushFirst } : {}), ...(stallFirst === true ? { stallFirst } : {}) }) })
    /** The reply-to of a router's call collected in a pool inbox (INBOX_POOL), by its handle. */
    const poolReply = (promise: unknown, handle: string, late?: number): Address => ({ kind: "client", id: toJson({ promise, inbox: poolSlot(handle), inboxType: helper.inbox, endTo: "inbox", call: handle, reads: true, ...(late !== undefined ? { late } : {}) }) })
    /** The inbox of a call whose caller has the end, closed (one gone is not closed: the inbox keeps watching, and is
     *  deleted once the interrupted call's end is in). */
    const closeInbox = (handle: string) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.close.trigger({}))).pipe(Effect.ignore) as Effect.Effect<void>
    const closeCall = (handle: string) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: poolSlot(handle) }), (c: any) => c.closeCall.trigger({ call: handle }))).pipe(Effect.ignore) as Effect.Effect<void>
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
      // (what the caller sends goes to the call's input agent, which its worker polls)
      const handle = `http-${Idempotency.fresh()}`
      const read = yield* readArgument(request, receives, name, (value) => sendToCall(handle, value))
      if ("refused" in read) return read.refused
      const refused = argumentRefused(f.schemas, name, read.argument)
      if (refused) return refused
      // (no argument, or none given where it may be left out: as its Schema writes undefined)
      let argument: unknown
      try { argument = takesNothingOf(f.schemas.argument) || read.argument.trim() === "" ? encodeJson(f.schemas.argument, undefined) : JSON.parse(read.argument) }
      catch { return respond(400, { error: "the argument does not match the method's Schema" }) }
      // a call triggered (`Prefer: respond-async`), at the time a `Trigger-At` header gives (else now): kept by Golem as
      // a function's `triggerAt` is, a scheduled invocation of a new worker agent, which runs it with the caller's key
      // through the implementation this component serves, until it has ended; 202 once kept (ticket 21: the router ran
      // it at once, and answered at its end)
      if (!streams && !receives && (at !== undefined || triggeredBy(request))) {
        const kept = yield* Effect.exit(Effect.scoped(Effect.gen(function* () {
          const ft = `ft-${Idempotency.fresh()}`
          const worker = yield* ShemFunction.client.get({ handle: ft })
          const wire = { wire: toJson({ t: "call", handle: ft, name, argument, key: request.headers["idempotency-key"] ?? Idempotency.fresh(), replyTo: { kind: "void" }, triggered: true }) }
          if (at === undefined) yield* worker.run.trigger(wire)
          else yield* worker.run.schedule(Math.max(Math.ceil(at.getTime()), 0), wire)
        })))
        if (kept._tag === "Failure") {
          yield* Effect.logError(`a triggered call of ${name} could not be kept: ${Cause.pretty(kept.cause)}`)
          return respond(500, { defect: "the call could not be kept" })
        }
        return accepted(at)
      }
      const promise = yield* Agents.Promises.create
      // (for tests, traced only: `x-shem-test-late-element`, as for an actor's call: its run holds that element and sends
      // it after its end, and the call is answered once its end is in, router-fn-stream-late-element)
      const late = lateOf(request)
      // (the call's inbox made first, by its first read, so that its run can be fenced there; one Golem does not start
      // in time ends the request 503, nothing sent)
      const madeInbox = yield* Effect.exit(started("function", name, Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.read({ from: 0 }))), deadline))
      if (madeInbox._tag === "Failure") {
        const e = notStartedOf(madeInbox.cause)
        if (e !== undefined) return respond(503, notStartedBody(notStarted(e, false)))
        return yield* Effect.orDie(Effect.failCause(madeInbox.cause))
      }
      // (for tests, traced only: `x-shem-test-stall-first` "sent", the run sent but its begin not looked for, so that the
      // router refuses it at its deadline and finds it begun; "late", the run not sent, refused at the deadline, and the
      // inbox left for the check (`x-shem-test-late`: the worker's handle and its wire), which starts the run itself, as
      // Golem might after its caller gave up, router-first-call-stall)
      const stall = traced() ? request.headers["x-shem-test-stall-first"] : undefined
      const callKey = request.headers["idempotency-key"] ?? Idempotency.fresh()
      const replyTo = inboxReply(promise, handle, late, traced() && request.headers["x-shem-test-push-first"] === "1", stall === "1", true)
      const wire = toJson({ t: "call", handle, name, argument, key: callKey, replyTo })
      const fenced = yield* runFenced(name, handle, wire, deadline - FENCE_RESERVE, deadline, mark, stall === "late" ? "unsent" : stall === "sent" ? "unlooked" : undefined)
      if (fenced !== "begun") {
        const refused = respond(503, notStartedBody(notStarted(new NotStarted({ kind: "function", name }), fenced.ran)))
        if (stall === "late") return HttpServerResponse.setHeaders(refused as HttpServerResponse.HttpServerResponse, { "x-shem-test-late": encodeURIComponent(JSON.stringify({ handle, wire })) })
        yield* closeInbox(handle)
        return refused
      }
      yield* Deferred.succeed(read.sent, undefined)
      const followed = yield* following(promise, handle, "", name, router, mark)
      return yield* answering({
        poll: followed,
        close: closeInbox(handle),
        stop: interrupt("", name, handle),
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
        yield* Effect.logError(`inspecting ${d.name}/${id.key} failed: ${Cause.pretty(read.cause)}`)
        return respond(500, { defect: "the actor could not be inspected" })
      }
      const doc = JSON.parse(read.value) as Record<string, unknown> | null
      if (doc === null) return missing()
      return HttpServerResponse.setHeaders(respond(200, { ...doc, key: id.key }) as unknown as HttpServerResponse.HttpServerResponse, { "cache-control": "no-store" })
    })
    /** A listing past its bound (decision 502): refused whole, never answered in part. */
    const tooMany = `the component has more agents than a listing reads (${FIND_PAGES * FIND_COUNT}): list them with golem agent list`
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
      const want = { receipts: kinds.length === 0 || kinds.includes("submitted"), timers: asked.state !== "ended" && (kinds.length === 0 || kinds.includes("timed")) }
      // (calls queued in Golem's invocation queue for actors: triggers, never ended, not to a function)
      const queued = scope.fn === undefined && asked.state !== "ended" && (kinds.length === 0 || kinds.includes("triggered"))
      const listed = yield* Effect.exit(Effect.flatMap(restCalls(api, want), (kept) => kept === "too many" || !queued ? Effect.succeed(kept)
        : Effect.map(queuedCalls(api, scope), (more) => more === "too many" ? more : [...kept, ...more])))
      if (listed._tag === "Failure") {
        yield* Effect.logError(`listing the calls kept failed: ${Cause.pretty(listed.cause)}`)
        return respond(500, { defect: "the calls could not be listed" })
      }
      if (listed.value === "too many") return noStore(respond(503, { error: tooMany }))
      const all = [...listed.value]
      // (one actor: the invocations it serves now, as inspect shows them; none for one that is not there)
      if (d !== undefined && scope.key !== undefined && (kinds.length === 0 || kinds.includes("open")) && asked.state !== "ended") {
        const agentKeyOf = agentKey(d.name, scope.key)
        if (yield* isThere(d.name, agentIdText(agentName(d.name), agentKeyOf))) {
          const read = yield* Effect.exit(Effect.scoped(Effect.flatMap(agentOf(d.name).client.get({ key: agentKeyOf }), (target: any) => target.inspect({}))) as Effect.Effect<string, unknown>)
          if (read._tag === "Success") {
            const doc = JSON.parse(read.value) as { readonly serving?: ReadonlyArray<{ readonly handle: string; readonly method: string }> } | null
            if (doc !== null) all.push(...openCalls(d.name, scope.key, doc.serving ?? []))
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
      const agents: Array<{ readonly actor: string; readonly name: string; readonly key?: string }> = []
      if (scope.actor !== undefined && scope.key !== undefined) {
        const component = yield* restComponentOf(agentName(scope.actor), hosted.has(scope.actor))
        const name = agentIdText(agentName(scope.actor), agentKey(scope.actor, scope.key))
        if (component !== undefined && (yield* queuedCount(api, component, name)) > 0) agents.push({ actor: scope.actor, name, key: scope.key })
      } else {
        const byComponent = new Map<string, Array<string>>()
        for (const actor of scope.actor !== undefined ? [scope.actor] : [...known.keys()]) {
          const component = yield* restComponentOf(agentName(actor), hosted.has(actor))
          if (component !== undefined) byComponent.set(component, [...(byComponent.get(component) ?? []), actor])
        }
        for (const [component, actors] of byComponent) {
          const found = yield* findQueued(api, component)
          if (found === "too many") return found
          for (const id of found) {
            const type = id.slice(0, id.indexOf("("))
            const actor = actors.find((a) => agentName(a) === type || kebabName(agentName(a)) === type)
            if (actor === undefined) continue
            const key = paramText(id.slice(id.indexOf("(") + 1, -1))
            agents.push({ actor, name: id, ...(key !== undefined && isKey(key) ? { key } : {}) })
          }
        }
      }
      const read = yield* Effect.forEach(agents, ({ actor, name, key }) => Effect.map(actorOplog(api, actor, name), (docs) => queuedOfOplog(docs).flatMap((q) => {
        // (an agent whose id holds a hash of its key: the key its `~keyed` wire carries)
        const k = q.key ?? key
        const made = Date.parse(q.at)
        const c = k === undefined ? undefined : keptCall({ kind: "actor", actor, key: k }, q.wire as never, undefined, Number.isNaN(made) ? undefined : made)
        return c === undefined ? [] : [c]
      })), { concurrency: LIST_LOOKS })
      return read.flat()
    }) as Effect.Effect<Array<ListedCall> | "too many", unknown>
    /**
     * `POST /<actor>/<key>/<method>/receipts/<handle>/cancel` (ticket 70): a submitted invocation cancelled through
     * Shem's own interruption, the one a re-attached caller going away causes (`interrupt`, the end handed to the actor),
     * not Golem's `cancel-invocation`, which drops only a queued call. Its record (its inbox) is looked at as an attach
     * looks (no watcher registered, no element read); an end it has is answered at once, nothing interrupted; else the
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
      const stale = yield* current(path.actor, id, deadline, mark, {})
      if (stale !== undefined) return respond(503, { error: stale, unavailable: { kind: "actor", name: path.actor, reason: { _tag: "NotMoved", detail: stale }, ran: true } satisfies UnavailableFields })
      if (!(yield* exists(path.actor, id))) return respond(404, { error: `no actor ${JSON.stringify(path.actor)} with key ${JSON.stringify(id)}` })
      const h = path.handle
      // (the handle is the caller's: its inbox is asked only once Golem's metadata says it is there, so no agent is
      // made, and none deleted, for a handle never submitted, decision 503)
      if (!(yield* isThere(undefined, agentIdText(helper.inbox, h)))) return respond(200, NOT_SUBMITTED)
      const look = cancelLook(h, path.actor, path.method)
      const first = yield* look
      if (first.kept === null || first.kept.actor !== path.actor || first.kept.method !== path.method) return respond(200, NOT_SUBMITTED)
      const endOf = (end: string) => endJsonOf((fromJson(end) as Extract<Wire, { t: "end" }>).exit ?? { _tag: "Interrupt" })
      if (first.end !== null) return respond(200, cancelledOf(true, endOf(first.end)))
      yield* interrupt(first.kept.actor, first.kept.key, h, false, "cancel")
      // (looked at every 25 ms, backing off to `POLL_MAX`, as an attach polls: until the end the interruption brings)
      for (let wait = 25; ; wait = Math.min(POLL_MAX, wait * 2)) {
        yield* Effect.sleep(wait)
        const got = yield* look
        if (got.end !== null) return respond(200, cancelledOf(false, endOf(got.end)))
      }
    })
    /** A look at a submitted invocation's record for a cancel (ticket 70): its record and end, no element (`from` past
     *  them all), and no watcher (`router` ""), as the provider's own attach looks. */
    const cancelLook = (handle: string, actor: string, method: string) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) =>
      c.attach({ from: Number.MAX_SAFE_INTEGER, router: "", actor, method }))) as Effect.Effect<{ readonly kept: typeof Kept.Type | null; readonly elements: ReadonlyArray<string>; readonly end: string | null }>
    /**
     * Timed triggers on this router (ticket 71): `POST /<actor>/<key>/<method>` or `POST /fn/<name>` with a valid
     * `Trigger-At` (with or without `Prefer: respond-async`), checked as the call routes check it, kept by a timer agent
     * of its own (`ShemTimer`: armed, then its `fire` scheduled by Golem at the time) and answered 202 with the timer's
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
      const idempotencyKey = request.headers["idempotency-key"] ?? Idempotency.fresh()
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
        const handle = `ft-${Idempotency.fresh()}`
        return yield* keptTimer({ fn: name }, toJson({ t: "call", handle, name, argument, key: idempotencyKey, replyTo: { kind: "void" }, triggered: true }), at)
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
      const made = yield* Effect.exit(started("actor", actor, ensureMade(actor, prepared.key, true), deadline))
      if (made._tag === "Failure") {
        const e = notStartedOf(made.cause)
        if (e !== undefined) return respond(503, notStartedBody(notStarted(e, false)))
        if (hosted.has(actor)) return yield* Effect.die(made.cause)
        return respond(404, { error: `no actor ${JSON.stringify(actor)}` })
      }
      const wire: Wire = { t: "invoke", handle: `wt-${Idempotency.fresh()}`, method: m, argument: prepared.argument, key: idempotencyKey, replyTo: { kind: "void" } }
      return yield* keptTimer({ actor, key: prepared.key, method: m }, toJson(wire), at)
    })
    /** A timed call kept: its timer agent armed, then its `fire` scheduled at the time; 202 with the reference. One that
     *  cannot be kept is 500, as the call routes answer it, and its agent deleted (a cancel of it answers not pending). */
    const keptTimer = (target: TimerTarget, call: string, at: Date) => Effect.gen(function* () {
      const timer = freshTimerId()
      const kept = yield* Effect.exit(Effect.scoped(Effect.flatMap(ShemTimer.client.get({ timer }), (c: any) => Effect.andThen(
        c.arm({ target: timerTargetText(target), call, at: at.getTime() }),
        c.fire.schedule(Math.max(Math.ceil(at.getTime()), 0), {})))) as Effect.Effect<void, unknown>)
      if (kept._tag === "Failure") {
        yield* Effect.logError(`a timed call of ${"fn" in target ? target.fn : `${target.actor}.${target.method}`} could not be kept: ${Cause.pretty(kept.cause)}`)
        yield* reap([agentIdText(timerType, timer)])
        return respond(500, { defect: "the call could not be kept" })
      }
      return HttpServerResponse.setHeaders(respond(202, timerRefOf(target, timer)),
        { "preference-applied": "respond-async", "trigger-at": at.toISOString(), [SHEM_TIMER]: timer })
    })
    /**
     * `POST /<actor>/<key>/<method>/timers/<id>/cancel`, `POST /fn/<name>/timers/<id>/cancel` (ticket 71), answered as
     * `Http.handler` answers them: 400 for a path not URI-encoded or a key that does not decode, 404 for no such actor,
     * method or function, else 200 with what the timer's agent says: `{"cancelled": true}` if it was pending for this
     * target and is now dropped (its `fire` then forwards nothing), else `{"cancelled": false}` (it fired, was cancelled
     * before, never existed, or is another target's). No actor is looked up or started, and no body read. An id with no
     * agent (never made, or deleted after its `fire`) is not asked, by Golem's metadata: no agent is made for it.
     */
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
      // (the id is the caller's: its timer is asked only once Golem's metadata says it is there, so no agent is made, and
      // none deleted, for an id never made, decision 503)
      if (!(yield* isThere(undefined, agentIdText(timerType, path.timer)))) return respond(200, TIMER_NOT_PENDING)
      const asked = yield* Effect.exit(Effect.scoped(Effect.flatMap(ShemTimer.client.get({ timer: path.timer }), (c: any) =>
        c.cancel({ target: timerTargetText(target) }))) as Effect.Effect<{ readonly cancelled: boolean; readonly armed: boolean }, unknown>)
      if (asked._tag === "Failure") {
        yield* Effect.logError(`the timer ${path.timer} could not be cancelled: ${Cause.pretty(asked.cause)}`)
        return respond(500, { defect: "the timer could not be cancelled" })
      }
      return respond(200, asked.value.cancelled ? TIMER_CANCELLED : TIMER_NOT_PENDING)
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
      const page = pageOf(url)
      if (typeof page === "string") return respond(400, { error: page })
      if (options.cleanup?.() === undefined)
        return noStore(respond(501, { error: "listing actors on Golem needs cleanup (Golem's REST API URL and token): without its reaping, the agents Golem makes for ids never created would be listed", unsupported: "actors", instead: "host({ cleanup: ShemGolem.cleanupFromEnv }) with SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN; or golem agent list" }))
      const listed = yield* Effect.exit(restActors(options.cleanup()!, d.name))
      if (listed._tag === "Failure") {
        yield* Effect.logError(`listing ${d.name}'s actors failed: ${Cause.pretty(listed.cause)}`)
        return respond(500, { defect: "the actors could not be listed" })
      }
      if (listed.value === "too many") return noStore(respond(503, { error: tooMany }))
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
      const deadline = Date.now() + MOVE_BUDGET
      // this request's router agent (Golem keeps an ephemeral agent's record too) is deleted once it has answered
      // (its request's scope closes when the response is consumed; a request whose caller goes away ends without it,
      // and its call's inbox deletes it)
      const router = process.env.GOLEM_AGENT_ID
      if (router !== undefined) yield* Effect.addFinalizer(() => reap([router]))
      // (for tests, traced only: the router dies here, as one whose call to an agent of its own failed would: its
      // answer, router-defect)
      if (traced() && request.headers["x-shem-test-die"] !== undefined) return yield* Effect.die(new Error("x-shem-test-die"))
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
        const key = `create:${Idempotency.fresh()}`
        const sent = yield* Effect.exit(sendWire(actor, key, { t: "init", argument }))
        // (one that cannot be sent, of an actor type no component hosts, say: 500, as Http.handler answers a failed creation)
        if (sent._tag === "Failure") {
          yield* Effect.logError(`the creation of a ${actor} could not be sent: ${Cause.pretty(sent.cause)}`)
          return respond(500, { defect: "the actor could not be created" })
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
      // (the actor's agent moved to this revision first, if an earlier one made it: `current`)
      const seen: { pooled?: boolean } = {}
      // (refused before the request reaches the actor: a call did not run, a submitted invocation's receipt may have)
      const missing = (k: string) => Effect.flatMap(current(actor, k, deadline, mark, seen), (stale) => stale !== undefined
        ? Effect.succeed(respond(503, { error: stale, unavailable: { kind: "actor", name: actor, reason: { _tag: "NotMoved", detail: stale }, ran: parts.length > 3 } satisfies UnavailableFields }))
        : Effect.map(exists(actor, k), (there) => there ? undefined : respond(404, { error: `no actor ${JSON.stringify(actor)} with key ${JSON.stringify(k)}` })))
      /** An invocation Golem could not send: of an actor type this component does not host, 404, as Http.handler answers
       *  an actor it cannot start; of one it hosts, a defect. */
      // (one whose inbox or actor's agent Golem did not start in time, `started`: 503, Unavailable; its invocation is
      // sent only after both, so it did not run)
      const unsent = (cause: Cause.Cause<unknown>) => {
        const e = notStartedOf(cause)
        if (e !== undefined) return Effect.succeed(respond(503, notStartedBody(notStarted(e, e.sent === true))))
        return hosted.has(actor) ? Effect.die(cause) : Effect.succeed(respond(404, { error: `no actor ${JSON.stringify(actor)}` }))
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
        const kept = yield* Effect.exit(submitted(actor, prepared.key, m, prepared.argument, request.headers["idempotency-key"] ?? Idempotency.fresh()))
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
        // (each look says this caller is still there, for this actor type's method only)
        const look = (from: number) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: h }), (c: any) =>
          c.attach({ from, router: router ?? "", actor, method: m }))) as Effect.Effect<{ readonly kept: typeof Kept.Type | null; readonly elements: ReadonlyArray<string>; readonly end: string | null }>
        const first = yield* look(0)
        const record = first.kept
        // a handle never submitted (its inbox made by this look: deleted), or another method's, is no invocation of
        // this one: it ends interrupted, as on memory
        if (record === null || record.actor !== actor || record.method !== m) {
          if (record === null) yield* reap([agentIdText(helper.inbox, h)])
          return interrupted(streams || receives)
        }
        // (a reaper watches this caller's router, as a pool inbox's watch does: one Golem ends, its caller gone, has the
        // invocation interrupted at once; scheduled, so nothing is made on this path)
        if (router !== undefined && first.end === null) yield* watchAttached(h)
        // what the re-attached caller sends goes to the invocation, in order
        if (receives) yield* pumpLines(request, (o, line) => Object.hasOwn(o, "element")
          ? Effect.orDie(sendWire(record.actor, record.key, { t: "element", handle: h, value: o.element, toCaller: false }))
          : Effect.fail(`a body line is not an element: ${line.slice(0, 200)}`), (why) => Effect.logError(`${actor}.${m}: the body stopped: ${why}`))
        return yield* answering({
          // (the record holds the elements and the end, together: an end it has comes after every element)
          // (a receipt's record keeps every element, so its re-attached caller holds what it does not read, unbounded:
          // a touch, a look that takes nothing, says only that it is there while its client reads slowly)
          poll: (from, as) => look(as?.touch === true ? Number.MAX_SAFE_INTEGER : from),
          close: Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: h }), (c: any) => c.leave.trigger({ router: router ?? "" }))).pipe(Effect.ignore) as Effect.Effect<void>,
          stop: interrupt(record.actor, record.key, h),
          streams: streams || receives
        })
      }

      // ---- POST /<actor>/<key>/<method>: a call
      // (with `Trigger-At`: the method's `triggerAt`, kept until it runs; one that streams or receives has none)
      const at = timeOf(request)
      if (at === null) return respond(400, { error: "Trigger-At is not an RFC 3339 date-time (2026-12-24T09:00:00Z)" })
      if (at !== undefined && (streams || receives)) return respond(400, { error: `${m} streams or receives, so it cannot be triggered` })
      const invocation = { handle: `http-${Idempotency.fresh()}`, key: "", idempotencyKey: request.headers["idempotency-key"] ?? Idempotency.fresh() }
      // (an element given up on: the call's end, interrupted, written to its inbox, as a fence writes one, so that its
      // caller hears it; the actor is sent its interrupt after it, `sendWire`. Set once the call's inbox is known)
      let gaveUp: Effect.Effect<void> = Effect.void
      const read = yield* readArgument(request, receives, `${actor}.${m}`, (value) => sendWire(actor, invocation.key, { t: "element", handle: invocation.handle, value, toCaller: false }), Effect.suspend(() => gaveUp))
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
      if (!streams && !receives && (at !== undefined || triggeredBy(request))) {
        const sent = yield* Effect.exit(sendWire(actor, prepared.key, { t: "invoke", handle: `wt-${Idempotency.fresh()}`, method: m, argument: prepared.argument, key: invocation.idempotencyKey, replyTo: { kind: "void" } }, at?.getTime()))
        if (sent._tag === "Failure") return yield* unsent(sent.cause)
        return accepted(at)
      }
      // the invocation: its elements and its end go to the call's inbox, which this request polls (a durable agent's
      // stream does not pass to a router; no promise, ticket 26); the caller's
      // idempotency key becomes the invocation's (with none, a fresh one), as Http.handler has it
      mark("promise: creating")
      const promise = yield* Agents.Promises.create
      mark("invoke: sending")
      // (collected in a pool inbox when its actor's agent runs this code or later, INBOX_POOL; else an inbox of its own)
      const pool = seen.pooled === true ? poolSlot(invocation.handle) : undefined
      // (a pool inbox's call is watched from a poll made before the invocation is sent (`sending`), so that a router
      // Golem ends between the send and its first poll, its caller gone, still has the invocation interrupted: watched
      // only from that first poll, such a call was never watched and never ended, deploy-check-1797189110404. Its
      // interrupt reaches the actor after the invocation: the watcher sends it only once Golem has ended the router, so
      // after the router's send, if it made one, is in the actor's queue)
      const poll = yield* following(promise, invocation.handle, actor, prepared.key, router ?? "", mark, pool)
      gaveUp = Effect.ignore(Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: pool ?? invocation.handle }), (c: any) => {
        const value = toJson({ t: "end", handle: invocation.handle, exit: { _tag: "Interrupt" }, toCaller: true })
        return pool !== undefined ? c.finishCall({ call: invocation.handle, value }) : c.finish({ value })
      })) as Effect.Effect<void, unknown>)
      if (pool !== undefined) yield* poll(0, { sending: true })
      // (for tests, traced only: `x-shem-test-late-element: <i>` has the producer, if its component is traced too, send
      // the element of index i after the stream's end, when both are of one turn, `lateForTest`: its caller still hears
      // every element in order and the end after the last, router-stream-late-element)
      const late = lateOf(request)
      // (a call's own inbox, made here before the actor may push to it; a pool inbox was by the poll above)
      // (for tests, traced only: `x-shem-test-stall-first` holds it, router-first-call-stall)
      const first = pool !== undefined ? undefined : yield* Effect.exit(inboxFirst(invocation.handle, actor, deadline, request.headers["x-shem-test-stall-first"] === "1"))
      if (first !== undefined && first._tag === "Failure") return yield* unsent(first.cause)
      const invoked = yield* Effect.exit(sendWire(actor, prepared.key, { t: "invoke", handle: invocation.handle, method: m, argument: prepared.argument, key: invocation.idempotencyKey, replyTo: pool !== undefined ? poolReply(promise, invocation.handle, late) : inboxReply(promise, invocation.handle, late) }, undefined, deadline))
      mark(`invoke: sent (${invocation.handle}${pool !== undefined ? ` in ${pool}` : ", its own inbox"})`)
      if (invoked._tag === "Failure") return yield* Effect.andThen(pool !== undefined ? closeCall(invocation.handle) : Effect.void, unsent(invoked.cause))
      yield* Deferred.succeed(read.sent, undefined)
      // (for tests, traced only: the router waits `x-shem-test-unpolled` ms between the send and its first poll, so that
      // Golem ends it there, its caller gone: interrupt-prompt)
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
        close: pool !== undefined ? closeCall(invocation.handle) : closeInbox(invocation.handle),
        stop: interrupt(actor, prepared.key, invocation.handle),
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
    const guarded = Effect.catchCause(route, (cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) :
      Effect.as(Effect.logError(`the router failed: ${Cause.pretty(cause)}`), respond(500, { defect: "the router failed",
        // (for tests, traced only: what failed, which the router's log, an ephemeral agent's, does not keep for a check)
        ...(traced() ? { cause: Cause.pretty(cause).slice(0, 2000) } : {}) })))
    HttpRouter.define(`${prefix}Http`, { mount: Http.mount(options.http as string) }).implement(
      Routes.toHttpEffect(Routes.add("*", "/*", guarded) as never) as never)
  }

  return { agentName, helper }
}
