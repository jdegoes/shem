/** Reaching the application: built here (its Layer, then its `Http.handler`) or a deployment over `--url` (fetch),
 *  with the headers and idempotency key a request carries. */
import { Config, Console, Context, Effect, Layer, Option, Path, Scope, Stdio } from "effect"
import type { ActorDefinitionBase } from "../internal/actor.js"
import { ShemProvider, SYSTEM } from "../internal/launch.js"
import * as Http from "../Http.js"
import { fresh } from "../Idempotency.js"
import { type App, appKey, applicationOf, NO_MODULE } from "./app.js"
import { Done, firstLine, mistake, prettyCause } from "./errors.js"
import { expand, selectedTarget, warnLiterals } from "./targets.js"
import { version } from "./version.js"

/** Where a command's requests go: an application built here, or a deployment; and the module, if one loaded. */
export interface Where { readonly app: Option.Option<App>; readonly url: Option.Option<string>; readonly headers: ReadonlyArray<readonly [string, string]> }
/** The shared flags' values (`root` in `shared.ts`). */
export interface Shared { readonly app: Option.Option<string>; readonly url: Option.Option<string>; readonly header: ReadonlyArray<string>; readonly target: Option.Option<string> }

/**
 * The application (loaded, or given to `Cli.run`), the deployment, and the headers: a mistake if neither is there
 * (`needsModule`: the command, `list`, `describe`, `schema` or `try`, which only a module can answer). Flags over the target (`--target`, `$SHEM_TARGET`) over
 * the environment: `--url` over its `url` over `$SHEM_URL`; `--app` over its `app` over `$SHEM_APP` and package.json;
 * a `-H` replaces the target's header of its name, and is added to the rest.
 */
