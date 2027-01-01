/**
 * The inspection routes' shared parts (decision 496, tickets 65 to 71): which `GET`s are inspection routes, the gate's
 * refusal, the 501 a provider that cannot serve one answers, and the listing's page (ticket 65). Every router uses
 * these, so they answer alike: `Http.handler` (memory, SQLite, and the Cluster and Cloudflare routers, which run it), and
 * Golem's router, which answers the same routes itself.
 *
 * The gate: every router runs `inspectionGate` before it reads anything else of an inspection route (`Http.handler`,
 * and Golem's router, whose order scripts/inspection-gate.mjs in shem-golem checks): 401 for a request its
 * `inspection` verifier refuses; without one, 403 `NOT_ENABLED`. Call routes (`POST`, the cancels of tickets 70 and 71
 * among them) never pass through it. test/inspection-gate.ts sends every route class a request without credentials.
 *
 * To add an inspection route (tickets 66 to 69): a case in `InspectionPath` and in `inspectionPath`, and its answer in
 * each router's inspection handler (`Http.handler`'s `inspect`, Golem's `inspectionRoute`), with a provider capability
 * where the router needs one (`Provider.list` for ticket 65, `Provider.inspect` for 66); a provider without the
 * capability answers `unsupported`.
 *
 * Nothing here is Node's: Golem and Cloudflare bundle it.
 */
import { Effect } from "effect"
import type { SystemStore } from "./local.js"
import { keyOfSegment } from "./path.js"
import { timerRefOf, type TimerRef } from "./timers.js"

/** An inspection route a `GET` names, or none (`undefined`: the request is no inspection route, 405 as before). */
export type InspectionPath =
  /** `GET /<actor>?limit=<n>&after=<cursor>`: the actor type's live actors (ticket 65) */
  | { readonly _tag: "Actors"; readonly actor: string }
  /** `GET /<actor>?methods`: the actor type's methods, each with its argument's and result's JSON Schemas, from its
   *  definition (ticket 459: `methodsBody`); the query's other parameters are not read. Not `/fn?methods`: `fn` names
   *  no actor type (404, as for any type the router does not serve). */
  | { readonly _tag: "Methods"; readonly actor: string }
  /** `GET /<actor>?modes`: the actor type's modes and the moves its `next` tables declare, from the implementation the
   *  router's provider hosts (ticket 511: `modesBody`); the query's other parameters are not read (`?methods&modes` is
   *  the method list). */
  | { readonly _tag: "Modes"; readonly actor: string }
  /** `GET /<actor>?permissions`: the functions and actor types the implementation the router's provider hosts may
   *  call and create, and the core capabilities it uses (ticket 512: `permissionsBody`, `Actor.permissions`); the
   *  query's other parameters are not read (with `methods` or `modes` beside it, it is theirs). */
  | { readonly _tag: "Permissions"; readonly actor: string }
  /** `GET /<actor>/<key>`: one actor, read-only (ticket 66); the key as a call's path gives it (`keyOfSegment`). Not
   *  `/fn/<name>`: a function has no instances (405, as before). */
  | { readonly _tag: "Inspect"; readonly actor: string; readonly key: string }
  /** `GET /?calls&actor=&key=&fn=&state=&kind=&limit=&after=`: the calls the provider keeps (ticket 67), at the root,
   *  which no actor's route meets (no actor's name is empty) */
  | { readonly _tag: "Calls" }
  /** `GET /?events&actor=&key=`: the wires delivered from now on, NDJSON, open until the client goes (ticket 68) */
  | { readonly _tag: "Events" }
  /** `GET /<actor>/<key>/history?limit=&after=`: one actor's turns, where its provider keeps a log (ticket 69). A `GET`
   *  only: `POST /<actor>/<key>/history` stays a call of a method named so. */
  | { readonly _tag: "History"; readonly actor: string; readonly key: string }

/** The inspection route a request names, if it is a `GET` of one (decoded segment by segment; a path that does not
 *  decode is none). */
export const inspectionPath = (method: string, url: URL): InspectionPath | undefined => {
  if (method !== "GET") return undefined
  let parts: Array<string>
  try { parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent) } catch { return undefined }
  if (parts.length === 0) return url.searchParams.has("calls") ? { _tag: "Calls" } : url.searchParams.has("events") ? { _tag: "Events" } : undefined
  if (parts.length === 1) return url.searchParams.has("methods") ? { _tag: "Methods", actor: parts[0]! }
    : url.searchParams.has("modes") ? { _tag: "Modes", actor: parts[0]! }
    : url.searchParams.has("permissions") ? { _tag: "Permissions", actor: parts[0]! } : { _tag: "Actors", actor: parts[0]! }
  if (parts.length === 2 && parts[0] !== "fn") { try { return { _tag: "Inspect", actor: parts[0]!, key: keyOfSegment(parts[1]!) } } catch { return undefined } }
  if (parts.length === 3 && parts[0] !== "fn" && parts[2] === "history") { try { return { _tag: "History", actor: parts[0]!, key: keyOfSegment(parts[1]!) } } catch { return undefined } }
  return undefined
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })

/** The gate's refusal on a router given no `inspection` verifier (exit 4 in the CLI). */
export const NOT_ENABLED = "inspection is not enabled on this server"
export const notEnabled = (): Response => json(403, { error: NOT_ENABLED })

/** An inspection verifier (`Http.Verifier`'s shape: whether a request is genuine, given its body's bytes). */
export type InspectionVerifier = (request: Request, body: Uint8Array) => Effect.Effect<boolean>
/** The gate's refusal of an inspection request: 403 (no verifier: inspection not enabled) or 401 (refused). */
export interface GateRefusal { readonly status: 401 | 403; readonly body: { readonly error: string } }
export const NOT_VERIFIED = "the request is not verified"
/**
 * The inspection gate (decision 496), the one every router runs before an inspection route is looked at: without a
 * verifier, 403 `NOT_ENABLED`; with one, 401 for a request it refuses, fails or dies on; `undefined` for one it accepts.
 * Nothing about the route (its actor, key, query, or whether the provider can serve it) is read before it, so a
 * request without credentials gets 401 (or 403), never the route's 200, 400, 404, 500 or 501. A `GET` has no body: the
 * verifier is given none, as `Http.verified` gives a `GET`.
 */
export const inspectionGate = (verifier: InspectionVerifier | undefined, request: Request): Effect.Effect<GateRefusal | undefined> => {
  if (verifier === undefined) return Effect.succeed({ status: 403, body: { error: NOT_ENABLED } })
  return Effect.suspend(() => verifier(request, new Uint8Array())).pipe(
    Effect.catchCause(() => Effect.succeed(false)),
    Effect.map((ok): GateRefusal | undefined => ok === true ? undefined : { status: 401, body: { error: NOT_VERIFIED } }))
}
/**
 * The verifier an `inspection` option gives, where the option may be a verifier or a function of no parameters giving
 * one (read at each request, so from the environment or a secret, as Golem's `host` takes it): a function of no
 * parameters is called, and what it answers is the verifier if it is a function, none if it is `undefined` or `null`;
 * if it answers an Effect, the option was a verifier of no parameters itself (`() => Effect.succeed(false)`). A
 * function that throws when called so is taken for a verifier too (the gate then runs it, and refuses if it fails).
 */
export const inspectionVerifierOf = (given: InspectionVerifier | (() => InspectionVerifier | undefined | null) | undefined | null): InspectionVerifier | undefined => {
  if (given === undefined || given === null) return undefined
  if (given.length !== 0) return given as InspectionVerifier
  let made: unknown
  try { made = (given as () => unknown)() } catch { return given as InspectionVerifier }
  if (Effect.isEffect(made)) return given as InspectionVerifier
  return typeof made === "function" ? made as InspectionVerifier : undefined
}

/** A route the provider cannot serve: what it is (`unsupported`, the command as typed), why (`error`), and what to use
 *  instead (`instead`), answered 501 with `Cache-Control: no-store` (a configuration can change; exit 5 in the CLI). */
export interface Unsupported { readonly error: string; readonly unsupported: string; readonly instead: string }
export const isUnsupported = (x: unknown): x is Unsupported =>
  typeof x === "object" && x !== null && typeof (x as Unsupported).unsupported === "string" && typeof (x as Unsupported).error === "string" && typeof (x as Unsupported).instead === "string"
export const unsupported = (u: Unsupported): Response => json(501, { error: u.error, unsupported: u.unsupported, instead: u.instead }, { "cache-control": "no-store" })

// ---------------------------------------------------------------- the listing (ticket 65)

/** One live actor, as a listing gives it: its key as Shem prints it, when it was created and last active (ISO 8601)
 *  where the provider keeps or stores them, and its turn where it can be read without waking it. */
export interface ListedActor { readonly key: string; readonly created?: string; readonly active?: string; readonly turn?: number }
/** A page of a listing: the actors, in key order, and the cursor of the next page (`null` on the last). */
export interface ActorPage { readonly actors: ReadonlyArray<ListedActor>; readonly next: string | null }
/** What page to list: at most `limit` actors, those after the key `after`. */
export interface PageRequest { readonly limit: number; readonly after?: string }
export const DEFAULT_LIMIT = 100
export const MAX_LIMIT = 1000

