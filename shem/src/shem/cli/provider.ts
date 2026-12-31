/**
 * `--provider` (ticket 57): the provider a module that leaves its own out runs on in process, chosen by the flag,
 * else a target's `provider`, else `$SHEM_PROVIDER`, else the nearest package.json's `"shem": {"provider"}`, else the
 * command's default (memory; sqlite for `serve`). How the module's form is found (its Layer built without a provider:
 * one that reads the provider leaves it out), and the providers started: memory and sqlite here, cloudflare-local and
 * golem-local by their packages' launchers (`shem-cloudflare/local`, `shem-golem/local`), each a `LocalProvider`.
 */
import { Cause, Config, Context, Effect, Exit, Layer, Option, Path, Scope } from "effect"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { memory as memoryProvider, persistent, type Provider, ShemProvider, sqliteStore } from "../internal/launch.js"
import { closest, Done, firstLine, mistake, say, prettyCause } from "./errors.js"

/** The names `--provider` takes, as messages list them. */
export const PROVIDERS = ["memory", "sqlite", "sqlite:<file>", "cloudflare-local", "golem-local"] as const
export type ProviderName = "memory" | "sqlite" | "cloudflare-local" | "golem-local"
/** A provider chosen: its name, sqlite's store (absolute), and where the choice came from. */
export interface Choice {
  readonly name: ProviderName
  readonly file: string | undefined
  /** As a message names it: `--provider`, `target "dev"`, `$SHEM_PROVIDER`, `<file>'s "shem": {"provider"}`. */
  readonly from: string
  /** `flag` and `target` are asked for (refused for a module with its provider); `default` is a default someone set
   *  (ignored for it, with a note); `command` is the command's own default (said nothing of). */
  readonly kind: "flag" | "target" | "default" | "command"
  /** As the start line shows it: `memory`, `sqlite .shem/store.db`, `cloudflare-local`. */
  readonly shown: string
}
/** How the application runs here: the provider chosen, `--golem-server`, and the module's file and its home (the
 *  folder of the package.json naming it, else the working folder), where `.shem/` is kept. */
export interface Run {
  readonly choice: Choice
  readonly golemServer: Option.Option<string>
  readonly module: Option.Option<string>
  readonly home: string
}

/** One provider name read, from `from` (a relative sqlite file resolved against `base`). */
export const parseProvider = (value: string, from: string, base: string) => Effect.gen(function* () {
  if (value === "memory" || value === "cloudflare-local" || value === "golem-local") return { name: value, file: undefined } as const
  if (value === "sqlite") return { name: "sqlite", file: undefined } as const
  if (value.startsWith("sqlite:")) {
    const file = value.slice(7)
    if (file === "") return yield* mistake(`${from} sqlite: names no file: give sqlite:<file>, or sqlite for .shem/store.db`)
    return { name: "sqlite", file: (yield* Path.Path).resolve(base, file) } as const
  }
  if (value === "cluster" || value === "cluster-local")
    return yield* mistake(`${from} ${value}: Cluster is not offered in process (it runs as runner processes): start shem-cluster's runners and call one with --url`)
  const meant = closest(value, ["memory", "sqlite", "cloudflare-local", "golem-local"])
  return yield* mistake(`${from} ${JSON.stringify(value)} is no provider: ${PROVIDERS.join(", ")}${meant ? `; did you mean ${meant}?` : ""}`)
})

/** The nearest package.json's `"shem": {"provider"}`, read where `app.ts` reads its `"app"`. */
export interface PackageProvider { readonly file: string; readonly dir: string; readonly provider: string }

/**
 * The provider chosen: `flag`, else the target's (`target`), else `$SHEM_PROVIDER`, else package.json's, else
 * `fallback` (the command's). A sqlite file is resolved against the working folder (flag, environment), the target's
 * file's folder or the package.json's; `sqlite` alone is `.shem/store.db` in `home`.
 */
