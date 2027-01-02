/**
 * HTTP ingress: a platform-neutral fetch handler (`Request => Promise<Response>`,
 * for Node, Bun, Deno or Workers) exposing actors' methods, derived from
 * their definitions:
 *
 *     POST /<actor>/<key>/<method>   body: the argument, encoded (JSON)
 *
 * The key is URL-encoded (an argument key holds the constructor argument).
 * The response is the encoded result (200), the encoded error (422),
 * interruption (409), or a defect (500; one that is `Unavailable`, ticket 13, carries it as
 * `{"defect": ..., "unavailable": {"kind", "name", "reason", "ran"}}`, and is 503 instead where the call did not run,
 * `ran: false`, with `Retry-After` where its reason is `Exhausted`, decision 635: internal/end-status.ts, every
 * provider's mapping); a body that is not JSON or does
 * not decode is 400. A streaming method answers NDJSON, one line per
 * element (`{"element": ...}`) and a last line with the end. An
 * `Idempotency-Key` header becomes the invocation's idempotency key. A
 * request with `Prefer: respond-async` to a method that does not stream is
 * fire and forget: answered 202 once its invocation is kept by its actor's
 * provider (`trigger`), not when it ends; with a `Trigger-At` header (an
 * RFC 3339 date-time, `parseRfc3339`; on any POST, anything else is
 * 400 before the path is even read), at that time. Such a 202 carries
 * `Preference-Applied: respond-async`, and, for a `Trigger-At`, a
 * `Trigger-At` header with the time kept (`toISOString`), and, for a
 * `Trigger-At`, the timer's id in `Shem-Timer` and its reference as the
 * body (ticket 71; `null` otherwise). The rest of the client API:
 *
 *     POST /<actor>                            create: the constructor's argument; 200 { "key": ... }
 *     POST /<actor>/<key>/<method>/receipts    submit: the argument; 202 with the receipt, once kept
 *     POST /<actor>/<key>/<method>/receipts/<handle>   attach: answered as the call is; 404 with
 *       {"error":{"_tag":"ReceiptNotFound",...}} for a receipt with no record (a stream's whose record goes
 *       under it after it began: that line, its end line)
 *     POST /<actor>/<key>/<method>/receipts/<handle>/cancel   cancel: interrupted; 200 {"cancelled", "end"} once ended
 *     POST /<actor>/<key>/<method>/timers/<id>/cancel   a timed trigger dropped before it fires; 200 {"cancelled"}
 *     POST /fn/<name>/timers/<id>/cancel                the same, for a function's
 *
 * and an inspection route (decision 496), behind the handler's `inspection` verifier (`HandlerOptions`: 403
 * without one, `verified`'s 401 for what it refuses; `bearer` is its verifier), every other `GET` still 405:
 *
 *     GET /<actor>?limit=&after=               the type's live actors, a page in key order (ticket 65)
 *     GET /<actor>?methods                     the type's methods, each with its Schemas as JSON Schema (ticket 459)
 *     GET /<actor>?modes                       the type's modes and the moves its next tables declare (ticket 511)
 *     GET /<actor>?permissions                 the functions and types it may call and create, Actor.permissions (ticket 512)
 *     GET /<actor>/<key>                       one actor, read-only: its state, mode, open calls, timers (ticket 66)
 *     GET /?calls&actor=&key=&fn=&state=&kind=&idempotency-key=&limit=&after=
 *                                              the calls the provider keeps: receipts', triggers, timed (ticket 67)
 *
 * A method (or function) that receives takes its body as NDJSON, read as
 * it comes while the answer streams back (NDJSON): first, for a call with
 * an argument, `{"argument": ...}`, then one line per element,
 * `{"element": ...}` (a receipt's call: element lines only). A line that
 * is no element ends the call with a defect saying so; the body's end
 * sends nothing more (no end of input is sent).
 *
 *     const handle = yield* Http.handler(Counter, Desk)
 *     Bun.serve({ fetch: handle })
 *
 * It requires each listed actor type to be available, so an HTTP surface
 * over an actor that is neither hosted nor resolved does not compile.
 */
import { Cause, Effect, Exit, Fiber, Layer, Option, Scope, Stream } from "effect"
import type { Channel, Schema } from "effect"
import { Schema as SchemaValue } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import type { ActorDefinitionBase, ActorId } from "./internal/actor.js"
import { canonicalId } from "./internal/actor.js"
import type { Definition, Fn, Signature } from "./internal/function.js"
import { refuseUnknownKeys } from "./internal/function.js"
import { isFunction, isStringRecord, refuseNonObject, refuseValue, shown } from "./internal/options.js"

/** An HMAC helper's options checked (pass 109, a security fix): an object; a secret that is a non-empty string (one
 *  left out, as from an unset environment variable, signed and verified with an empty key, so anyone could sign; a
 *  number signed with its digits); a header that is a non-empty string; a prefix, if given, a string. */
const hmacOptions = (where: string, options: unknown): { readonly header: string; readonly secret: string; readonly prefix?: string } => {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`${where}: the options ${shown(options)} are not an object`)
  refuseUnknownKeys(where, options, ["header", "secret", "prefix"])
  const o = options as { header?: unknown; secret?: unknown; prefix?: unknown }
  if (typeof o.secret !== "string") throw new Error(`${where}: secret ${shown(o.secret)} is not a string (a missing secret would let anyone sign)`)
  if (o.secret === "") throw new Error(`${where}: the secret is empty`)
  if (typeof o.header !== "string" || o.header === "") throw new Error(`${where}: header ${shown(o.header)} is not a header name (a non-empty string)`)
  if (o.prefix !== undefined && typeof o.prefix !== "string") throw new Error(`${where}: prefix ${shown(o.prefix)} is not a string`)
  return o as never
}
import type { ActorAvailableOf, FnAvailableOf, FunctionService, Provider } from "./internal/launch.js"
import { fnKey, sameFunction, ShemProvider, sleepUntil, Unavailable, ReceiptNotFound } from "./internal/launch.js"
import { AttachBound, AttachFound, AttachLeave, EventsKeepAlive, type Leave } from "./internal/forms.js"
import { reattaching, type Running } from "./internal/reattach.js"
import { unavailableIn, unavailableOf, unconfirmedFields, UnavailableFields } from "./internal/unavailable.js"
import { endStatus, unavailableEnd } from "./internal/end-status.js"
/** An `Unavailable` end as HTTP carries it (ticket 13): its fields, the reason a tagged case. */
type UnavailableJson = UnavailableFields
const isUnavailableFields = SchemaValue.is(UnavailableFields)
/** Whether a defect's body carries an `Unavailable` (a well-formed one). */
const unavailableJson = (j: unknown): boolean =>
  isUnavailableFields(typeof j === "object" && j !== null ? (j as { unavailable?: unknown }).unavailable : undefined)
import { methodOf } from "./internal/host.js"
import { keyOfSegment, keySegment } from "./internal/path.js"
import { methodsBody, openApi as openApiOf, type OpenApiDocument, type OpenApiOptions } from "./internal/openapi.js"
import { modesBody, notHosted, permissionsBody } from "./internal/statics.js"
import { fresh, IdempotencyKey } from "./Idempotency.js"
import { SHEM_KEY } from "./internal/given.js"
import { callKey, routerKeyed } from "./internal/keyed.js"
import { CANNOT_CANCEL, cancelPathFor, cancelPathOf, isCancelled, type CancelPath, type Cancelled } from "./internal/cancel.js"
import type { Unsupported } from "./internal/inspection.js"
import { CANNOT_CANCEL_TIMER, freshTimerId, isTimerCancelled, SHEM_TIMER, timerCancelPathFor, timerCancelPathOf, timerRefOf, type TimerCancelled, type TimerCancelPath, type TimerRef } from "./internal/timers.js"
import { actorsBody, callPageFrom, callsOf, eventLine, eventsOf, inEventScope, inspectionGate, inspectionPath, isUnsupported, openCalls, pageOf, unsupported as unsupportedResponse } from "./internal/inspection.js"

/** A path of no route's shape (404), and the routes there are. */
const NOT_A_ROUTE = "not a route: use POST /<actor>/<key>/<method>, /<actor>, /<actor>/<key>/<method>/receipts[/<handle>] or /fn/<name>"
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
/** The 202 answering a triggered call (`Prefer: respond-async`): `Preference-Applied: respond-async` (RFC 7240) says the
 *  call was kept, not run now and awaited; with a `Trigger-At`, the time kept, echoed as `toISOString` prints it, so a
 *  client can tell a server that kept the time from one that ignored it. */
// (with a `Trigger-At`, the timer's reference as the body and its id in `Shem-Timer`, ticket 71: `null` and no header
// for a call sent now)
const accepted = (at: Date | undefined, timer?: TimerRef) => new Response(timer === undefined ? "null" : JSON.stringify(timer), {
  status: 202, headers: { "content-type": "application/json", "preference-applied": "respond-async", ...(at !== undefined ? { "trigger-at": at.toISOString() } : {}), ...(timer !== undefined ? { [SHEM_TIMER]: timer.timer } : {}) }
})
/** 0000-01-01T00:00:00Z and 9999-12-31T23:59:59.999Z: the instants RFC 3339 (four-digit years) can write in UTC. */
const FIRST_INSTANT = -62167219200000
const LAST_INSTANT = 253402300799999
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/
/**
 * An RFC 3339 date-time (`Trigger-At`'s grammar), or `undefined` for any other
 * text: `T`, `t` or a space between date and time, seconds required, an
 * optional fraction (read to the millisecond), and `Z`, `z` or a `±hh:mm`
 * offset; the date must be real (no February 30th; no leap second, which a
 * `Date` cannot hold), and its instant within 0000-01-01T00:00:00Z to
 * 9999-12-31T23:59:59.999Z, so its `toISOString` (the echo a 202 carries)
 * has a four-digit year and parses again (`9999-12-31T23:59:59-23:59` is
 * in year 10000, so `undefined`). `new Date(text)` accepts far more
 * (`"1"`, `"Dec 24 2026"`), which no server should read as a time.
 *
 *     Http.parseRfc3339("2026-12-24T09:00:00Z")      // a Date
 *     Http.parseRfc3339("2026-12-24 10:00:00.5+01:00") // a Date
 *     Http.parseRfc3339("Dec 24 2026")               // undefined
 */
export const parseRfc3339 = (text: string): Date | undefined => {
  const m = typeof text === "string" ? RFC3339.exec(text) : null
  if (m === null) return undefined
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as [number, number, number, number, number, number]
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (mo < 1 || mo > 12 || d < 1 || d > days[mo - 1]! || h > 23 || mi > 59 || sec > 59) return undefined
  const offset = m[8] !== undefined ? 0 : (Number(m[10]) > 23 || Number(m[11]) > 59 ? NaN : (m[9] === "-" ? -1 : 1) * (Number(m[10]) * 60 + Number(m[11])))
  if (Number.isNaN(offset)) return undefined
  const ms = m[7] === undefined ? 0 : Math.floor(Number(`0${m[7]}`) * 1000)
  const t = new Date(0)
  t.setUTCFullYear(y, mo - 1, d)
  t.setUTCHours(h, mi, sec, ms)
  const out = new Date(t.getTime() - offset * 60_000)
  const ms0 = out.getTime()
  // (an instant outside four-digit years has no RFC 3339 form: its echo, `+010000-...`, would parse as none)
  return Number.isNaN(ms0) || ms0 < FIRST_INSTANT || ms0 > LAST_INSTANT ? undefined : out
}
const encode = toJson
import { fromJson, issuesOf, keyIssuesOf, toJson } from "./internal/json.js"
import { mayBeLeftOut, takesNothingOf } from "./internal/tools.js"
import { defectReport } from "./internal/defect-report.js"
const streams = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never"
const receives = (m: Definition<Signature>) => m.schemas.receives.ast._tag !== "Never"

