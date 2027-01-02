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
import { Context, Deferred, Effect, Layer, Option, type Result, Schema, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Command } from "effect/ui"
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
  /** The wires delivered from now on, in order; ends when the connection does. `since`, the time a spent stream of
   *  `scope` was lost (`following`, ticket 575): this try is its one ask, and once answered the gap from then is
   *  named (`resumed`), as for a stream heard again. */
  readonly events: (scope: EventScope, since?: number) => Stream.Stream<ShemEvent, ShemError>
  /** What wakes a spent stream parked by `following` (ticket 575): `wakes(now)` has `now` called at the next wake,
   *  and returns what forgets it. Absent: nothing wakes it. A refresh is a wake (`refresh`); 599's cadence is to be
   *  one too. */
  readonly wakes?: ((now: () => void) => () => void) | undefined
  /** The user's refresh (R, the page's refresh): each spent stream parked by `following` is asked again, once. */
  readonly refresh?: (() => Effect.Effect<void>) | undefined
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

/** How many types' first pages the list and the counts read at once (ticket 570, decision 1299). Each reader's wait
 *  is then one round trip a batch of 8 types, not one a type. A reader that stops early (the list's row cap, the
 *  counts' cap) has read at most the 7 other first pages of its batch for nothing, and never the next batch's. */
export const TYPES_AT_ONCE = 8

/** `types`' first pages for a reader that takes them in the connection's order and may stop (ticket 570):
 *  `firstPage(i)` is type `i`'s, as its own Result, asked for with `i` from 0 up. Asking for the first of a batch
 *  reads that batch's TYPES_AT_ONCE types at once; interrupting the reader interrupts them. */
export const firstPages = <A, E>(types: ReadonlyArray<string>, read: (type: string) => Effect.Effect<A, E>) => {
  let batch: ReadonlyArray<Result.Result<A, E>> = []
  return (i: number): Effect.Effect<Result.Result<A, E>> => i % TYPES_AT_ONCE !== 0
    ? Effect.succeed(batch[i % TYPES_AT_ONCE]!)
    : Effect.forEach(types.slice(i, i + TYPES_AT_ONCE), (t) => Effect.result(read(t)), { concurrency: "unbounded" })
      .pipe(Effect.map((w) => { batch = w; return w[0]! }))
}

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
  /** Told when an events stream that ended is being asked again, with why it ended (ticket 559). */
  readonly reconnecting?: ((message: string) => void) | undefined
  /** Told when an events stream is heard again after it ended: from when to when its wires are not shown. */
  readonly resumed?: ((gap: Gap) => void) | undefined
  /** The waits before each new try of an events stream that ended; once they are spent it fails, with the last
   *  try's reason. A try that is answered starts them over. */
  readonly retryMs?: ReadonlyArray<number> | undefined
  /** What the events request alone adds to its `fetch` (src/shared/streams.ts): the terminal passes no body timeout,
   *  since a quiet application's stream sends nothing for as long as it is quiet (ticket 559). Others keep the
   *  runtime's defaults. */
  readonly streamInit?: Readonly<Record<string, unknown>> | undefined
  /** While an events stream waits to be asked again, `wake` is given what ends that wait early, so the stream is
   *  asked at once (ticket 575): the user's refresh, always; another read answering (Shem is back) only when `byReads`,
   *  after a try Shem did not answer at all (after a 5xx or a stream cut Shem answered: a read answering is no news).
   *  It returns what forgets it, once the wait is over. A wake is the wait's try: the tries and their waits go on as
   *  counted, and a wait ends early once. */
  readonly wake?: ((now: () => void, byReads: boolean) => () => void) | undefined
}

/** From when to when an events stream's wires are not shown: it ended, and was heard again (ms since the epoch). */
export interface Gap { readonly from: number; readonly to: number }

