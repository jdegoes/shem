/**
 * `ShemClient`: the console's one way to Shem. Its interface is the core's; only its Layer differs by host
 * (decision 915): the terminal's reaches Shem itself and holds the token, the browser's reaches the web backend
 * (`shem console --web`), which holds the token and adds it on the way to Shem. Both are `ShemClient.http`, over
 * `fetch`, given another base URL and other headers.
 *
 * It reads four inspection routes (decision 496) and decodes each answer through the domain's Schemas:
 * `GET /<actor>` (a page of live actors), `GET /<actor>/<key>` (one actor), `GET /?events` (NDJSON, followed) and
 * `GET /?calls` (the calls one actor's provider keeps, as `shem calls <actor> <key>` lists them, ticket 206).
 * Its writes are the application's own client routes (Shem's guide, HTTP), each the request the matching `shem`
 * command sends: `POST /<actor>` (create), `POST /<actor>/<key>/<method>` (call), `.../receipts` (submit),
 * `.../receipts/<handle>/cancel` (cancel) and `.../timers/<id>/cancel` (a timer's cancel).
 */
import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { connectionAtom, type ConnectionState } from "./atoms.ts"
import { copy } from "./copy.ts"
import { ActorDetail, ActorPage, CallPage, Cancelled, Created, type EventScope, MethodList, Permissions, Receipt, Refusal, RESTART_HEADER, RESTART_PATH, Restarted, ShemError, ShemEvent, TimerCancelled, type TimerRef } from "./domain.ts"
import type { Provider } from "./live.ts"

/** Where the client is connected, as the frame names it. */
export interface Connection {
  /** The application's base URL, as the user gave it (never the backend's, never with a token). */
  readonly url: string
  /** The actor types the application defines, from its module. */
  readonly types: ReadonlyArray<string>
  /** The connection's name, which a deep link carries (`--name`; read it through `conn`, connections.ts). */
  readonly name?: string | undefined
  /** Whether it is production (`--production`): every write there asks for a typed confirmation. */
  readonly production?: boolean | undefined
  /** Whether its writes are off (the terminal's `--read-only`): `readOnly` refuses each without sending it. */
  readonly readOnly?: boolean | undefined
  /** Its provider, as given (`--provider`, a connection's `provider`): the cost notice and what the list may read
   *  (C11, ticket 200). Unknown when absent, until Shem reports it (#253). */
  readonly provider?: Provider | undefined
}

export interface ShemClientShape {
  readonly connection: Connection
  /** One page of a type's live actors. */
  readonly actors: (type: string, page: { readonly limit: number; readonly after: string | null }) => Effect.Effect<ActorPage, ShemError>
  /** One actor, from where its provider keeps it. */
  readonly inspect: (type: string, key: string) => Effect.Effect<ActorDetail, ShemError>
  /** The calls kept for one actor, as `shem calls <actor> <key> --state <state>` lists them: its receipts (running or
   *  ended), its triggered and timed calls, and the invocations it serves now (ticket 206). */
  readonly calls: (type: string, key: string, page: { readonly state: "pending" | "ended" | "all"; readonly limit: number }) => Effect.Effect<CallPage, ShemError>
  /** A type's methods and their JSON Schemas (`GET /<actor>?methods`, ticket 459), waking no actor. A Shem that does
   *  not serve the route answers its listing instead, which fails `bad-answer`: no list is guessed from it. */
  readonly methods: (type: string) => Effect.Effect<MethodList, ShemError>
  /** A type's static graph (`GET /<actor>?permissions`, Shem's ticket 512), waking no actor: 404 for an unknown type,
   *  501 with `instead` from a router that does not host it. A Shem that does not serve the route answers its listing
   *  instead, which fails `bad-answer`. */
  readonly permissions: (type: string) => Effect.Effect<Permissions, ShemError>
  /** The wires delivered from now on, in order; ends when the connection does. */
  readonly events: (scope: EventScope) => Stream.Stream<ShemEvent, ShemError>
  /** A new actor of `type`, made with `argument` (its constructor's): its key. */
  readonly create: (type: string, argument: Schema.Json) => Effect.Effect<Created, ShemError>
  /** A method called, waited for: its result as JSON (an error or a defect fails, its message Shem's). */
  readonly call: (type: string, key: string, method: string, argument: Schema.Json) => Effect.Effect<Schema.Json, ShemError>
  /** A method called without waiting: its receipt. */
  readonly submit: (type: string, key: string, method: string, argument: Schema.Json) => Effect.Effect<Receipt, ShemError>
  /** A submitted call interrupted: whether it was, and how it ended. */
  readonly cancel: (receipt: Receipt) => Effect.Effect<Cancelled, ShemError>
  /** A timed call dropped before it fires: whether it was. */
  readonly cancelTimer: (timer: TimerRef) => Effect.Effect<TimerCancelled, ShemError>
  /** The application behind `shem serve` or `dev` stopped and started again (C31); unsupported elsewhere. */
  readonly restart: () => Effect.Effect<Restarted, ShemError>
}