/** The actor definitions among `Ds`, and the functions'. */
type ActorDefs<Ds extends ReadonlyArray<unknown>> = Extract<Ds[number], ActorDefinitionBase<any, any, any>>
type FnSigs<Ds extends ReadonlyArray<unknown>> = Ds[number] extends infer F ? F extends Definition<infer Sg> ? (F extends ActorDefinitionBase<any, any, any> ? never : Sg) : never : never
/**
 * `Http.handler`'s options, given after the definitions: `inspection`, the verifier of the inspection routes (decision
 * 496: `GET /<actor>`, ticket 65, and those of tickets 66 to 69). Without it they answer 403 `{"error": "inspection is
 * not enabled on this server"}`; with it, they run under `Http.verified(inspection)` (401 for what it refuses). The
 * call routes (`POST`) never pass through it.
 *
 *     const handle = yield* Http.handler(Counter, Greet, { inspection: Http.bearer({ token }) })
 */
export interface HandlerOptions { readonly inspection?: Verifier }
const isHandlerOptions = (x: unknown): x is HandlerOptions =>
  typeof x === "object" && x !== null && !Array.isArray(x) && (x as { kind?: unknown }).kind === undefined
export const handler = <const Ds extends ReadonlyArray<ActorDefinitionBase<any, any, any> | Fn<any> | HandlerOptions>>(...given: Ds):
  Effect.Effect<(request: Request) => Promise<Response>, never, ShemProvider | ActorAvailableOf<ActorDefs<Ds>> | FnAvailableOf<FnSigs<Ds>>> =>
  Effect.gen(function* () {
    // (the options, if any, last: told from a definition by having no `kind`)
    const last = given[given.length - 1]
    const options: HandlerOptions = isHandlerOptions(last) ? last : {}
    const definitions = (isHandlerOptions(last) ? given.slice(0, -1) : given) as ReadonlyArray<ActorDefinitionBase<any, any, any> | Fn<any>>
    if (definitions.some(isHandlerOptions)) throw new Error("Http.handler: its options come last, after the definitions")
    refuseUnknownKeys("Http.handler", options, ["inspection"])
    if (options.inspection !== undefined && options.inspection !== null) refuseValue("Http.handler", "inspection", options.inspection, isFunction, "a verifier (Http.bearer, Http.hmacSha256 or a function of the request)")
    const inspection = options.inspection ?? undefined
    const provider: Provider = yield* Effect.service(ShemProvider)
    // (how long one attach waits for its end before it answers "still running", decision 517: `ATTACH_BOUND`)
    const attachBound = yield* Effect.service(AttachBound)
    // (how long `?events` stays silent before it sends a blank line, ticket 561: `EVENTS_KEEPALIVE`)
    const keepAlive = yield* Effect.service(EventsKeepAlive)
    const actorDefs = definitions.filter((d): d is ActorDefinitionBase<any, any, any> => (d as { kind: string }).kind === "actor")
    const byName = new Map(actorDefs.map((d) => [d.name as string, d]))
    // functions, served at POST /fn/<name>
    const fns = new Map<string, FunctionService>()
    for (const d of definitions) if ((d as { kind: string }).kind !== "actor") {
      const f = d as Definition<Signature>
      const svc = yield* Effect.service(fnKey(f.name))
      sameFunction(svc, f)   // (another definition's implementation of the name is not served as this one, as Fn.client)
      fns.set(f.name, svc)
    }
    /** A JSON body read whole: `undefined` for none (or `null`, JSON's nothing); a Response if it is not JSON. */
    const bodyOf = async (request: Request): Promise<{ readonly body: unknown } | Response> => {
      const text = await request.text()
      try { return { body: text === "" ? undefined : JSON.parse(text) } } catch { return json(400, { error: "the body is not JSON" }) }
    }
    /** An argument decoded from its JSON (`undefined`: no body), or a Response refusing it. */
    const argumentOf = (schema: Schema.Top, body: unknown, what: string): { readonly argument: unknown } | Response => {
      const none = takesNothingOf(schema)
      // no argument: no body, or null (JSON's nothing), as every Shem HTTP server reads it
      if (body !== undefined && body !== null && none) return json(400, { error: `${what} takes no argument` })
      // (no body for an argument with a void member, which a call may leave out: undefined, decision 255)
      try { return { argument: none || (body === undefined && mayBeLeftOut(schema)) ? undefined : fromJson(schema, body) } }
      // (`issues`, Standard Schema's shape, say which part and why, as every Shem router says it: `issuesOf`)
      catch { return json(400, { error: what.startsWith("the actor") ? "the argument does not match the actor's constructor" : "the argument does not match the method's Schema", issues: issuesOf(schema, body ?? null) }) }
    }
    /** An inspection route's answer, once the gate has let it through (decision 496). */
    const inspect = async (request: Request): Promise<Response> => {
      const url = new URL(request.url)
      const path = inspectionPath(request.method, url)!
      if (path._tag === "Calls") return listCalls(url)
      if (path._tag === "Events") return followEvents(url, request.signal)
      const d = byName.get(path.actor)
      if (!d) return json(404, { error: `no actor ${JSON.stringify(path.actor)}` })
      if (path._tag === "Inspect") return inspectOne(d, path.key)
      if (path._tag === "History") return historyOne(d, path.key)
      // ---- GET /<actor>?methods: the type's methods and their Schemas, from its definition alone (ticket 459): the
      // provider is not asked, so no actor is woken
      if (path._tag === "Methods") return new Response(JSON.stringify(methodsBody(d)), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
      // ---- GET /<actor>?modes: the type's modes, from the implementation the provider hosts (ticket 511): read from it
      // alone, so no actor is woken; a provider that does not host the type (Http.provider) cannot say them
      if (path._tag === "Modes") {
        const impl = provider.implementationOf?.(d.name)
        if (impl === undefined) return unsupportedResponse(notHosted(provider.platform, d.name, "modes"))
        return new Response(JSON.stringify(modesBody(impl as never)), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
      }
      // ---- GET /<actor>?permissions: the type's static graph, Actor.permissions of the implementation the provider
      // hosts (ticket 512): read from it alone, as the modes are
      if (path._tag === "Permissions") {
        const impl = provider.implementationOf?.(d.name)
        if (impl === undefined) return unsupportedResponse(notHosted(provider.platform, d.name, "permissions"))
        return new Response(JSON.stringify(permissionsBody(impl as never)), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
      }
      // ---- GET /<actor>:the type's live actors, a page at a time (ticket 65)
      const page = pageOf(url)
      if (typeof page === "string") return json(400, { error: page })
      if (provider.list === undefined) return unsupportedResponse({ error: `this server's provider (${provider.platform}) cannot list its actors`, unsupported: "actors", instead: "a provider that lists its actors (memory, SQLite, Cluster; Cloudflare with an API token; Golem with cleanup)" })
      const listed = await Effect.runPromiseExit(provider.list(d.name, page))
      if (Exit.isFailure(listed)) return json(500, { defect: "the actors could not be listed" })
      if (isUnsupported(listed.value)) return unsupportedResponse(listed.value)
      return new Response(JSON.stringify(actorsBody(d.name, listed.value)), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
    }
    /** ---- GET /<actor>/<key>: one actor, read-only (ticket 66): 404 for one that does not exist (inspecting starts
     *  none), 400 for a key its constructor refuses, as calls say them. */
    const inspectOne = async (d: ActorDefinitionBase<any, any, any>, key: string): Promise<Response> => {
      let id: ActorId<string>
      try { id = canonicalId(d, { actor: d.name, key } as ActorId<string>) } catch { return json(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, key) }) }
      if (provider.inspect === undefined) return unsupportedResponse({ error: `this server's provider (${provider.platform}) cannot inspect its actors`, unsupported: "inspect", instead: "a provider that hosts its actors (memory, SQLite, Cluster, Cloudflare, Golem)" })
      const got = await Effect.runPromiseExit(provider.inspect(d.name, id.key))
      if (Exit.isFailure(got)) return json(500, { defect: "the actor could not be inspected" })
      if (got.value === undefined) return json(404, { error: `no actor ${JSON.stringify(d.name)} with key ${JSON.stringify(id.key)}` })
      if (isUnsupported(got.value)) return unsupportedResponse(got.value)
      return new Response(JSON.stringify({ ...got.value, key: id.key }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
    }
    /** ---- GET /<actor>/<key>/history: one actor's turns (ticket 69). No provider `Http.handler` serves keeps a log of
     *  an actor's turns (memory, SQLite and Cloudflare keep its latest snapshot; Cluster's message storage holds its
     *  inputs until Shem's collector deletes them, and no states), so, once the actor and key are known (404, 400 as
     *  calls say them), it answers 501 with the reason, naming `shem inspect` (decisions 496 and 501). */
    const historyOne = (d: ActorDefinitionBase<any, any, any>, key: string): Response => {
      try { canonicalId(d, { actor: d.name, key } as ActorId<string>) } catch { return json(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, key) }) }
      // (the local system, memory's or SQLite's, as launch.ts marks it: `SYSTEM`, by its registered symbol)
      const local = (provider as unknown as Record<symbol, { readonly store?: unknown } | undefined>)[Symbol.for("shem/internal/system")]
      const named = provider.platform === "memory" && local !== undefined ? (local.store === undefined ? "ShemProvider.memory" : "ShemProvider.persistent") : `this server's provider (${provider.platform})`
      return unsupportedResponse(provider.platform === "effect-cluster"
        ? { error: "the Effect Cluster provider keeps no history of an actor's turns: its message storage holds an actor's inputs only until Shem's collector deletes them (RETENTION, an hour), and none of its states", unsupported: "history", instead: "shem inspect" }
        : provider.platform === "cloudflare"
          ? { error: "a Cloudflare Durable Object keeps no history of an actor's turns, only its latest snapshot", unsupported: "history", instead: "shem inspect" }
          : { error: `${named} keeps no history of an actor's turns, only its latest snapshot`, unsupported: "history", instead: "shem inspect" })
    }
    /** ---- GET /?calls: the calls the provider keeps (ticket 67), a page at a time, in order (timed by due time, then
     *  the rest by handle): 404 for an actor or function this handler does not serve, 400 for a key its constructor
     *  refuses and a query it cannot read; for one actor, its open invocations too (from `inspect`). */
    const listCalls = async (url: URL): Promise<Response> => {
      const asked = callsOf(url)
      if (typeof asked === "string") return json(400, { error: asked })
      let scope = asked.scope
      if (scope.fn !== undefined && !fns.has(scope.fn)) return json(404, { error: `no function ${JSON.stringify(scope.fn)}` })
      const d = scope.actor === undefined ? undefined : byName.get(scope.actor)
      if (scope.actor !== undefined && d === undefined) return json(404, { error: `no actor ${JSON.stringify(scope.actor)}` })
      if (d !== undefined && scope.key !== undefined) {
        try { scope = { ...scope, key: canonicalId(d, { actor: d.name, key: scope.key } as ActorId<string>).key } } catch { return json(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, asked.scope.key!) }) }
      }
      if (provider.calls === undefined) return unsupportedResponse({ error: `this server's provider (${provider.platform}) cannot list the calls it keeps`, unsupported: "calls", instead: "a provider that lists its kept calls (memory, SQLite, Cluster, Cloudflare); shem inspect <actor> <key> for one actor's timers" })
      const got = await Effect.runPromiseExit(provider.calls(scope))
      if (Exit.isFailure(got)) return json(500, { defect: "the calls could not be listed" })
      if (isUnsupported(got.value)) return unsupportedResponse(got.value)
      const all = [...got.value]
      // (one actor: the invocations it serves now, as inspect shows them; none for one that does not exist)
      if (d !== undefined && scope.key !== undefined && provider.inspect !== undefined && (asked.kinds.length === 0 || asked.kinds.includes("open")) && asked.state !== "ended") {
        const one = await Effect.runPromiseExit(provider.inspect(d.name, scope.key))
        if (Exit.isSuccess(one) && one.value !== undefined && !isUnsupported(one.value)) all.push(...openCalls(d.name, scope.key, one.value.serving))
      }
      return new Response(JSON.stringify(callPageFrom(all, { ...asked, scope })), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } })
    }
    /** ---- GET /?events: the wires delivered from now on (ticket 68), one NDJSON line each, until the client goes: 404 for
     *  an actor this handler does not serve, 400 for a key its constructor refuses and a query it cannot read, 501 where
     *  the provider reports no events. Nothing from before the request (no history). */
    const followEvents = (url: URL, signal: AbortSignal): Response => {
      const asked = eventsOf(url)
      if (typeof asked === "string") return json(400, { error: asked })
      let scope = asked
      const d = scope.actor === undefined ? undefined : byName.get(scope.actor)
      if (scope.actor !== undefined && d === undefined) return json(404, { error: `no actor ${JSON.stringify(scope.actor)}` })
      if (d !== undefined && scope.key !== undefined) {
        try { scope = { ...scope, key: canonicalId(d, { actor: d.name, key: scope.key } as ActorId<string>).key } } catch { return json(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, asked.key!) }) }
      }
      const events = provider.events
      if (events === undefined) return unsupportedResponse(provider.platform === "cloudflare"
        ? { error: "a Cloudflare Worker has no process-wide stream of its objects' events", unsupported: "events", instead: "shem events --wrangler <worker> (the objects' event log lines, through wrangler tail <worker> --format json)" }
        : provider.platform === "effect-cluster"
          ? { error: "the Effect Cluster provider has no stream of its events yet", unsupported: "events", instead: "the application served on memory or SQLite (shem serve), followed with shem events --url" }
          : { error: `this server's provider (${provider.platform}) reports no events`, unsupported: "events", instead: "a provider that reports its events (memory, SQLite)" })
      const encoder = new TextEncoder()
      let fiber: Fiber.Fiber<void> | undefined
      // (the keep-alive: a blank line once the stream has sent nothing for `keepAlive` ms, its clock restarted by every
      // line it sends; cleared when the stream ends, ticket 561)
      let quiet: ReturnType<typeof setTimeout> | undefined
      const hush = () => { if (quiet !== undefined) { clearTimeout(quiet); quiet = undefined } }
      const stop = () => { hush(); if (fiber !== undefined) { const f = fiber; fiber = undefined; Effect.runFork(Fiber.interrupt(f)) } }
      const body = new ReadableStream<Uint8Array>({
        // (subscribed before the answer is returned: every event after the request is in it)
        start: (controller) => {
          const blank = encoder.encode("\n")
          const arm = () => { quiet = setTimeout(() => { quiet = undefined; send(blank) }, keepAlive) }
          const send = (bytes: Uint8Array) => {
            hush()
            try { controller.enqueue(bytes) } catch { return }
            arm()
          }
          fiber = Effect.runFork(Stream.runForEach(events, (e) => Effect.sync(() => {
            const line = eventLine(e, Date.now())
            if (inEventScope(line, scope)) send(encoder.encode(`${JSON.stringify(line)}\n`))
          })).pipe(Effect.ensuring(Effect.sync(() => { hush(); try { controller.close() } catch { /* cancelled already */ } }))))
          arm()
          signal.addEventListener("abort", stop, { once: true })
        },
        cancel: stop
      })
      return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } })
    }
    /** An inspection route behind the gate (`inspectionGate`, the one every router runs: 403 without a verifier, 401 for
     *  what it refuses), before anything about the route is read. */
    const gated = async (request: Request): Promise<Response> => {
      const refused = await Effect.runPromise(inspectionGate(inspection, request))
      return refused === undefined ? inspect(request) : json(refused.status, refused.body)
    }
    /**
     * `POST /<actor>/<key>/<method>/receipts/<handle>/cancel` (ticket 70): the submitted invocation interrupted, as its
     * caller going away would, answered 200 once it has ended: `{"cancelled", "end"}` (`internal/cancel.ts`). 400 for a
     * path not URI-encoded or a key that does not decode; 404 for no such actor, method or actor with that key (as
     * attach answers them); 501 where the provider cannot cancel. No body is read: the receipt's handle says it all. No
     * verifier of its own: whoever holds a receipt can already interrupt its invocation, by attaching and going away.
     */
    const cancelRoute = async (path: CancelPath | "bad"): Promise<Response> => {
      if (path === "bad") return json(400, { error: "the path is not URI-encoded" })
      const d = byName.get(path.actor)
      if (!d) return json(404, { error: `no actor ${JSON.stringify(path.actor)}` })
      if (!Object.hasOwn(d.methods, path.method))
        return json(404, { error: `${d.name} has no method ${JSON.stringify(path.method)}`, unavailable: { kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method: path.method }, ran: true } satisfies UnavailableJson })
      let id: ActorId<string>
      try { id = canonicalId(d, { actor: path.actor, key: path.key } as ActorId<string>) } catch { return json(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, path.key) }) }
      if (provider.cancel === undefined) return unsupportedResponse(CANNOT_CANCEL(provider.platform))
      const started = await Effect.runPromiseExit(provider.start(path.actor, { id }))
      if (Exit.isFailure(started)) return json(404, { error: `no actor ${JSON.stringify(path.actor)} with key ${JSON.stringify(id.key)}` })
      const c = await Effect.runPromiseExit(provider.cancel(d, path.method, path.handle, id))
      if (Exit.isFailure(c)) return json(500, { defect: "the call could not be cancelled" })
      return isUnsupported(c.value) ? unsupportedResponse(c.value) : json(200, c.value)
    }
    /**
     * `POST /<actor>/<key>/<method>/timers/<id>/cancel` and `POST /fn/<name>/timers/<id>/cancel` (ticket 71): a timed
     * trigger dropped if it has not fired, answered 200 `{"cancelled": <bool>}` (`internal/timers.ts`). 400 for a path
     * not URI-encoded or a key that does not decode; 404 for no such actor, method or function (as the call routes
     * answer them); 501 where the provider cannot cancel. No body is read, no actor is started (the provider keeps the
     * timer, not the actor), and no verifier of its own: as every call route, a router behind `Http.verified` verifies it.
     */
    const timerRoute = async (path: TimerCancelPath | "bad"): Promise<Response> => {
      if (path === "bad") return json(400, { error: "the path is not URI-encoded" })
      let target = path.target
      if ("fn" in target) {
        if (!Object.hasOwn(Object.fromEntries(fns), target.fn) || !fns.has(target.fn)) return json(404, { error: `no function ${JSON.stringify(target.fn)}` })
      } else {
        const d = byName.get(target.actor)
        if (!d) return json(404, { error: `no actor ${JSON.stringify(target.actor)}` })
        if (!Object.hasOwn(d.methods, target.method))
          return json(404, { error: `${d.name} has no method ${JSON.stringify(target.method)}`, unavailable: { kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method: target.method }, ran: false } satisfies UnavailableJson })
        try { target = { ...target, key: canonicalId(d, { actor: target.actor, key: target.key } as ActorId<string>).key } } catch { return json(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, target.key) }) }
      }
      if (provider.cancelTimer === undefined) return unsupportedResponse(CANNOT_CANCEL_TIMER(provider.platform))
      const c = await Effect.runPromiseExit(provider.cancelTimer(target, path.timer))
      if (Exit.isFailure(c)) return json(500, { defect: "the timer could not be cancelled" })
      return isUnsupported(c.value) ? unsupportedResponse(c.value) : json(200, c.value)
    }
    return async (request: Request): Promise<Response> => {
      // (an inspection route, `GET` only (decision 496): behind the gate, 403 without a verifier)
      if (request.method === "GET") {
        let path: ReturnType<typeof inspectionPath>
        try { path = inspectionPath(request.method, new URL(request.url)) } catch { path = undefined }
        if (path !== undefined) return gated(request)
      }
      if (request.method !== "POST") return json(405, { error: "use POST /<actor>/<key>/<method>, /<actor>, /<actor>/<key>/<method>/receipts[/<handle>] or /fn/<name>" })
      // (`Trigger-At`, an RFC 3339 date-time (`parseRfc3339`, strictly: `new Date` read "1" as a time): on every POST, one
      // that is none is refused, 400, before anything else, the path included, so every route answers it alike, as every
      // Shem server orders it; a good one is read on a function's route and an actor method's, and ignored elsewhere)
      const atHeader = request.headers.get("trigger-at")
      const atGiven = atHeader === null ? undefined : parseRfc3339(atHeader)
      if (atHeader !== null && atGiven === undefined) return json(400, { error: "Trigger-At is not an RFC 3339 date-time (2026-12-24T09:00:00Z)" })
      // ---- POST /<actor>/<key>/<method>/receipts/<handle>/cancel: a submitted invocation cancelled (ticket 70)
      const cancelling = cancelPathOf(request.url)
      if (cancelling !== undefined) return cancelRoute(cancelling)
      // ---- POST /<actor>/<key>/<method>/timers/<id>/cancel, /fn/<name>/timers/<id>/cancel: a timed trigger dropped (ticket 71)
      const dropping = timerCancelPathOf(request.url)
      if (dropping !== undefined) return timerRoute(dropping)
      let parts: Array<string>
      try { parts = new URL(request.url).pathname.split("/").filter(Boolean).map(decodeURIComponent); if (parts.length >= 3 && parts.length <= 5) parts[1] = keyOfSegment(parts[1]!) } catch { return json(400, { error: "the path is not URI-encoded" }) }
      // ---- POST /<actor>: create an actor of the type, its argument the constructor's; answers its key
      if (parts.length === 1) {
        const d = byName.get(parts[0]!)
        if (!d) return json(404, { error: `no actor ${JSON.stringify(parts[0])}` })
        const read = await bodyOf(request)
        if (read instanceof Response) return read
        const arg = argumentOf(d.constructorSchema, read.body, `the actor ${d.name}'s constructor`)
        if (arg instanceof Response) return arg
        const created = await Effect.runPromiseExit(provider.start(d.name, { create: arg.argument, definition: d }))
        return Exit.isSuccess(created) ? json(200, { key: created.value.key }) : json(500, { defect: "the actor could not be created" })
      }
      /** What a request calls: its definition's Schemas, and the call, given its decoded argument. */
      let m: Definition<Signature>
      let open: (argument: unknown) => Promise<unknown | Response>
      /** A call triggered (`Prefer: respond-async`, and at a time with `Trigger-At`): 202 once kept (`accepted`). */
      let fire: ((argument: unknown, key: string) => Promise<Response>) | undefined
      /** An actor method's call submitted: 202 with its receipt, once it is kept. */
      let submit: ((argument: unknown, key: string) => Promise<Response>) | undefined
      // (`Receipt-Retention`, on a submission: how long its record is kept after its end, in whole milliseconds,
      // `Invocation.withRetention`; one that is none is refused, 400)
      const retentionHeader = request.headers.get("receipt-retention")
      // (an `Idempotency-Key` the caller gave, not empty: the call is one per (actor, method, key), decision 714; a key
      // Shem's own client passes on, `Shem-Key`, an implementation's, or one made here, is the invocation's only)
      const keyGiven = (request.headers.get("idempotency-key") ?? "") !== ""
      /** A submitted invocation re-attached by its receipt's handle: its call. */
      let attach: (() => Promise<unknown | Response>) | undefined
      let name: string
      // (a call triggered at a time: `Trigger-At` read on a function's route or an actor method's)
      const at = (parts.length === 2 && parts[0] === "fn") || parts.length === 3 ? atGiven : undefined
      if (parts.length === 2 && parts[0] === "fn") {
        const svc = Object.hasOwn(Object.fromEntries(fns), parts[1]!) ? fns.get(parts[1]!) : undefined
        if (!svc) return json(404, { error: `no function ${JSON.stringify(parts[1])}` })
        m = svc.definition
        name = parts[1]!
        // (suspended: an implementation that throws when called is a crash of the call, which ends interrupted, 409,
        // decision 636, not a rejected handler)
        open = async (argument) => (streams(svc.definition) || receives(svc.definition) ? Ch.suspend(() => svc.call(argument) as never) : Effect.suspend(() => svc.call(argument) as never))
        // a call triggered (`Prefer: respond-async`), at the time a `Trigger-At` header gives (else now): kept by this
        // server's provider (`triggerFunction`) until it has ended, as `Fn.client(F).triggerAt` keeps it there; 202 once
        // kept (ticket 21: through Http.provider it ran in the caller's process, and a restart lost it)
        fire = async (argument, k) => {
          const keep = provider.triggerFunction
          if (keep === undefined) return json(500, { defect: "this server's provider cannot keep a triggered function call" })
          let encoded: unknown
          try { encoded = toJson(svc.definition.schemas.argument, argument) } catch { return json(400, { error: "the argument does not match the method's Schema" }) }
          const kept = await Effect.runPromiseExit(keep(svc, encoded, at ?? new Date(), k, keyGiven))
          // (with a `Trigger-At`, its timer's reference, ticket 71; without one it is sent now: no timer)
          return Exit.isSuccess(kept) ? accepted(at, at === undefined ? undefined : timerRefOf({ fn: name }, typeof kept.value === "string" ? kept.value : freshTimerId())) : json(500, { defect: "the call could not be kept" })
        }
      } else {
        const [actor, key, method, receipts, handle] = parts
        const d = actor ? byName.get(actor) : undefined
        // a method is one the definition declares (not one of Object's: "constructor", "__proto__")
        // (each part named when it is not there, as every Shem router names it: a path of no route's shape, then the
        // actor, then its method; what does exist is not listed, which would show any caller the application's surface)
        if (parts.length < 3 || parts.length > 5 || (parts.length > 3 && receipts !== "receipts") || key === undefined || !method) return json(404, { error: NOT_A_ROUTE })
        if (!d) return json(404, { error: `no actor ${JSON.stringify(actor)}` })
        // (a method of an actor type this server hosts that its definition does not have, one a deploy removed, say:
        // 404, carrying `Unavailable`, so a caller with an earlier definition dies with it, ticket 13; a call did not run,
        // a submitted invocation's receipt may have)
        if (parts.length >= 3 && parts.length <= 5 && d && key !== undefined && method && !Object.hasOwn(d.methods, method))
          return json(404, { error: `${d.name} has no method ${JSON.stringify(method)}`, unavailable: { kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method }, ran: parts.length > 3 } satisfies UnavailableJson })
        m = methodOf(d, method)
        name = method
        /** The actor the path names, started (or a Response saying why not). */
        const idOf = async (): Promise<ActorId<string> | Response> => {
          // the same constructor argument names the same actor however its JSON was spelled
          let id: ActorId<string>
          try { id = canonicalId(d, { actor, key } as ActorId<string>) } catch { return json(400, { error: "the key does not match the actor's constructor", issues: keyIssuesOf(d.constructorSchema, key!) }) }
          const started = await Effect.runPromiseExit(provider.start(actor!, { id }))
          return Exit.isFailure(started) ? json(404, { error: `no actor ${JSON.stringify(actor)} with key ${JSON.stringify(id.key)}` }) : id
        }
        if (parts.length === 3) {
          open = async (argument) => {
            const id = await idOf()
            if (id instanceof Response) return id
            return (provider.client(d, id) as unknown as (msg: unknown) => unknown)({ _tag: method, argument })
          }
          // sent without awaiting it (`Prefer: respond-async`): 202 once sent; with a `Trigger-At` header, at that time,
          // handed to this server's provider's own `triggerAt` (its `trigger` with a time), which keeps it until it has
          // run, as `Actor.client(A).m.triggerAt` keeps it there; 202 once kept (ticket 25: through Http.provider it
          // slept in the caller's process, and a caller gone before its time lost it)
          fire = async (argument, k) => {
            const id = await idOf()
            if (id instanceof Response) return id
            // (an `Idempotency-Key` given: kept by it, one call per (actor, method, key), ticket 141)
            const sent = await Effect.runPromiseExit(provider.trigger(d, id, { _tag: method, argument }, at, k, keyGiven))
            // (with a `Trigger-At`, its timer's reference, ticket 71)
            return Exit.isSuccess(sent) ? accepted(at, at === undefined ? undefined : timerRefOf({ actor: id.actor, key: id.key, method }, typeof sent.value === "string" ? sent.value : freshTimerId()))
              : json(500, { defect: at !== undefined ? "the call could not be kept" : "the call could not be sent" })
          }
        } else if (parts.length === 4) {
          open = async () => json(500, { defect: "unreachable" })
          submit = async (argument, k) => {
            if (retentionHeader !== null && !/^[0-9]{1,15}$/.test(retentionHeader)) return json(400, { error: "Receipt-Retention is not a whole number of milliseconds" })
            const id = await idOf()
            if (id instanceof Response) return id
            const kept = await Effect.runPromiseExit(provider.submit(d, id, { _tag: method, argument }, k, retentionHeader === null ? undefined : Number(retentionHeader), keyGiven))
            return Exit.isSuccess(kept) ? json(202, { actor: { actor: id.actor, key: id.key }, method, handle: kept.value }) : json(500, { defect: "the call could not be submitted" })
          }
        } else {
          open = async () => json(500, { defect: "unreachable" })
          attach = async () => {
            const id = await idOf()
            if (id instanceof Response) return id
            return provider.attach(d, method, handle!, id)
          }
        }
      }
      const method = name
      // (a function or method that streams or receives has no triggered calls: refused, not run now in place of then)
      if (at !== undefined && (streams(m) || receives(m))) return json(400, { error: `${method} streams or receives, so it cannot be triggered` })
      /** A failed end: the encoded error (422), interruption (409), or a defect (500). */
      const endOf = (exit: Exit.Exit<unknown, unknown>): { error: unknown } | { interrupted: true } | { defect: string; unavailable?: UnavailableJson } => {
        const error = Exit.findErrorOption(exit)
        if (Option.isSome(error)) return { error: encode(m.schemas.error, error.value) }
        // (a call the code now running could not serve, ticket 13: said so, so the client dies with the same error)
        const gone = unavailableIn(exit)
        if (gone !== undefined) return unavailableEnd(gone)
        return Exit.hasInterrupts(exit) ? { interrupted: true } : { defect: "the implementation failed unexpectedly" }
      }
      /** The end, encoded: an outcome its Schema refuses is a crash of the call (decision 636), as `executeCall` has it on
       *  every provider and through a table of calls by key (decision 391): reported in `defectReport`'s wording, where
       *  the host reports its defects, and the call ends interrupted (409). Before ticket 118's F1 it was a 500 here only. */
      const finished = (exit: Exit.Exit<unknown, unknown>): { result: unknown } | { error: unknown } | { interrupted: true } | { defect: string; unavailable?: UnavailableJson } => {
        try { return Exit.isSuccess(exit) ? { result: encode(m.schemas.result, exit.value) } : endOf(exit) }
        catch (e) { refusedOutcome(`its ${Exit.isSuccess(exit) ? "result" : "error"} does not encode: ${String(e)}`); return { interrupted: true } }
      }
      /** An outcome its Schema refuses, reported as a crash is, in `defectReport`'s wording, where the host reports its defects. */
      function refusedOutcome(what: string): void {
        const said = defectReport(method, what)
        if (provider.defect !== undefined) provider.defect(said); else console.error(said)
      }
      // the caller's idempotency key (spec §12) becomes the invocation's; with none, a fresh one (every invocation has a key)
      const idempotencyKey = request.headers.get("idempotency-key") ?? request.headers.get(SHEM_KEY) ?? fresh()
      // a call of a method that receives: its body is NDJSON, `{"argument": ...}` first for a call with one, then one
      // line per element sent (`{"element": ...}`), read as they come while the answer streams back (a receipt's call:
      // element lines only)
      const fed = receives(m) && submit === undefined
      const lines = fed ? lineReader(request.body) : undefined
      let argument: unknown
      if (attach !== undefined) {
        // (a receipt's call takes no argument: its invocation has one)
        if (!fed) {
          const read = await bodyOf(request)
          if (read instanceof Response) return read
          if (read.body !== undefined && read.body !== null) return json(400, { error: "a receipt's call takes no argument" })
        }
      } else {
        let body: unknown
        if (lines !== undefined) {
          // (the argument's line is left out for a call with none: a first line that is no argument's is an element)
          const first = await lines(true)
          let o: unknown
          try { o = first === undefined ? undefined : JSON.parse(first) } catch { return json(400, { error: "line 1 sent is not JSON" }) }
          if (o !== null && typeof o === "object" && "argument" in o) body = (o as { argument: unknown }).argument
          else if (first !== undefined) lines.unshift(first)
        } else {
          const read = await bodyOf(request)
          if (read instanceof Response) return read
          body = read.body
        }
        const arg = argumentOf(m.schemas.argument, body, method)
        if (arg instanceof Response) return arg
        argument = arg.argument
      }
      if (submit !== undefined) return submit(argument, idempotencyKey)
      // fire and forget: answered once sent to its actor, not at the call's end (so a client that goes away
      // meanwhile does not interrupt it, as an aborted request interrupts an awaited call)
      const triggered = /(^|[\s,;])respond-async($|[\s,;=])/i.test(request.headers.get("prefer") ?? "") || at !== undefined
      if (fire && !streams(m) && !receives(m) && triggered) return fire(argument, idempotencyKey)
      const keyed = <A>(e: A): A => routerKeyed(e, idempotencyKey, keyGiven)
      const opened = attach !== undefined ? await attach() : await open(argument)
      if (opened instanceof Response) return opened
      /** A re-attach whose receipt has no record (ticket 32): 404, its error tagged, for every route that serves receipts. */
      const notFoundOf = (exit: Exit.Exit<unknown, unknown>): Response | undefined => {
        const e = attach !== undefined ? receiptNotFoundIn(exit) : undefined
        return e !== undefined ? receiptNotFoundResponse(e) : undefined
      }
      /** A streaming re-attach answers once its record is found (or its call has ended), so one not found is a 404. */
      let settle: ((missing: Response | undefined) => void) | undefined
      const ready = attach !== undefined ? new Promise<Response | undefined>((resolve) => { settle = resolve }) : undefined
      const found = (): void => { const s = settle; settle = undefined; s?.(undefined) }
      // (an attach leaves at its bound, its invocation running on, and answers "still running" with what it gave and
      // took, decision 517: the caller attaches again, `Http.provider`, the CLI and the MCP server alike)
      const leave: Leave | undefined = attach !== undefined ? { leaving: false, received: 0, bound: attachBound, taken: false } : undefined
      const withLeave = <A>(e: A): A => (Effect.isEffect(e) ? Effect.provideService(e, AttachLeave, leave) : Ch.provideService(e as never, AttachLeave, leave)) as A
      const attached = <A>(e: A): A => attach === undefined ? e : withLeave((Effect.isEffect(e) ? Effect.provideService(e, AttachFound, found) : Ch.provideService(e as never, AttachFound, found)) as A)
      /** Whether the call ended because its attach left at its bound (its exit interruption only, its caller there). */
      const left = (exit: Exit.Exit<unknown, unknown>): boolean => leave?.leaving === true && !request.signal.aborted && Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
      // what the caller sends, line by line, as the call's input; a body that ends sends nothing more (no end of input
      // is sent, spec §4.3), and a request gone away is the abort's to interrupt
      /** A line sent that is no element: the call is interrupted, and its end is a defect saying why. */
      let bad: string | undefined
      let stop = () => {}
      const call = lines === undefined ? attached(keyed(opened)) : attached(keyed(Ch.fromTransform((_upstream: unknown, scope: Scope.Scope) => {
        let n = 0
        const refuse = (why: string) => Effect.suspend(() => { bad ??= why; stop(); return Effect.never })
        const element: Effect.Effect<unknown> = Effect.flatMap(Effect.promise(() => lines(true).catch(() => undefined)), (line) => {
          if (line === undefined) return Effect.never
          n++
          let o: unknown
          try { o = JSON.parse(line) } catch { return refuse(`line ${n} sent is not JSON`) }
          if (o === null || typeof o !== "object" || !("element" in o)) return refuse(`line ${n} sent is not an element ({"element": ...})`)
          try { return Effect.succeed(fromJson(m.schemas.receives, (o as { element: unknown }).element)) } catch { return refuse(`element ${n} sent does not match the method's Schema`) }
        })
        return Ch.toTransform(opened as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>)(element as never, scope)
      })))
      if (streams(m) || receives(m)) {
        // a client that goes away (cancels the body, or aborts the request) interrupts the invocation
        let fiber: Fiber.Fiber<unknown, unknown> | undefined
        let cancelled = false
        // (an element is taken from the call only once the body has room for it: the body holds one line, and asks for
        // the next as its reader, the HTTP client through the server, takes it, so a slow client holds the call back,
        // and what its caller holds unread is bounded as for any caller, `internal/bounds.ts`; taken eagerly, a client
        // that did not read let the producer run on without bound)
        let wanted: (() => void) | undefined
        /** The elements this attach has written. */
        let given = 0
        let bound: ReturnType<typeof setTimeout> | undefined
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            const line = (v: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(v) + "\n"))
            const room = Effect.callback<void>((resume) => {
              if ((controller.desiredSize ?? 1) > 0) return resume(Effect.void)
              wanted = () => { wanted = undefined; resume(Effect.void) }
            })
            // (an element its Schema refuses to encode is a crash of the call, as its end's is: `finished`)
            const written = (e: unknown) => Effect.suspend(() => {
              let value: unknown
              try { value = encode(m.schemas.emits, e) } catch (err) { refusedOutcome(`an element does not encode: ${String(err)}`); return Effect.interrupt }
              line({ element: value }); given++
              return Effect.void
            })
            fiber = Effect.runFork(Ch.runForEach(call as never, (e: unknown) => Effect.andThen(Effect.andThen(Effect.sync(found), room), written(e))) as Effect.Effect<unknown, unknown>)
            stop = () => { if (fiber) Effect.runFork(Fiber.interrupt(fiber)) }
            // (unless the provider applies the bound where the attach is served, `AtBound`: then it ends the call as left)
            if (leave !== undefined) bound = setTimeout(() => { if (leave.taken) return; leave.leaving = true; stop() }, attachBound)
            if (bad !== undefined) stop()
            request.signal.addEventListener("abort", () => { if (fiber) Effect.runFork(Fiber.interrupt(fiber)) })
            if (request.signal.aborted) Effect.runFork(Fiber.interrupt(fiber))   // gone before it started
            // (not awaited here: the body asks for more, `pull`, only once `start` has returned)
            void Effect.runPromise(Fiber.await(fiber)).then((exit) => {
              if (bound !== undefined) clearTimeout(bound)
              // (a re-attach whose record was not found answers 404, not this body)
              if (settle !== undefined) { const missing = notFoundOf(exit); if (missing !== undefined) { settle(missing); settle = undefined; return } found() }
              if (request.signal.aborted || cancelled) return
              // (a re-attach whose record went under it mid-stream (its reader's lease lapsed past the deadline): its end
              // line is the 404's body, the error tagged `ReceiptNotFound`, which `Http.provider` fails the call with;
              // no method's Schema encodes it, so `finished` would make it a defect)
              const lost = attach !== undefined && bad === undefined ? receiptNotFoundIn(exit) : undefined
              // (left at its bound: its last line says so, with the elements it wrote and those of its caller's that
              // reached the invocation, decision 517)
              const running = bad === undefined && lost === undefined && left(exit) ? { running: { elements: given, received: leave!.received } } : undefined
              line(bad !== undefined ? { defect: bad } : lost !== undefined ? receiptNotFoundJson(lost) : running ?? finished(exit))
              controller.close()
            })
          },
          pull: () => { wanted?.() },
          cancel: async () => { cancelled = true; if (fiber) await Effect.runPromise(Fiber.interrupt(fiber)) }
        }, { highWaterMark: 1 })
        const missing = ready === undefined ? undefined : await ready
        if (missing !== undefined) return missing
        return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } })
      }
      const fiber = Effect.runFork(call as Effect.Effect<unknown, unknown>)
      request.signal.addEventListener("abort", () => { Effect.runFork(Fiber.interrupt(fiber)) })
      if (request.signal.aborted) Effect.runFork(Fiber.interrupt(fiber))   // gone before it started (the listener came too late)
      const bound = leave === undefined ? undefined : setTimeout(() => { if (leave.taken) return; leave.leaving = true; Effect.runFork(Fiber.interrupt(fiber)) }, attachBound)
      const exit = await Effect.runPromise(Fiber.await(fiber))
      if (bound !== undefined) clearTimeout(bound)
      // (left at its bound, decision 517: 202, still running; its caller attaches again)
      if (left(exit)) return json(202, { running: { elements: 0, received: 0 } })
      const missing = notFoundOf(exit)
      if (missing !== undefined) return missing
      const end = finished(exit)
      // (its status, and `Retry-After` for `Exhausted`, decision 591, as every provider's router answers it, decision 635)
      const { status, headers } = endStatus(end)
      return new Response(JSON.stringify("result" in end ? end.result ?? null : end), { status, headers: { "content-type": "application/json", ...headers } })
    }
  }) as never as never

