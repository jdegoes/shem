/**
 * `shem`: a Shem application's actors and functions from a shell, over its
 * HTTP surface (`Http.handler`). Each command is one route: the target is
 * spelled as the route's path, stdout is the answer's body, and the exit
 * code follows its status. In process, the application's handler is built
 * from the module it names; with `--url`, the command is a client of a
 * deployment, and the module (if any) adds only `list`, the hints and a
 * signing client. So a call prints and exits the same either way.
 *
 *     // app.ts
 *     export default Cli.app([Counter, Greet], env)
 *
 *     shem call counter '{"start":0}' add by:=2      # an actor's method
 *     shem call fn/greet name=Ada                    # a function
 *     shem submit counter null next | shem attach @-
 *     shem list counter --json
 *
 * Built on Effect's own command-line module, `effect/cli` (the command tree,
 * its flags, arguments, help and `--version`), run on Node by
 * `@effect/platform-node-shared`: Effect's Node layers for the services
 * `Command.run` needs (file system, path, stdio, terminal, child processes)
 * and `NodeRuntime.runMain`. Not `@effect/platform-node`, which re-exports
 * them but declares `redis` a required peer dependency, so every Shem user
 * would install it. Only this module and `bin/shem.mjs` import it: the core
 * (`shem`, `shem/provider`) does not, so no provider bundles it.
 *
 * The exit code is 0 for done (a result, a receipt, a call sent, an actor
 * created), 1 for a call that failed (an error, interruption or defect), 2
 * for a usage mistake (the command line, 400, 404), 3 when no application
 * answered (it did not start, `--url` cannot be reached, or what answered is
 * not Shem), 4 for 401 or 403.
 */
import { Cause, Config, Console, Context, Data, Effect, Exit, FileSystem, Layer, Option, Path, Scope, Stdio, Stream } from "effect"
import type { Schema } from "effect"
import { Argument, CliConfig, CliOutput, Command, Flag, GlobalFlag } from "effect/cli"
import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner"
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem"
import * as NodePath from "@effect/platform-node-shared/NodePath"
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime"
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio"
import * as NodeTerminal from "@effect/platform-node-shared/NodeTerminal"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import type { ActorDefinitionBase } from "./internal/actor.js"
import type { Definition, Fn, Signature } from "./internal/function.js"
import { refuseUnknownKeys } from "./internal/function.js"
import { methodOf } from "./internal/host.js"
import { jsonSide } from "./internal/json.js"
import type { ActorAvailableOf, FnAvailableOf } from "./internal/launch.js"
import { ShemProvider, SYSTEM } from "./internal/launch.js"
import { isFunction, isStringRecord, refuseNonObject, refuseValue } from "./internal/options.js"
import { keySegment } from "./internal/path.js"
import { takesNothingOf } from "./internal/tools.js"
import * as Http from "./Http.js"
import { fresh } from "./Idempotency.js"
import { Schema as SchemaValue } from "effect"

// ---------------------------------------------------------------- the application

/** A definition an application lists: an actor type's or a function's. */
type Def = ActorDefinitionBase<any, any, any> | Fn<any>
type ActorsOf<D> = Extract<D, ActorDefinitionBase<any, any, any>>
type SigsOf<D> = D extends infer F ? F extends Definition<infer Sg> ? (F extends ActorDefinitionBase<any, any, any> ? never : Sg) : never : never
/** What an application's Layer provides: the provider, each listed actor type, and each listed function. */
type Provides<D> = ShemProvider | ActorAvailableOf<ActorsOf<D>> | FnAvailableOf<SigsOf<D>>
/** Headers for each request over `--url`, as `Http.provider` takes them: fixed (a token), or computed from the
 *  request's body (a signature, `Http.signHmacSha256`). */
export type Headers = Record<string, string> | ((body: Uint8Array) => Promise<Record<string, string>>)

/** The key an application's definitions and Layer sit under: only `Cli.app` makes one (a hand-built object, or a
 *  spread with other definitions, is no application). */
export const appKey: unique symbol = Symbol.for("shem/cli-app")
// (the bare `App`, an application of some definitions, any `Cli.app` value: its Layer is read as providing the
// provider only; a typed one, of the definitions its list holds (in any order or form), is a bare one, never the
// other way)
export type App<Ds extends ReadonlyArray<Def> = never> = [Ds] extends [never] ? AnyApp : TypedApp<Ds[number]>
export interface AnyApp { readonly [appKey]: MadeApp }
export interface TypedApp<D extends Def> { readonly [appKey]: Made<D> }
/** Some application's definitions and Layer, as only `Cli.app` makes them: a class private to this module (its type
 *  exported, not its value: no subclass, no `instanceof`), with a private method a spread drops, so an object
 *  written by hand under the key (exported, for declarations), or `Cli.app`'s entry respread, is none. */
class MadeAppClass {
  protected constructor(readonly definitions: ReadonlyArray<Def>, readonly layer: Layer.Layer<ShemProvider, unknown, never>, readonly headers: Headers | undefined) {}
  private made(): true { return true }
}
/** One application's: its Layer provides the provider and each of its definitions (invariant in them: an
 *  application of some is not one of others). */
class MadeClass<in out D extends Def> extends MadeAppClass {
  declare readonly layer: Layer.Layer<Provides<D>, unknown, never>
  private declare readonly d: D
}
export type MadeApp = MadeAppClass
export type Made<D extends Def> = MadeClass<D>
const made = <D extends Def>(definitions: ReadonlyArray<D>, layer: Layer.Layer<Provides<D>, unknown, never>, headers: Headers | undefined): Made<D> =>
  new (MadeClass as unknown as new (d: typeof definitions, l: typeof layer, h: Headers | undefined) => Made<D>)(definitions, layer, headers)
/**
 * An application for the `shem` command: its actor and function definitions and the Layer that runs them, which
 * must provide the provider, every listed actor type and every listed function (as `Http.handler` requires; a
 * missing one does not compile). `headers`, as `Http.provider`'s, are sent with each request over `--url`, before
 * any `--header`: a record (a token) or a function of the body (a signature, `Http.signHmacSha256`).
 */