export const choiceOf = (flag: Option.Option<string>, target: { readonly name: string; readonly provider: string; readonly dir: string } | undefined,
  pkg: Option.Option<PackageProvider>, home: string, fallback: ProviderName, fallbackFrom = "the default") => Effect.gen(function* () {
  const path = yield* Path.Path
  const env = yield* Config.option(Config.String("SHEM_PROVIDER")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const given = Option.isSome(flag) ? { value: flag.value, from: "--provider", base: path.resolve("."), kind: "flag" as const }
    : target !== undefined ? { value: target.provider, from: `target "${target.name}"'s provider`, base: target.dir, kind: "target" as const }
    : Option.isSome(env) && env.value !== "" ? { value: env.value, from: "$SHEM_PROVIDER", base: path.resolve("."), kind: "default" as const }
    : Option.isSome(pkg) ? { value: pkg.value.provider, from: `${pkg.value.file}'s "shem": {"provider"}`, base: pkg.value.dir, kind: "default" as const }
    : { value: fallback, from: fallbackFrom, base: home, kind: "command" as const }
  const p = yield* parseProvider(given.value, given.from, given.base)
  const file = p.name === "sqlite" ? p.file ?? path.join(home, ".shem", "store.db") : undefined
  const shown = file === undefined ? p.name : `sqlite ${shownPath(file)}`
  return { name: p.name, file, from: given.from, kind: given.kind, shown } satisfies Choice
})
/** A path as a message shows it: relative to the working folder when inside it. */
export const shownPath = (file: string): string => {
  const r = relative(process.cwd(), file)
  return r !== "" && !r.startsWith("..") && !r.startsWith("/") ? r : file
}

// ---------------------------------------------------------------- one process per store (ticket 56)

/** The file beside a store that says `serve` holds it: `{"pid", "url"}` (`url` null while it starts). */
export const lockOf = (store: string) => `${store}.serve.json`
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (e) { return (e as { code?: string }).code === "EPERM" } }
/** Who serves a store, if a live `serve` does (a holder that is gone is none). */
export const servedBy = (store: string): { readonly pid: number; readonly url: string | null } | undefined => {
  let held: { pid?: unknown; url?: unknown; holder?: unknown }
  try { held = JSON.parse(readFileSync(lockOf(store), "utf8")) } catch { return undefined }
  if (typeof held?.pid !== "number") return undefined
  // (the process that holds it: a front's version, or the serve named)
  const holder = typeof held.holder === "number" ? held.holder : held.pid
  if (holder === process.pid || held.pid === process.pid || !alive(holder)) return undefined
  return { pid: held.pid, url: typeof held.url === "string" ? held.url : null }
}
/** The environment variable a front (`serve` of a module, `dev`) sets for the versions it starts: its URL and pid, in
 *  whose name a version holds the store, and its module's home (the versions are given the module's absolute path,
 *  so `.shem/` stays beside the package.json that named it). */
export const FRONT = "SHEM_SERVE_FRONT"
export const frontValue = (url: string, home: Option.Option<string>) => JSON.stringify({ url, pid: process.pid, home: Option.getOrNull(home) })
export const frontOf = (): { readonly url: string; readonly pid: number; readonly home: string | null } | undefined => {
  if (process.send === undefined) return undefined
  try {
    const f = JSON.parse(process.env[FRONT] ?? "") as { url?: unknown; pid?: unknown; home?: unknown }
    return typeof f.url === "string" && typeof f.pid === "number" ? { url: f.url, pid: f.pid, home: typeof f.home === "string" ? f.home : null } : undefined
  } catch { return undefined }
}
const servedLine = (store: string, by: { readonly pid: number; readonly url: string | null }, then: string) => by.url === null
  ? `${shownPath(store)} is being opened by shem serve (pid ${by.pid}); once it listens, ${then}`
  : `${shownPath(store)} is served at ${by.url} (pid ${by.pid}); ${then.replace("<url>", by.url)}`
/**
 * The module's form, found as `open` finds it, and its Layer built for checks (`shem doctor`) without the provider
 * chosen started: a module with its provider on its own (built, so its store opens), one that leaves it out over
 * `ShemProvider.memory` (its implementations are the same on every provider). `includesProvider` is undefined when
 * the Layer fails before its form shows.
 */
export const formOf = (layer: Layer.Layer<never, unknown, never>) => Effect.gen(function* () {
  const form = yield* probeForm(layer)
  if (form._tag === "Own") return { includesProvider: true as boolean | undefined, built: Exit.succeed(form.context) as Exit.Exit<Context.Context<never>, unknown> }
  if (form._tag === "Failed") return { includesProvider: undefined as boolean | undefined, built: Exit.failCause(form.cause) as Exit.Exit<Context.Context<never>, unknown> }
  const built = yield* Effect.exit(Layer.build(layer.pipe(Layer.provideMerge(memoryProvider)) as Layer.Layer<never, unknown, never>))
  return { includesProvider: false as boolean | undefined, built: built as Exit.Exit<Context.Context<never>, unknown> }
})
/** An in-process command over a store a `serve` holds is refused (exit 2), naming the URL to use instead. */
export const refuseServed = (store: string) => Effect.suspend(() => {
  const by = servedBy(store)
  return by === undefined ? Effect.void : mistake(servedLine(store, by, "add --url <url>"))
})
/** `serve` holds its store while it runs: a second `serve` over it fails (exit 3), naming the first; a holder that is
 *  gone (killed) is taken over. `listening` records the URL once it is known. A version a front started holds it in
 *  the front's name (its URL and pid, which a command over the store is told; the version, `holder`, the live one).
 *  Released when the scope closes. */