/**
 * The lines of a streamed body, as they arrive: each call gives the next one (`skipEmpty`: the next that is not
 * blank), or `undefined` once the body has ended.
 */
const lineReader = (body: Request["body"]) => {
  const reader = body?.pipeThrough(new TextDecoderStream()).getReader()
  const buffered: Array<string> = []
  let rest = ""
  let done = reader === undefined
  return Object.assign(async (skipEmpty: boolean): Promise<string | undefined> => {
    for (;;) {
      const l = buffered.shift()
      if (l !== undefined) { if (skipEmpty && l.trim() === "") continue; return l }
      if (done) {
        if (rest === "") return undefined
        const last = rest.replace(/\r$/, "")
        rest = ""
        if (skipEmpty && last.trim() === "") return undefined
        return last
      }
      const { done: ended, value } = await reader!.read()
      if (ended) { done = true; continue }
      const ls = (rest + value).split("\n")
      rest = ls.pop() ?? ""
      buffered.push(...ls.map((x) => x.replace(/\r$/, "")))
    }
  }, { /** A line read back, to be read again first. */ unshift: (line: string) => { buffered.unshift(line) } })
}

/**
 * The OpenAPI 3.1 document of the routes `Http.handler(...definitions)` answers (every Shem router answers the same):
 * each actor's create (`POST /<actor>`), each method's call, submit and attach, each function's call; their bodies'
 * JSON Schemas from the definitions' Schemas, NDJSON for a call that streams or receives (the schema one line's),
 * the `Idempotency-Key`, `Prefer` and `Trigger-At` headers, and each status with its body. `shem schema --openapi`
 * prints the same document. `options`: `title` and `version` (`info`; else "shem application" and "0.0.0"), and
 * `servers`, base URLs. No router serves it (decision 487): an application that wants to serves it itself, behind
 * its own verifier:
 *
 *     const doc = JSON.stringify(Http.openApi([Counter, Greet], { title: "counter", version: "1.0.0" }))
 *     const docs: Http.Handler = async () => new Response(doc, { headers: { "content-type": "application/json" } })
 *     const handle = Http.verified(partnerToken)(docs)
 */