export const app = <const Ds extends ReadonlyArray<Def>, E>(
  definitions: Ds, layer: Layer.Layer<Provides<Ds[number]>, E, never>, options?: { readonly headers?: Headers }
): App<Ds> => {
  refuseNonObject("Cli.app", options)
  refuseUnknownKeys("Cli.app", options ?? {}, ["headers"])
  if (options?.headers !== null) refuseValue("Cli.app", "headers", options?.headers, (h) => isFunction(h) || isStringRecord(h), "a record of strings, or a function of the body giving one")
  return { [appKey]: made<Ds[number]>(definitions, layer, options?.headers ?? undefined) } as App<Ds>
}
const isApp = (x: unknown): x is App =>
  typeof x === "object" && x !== null && (x as App)[appKey] instanceof MadeAppClass && Array.isArray((x as App)[appKey].definitions) && Layer.isLayer((x as App)[appKey].layer)

const isActor = (d: Def): d is ActorDefinitionBase<any, any, any> => (d as { kind: string }).kind === "actor"
const actorsOf = (a: App) => a[appKey].definitions.filter(isActor)
const functionsOf = (a: App) => a[appKey].definitions.filter((d) => !isActor(d)) as ReadonlyArray<Definition<Signature>>

// ---------------------------------------------------------------- services

/**
 * How a module is loaded (`--app`, `$SHEM_APP`, `package.json`), given its absolute path: by default a dynamic
 * import, so Node loads a `.js` module or (type-stripped) a `.ts` one.
 */
export const Loader = Context.Reference<(path: string) => Promise<{ readonly default?: unknown }>>("shem/cli/Loader", {
  defaultValue: () => (path) => import(pathToFileURL(path).href)
})
/** The application, given in place of a module to load (`Cli.run`'s `app`): none by default. */
export const Application = Context.Reference<Option.Option<App>>("shem/cli/Application", { defaultValue: () => Option.none() })

/** A command that ended with a code other than 0, its output written. */
class Done extends Data.TaggedError("ShemCliDone")<{ readonly code: number; readonly cutOff?: boolean }> {}
/** A usage mistake: said on stderr, exit 2. */
const mistake = (message: string) => Effect.andThen(Console.error(`shem: ${message}`), Effect.fail(new Done({ code: 2 })))
const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!
/** Why a file could not be read, plainly (a platform error's reason, not its call). */
const readError = (e: unknown): string => {
  const reason = (e as { reason?: { _tag?: string } }).reason?._tag ?? (e as { _tag?: string })._tag
  return reason === "NotFound" ? "no such file" : reason === "PermissionDenied" ? "permission denied" : reason === "BadResource" ? "not a file" : firstLine(e)
}
/** The closest of `names` to `name`, if it is at most two edits away (a typo's suggestion). */
const closest = (name: string, names: ReadonlyArray<string>): string | undefined => {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j)
    for (let i = 1; i <= a.length; i++) {
      const next = [i]
      for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)))
      row = next
    }
    return row[b.length]!
  }
  let best: string | undefined, bestD = 3
  for (const n of names) { const d = distance(name, n); if (d < bestD && n !== name) { best = n; bestD = d } }
  return best
}

// ---------------------------------------------------------------- the command line's words

/** A key word as a path's key: JSON is the constructor's argument (`null` a singleton), and a key as Shem prints
 *  it (`arg:...`, `create:...`, told apart because it is not JSON) passes as it is. */
export const keyOf = (word: string): string | undefined => {
  try { return `arg:${JSON.stringify(JSON.parse(word))}` } catch { /* not JSON */ }
  return word.startsWith("arg:") || word.startsWith("create:") ? word : undefined
}
const KEY_FORMS = `the constructor's argument as JSON ('{"start":0}', '"alice"'), null for a singleton, or a key as Shem prints it (arg:..., create:...)`

/** Where an argument comes from: none, a JSON text, a file or stdin (`@file`, `@-`), or httpie's pairs. */
type Source = { readonly _tag: "None" } | { readonly _tag: "Json"; readonly text: string } | { readonly _tag: "File"; readonly path: string } | { readonly _tag: "Stdin" }
  | { readonly _tag: "Pairs"; readonly object: Record<string, unknown> }
const isJson = (w: string): boolean => { try { JSON.parse(w); return true } catch { return false } }
/**
 * The argument's words read as one source: one JSON word, `@file` or `@-`, or pairs (`name=text`, a string;
 * `name:=json`, raw JSON; flat). A word is a pair when it is not JSON and does not start with `@`; it splits at its
 * first `=` (`:=` when a `:` precedes it). Two sources, a repeated or empty name, or a word of no form is a
 * mistake, said as a string.
 */
export const sourceOf = (words: ReadonlyArray<string>): Source | string => {
  if (words.length === 0) return { _tag: "None" }
  const pairs = words.filter((w) => !isJson(w) && !w.startsWith("@"))
  if (words.length === 1 && pairs.length === 0) {
    const w = words[0]!
    return w === "@-" ? { _tag: "Stdin" } : w.startsWith("@") ? { _tag: "File", path: w.slice(1) } : { _tag: "Json", text: w }
  }
  if (pairs.length !== words.length) return `an argument is one JSON word, @file, @- or name=value pairs, not several of them: ${words.map((w) => JSON.stringify(w)).join(" ")}`
  const object: Record<string, unknown> = {}
  for (const w of words) {
    const at = w.indexOf("=")
    if (at < 0) return `${JSON.stringify(w)} is not an argument: JSON ('{"by":2}'), @file, @-, or name=text and name:=json pairs`
    const raw = at > 0 && w[at - 1] === ":"
    const name = w.slice(0, raw ? at - 1 : at), value = w.slice(at + 1)
    if (name === "") return `${JSON.stringify(w)} has no name before its ${raw ? ":=" : "="}`
    if (Object.hasOwn(object, name)) return `${JSON.stringify(name)} is given twice`
    let v: unknown = value
    if (raw) { try { v = JSON.parse(value) } catch { return `${JSON.stringify(w)}: ${JSON.stringify(value)} after := is not JSON (name=text takes a string)` } }
    Object.defineProperty(object, name, { value: v, enumerable: true, writable: true, configurable: true })
  }
  return { _tag: "Pairs", object }
}
/** A source's JSON text (`undefined`: none), read from its file or stdin. */
const textOf = (source: Source, what: string) => Effect.gen(function* () {
  switch (source._tag) {
    case "None": return undefined
    case "Json": return source.text
    case "Pairs": return JSON.stringify(source.object)
    case "File": {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const text = yield* Effect.catch(fs.readFileString(path.resolve(source.path)), (e) => mistake(`cannot read ${source.path}: ${readError(e)}`))
      if (!isJson(text)) return yield* mistake(`${what} read from ${source.path} is not JSON`)
      return text
    }
    case "Stdin": {
      const stdio = yield* Stdio.Stdio
      const text = yield* Effect.catch(Stream.mkString(Stream.decodeText(stdio.stdin)), (e) => mistake(`cannot read stdin: ${firstLine(e)}`))
      if (!isJson(text)) return yield* mistake(`${what} read from stdin is not JSON`)
      return text
    }
  }
})