export const holdStore = (store: string) => Effect.acquireRelease(Effect.suspend(() => {
  const by = servedBy(store)
  if (by !== undefined) return Effect.andThen(say("not-started", `${servedLine(store, by, "stop that server first, or reach it with --url <url>")}`), Effect.fail(new Done({ code: 3 })))
  const front = frontOf()
  const write = (url: string | null) => writeFileSync(lockOf(store),
    `${JSON.stringify(front === undefined ? { pid: process.pid, url } : { pid: front.pid, url: front.url, holder: process.pid })}\n`)
  return Effect.sync(() => {
    mkdirSync(dirname(store), { recursive: true })
    write(null)
    return { listening: (url: string) => { if (front === undefined) write(url) } }
  })
}), () => Effect.sync(() => {
  try {
    const held = JSON.parse(readFileSync(lockOf(store), "utf8")) as { pid?: unknown; holder?: unknown }
    if ((typeof held.holder === "number" ? held.holder : held.pid) === process.pid) rmSync(lockOf(store), { force: true })
  } catch { /* gone */ }
}))

// ---------------------------------------------------------------- the providers in their packages

/** What a provider package's launcher (`shem-cloudflare/local`, `shem-golem/local`) is given. */
export interface LocalOptions {
  /** The application module's absolute path (the launcher bundles or builds it). */
  readonly module: string
  /** The folder whose `.shem/` keeps what the provider keeps (cloudflare-local's Durable Object storage). */
  readonly home: string
  /** golem-local: a running local Golem server to reuse. */
  readonly golemServer?: string
  /** The actor implementations the module's Layer hosts (golem-local derives its agents' permission cards from them). */
  readonly actors?: ReadonlyArray<unknown>
  /** Who may use the inspection routes (decision 496, ticket 413): `serve`'s mode (`open` bound to loopback, `module`
   *  the module's verifier beyond it, `off` with `--no-inspect`), else `open` (a command in process). */
  readonly inspection?: "open" | "module" | "off"
  /** A `shem: note:` line on stderr. */
  readonly note: (line: string) => void
}
/** A provider running the application elsewhere (Miniflare, a Golem server): its HTTP surface, and its stop. */
export interface LocalRun {
  readonly handle: (request: Request) => Promise<Response>
  readonly stop: () => Promise<void>
  /** What it keeps, as `serve`'s ports file has it (a folder, a server's URL), or null. */
  readonly store?: string | null
  /** One actor's object evicted (`shem restart <actor> <key>` on cloudflare-local), named `<actor>/<key>`. `cut`
   *  (decision 708, the same on every provider): whether a turn was under way and the restart cut it, decided from what
   *  happened, never from a read before it. */
  readonly evict?: (name: string) => Promise<{ readonly cut: boolean }>
  /** One actor's agent restarted (`shem restart <actor> <key>` on golem-local): `agent` its Golem agent id, interrupted
   *  and resumed (or, with `crash`, a simulated crash). `cut` as for `evict`: Golem's oplog records an interruption
   *  after the command; `null` with `crash`, which Golem does not record (G70). */
  readonly restartActor?: (o: { readonly agent: string; readonly crash: boolean }) => Promise<{ readonly cut: boolean | null; readonly status?: string | undefined }>
}
/** A provider package's launcher: its module's default export, or its `launcher`. A start that fails throws an Error
 *  whose message says why (exit 3). `check` (for `shem doctor`) finds what `start` needs without starting anything:
 *  what it found, or an Error saying why a start would fail. */
export interface LocalProvider {
  readonly start: (options: LocalOptions) => Promise<LocalRun>
  readonly check?: (options: LocalOptions) => Promise<string>
}
const PACKAGES = { "cloudflare-local": "shem-cloudflare", "golem-local": "shem-golem" } as const
/** How a launcher is found: its package resolved from the module's folder (else the working folder), as Node resolves
 *  the module's own imports. A test provides its own. */