export const openApi: (definitions: ReadonlyArray<ActorDefinitionBase<any, any, any> | Fn<any>>, options?: OpenApiOptions) => OpenApiDocument = openApiOf
export type { OpenApiDocument, OpenApiOptions }

/** A fetch handler. */
export type Handler = (request: Request) => Promise<Response>
/** Whether a request is genuine, given its body's bytes, as they were sent
 *  (verify a signature, a token, a source address). */
export type Verifier = (request: Request, body: Uint8Array) => Effect.Effect<boolean>

/**
 * A handler that answers only verified requests: others get 401 and reach
 * no actor. Composes with any fetch handler, `Http.handler`'s or another:
 *
 *     const handle = Http.verified(Http.hmacSha256({ header: "x-hub-signature-256",
 *       secret, prefix: "sha256=" }))(yield* Http.handler(Repo))
 */
export const verified = (verify: Verifier) => (handle: Handler): Handler => async (request) => {
  const body = new Uint8Array(await request.clone().arrayBuffer())
  const ok = await Effect.runPromise(Effect.catchCause(verify(request, body), () => Effect.succeed(false)))
  return ok ? handle(request) : json(401, { error: "the request is not verified" })
}

/** The signing side of `hmacSha256`: the header carrying the body's
 *  HMAC-SHA256 signature (for a client of a verified endpoint, such as
 *  `WorkspaceRemote.layer`'s `headers`). */