/** What a command calls: an actor's method, or a function (`fn/<name>`). */
type Target = { readonly _tag: "Method"; readonly actor: string; readonly key: string; readonly method: string } | { readonly _tag: "Function"; readonly name: string }
/** A target and its argument's words, from a call's or trigger's words. */
const targetOf = (verb: string, target: string, rest: ReadonlyArray<string>) => Effect.gen(function* () {
  if (target.startsWith("fn/")) {
    const name = target.slice(3)
    if (name === "") return yield* mistake(`${verb} fn/<name>: the function's name is missing`)
    return { target: { _tag: "Function", name } as Target, words: rest }
  }
  const [key, method, ...words] = rest
  if (key === undefined || method === undefined) return yield* mistake(`${verb} ${target}: an actor's method is <actor> <key> <method>, a function fn/<name>`)
  return { target: { _tag: "Method", actor: target, key: yield* keyWord(key), method } as Target, words }
})
const keyWord = (word: string) => {
  const key = keyOf(word)
  if (key !== undefined) return Effect.succeed(key)
  const quoted = /^[^'"{}[\]\s]+$/.test(word) ? `; a string key is quoted as JSON: '${JSON.stringify(word)}'` : ""
  return mistake(`the key ${JSON.stringify(word)} is none of: ${KEY_FORMS}${quoted}`)
}
const pathOf = (t: Target) =>
  t._tag === "Function" ? `/fn/${encodeURIComponent(t.name)}` : `/${encodeURIComponent(t.actor)}/${keySegment(t.key)}/${encodeURIComponent(t.method)}`
const shownTarget = (t: Target) => t._tag === "Function" ? `fn/${t.name}` : `${t.actor} ${t.method}`

// ---------------------------------------------------------------- reaching the application

/** Where a command's requests go: an application built here, or a deployment; and the module, if one loaded. */
interface Where { readonly app: Option.Option<App>; readonly url: Option.Option<string>; readonly headers: ReadonlyArray<readonly [string, string]> }
interface Shared { readonly app: Option.Option<string>; readonly url: Option.Option<string>; readonly header: ReadonlyArray<string> }

/** The module's absolute path: `--app` (or `$SHEM_APP`, its fallback), else the nearest `package.json`'s
 *  `"shem": {"app": ...}`, resolved against that file's folder. */
const modulePath = (flag: Option.Option<string>) => Effect.gen(function* () {
  const path = yield* Path.Path
  if (Option.isSome(flag)) return Option.some({ path: path.resolve(flag.value), shown: flag.value })
  const fs = yield* FileSystem.FileSystem
  let dir = path.resolve(".")
  for (;;) {
    const file = path.join(dir, "package.json")
    if (yield* Effect.orElseSucceed(fs.exists(file), () => false)) {
      const text = yield* Effect.catch(fs.readFileString(file), (e) => mistake(`cannot read ${file}: ${firstLine(e)}`))
      let pkg: unknown
      try { pkg = JSON.parse(text) } catch { return yield* mistake(`${file} is not JSON`) }
      const shem = (pkg as { shem?: unknown }).shem
      if (shem === undefined) return Option.none<{ path: string; shown: string }>()
      const app = typeof shem === "object" && shem !== null ? (shem as { app?: unknown }).app : undefined
      if (typeof app !== "string" || app === "") return yield* mistake(`${file}: "shem" is not {"app": "<module>"}`)
      return Option.some({ path: path.resolve(dir, app), shown: `${app} (from ${file})` })
    }
    const up = path.dirname(dir)
    if (up === dir) return Option.none<{ path: string; shown: string }>()
    dir = up
  }
})
const NO_MODULE = "no application module: give --app <module>, set $SHEM_APP, or add \"shem\": {\"app\": \"./dist/app.js\"} to package.json (or call a deployment with --url)"
/** The application (loaded, or given to `Cli.run`), the deployment, and the headers: a mistake if neither is
 *  there (`needsModule`: `list`, which only a module can answer). */
const whereOf = (shared: Shared, needsModule = false) => Effect.gen(function* () {
  const given = yield* Application
  let app: Option.Option<App> = given
  if (Option.isNone(given)) {
    const found = yield* modulePath(shared.app)
    if (Option.isSome(found)) {
      const load = yield* Loader
      const fs = yield* FileSystem.FileSystem
      const { path, shown } = found.value
      if (!(yield* Effect.orElseSucceed(fs.exists(path), () => true))) return yield* mistake(`cannot load ${shown}: no such file`)
      const loaded = yield* Effect.catch(Effect.tryPromise(() => load(path)), (e) => mistake(`cannot load ${shown}: ${firstLine(e.cause ?? e).replace(/ imported from \S+$/, "")}`))
      if (!isApp(loaded.default)) return yield* mistake(`${shown} does not default-export Cli.app(definitions, layer)`)
      app = Option.some(loaded.default)
    }
  }
  if (needsModule && Option.isNone(app)) return yield* mistake(`list reads the application's definitions, so it needs its module: ${NO_MODULE.replace(/ \(or call.*$/, "")} (a deployment has no listing route)`)
  if (Option.isNone(app) && Option.isNone(shared.url)) return yield* mistake(NO_MODULE)
  if (shared.header.length > 0 && Option.isNone(shared.url)) return yield* mistake("--header is sent only with --url (in process there is no HTTP request)")
  if (Option.isSome(shared.url) && !/^https?:\/\/[^/]/i.test(shared.url.value))
    return yield* mistake(`--url ${JSON.stringify(shared.url.value)} is not an http:// or https:// URL (for example http://${shared.url.value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")})`)
  const headers: Array<readonly [string, string]> = []
  for (const h of shared.header) {
    const at = h.indexOf(":")
    const name = at < 0 ? "" : h.slice(0, at).trim()
    if (name === "" || /[\s:]/.test(name)) return yield* mistake(`--header ${JSON.stringify(h)} is not 'Name: value'`)
    headers.push([name, h.slice(at + 1).trim()])
  }
  return { app, url: shared.url, headers } satisfies Where
})
/** A call's idempotency key: `--idempotency-key`, or an `Idempotency-Key` header (`-H`), never both; else a fresh
 *  one. The header is taken out of the headers sent (the call sends its key itself). */
const callKey = (where: Where, flag: Option.Option<string>) => Effect.gen(function* () {
  const given = where.headers.filter(([h]) => h.toLowerCase() === "idempotency-key")
  if (given.length > 1) return yield* mistake("an Idempotency-Key header is given twice")
  if (given.length === 1 && Option.isSome(flag)) return yield* mistake("the idempotency key is given twice: by --idempotency-key and by an Idempotency-Key header")
  const key = given.length === 1 ? given[0]![1] : Option.getOrElse(flag, fresh)
  if (key === "") return yield* mistake("the idempotency key is empty")
  return { key, where: { ...where, headers: where.headers.filter(([h]) => h.toLowerCase() !== "idempotency-key") } satisfies Where }
})

/** A request to the application, and its answer: built here (the application's Layer, then its `Http.handler`) or
 *  sent to `--url`. `use` reads the answer while the application runs. Not starting, or not reachable, is exit 3. */
const exchange = <A>(where: Where, path: string, init: { readonly body?: string; readonly headers: Record<string, string>; readonly keeps?: string },
  use: (response: Response) => Effect.Effect<A, Done, Scope.Scope | Stdio.Stdio>) => Effect.scoped(Effect.gen(function* () {
  const bytes = new TextEncoder().encode(init.body ?? "")
  if (Option.isSome(where.url)) {
    const base = where.url.value.replace(/\/+$/, "")
    const own = Option.match(where.app, { onNone: () => undefined, onSome: (a) => a[appKey].headers })
    const signed = typeof own === "function" ? yield* Effect.promise(() => own(bytes)) : own ?? {}
    // (the module's headers, then each -H appended, as curl sends a header given twice; the call's own last)
    const headers = new Headers()
    for (const [h, v] of Object.entries(signed)) if (h.toLowerCase() !== "idempotency-key") headers.set(h, v)
    for (const [h, v] of where.headers) headers.append(h, v)
    if (!headers.has("user-agent")) headers.set("user-agent", `shem/${version}`)
    for (const [h, v] of Object.entries(init.headers)) headers.set(h, v)
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(`${base}${path}`, { method: "POST", headers, signal, ...(init.body === undefined ? {} : { body: bytes }) }),
      catch: (e) => e
    }).pipe(Effect.catch((e) => {
      // (nothing listening, or no such host: the request was never sent; anything else came after it was, so the call
      // may run: cut off)
      const cause = (e as { cause?: { code?: string } }).cause
      const unsent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"].includes(cause?.code ?? "")
      return Effect.andThen(Console.error(unsent ? `shem: cannot reach ${base}: ${firstLine(cause ?? e)}` : `shem: the connection to ${base} was lost: ${firstLine(cause ?? e)}`),
        Effect.fail(new Done({ code: 3, cutOff: !unsent })))
    }))
    return yield* use(response)
  }
  const a = (where.app as Option.Some<App>).value[appKey]
  const context = yield* Layer.build(a.layer as unknown as Layer.Layer<never, unknown>).pipe(
    Effect.catchCause((cause) => Effect.andThen(Console.error(`shem: the application did not start: ${prettyCause(cause)}`), Effect.fail(new Done({ code: 3 })))))
  // (a Layer that lacks an implementation it lists, unchecked in JavaScript, fails here: the application did not start)
  const handle = yield* Effect.provideContext(Http.handler(...(a.definitions as ReadonlyArray<ActorDefinitionBase<any, any, any>>)) as Effect.Effect<Http.Handler, never, any>, context).pipe(
    Effect.catchCause((cause) => Effect.andThen(Console.error(`shem: the application did not start: ${prettyCause(cause).replace(/^Service not found: shem\/fn\/(.*)$/, "its Layer does not implement fn/$1").replace(/^Service not found: shem\/actor\/(.*)$/, "its Layer does not host $1")}`), Effect.fail(new Done({ code: 3 })))))
  // (what create, submit and trigger leave behind lives in the provider, which, on memory, ends with this process)
  const provider = Context.getOrUndefined(context as Context.Context<ShemProvider>, ShemProvider) as { readonly platform?: string; readonly [SYSTEM]?: { readonly store?: unknown } } | undefined
  const memory = provider?.platform === "memory" && provider[SYSTEM] !== undefined && provider[SYSTEM].store === undefined
  const response = yield* Effect.tryPromise({
    try: (signal) => handle(new Request(`http://shem${path}`, { method: "POST", headers: init.headers, signal, ...(init.body === undefined ? {} : { body: bytes }) })),
    catch: (e) => e
  }).pipe(Effect.orDie)
  const done = yield* use(response)
  if (init.keeps !== undefined && memory)
    yield* Console.error(`shem: note: this application is on ShemProvider.memory, which keeps nothing past this process: ${init.keeps} ends with it`)
  return done
}))
const prettyCause = (cause: Cause.Cause<unknown>): string => {
  const failure = cause.reasons.find((r) => r._tag === "Fail" || r._tag === "Die") as { readonly error?: unknown; readonly defect?: unknown } | undefined
  return firstLine(failure === undefined ? "interrupted" : "error" in failure ? failure.error : failure.defect)
}