export class ShemClient extends Context.Service<ShemClient, ShemClientShape>()("shem-console/ShemClient") {}

/** The options of `http`: where requests go (`base`, the routes appended to it), what each carries, and `fetch`. */
export interface HttpOptions {
  readonly connection: Connection
  readonly base: string
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  /** `include` in the browser, so the backend's session cookie goes with each request (same origin only). */
  readonly credentials?: "include" | "same-origin" | "omit" | undefined
  /** A browser's HTTP cache mode: the web host passes `no-store`, so Firefox does not hold a request behind another
   *  one to the same URL that is still streaming (decision 927). */
  readonly cache?: "no-store" | undefined
  /** Told when an events stream is answered (200), before its first event: the stream is served here even while the
   *  application is quiet (ticket 195's `events on`). */
  readonly opened?: (() => void) | undefined
}

const firstLine = (u: unknown): string => String((u as { message?: unknown })?.message ?? u).split("\n")[0]!.slice(0, 300)

/** The kind of failure a status is: a request Shem would not take (no access, an argument its Schema refuses, a
 *  conflict) is refused. */
export const kindOf = (status: number): ShemError["kind"] =>
  status === 401 || status === 403 || status === 400 || status === 409 || status === 422 ? "refused" : status === 404 ? "not-found" : status === 501 || status === 405 ? "unsupported" : "bad-answer"

/** A Shem error body's one line: `{"error": "..."}` or `{"error": {...}}`, else the text. */
const said = (text: string): string => {
  try {
    const body = JSON.parse(text) as { error?: unknown; instead?: unknown }
    const error = typeof body.error === "string" ? body.error : JSON.stringify(body.error ?? body)
    return typeof body.instead === "string" ? `${error} (instead: ${body.instead})` : error
  } catch { return text.slice(0, 300) }
}

const decodeRefusal = Schema.decodeUnknownOption(Refusal)
/** What an error body says beyond its line (ticket 208): a refusal's reason (`{"refused": {...}}`, decision 1151),
 *  and a 501's `instead`. A body that is not one of these adds nothing. */
const detailsOf = (text: string, status?: number): { refusal?: Refusal; instead?: string; failure?: Schema.Json } => {
  try {
    const body = JSON.parse(text) as { refused?: unknown; instead?: unknown; error?: unknown }
    const refusal = body.refused === undefined ? undefined : Option.getOrUndefined(decodeRefusal(body.refused))
    // (ticket 461: a call's 422 is the method's typed error, encoded: `{"error": <its JSON>}`)
    const failure = status === 422 && body !== null && typeof body === "object" && "error" in body ? body.error as Schema.Json : undefined
    return { ...(refusal === undefined ? {} : { refusal }), ...(typeof body.instead === "string" ? { instead: body.instead } : {}), ...(failure === undefined ? {} : { failure }) }
  } catch { return {} }
}

/** The key as a path segment: Shem reads it URI-encoded (`arg:...`, `create:...`). */
const segment = (s: string) => encodeURIComponent(s)