export const signHmacSha256 = (options: { readonly header: string; readonly secret: string; readonly prefix?: string }) => {
  hmacOptions("Http.signHmacSha256", options)
  return async (body: Uint8Array): Promise<Record<string, string>> => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(options.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body as Uint8Array<ArrayBuffer>))
    return { [options.header]: (options.prefix ?? "") + Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("") }
  }
}

/** A verifier for an HMAC-SHA256 signature of the body's bytes, hex-encoded in
 *  `header` (after `prefix`, if any), as GitHub, Stripe-style and most
 *  webhook senders sign; compared in constant time. */
export const hmacSha256 = (options: { readonly header: string; readonly secret: string; readonly prefix?: string }): Verifier => {
  hmacOptions("Http.hmacSha256", options)
  return (request, body) => Effect.promise(async () => {
    const given = request.headers.get(options.header)
    const prefix = options.prefix ?? ""
    if (given === null || !given.startsWith(prefix)) return false
    const enc = new TextEncoder()
    const key = await crypto.subtle.importKey("raw", enc.encode(options.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body as Uint8Array<ArrayBuffer>))
    const expected = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")
    const actual = given.slice(prefix.length).toLowerCase()
    if (actual.length !== expected.length) return false
    let diff = 0
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i)
    return diff === 0
  })
}