/** The waits before each new try of a lost events stream: 1, 2, 4, 8 and 16 s, about half a minute in all. */
export const RETRY_MS: ReadonlyArray<number> = [1000, 2000, 4000, 8000, 16000]
/** How long a refresh waits, at most, for the streams it woke to have Shem's answer (ticket 575): it then completes
 *  and leaves each stream as it is, never lost for the bound. A named constant, so a runner can scale it (ticket 591). */
export const REFRESH_MS = 5_000

const firstLine = (u: unknown): string => String((u as { message?: unknown })?.message ?? u).split("\n")[0]!.slice(0, 300)

/** The kind of failure a status is: a request Shem would not take (no access, an argument its Schema refuses, a
 *  conflict) is refused. */
export const kindOf = (status: number): ShemError["kind"] =>
  status === 401 || status === 403 || status === 400 || status === 409 || status === 422 ? "refused" : status === 404 ? "not-found" : status === 501 || status === 405 ? "unsupported" : "bad-answer"

/** Whether an events stream's answer is the stream down rather than Shem's no (ticket 574): a 5xx but 501 (a proxy's
 *  502, a server's 503). It is asked again, as a lost stream is, and read lost after the tries; a 501 or 405 (not
 *  served) and a 4xx are answers, as on every other request. */
export const downStatus = (status: number): boolean => status >= 500 && status !== 501

/** A Shem error body's one line: `{"error": "..."}` or `{"error": {...}}`, else the text. */
export const said = (text: string): string => {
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
  const send = (path: string, accept: string, signal?: AbortSignal, body?: Schema.Json, extra?: Readonly<Record<string, unknown>>) =>
    Effect.tryPromise({
      try: () => doFetch(`${base}${path}`, extra === undefined ? init(accept, signal, body) : { ...init(accept, signal, body), ...extra } as RequestInit),
      catch: (e) => e
    })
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
    events: (scope, since) => {
      const query = new URLSearchParams({ events: "" })
      if (scope.actor !== undefined) query.set("actor", scope.actor)
      if (scope.key !== undefined) query.set("key", scope.key)
      const path = `/?${query.toString().replace("events=", "events")}`
      const waits = options.retryMs ?? RETRY_MS
      const ended = new ShemError({ kind: "unreachable", status: 200, message: copy.client.streamLost(copy.client.streamEnded) })
      /** One try: the stream asked, answered, and read until it ends. An answer other than 200 fails it (Shem said
       *  no); a stream that ends or is lost, or a request Shem never answers, is asked again (ticket 559). */
      const attempt = (lost: { readonly at: number; readonly tries: number } | undefined): Stream.Stream<ShemEvent, ShemError> =>
        Stream.unwrap(Effect.gen(function*() {
          const controller = new AbortController()
          yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()))
          // (sent once more on a connection lost before any answer, as every read is: ticket 398)
          const ask = () => send(path, "application/x-ndjson", controller.signal, undefined, options.streamInit)
          const asked = yield* Effect.result(ask().pipe(Effect.catch((e) => controller.signal.aborted ? Effect.fail(e) : ask())))
          if (asked._tag === "Failure") {
            const e = new ShemError({ kind: "unreachable", status: null, message: `${options.connection.url}: ${why(asked.failure)}` })
            // (a stream never answered fails at once, as every read does; one heard and then lost is asked again)
            return lost === undefined ? yield* e : again(e, lost)
          }
          const response = asked.success
          if (response.status !== 200 || response.body === null) {
            const text = yield* Effect.promise(() => response.text().catch(() => ""))
            // (a 5xx but 501 is the stream down: asked again, then lost with Shem's words; ticket 574)
            if (downStatus(response.status)) return again(new ShemError({ kind: "unreachable", status: response.status, message: copy.client.streamLost(copy.client.answered(response.status, said(text))) }), lost)
            return yield* new ShemError({ kind: kindOf(response.status), status: response.status, message: said(text) })
          }
          const body = response.body
          options.opened?.()
          if (lost !== undefined) options.resumed?.({ from: lost.at, to: Date.now() })
          let end = ended
          const read = Stream.fromReadableStream({
            evaluate: () => body,
            onError: (e) => new ShemError({ kind: "unreachable", status: 200, message: copy.client.streamLost(firstLine(e)) })
          }).pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter((line) => line.trim() !== ""),
            Stream.mapEffect((line) => Effect.try({
              try: () => decodeEvent(JSON.parse(line)),
              catch: (e) => new ShemError({ kind: "bad-answer", status: 200, message: copy.client.notAnEvent(firstLine(e)) })
            })),
            // (a stream lost is asked again, below; a line that is not an event is Shem's answer, and fails it)
            Stream.catchIf((e) => e.kind === "unreachable", (e) => { end = e; return Stream.empty })
          )
          return Stream.concat(read, Stream.suspend(() => again(end, undefined)))
        }))
      /** The next try after `e`, once its wait is over; `e` itself once the waits are spent. */
      const again = (e: ShemError, lost: { readonly at: number; readonly tries: number } | undefined): Stream.Stream<ShemEvent, ShemError> => {
        const at = lost ?? { at: Date.now(), tries: 0 }
        const wait = waits[at.tries]
        if (wait === undefined) return Stream.fail(e)
        options.reconnecting?.(e.message)
        // (the wait, or less: a refresh, or another read answering after a try Shem did not answer at all, ends it
        //  early, once, as the same try; ticket 575)
        const woken = options.wake === undefined
          ? Effect.never
          : Effect.callback<void>((resume) => {
            const forget = options.wake!(() => { forget(); resume(Effect.void) }, e.status === null)
            return Effect.sync(forget)
          })
        return Stream.unwrap(Effect.as(Effect.raceFirst(Effect.sleep(`${wait} millis`), woken), attempt({ at: at.at, tries: at.tries + 1 })))
      }
      // (a spent stream asked again by `following`: its one ask, with no waits left, and the gap from its loss)
      return attempt(since === undefined ? undefined : { at: since, tries: waits.length })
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
/** What a host wires into `tracked` beyond its registry (ticket 575, `httpTracked`): `answered`, Shem answering a
 *  read while the stream is down; `refreshWaits`, a refresh waking each stream waiting to be asked again, how many;
 *  `outcomes`, each stream's try coming to something, which a refresh waits for. */