/** Whether a text is a key as Shem prints keys (`arg:...`, `create:...`): what a cursor is. */
export const isKey = (text: string): boolean => text.startsWith("arg:") || text.startsWith("create:")
/** The page a request's query asks for (`limit`, 1 to 1000, default 100; `after`, a key), or why it is refused (400). */
export const pageOf = (url: URL): PageRequest | string => {
  const limitText = url.searchParams.get("limit")
  const after = url.searchParams.get("after")
  let limit = DEFAULT_LIMIT
  if (limitText !== null) {
    if (!/^\d+$/.test(limitText)) return `limit ${JSON.stringify(limitText)} is not a whole number (1 to ${MAX_LIMIT})`
    limit = Number(limitText)
    if (limit < 1 || limit > MAX_LIMIT) return `limit ${limit} is out of range (1 to ${MAX_LIMIT})`
  }
  if (after !== null && !isKey(after)) return `the cursor ${JSON.stringify(after)} is not one this server gave (a key, arg:... or create:...)`
  return after === null ? { limit } : { limit, after }
}
/** Keys in order: by UTF-16 code units, as every provider sorts them (so a cursor means the same everywhere). */
export const byKey = (a: ListedActor, b: ListedActor): number => a.key < b.key ? -1 : a.key > b.key ? 1 : 0
/** A page of `all` (any order; a key at most once): the `limit` after `after`, in key order, and the next cursor. */
export const pageFrom = (all: Iterable<ListedActor>, page: PageRequest): ActorPage => {
  const sorted = [...all].filter((a) => page.after === undefined || a.key > page.after).sort(byKey)
  const actors = sorted.slice(0, page.limit)
  return { actors, next: sorted.length > page.limit ? actors[actors.length - 1]!.key : null }
}
/** The listing's 200 body. */
export const actorsBody = (actor: string, page: ActorPage) => ({ actor, actors: page.actors, next: page.next })

/** An instant in milliseconds as a listing writes it (ISO 8601), or nothing. */
const iso = (ms: number | undefined): string | undefined => ms === undefined || !Number.isFinite(ms) ? undefined : new Date(ms).toISOString()
/** A listed actor from what a store keeps: its key, its entries' times (the earliest creation, the latest activity),
 *  and the turn its snapshot holds. */
export const listed = (key: string, times: ReadonlyArray<Stamps | undefined>, turn: number | undefined): ListedActor => {
  const known = times.filter((t): t is Stamps => t !== undefined)
  const created = known.length === 0 ? undefined : Math.min(...known.map((t) => t.created))
  const active = known.length === 0 ? undefined : Math.max(...known.map((t) => t.active))
  const c = iso(created), a = iso(active)
  return { key, ...(c === undefined ? {} : { created: c }), ...(a === undefined ? {} : { active: a }), ...(turn === undefined ? {} : { turn }) }
}
/** When a store entry was first written and last written (milliseconds), for a store that keeps them. */
export interface Stamps { readonly created: number; readonly active: number }
/** The turn a stored snapshot holds (memory's and SQLite's, `turn`; Cluster's, under `host`), if it reads as one. */
export const turnOf = (snapshot: string | undefined): number | undefined => {
  if (snapshot === undefined || snapshot === "") return undefined
  try {
    const o = JSON.parse(snapshot) as { turn?: unknown; host?: { turn?: unknown } }
    const t = typeof o.turn === "number" ? o.turn : typeof o.host?.turn === "number" ? o.host.turn : undefined
    return t
  } catch { return undefined }
}
/**
 * The actors of type `actor` a store holds: each entry `<actor>/<key>` (a snapshot) and each creation mark
 * (`marks`: the prefixes the provider writes them under, `shem-init:` on memory and SQLite, `~created/` on Cluster)
 * names one, once; every other entry (timers, triggered requests, records) is no actor's. `ids`: the store's entries.
 */
export const storeActors = (store: Pick<SystemStore, "load" | "stamps">, ids: Iterable<string>, actor: string, marks: ReadonlyArray<string>): Array<ListedActor> => {
  const prefix = `${actor}/`
  const found = new Map<string, Array<string>>()
  const add = (key: string, entry: string) => { if (isKey(key)) found.set(key, [...(found.get(key) ?? []), entry]) }
  for (const id of ids) {
    if (id.startsWith(prefix)) add(id.slice(prefix.length), id)
    else for (const m of marks) if (id.startsWith(m + prefix)) add(id.slice(m.length + prefix.length), id)
  }
  const out: Array<ListedActor> = []
  for (const [key, entries] of found) {
    // (an entry saved empty is a removed one, on a store that cannot remove: no actor)
    const live = entries.filter((e) => { const v = store.load(e); return v !== undefined && v !== "" })
    if (live.length === 0) continue
    out.push(listed(key, live.map((e) => store.stamps?.(e)), turnOf(store.load(prefix + key))))
  }
  return out
}