/**
 * A verifier for a bearer token: `Authorization: Bearer <token>`, compared in constant time; a request without one,
 * with another scheme or with another token is refused (401). The inspection routes' verifier (decision 496: a body's
 * HMAC signs nothing a `GET` sends, so it would be one constant, replayable for ever); a client sends it with `-H`, a
 * named target's `headers`, or `Http.provider`'s `headers`:
 *
 *     const handle = yield* Http.handler(Counter, { inspection: Http.bearer({ token: process.env.SHEM_INSPECT_TOKEN! }) })
 *     // shem actors counter --url https://app.example.com -H "Authorization: Bearer $SHEM_INSPECT_TOKEN"
 *
 * The token must be a non-empty string (an unset environment variable would let anyone in).
 */
export const bearer = (options: { readonly token: string }): Verifier => {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error(`Http.bearer: the options ${shown(options)} are not an object`)
  refuseUnknownKeys("Http.bearer", options, ["token"])
  if (typeof options.token !== "string") throw new Error(`Http.bearer: token ${shown(options.token)} is not a string (a missing token would let anyone in)`)
  if (options.token === "") throw new Error("Http.bearer: the token is empty")
  const expected = new TextEncoder().encode(options.token)
  return (request) => Effect.sync(() => {
    const given = request.headers.get("authorization")
    const m = given === null ? null : /^Bearer[ \t]+(.*)$/i.exec(given)
    if (m === null) return false
    const actual = new TextEncoder().encode(m[1]!.trim())
    // (constant time: every byte of the longer compared, the lengths folded in)
    let diff = actual.length ^ expected.length
    for (let i = 0; i < Math.max(actual.length, expected.length); i++) diff |= (actual[i] ?? 0) ^ (expected[i] ?? 0)
    return diff === 0
  })
}

/**
 * A client-only provider over an `Http.handler` endpoint (a Shem
 * application hosted on memory, SQLite or Effect Cluster, or on Cloudflare,
 * whose Worker serves the same routes), so Effect code elsewhere calls
 * those actors with the ordinary client API:
 *
 *     const env = ShemProvider.remote({ actors: [Counter] }).pipe(
 *       Layer.provideMerge(Http.provider("https://shem.example.com")))
 *     const c = Actor.client(Counter)({ start: 0 })
 *     yield* c.next()                       // POST /counter/<key>/next
 *
 * Calls and streams (NDJSON) decode through the methods' Schemas; an error
 * is the method's error, a 409 an interruption, anything else a defect.
 * The caller's idempotency key travels as the `Idempotency-Key` header,
 * and interrupting a call aborts its request (which interrupts the
 * invocation). Functions resolved with `ShemProvider.remote({ functions })`
 * are called at `POST /fn/<name>`. `Actor.create` creates where the
 * endpoint runs (`POST /<actor>`), `.submit` keeps the invocation there and
 * `Invocation.attach` re-attaches to it (`.../receipts`), and a call that
 * receives streams what its caller pipes in as its request's body while
 * the answer streams back (a `fetch` that sends a body as it is made, as
 * Node's does; `headers` computed from the body see its first line). It
 * hosts nothing. A `trigger` or `triggerAt` is kept where the endpoint
 * runs, until the call has run, and returns once the endpoint says so:
 * an actor method's (`Actor.client(A).m.trigger`, `.triggerAt`) at
 * `POST /<actor>/<key>/<method>`, a function's (`Fn.client(F).triggerAt`)
 * at `POST /fn/<name>`, each with `Prefer: respond-async` and, at a time,
 * a `Trigger-At` header. The answer must be 202 with
 * `Preference-Applied: respond-async` and, for a time, `Trigger-At`
 * echoing it; any other is a defect (a server that ignores either would
 * run the call now, unawaited or before its time).
 */