/** The `ShemClient` over HTTP. */
export const make = (options: HttpOptions): ShemClientShape => {
  const doFetch = options.fetch ?? globalThis.fetch
  const base = options.base.replace(/\/+$/, "")
  const init = (accept: string, signal?: AbortSignal, body?: Schema.Json): RequestInit => ({
    method: body === undefined ? "GET" : "POST",
    headers: { accept, ...(body === undefined ? {} : { "content-type": "application/json" }), ...options.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
    ...(options.cache === undefined ? {} : { cache: options.cache }),
    ...(signal === undefined ? {} : { signal })
  })
  const send = (path: string, accept: string, signal?: AbortSignal, body?: Schema.Json) =>
    Effect.tryPromise({ try: () => doFetch(`${base}${path}`, init(accept, signal, body)), catch: (e) => e })
  const why = (e: unknown) => firstLine((e as { cause?: unknown }).cause ?? e)
  /**
   * One request. A connection lost before any answer (reset, closed) is most often a pooled one the server had
   * already closed, idle past its keep-alive while this process could not see the close (its event loop held, the
   * machine asleep): the request never reached Shem (ticket 398, decision 936).
   * - A read (GET) is idempotent: sent once more, as browsers and HTTP clients resend one, and only then unreachable.
   * - A write (POST) is never sent again: it may have reached Shem before the connection went, and create, call,
   *   submit and cancel each do something again when resent. It fails unreachable, saying the write may or may not
   *   have been made.
   */
  const request = (path: string, accept: string, signal?: AbortSignal, body?: Schema.Json) =>
    body === undefined
      ? send(path, accept, signal).pipe(
        Effect.catch((e) => signal?.aborted === true ? Effect.fail(e) : send(path, accept, signal)),
        Effect.mapError((e) => new ShemError({ kind: "unreachable", status: null, message: `${options.connection.url}: ${why(e)}` })))
      : send(path, accept, signal, body).pipe(
        Effect.mapError((e) => new ShemError({ kind: "unreachable", status: null, message: copy.client.writeLost(options.connection.url, why(e)) })))
  const json = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, path: string, sent?: Schema.Json) =>
    Effect.gen(function*() {
      const response = yield* request(path, "application/json", undefined, sent)
      const text = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: (e) => new ShemError({ kind: "unreachable", status: response.status, message: firstLine(e) })
      })
      // (a submit is answered 202 Accepted: any 2xx is an answer)
      if (response.status < 200 || response.status > 299) return yield* new ShemError({ kind: kindOf(response.status), status: response.status, message: said(text), ...detailsOf(text, response.status) })
      const body = yield* Effect.try({ try: () => JSON.parse(text) as unknown, catch: () => new ShemError({ kind: "bad-answer", status: 200, message: copy.client.notJson(text.slice(0, 200)) }) })
      return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
        Effect.mapError((issue) => new ShemError({ kind: "bad-answer", status: 200, message: firstLine(issue) }))
      )
    })
  const decodeEvent = Schema.decodeUnknownSync(ShemEvent)
  return {
    connection: options.connection,
    actors: (type, page) => {
      const query = new URLSearchParams({ limit: String(page.limit), ...(page.after === null ? {} : { after: page.after }) })
      return json(ActorPage, `/${segment(type)}?${query}`)
    },
    inspect: (type, key) => json(ActorDetail, `/${segment(type)}/${segment(key)}`),
    calls: (type, key, page) => {
      const query = new URLSearchParams([["calls", ""], ["actor", type], ["key", key], ["state", page.state], ["limit", String(page.limit)]])
      return json(CallPage, `/?${query}`)
    },
    methods: (type) => json(MethodList, `/${segment(type)}?methods`),
    permissions: (type) => json(Permissions, `/${segment(type)}?permissions`),
    events: (scope) => {
      const query = new URLSearchParams({ events: "" })
      if (scope.actor !== undefined) query.set("actor", scope.actor)
      if (scope.key !== undefined) query.set("key", scope.key)
      return Stream.unwrap(Effect.gen(function*() {
        const controller = new AbortController()
        yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()))
        const response = yield* request(`/?${query.toString().replace("events=", "events")}`, "application/x-ndjson", controller.signal)
        if (response.status !== 200 || response.body === null) {
          const text = yield* Effect.promise(() => response.text().catch(() => ""))
          return yield* new ShemError({ kind: kindOf(response.status), status: response.status, message: said(text) })
        }
        const body = response.body
        options.opened?.()
        return Stream.fromReadableStream({
          evaluate: () => body,
          onError: (e) => new ShemError({ kind: "unreachable", status: 200, message: copy.client.streamLost(firstLine(e)) })
        }).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter((line) => line.trim() !== ""),
          Stream.mapEffect((line) => Effect.try({
            try: () => decodeEvent(JSON.parse(line)),
            catch: (e) => new ShemError({ kind: "bad-answer", status: 200, message: copy.client.notAnEvent(firstLine(e)) })
          }))
        )
      }))
    },
    create: (type, argument) => json(Created, `/${segment(type)}`, argument),
    call: (type, key, method, argument) => json(Schema.Json, `/${segment(type)}/${segment(key)}/${segment(method)}`, argument),
    submit: (type, key, method, argument) => json(Receipt, `/${segment(type)}/${segment(key)}/${segment(method)}/receipts`, argument),
    cancel: (r) => json(Cancelled, `/${segment(r.actor.actor)}/${segment(r.actor.key)}/${segment(r.method)}/receipts/${segment(r.handle)}/cancel`, {}),
    cancelTimer: (t) => json(TimerCancelled, `/${segment(t.actor.actor)}/${segment(t.actor.key)}/${segment(t.method)}/timers/${segment(t.timer)}/cancel`, {}),
    restart: () => Effect.gen(function*() {
      const response = yield* request(RESTART_PATH, "application/json", undefined, { crash: false })
      const text = yield* Effect.promise(() => response.text().catch(() => ""))
      // (as `shem restart` reads it: an answer without the route's header is not a serve or dev's)
      if (response.headers.get(RESTART_HEADER) !== "1") return yield* new ShemError({ kind: "unsupported", status: response.status, message: copy.client.noRestart(options.connection.url) })
      if (response.status !== 200) {
        let detail: string | undefined
        try { const b = JSON.parse(text) as { unavailable?: { reason?: { detail?: unknown } } }; detail = typeof b.unavailable?.reason?.detail === "string" ? b.unavailable.reason.detail : undefined } catch { /* said */ }
        return yield* new ShemError({ kind: kindOf(response.status), status: response.status, message: detail ?? said(text) })
      }
      return yield* Schema.decodeUnknownEffect(Restarted)(JSON.parse(text)).pipe(Effect.mapError((issue) => new ShemError({ kind: "bad-answer", status: 200, message: firstLine(issue) })))
    })
  }
}