// ---------------------------------------------------------------- the calls a provider keeps (ticket 67)

/** What kind of kept call: a receipt's (`submit`), a trigger not yet applied, a call at a time not yet run, (one
 *  actor only) an invocation it serves now, and a call a provider keeps but does not read (`unread`: of a protocol its
 *  reader does not know, decision 573; listed, never skipped). */
export type CallKind = "submitted" | "triggered" | "timed" | "open" | "unread"
export const CALL_KINDS: ReadonlyArray<CallKind> = ["submitted", "triggered", "timed", "open", "unread"]
/** Which calls: not yet ended (the default), ended (receipts only), or both. */
export type CallState = "pending" | "ended" | "all"
export const CALL_STATES: ReadonlyArray<CallState> = ["pending", "ended", "all"]
/** How an ended call ended, as its tag: not its value (`shem attach` reads that). */
export type CallEnd = "result" | "error" | "interrupted" | "defect"
/** A call's end's tag, from its exit (`Success`, `Failure`, `Interrupt`; anything else, `Unavailable` or a death, a
 *  defect). */
export const endOf = (exit: { readonly _tag: string } | undefined): CallEnd =>
  exit === undefined ? "interrupted" : exit._tag === "Success" ? "result" : exit._tag === "Failure" ? "error" : exit._tag === "Interrupt" ? "interrupted" : "defect"
/** What a call is to: an actor's method (its key as Shem prints it), a function, or (an `unread` call, whose method is
 *  not read) the platform's agent it is queued at (and its actor, and key where the agent's name holds it). */
export type CallTarget = { readonly actor: string; readonly key: string; readonly method: string } | { readonly fn: string }
  | { readonly agent: string; readonly actor: string; readonly key?: string }
/** A receipt as `submit` prints it (`shem attach` takes it). */
export interface CallReceipt { readonly actor: { readonly actor: string; readonly key: string }; readonly method: string; readonly handle: string }
/**
 * One kept call, as `shem calls` lists it: its kind, target and handle; `status`, `running` (a receipt's call, an open
 * invocation), `pending` (a trigger, a call at a time) or `ended` (a receipt's, with `end`, its tag); `at`, a timed
 * call's due time; `receipt`, a submitted call's; `idempotencyKey`, `submitted` and `ended` (ISO 8601) where the
 * provider keeps or stores them (decision 496).
 */
export interface ListedCall {
  readonly kind: CallKind
  readonly target: CallTarget
  readonly handle: string
  readonly status: "running" | "pending" | "ended"
  readonly end?: CallEnd
  readonly at?: string
  readonly receipt?: CallReceipt
  readonly idempotencyKey?: string
  readonly submitted?: string
  readonly ended?: string
  /** a timed call's timer reference (ticket 71), for `shem timers cancel`, while it can be cancelled */
  readonly timer?: TimerRef
  /** an `unread` call's reason (`protocol 4, unread`); its handle is the platform's id of the invocation (Golem's
   *  idempotency key), as no wire is read */
  readonly unread?: string
}
/** Which calls a provider is asked for: all it keeps, those to an actor type, to one actor (`key` as a call's route
 *  spells it, `canonicalId`), or of one function. */
export interface CallScope { readonly actor?: string; readonly key?: string; readonly fn?: string }
/** A listing's query, read: the scope, the states and kinds kept, and the page. */
export interface CallsRequest { readonly scope: CallScope; readonly state: CallState; readonly kinds: ReadonlyArray<CallKind>; readonly limit: number; readonly after?: string
  /** only the calls made with this idempotency key */
  readonly idempotencyKey?: string }
/** A page of calls, and the cursor of the next (`null` on the last). `actorTimers`: on a listing wider than one actor
 *  that could hold timed calls, why none to an actor is in it (`ACTOR_TIMERS_PER_ACTOR`). */
export interface CallPage { readonly calls: ReadonlyArray<ListedCall>; readonly next: string | null; readonly actorTimers?: string }
/** What a page wider than one actor says of actors' timed calls: they are listed one actor at a time, on every
 *  provider (decision 391), since an actor's timers are kept with it and a wider listing would have to wake every
 *  actor to read them. */
export const ACTOR_TIMERS_PER_ACTOR = "an actor's timed calls are listed one actor at a time: give actor and key"
/** Whether a listing asked for shows actors' timed calls: one actor's (actor and key in scope). */
const actorTimersListed = (request: CallsRequest): boolean => request.scope.key !== undefined

