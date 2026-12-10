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
 *   the caller's idempotency key, awaits its promise and polls its inbox
 *   (streaming each element as it comes); the inbox interrupts the invocation
 *   if the router stops polling (its caller gone). It creates actors (an
 *   `init` wire to a `create:` key) and keeps submitted invocations: a
 *   receipt's record is the call's inbox, kept, holding its elements and its
 *   end (which a `ShemCall` keeper awaits and hands over), polled by each
 *   re-attached caller.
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
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Option, Ref, Schema, Scope, Stream } from "effect"
import { Agents, defineAgent, Http, HttpRouter, method, Principal, Quota, Retry, Snapshot, WitTypes } from "@golemcloud/effect-golem"
import { HttpRouter as Routes, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Budget, Idempotency, ShemProvider, Timer } from "shem"
import { ActorHost, callInput, canonicalId, canonicalKey, executeCall, fnKey, fromJson as decodeJson, isImplementation, keyOfSegment, otherFunctions, respelled, mayBeLeftOut, methodOf, takesNothingOf, toJson as encodeJson } from "shem/provider"
import type { ActorImpl, AnyActorImpl, Address, DeclaredRequirements, FunctionService, HostSnapshot, Relabelled, HostedTogether, HostOptions, Transport, Wire } from "shem/provider"
import { refuseUnknownKeys } from "shem/internal/function"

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
  methods: { deliver: method({ input: Deliver, success: Schema.Void, description: "Deliver one Shem wire" }) }
})
/** An inbox agent's definition, by type name (one per hosting component): the same in every component, so an actor
 *  of one pushes to the inbox of another. */
const inboxAgent = (typeName: string) => defineAgent({
  name: typeName,
  description: "The elements a Shem invocation streams to an external caller",
  mode: "durable",
  id: { handle: Schema.String },
  methods: {
    push: method({ input: { value: Schema.String }, success: Schema.Void }),
    read: method({ input: { from: Schema.Number }, success: Schema.Array(Schema.String), description: "Elements from an offset, as JSON" }),
    poll: method({
      input: { from: Schema.Number, actor: Schema.String, key: Schema.String, router: Schema.String },
      success: Schema.Array(Schema.String),
      description: "Elements from an offset, for a router's call; each poll says its caller is still there"
    }),
    close: method({ input: {}, success: Schema.Void, description: "The router's caller has the end" }),
    check: method({ input: {}, success: Schema.Void, description: "The watch on a router's caller (scheduled)" }),
    keep: method({
      input: { actor: Schema.String, key: Schema.String, method: Schema.String },
      success: Schema.Void,
      description: "Make this inbox a submitted invocation's record, kept for its receipt"
    }),
    finish: method({ input: { value: Schema.String }, success: Schema.Void, description: "A submitted invocation's end, as JSON" }),
    attach: method({
      input: { from: Schema.Number, router: Schema.String, actor: Schema.String, method: Schema.String },
      success: Schema.Struct({ kept: Schema.NullOr(Kept), elements: Schema.Array(Schema.String), end: Schema.NullOr(Schema.String) }),
      description: "A submitted invocation's record and its elements from an offset, for a router's re-attached caller; each look says it is still there"
    }),
    leave: method({ input: { router: Schema.String }, success: Schema.Void, description: "A re-attached caller has the end" })
  }
})
/** A submitted invocation's record (an inbox kept for its receipt): its actor and method. */
const Kept = Schema.Struct({ actor: Schema.String, key: Schema.String, method: Schema.String })
/** An inbox's state: the elements, and the watch on a router's caller (its last poll, the actor to interrupt if it
 *  goes away). */
interface InboxState {
  readonly handle: string
  readonly elements: ReadonlyArray<string>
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
}
/** How long a router's caller may go without polling before its invocation is interrupted (it polls at least every
 *  `POLL_MAX` while it waits; a caller that disconnects ends the router's invocation, which runs no finalizer). */
const CALLER_GRACE = 3000
const POLL_MAX = 250
/** How long after its call ends a helper agent is deleted (its last invocation has returned by then). */
const REAP_DELAY = 2000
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
const State = Schema.Struct({ key: Schema.String, host: Schema.NullOr(Schema.String), timers: Schema.optional(Schema.Array(PendingTimer)), seq: Schema.optional(Schema.Number), local: Schema.optional(Schema.Array(Schema.String)) })
/** How many wires an agent sent itself one invocation delivers: the rest wait for a wake-up, behind what others sent
 *  meanwhile (an actor driving itself would otherwise hold its agent, and no caller nor timer would reach it). */