export const Launchers = Context.Reference<(name: "cloudflare-local" | "golem-local", from: string) => Promise<LocalProvider>>("shem/cli/Launchers", {
  defaultValue: () => async (name, from) => {
    const pkg = PACKAGES[name]
    let resolved: string
    try { resolved = createRequire(join(from, "shem-cli.js")).resolve(`${pkg}/local`) }
    catch { throw new Error(`the ${pkg} package is not installed beside the application (npm install ${pkg})`) }
    const m = await import(pathToFileURL(resolved).href) as { default?: LocalProvider; launcher?: LocalProvider }
    const launcher = m.launcher ?? m.default
    if (launcher === undefined || typeof launcher.start !== "function") throw new Error(`${resolved} exports no launcher`)
    return launcher
  }
})

// ---------------------------------------------------------------- starting

/** The actor implementations a provider-less module's Layer hosts, collected by a provider that keeps them and does
 *  nothing else (the permission cards are derived from them); none where the Layer needs anything more to build. */
export const actorsOf = (layer: Layer.Layer<never, unknown, ShemProvider>) => Effect.sync(() => {
  const actors: Array<unknown> = []
  const none = () => Effect.die(new Error("not while the cards are derived"))
  const collector = { platform: "golem", host: (impl: unknown) => Effect.sync(() => { actors.push(impl) }), register: () => Effect.void, resolve: () => Effect.void,
    implemented: () => {}, start: none, client: () => { throw new Error("not while the cards are derived") }, call: none, registry: none(), submit: none, attach: none, trigger: none } as unknown as Provider
  try { Effect.runSync(Effect.scoped(Layer.build(layer.pipe(Layer.provide(Layer.succeed(ShemProvider, collector)))))) } catch { /* (its actors so far) */ }
  return actors
})

/** The provider a module that leaves its own out was given (a stand-in while its form is found): any use of it marks
 *  the module as one that reads the provider. */
class LeftOut extends Error { constructor() { super("the module's Layer reads the provider") } }
const standIn = new Proxy({}, { get: (_, key) => { if (key === "then" || typeof key === "symbol") return undefined; throw new LeftOut() } })
const leftOut = (cause: Cause.Cause<unknown>) => cause.reasons.some((r) => r._tag === "Die" && r.defect instanceof LeftOut)
/**
 * The module's form, its Layer built in a scope of its own (forked from the caller's): `Own` when the Layer provides a
 * ShemProvider of its own (its build kept, the application running on it); `Out` when it leaves the provider out;
 * `Failed` when it fails before its form shows. Built first with a stand-in provider: a Layer that builds without
 * reading it, its own in its output, includes its provider; one that reads it may still include its own (an
 * implementation merged beside the provider, reading one optionally), so it is built once more with none: its own in
 * that output, it includes it; otherwise it leaves it out.
 */
const probeForm = (layer: Layer.Layer<never, unknown, never>) => Effect.gen(function* () {
  const scope = yield* Effect.scope
  const own = (exit: Exit.Exit<Context.Context<never>, unknown>) =>
    Exit.isSuccess(exit) && Context.getOrUndefined(exit.value as Context.Context<ShemProvider>, ShemProvider) !== undefined
  const probe = yield* Scope.fork(scope)
  const tried = yield* Effect.exit(Layer.buildWithScope(layer, probe).pipe(Effect.provideService(ShemProvider, standIn as never)))
  if (own(tried)) return { _tag: "Own" as const, context: (tried as Exit.Success<Context.Context<never>>).value, probe }
  yield* Scope.close(probe, Exit.void)
  if (Exit.isFailure(tried) && !leftOut(tried.cause)) return { _tag: "Failed" as const, cause: tried.cause }
  if (Exit.isSuccess(tried)) return { _tag: "Out" as const }
  const again = yield* Scope.fork(scope)
  const bare = yield* Effect.exit(Layer.buildWithScope(layer, again))
  if (own(bare)) return { _tag: "Own" as const, context: (bare as Exit.Success<Context.Context<never>>).value, probe: again }
  yield* Scope.close(again, Exit.void)
  return { _tag: "Out" as const }
})

/** Whether the module's Layer includes its provider (true), leaves it out (false), or fails before its form shows
 *  (undefined), found as `open` finds it and nothing kept: `deploy` (ticket 75), whose platform supplies the provider. */
export const includesProviderOf = (layer: Layer.Layer<never, unknown, never>) =>
  Effect.scoped(Effect.map(probeForm(layer), (f) => f._tag === "Own" ? true : f._tag === "Out" ? false : undefined))

/** How the application started: its context (the provider and implementations), or a launcher's run; and the
 *  provider's name as the start line and the ports file show it, with its store. */
export type Opened =
  | { readonly _tag: "Here"; readonly context: Context.Context<never>; readonly includesProvider: boolean; readonly provider: string; readonly store: string | null }
  | { readonly _tag: "There"; readonly run: LocalRun; readonly provider: string; readonly store: string | null }