/** Whether a text is a cursor as a page of calls gives it (`callCursor`). */
export const isCallCursor = (text: string): boolean => /^[01]:./.test(text)
/** The query of `GET /?calls`, read (the scope's names are checked by the router, which knows them), or why it is
 *  refused (400). */
export const callsOf = (url: URL): CallsRequest | string => {
  const q = url.searchParams
  for (const n of ["actor", "key", "fn", "state", "limit", "after", "idempotency-key"]) if (q.getAll(n).length > 1) return `${n} is given more than once`
  const one = (name: string): string | undefined => q.getAll(name)[0]
  const actor = one("actor"), key = one("key"), fn = one("fn")
  if (fn !== undefined && (actor !== undefined || key !== undefined)) return "fn names a function, and actor and key an actor: give one or the other (a function has no key)"
  if (key !== undefined && actor === undefined) return "key needs its actor: give actor too"
  if (key !== undefined && !isKey(key)) return `key ${JSON.stringify(key)} is not a key as Shem prints it (arg:<json>, create:...)`
  if (actor === "" || fn === "") return "actor and fn name something: give a name"
  const stateText = one("state") ?? "pending"
  if (!(CALL_STATES as ReadonlyArray<string>).includes(stateText)) return `state ${JSON.stringify(stateText)} is not one of ${CALL_STATES.join(", ")}`
  const state = stateText as CallState
  const kinds: Array<CallKind> = []
  for (const k of q.getAll("kind")) {
    if (!(CALL_KINDS as ReadonlyArray<string>).includes(k)) return `kind ${JSON.stringify(k)} is not one of ${CALL_KINDS.join(", ")}`
    if (!kinds.includes(k as CallKind)) kinds.push(k as CallKind)
  }
  const kept = kinds.filter((k) => k !== "submitted")
  if (state === "ended" && kept.length > 0) return `--state ended lists only receipts (submitted): a ${kept.join(" or ")} call leaves the listing once it has run, so none is ever ended`
  if (kinds.includes("open") && key === undefined) return "open invocations are listed for one actor: give actor and key"
  // (the limit read as a listing of actors reads it)
  const limitText = one("limit")
  const page = pageOf(new URL(`http://shem/${limitText === undefined ? "" : `?limit=${encodeURIComponent(limitText)}`}`))
  if (typeof page === "string") return page
  const after = one("after")
  if (after !== undefined && !isCallCursor(after)) return `the cursor ${JSON.stringify(after)} is not one this server gave (the next a page of calls answered)`
  const idempotencyKey = one("idempotency-key")
  return { scope: { ...(actor === undefined ? {} : { actor }), ...(key === undefined ? {} : { key }), ...(fn === undefined ? {} : { fn }) }, state, kinds, limit: page.limit,
    ...(after === undefined ? {} : { after }), ...(idempotencyKey === undefined ? {} : { idempotencyKey }) }
}
/** A call's place in the listing, which is its cursor: timed calls first, by due time, then the rest by handle (and
 *  kind: a submitted call an actor serves is listed again as open). */
export const callCursor = (c: ListedCall): string => c.kind === "timed" && c.at !== undefined ? `0:${c.at}|${c.handle}` : `1:${c.handle}|${c.kind}`
const byCursor = (a: ListedCall, b: ListedCall): number => { const x = callCursor(a), y = callCursor(b); return x < y ? -1 : x > y ? 1 : 0 }
/** Whether a call is in a scope (a provider may answer more than asked: what is outside is left out here). */
export const inScope = (c: ListedCall, scope: CallScope): boolean => {
  const t = c.target
  if (scope.fn !== undefined) return "fn" in t && t.fn === scope.fn
  if (scope.actor !== undefined && !("actor" in t && t.actor === scope.actor)) return false
  if (scope.key !== undefined && !("actor" in t && t.key === scope.key)) return false
  return true
}
/** A page of the calls asked for: in scope, of the kinds and state asked, in order, after the cursor. */
export const callPageFrom = (all: Iterable<ListedCall>, request: CallsRequest): CallPage => {
  const perActor = actorTimersListed(request)
  const wanted = [...all].filter((c) => inScope(c, request.scope)
    && (perActor || !(c.kind === "timed" && "actor" in c.target))
    && (request.kinds.length === 0 || request.kinds.includes(c.kind))
    && (request.idempotencyKey === undefined || c.idempotencyKey === request.idempotencyKey)
    && (request.state === "all" || (request.state === "ended") === (c.status === "ended"))
    && (request.after === undefined || callCursor(c) > request.after))
  const seen = new Set<string>()
  const sorted = wanted.sort(byCursor).filter((c) => { const k = callCursor(c); if (seen.has(k)) return false; seen.add(k); return true })
  const calls = sorted.slice(0, request.limit)
  // (said where the listing could have held one: not of a function, not of ended calls, timed calls among its kinds)
  const said = !perActor && request.scope.fn === undefined && request.state !== "ended" && (request.kinds.length === 0 || request.kinds.includes("timed"))
  return { calls, next: sorted.length > request.limit ? callCursor(calls[calls.length - 1]!) : null, ...(said ? { actorTimers: ACTOR_TIMERS_PER_ACTOR } : {}) }
}
/** An instant (milliseconds) as a listing writes it, or nothing. */
export const isoOf = (ms: number | undefined): string | undefined => iso(ms)
/**
 * A kept call from a wire a provider keeps for later (a trigger not yet applied, a call at a time not yet run): an
 * `invoke` no caller waits on, to an actor, or a `call` no caller waits on, to a function; `undefined` for any other
 * (a sleep's end, an interruption, a request with a caller). `at`: its due time (a timed call); `made`: when it was
 * made, where kept.
 */