const LOCAL_BATCH = 1000
type State = typeof State.Type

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
export const host = <const As extends ReadonlyArray<AnyActorImpl>, const H extends string = never>(options: HostOptions<As, GolemHostServices> & {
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
}, ..._check: HostedTogether<DeclaredRequirements<As> | Relabelled<As>>) => {   // (a loop harness's tool checks; an actor type listed twice is refused when it runs)
  // (a key it does not read is refused: a misspelled `http` or `scope` served no router, decision 286)
  refuseUnknownKeys("host", options, ["actors", "functions", "scope", "http", "cleanup"])
  if (options.cleanup !== undefined && typeof options.cleanup !== "function") throw new Error("host: cleanup is not a function giving Golem's REST API URL and token")
  const prefix = "Shem" + pascal(options.scope ?? "")
  const helper = { call: `${prefix}Call`, fn: `${prefix}Function`, inbox: `${prefix}Inbox`, input: `${prefix}FunctionInput`, reaper: `${prefix}Reaper` }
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
  // two actor types whose Golem agent names are one cannot both be hosted: Golem compares names in kebab-case
  // (counter and Counter, abc and ABC or a-b-c), and an actor type may not take a helper agent's name (call, function,
  // inbox, function-input, http: `Shem<Scope>Call` and the others; adversarial pass 83, Golem refused the component)
  const agentNames = new Map<string, string>()
  for (const h of [helper.call, helper.fn, helper.inbox, helper.input, helper.reaper, `${prefix}Http`]) agentNames.set(kebabName(h), `Shem's helper agent ${h}`)
  for (const name of hosted.keys()) {
    const other = agentNames.get(kebabName(agentName(name)))
    if (other !== undefined) throw new Error(`host: the actor type ${name} has the Golem agent name of ${other.startsWith("Shem's") ? other : `the actor type ${other}`} (${agentName(name)}: Golem compares agent names in kebab-case, ${kebabName(agentName(name))})`)
    agentNames.set(kebabName(agentName(name)), name)
  }
  /** An outside call's key and argument, or what is wrong with them (answered, not a trap). */
  // (an argument left out goes as its Schema writes undefined, as Cloudflare's router sends it: for one whose values
  // include null too, `{"$undefined":true}`, not null, decision 257)
  const prepare = (actor: string, key: string, method: string, argument: string): { readonly key: string; readonly argument: unknown } | { readonly error: string } => {
    // (an actor type not hosted here: no argument at all, which the hosting agent's host writes through its own
    // Schema, decision 258)
    const leftOut = () => { const d = hosted.get(actor); return d && Object.hasOwn(d.methods, method) ? encodeJson(methodOf(d, method).schemas.argument, undefined) : undefined }
    try { return { key: keyOf(actor, key), argument: argument === "" ? leftOut() : JSON.parse(argument) } }
    catch (e) { return { error: `the key or argument does not decode: ${String(e)}` } }
  }
  const keyOf = (actor: string, key: string) => { const d = hosted.get(actor); return d ? canonicalId(d, { actor, key }).key : canonicalKey(key) }
  const functions = (options.functions ?? Layer.empty) as Layer.Layer<unknown>

  /** Perform a host's outgoing wires: triggers, schedules, promise completions. */
  // (a wire to the agent sending it never comes here: Golem refuses an agent's call to itself, so its agent keeps it)
  const flush = (outbox: Outbox): Effect.Effect<void> => Effect.asVoid(flushPlaced(outbox))
  /** The same; what it gives back is the answers due for invocations that could not be sent (each ends interrupted,
   *  for the sender to deliver: its own agent may be the caller). */
  const flushPlaced = (outbox: Outbox): Effect.Effect<Outbox> => Effect.map(Effect.forEach(outbox, ({ to, wire, at }): Effect.Effect<Outbox, unknown, any> => {
    switch (to.kind) {
      case "actor": {
        const def = agentOf(to.actor)
        // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
        const key = respelled(hosted.get(to.actor), to.key)
        return Effect.gen(function* () {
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
        if (wire.t === "call") {
          const worker = yield* ShemFunction.client.get({ handle: wire.handle })
          yield* worker.run.trigger({ wire: toJson(wire) })
          return []
        }
        // a running call is busy (one invocation per agent): what its caller sends, and
        // its interruption, go to the call's input agent, which the worker polls
        if (wire.t !== "element" && wire.t !== "end") return []
        // (a timer is no call: nothing runs to interrupt, nor to send elements to)
        if (to.name === Timer.Sleep.name) return []
        const input = yield* ShemFunctionInput.client.get({ handle: wire.handle })
        if (wire.t === "element") yield* input.push.trigger({ value: toJson(wire.value) })
        else yield* input.cancel.trigger({})
        return []
      }).pipe(Effect.scoped) as Effect.Effect<Outbox, unknown, any>
      case "client": {
        // (an outside caller that cannot be answered, a router's request gone with its promise, is that answer's
        // loss, not the actor's trap)
        const lost = (cause: Cause.Cause<unknown>) => Effect.as(Effect.logError(`an answer to an outside caller could not be delivered: ${Cause.pretty(cause)}`), [] as Outbox)
        const client = fromJson(to.id) as { readonly promise: unknown; readonly inbox: string; readonly inboxType: string }
        if (wire.t === "end") return Effect.as(Agents.Promises.complete(client.promise as never, bytes(toJson(wire))), [] as Outbox).pipe(Effect.catchCause(lost))
        if (wire.t !== "element") return Effect.succeed([])
        // an element: pushed to the call's inbox agent, in order (triggers from one sender queue in order)
        return Effect.gen(function* () {
          const inbox = yield* inboxOf(client.inboxType).client.get({ handle: client.inbox })
          yield* inbox.push.trigger({ value: toJson(wire.value) })
          return [] as Outbox
        }).pipe(Effect.scoped) as Effect.Effect<Outbox, unknown, any>
      }
      case "void": return Effect.succeed([])
    }
  }), (xs) => xs.flat()).pipe(Effect.orDie) as unknown as Effect.Effect<Outbox>

  for (const impl of options.actors) {
    const name = impl.definition.name
    const def = actorAgent(name, impl.definition.description).implement({
      init: ({ key }: { key: string }) => Ref.make<State>({ key, host: null }),
      methods: (state: Ref.Ref<State>) => {
      // a wake-up at a timer's millisecond: the agent fires, then, every timer due, by time then arrival
      const wake = (at: number) => Effect.scoped(Effect.gen(function* () {
        const me = yield* agentOf(name)!.client.get({ key: agentKey(name, (yield* Ref.get(state)).key) })
        yield* me.deliver.schedule(Math.max(Math.ceil(at), 0), { wire: JSON.stringify({ t: "~tick" }) })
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
      const deliverAll = (wires: ReadonlyArray<string>) => Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const local: Array<string> = [...(s0.local ?? [])]
        if (local.length > 0) yield* Ref.set(state, { ...s0, local: [] })
        for (const w of wires) yield* deliverOne(w, local)
        for (let n = 0; local.length > 0; n++) {
          if (n >= LOCAL_BATCH) {
            yield* Ref.update(state, (s) => ({ ...s, local }))
            return yield* wake(Date.now())
          }
          yield* deliverOne(local.shift()!, local)
        }
      })
      const enqueue = (at: number, wire: string) => Effect.gen(function* () {
        const s0 = yield* Ref.get(state)
        const seq = (s0.seq ?? 0) + 1
        yield* Ref.set(state, { ...s0, seq, timers: [...(s0.timers ?? []), { at, seq, wire }] })
        yield* wake(at)
      })
      /** One wire through the host; what it sends this agent itself is kept: a timer enqueued, any other wire
       *  queued in `local`, delivered once this one is done (Golem refuses an agent's call to itself). */
      const deliverOne = (wire: string, local: Array<string>) => Effect.gen(function* () {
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
            if (s.host === null && canonical !== s.key) { yield* flush([{ to: { kind: "actor", actor: name, key: canonical }, wire: w }]); return }
            if (s.host === null && !s.key.startsWith("arg:") && w.t !== "init") {
              // a created id never created: as on every provider, nothing comes to exist and its caller hears interruption
              transport.defect(`no actor ${name}/${s.key}`)
              if (w.t === "invoke") yield* send([{ to: w.replyTo, wire: { t: "end", handle: w.handle, exit: { _tag: "Interrupt" }, toCaller: true } }], local)
              return
            }
            const host = s.host !== null
              ? ActorHost.restore(impl as never, id as never, transport, JSON.parse(s.host) as HostSnapshot)
              : ActorHost.start(impl as never, id as never, transport, w.t === "init" ? w.argument : undefined)
            host.receive(w)
            snapshot = JSON.stringify(host.snapshot())
          } catch (e) {
            transport.defect(`${name}/${s.key}: a wire could not be handled, and was dropped: ${String(e)}`)
            // (one that did not even parse: read as plain JSON, so an invocation is still answered)
            if (w === undefined) { try { w = JSON.parse(wire) as Wire } catch { /* nothing to answer */ } }
            // a dropped invocation (its actor could not start, say) still answers: its caller hears interruption
            if (w?.t === "invoke") yield* send([{ to: w.replyTo, wire: { t: "end", handle: w.handle, exit: { _tag: "Interrupt" }, toCaller: true } }], local)
            return
          }
          yield* Ref.set(state, { ...s, host: snapshot })
          yield* send(outbox, local)
        })
      return {
        deliver: ({ wire: given }: { wire: string }) => Effect.gen(function* () {
          let wire = given
          let control: { readonly t?: unknown; readonly key?: unknown; readonly wire?: unknown } | undefined
          try { control = JSON.parse(wire) as typeof control } catch { control = undefined }
          // a wire to an agent keyed by its actor's key's hash, carrying that key: the agent keeps it, and the wire goes on
          if (control?.t === "~keyed" && typeof control.key === "string" && typeof control.wire === "string") {
            const s0 = yield* Ref.get(state)
            // (only the key the agent's own is the hash of: a forged one is not taken)
            if (s0.key !== control.key && s0.host === null && s0.key.startsWith("h:") && agentKey(name, control.key) === s0.key) yield* Ref.set(state, { ...s0, key: control.key })
            wire = control.wire
            try { control = JSON.parse(wire) as typeof control } catch { control = undefined }
          }
          if (control?.t === "~tick") {
            const s0 = yield* Ref.get(state)
            const now = Date.now()
            const due = (s0.timers ?? []).filter((t) => Math.ceil(t.at) <= now).sort((a, b) => a.at - b.at || a.seq - b.seq)
            const rest = (s0.timers ?? []).filter((t) => !due.includes(t))
            yield* Ref.set(state, { ...s0, timers: rest })
            // (a wake-up that came early fires nothing: another, for the earliest left)
            if (due.length === 0 && rest.length > 0) yield* wake(Math.max(Math.min(...rest.map((t) => t.at)), now + 1))
            return yield* deliverAll(due.map((t) => t.wire))
          }
          return yield* deliverAll([wire])
        })
      }
      },
      snapshot: Snapshot.ref<State>()
    } as never)
    agents.set(name, def)
    streaming.set(name, new Set(Object.entries(impl.definition.methods as Record<string, { schemas: { emits: Schema.Top } }>)
      .filter(([, m]) => m.schemas.emits.ast._tag !== "Never").map(([k]) => k)))
  }

  /**
   * Deletes helper agents whose call has ended, through Golem's REST API
   * (`cleanup`): Golem has no host call that deletes an agent. Each deletion
   * is scheduled `REAP_DELAY` after the call ends, when the helper's last
   * invocation has returned; one that fails (the API unreachable, say) is
   * retried. An ephemeral agent too leaves a record behind (each router
   * request's, each reaper's), so the reaper deletes itself last.
   */
  const Reaper: any = defineAgent({
    name: helper.reaper,
    description: "Deletes the helper agents of a Shem call that has ended",
    mode: "ephemeral",
    id: {},
    methods: { reap: method({ input: { names: Schema.Array(Schema.String), attempt: Schema.Number }, success: Schema.Void }) }
  }).implement({
    init: () => Effect.void,
    methods: () => ({
      reap: ({ names, attempt }: { names: ReadonlyArray<string>; attempt: number }) => Effect.gen(function* () {
        const api = options.cleanup?.()
        if (api === undefined) return
        // (this component's: the helpers it deletes are its own; Golem gives each agent its component and agent ids)
        const component = process.env.GOLEM_COMPONENT_ID, self = process.env.GOLEM_AGENT_ID
        const remove = (name: string) => Effect.promise(() => fetch(`${api.url.replace(/\/+$/, "")}/v1/components/${component}/workers/${encodeURIComponent(name)}`, {
          method: "DELETE", headers: { authorization: `Bearer ${api.token}` }
        }).then(async (r) => { await r.text(); return r.status }, () => 0))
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
      }).pipe(Effect.orDie)
    })
  } as never)
  /** Delete these helper agents (Golem agent ids) once their last invocation has returned. */
  const reap = (names: ReadonlyArray<string>, attempt = 0): Effect.Effect<void> => options.cleanup === undefined ? Effect.void
    : Effect.scoped(Effect.flatMap(Reaper.client.newPhantom({}), (c: any) => c.reap.schedule(Date.now() + REAP_DELAY * (attempt + 1), { names, attempt }))).pipe(
      Effect.catchCause((cause) => Effect.logError(`could not schedule the deletion of ${names.join(", ")}: ${Cause.pretty(cause)}`))) as Effect.Effect<void>

  /**
   * The provider a function implementation sees in its worker agent (ticket 14). A function's `triggerAt`
   * (`Fn.client(F).triggerAt`) is kept as a Golem scheduled invocation of a new worker agent, which runs the call, at
   * its time, through the implementation its caller saw (by its place among those the worker built, `built`: each
   * worker builds the same Layer), with its key; Golem keeps the schedule and the worker until the call has ended, as
   * memory and SQLite keep it in their store. The rest of the client API is not offered inside a worker agent.
   */
  const workerProvider = (built: Array<FunctionService>): ShemProvider.Provider => {
    const no = (what: string) => Effect.die(new Error(`a function running in a Golem worker agent cannot ${what}: only a function's triggerAt is offered there`))
    return {
      platform: "golem",
      host: () => no("host actors"),
      register: () => no("register functions"),
      start: () => no("start or create actors"),
      client: () => (() => no("call actors")) as never,
      call: () => no("call functions through a provider") as never,
      registry: no("list what is offered"),
      resolve: () => no("resolve definitions"),
      submit: () => no("submit invocations"),
      attach: () => no("attach to invocations"),
      trigger: () => no("trigger actors"),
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
        const call = fromJson(wire) as Extract<Wire, { t: "call" }> & { readonly implementation?: number }
        const triggered = call.implementation !== undefined
        // each call is its own durable worker agent, so its Layer is built per call, over the worker's provider (which
        // keeps a `triggerAt` its implementation makes, and learns each implementation built)
        const built: Array<FunctionService> = []
        const ctx = yield* Layer.build(Layer.provide(functions, Layer.succeed(ShemProvider.ShemProvider, workerProvider(built))))
        // (a name implemented from another definition than these actors request is not hosted: as `host` refuses it; a
        // triggered call runs the implementation its caller saw)
        const other = triggered ? undefined : otherFunctions(options.actors as never, ctx as Context.Context<never>).get(call.name)
        if (other !== undefined) yield* Effect.logError(other)
        const seen = triggered ? built[call.implementation!] : undefined
        const f = other !== undefined ? undefined
          : seen?.definition.name === call.name ? seen
          : Option.getOrUndefined(Context.getOption(ctx as Context.Context<never>, fnKey(call.name))) ?? (triggered ? [...built].reverse().find((g) => g.definition.name === call.name) : undefined)
        // elements (a streaming function's) and the end are triggered back as they come (a triggered call's go nowhere:
        // a failure is logged, as one run in its caller's process was)
        const input = callInput()
        const answer = (w: Wire) => triggered && w.t === "end" && w.exit?._tag === "Failure" ? Effect.logWarning(`a triggered call of ${call.name} failed`, w.exit.error) : flush([{ to: call.replyTo, wire: w }])
        const run = executeCall(f, call, answer, (m) => { Effect.runSync(Effect.logError(m)) }, input)
        const policy = f?.definition.meta?.golem?.retry
        // under the definition's Golem retry policy, if any (the dispatcher provides Golem's RetryClient)
        const running = yield* Effect.forkChild(policy ? Effect.orDie(Retry.withPolicy(policy, run)) : run)
        // meanwhile: the call's input agent, for elements its caller sends and for interruption
        // (polled every 50 ms while things arrive, backing off to a second when nothing
        // does: each poll is a durable host call, recorded in the worker's oplog)
        const poll = Effect.gen(function* () {
          let from = 0
          let wait = 50
          while (true) {
            yield* Effect.sleep(wait)
            const sent = (yield* Effect.scoped(Effect.flatMap(ShemFunctionInput.client.get({ handle: call.handle }), (c: any) => c.read({ from })))) as { elements: ReadonlyArray<string>; cancelled: boolean }
            for (const e of sent.elements) input.offer(fromJson(e))
            from += sent.elements.length
            if (sent.cancelled) return yield* Fiber.interrupt(running)
            wait = sent.elements.length > 0 ? 50 : Math.min(1000, wait * 2)
          }
        })
        const poller = yield* Effect.forkChild(poll)
        const exit = yield* Fiber.await(running)
        yield* Fiber.interrupt(poller)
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
      cancel: method({ input: {}, success: Schema.Void }),
      read: method({ input: { from: Schema.Number }, success: Schema.Struct({ elements: Schema.Array(Schema.String), cancelled: Schema.Boolean }) })
    }
  }).implement({
    init: () => Ref.make<{ readonly elements: ReadonlyArray<string>; readonly cancelled: boolean }>({ elements: [], cancelled: false }),
    methods: (st: Ref.Ref<{ readonly elements: ReadonlyArray<string>; readonly cancelled: boolean }>) => ({
      push: ({ value }: { value: string }) => Ref.update(st, (x) => ({ ...x, elements: [...x.elements, value] })),
      cancel: () => Ref.update(st, (x) => ({ ...x, cancelled: true })),
      read: ({ from }: { from: number }) => Effect.map(Ref.get(st), (x) => ({ elements: x.elements.slice(from), cancelled: x.cancelled }))
    })
  } as never)

  /** An external call's elements, in order, readable while the call runs (`read({ from })`) and collected by the
   *  waiter at the end; for a router's call, the watch on its caller too: the router polls (`poll`) while it waits,
   *  and a caller gone (no poll for `CALLER_GRACE`: a disconnected request ends the router's invocation without
   *  running a finalizer) has its invocation interrupted, as `Http.handler` interrupts an aborted request's. Once its
   *  caller has the end (`close`), or is gone and its invocation interrupted, it has itself deleted. */
  const ShemInbox: any = inboxOf(helper.inbox).implement({
    init: ({ handle }: { handle: string }) => Ref.make<InboxState>({ handle, elements: [], lastPoll: 0, watch: null, armed: false, interrupted: false, closed: false, checks: 0 }),
    methods: (st: Ref.Ref<InboxState>) => {
      // (the watch's next look, scheduled: only the first poll and `check` schedule one, so at most one is pending, and
      // the agent is deleted only from a check, with none pending: a check pending on a deleted agent would remake it)
      const look = (at: number) => Effect.scoped(Effect.gen(function* () {
        const me = yield* ShemInbox.client.get({ handle: (yield* Ref.get(st)).handle })
        yield* me.check.schedule(Math.ceil(at), {})
      }))
      return {
        push: ({ value }: { value: string }) => Ref.update(st, (x) => ({ ...x, elements: [...x.elements, value] })),
        read: ({ from }: { from: number }) => Effect.map(Ref.get(st), (x) => x.elements.slice(from)),
        poll: ({ from, actor, key, router }: { from: number; actor: string; key: string; router: string }) => Effect.gen(function* () {
          const now = Date.now()
          const before = yield* Ref.getAndUpdate(st, (x) => ({ ...x, lastPoll: now, watch: { actor, key, router }, armed: true }))
          if (!before.armed) yield* look(now + CALLER_GRACE)
          return before.elements.slice(from)
        }).pipe(Effect.orDie),
        close: () => Ref.update(st, (x) => ({ ...x, closed: true })),
        // (a submitted invocation's record, made before its invocation is sent; its end, from its keeper, once it is in)
        keep: ({ actor, key, method: m }: { actor: string; key: string; method: string }) => Ref.update(st, (x) => x.kept ? x : { ...x, kept: { actor, key, method: m } }),
        finish: ({ value }: { value: string }) => Ref.update(st, (x) => x.end ? x : { ...x, end: value }),
        // (each look of a re-attached caller says it is still there: one gone, `check` interrupts its invocation, as a
        // caller re-attached by receipt that goes away interrupts it on memory)
        // (only a caller of the record's actor type and method is watched: another's is no caller of this invocation)
        attach: ({ from, router, actor, method: m }: { from: number; router: string; actor: string; method: string }) => Effect.gen(function* () {
          const now = Date.now()
          const watched = (x: InboxState) => x.kept && x.kept.actor === actor && x.kept.method === m && router !== ""
          const before = yield* Ref.getAndUpdate(st, (x) => watched(x) ? { ...x, watchers: { ...x.watchers, [router]: now }, armed: true } : x)
          if (watched(before) && !before.armed) yield* look(now + CALLER_GRACE)
          return { kept: before.kept ?? null, elements: before.elements.slice(from), end: before.end ?? null }
        }).pipe(Effect.orDie),
        leave: ({ router }: { router: string }) => Ref.update(st, (x) => ({ ...x, watchers: Object.fromEntries(Object.entries(x.watchers ?? {}).filter(([r]) => r !== router)) })),
        check: () => Effect.gen(function* () {
          const x = yield* Ref.updateAndGet(st, (y) => ({ ...y, checks: y.checks + 1 }))
          const now = Date.now()
          if (x.kept) {
            // a submitted invocation's record is kept (never deleted); its re-attached callers that stopped looking are
            // gone: their invocation is interrupted, and their routers' agents deleted
            const gone = Object.entries(x.watchers ?? {}).filter(([, t]) => now - t >= CALLER_GRACE).map(([r]) => r)
            const left = Object.keys(x.watchers ?? {}).filter((r) => !gone.includes(r))
            yield* Ref.update(st, (y) => ({ ...y, watchers: Object.fromEntries(Object.entries(y.watchers ?? {}).filter(([r]) => !gone.includes(r))), armed: left.length > 0 }))
            if (gone.length > 0) {
              yield* interrupt(x.kept.actor, x.kept.key, x.handle)
              yield* reap(gone)
            }
            if (left.length > 0) yield* look(now + CALLER_GRACE / 2)
            return
          }
          const gone = now - x.lastPoll >= CALLER_GRACE
          // over (its caller has the end, or is gone and its invocation was interrupted a look ago, so what it pushed
          // meanwhile is in; or a check that found no call, on an agent remade by one): deleted, no look scheduled
          // (a router gone without its finalizer is deleted with it)
          if (x.watch === null || x.closed) return yield* reap([agentIdText(helper.inbox, x.handle)])
          if (x.interrupted) return yield* reap([agentIdText(helper.inbox, x.handle), ...(x.watch.router === "" ? [] : [x.watch.router])])
          if (gone && !x.interrupted) {
            // the caller went away: its invocation is interrupted, as an aborted request's is
            yield* Ref.update(st, (y) => ({ ...y, interrupted: true }))
            yield* interrupt(x.watch.actor, x.watch.key, x.handle)
          }
          yield* look(now + CALLER_GRACE / 2)
        }).pipe(Effect.orDie)
      }
    }
  } as never)
  /** Send a wire to an actor, from outside it (a trigger of its agent's `deliver`). */
  const sendWire = (actor: string, key: string, wire: Wire): Effect.Effect<void, unknown> => Effect.scoped(Effect.gen(function* () {
    const target = yield* agentOf(actor).client.get({ key: agentKey(actor, key) })
    yield* target.deliver.trigger({ wire: wireTo(actor, key, toJson(wire)) })
  })) as Effect.Effect<void, unknown>
  /** Interrupt an invocation an outside caller made (its caller went away). */
  const interrupt = (actor: string, key: string, handle: string): Effect.Effect<void> => sendWire(actor, key, { t: "end", handle, toCaller: false }).pipe(Effect.catchCause((cause) => Effect.logError(`could not interrupt ${actor}/${key}'s ${handle}: ${Cause.pretty(cause)}`))) as Effect.Effect<void>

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
        const replyTo = { kind: "client", id: toJson({ promise, inbox: handle, inboxType: helper.inbox }) }
        yield* Effect.scoped(Effect.flatMap(def.client.get({ key: agentKey(actor, key) }), (target: any) =>
          target.deliver.trigger({ wire: wireTo(actor, key, toJson({ t: "invoke", handle, method: m, argument: request.argument, key: Idempotency.derive(handle, toJson(promise)), replyTo })) })))
        // the end, awaited aside; meanwhile the inbox is read for new elements
        const ended = yield* Deferred.make<string>()
        yield* Effect.forkDetach(Effect.flatMap(Agents.Promises.await(promise), (b) => Deferred.succeed(ended, text(b))))
        const read = (from: number) => Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle }), (c: any) => c.read({ from }))) as Effect.Effect<ReadonlyArray<string>>
        const lines = (es: ReadonlyArray<string>) => Stream.fromIterable(es.map((e) => JSON.stringify({ element: fromJson(e) })))
        const loop = (from: number): Stream.Stream<string> => Stream.unwrap(Effect.gen(function* () {
          const done = yield* Deferred.isDone(ended)          // checked before reading: a read after the end sees every element
          const es = yield* read(from)
          if (done) {
            const end = fromJson(yield* Deferred.await(ended)) as Extract<Wire, { t: "end" }>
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
        const target = yield* def.client.get({ key: agentKey(actor, key) })
        const replyTo = { kind: "client", id: toJson({ promise, inbox: handle, inboxType: helper.inbox }) }
        yield* target.deliver.trigger({ wire: wireTo(actor, key, toJson({ t: "invoke", handle, method: m, argument: request.argument, key: Idempotency.derive(handle, toJson(promise)), replyTo })) })
        const end = fromJson(text(yield* Agents.Promises.await(promise))) as Extract<Wire, { t: "end" }>
        const exit = end.exit ?? { _tag: "Interrupt" }
        // answered: this waiter and the inbox (if the call had one) are deleted once this invocation has returned
        yield* reap([agentIdText(helper.call, self), agentIdText(helper.inbox, handle)])
        // whether the method streams is known for actor types hosted here; for others, look
        const known = streaming.get(actor)
        if (known && !known.has(m)) return JSON.stringify(exit)
        // its elements, read after the pushes that preceded the end
        const inbox = yield* ShemInbox.client.get({ handle })
        const elements = (yield* inbox.read({ from: 0 })) as ReadonlyArray<string>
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
    const httpEnd = (exit: { _tag: string; value?: unknown; error?: unknown }) =>
      exit._tag === "Success" ? { result: exit.value } : exit._tag === "Failure" ? { error: exit.error } : { interrupted: true as const }
    type MethodSchemas = { readonly argument: Schema.Top; readonly receives: Schema.Top }
    /** A method's argument (JSON text, empty for none) refused as Http.handler refuses it, or nothing. */
    const argumentRefused = (sc: MethodSchemas | undefined, m: string, argument: string) => {
      if (!sc) return undefined
      const none = takesNothingOf(sc.argument)
      if (none && argument.trim() !== "" && argument.trim() !== "null") return respond(400, { error: `${m} takes no argument` })
      // an empty body is no argument, which the Schema decides about (as Http.handler does)
      try { if (!none && !(argument.trim() === "" && mayBeLeftOut(sc.argument))) decodeJson(sc.argument, argument.trim() === "" ? undefined : JSON.parse(argument)) } catch { return respond(400, { error: "the argument does not match the method's Schema" }) }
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
     * An invocation answered to its HTTP caller as Http.handler answers: its end awaited (the promise it completes), its
     * elements polled from its inbox (`poll`, each poll also telling the inbox its caller is still there), as JSON, or
     * as NDJSON with each element as it comes for a method that streams or receives (`streams`; a method of an actor type not
     * hosted here, `known` false: once its first element says so). `close` once the caller has the end; `stop` when it
     * goes away first (its response's stream dropped).
     */
    const answering = (o: {
      readonly poll: (from: number) => Effect.Effect<{ readonly elements: ReadonlyArray<string>; readonly end: string | null }>
      readonly close: Effect.Effect<void>
      readonly stop: Effect.Effect<void>
      readonly streams: boolean
      readonly known: boolean
    }) => Effect.gen(function* () {
      const poll = o.poll
      const endOf = (end: string) => httpEnd((fromJson(end) as Extract<Wire, { t: "end" }>).exit ?? { _tag: "Interrupt" })
      // polled every 25 ms while things arrive, backing off to `POLL_MAX` when nothing does
      const next = (wait: number, got: boolean) => got ? 25 : Math.min(POLL_MAX, wait * 2)
      // until there is an element or the end (another component's method: its first element says it streams)
      let from = 0, wait = 25
      let first = yield* poll(0)
      while (!o.streams && first.end === null && (o.known || first.elements.length === 0)) {
        yield* Effect.sleep(wait)
        first = yield* poll(0)
        wait = next(wait, false)
      }
      if (!o.streams && first.elements.length === 0 && first.end !== null) {
        yield* o.close
        const end = endOf(first.end)
        return "result" in end ? respond(200, end.result ?? null) : "error" in end ? respond(422, end) : respond(409, end)
      }
      // NDJSON, as Http.handler streams: each element as it arrives, then the end
      const line = (v: unknown) => Stream.fromIterable(pieces(JSON.stringify(v) + "\n"))
      const lines = (es: ReadonlyArray<string>) => Stream.flatMap(Stream.fromIterable(es), (e) => line({ element: fromJson(e) }))
      let ended = false
      const loop = (got: { readonly elements: ReadonlyArray<string>; readonly end: string | null }): Stream.Stream<Uint8Array> => Stream.unwrap(Effect.gen(function* () {
        from += got.elements.length
        if (got.end !== null) {
          ended = true
          yield* o.close
          return Stream.concat(lines(got.elements), line(endOf(got.end)))
        }
        if (got.elements.length === 0) yield* Effect.sleep(wait)
        wait = next(wait, got.elements.length > 0)
        return Stream.concat(lines(got.elements), Stream.unwrap(Effect.map(poll(from), loop)))
      }))
      // a caller that goes away (the response's stream fails or is dropped) interrupts the invocation at once
      const body = Stream.onExit(loop(first), () => ended ? Effect.void : o.stop)
      return HttpServerResponse.stream(body, { status: 200, contentType: "application/x-ndjson" })
    })
    /** The interrupted end of a call that is no invocation (a receipt never submitted), answered as Http.handler does. */
    const interrupted = (ndjson: boolean) => ndjson
      ? HttpServerResponse.stream(Stream.fromIterable(pieces(JSON.stringify({ interrupted: true }) + "\n")), { status: 200, contentType: "application/x-ndjson" })
      : respond(409, { interrupted: true })
    const route = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      // this request's router agent (Golem keeps an ephemeral agent's record too) is deleted once it has answered
      // (its request's scope closes when the response is consumed; a request whose caller goes away ends without it,
      // and its call's inbox deletes it)
      const router = process.env.GOLEM_AGENT_ID
      if (router !== undefined) yield* Effect.addFinalizer(() => reap([router]))
      if (request.method !== "POST") return respond(405, { error: "use POST /<actor>/<key>/<method>, /<actor> or /<actor>/<key>/<method>/receipts[/<handle>]" })
      let parts: Array<string>
      try { parts = new URL(request.url, "http://shem").pathname.split("/").filter(Boolean).map(decodeURIComponent); if (parts.length >= 3 && parts.length <= 5) parts[1] = keyOfSegment(parts[1]!) } catch { return respond(400, { error: "the path is not URI-encoded" }) }
      // ---- POST /<actor>: an actor of the type created, its argument the constructor's; answered its key (ticket 15)
      if (parts.length === 1) {
        const actor = parts[0]!
        const d = hosted.get(actor)
        // (an actor type not hosted here whose agent name is a hosted type's names that agent, not itself)
        if (!d && agentNames.has(kebabName(agentName(actor)))) return respond(404, { error: "no such actor" })
        const body = yield* request.text
        let given: unknown
        try { given = body === "" ? undefined : JSON.parse(body) } catch { return respond(400, { error: "the body is not JSON" }) }
        // (the constructor's argument as its wire carries it, encoded: checked against the definition hosted here; for
        // another component's actor type, as sent, which its own agent decodes)
        let argument: unknown = given
        if (d) {
          const ctor = d.constructorSchema as Schema.Top
          const none = takesNothingOf(ctor)
          if (given !== undefined && given !== null && none) return respond(400, { error: `the actor ${actor}'s constructor takes no argument` })
          try { argument = none ? undefined : given === undefined && mayBeLeftOut(ctor) ? encodeJson(ctor, undefined) : (decodeJson(ctor, given), given) }
          catch { return respond(400, { error: "the argument does not match the actor's constructor" }) }
        }
        // a created id, as an actor's creation makes one: its agent starts the actor from this first wire
        const key = `create:${Idempotency.fresh()}`
        const sent = yield* Effect.exit(sendWire(actor, key, { t: "init", argument }))
        // (an actor type no component hosts cannot be reached: 404, as Http.handler answers)
        if (sent._tag === "Failure") { if (!d) return respond(404, { error: "no such actor" }); return yield* Effect.die(sent.cause) }
        return respond(200, { key })
      }
      const [actor, key, m, receipts, handle] = parts
      if (parts.length < 3 || parts.length > 5 || !actor || key === undefined || !m || (parts.length > 3 && receipts !== "receipts") || (parts.length === 5 && !handle)) return respond(404, { error: "no such actor method" })
      const d = hosted.get(actor)
      // an actor type not hosted here whose agent name is a hosted type's (Counter, counter) names that agent, not itself
      if (!d && agentNames.has(kebabName(agentName(actor)))) return respond(404, { error: "no such actor method" })
      // a method is one the definition declares (not one of Object's: "constructor", "__proto__")
      if (d && !Object.hasOwn(d.methods, m)) return respond(404, { error: "no such actor method" })
      const sc = d ? (d.methods as Record<string, { schemas: MethodSchemas }>)[m]!.schemas : undefined
      // a method that receives takes the elements its caller sends as an NDJSON body, read as it arrives (another
      // component's method: when the body says it is NDJSON)
      const receives = sc ? sc.receives.ast._tag !== "Never" : /^application\/x-ndjson\b/i.test(request.headers["content-type"] ?? "")
      const streams = streaming.get(actor)?.has(m) ?? false

      // ---- POST /<actor>/<key>/<method>/receipts: submitted, its outcome kept for its receipt; answered the receipt
      // once kept (ticket 15). Its argument is a call's (a method that receives is sent its elements by a re-attach).
      if (parts.length === 4) {
        const argument = yield* request.text
        const refused = argumentRefused(sc, m, argument)
        if (refused) return refused
        const prepared = prepare(actor, key, m, argument)
        if ("error" in prepared) return respond(400, prepared)
        // the record: the call's inbox, kept (never deleted), made before the invocation is sent; its end completes a
        // promise of the call's keeper (a waiter agent), which hands it to the record once it comes
        const kept = `rc-${Idempotency.fresh()}`
        const keeper = (yield* ShemCall.client.get({ handle: kept })) as any
        const promise = (yield* keeper.open({})) as string
        yield* Effect.flatMap(ShemInbox.client.get({ handle: kept }), (c: any) => c.keep({ actor, key: prepared.key, method: m }))
        const replyTo: Address = { kind: "client", id: toJson({ promise: fromJson(promise), inbox: kept, inboxType: helper.inbox }) }
        const invoked = yield* Effect.exit(sendWire(actor, prepared.key, { t: "invoke", handle: kept, method: m, argument: prepared.argument, key: request.headers["idempotency-key"] ?? Idempotency.fresh(), replyTo }))
        if (invoked._tag === "Failure") {
          yield* reap([agentIdText(helper.call, kept), agentIdText(helper.inbox, kept)])
          if (!d) return respond(404, { error: "no such actor method" })
          return yield* Effect.die(invoked.cause)
        }
        yield* keeper.keep.trigger({ promise, inbox: kept })
        return respond(202, { actor: { actor, key: prepared.key }, method: m, handle: kept })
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
        // what the re-attached caller sends goes to the invocation, in order
        if (receives) yield* pumpLines(request, (o, line) => Object.hasOwn(o, "element")
          ? Effect.orDie(sendWire(record.actor, record.key, { t: "element", handle: h, value: o.element, toCaller: false }))
          : Effect.fail(`a body line is not an element: ${line.slice(0, 200)}`), (why) => Effect.logError(`${actor}.${m}: the body stopped: ${why}`))
        return yield* answering({
          // (the record holds the elements and the end, together: an end it has comes after every element)
          poll: look,
          close: Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: h }), (c: any) => c.leave.trigger({ router: router ?? "" }))).pipe(Effect.ignore) as Effect.Effect<void>,
          stop: interrupt(record.actor, record.key, h),
          streams: streams || receives, known: d !== undefined
        })
      }

      // ---- POST /<actor>/<key>/<method>: a call
      // a method that receives takes its argument and the elements its caller sends as an NDJSON body, read as it
      // arrives: a line `{"argument": ...}` first (none: no argument), then a line `{"element": ...}` per element
      const sent = yield* Deferred.make<void>()
      const opening = yield* Deferred.make<{ readonly text: string } | { readonly error: string }>()
      let argument: string
      if (!receives) argument = yield* request.text
      else {
        // the first line an argument (or not), each element sent to the invocation once it is sent, in order (triggers
        // from one sender arrive in order)
        let firstLine = true
        yield* pumpLines(request, (o, line) => Effect.gen(function* () {
          if (firstLine) {
            firstLine = false
            if (Object.hasOwn(o, "argument")) return yield* Deferred.succeed(opening, { text: o.argument === undefined ? "" : JSON.stringify(o.argument) })
            yield* Deferred.succeed(opening, { text: "" })
          }
          if (!Object.hasOwn(o, "element")) return yield* Effect.fail(`a body line after the first is not an element: ${line.slice(0, 200)}`)
          yield* Deferred.await(sent)
          yield* Effect.orDie(sendWire(actor, invocation.key, { t: "element", handle: invocation.handle, value: o.element, toCaller: false }))
        }), (why) => Effect.andThen(Deferred.succeed(opening, { error: `the body is not NDJSON of an argument and elements: ${why}` }),
          Effect.logError(`${actor}.${m}: the body stopped: ${why}`)), Deferred.succeed(opening, { text: "" }))
        // (a body that ends with no line: no argument)
        const opened = yield* Deferred.await(opening)
        if ("error" in opened) return respond(400, { error: opened.error })
        argument = opened.text
      }
      const refused = argumentRefused(sc, m, argument)
      if (refused) return refused
      const prepared = prepare(actor, key, m, argument)
      if ("error" in prepared) return respond(400, prepared)           // a key or argument that does not decode
      // the caller's idempotency key becomes the invocation's (with none, a fresh one), as Http.handler has it
      const invocation = { handle: `http-${Idempotency.fresh()}`, key: prepared.key, idempotencyKey: request.headers["idempotency-key"] ?? Idempotency.fresh() }
      // the invocation, answered as a waiter's is: its end completes a promise this request awaits, its elements go to
      // the call's inbox, which this request polls (a durable agent's stream does not pass to a router)
      const promise = yield* Agents.Promises.create
      const replyTo: Address = { kind: "client", id: toJson({ promise, inbox: invocation.handle, inboxType: helper.inbox }) }
      const invoked = yield* Effect.exit(sendWire(actor, prepared.key, { t: "invoke", handle: invocation.handle, method: m, argument: prepared.argument, key: invocation.idempotencyKey, replyTo }))
      // (an actor type no component hosts cannot be reached: 404, as Http.handler answers, not the agent's failure)
      if (invoked._tag === "Failure") { if (!d) return respond(404, { error: "no such actor method" }); return yield* Effect.die(invoked.cause) }
      yield* Deferred.succeed(sent, undefined)
      const theEnd = yield* Deferred.make<string>()
      yield* Effect.forkScoped(Effect.flatMap(Agents.Promises.await(promise), (b) => Deferred.succeed(theEnd, text(b))))
      return yield* answering({
        // the elements from an offset, and the end if it has come (looked at before the inbox is: a poll after the end
        // sees every element, pushed before it)
        poll: (from) => Effect.gen(function* () {
          const done = yield* Deferred.isDone(theEnd)
          const elements = (yield* Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: invocation.handle }), (c: any) =>
            c.poll({ from, actor, key: prepared.key, router: router ?? "" })))) as ReadonlyArray<string>
          return { elements, end: done ? yield* Deferred.await(theEnd) : null }
        }) as Effect.Effect<{ readonly elements: ReadonlyArray<string>; readonly end: string | null }>,
        // (the inbox is closed once its caller has the end; one gone is not closed: the inbox keeps watching, and is
        // deleted once the interrupted invocation's end is in)
        close: Effect.scoped(Effect.flatMap(ShemInbox.client.get({ handle: invocation.handle }), (c: any) => c.close.trigger({}))).pipe(Effect.ignore) as Effect.Effect<void>,
        stop: interrupt(actor, prepared.key, invocation.handle),
        streams: streams || receives, known: d !== undefined
      })
    }).pipe(Effect.orDie)   // in the request's scope, which lasts until the response (a stream) is consumed
    HttpRouter.define(`${prefix}Http`, { mount: Http.mount(options.http as string) }).implement(
      Routes.toHttpEffect(Routes.add("*", "/*", route) as never) as never)
  }

  return { agentName, helper }
}