// ---------------------------------------------------------------- the answer

/** Whether stdout is a terminal (`Stdio`'s, so a test sets it): a single JSON answer is indented there. */
const onTerminal = Effect.flatMap(Effect.service(Stdio.Stdio), (s) => s.stdoutIsTerminal)
const oneLine = (text: string): string => { try { return JSON.stringify(JSON.parse(text)) } catch { return text } }
/** The exit code a status gives (src/shem/Cli.ts, the module's header; `test/properties/addresses.ts` pins it). */
export const exitOf = (status: number): number =>
  status === 200 || status === 202 ? 0 : status === 400 || status === 404 ? 2 : status === 401 || status === 403 ? 4 : 1
/**
 * An answer written out: a stream's lines as they arrive (elements and a `result` on stdout, any other end on
 * stderr); a JSON body on stdout (done) or stderr (anything else), with the exit code its status gives; a body that is
 * not JSON, exit 3. `hint`: a line for a 404 (what the application has), when its module is loaded.
 */
const answer = (where: Where, response: Response, hint: () => string | undefined, triggered?: Target) => Effect.gen(function* () {
  const from = Option.getOrElse(where.url, () => "the application")
  const lost = (e: unknown) => Effect.andThen(Console.error(`shem: the connection to ${from} was lost: ${firstLine((e as { cause?: unknown }).cause ?? e)}`), Effect.fail(new Done({ code: 3, cutOff: true })))
  if (response.status === 200 && response.headers.get("content-type") === "application/x-ndjson" && response.body && triggered !== undefined) {
    // (a trigger of a streaming call, unknown here without the module: the deployment called it instead; stopped at
    // once, its request ended, as `trigger` refuses one it knows of)
    yield* Effect.promise(() => response.body!.cancel().catch(() => undefined))
    return yield* mistake(`${shownTarget(triggered)} streams, so it cannot be triggered (its elements need a caller): call it instead; the call sent was stopped`)
  }
  if (response.status === 200 && response.headers.get("content-type") === "application/x-ndjson" && response.body) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    yield* Effect.addFinalizer(() => Effect.promise(() => reader.cancel().catch(() => undefined)))
    let rest = "", last: string | undefined
    const line = (l: string) => Effect.gen(function* () {
      let o: unknown
      try { o = JSON.parse(l) } catch { o = undefined }
      if (o === null || typeof o !== "object") { yield* Console.error(`shem: ${from} answered a stream line that is not JSON: ${l.slice(0, 200)}`); return yield* new Done({ code: 3 }) }
      last = l
      if ("element" in o || "result" in o) yield* Console.log(l)
      else yield* Console.error(l)
    })
    for (;;) {
      const read = yield* Effect.tryPromise(() => reader.read()).pipe(Effect.catch(lost))
      if (read.done) break
      const lines = (rest + read.value).split("\n")
      rest = lines.pop() ?? ""
      for (const l of lines) if (l.trim() !== "") yield* line(l)
    }
    if (rest.trim() !== "") yield* line(rest)
    if (last === undefined || !("result" in JSON.parse(last))) {
      if (last === undefined || "element" in JSON.parse(last)) yield* Console.error(`shem: the stream ended without an end`)
      return yield* new Done({ code: 1 })
    }
    return
  }
  const text = yield* Effect.tryPromise(() => response.text()).pipe(Effect.catch(lost))
  if (!isJson(text)) {
    yield* Console.error(`shem: ${from} answered ${response.status} with a body that is not JSON (is it a Shem application?): ${text.slice(0, 200)}`)
    return yield* new Done({ code: 3 })
  }
  const code = exitOf(response.status)
  if (code === 0) {
    yield* Console.log((yield* onTerminal) ? JSON.stringify(JSON.parse(text), null, 2) : text.trim())
    return
  }
  // (a 404's `unavailable`, for `Http.provider` to rebuild its error, is no news on a command line: the error says it)
  const body = JSON.parse(text) as unknown
  const shown = response.status === 404 && body !== null && typeof body === "object" && "unavailable" in body && "error" in body
    ? JSON.stringify({ error: (body as { error: unknown }).error }) : oneLine(text)
  yield* Console.error(shown)
  const more = response.status === 404 ? hint() : undefined
  if (more !== undefined) yield* Console.error(`shem: ${more}`)
  return yield* new Done({ code })
})
/** What an application has, said when a 404 names something it has not. */
const hintOf = (where: Where, target: Target | { readonly _tag: "Actor"; readonly actor: string }) => (): string | undefined => {
  if (Option.isNone(where.app)) return undefined
  const a = where.app.value
  const names = [...actorsOf(a).map((d) => d.name as string), ...functionsOf(a).map((f) => `fn/${f.name}`)]
  const meant = (name: string, among: ReadonlyArray<string>) => { const m = closest(name, among); return m === undefined ? "" : `; did you mean ${m}?` }
  const everything = (name: string) => `this application has: ${names.join(", ") || "nothing"}${meant(name, names)}`
  if (target._tag === "Function") return functionsOf(a).some((f) => f.name === target.name) ? undefined : everything(`fn/${target.name}`)
  const d = actorsOf(a).find((x) => x.name === target.actor)
  if (d === undefined) return everything(target.actor)
  if (target._tag === "Method" && !Object.hasOwn(d.methods, target.method)) return `${d.name} has: ${Object.keys(d.methods).join(", ")}${meant(target.method, Object.keys(d.methods))}`
  return undefined
}
/** A call's definition, when the module has it. */
const definitionOf = (where: Where, t: Target): Definition<Signature> | undefined => {
  if (Option.isNone(where.app)) return undefined
  if (t._tag === "Function") return functionsOf(where.app.value).find((f) => f.name === t.name)
  const d = actorsOf(where.app.value).find((x) => x.name === t.actor)
  return d !== undefined && Object.hasOwn(d.methods, t.method) ? methodOf(d, t.method) : undefined
}
const receives = (m: Definition<Signature>) => m.schemas.receives.ast._tag !== "Never"
const streams = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never"