// (`timer`: a timed call's timer id, while it can be cancelled, ticket 71: the listing carries its reference)
export const keptCall = (to: { readonly kind: string; readonly actor?: string; readonly key?: string; readonly name?: string }, wire: { readonly t: string; readonly handle?: string; readonly method?: string; readonly name?: string; readonly key?: string; readonly replyTo?: { readonly kind: string } }, at?: number, made?: number, timer?: string): ListedCall | undefined => {
  if (wire.replyTo?.kind !== "void" || wire.handle === undefined) return undefined
  const target: CallTarget | undefined = wire.t === "invoke" && to.kind === "actor" && wire.method !== undefined ? { actor: to.actor!, key: to.key!, method: wire.method }
    : wire.t === "call" && wire.name !== undefined ? { fn: wire.name } : undefined
  if (target === undefined) return undefined
  const due = iso(at), when = iso(made)
  return { kind: at === undefined ? "triggered" : "timed", target, handle: wire.handle, status: "pending", ...(due === undefined ? {} : { at: due }),
    ...(wire.key === undefined ? {} : { idempotencyKey: wire.key }), ...(when === undefined ? {} : { submitted: when }),
    ...(timer === undefined || at === undefined ? {} : { timer: timerRefOf(target, timer) }) }
}
/** A call a provider keeps and does not read (decision 573): its agent, the platform's id of the invocation as its
 *  handle, why it is not read, and when it was queued. */
export const unreadCall = (target: { readonly agent: string; readonly actor: string; readonly key?: string }, id: string, unread: string, made?: number): ListedCall => {
  const when = iso(made)
  return { kind: "unread", target, handle: id, status: "pending", unread, ...(when === undefined ? {} : { submitted: when }) }
}
/**
 * One actor's timed calls (ticket 67, decision 504): the timers it keeps among its own (Golem: its agent's `timed`),
 * each with its due time (ms), its wire (read) and its timer id, as `keptCall` lists them, each carrying its timer
 * reference so `shem timers cancel` reaches it. A timer leaves its actor's timers as it fires or is cancelled.
 */
export const actorTimedCalls = (actor: string, key: string, timers: ReadonlyArray<{ readonly at: number; readonly wire: unknown; readonly id: string }>): Array<ListedCall> =>
  timers.flatMap((t) => {
    const c = typeof t.wire === "object" && t.wire !== null ? keptCall({ kind: "actor", actor, key }, t.wire as never, t.at, undefined, t.id) : undefined
    return c === undefined ? [] : [c]
  })
/**
 * Functions' timed calls kept by a keeper (ticket 67, decision 599: Golem's timer agents, `timedLook`): its pending
 * calls by handle (`ft-<timer id>`), each with its due time, its wire (read) and when it was kept, as `keptCall` lists
 * them, with their timer references. An entry leaves its keeper as its call runs or is cancelled.
 */
export const keeperTimedCalls = (pending: Readonly<Record<string, { readonly at: number; readonly wire: unknown; readonly kept: number }>>): Array<ListedCall> =>
  Object.entries(pending).flatMap(([handle, e]) => {
    const call = e.wire as { readonly name?: string } | null
    if (typeof call !== "object" || call === null || !handle.startsWith("ft-")) return []
    const c = keptCall({ kind: "function", name: call.name }, call as never, e.at, e.kept, handle.slice("ft-".length))
    return c === undefined ? [] : [c]
  })