export const provider = (url: string, options: {
  readonly fetch?: typeof fetch
  /** Headers for each request: fixed (a token), or computed from its body
   *  (a signature, for an `Http.verified` endpoint: `Http.signHmacSha256`). */
  readonly headers?: Record<string, string> | ((body: Uint8Array) => Promise<Record<string, string>>)
} = {}): Layer.Layer<ShemProvider> => {
  // (a key it does not read is refused: a misspelled `fetch` fell back to the global one, adversarial pass 102)
  refuseNonObject("Http.provider", options)
  refuseUnknownKeys("Http.provider", options, ["fetch", "headers"])
  // (a value of another type, a fetch that is no function or headers that are not strings, is refused when given, not
  // at each call; null reads as not given; pass 109, as WorkspaceRemote.layer)
  if (options.fetch !== null) refuseValue("Http.provider", "fetch", options.fetch, isFunction, "a function (fetch's shape)")
  if (options.headers !== null) refuseValue("Http.provider", "headers", options.headers, (h) => isFunction(h) || isStringRecord(h), "a record of strings, or a function of the body giving one")
  // (the transport: the runtime's own `fetch` unless one is given. In Node, whose `fetch` cuts an answer at 300 s, the
  // caller passes `longFetch` from `shem/node`; this module names no Node-only transport, so no graph for a Worker, a
  // browser or Golem's QuickJS reaches undici, ticket 563)
  const send = options.fetch ?? fetch
  const base = url.replace(/\/+$/, "")
  const unsupported = (what: string) => Effect.die(new Error(`Http.provider is a client of ${base}: it cannot ${what}`))
  /** POST a JSON body to `path`, with the caller's idempotency key and this provider's headers. */
  // (`stream`: a body sent as it is made, NDJSON, for a call that receives; its headers are computed from what is known
  // when it starts, its first line)
  // (`at`: a call triggered at that time, its `Trigger-At` header)
  // (`retention`: a submission's, its `Receipt-Retention` header)
  // (`resend`: a request it is lawful to make twice (an attach: ticket 134), sent once more when its connection is reset
  // before any answer (a stale pooled connection the server had closed: `resetOf`); the reset connection is gone, so
  // the second goes on another. A body sent as it is made cannot be sent again, so its request is not.)
  // (`keyed`: the key is the one its caller gave, sent as `Idempotency-Key`, so the call is one per (actor, method,
  // key) there; else the key is passed on as `Shem-Key`, the invocation's key only, decision 714)
  const post = async (path: string, body: unknown, key: string | undefined, signal: AbortSignal, async = false, stream?: { readonly first: Uint8Array; readonly body: ReadableStream<Uint8Array> }, at?: Date, retention?: number, resend = false, keyed = false) => {
    const bytes = stream !== undefined ? stream.first : new TextEncoder().encode(body === undefined ? "" : JSON.stringify(body))
    const extra = typeof options.headers === "function" ? await options.headers(bytes) : options.headers
    const once = () => send(`${base}${path}`, {
      method: "POST", signal,
      // (a header named idempotency-key is the call's own, never `headers`': a fixed one would make
      // every call one invocation, decision 277)
      headers: { "content-type": stream !== undefined ? "application/x-ndjson" : "application/json", ...Object.fromEntries(Object.entries(extra ?? {}).filter(([h]) => h.toLowerCase() !== "idempotency-key" && h.toLowerCase() !== SHEM_KEY)), ...(key ? { [keyed ? "idempotency-key" : SHEM_KEY]: key } : {}), ...(async ? { prefer: "respond-async" } : {}), ...(at ? { "trigger-at": at.toISOString() } : {}), ...(retention !== undefined ? { "receipt-retention": String(retention) } : {}) },
      ...(stream !== undefined ? { body: stream.body, duplex: "half" } : body === undefined ? {} : { body: bytes })
    } as RequestInit)
    if (!resend || stream !== undefined) return once()
    try { return await once() } catch (e) {
      if (signal.aborted || resetOf(e) === undefined) throw e
      return once()
    }
  }
  /** A request's failure as its caller hears it: a connection reset before any answer (`resetOf`) is `Unavailable`
   *  (`Unconfirmed`, `ran: true`: the server may have had the request), naming the actor or function of `path`; any
   *  other failure as it is (ticket 134: a reset was a defect of its own, a `TypeError`). */
  const lostOf = (path: string, e: unknown): unknown => {
    const code = resetOf(e)
    if (code === undefined) return e
    const fn = path.startsWith("/fn/")
    const segment = path.split("/")[fn ? 2 : 1] ?? ""
    let name = segment
    try { name = decodeURIComponent(segment) } catch { /* as sent */ }
    return new Unavailable(unconfirmedFields(fn ? "function" : "actor", name, `its connection to ${base} was reset (${code}) before any answer, so whether the server had the request is not known`))
  }
  /** A response's JSON body; one that is not JSON (a proxy's error page) is a defect naming the status. */
  const jsonOf = (r: Response): Effect.Effect<unknown> => Effect.flatMap(Effect.promise(() => r.text()), (text) => {
    try { return Effect.succeed(text === "" ? null : JSON.parse(text) as unknown) }
    catch { return Effect.die(new Error(`${base} answered ${r.status} with a body that is not JSON: ${text.slice(0, 200)}`)) }
  })
  /** How JSON from the endpoint becomes values: through a definition's Schemas, or left as JSON. */
  /** (`receipt`: a re-attach's, whose stream may end with a line tagged `ReceiptNotFound`, its record gone under it) */
  interface Decode { readonly result: (j: unknown) => unknown; readonly error: (j: unknown) => unknown; readonly element: (j: unknown) => unknown; readonly receipt?: boolean }
  const decoding = (m: Definition<Signature>): Decode => ({
    result: (j) => fromJson(m.schemas.result, j), error: (j) => fromJson(m.schemas.error, j), element: (j) => fromJson(m.schemas.emits, j)
  })
  const asJson: Decode = { result: (j) => j, error: (j) => j, element: (j) => j }
  /** The end a response describes: a result (200), an error (422), interruption (409), or a defect. */
  const ending = (decode: Decode, status: number, json: unknown): Effect.Effect<unknown, unknown> =>
    status === 200 ? Effect.succeed(decode.result(json))
      // (a fire-and-forget request, sent: `Prefer: respond-async`)
      : status === 202 ? Effect.void
      : status === 422 ? Effect.fail(decode.error((json as { error: unknown }).error))
      : status === 409 ? Effect.interrupt
      // (a receipt with no record, ticket 32: the typed error, as every provider fails an attach)
      : status === 404 && receiptNotFoundOf(json) !== undefined ? Effect.fail(receiptNotFoundOf(json)!)
      : (status === 500 || status === 404 || status === 503) && unavailableJson(json) ? Effect.die(unavailableOf((json as { unavailable: UnavailableJson }).unavailable))
      : Effect.die(new Error(`${base} answered ${status}: ${JSON.stringify(json)}`))
  /**
   * One call to `path`: an Effect, or, if it streams, a Channel of the NDJSON
   * lines (each an element, the last the end). A stream's request lives as long
   * as the stream's scope: interrupting the caller, or dropping the stream,
   * aborts it, which interrupts the invocation.
   */
  // (`body` made when the call runs, not when it is made: an argument that does not encode is a defect of the call's
  // Effect, as on memory, not an exception out of the client; adversarial pass 99)
  // (`feed`: a call that receives: its body streams, NDJSON, `{"argument": ...}` first (`argument`: not for a receipt's call),
  // then each element the caller pipes in, as `{"element": ...}`, encoded by `element`, while the answer streams back)
  const invoke = (path: string, body: () => unknown, decode: Decode, streaming: boolean, async = false,
    feed?: { readonly argument: boolean; readonly element: (v: unknown) => unknown }): unknown => {
    // (a receipt's call attaches again while its router answers "still running", decision 517: `reattaching`; what it
    // sends, a method that receives, made again for each request from what the last one passed on, `streamOf`)
    type Body = { readonly first: Uint8Array; readonly body: ReadableStream<Uint8Array> }
    // (an attach's requests are resent once on a reset connection, ticket 134; a call's are not: a call made again may
    // run again unless its caller gave its key (decision 714), and resending one that was given is ticket 148's; either
    // reset is `Unavailable`, `lostOf`)
    const respond = (signal?: AbortSignal, streamOf?: (running: Running | undefined) => Body) => Effect.flatMap(callKey, ({ key, keyed }) =>
      Effect.tryPromise({ try: (own) => {
        const once = (running: Running | undefined) => { const stream = streamOf?.(running); return post(path, stream ? undefined : body(), key, signal ?? own, async, stream, undefined, undefined, decode.receipt === true, keyed) }
        return decode.receipt === true ? reattaching(once) : once(undefined)
      }, catch: (e) => lostOf(path, e) }).pipe(Effect.orDie))
    if (!streaming && feed === undefined) return Effect.flatMap(respond(), (r) => Effect.flatMap(jsonOf(r), (json) => ending(decode, r.status, json)))
    return Ch.fromTransform((upstream: Pull.Pull<unknown, unknown, unknown>, scope: Scope.Scope) => Effect.gen(function* () {
      const controller = new AbortController()
      yield* Scope.addFinalizer(scope, Effect.sync(() => controller.abort()))
      let streamOf: ((running: Running | undefined) => Body) | undefined
      if (feed !== undefined) {
        const enc = new TextEncoder()
        let sink: ReadableStreamDefaultController<Uint8Array> | undefined
        // (the caller's next element taken from its input only once the body has room for it: fetch reads the body as
        // the connection takes it, and the endpoint reads it as its call has room, `bounds.ts`, so a slow endpoint
        // holds the caller back; between two requests of a receipt's call there is no body, and the caller waits)
        let room: (() => void) | undefined
        const wake = () => { const r = room; room = undefined; r?.() }
        /** The element lines this request's body was given (a receipt's call: those its router may not have passed
         *  on, sent again to the next, decision 517), and whether the caller's input has ended. */
        let sent: Array<Uint8Array> = []
        let inputDone = false
        const close = () => { try { sink?.close() } catch { /* the request is gone */ } }
        // (`{"argument": ...}` first, left out for none)
        const argument = feed.argument ? body() : undefined
        const first = enc.encode(argument === undefined ? "" : `${JSON.stringify({ argument })}\n`)
        const opened = (lines: ReadonlyArray<Uint8Array>): Body => ({ first, body: new ReadableStream<Uint8Array>({ start: (c) => {
          sink = c
          if (first.length > 0) c.enqueue(first)
          for (const l of lines) c.enqueue(l)
          if (inputDone) c.close()
        }, pull: () => { wake() }, cancel: () => { wake() } }, { highWaterMark: 64 }) })
        // (the first request's body made now, so what the caller pipes in before it is sent is in it)
        const firstBody = opened([])
        streamOf = (running) => {
          if (running === undefined) return firstBody
          sent = sent.slice(running.received)
          return opened(sent)
        }
        // (what the caller pipes in goes as it comes; its end closes the body, which the endpoint reads as no more
        // elements, not as an end of input: none is sent, spec §4.3)
        controller.signal.addEventListener("abort", wake)
        const hasRoom = () => { try { return (sink?.desiredSize ?? 0) > 0 } catch { return false } }
        const roomInBody: Effect.Effect<void> = Effect.suspend(() => hasRoom() || controller.signal.aborted ? Effect.void
          : Effect.flatMap(Effect.callback<void>((resume) => { room = () => resume(Effect.void) }), () => roomInBody))
        const forward = Effect.forever(Effect.flatMap(upstream, (v) => Effect.andThen(roomInBody, Effect.sync(() => {
          const l = enc.encode(`${JSON.stringify({ element: feed.element(v) })}\n`)
          if (decode.receipt === true) sent.push(l)
          try { sink!.enqueue(l) } catch { /* between two requests: sent with the next, `sent` */ }
        }))))
        yield* Effect.forkIn(Effect.ensuring(Effect.ignore(forward), Effect.sync(() => { inputDone = true; close() })), scope)
      }
      const r = yield* respond(controller.signal, streamOf)
      if (r.status !== 200 || !r.body) {
        const json = yield* jsonOf(r)
        return Effect.flatMap(ending(decode, r.status, json), (v) => Cause.done(v))   // the end, without elements
      }
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffered: Array<string> = [], rest = ""
      const next: Effect.Effect<unknown, unknown> = Effect.suspend(() => {
        const line = buffered.shift()
        if (line !== undefined) {
          let o: { element?: unknown; result?: unknown; error?: unknown; interrupted?: true; defect?: string; unavailable?: UnavailableJson }
          try { o = JSON.parse(line); if (typeof o !== "object" || o === null) throw new Error("not an object") }
          catch { return Effect.die(new Error(`${base} answered 200 with a stream that is not NDJSON: ${line.slice(0, 200)}`)) }
          if ("element" in o) return Effect.succeed(decode.element(o.element))
          if ("result" in o) return Cause.done(decode.result(o.result))
          if ("error" in o) return Effect.fail((decode.receipt === true ? receiptNotFoundOf(o) : undefined) ?? decode.error(o.error))
          return o.interrupted ? Effect.interrupt : unavailableJson(o) ? Effect.die(unavailableOf(o.unavailable!)) : Effect.die(new Error(o.defect ?? "the stream ended with a defect"))
        }
        return Effect.flatMap(Effect.promise(() => reader.read()), ({ done, value }) => {
          if (done) { if (rest === "") return Effect.die(new Error("the stream ended without an end")); buffered = [rest]; rest = ""; return next }
          const lines = (rest + value).split("\n")
          rest = lines.pop() ?? ""
          buffered = lines.filter((l) => l !== "")
          return next
        })
      })
      return next
    }))
  }
  const streams = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never"
  const receives = (m: Definition<Signature>) => m.schemas.receives.ast._tag !== "Never"
  const actorPath = (id: ActorId<string>, method: string) => `/${encodeURIComponent(id.actor)}/${keySegment(id.key)}/${encodeURIComponent(method)}`
  /** An actor's method: POST /<actor>/<key>/<method>, decoded by the method's Schemas. */
  // (`async`: fire and forget, answered once sent by an endpoint that knows `Prefer: respond-async`, else at its end)
  // (a method that receives: its body streams, `{"argument": ...}` then each element the caller pipes in)
  const call = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, async = false): unknown => {
    const m = methodOf(d, method)
    // (no body for an argument taking nothing, or left out where the types let it be: decision 255)
    const none = takesNothingOf(m.schemas.argument) || (argument === undefined && mayBeLeftOut(m.schemas.argument))
    return invoke(actorPath(id, method), () => none ? undefined : toJson(m.schemas.argument, argument), decoding(m), streams(m), async,
      receives(m) ? { argument: true, element: (v) => toJson(m.schemas.receives, v) } : undefined)
  }
  /** The functions resolved through this provider, by name (their definitions say whether they stream). */
  const functions = new Map<string, Definition<Signature>>()
  /** A function: POST /fn/<name>, JSON in and out (`remote` decodes with the caller's definition; what a function that
   *  receives is sent comes encoded too). */
  const callFunction = (f: Definition<Signature>, argument: unknown): unknown =>
    // (no body for an argument taking nothing, as for a method)
    invoke(`/fn/${encodeURIComponent(f.name)}`, () => takesNothingOf(f.schemas.argument) ? undefined : argument, asJson, streams(f), false,
      receives(f) ? { argument: true, element: (v) => v } : undefined)
  /** A JSON answer that must have `status`; any other is a defect naming what was asked. */
  const expect = <A>(what: string, status: number, r: Response, read: (json: unknown) => A | undefined): Effect.Effect<A> =>
    Effect.flatMap(jsonOf(r), (j) => {
      const got = r.status === status ? read(j) : undefined
      return got !== undefined ? Effect.succeed(got) : Effect.die(new Error(`${base} answered ${r.status} to ${what}: ${JSON.stringify(j)}`))
    })
  // (none of these is resent on a reset connection: a creation, submission, trigger or cancel made twice may do twice
  // or answer otherwise; a reset is `Unavailable`, `lostOf`)
  const posted = (path: string, body: unknown, key?: string, at?: Date, async = at !== undefined, retention?: number, keyed = false) => Effect.orDie(Effect.tryPromise({ try: (signal) => post(path, body, key, signal, async, undefined, at, retention, false, keyed), catch: (e) => lostOf(path, e) }))
  /**
   * A triggered call's answer: 202 with `Preference-Applied: respond-async` (the server kept the call rather than running
   * it now and awaiting it), and, for one at a time, a `Trigger-At` echoing that time. Anything else is a defect naming
   * what is missing: an older server that ignores `Prefer` or `Trigger-At` runs the call now (at once, before its time),
   * and that must not pass as kept. (A defect, as every other answer outside the protocol is here (`expect`): the
   * Provider's `trigger` has no error channel, and a caller cannot recover from a server that speaks another protocol.)
   */
  // (at a time, the timer's id the server's `Shem-Timer` gives, ticket 71; an older server's none)
  const kept = (what: string, r: Response, at: Date | undefined): Effect.Effect<string | void> => Effect.flatMap(expect(what, 202, r, () => true as const), (): Effect.Effect<string | void> => {
    const applied = (r.headers.get("preference-applied") ?? "").split(",").some((t) => t.trim().toLowerCase() === "respond-async")
    if (!applied) return Effect.die(new Error(`${base} answered 202 to ${what} without Preference-Applied: respond-async, so it may not have kept the call (a server that does not know Shem's triggered calls)`))
    if (at === undefined) return Effect.void
    const echo = r.headers.get("trigger-at")
    const echoed = echo === null ? undefined : parseRfc3339(echo)
    const timer = r.headers.get(SHEM_TIMER)
    return echoed?.getTime() === at.getTime() ? Effect.succeed(timer ?? undefined)
      : Effect.die(new Error(`${base} answered 202 to ${what} with ${echo === null ? "no Trigger-At" : `Trigger-At: ${echo}`}, not ${at.toISOString()}, so it did not keep the call for its time (a server that ignores Trigger-At runs it now)`))
  })
  const p: Provider = {
    platform: `http:${base}`,
    host: () => unsupported("host actors (host them where its endpoint runs)"),
    register: () => unsupported("register functions"),
    // a creation: POST /<actor>, the argument encoded with the caller's definition (as a call's is), answered the new key
    start: (actor, how) => !("create" in how) ? Effect.succeed(how.id) : Effect.suspend(() => {
      const ctor = how.definition?.constructorSchema
      const none = ctor === undefined ? how.create === undefined : takesNothingOf(ctor) || (how.create === undefined && mayBeLeftOut(ctor))
      return Effect.flatMap(posted(`/${encodeURIComponent(actor)}`, none ? undefined : ctor ? toJson(ctor, how.create) : how.create),
        (r) => expect(`the creation of a ${actor}`, 200, r, (j) => typeof (j as { key?: unknown } | null)?.key === "string" ? { actor, key: (j as { key: string }).key } as ActorId<string> : undefined))
    }),
    client: (d, id) => ((message: { readonly _tag: string; readonly argument: unknown }) => call(d, id, message._tag, message.argument)) as never,
    // a function: POST /fn/<name>, JSON in and out (`remote` decodes with the caller's definition)
    call: (name, argument) => {
      const f = functions.get(name)
      if (!f) return unsupported(`call ${name}: resolve it first (ShemProvider.remote({ functions: [...] }))`) as never
      return callFunction(f, argument) as never
    },
    registry: unsupported("list what the endpoint offers"),
    // an endpoint serves what it serves: a definition it does not have shows up as a 404 on use
    resolve: (r) => Effect.sync(() => { if (r.kind === "function") functions.set(r.definition.name, r.definition) }),
    // POST /<actor>/<key>/<method>/receipts: kept where the endpoint runs, answered its receipt once kept
    submit: (d, id, message, key, retention, keyed) => Effect.suspend(() => {
      const m = methodOf(d, message._tag)
      const none = takesNothingOf(m.schemas.argument) || (message.argument === undefined && mayBeLeftOut(m.schemas.argument))
      return Effect.flatMap(posted(`${actorPath(id, message._tag)}/receipts`, none ? undefined : toJson(m.schemas.argument, message.argument), key ?? fresh(), undefined, false, retention, keyed === true),
        (r) => expect(`the submission of ${id.actor}.${message._tag}`, 202, r, (j) => typeof (j as { handle?: unknown } | null)?.handle === "string" ? (j as { handle: string }).handle : undefined))
    }),
    // POST /<actor>/<key>/<method>/receipts/<handle>: the call, answered as a call is (what a method that receives is
    // sent streams in the body, element lines only)
    attach: (d, method, handle, id) => {
      const m = methodOf(d, method)
      if (id === undefined) return streams(m) || receives(m) ? Ch.fromEffect(unsupported(`attach to ${handle} without its receipt's actor`)) : unsupported(`attach to ${handle} without its receipt's actor`)
      return invoke(`${actorPath(id, method)}/receipts/${encodeURIComponent(handle)}`, () => undefined, { ...decoding(m), receipt: true }, streams(m), false,
        receives(m) ? { argument: false, element: (v) => toJson(m.schemas.receives, v) } : undefined)
    },
    // POST /<actor>/<key>/<method>/receipts/<handle>/cancel (ticket 70): the invocation interrupted where it runs, answered
    // once it has ended; a 501 (the endpoint's provider cannot cancel) is the provider's `Unsupported`
    cancel: (_d, method, handle, id) => Effect.suspend(() => {
      if (id === undefined) return unsupported(`cancel ${handle} without its receipt's actor`)
      return Effect.flatMap(posted(cancelPathFor(actorPath(id, method), handle), undefined), (r) => Effect.flatMap(jsonOf(r), (j): Effect.Effect<Cancelled | Unsupported> => {
        if (r.status === 200 && isCancelled(j)) return Effect.succeed(j)
        if (r.status === 501 && isUnsupported(j)) return Effect.succeed(j)
        if (r.status === 404 && unavailableJson(j)) return Effect.die(unavailableOf((j as { unavailable: unknown }).unavailable))
        return Effect.die(new Error(`${base} answered ${r.status} to the cancel of ${id.actor}.${method}'s ${handle}: ${JSON.stringify(j)}`))
      }))
    }),
    // POST /<actor>/<key>/<method>/timers/<id>/cancel, /fn/<name>/timers/<id>/cancel (ticket 71): a timed trigger dropped
    // where the endpoint keeps it; a 501 (the endpoint's provider cannot cancel) is the provider's `Unsupported`
    cancelTimer: (target, timer) => Effect.suspend(() => {
      const ref = timerRefOf(target, timer)
      return Effect.flatMap(posted(timerCancelPathFor(ref, keySegment), undefined), (r) => Effect.flatMap(jsonOf(r), (j): Effect.Effect<TimerCancelled | Unsupported> => {
        if (r.status === 200 && isTimerCancelled(j)) return Effect.succeed(j)
        if (r.status === 501 && isUnsupported(j)) return Effect.succeed(j)
        if (r.status === 404 && unavailableJson(j)) return Effect.die(unavailableOf((j as { unavailable: unknown }).unavailable))
        return Effect.die(new Error(`${base} answered ${r.status} to the cancel of the timer ${timer}: ${JSON.stringify(j)}`))
      }))
    }),
    // a function's `triggerAt`: POST /fn/<name> with `Trigger-At` (and `Prefer: respond-async`), kept where the endpoint
    // runs until the call has ended, answered 202 once kept (ticket 21: it ran in this process, and a restart lost it)
    triggerFunction: (f, argument, at, key, keyed) => Effect.suspend(() => {
      const name = f.definition.name
      return Effect.flatMap(posted(`/fn/${encodeURIComponent(name)}`, takesNothingOf(f.definition.schemas.argument) ? undefined : argument, key, at, at !== undefined, undefined, keyed === true),
        (r) => kept(`the triggered call of ${name}`, r, at))
    }),
    // an actor method's `trigger` and `triggerAt`: POST /<actor>/<key>/<method> with `Prefer: respond-async` (and, at a
    // time, `Trigger-At`), kept where the endpoint runs until the call has run, returning once the server answers 202 that
    // it has kept it, as every provider's `trigger` returns once the call is kept (ticket 25: a `triggerAt` slept in this
    // process; a `trigger` was sent from a detached fiber after it had returned: a caller gone at once lost either).
    // (A method that streams or receives has no `trigger` in the client's types and every endpoint runs such a call now
    // whatever it prefers, so one reached untyped is still sent from here, as before.)
    // (a key the caller gave goes as `Idempotency-Key`, so the server keeps the trigger by it, ticket 141)
    trigger: (d, id, message, at, key, keyed) => Effect.suspend(() => {
      const m = methodOf(d, message._tag)
      if (!streams(m) && !receives(m)) {
        const none = takesNothingOf(m.schemas.argument) || (message.argument === undefined && mayBeLeftOut(m.schemas.argument))
        return Effect.flatMap(posted(actorPath(id, message._tag), none ? undefined : toJson(m.schemas.argument, message.argument), key ?? fresh(), at, true, undefined, keyed === true && key !== undefined),
          (r) => kept(`the triggered call of ${id.actor}.${message._tag}`, r, at))
      }
      return Effect.sync((): void => {
        // sent from this process (at its time, if it has one), and a failure is logged rather than dropped
        // (with its key, and whether the caller gave it, ticket 141: given, the call is kept by it as the trigger would be)
        const sent = call(d, id, message._tag, message.argument, true) as Effect.Effect<unknown, unknown>
        const run = Effect.ignore(Effect.tapCause(key === undefined ? Effect.provideService(sent, IdempotencyKey, key) : routerKeyed(sent, key, keyed === true),
          (cause) => Effect.logWarning(`a triggered call of ${id.actor}.${message._tag} through ${base} failed`, cause)))
        Effect.runFork(at ? Effect.andThen(sleepUntil(at.getTime()), run) : run)
      })
    })
  }
  return Layer.succeed(ShemProvider, p)
}

