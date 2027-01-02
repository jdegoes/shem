/** Reaching the application: built here (its Layer, then its `Http.handler`) or a deployment over `--url` (fetch),
 *  with the headers and idempotency key a request carries. */
import { Config, Context, Effect, Option, Path, Scope, Stdio } from "effect"
import type { ActorDefinitionBase } from "../internal/actor.js"
import { ShemProvider, SYSTEM } from "../internal/launch.js"
import * as Http from "../Http.js"
import { fresh } from "../Idempotency.js"
import { longFetch } from "../internal/fetch.js"
import { reattaching } from "../internal/reattach.js"
import { type App, appKey } from "./app.js"
import { type Located, locatedApplicationOf, nearestPackage, NO_MODULE } from "./module.js"
import { Done, firstLine, mistake, say, prettyCause } from "./errors.js"
import { choiceOf, frontOf, type LocalOptions, type LocalRun, open,type ProviderName, type Run } from "./provider.js"
import { expand, type NamedTarget, selectedTarget, warnLiterals } from "./targets.js"
import { version } from "./version.js"

/** Where a command's requests go: an application built here, on the provider `run` chose, or a deployment; and the
 *  module, if one loaded. */
export interface Where {
  readonly app: Option.Option<App>
  readonly url: Option.Option<string>
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly run: Option.Option<Run>
}
/** The shared flags' values (`root` in `shared.ts`). */
export interface Shared {
  readonly app: Option.Option<string>
  readonly provider: Option.Option<string>
  readonly golemServer: Option.Option<string>
  readonly url: Option.Option<string>
  readonly header: ReadonlyArray<string>
  readonly target: Option.Option<string>
}

/**
 * How the application runs here (ticket 57): the provider chosen (`--provider`, else an in-process target's, else
 * `$SHEM_PROVIDER`, else package.json's `"shem": {"provider"}`, else `fallback`), `--golem-server` (golem-local's
 * only), and the module's file and home (`.shem/` beside the package.json naming it, else the working folder).
 */
export const runOf = (shared: Shared, located: Located, target: NamedTarget | undefined, fallback: ProviderName, fallbackFrom?: string) => Effect.gen(function* () {
  const path = yield* Path.Path
  const pkg = yield* nearestPackage
  const home = Option.getOrElse(located.home, () => frontOf()?.home ?? path.resolve("."))
  const fromPackage = Option.flatMap(pkg, (p) => p.provider === undefined ? Option.none() : Option.some({ file: p.file, dir: p.dir, provider: p.provider }))
  const inProcess = target !== undefined && target.url === undefined && target.provider !== undefined ? { name: target.name, provider: target.provider, dir: target.dir } : undefined
  const choice = yield* choiceOf(shared.provider, inProcess, fromPackage, home, fallback, fallbackFrom)
  if (Option.isSome(shared.golemServer)) {
    if (choice.name !== "golem-local") return yield* mistake(`--golem-server is golem-local's (a running local Golem server to reuse), and the provider is ${choice.name} (${choice.from}): give --provider golem-local with it`)
    if (!/^https?:\/\/[^/]/i.test(shared.golemServer.value)) return yield* mistake(`--golem-server ${JSON.stringify(shared.golemServer.value)} is not an http:// or https:// URL (for example http://localhost:9881)`)
  }
  return { choice, golemServer: shared.golemServer, module: located.path, home } satisfies Run
})

/**
 * The application (loaded, or given to `Cli.run`), the deployment, and the headers: a mistake if neither is there
 * (`needsModule`: the command, `list`, `describe`, `schema` or `try`, which only a module can answer). Flags over the target (`--target`, `$SHEM_TARGET`) over
 * the environment: `--url` over its `url` over `$SHEM_URL`; `--app` over its `app` over `$SHEM_APP` and package.json;
 * a `-H` replaces the target's header of its name, and is added to the rest.
 */