/** A submitted call (a receipt's), from what a provider keeps of it: running, or ended with its exit. */
export const submittedCall = (actor: string, key: string, method: string, handle: string, exit: { readonly _tag: string } | undefined | null, times: { readonly key?: string; readonly submitted?: number; readonly ended?: number }): ListedCall => {
  const submitted = iso(times.submitted), ended = exit == null ? undefined : iso(times.ended)
  return {
    kind: "submitted", target: { actor, key, method }, handle, status: exit == null ? "running" : "ended", ...(exit == null ? {} : { end: endOf(exit) }),
    receipt: { actor: { actor, key }, method, handle },
    ...(times.key === undefined ? {} : { idempotencyKey: times.key }), ...(submitted === undefined ? {} : { submitted }), ...(ended === undefined ? {} : { ended })
  }
}
/** The invocations an actor serves now, as open calls (from what `inspect` shows of it). */
export const openCalls = (actor: string, key: string, serving: ReadonlyArray<{ readonly handle: string; readonly method: string }>): Array<ListedCall> =>
  serving.map((s) => ({ kind: "open", target: { actor, key, method: s.method }, handle: s.handle, status: "running" }))

// ---------------------------------------------------------------- following events (ticket 68)

/** A wire's kind, as an event line names it. */
export type EventWire = "init" | "invoke" | "call" | "element" | "end"
export const EVENT_WIRES: ReadonlyArray<EventWire> = ["init", "invoke", "call", "element", "end"]
/**
 * One event, as `shem events` prints it and `GET /?events` streams it: when it was seen (`at`, ISO 8601), the actor
 * (`actor`, its type; `key`, as Shem prints keys), the wire's kind, an invoke's `method`, the `handle` where the wire
 * has one, and an end's tag (`end`: result, error, interrupted or defect; never its value).
 */
export interface EventLine {
  readonly at: string
  readonly actor: string
  readonly key: string
  /** `unread`: a wire the provider's log holds but does not read (a body of a protocol its reader does not know),
   *  named in `unread` (`protocol 4, unread`), never skipped. */
  readonly wire: EventWire | "unread"
  readonly method?: string
  readonly handle?: string
  readonly end?: CallEnd
  readonly unread?: string
}
/** Which events: every actor's, an actor type's, or one actor's (`key` as a call's route spells it, `canonicalId`). */
export interface EventScope { readonly actor?: string; readonly key?: string }
/** The query of `GET /?events`, read (the actor's name is checked by the router, which knows it), or why it is refused
 *  (400). */
export const eventsOf = (url: URL): EventScope | string => {
  const q = url.searchParams
  for (const n of ["actor", "key"]) if (q.getAll(n).length > 1) return `${n} is given more than once`
  if (q.has("fn")) return "events are wires delivered to actors: a function call shows only as the call wire to the actor that made it"
  const actor = q.get("actor") ?? undefined, key = q.get("key") ?? undefined
  if (actor === "") return "actor names an actor type: give a name"
  if (key !== undefined && actor === undefined) return "key needs its actor: give actor too"
  if (key !== undefined && !isKey(key)) return `key ${JSON.stringify(key)} is not a key as Shem prints it (arg:<json>, create:...)`
  return { ...(actor === undefined ? {} : { actor }), ...(key === undefined ? {} : { key }) }
}
/** An event a provider reports (`actor` as `<type>/<key>`; no actor type holds `/`), as a line, seen at `at` (ms). */
export const eventLine = (e: { readonly actor: string; readonly wire: string; readonly handle?: string; readonly method?: string; readonly end?: CallEnd }, at: number): EventLine => {
  const slash = e.actor.indexOf("/")
  return {
    at: new Date(at).toISOString(), actor: slash < 0 ? e.actor : e.actor.slice(0, slash), key: slash < 0 ? "" : e.actor.slice(slash + 1), wire: e.wire as EventWire,
    ...(e.wire === "invoke" && e.method !== undefined ? { method: e.method } : {}), ...(e.handle === undefined ? {} : { handle: e.handle }), ...(e.end === undefined ? {} : { end: e.end })
  }
}
/** Whether an event line is in a scope. */
export const inEventScope = (l: EventLine, scope: EventScope): boolean =>
  (scope.actor === undefined || l.actor === scope.actor) && (scope.key === undefined || l.key === scope.key)
/** What a provider without a process-wide stream (Cloudflare's objects, Golem's agents) writes to its log for each
 *  event: this mark, a space, then the line's JSON, which `shem events --wrangler` and `--golem` read back. */
