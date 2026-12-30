/**
 * `ShemClient`: the console's one way to Shem. Its interface is the core's; only its Layer differs by host
 * (decision 915): the terminal's reaches Shem itself and holds the token, the browser's reaches the web backend
 * (`shem console --web`), which holds the token and adds it on the way to Shem. Both are `ShemClient.http`, over
 * `fetch`, given another base URL and other headers.
 *
 * It reads three inspection routes (decision 496) and decodes each answer through the domain's Schemas:
 * `GET /<actor>` (a page of live actors), `GET /<actor>/<key>` (one actor) and `GET /?events` (NDJSON, followed).
 */
import { Context, Effect, Layer, Schema, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { connectionAtom } from "./atoms.ts"
import { ActorDetail, ActorPage, type EventScope, ShemError, ShemEvent } from "./domain.ts"

/** Where the client is connected, as the frame names it. */
export interface Connection {
  /** The application's base URL, as the user gave it (never the backend's, never with a token). */
  readonly url: string
  /** The actor types the application defines, from its module. */
  readonly types: ReadonlyArray<string>
}

export interface ShemClientShape {
  readonly connection: Connection
  /** One page of a type's live actors. */
  readonly actors: (type: string, page: { readonly limit: number; readonly after: string | null }) => Effect.Effect<ActorPage, ShemError>
  /** One actor, from where its provider keeps it. */
  readonly inspect: (type: string, key: string) => Effect.Effect<ActorDetail, ShemError>
  /** The wires delivered from now on, in order; ends when the connection does. */
  readonly events: (scope: EventScope) => Stream.Stream<ShemEvent, ShemError>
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
}

const firstLine = (u: unknown): string => String((u as { message?: unknown })?.message ?? u).split("\n")[0]!.slice(0, 300)

/** The kind of failure a status is. */
export const kindOf = (status: number): ShemError["kind"] =>
  status === 401 || status === 403 ? "refused" : status === 404 ? "not-found" : status === 501 || status === 405 ? "unsupported" : "bad-answer"

/** A Shem error body's one line: `{"error": "..."}` or `{"error": {...}}`, else the text. */
const said = (text: string): string => {
  try {
    const body = JSON.parse(text) as { error?: unknown; instead?: unknown }
    const error = typeof body.error === "string" ? body.error : JSON.stringify(body.error ?? body)
    return typeof body.instead === "string" ? `${error} (instead: ${body.instead})` : error
  } catch { return text.slice(0, 300) }
}

/** The key as a path segment: Shem reads it URI-encoded (`arg:...`, `create:...`). */
const segment = (s: string) => encodeURIComponent(s)

/** The `ShemClient` over HTTP. */
export const make = (options: HttpOptions): ShemClientShape => {
  const doFetch = options.fetch ?? globalThis.fetch
  const base = options.base.replace(/\/+$/, "")
  const init = (accept: string, signal?: AbortSignal): RequestInit => ({
    method: "GET",
    headers: { accept, ...options.headers },
    ...(options.credentials === undefined ? {} : { credentials: options.credentials }),
    ...(options.cache === undefined ? {} : { cache: options.cache }),
    ...(signal === undefined ? {} : { signal })
  })
  const request = (path: string, accept: string, signal?: AbortSignal) =>
    Effect.tryPromise({
      try: () => doFetch(`${base}${path}`, init(accept, signal)),
      catch: (e) => new ShemError({ kind: "unreachable", status: null, message: `${options.connection.url}: ${firstLine((e as { cause?: unknown }).cause ?? e)}` })
    })
  const json = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S, path: string) =>
    Effect.gen(function*() {
      const response = yield* request(path, "application/json")
      const text = yield* Effect.tryPromise({
        try: () => response.text(),
        catch: (e) => new ShemError({ kind: "unreachable", status: response.status, message: firstLine(e) })
      })
      if (response.status !== 200) return yield* new ShemError({ kind: kindOf(response.status), status: response.status, message: said(text) })
      const body = yield* Effect.try({ try: () => JSON.parse(text) as unknown, catch: () => new ShemError({ kind: "bad-answer", status: 200, message: `not JSON: ${text.slice(0, 200)}` }) })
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
        return Stream.fromReadableStream({
          evaluate: () => body,
          onError: (e) => new ShemError({ kind: "unreachable", status: 200, message: `the events stream was lost: ${firstLine(e)}` })
        }).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter((line) => line.trim() !== ""),
          Stream.mapEffect((line) => Effect.try({
            try: () => decodeEvent(JSON.parse(line)),
            catch: (e) => new ShemError({ kind: "bad-answer", status: 200, message: `an events line that is no event: ${firstLine(e)}` })
          }))
        )
      }))
    }
  }
}

/** `ShemClient` as a Layer over HTTP. */
export const http = (options: HttpOptions): Layer.Layer<ShemClient> => Layer.succeed(ShemClient, make(options))

/** `client` writing what each read meets to the connection Atom: connected on an answer, lost (with the reason) on
 *  an unreachable server or a lost stream. A refusal or a missing actor is an answer: still connected. */
export const tracked = (client: ShemClientShape, registry: AtomRegistry.AtomRegistry): ShemClientShape => {
  const met = (e: ShemError) =>
    Effect.sync(() => registry.set(connectionAtom, e.kind === "unreachable" ? { state: "lost", message: e.message } : { state: "connected", message: null }))
  const ok = Effect.sync(() => registry.set(connectionAtom, { state: "connected", message: null }))
  return {
    connection: client.connection,
    actors: (type, page) => client.actors(type, page).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    inspect: (type, key) => client.inspect(type, key).pipe(Effect.tap(() => ok), Effect.tapError(met)),
    events: (scope) => client.events(scope).pipe(Stream.tapError(met))
  }
}

/** `http`, tracked: the Layer both hosts provide (with an `AtomRegistry`). */
export const httpTracked = (options: HttpOptions): Layer.Layer<ShemClient, never, AtomRegistry.AtomRegistry> =>
  Layer.effect(ShemClient, Effect.gen(function*() { return tracked(make(options), yield* AtomRegistry.AtomRegistry) }))