export interface TrackedWiring {
  readonly answered?: (() => void) | undefined
  readonly refreshWaits?: (() => number) | undefined
  readonly outcomes?: Outcomes | undefined
}

/** A count of streams' tries that came to something (opened, resumed, asked again, spent), and a wait for more. */
export interface Outcomes {
  readonly note: () => void
  readonly count: () => number
  readonly until: (count: number, ms: number) => Effect.Effect<void>
}
export const outcomes = (): Outcomes => {
  let n = 0
  const waiters = new Set<() => void>()
  return {
    note: () => { n++; for (const w of [...waiters]) w() },
    count: () => n,
    until: (count, ms) => Effect.callback<void>((resume) => {
      const check = () => { if (n >= count) { waiters.delete(check); resume(Effect.void) } }
      waiters.add(check)
      check()
      return Effect.sync(() => { waiters.delete(check) })
    }).pipe(Effect.timeoutOption(`${ms} millis`), Effect.asVoid)
  }
}

export const tracked = (client: ShemClientShape, registry: AtomRegistry.AtomRegistry, now: () => number = Date.now, wiring: TrackedWiring = {}): ShemClientShape => {
  const { answered } = wiring
  // (an answer while the events stream is down is still an answer, but the status stays what the stream left it,
  //  `reconnecting` or `lost` with its reason, until that stream is heard again: tickets 559 and 575. Only the
  //  stream's own writes, which say `eventsDown`, change it then)
  const set = (next: Partial<ConnectionState> & Pick<ConnectionState, "state" | "message">) => {
    const current = registry.get(connectionAtom)
    const held = next.state === "connected" && current.eventsDown === true && next.eventsDown === undefined
    registry.set(connectionAtom, held ? { ...current, ...next, state: current.state, message: current.message } : { ...current, ...next })
    // (and Shem answering ends the down stream's wait, so it is asked now: `HttpOptions.wake`)
    if (held) answered?.()
  }
  const met = (e: ShemError) =>
    Effect.sync(() => e.kind === "unreachable" ? set({ state: "lost", message: e.message }) : set({ state: "connected", message: null, at: now() }))
  // (the stream's own end: lost, and down until it is heard again; an answer that is not unreachable is Shem's)
  const streamMet = (e: ShemError) =>
    Effect.sync(() => {
      wiring.outcomes?.note()
      return e.kind === "unreachable"
        ? set({ state: "lost", message: e.message, eventsDown: true })
        : set({ state: "connected", message: null, at: now(), eventsDown: false })
    })
  const ok = Effect.sync(() => set({ state: "connected", message: null, at: now() }))
  const asked = (by: 1 | -1) => Effect.sync(() => {
    const current = registry.get(connectionAtom)
    registry.set(connectionAtom, { ...current, eventsAsked: Math.max(0, (current.eventsAsked ?? 0) + by) })
  })
  // (the events stream answers as it delivers, and is then known to be served here; the Atom is written at most once a second for it, so a firehose of
  //  1 000 events a second does not redraw the frame a thousand times)
  let last = 0
  // (the spent streams `following` parked, woken by a refresh: one ask each)
  const parked = new Set<() => void>()
  const heard = Effect.sync(() => {
    const t = now()
    if (t - last < 1000) return
    last = t
    set({ state: "connected", message: null, at: t, events: true, eventsDown: false })
  })
  return {
    connection: client.connection,
    actors: (type, page) => client.actors(type, page).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    inspect: (type, key) => client.inspect(type, key).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    calls: (type, key, page) => client.calls(type, key, page).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    methods: (type) => client.methods(type).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    permissions: (type) => client.permissions(type).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    // (each stream counted while it is open, so the status bar can tell "still asking" from "not asked here": ticket 451)
    events: (scope, since) => client.events(scope, since).pipe(
      Stream.onStart(asked(1)),
      Stream.ensuring(asked(-1)),
      Stream.tap(() => heard),
      Stream.tapError((e) => e.kind === "not-found" || e.kind === "unsupported"
        ? Effect.sync(() => set({ state: "connected", message: null, at: now(), events: false, eventsDown: false }))
        : streamMet(e))),
    create: (type, argument) => client.create(type, argument).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    call: (type, key, method, argument) => client.call(type, key, method, argument).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    submit: (type, key, method, argument) => client.submit(type, key, method, argument).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    cancel: (receipt) => client.cancel(receipt).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    cancelTimer: (timer) => client.cancelTimer(timer).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    restart: () => client.restart().pipe(Effect.tap(() => ok), Effect.tapError(met)),
    wakes: (now) => { parked.add(now); return () => { parked.delete(now) } },
    // (each stream parked or waiting asked now, and the refresh done once each has come to something, or after
    //  REFRESH_MS: so a host's settle sees the stream's answer, as it sees a read's)
    refresh: () => Effect.suspend(() => {
      const from = wiring.outcomes?.count() ?? 0
      const woken = parked.size + (wiring.refreshWaits?.() ?? 0)
      for (const now of [...parked]) now()
      return woken === 0 || wiring.outcomes === undefined ? Effect.void : wiring.outcomes.until(from + woken, REFRESH_MS)
    })
  }
}