export const EVENT_MARK = "shem-event"
/** An event as a log line (`EVENT_MARK`, then its JSON). */
export const eventLog = (l: EventLine): string => `${EVENT_MARK} ${JSON.stringify(l)}`
/** Whether a value is an event line. */
export const isEventLine = (x: unknown): x is EventLine => {
  if (typeof x !== "object" || x === null) return false
  const l = x as Record<string, unknown>
  return typeof l.at === "string" && typeof l.actor === "string" && typeof l.key === "string" && ((EVENT_WIRES as ReadonlyArray<unknown>).includes(l.wire) || (l.wire === "unread" && typeof l.unread === "string"))
    && (l.method === undefined || typeof l.method === "string") && (l.handle === undefined || typeof l.handle === "string")
    && (l.end === undefined || ["result", "error", "interrupted", "defect"].includes(l.end as string))
}
/** The event a log line carries (`eventLog`'s, anywhere in the line: a platform may prefix it), or none. */
export const eventOfLog = (text: string): EventLine | undefined => {
  const at = text.indexOf(`${EVENT_MARK} {`)
  if (at < 0) return undefined
  const rest = text.slice(at + EVENT_MARK.length + 1)
  // (the JSON object, to its matching brace: a platform may add text after it)
  let depth = 0, inString = false, escaped = false, end = -1
  for (let i = 0; i < rest.length && end < 0; i++) {
    const c = rest[i]!
    if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue }
    if (c === '"') inString = true
    else if (c === "{") depth++
    else if (c === "}" && --depth === 0) end = i + 1
  }
  if (end < 0) return undefined
  try { const l = JSON.parse(rest.slice(0, end)) as unknown; return isEventLine(l) ? l : undefined } catch { return undefined }
}

// ---------------------------------------------------------------- an actor's history (ticket 69)

/** The most turns one page of a history holds, and its default. */
export const HISTORY_DEFAULT = 100
export const HISTORY_MAX = 1000
/** A wire as a history shows it: its kind, and what it carries where the log shows it (an invoke's method, handle and
 *  argument; a call's function; an element's value; an end's outcome, `{"result":...}`, `{"error":...}`,
 *  `{"interrupted":true}` or `{"defect":...}`); `{"omitted": <bytes>}` where the platform left the body out. */
export interface HistoryWire {
  readonly wire?: string
  readonly method?: string
  readonly name?: string
  readonly handle?: string
  readonly argument?: unknown
  readonly value?: unknown
  readonly end?: unknown
  readonly omitted?: number
  /** A wire a provider's log holds but does not read, named so (`protocol 4, unread`: a body of a protocol its reader
   *  does not know), never skipped and never read as another's. */
  readonly unread?: string
}
/** One turn: its number in the history shown (from 1, where the log starts), the log's time, the wire it applied, the
 *  wires it sent where the log shows them (`to`: `external` for a caller that is no actor, else the agent or actor it
 *  went to), and the state after it where kept (`{"omitted": <bytes>}` where the platform left the body out). */
export interface HistoryTurn {
  readonly turn: number
  readonly at: string
  readonly input: HistoryWire
  readonly sent: ReadonlyArray<HistoryWire & { readonly to: string }>
  readonly state?: unknown
}
/** `shem history --json` (and `GET /<actor>/<key>/history`'s 200): the actor, a page of its turns, oldest first, the
 *  turn to page after for the next (`null` on the last), and where the log starts. */
export interface History {
  readonly actor: string
  readonly key: string
  readonly turns: ReadonlyArray<HistoryTurn>
  readonly next: number | null
  readonly starts?: string
}
/** What page of a history to show: at most `limit` turns, those after the turn `after`. */
export interface HistoryPage { readonly limit: number; readonly after: number }
/** A page of turns (numbered from 1, in order): the `limit` after `after`, and the turn to page after next. */
export const historyPageFrom = (turns: ReadonlyArray<HistoryTurn>, page: HistoryPage): { readonly turns: ReadonlyArray<HistoryTurn>; readonly next: number | null } => {
  const after = turns.filter((t) => t.turn > page.after)
  const shown = after.slice(0, page.limit)
  return { turns: shown, next: after.length > page.limit ? shown[shown.length - 1]!.turn : null }
}
/** The page `GET /<actor>/<key>/history` asks for (`limit`, 1 to 1000, default 100; `after`, a turn, default 0), or
 *  why it is refused (400). */
export const historyQueryOf = (url: URL): HistoryPage | string => {
  const limitText = url.searchParams.get("limit"), afterText = url.searchParams.get("after")
  if (limitText !== null && !/^\d+$/.test(limitText)) return `limit ${JSON.stringify(limitText)} is not a whole number (1 to ${HISTORY_MAX})`
  const limit = limitText === null ? HISTORY_DEFAULT : Number(limitText)
  if (limit < 1 || limit > HISTORY_MAX) return `limit ${limit} is out of range (1 to ${HISTORY_MAX})`
  if (afterText !== null && !/^\d+$/.test(afterText)) return `after ${JSON.stringify(afterText)} is not a turn (0 or more)`
  return { limit, after: afterText === null ? 0 : Number(afterText) }
}