/** `ShemClient` as a Layer over HTTP. */
export const http = (options: HttpOptions): Layer.Layer<ShemClient> => Layer.succeed(ShemClient, make(options))

/** `client` writing what each read meets to the connection Atom: connected on an answer, lost (with the reason) on
 *  an unreachable server or a lost stream. A refusal or a missing actor is an answer: still connected. */
export const tracked = (client: ShemClientShape, registry: AtomRegistry.AtomRegistry, now: () => number = Date.now): ShemClientShape => {
  const set = (next: Partial<ConnectionState> & Pick<ConnectionState, "state" | "message">) =>
    registry.set(connectionAtom, { ...registry.get(connectionAtom), ...next })
  const met = (e: ShemError) =>
    Effect.sync(() => e.kind === "unreachable" ? set({ state: "lost", message: e.message }) : set({ state: "connected", message: null, at: now() }))
  const ok = Effect.sync(() => set({ state: "connected", message: null, at: now() }))
  const asked = (by: 1 | -1) => Effect.sync(() => {
    const current = registry.get(connectionAtom)
    registry.set(connectionAtom, { ...current, eventsAsked: Math.max(0, (current.eventsAsked ?? 0) + by) })
  })
  // (the events stream answers as it delivers, and is then known to be served here; the Atom is written at most once a second for it, so a firehose of
  //  1 000 events a second does not redraw the frame a thousand times)
  let last = 0
  const heard = Effect.sync(() => {
    const t = now()
    if (t - last < 1000) return
    last = t
    set({ state: "connected", message: null, at: t, events: true })
  })
  return {
    connection: client.connection,
    actors: (type, page) => client.actors(type, page).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    inspect: (type, key) => client.inspect(type, key).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    calls: (type, key, page) => client.calls(type, key, page).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    methods: (type) => client.methods(type).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    permissions: (type) => client.permissions(type).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    // (each stream counted while it is open, so the status bar can tell "still asking" from "not asked here": ticket 451)
    events: (scope) => client.events(scope).pipe(
      Stream.onStart(asked(1)),
      Stream.ensuring(asked(-1)),
      Stream.tap(() => heard),
      Stream.tapError((e) => e.kind === "not-found" || e.kind === "unsupported"
        ? Effect.sync(() => set({ state: "connected", message: null, at: now(), events: false }))
        : met(e))),
    create: (type, argument) => client.create(type, argument).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    call: (type, key, method, argument) => client.call(type, key, method, argument).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    submit: (type, key, method, argument) => client.submit(type, key, method, argument).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    cancel: (receipt) => client.cancel(receipt).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    cancelTimer: (timer) => client.cancelTimer(timer).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    restart: () => client.restart().pipe(Effect.tap(() => ok), Effect.tapError(met))
  }
}

/** `client` with its writes off (`--read-only`, ticket 336): create, call, submit and both cancels fail refused, saying
 *  so, and no request is sent. The reads are the client's own. */
export const readOnly = (client: ShemClientShape): ShemClientShape => {
  const off = () => Effect.fail(new ShemError({ kind: "refused", status: null, message: copy.client.writesOff(client.connection.url) }))
  return { ...client, create: off, call: off, submit: off, cancel: off, cancelTimer: off }
}

/** `http`, tracked: the Layer both hosts provide (with an `AtomRegistry`). */
/** What an events stream answered tells the connection Atom: connected, and its events served, though nothing has
 *  arrived on it yet (a quiet application's stream is still `events on`, ticket 195). */
export const eventsOpened = (registry: AtomRegistry.AtomRegistry, now: () => number = Date.now) => () =>
  registry.set(connectionAtom, { ...registry.get(connectionAtom), state: "connected", message: null, at: now(), events: true })

export const httpTracked = (options: HttpOptions): Layer.Layer<ShemClient, never, AtomRegistry.AtomRegistry> =>
  Layer.effect(ShemClient, Effect.gen(function*() {
    const registry = yield* AtomRegistry.AtomRegistry
    const opened = eventsOpened(registry)
    const client = tracked(make({ ...options, opened: () => { options.opened?.(); opened() } }), registry)
    return options.connection.readOnly === true ? readOnly(client) : client
  }))