/** `client` with its writes off (`--read-only`, ticket 336): create, call, submit and both cancels fail refused, saying
 *  so, and no request is sent. The reads are the client's own. */
export const readOnly = (client: ShemClientShape): ShemClientShape => {
  const off = () => Effect.fail(new ShemError({ kind: "refused", status: null, message: copy.client.writesOff(client.connection.url) }))
  return { ...client, create: off, call: off, submit: off, cancel: off, cancelTimer: off }
}

/** `client` whose events streams end with the scope it is built in (ticket 574). A host builds its client in a layer
 *  over its `AtomRegistry`, so that scope closes before the registry is disposed: each stream still open then, with
 *  a wait to ask it again and the request it has open, is interrupted, and the scope closes once all have ended. A
 *  stream asked after that is empty. None is left asking Shem, or writing to the registry, for a view that is gone.
 *  A stream that has not ended `endMs` after it was interrupted (default 5 s) is a defect, naming its address, and the
 *  scope closes with it rather than waiting on. */
export const scopedEvents = (client: ShemClientShape, endMs = 5_000) => Effect.gen(function*() {
  const closed = yield* Deferred.make<void>()
  const open = new Map<number, string>()
  let next = 0
  let idle: Deferred.Deferred<void> | undefined
  yield* Effect.addFinalizer(() => Effect.gen(function*() {
    yield* Deferred.succeed(closed, undefined)
    if (open.size === 0) return
    const ending = yield* Deferred.make<void>()
    idle = ending
    const ended = yield* Deferred.await(ending).pipe(Effect.timeoutOption(`${endMs} millis`))
    if (Option.isNone(ended)) return yield* Effect.die(new Error(copy.client.streamsNotEnded(endMs, [...open.values()])))
  }))
  const events: ShemClientShape["events"] = (scope, since) => Stream.suspend(() => {
    if (Deferred.isDoneUnsafe(closed)) return Stream.empty
    const id = next++
    open.set(id, `${client.connection.url}/?events${scope.actor === undefined ? "" : `&actor=${scope.actor}`}${scope.key === undefined ? "" : `&key=${scope.key}`}`)
    return client.events(scope, since).pipe(
      Stream.interruptWhen(Deferred.await(closed)),
      Stream.ensuring(Effect.suspend(() => {
        open.delete(id)
        return open.size === 0 && idle !== undefined ? Deferred.succeed(idle, undefined) : Effect.void
      })))
  })
  // (a stream `following` parked is woken when the scope closes, and its ask is then empty: it ends with the scope)
  const waiting = new Set<() => void>()
  // (finalizers run last added first: this one marks the scope closed itself, so the ask it wakes to is empty)
  yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined).pipe(Effect.andThen(Effect.sync(() => { for (const now of [...waiting]) now() }))))
  const wakes: ShemClientShape["wakes"] = (now) => {
    if (Deferred.isDoneUnsafe(closed)) { now(); return () => {} }
    waiting.add(now)
    const forget = client.wakes?.(now)
    return () => { waiting.delete(now); forget?.() }
  }
  return { ...client, events, wakes }
})