/** A call cut off (Ctrl-C, a signal, a lost connection): its idempotency key on stderr, so a retry with it gets one
 *  result (only then: no key on every call). */
const keyedRetry = <A, R>(key: string, e: Effect.Effect<A, Done, R>) => e.pipe(
  Effect.onInterrupt(() => Console.error(`shem: cut off; to retry it as the same call: --idempotency-key ${key}`)),
  Effect.tapError((d) => d.cutOff === true ? Console.error(`shem: to retry it as the same call: --idempotency-key ${key}`) : Effect.void))

// ---------------------------------------------------------------- the commands


const appFlag = Flag.String("app").pipe(Flag.withMetavar("module"),
  Flag.withDescription("the application module (default: $SHEM_APP, else \"shem\": {\"app\": ...} in the nearest package.json)"),
  Flag.withFallbackConfig(Config.String("SHEM_APP")), Flag.optional)
const urlFlag = Flag.String("url").pipe(Flag.withMetavar("base"), Flag.withDescription("call a deployment (default: $SHEM_URL)"),
  Flag.withFallbackConfig(Config.String("SHEM_URL")), Flag.optional)
const headerFlag = Flag.String("header").pipe(Flag.withAlias("H"), Flag.withMetavar("'Name: value'"),
  Flag.withDescription("send a header with --url (repeatable)"), Flag.atLeast(0))
/** The root's flags, which every command shares (before or after its name): a command reads them as `yield* root`
 *  (its service is the root's by name, `shem`, so `shem` below, the root with its commands, provides it). */
const root = Command.make("shem").pipe(Command.withSharedFlags({ app: appFlag, url: urlFlag, header: headerFlag }))
const keyFlag = Flag.String("idempotency-key").pipe(Flag.withMetavar("key"),
  Flag.withDescription("the call's idempotency key (default: a fresh one), given to its implementation; Shem does not deduplicate calls by it"), Flag.optional)