/** An application already started for the command (`shem check`, which starts each provider itself, then runs the
 *  command over it): `open` answers it instead of starting one. None by default. */
export const Preopened = Context.Reference<Opened | undefined>("shem/cli/Preopened", { defaultValue: () => undefined })

const didNotStart = (cause: Cause.Cause<unknown>) =>
  Effect.andThen(say("not-started", `the application did not start: ${prettyCause(cause)}`), Effect.fail(new Done({ code: 3 })))
/**
 * The application's Layer started on the provider `run` chose, in the scope. Its form is found first: built with a
 * stand-in provider, a Layer that reads it leaves its provider out, and one that builds without it includes its own
 * (whose start is kept, the application running on it). A module with its provider and a provider asked for (`flag`,
 * `target`) is refused (exit 2, `refusal` the line); a default someone set is ignored with a note. `store` says
 * `hold`: how the caller (`serve`) holds a sqlite store before it is opened; otherwise one a `serve` holds is refused.
 */
export const open = (layer: Layer.Layer<never, unknown, never>, run: Run, options: { readonly refusal?: string; readonly hold?: (store: string) => Effect.Effect<void, Done, Scope.Scope>; readonly inspectionMode?: LocalOptions["inspection"] } = {}) =>
  Effect.gen(function* () {
    const given = yield* Preopened
    if (given !== undefined) return given
    const form = yield* probeForm(layer)
    const choice = run.choice
    if (form._tag === "Own") {
      if (choice.kind === "flag" || choice.kind === "target") {
        yield* Scope.close(form.probe, Exit.void)
        return yield* mistake(options.refusal ?? "this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), to choose one")
      }
      if (choice.kind === "default") yield* say("note", `note: this module's Layer includes its provider, so ${choice.from} (${choice.shown}) is ignored`)
      return { _tag: "Here", context: form.context, includesProvider: true, provider: "", store: null } satisfies Opened as Opened
    }
    if (form._tag === "Failed") return yield* didNotStart(form.cause)
    // (leaves its provider out: started on the one chosen)
    if (choice.name === "cloudflare-local" || choice.name === "golem-local") {
      if (Option.isNone(run.module)) return yield* mistake(`${choice.name} runs the application's module, and none was loaded (give --app <module>)`)
      const module = run.module.value
      const find = yield* Launchers
      const notes: Array<string> = []
      // (golem-local's agents' permission cards come from the module's actors, collected without starting anything)
      const actors = choice.name === "golem-local" ? yield* actorsOf(layer as never) : []
      const started = yield* Effect.tryPromise({
        try: async () => (await find(choice.name as "cloudflare-local" | "golem-local", dirname(module))).start({
          module, home: run.home, note: (line) => { notes.push(line) }, actors, inspection: options.inspectionMode ?? "open",
          ...(Option.isSome(run.golemServer) ? { golemServer: run.golemServer.value } : {})
        }),
        catch: (e) => e
      }).pipe(Effect.catch((e) => Effect.andThen(Effect.forEach(notes, (n) => say("note", `note: ${n}`)),
        // (a launcher's refusal that is a usage mistake, its `exitCode` 2: said as it is, exit 2)
        (e as { exitCode?: unknown })?.exitCode === 2 ? Effect.andThen(say("mistake", `${firstLine(e)}`), Effect.fail(new Done({ code: 2 })))
          : Effect.andThen(say("not-started", `${choice.name} did not start: ${firstLine(e)}`), Effect.fail(new Done({ code: 3 }))))))
      yield* Effect.addFinalizer(() => Effect.promise(() => started.stop().catch(() => undefined)))
      yield* Effect.forEach(notes, (n) => say("note", `note: ${n}`))
      return { _tag: "There", run: started, provider: choice.name, store: started.store ?? null } satisfies Opened as Opened
    }
    let provider: Layer.Layer<ShemProvider> = memoryProvider
    if (choice.name === "sqlite") {
      const file = choice.file!
      yield* (options.hold === undefined ? refuseServed(file) : options.hold(file))
      const made = yield* Effect.exit(Effect.try(() => { if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true }) }))
      if (Exit.isFailure(made)) return yield* didNotStart(made.cause)
      provider = persistent.pipe(Layer.provide(sqliteStore(file)))
    }
    const context = yield* Layer.build(layer.pipe(Layer.provideMerge(provider)) as Layer.Layer<never, unknown, never>).pipe(Effect.catchCause(didNotStart))
    return { _tag: "Here", context, includesProvider: false, provider: choice.name, store: choice.file ?? null } satisfies Opened as Opened
  })