/** What a followed events stream says (ticket 575, decision 1282): what one of its rounds gave, or that it was
 *  lost, with why. Each view matches both (`followed`), so none can forget the loss. */
export type Followed<A> = { readonly _tag: "Heard"; readonly value: A } | { readonly _tag: "Lost"; readonly message: string }
/** `Followed` matched: both cases, always. */
export const followed = <A, B>(cases: { readonly Heard: (value: A) => B; readonly Lost: (message: string) => B }) => (f: Followed<A>): B =>
  f._tag === "Heard" ? cases.Heard(f.value) : cases.Lost(f.message)

/** The events of `scope`, followed (ticket 575): `round` over each stream asked, and once one is spent (its tries
 *  run out, or never answered) one `Lost` with why, then parked, not ended. A wake (`ShemClientShape.wakes`: the
 *  user's refresh) asks it once more, as `since` its loss: refused, one more `Lost` with the new reason, parked
 *  again; answered, its events go on in order, the gap from the loss named. Reads never wake it. It ends only with
 *  its scope (`scopedEvents`), or on an answer that is Shem's no (not served, not an event), as `events` does. */
export const following = <A, R = never>(
  scope: EventScope,
  // (`again`: this round is a stream asked again after it was lost)
  round: (events: Stream.Stream<ShemEvent, ShemError>, again: boolean) => Stream.Stream<A, ShemError, R>
): Stream.Stream<Followed<A>, ShemError, R | ShemClient> =>
  Stream.unwrap(Effect.gen(function*() {
    const client = yield* ShemClient
    const woken = client.wakes === undefined
      ? Effect.never
      : Effect.callback<void>((resume) => {
        const forget = client.wakes!(() => { forget(); resume(Effect.void) })
        return Effect.sync(forget)
      })
    const go = (since: number | undefined): Stream.Stream<Followed<A>, ShemError, R> =>
      round(client.events(scope, since), since !== undefined).pipe(
        Stream.map((value): Followed<A> => ({ _tag: "Heard", value })),
        Stream.catchIf((e) => e.kind === "unreachable", (e) => {
          const at = since ?? Date.now()
          const lost: Followed<A> = { _tag: "Lost", message: e.message }
          return Stream.concat(Stream.succeed(lost), Stream.unwrap(Effect.as(woken, Stream.suspend(() => go(at)))))
        }))
    return go(undefined)
  }))