/** The codes of a connection reset before any answer, as Node's fetch (undici) reports them in a failure's `cause`. */
const RESET_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"])
/** The code of the connection reset that failed a fetch (`e`, or a cause under it), if that is how it failed. */
const resetOf = (e: unknown): string | undefined => {
  for (let at = e, depth = 0; at !== null && typeof at === "object" && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    const code = (at as { code?: unknown }).code
    if (typeof code === "string" && RESET_CODES.has(code)) return code
  }
  return undefined
}

/**
 * A handler under a path prefix: requests under `prefix` reach `handle`
 * with the prefix taken off; others get 404. Compose several on one server:
 *
 *     const api = Http.mounted("/api")(yield* Http.handler(Counter))
 *     const hooks = Http.mounted("/hooks/github")(Http.verified(signature)(yield* Http.handler(Repo)))
 *     Bun.serve({ fetch: (r) => new URL(r.url).pathname.startsWith("/api/") ? api(r) : hooks(r) })
 */
export const mounted = (prefix: string) => (handle: Handler): Handler => {
  // compared segment by segment, decoded (a request spells `/my api` as `/my%20api`, `é` as `%C3%A9` or
  // `%c3%a9`; `?` and `#` in the prefix are part of a segment, not a query)
  // (the prefix spelled as a request is: each segment decoded, then dot segments resolved, as a URL resolves `%2e`
  // and `%2e%2e` too; resolved before decoding, such a prefix was never reached, adversarial pass 102)
  const decoded = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
  const want = prefix.split("/").filter(Boolean).map(decoded).reduce<Array<string>>((at, s) => s === "." ? at : s === ".." ? at.slice(0, -1) : [...at, s], [])
  if (want.length === 0) return handle   // mounted at the root: every request is under it
  const shown = "/" + want.join("/")
  return async (request) => {
    const url = new URL(request.url)
    const raw = url.pathname.split("/").slice(1)
    if (raw.length < want.length || want.some((w, i) => decoded(raw[i]!) !== w)) return json(404, { error: `not under ${shown}` })
    url.pathname = "/" + raw.slice(want.length).join("/")
    return handle(new Request(url, request))
  }
}

/** A call's `ReceiptNotFound`, if that is how it failed. */
const receiptNotFoundIn = (exit: Exit.Exit<unknown, unknown>): ReceiptNotFound | undefined => {
  const e = Exit.findErrorOption(exit)
  return Option.isSome(e) && e.value instanceof ReceiptNotFound ? e.value : undefined
}
/** A receipt with no record (ticket 32), as JSON: a 404's body, and a re-attached stream's end line when its record
 *  went under it (its reader's lease lapsed past the deadline). */
const receiptNotFoundJson = (e: ReceiptNotFound) =>
  ({ error: { _tag: "ReceiptNotFound", actor: { actor: e.actor.actor, key: e.actor.key }, method: e.method, handle: e.handle } })
/** The answer to a re-attach whose receipt has no record (ticket 32): 404, the error tagged `ReceiptNotFound`. */
export const receiptNotFoundResponse = (e: ReceiptNotFound): Response => json(404, receiptNotFoundJson(e))
/** A 404's body (or a re-attached stream's end line) that says a receipt has no record, read back as the typed error
 *  (else none). */
const receiptNotFoundOf = (body: unknown): ReceiptNotFound | undefined => {
  const e = (body as { error?: { _tag?: unknown; actor?: { actor?: unknown; key?: unknown }; method?: unknown; handle?: unknown } } | null)?.error
  if (e?._tag !== "ReceiptNotFound" || typeof e.actor?.actor !== "string" || typeof e.actor.key !== "string" || typeof e.method !== "string" || typeof e.handle !== "string") return undefined
  return new ReceiptNotFound({ actor: { actor: e.actor.actor, key: e.actor.key } as ActorId<string>, method: e.method, handle: e.handle })
}