const atFlag = Flag.String("at").pipe(Flag.withMetavar("time"), Flag.withDescription("trigger at an RFC 3339 time (2026-12-24T09:00:00Z)"),
  Flag.filterMap((t) => Option.fromNullishOr(Http.parseRfc3339(t)), () => "is not an RFC 3339 date-time (2026-12-24T09:00:00Z)"), Flag.optional)
const jsonFlag = Flag.Boolean("json").pipe(Flag.withDescription("list as JSON, with JSON Schemas"), Flag.withoutNegation, Flag.withDefault(false))

const targetArg = Argument.String("target").pipe(Argument.withDescription("an actor's name, then its key and method; or fn/<name>, a function"))
const restArg = Argument.String("key method argument").pipe(Argument.withDescription(
  "for an actor: its key ('{\"start\":0}', '\"alice\"', null, arg:..., create:...), its method, and the argument; for a function: the argument"), Argument.variadic())
const argumentArg = (what: string) => Argument.String("argument").pipe(Argument.withDescription(
  `${what}: JSON ('{"by":2}'), @file, @- (stdin), or pairs (text=hi by:=2); leave it out for none`), Argument.variadic())

/** A call or trigger: its target, argument and headers, sent, and its answer written. */
const sendCall = (verb: "call" | "trigger", target: string, rest: ReadonlyArray<string>, key: Option.Option<string>, at: Option.Option<Date>) => Effect.gen(function* () {
  const shared = yield* root
  const { target: t, words } = yield* targetOf(verb, target, rest)
  const source = sourceOf(words)
  if (typeof source === "string") return yield* mistake(source)
  const { key: k, where } = yield* callKey(yield* whereOf(shared), key)
  const m = definitionOf(where, t)
  if (m !== undefined && receives(m))
    return yield* mistake(`${shownTarget(t)} receives elements while it runs: receiving methods cannot be called from the command line yet (call it over HTTP, its body NDJSON)`)
  if (verb === "trigger" && m !== undefined && streams(m))
    return yield* mistake(`${shownTarget(t)} streams, so it cannot be triggered (its elements need a caller): call it instead`)
  const body = yield* textOf(source, "the argument")
  const headers: Record<string, string> = { "content-type": "application/json", "idempotency-key": k,
    ...(verb === "trigger" ? { prefer: "respond-async" } : {}), ...(Option.isSome(at) ? { "trigger-at": at.value.toISOString() } : {}) }
  return yield* keyedRetry(k, exchange(where, pathOf(t), { body, headers, ...(verb === "trigger" ? { keeps: "a call triggered" } : {}) },
    (r) => answer(where, r, hintOf(where, t), verb === "trigger" ? t : undefined)))
})

const call = Command.make("call", { target: targetArg, rest: restArg, key: keyFlag },
  ({ target, rest, key }) => sendCall("call", target, rest, key, Option.none())).pipe(
  Command.withDescription("call an actor's method or a function; print the result"))
const trigger = Command.make("trigger", { target: targetArg, rest: restArg, key: keyFlag, at: atFlag },
  ({ target, rest, key, at }) => sendCall("trigger", target, rest, key, at)).pipe(
  Command.withDescription("send a call without waiting for its end (Prefer: respond-async; --at for a time); print null"))