/** The user's refresh, as a Command the views run with their own (R, the page's refresh; ticket 575): every spent
 *  stream is asked again, once (`ShemClientShape.refresh`). Silent. */
export class RefreshStreams extends Command.Service<RefreshStreams>()("shem-console/RefreshStreams", {}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* ShemClient
    return () => client.refresh?.() ?? Effect.void
  }))
}

/** `http`, tracked: the Layer both hosts provide (with an `AtomRegistry`). */
/** What an events stream answered tells the connection Atom: connected, and its events served, though nothing has
 *  arrived on it yet (a quiet application's stream is still `events on`, ticket 195). */
export const eventsOpened = (registry: AtomRegistry.AtomRegistry, now: () => number = Date.now) => () =>
  registry.set(connectionAtom, { ...registry.get(connectionAtom), state: "connected", message: null, at: now(), events: true, eventsDown: false })

/** What an events stream tells the connection Atom as it goes (ticket 559): opened; being asked again after it
 *  ended (`reconnecting`, with why); heard again (connected, with the gap whose wires are not shown). Both hosts
 *  pass these: the terminal's client to its own stream, the page's to the backend's (src/web/sse.ts). */
export interface StreamHooks {
  readonly opened?: (() => void) | undefined
  readonly reconnecting?: ((message: string) => void) | undefined
  readonly resumed?: ((gap: Gap) => void) | undefined
}
export const streamHooks = (registry: AtomRegistry.AtomRegistry, now: () => number = Date.now) => ({
  opened: eventsOpened(registry, now),
  reconnecting: (message: string) => registry.set(connectionAtom, { ...registry.get(connectionAtom), state: "reconnecting", message, eventsDown: true }),
  resumed: (gap: Gap) => registry.set(connectionAtom, { ...registry.get(connectionAtom), state: "connected", message: null, at: now(), events: true, gap, eventsDown: false })
})

export const httpTracked = (options: HttpOptions): Layer.Layer<ShemClient, never, AtomRegistry.AtomRegistry> =>
  Layer.effect(ShemClient, Effect.gen(function*() {
    const registry = yield* AtomRegistry.AtomRegistry
    const hooks = streamHooks(registry)
    // (the streams waiting to be asked again, each with whether a read answering may wake it: ticket 575)
    const waiting = new Map<() => void, boolean>()
    const told = outcomes()
    const client = yield* scopedEvents(tracked(make({
      ...options,
      wake: (now, byReads) => { waiting.set(now, byReads); return () => { waiting.delete(now) } },
      opened: () => { options.opened?.(); hooks.opened(); told.note() },
      reconnecting: (message) => { options.reconnecting?.(message); hooks.reconnecting(message); told.note() },
      resumed: (gap) => { options.resumed?.(gap); hooks.resumed(gap); told.note() }
    }), registry, Date.now, {
      answered: () => { for (const [now, byReads] of [...waiting]) if (byReads) now() },
      refreshWaits: () => { const all = [...waiting.keys()]; for (const now of all) now(); return all.length },
      outcomes: told
    }))
    return options.connection.readOnly === true ? readOnly(client) : client
  }))