export const whereOf = (shared: Shared, needsModule: false | "list" | "describe" | "schema" | "try" = false) => Effect.gen(function* () {
  const target = yield* selectedTarget(shared.target)
  const t = Option.getOrUndefined(target)
  if (t !== undefined && t.url === undefined) {
    if (Option.isSome(shared.url)) return yield* mistake(`target "${t.name}" runs in process (provider ${t.provider}), and --url calls a deployment: give one of them`)
    return yield* mistake(`target "${t.name}" runs in process on ${t.provider}, which needs a module without its provider and --provider (ticket 57), not supported yet: give it a url, or use --app`)
  }
  const path = yield* Path.Path
  const appGiven = Option.isSome(shared.app) || t?.app === undefined ? shared.app : Option.some(path.resolve(t.dir, yield* expand(t, "app", t.app)))
  const app = yield* applicationOf(appGiven)
  const env = yield* Config.option(Config.String("SHEM_URL")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const url = Option.isSome(shared.url) ? shared.url : t?.url !== undefined ? Option.some(yield* expand(t, "url", t.url)) : env
  const flagged = Option.isSome(shared.url) ? "--url" : t?.url !== undefined ? `target "${t.name}"'s url` : "$SHEM_URL"
  if (needsModule !== false && Option.isNone(app)) return yield* mistake(`${needsModule} reads the application's definitions, so it needs its module: ${NO_MODULE.replace(/ \(or call.*$/, "")} (a deployment has no listing route)`)
  if (Option.isNone(app) && Option.isNone(url)) return yield* mistake(NO_MODULE)
  if (shared.header.length > 0 && Option.isNone(url)) return yield* mistake("--header is sent only with --url (in process there is no HTTP request)")
  const bad = Option.isSome(url) ? urlProblem(url.value, flagged) : undefined
  if (bad !== undefined) return yield* mistake(bad)
  const given = yield* headersOf(shared.header)
  const headers: Array<readonly [string, string]> = []
  if (t !== undefined) {
    const replaced = new Set(given.map(([h]) => h.toLowerCase()))
    const kept = Object.keys(t.headers ?? {}).filter((h) => !replaced.has(h.toLowerCase()))
    for (const h of kept) headers.push([h, yield* expand(t, `header ${h}`, t.headers![h]!)])
    yield* warnLiterals(t, kept, Option.isNone(shared.url))
  }
  headers.push(...given)
  return { app, url, headers } satisfies Where
})
/** `--header`'s words as names and values: a word that is not `Name: value` is a mistake. */
export const headersOf = (words: ReadonlyArray<string>) => Effect.gen(function* () {
  const given: Array<readonly [string, string]> = []
  for (const h of words) {
    const at = h.indexOf(":")
    const name = at < 0 ? "" : h.slice(0, at).trim()
    if (name === "" || /[\s:]/.test(name)) return yield* mistake(`--header ${JSON.stringify(h)} is not 'Name: value'`)
    given.push([name, h.slice(at + 1).trim()])
  }
  return given
})
/** Why a URL is not one `--url` takes (`flagged`: where it came from), or `undefined`. */
export const urlProblem = (url: string, flagged: string): string | undefined => /^https?:\/\/[^/]/i.test(url) ? undefined
  : `${flagged} ${JSON.stringify(url)} is not an http:// or https:// URL (for example http://${url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")})`
/** A call's idempotency key: `--idempotency-key`, or an `Idempotency-Key` header (`-H`), never both; else a fresh
 *  one. The header is taken out of the headers sent (the call sends its key itself). */
export const callKey = (where: Where, flag: Option.Option<string>) => Effect.gen(function* () {
  const given = where.headers.filter(([h]) => h.toLowerCase() === "idempotency-key")
  if (given.length > 1) return yield* mistake("an Idempotency-Key header is given twice")
  if (given.length === 1 && Option.isSome(flag)) return yield* mistake("the idempotency key is given twice: by --idempotency-key and by an Idempotency-Key header")
  const key = given.length === 1 ? given[0]![1] : Option.getOrElse(flag, fresh)
  if (key === "") return yield* mistake("the idempotency key is empty")
  return { key, where: { ...where, headers: where.headers.filter(([h]) => h.toLowerCase() !== "idempotency-key") } satisfies Where }
})

/** A URL's user and password (`https://user:pass@host`), which `fetch` refuses in a URL, taken out and sent as Basic
 *  authorization, as curl sends them (unless an Authorization header is given); the URL said without them. */
const credentialsOf = (url: string): { readonly base: string; readonly basic?: string } => {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/@?#]*)@(.*)$/i.exec(url)
  if (m === null) return { base: url }
  const at = m[2]!.indexOf(":")
  const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
  const pair = at < 0 ? `${decode(m[2]!)}:` : `${decode(m[2]!.slice(0, at))}:${decode(m[2]!.slice(at + 1))}`
  return { base: `${m[1]}${m[3]}`, basic: `Basic ${Buffer.from(pair, "utf8").toString("base64")}` }
}
/** A request to `--url` with a body of `bytes`: its base (without a user and password), and its headers: the
 *  module's (`Cli.app`'s `headers`, a signature computed over the body), then each `-H` appended (as curl sends a
 *  header given twice), `User-Agent`, and the URL's user and password as Basic authorization. The call's own (its
 *  idempotency key) are set after. */
export const outgoing = (where: Where, bytes: Uint8Array) => Effect.gen(function* () {
  const { base, basic } = credentialsOf(Option.getOrElse(where.url, () => "").replace(/\/+$/, ""))
  const own = Option.match(where.app, { onNone: () => undefined, onSome: (a) => a[appKey].headers })
  const signed = typeof own === "function" ? yield* Effect.promise(() => own(bytes)) : own ?? {}
  const headers = new Headers()
  for (const [h, v] of Object.entries(signed)) if (h.toLowerCase() !== "idempotency-key") headers.set(h, v)
  for (const [h, v] of where.headers) headers.append(h, v)
  if (!headers.has("user-agent")) headers.set("user-agent", `shem/${version}`)
  if (basic !== undefined && !headers.has("authorization")) headers.set("authorization", basic)
  return { base, headers }
})
/** What an application built here is: its handler, and its provider (its platform; whether it keeps nothing past the
 *  process, on `ShemProvider.memory`, or keeps a store, on `ShemProvider.persistent`). */
export interface Started { readonly handle: Http.Handler; readonly platform: string; readonly memory: boolean; readonly persistent: boolean }
/** The application built here, in the scope: its Layer, then its `Http.handler`. Not starting is exit 3, said. */
export const started = (app: App): Effect.Effect<Started, Done, Scope.Scope> => Effect.gen(function* () {
  const a = app[appKey]
  const context = yield* Layer.build(a.layer as unknown as Layer.Layer<never, unknown>).pipe(
    Effect.catchCause((cause) => Effect.andThen(Console.error(`shem: the application did not start: ${prettyCause(cause)}`), Effect.fail(new Done({ code: 3 })))))
  // (a Layer that lacks an implementation it lists, unchecked in JavaScript, fails here: the application did not start)
  const handle = yield* Effect.provideContext(Http.handler(...(a.definitions as ReadonlyArray<ActorDefinitionBase<any, any, any>>)) as Effect.Effect<Http.Handler, never, any>, context).pipe(
    Effect.catchCause((cause) => Effect.andThen(Console.error(`shem: the application did not start: ${prettyCause(cause).replace(/^Service not found: shem\/fn\/(.*)$/, "its Layer does not implement fn/$1").replace(/^Service not found: shem\/actor\/(.*)$/, "its Layer does not host $1")}`), Effect.fail(new Done({ code: 3 })))))
  // (what create, submit and trigger leave behind lives in the provider, which, on memory, ends with this process)
  const provider = Context.getOrUndefined(context as Context.Context<ShemProvider>, ShemProvider) as { readonly platform?: string; readonly [SYSTEM]?: { readonly store?: unknown } } | undefined
  const local = provider?.platform === "memory" && provider[SYSTEM] !== undefined
  return { handle, platform: provider?.platform ?? "unknown", memory: local && provider![SYSTEM]!.store === undefined, persistent: local && provider![SYSTEM]!.store !== undefined }
})

/** Why a request over `--url` got no answer: `unsent`, nothing listening or no such host (the request was never sent);
 *  else the connection was lost after it was, so the call may run (cut off). */
export interface Unanswered { readonly unsent: boolean; readonly base: string; readonly message: string }
/** A request sent to `--url`, its answer: the module's headers, then each `-H` appended (as curl sends a header given
 *  twice), the request's own last. `signal` also aborts it (`shem mcp`: a tool call cancelled, a stream cut short). */
export const sent = (where: Where, path: string,
  init: { readonly body?: string; readonly headers: Record<string, string>; readonly signal?: AbortSignal }): Effect.Effect<Response, Unanswered> => Effect.gen(function* () {
  const bytes = new TextEncoder().encode(init.body ?? "")
  const { base, headers } = yield* outgoing(where, bytes)
  for (const [h, v] of Object.entries(init.headers)) headers.set(h, v)
  return yield* Effect.tryPromise({
    try: (signal) => fetch(`${base}${path}`, { method: "POST", headers, signal: init.signal === undefined ? signal : AbortSignal.any([signal, init.signal]),
      ...(init.body === undefined ? {} : { body: bytes }) }),
    catch: (e) => e
  }).pipe(Effect.mapError((e): Unanswered => {
    // (nothing listening, or no such host: the request was never sent; anything else came after it was, so the call
    // may run: cut off)
    const cause = (e as { cause?: { code?: string } }).cause
    const unsent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"].includes(cause?.code ?? "")
    return { unsent, base, message: firstLine(cause ?? e) }
  }))
})

/** A connection to the application: its requests (`send`, each a POST of `path`), and whether what they leave behind
 *  ends with this process (`memory`: in process on `ShemProvider.memory`). In process, the application is built
 *  once (`started`) and every request goes to it; over `--url`, each is a fetch. Not starting is exit 3, as is a
 *  deployment that cannot be reached (a request cut off says so: `cutOff`). */
export interface Connection {
  readonly memory: boolean
  readonly send: (path: string, init: { readonly body?: string; readonly headers: Record<string, string> }) => Effect.Effect<Response, Done>
}
export const connect = (where: Where): Effect.Effect<Connection, Done, Scope.Scope> => Effect.gen(function* () {
  if (Option.isSome(where.url)) {
    const send: Connection["send"] = (path, init) => sent(where, path, init).pipe(Effect.catch((u) =>
      Effect.andThen(Console.error(u.unsent ? `shem: cannot reach ${u.base}: ${u.message}` : `shem: the connection to ${u.base} was lost: ${u.message}`),
        Effect.fail(new Done({ code: 3, cutOff: !u.unsent })))))
    return { memory: false, send }
  }
  const { handle, memory } = yield* started((where.app as Option.Some<App>).value)
  const send: Connection["send"] = (path, init) => Effect.tryPromise({
    try: (signal) => handle(new Request(`http://shem${path}`, { method: "POST", headers: init.headers, signal, ...(init.body === undefined ? {} : { body: new TextEncoder().encode(init.body) }) })),
    catch: (e) => e
  }).pipe(Effect.orDie)
  return { memory, send }
})
/** A request to the application, and its answer (`connect`, then one `send`). `use` reads the answer while the
 *  application runs. */
export const exchange = <A>(where: Where, path: string, init: { readonly body?: string; readonly headers: Record<string, string>; readonly keeps?: string },
  use: (response: Response) => Effect.Effect<A, Done, Scope.Scope | Stdio.Stdio>) => Effect.scoped(Effect.gen(function* () {
  const connection = yield* connect(where)
  const done = yield* use(yield* connection.send(path, init))
  if (init.keeps !== undefined && connection.memory)
    yield* Console.error(`shem: note: this application is on ShemProvider.memory, which keeps nothing past this process: ${init.keeps} ends with it; to keep it, run the application with shem serve and add its --url`)
  return done
}))