const submit = Command.make("submit", {
  target: Argument.String("actor").pipe(Argument.withDescription("the actor's name, then its key and method (a function has no receipts)")),
  rest: Argument.String("key method argument").pipe(Argument.withDescription(`its key (${KEY_FORMS}), its method, and the argument`), Argument.variadic()),
  idempotencyKey: keyFlag
}, ({ target, rest, idempotencyKey }) => Effect.gen(function* () {
  const shared = yield* root
  if (target.startsWith("fn/")) return yield* mistake(`${target}: functions cannot be submitted (receipts are for actors' methods): call it, or trigger it`)
  const { target: t, words } = yield* targetOf("submit", target, rest)
  const source = sourceOf(words)
  if (typeof source === "string") return yield* mistake(source)
  const { key: k, where } = yield* callKey(yield* whereOf(shared), idempotencyKey)
  const m = definitionOf(where, t)
  if (m !== undefined && receives(m))
    return yield* mistake(`${shownTarget(t)} receives elements while it runs: receiving methods cannot be called from the command line yet (call it over HTTP, its body NDJSON)`)
  const body = yield* textOf(source, "the argument")
  return yield* keyedRetry(k, exchange(where, `${pathOf(t)}/receipts`, { body, headers: { "content-type": "application/json", "idempotency-key": k }, keeps: "the call submitted" },
    (r) => answer(where, r, hintOf(where, t))))
})).pipe(Command.withDescription("call an actor's method; print a receipt without waiting (for attach)"))
const attach = Command.make("attach", {
  receipt: Argument.String("receipt").pipe(Argument.withDescription("a receipt as submit prints it: JSON, @file or @- (stdin)"))
}, ({ receipt }) => Effect.gen(function* () {
  const shared = yield* root
  const source = sourceOf([receipt])
  if (typeof source === "string" || source._tag === "Pairs" || source._tag === "None") return yield* mistake(`a receipt is JSON, @file or @-: ${JSON.stringify(receipt)}`)
  const text = (yield* textOf(source, "the receipt"))!
  const r = JSON.parse(text) as { actor?: { actor?: unknown; key?: unknown }; method?: unknown; handle?: unknown }
  if (r === null || typeof r !== "object" || typeof r.actor?.actor !== "string" || typeof r.actor.key !== "string" || typeof r.method !== "string" || typeof r.handle !== "string")
    return yield* mistake(`not a receipt ({"actor":{"actor":...,"key":...},"method":...,"handle":...}): ${text.slice(0, 200)}`)
  const t: Target = { _tag: "Method", actor: r.actor.actor, key: r.actor.key, method: r.method }
  const where = yield* whereOf(shared)
  return yield* exchange(where, `${pathOf(t)}/receipts/${encodeURIComponent(r.handle)}`, { headers: { "content-type": "application/json" } },
    (res) => answer(where, res, hintOf(where, t)))
})).pipe(Command.withDescription("wait for a submitted call; print the result"))
const create = Command.make("create", {
  actor: Argument.String("actor").pipe(Argument.withDescription("the actor's name")),
  argument: argumentArg("the constructor's argument")
}, ({ actor, argument }) => Effect.gen(function* () {
  const shared = yield* root
  const source = sourceOf(argument)
  if (typeof source === "string") return yield* mistake(source)
  const where = yield* whereOf(shared)
  const body = yield* textOf(source, "the argument")
  return yield* exchange(where, `/${encodeURIComponent(actor)}`, { body, headers: { "content-type": "application/json" }, keeps: "the actor created" },
    (r) => answer(where, r, hintOf(where, { _tag: "Actor", actor })))
})).pipe(Command.withDescription("create an actor with a fresh key; print {\"key\":\"create:...\"}"))
const list = Command.make("list", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor, to list its methods; or fn/<name>, a function's signature"), Argument.optional),
  json: jsonFlag
}, ({ actor, json }) => Effect.gen(function* () {
  const shared = yield* root
  const where = yield* whereOf(shared, true)
  const a = (where.app as Option.Some<App>).value
  if (Option.isSome(actor) && actor.value.startsWith("fn/")) {
    const f = functionsOf(a).find((x) => x.name === actor.value.slice(3))
    if (f === undefined) {
      yield* Console.error(JSON.stringify({ error: `no function ${JSON.stringify(actor.value.slice(3))}` }))
      yield* Console.error(`shem: ${hintOf(where, { _tag: "Function", name: actor.value.slice(3) })()}`)
      return yield* new Done({ code: 2 })
    }
    if (json) return yield* printJson({ name: f.name, ...describeSignature(f) })
    return yield* Console.log(`fn/${f.name}${signatureText(f)}`)
  }
  if (Option.isSome(actor)) {
    const d = actorsOf(a).find((x) => x.name === actor.value)
    if (d === undefined) {
      yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(actor.value)}` }))
      yield* Console.error(`shem: ${hintOf(where, { _tag: "Actor", actor: actor.value })()}`)
      return yield* new Done({ code: 2 })
    }
    if (json) return yield* printJson(describeActor(d))
    for (const name of Object.keys(d.methods)) yield* Console.log(`${name}${signatureText(methodOf(d, name))}`)
    return
  }
  if (json) return yield* printJson({ actors: actorsOf(a).map(describeActor), functions: functionsOf(a).map((f) => ({ name: f.name, ...describeSignature(f) })) })
  for (const d of actorsOf(a)) yield* Console.log(`${d.name as string} ${takesNothingOf(d.constructorSchema) ? "null" : typeText(d.constructorSchema)}`)
  for (const f of functionsOf(a)) yield* Console.log(`fn/${f.name}${signatureText(f)}`)
})).pipe(Command.withDescription("list the actors (each with its key's type) and the functions; an actor's methods; a function's signature"))

const printJson = (value: unknown) => Effect.flatMap(onTerminal, (tty) => Console.log(JSON.stringify(value, null, tty ? 2 : undefined)))

/** The root: its shared flags, a description holding the forms, and the commands. */
const shem = root.pipe(
  Command.withDescription([
    "Calls a Shem application's actors and functions over its HTTP surface: in process, or a deployment (--url).",
    "",
    "target:    <actor> <key> <method>, or fn/<name>",
    "key:       JSON, the constructor's argument ('{\"start\":0}', '\"alice\"'); null, a singleton; arg:... create:...",
    "argument:  one JSON word, @file, @- (stdin), or pairs: text=hi by:=2 (= a string, := JSON)",
    "output:    the answer on stdout, a stream as {\"element\":...}, then {\"result\":...}; errors on stderr",
    "exit:      0 done, 1 the call failed, 2 a usage mistake, 3 no application answered, 4 not authorized"
  ].join("\n")),
  Command.withExamples([
    { command: "shem call counter '{\"start\":0}' add by:=2", description: "an actor's method, its argument {\"by\":2}" },
    { command: "shem call fn/greet name=Ada", description: "a function" },
    { command: "shem submit counter '{\"start\":0}' next | shem attach @-", description: "submit, then wait for the result" },
    { command: "shem list counter --json", description: "an actor's methods, with JSON Schemas" }
  ]),
  Command.withSubcommands([call, trigger, submit, attach, create, list]))

// ---------------------------------------------------------------- listing

const SchemaDoc = (s: Schema.Top): { readonly schema: Record<string, unknown>; readonly definitions?: Record<string, unknown> } | undefined => {
  try { return SchemaValue.toJsonSchemaDocument(SchemaValue.toCodecJson(jsonSide(s) as never) as never) as never } catch { return undefined }
}
/** A Schema's JSON Schema (its JSON side, as it is sent), its definitions under `$defs`. */
const jsonSchemaOf = (s: Schema.Top): unknown => {
  const doc = SchemaDoc(s)
  if (doc === undefined) return {}
  const defs = doc.definitions ?? {}
  return Object.keys(defs).length === 0 ? doc.schema : { ...doc.schema, $defs: defs }
}
type J = Record<string, unknown>
/** A JSON Schema written briefly, TypeScript-like: `{ by: number, tag?: string }`, `string[]`, `"a" | "b"`. */
const jsonText = (j: unknown, defs: Record<string, unknown>, depth = 0): string => {
  if (j === true || j === undefined) return "unknown"
  if (j === false) return "never"
  const r = j as J
  if (depth > 6) return "..."
  if (typeof r.$ref === "string") { const name = r.$ref.split("/").pop()!; return depth > 2 || defs[name] === undefined ? name : jsonText(defs[name], defs, depth + 1) }
  if ("const" in r) return JSON.stringify(r.const)
  if (Array.isArray(r.enum)) return r.enum.map((e) => JSON.stringify(e)).join(" | ")
  const alts = (r.anyOf ?? r.oneOf) as ReadonlyArray<J> | undefined
  if (Array.isArray(alts)) {
    // (a number's JSON: the number, or its non-finite spellings, named as a number)
    const nonFinite = (a: J) => Array.isArray(a.enum) && a.enum.every((e) => e === "Infinity" || e === "-Infinity" || e === "NaN")
    const kept = alts.some((a) => a.type === "number") ? alts.filter((a) => !nonFinite(a)) : alts
    return [...new Set(kept.map((a) => { const t = jsonText(a, defs, depth + 1); return t.includes(" => ") ? `(${t})` : t }))].join(" | ")
  }
  const type = r.type
  if (Array.isArray(type)) return type.map((t) => jsonText({ ...r, type: t }, defs, depth + 1)).join(" | ")
  switch (type) {
    case "string": case "number": case "boolean": case "null": return type
    case "integer": return "integer"
    case "array": {
      if (Array.isArray(r.prefixItems)) return `[${(r.prefixItems as ReadonlyArray<unknown>).map((x) => jsonText(x, defs, depth + 1)).join(", ")}${r.items !== undefined && r.items !== false ? `, ...${jsonText(r.items, defs, depth + 1)}[]` : ""}]`
      const item = jsonText(r.items, defs, depth + 1)
      return item.includes(" | ") ? `(${item})[]` : `${item}[]`
    }
    case "object": {
      const props = (r.properties ?? {}) as Record<string, unknown>
      const required = new Set((r.required ?? []) as ReadonlyArray<string>)
      const fields = Object.entries(props).map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}${required.has(k) ? "" : "?"}: ${jsonText(v, defs, depth + 1)}`)
      const extra = r.additionalProperties
      if (typeof extra === "object" && extra !== null) fields.push(`[key: string]: ${jsonText(extra, defs, depth + 1)}`)
      return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`
    }
    default: return "unknown"
  }
}
const typeText = (s: Schema.Top): string => {
  const doc = SchemaDoc(s)
  return doc === undefined ? "unknown" : jsonText(doc.schema, (doc.definitions ?? {}) as Record<string, unknown>)
}
const NEVER = (s: Schema.Top) => s.ast._tag === "Never"
/** A function's or method's signature, briefly: ` argument -> result`, then `, emits T`, `, receives T`, `, error T`. */
const signatureText = (m: Definition<Signature>): string => {
  const s = m.schemas
  const parts = [`${takesNothingOf(s.argument) ? "" : ` ${typeText(s.argument)}`} -> ${takesNothingOf(s.result) ? "void" : typeText(s.result)}`]
  if (!NEVER(s.emits)) parts.push(`emits ${typeText(s.emits)}`)
  if (!NEVER(s.receives)) parts.push(`receives ${typeText(s.receives)}`)
  if (!NEVER(s.error)) parts.push(`error ${typeText(s.error)}`)
  return parts.join(", ")
}
const describeSignature = (m: Definition<Signature>) => {
  const s = m.schemas
  return {
    ...(takesNothingOf(s.argument) ? {} : { argument: jsonSchemaOf(s.argument) }),
    result: takesNothingOf(s.result) ? { type: "null" } : jsonSchemaOf(s.result),
    ...(NEVER(s.emits) ? {} : { emits: jsonSchemaOf(s.emits) }),
    ...(NEVER(s.receives) ? {} : { receives: jsonSchemaOf(s.receives) }),
    ...(NEVER(s.error) ? {} : { error: jsonSchemaOf(s.error) })
  }
}
const describeActor = (d: ActorDefinitionBase<any, any, any>) => ({
  name: d.name as string,
  key: takesNothingOf(d.constructorSchema) ? { type: "null" } : jsonSchemaOf(d.constructorSchema),
  methods: Object.keys(d.methods).map((name) => ({ name, ...describeSignature(methodOf(d, name)) }))
})

// ---------------------------------------------------------------- running

/** Shem's version, from its package.json (two folders above `dist/src/shem`). */
export const version: string = (createRequire(import.meta.url)("../../../package.json") as { version: string }).version

/** Effect's Node services that `Command.run` needs, from `@effect/platform-node-shared` (see the module's header). */
export const layer: Layer.Layer<Command.Environment> = NodeChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer, NodeStdio.layer, NodeTerminal.layer)))

/** effect/cli's output, but help that was not asked for (a mistake, `shem` alone) goes to stderr, as the mistake's
 *  errors do: stdout is only ever an answer, or help and version that were asked for. */
const presenter: CliOutput.Presenter = {
  present: (event) => event._tag === "Version" ? CliOutput.defaultPresenter.present(event) : Effect.gen(function* () {
    const formatter = yield* CliOutput.Formatter
    // (a blank line before EXAMPLES, which effect/cli's layout runs into the section above)
    const help = () => formatter.formatHelpDoc(event.helpDoc).replace(/([^\n])\n(\S*EXAMPLES)/, "$1\n\n$2")
    if (event._tag === "Help") return yield* (event.reason === "Requested" ? Console.log(help()) : Console.error(help()))
    // a mistake: its first error, one line, and where the usage is (not the whole usage: it would bury the error)
    const e = event.errors[0]!
    const said = e._tag === "InvalidValue" && e.expected.startsWith("is ") ? `${e.kind === "flag" ? `--${e.option.replace(/^-+/, "")}` : e.option} ${JSON.stringify(e.value)} ${e.expected}` : e.message
    yield* Console.error(`shem: ${said.split("\n")[0]}`)
    yield* Console.error(`shem: see '${event.commandPath.join(" ")} --help'`)
  })
}
/** The built-in flags kept: help and version (no wizard, completions or log level, which the usage does not offer). */
const config = Layer.mergeAll(CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }), CliOutput.layerPresenter(presenter))

/**
 * The command line `args` (without `shem` itself), run; its exit code. Output goes through `Console` (stdout and
 * stderr), stdin and whether stdout is a terminal through `Stdio`, the environment (`$SHEM_APP`, `$SHEM_URL`)
 * through the `ConfigProvider`: each a service a test provides. `app` stands for the module (no module is loaded).
 *
 *     const code = yield* Cli.run(["call", "counter", "null", "next"], { app }).pipe(Effect.provide(Cli.layer))
 */
export const run = (args: ReadonlyArray<string>, options?: { readonly app?: App }): Effect.Effect<number, never, Command.Environment> =>
  // (`shem help [command]` is `shem [command] --help`)
  Command.runWith(shem, { version })(args[0] === "help" ? [...args.slice(1), "--help"] : args).pipe(
    Effect.as(0),
    // (a CliError, effect/cli's own: a usage mistake, its error already on stderr)
    Effect.catch((e) => Effect.succeed(e instanceof Done ? e.code : 2)),
    // (anything unforeseen, a defect, said on stderr, never stdout's: stdout is only ever an answer; an interruption, a
    // signal, stays one)
    Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) as never
      : Effect.as(Console.error(`shem: failed unexpectedly: ${prettyCause(cause)}`), 1)),
    Effect.provide(config),
    Effect.provideService(Application, options?.app === undefined ? Option.none() : Option.some(options.app)))

/** The `shem` command: `run` over the process's arguments, on Node. Its exit code is set, not exited with, so stdout
 *  drains first (a signal, Ctrl-C, exits at once: 130). */
export const main = (): void => NodeRuntime.runMain(
  Effect.flatMap(Effect.service(Stdio.Stdio), (s) => Effect.flatMap(s.args, run)).pipe(Effect.provide(layer)),
  { disableErrorReporting: false, teardown: (exit, onExit) => {
    if (Exit.isSuccess(exit)) { process.exitCode = exit.value as number; onExit(0); return }
    onExit(Exit.hasInterrupts(exit) ? 130 : 1)
  } })