export const whereOf = (shared: Shared, needsModule: false | "list" | "describe" | "schema" | "try" | "console" = false) => Effect.gen(function* () {
  const target = yield* selectedTarget(shared.target)
  const t = Option.getOrUndefined(target)
  const inProcessTarget = t !== undefined && t.url === undefined
  if (inProcessTarget && Option.isSome(shared.url)) return yield* mistake(`target "${t.name}" runs in process (provider ${t.provider}), and --url calls a deployment: give one of them`)
  // (a deployment runs on its own provider: --provider is a mistake with --url, or a target's url; $SHEM_URL, the
  // environment's, gives way to the flag, as the environment gives way to every flag)
  if (Option.isSome(shared.provider) && Option.isSome(shared.url))
    return yield* mistake("--provider chooses the provider the application runs on here, and --url calls a deployment, which runs on its own: give one of them")
  if (Option.isSome(shared.provider) && t?.url !== undefined)
    return yield* mistake(`target "${t.name}" is a deployment (its url), which runs on its own provider: leave out --provider`)
  const path = yield* Path.Path
  const appGiven = Option.isSome(shared.app) || t?.app === undefined ? shared.app : Option.some(path.resolve(t.dir, yield* expand(t, "app", t.app)))
  const located = yield* locatedApplicationOf(appGiven)
  const app = Option.map(located, (l) => l.app)
  const env = yield* Config.option(Config.String("SHEM_URL")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const url = Option.isSome(shared.url) ? shared.url : t?.url !== undefined ? Option.some(yield* expand(t, "url", t.url))
    : inProcessTarget || Option.isSome(shared.provider) ? Option.none<string>() : env
  const flagged = Option.isSome(shared.url) ? "--url" : t?.url !== undefined ? `target "${t.name}"'s url` : "$SHEM_URL"
  if (needsModule !== false && Option.isNone(app)) return yield* mistake(`${needsModule} reads the application's definitions, so it needs its module: ${NO_MODULE.replace(/ \(or call.*$/, "")} (a deployment has no listing route)`)
  if (Option.isNone(app) && Option.isNone(url)) return yield* mistake(inProcessTarget || Option.isSome(shared.provider) ? NO_MODULE.replace(/ \(or call.*$/, "") : NO_MODULE)
  if (Option.isSome(shared.golemServer) && Option.isSome(url)) return yield* mistake("--golem-server is golem-local's, and the command calls a deployment (--url, a target's url or $SHEM_URL): leave it out")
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
  // (list, describe and schema read the definitions only: the provider does not change them; try calls the application)
  const run = Option.isNone(url) && Option.isSome(located) && (needsModule === false || needsModule === "try")
    ? Option.some(yield* runOf(shared, located.value, t, "memory")) : Option.none<Run>()
  return { app, url, headers, run } satisfies Where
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
/** What an application started is: its handler, and its provider (its platform; whether it keeps nothing past the
 *  process, on `ShemProvider.memory`, or keeps a store, on `ShemProvider.persistent`), whether the module chose it
 *  (its Layer includes it) or the command did, its name as the start line shows it, and its store. */
export interface Started {
  readonly handle: Http.Handler
  readonly platform: string
  readonly memory: boolean
  readonly persistent: boolean
  readonly includesProvider: boolean
  readonly provider: string
  readonly store: string | null
  /** One actor's object evicted, where the provider can (cloudflare-local): LocalRun's `evict`, with whether it cut a turn. */
  readonly evict?: LocalRun["evict"]
  /** One actor's agent restarted, where the provider can (golem-local): LocalRun's `restartActor`. */
  readonly restartActor?: LocalRun["restartActor"]
  /** On a store (SQLite), how much pending work it held that starting took up (`LocalSystem.resumedWork`, ticket 66). */
  readonly resumed?: () => number
  /** On a store, that work by kind (`LocalSystem.kept`): what `shem restart` reports the new application found
   *  (ticket 72's `kept`). */
  readonly kept?: () => { readonly requests: number; readonly triggers: number; readonly timers: number; readonly functionCalls: number }
}
/** The application started, in the scope: its Layer on the provider `run` chose (or its own), then its
 *  `Http.handler`; or a provider package's launcher's run (cloudflare-local, golem-local). Not starting is exit 3,
 *  said. `options` as `provider.ts`'s `open` takes them. */
// (`inspection`: the inspection routes' verifier (decision 496). In process the command and the application are one
// process, so it lets every request through (`openInspection`); `serve` gives its own, by where it listens. A
// launcher's run, whose router is not in this process, is given `inspectionMode` instead, `open` by default, ticket 413.)
export const started = (app: App, run: Run, options?: { readonly refusal?: string; readonly hold?: (store: string) => Effect.Effect<void, Done, Scope.Scope>; readonly inspection?: Http.Verifier; readonly inspectionMode?: LocalOptions["inspection"] }): Effect.Effect<Started, Done, Scope.Scope> => Effect.gen(function* () {
  const a = app[appKey]
  const opened = yield* open(a.layer as never, run, options)
  if (opened._tag === "There")
    return { handle: opened.run.handle, platform: opened.provider, memory: false, persistent: true, includesProvider: false, provider: opened.provider, store: opened.store,
      ...(opened.run.evict === undefined ? {} : { evict: opened.run.evict }),
      ...(opened.run.restartActor === undefined ? {} : { restartActor: opened.run.restartActor }) }
  const context = opened.context
  // (a Layer that lacks an implementation it lists, unchecked in JavaScript, fails here: the application did not start)
  const handle = yield* Effect.provideContext(Http.handler(...(a.definitions as ReadonlyArray<ActorDefinitionBase<any, any, any>>), { inspection: options?.inspection ?? openInspection }) as Effect.Effect<Http.Handler, never, any>, context).pipe(
    Effect.catchCause((cause) => Effect.andThen(say("not-started", `the application did not start: ${prettyCause(cause).replace(/^Service not found: shem\/fn\/(.*)$/, "its Layer does not implement fn/$1").replace(/^Service not found: shem\/actor\/(.*)$/, "its Layer does not host $1")}`), Effect.fail(new Done({ code: 3 })))))
  // (what create, submit and trigger leave behind lives in the provider, which, on memory, ends with this process)
  const provider = Context.getOrUndefined(context as Context.Context<ShemProvider>, ShemProvider) as { readonly platform?: string; readonly [SYSTEM]?: { readonly store?: unknown; readonly resumedWork?: number; readonly kept?: { readonly requests: number; readonly triggers: number; readonly timers: number; readonly functionCalls: number } } } | undefined
  const local = provider?.platform === "memory" && provider[SYSTEM] !== undefined
  const memory = local && provider![SYSTEM]!.store === undefined, persistent = local && provider![SYSTEM]!.store !== undefined
  const platform = provider?.platform ?? "unknown"
  return { handle, platform, memory, persistent, includesProvider: opened.includesProvider,
    provider: opened.includesProvider ? (memory ? "memory" : persistent ? "persistent" : platform) : opened.provider, store: opened.store,
    ...(persistent ? { resumed: () => provider![SYSTEM]!.resumedWork ?? 0, kept: () => ({ ...(provider![SYSTEM]!.kept ?? { requests: 0, triggers: 0, timers: 0, functionCalls: 0 }) }) } : {}) }
})

/** The inspection verifier of an application started in the command's own process: every request (no network
 *  reaches it). */
export const openInspection: Http.Verifier = () => Effect.succeed(true)
/** Why a request over `--url` got no answer: `unsent`, nothing listening or no such host (the request was never sent);
 *  else the connection was lost after it was, so the call may run (cut off). */
export interface Unanswered { readonly unsent: boolean; readonly base: string; readonly message: string }
/** A request sent to `--url`, its answer: the module's headers, then each `-H` appended (as curl sends a header given
 *  twice), the request's own last. `signal` also aborts it (`shem mcp`: a tool call cancelled, a stream cut short). */
export const sent = (where: Where, path: string,
  init: { readonly body?: string; readonly headers: Record<string, string>; readonly signal?: AbortSignal; readonly method?: "GET" | "POST" }): Effect.Effect<Response, Unanswered> => Effect.gen(function* () {
  const bytes = new TextEncoder().encode(init.body ?? "")
  const { base, headers } = yield* outgoing(where, bytes)
  for (const [h, v] of Object.entries(init.headers)) headers.set(h, v)
  return yield* Effect.tryPromise({
    // (with no time limit of Node's: a stream or a slow answer lasts as long as the command's own bounds, ticket 562)
    try: (signal) => longFetch(`${base}${path}`, { method: init.method ?? "POST", headers, signal: init.signal === undefined ? signal : AbortSignal.any([signal, init.signal]),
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
  /** In process, whether the module's Layer includes its provider (the memory note then names no --provider). */
  readonly includesProvider: boolean
  /** A request (`POST`, or `GET` for an inspection route) and its answer. */
  readonly send: (path: string, init: { readonly body?: string; readonly headers: Record<string, string>; readonly method?: "GET" | "POST" }) => Effect.Effect<Response, Done>
  /** In process on a store: the pending work starting took up (`Started.resumed`). */
  readonly resumed?: () => number
}
export const connect = (where: Where): Effect.Effect<Connection, Done, Scope.Scope> => Effect.gen(function* () {
  if (Option.isSome(where.url)) {
    const send: Connection["send"] = (path, init) => sent(where, path, init).pipe(Effect.catch((u) =>
      Effect.andThen(say("unreachable", u.unsent ? `cannot reach ${u.base}: ${u.message}` : `the connection to ${u.base} was lost: ${u.message}`),
        Effect.fail(new Done({ code: 3, cutOff: !u.unsent })))))
    return { memory: false, includesProvider: true, send }
  }
  const { handle, memory, includesProvider, platform, resumed } = yield* started((where.app as Option.Some<App>).value, (where.run as Option.Some<Run>).value)
  const here = platform !== "cloudflare-local" && platform !== "golem-local"
  const send: Connection["send"] = (path, init) => Effect.tryPromise({
    try: (signal) => handle(new Request(`http://shem${path}`, { method: init.method ?? "POST", headers: init.headers, signal, ...(init.body === undefined ? {} : { body: new TextEncoder().encode(init.body) }) })),
    catch: (e) => e
  }).pipe(here ? Effect.orDie : Effect.catch((e) =>
    Effect.andThen(say("unreachable", `the connection to ${platform} was lost: ${firstLine(e)}`), Effect.fail(new Done({ code: 3, cutOff: true })))))
  return { memory, includesProvider, send, ...(resumed === undefined ? {} : { resumed }) }
})
/** An attach (`shem attach`, the MCP server's `attach`): `exchange`, attaching again for as long as the application
 *  answers "still running" (decision 517, `reattaching`), so `use` reads one answer: the end, or one stream of every
 *  element once, then the end. */
export const exchangeAttach = <A>(where: Where, path: string, init: { readonly body?: string; readonly headers: Record<string, string> },
  use: (response: Response) => Effect.Effect<A, Done, Scope.Scope | Stdio.Stdio>) => Effect.scoped(Effect.gen(function* () {
  const connection = yield* connect(where)
  const failed: { done?: Done } = {}
  const once = () => Effect.runPromise(Effect.catch(connection.send(path, init), (d) => Effect.sync(() => { failed.done = d; throw d })))
  const response = yield* Effect.tryPromise({ try: () => reattaching(once), catch: (e) => e }).pipe(Effect.catch((e) => failed.done !== undefined ? Effect.fail(failed.done) : Effect.die(e)))
  return yield* use(response)
}))
/** A request to the application, and its answer (`connect`, then one `send`). `use` reads the answer while the
 *  application runs. */
export const exchange = <A>(where: Where, path: string, init: { readonly body?: string; readonly headers: Record<string, string>; readonly keeps?: string },
  use: (response: Response) => Effect.Effect<A, Done, Scope.Scope | Stdio.Stdio>) => Effect.scoped(Effect.gen(function* () {
  const connection = yield* connect(where)
  const done = yield* use(yield* connection.send(path, init))
  if (init.keeps !== undefined && connection.memory)
    yield* say("note", `note: this application is on ShemProvider.memory, which keeps nothing past this process: ${init.keeps} ends with it; to keep it, ${connection.includesProvider ? "" : "choose --provider sqlite, or "}run the application with shem serve and add its --url`)
  return done
}))
