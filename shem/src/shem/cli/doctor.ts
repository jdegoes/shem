/**
 * `shem doctor`: the setup the next `shem` command would use, found the same way (`--app`, `--url`, `-H`, `--target`,
 * `--provider`, `$SHEM_APP`, `$SHEM_URL`, `$SHEM_PROVIDER`, package.json), checked one part at a time, each `ok`, `warn`, `fail` or `skip` with what it
 * found and, for a warning or failure, one way to fix it. It changes nothing: in process it builds the Layer and closes
 * it (a module without its provider over `ShemProvider.memory`, the provider chosen checked, not started); over `--url` it sends a `GET /` (every Shem router answers it 405) and, for each definition the module lists, a
 * create or call whose body is not JSON (400 where it is served, 404 where not; each router refuses such a body before
 * it creates or calls anything). stdout is the report (`--json`: one document), exit 1 if a check failed; stderr only
 * says a mistake in doctor's own command line (exit 2).
 */
import { Config, Console, Context, Effect, FileSystem, Layer, Option, Path } from "effect"
import { Command, Flag } from "effect/cli"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import type { ActorDefinitionBase } from "../internal/actor.js"
import { actorKey, fnKey, ShemProvider, SYSTEM } from "../internal/launch.js"
import * as Http from "../Http.js"
import { actorsOf, type App, appKey, functionsOf, isApp } from "./app.js"
import { Application, Loader, modulePath, packageModule } from "./module.js"
import { formOf, Launchers, type Run, servedBy } from "./provider.js"
import { Done, firstLine, mistake, prettyCause, readError } from "./errors.js"
import { isJson } from "./args.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { expand, type NamedTarget, selectedTarget, warnLiterals } from "./targets.js"
import { headersOf, outgoing, runOf, urlProblem, type Where } from "./transport.js"
import { version } from "./version.js"

type Status = "ok" | "warn" | "fail" | "skip"
/** One check's result: its id, status, what it found, and (a warning or failure) one way to fix it. */
export interface Check { readonly id: string; readonly status: Status; readonly message: string; readonly fix?: string }
const check = (id: string, status: Status, message: string, fix?: string): Check => fix === undefined ? { id, status, message } : { id, status, message, fix }

const THREE_WAYS = "give --app <module>, set $SHEM_APP, or add \"shem\": {\"app\": \"./dist/app.js\"} to package.json"
/** How long a probe of `--url` waits for an answer. */
const PROBE_MS = 10_000

/** An effect of the other commands' (a lookup that says a mistake on stderr) run quietly: its value and what it said,
 *  or, for a mistake, what it said (each line without its `shem: `). */
const quietly = <A, R>(e: Effect.Effect<A, Done, R>) => Effect.gen(function* () {
  const said: Array<string> = []
  const write = (...args: ReadonlyArray<unknown>) => { said.push(args.map(String).join(" ").replace(/^shem: (warning: )?/, "")) }
  const console = { ...globalThis.console, log: write, info: write, error: write, warn: write } as unknown as Console.Console
  return yield* e.pipe(
    Effect.map((value) => ({ ok: true as const, value, said })),
    Effect.catch(() => Effect.succeed({ ok: false as const, said })),
    Effect.provideService(Console.Console, console))
})
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
const named = (d: { readonly kind?: string; readonly name: string }) => (d as { kind: string }).kind === "actor" ? d.name : `fn/${d.name}`

// ---------------------------------------------------------------- versions

/** The package `name` as Node finds it from `dir` (each folder's node_modules, walking up): its folder (real path) and
 *  package.json; none if no folder has it. */
const packageFrom = (dir: string, name: string) => Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  for (let d = dir; ; d = path.dirname(d)) {
    const file = path.join(d, "node_modules", name, "package.json")
    if (yield* Effect.orElseSucceed(fs.exists(file), () => false)) {
      const json = yield* fs.readFileString(file).pipe(Effect.map((t) => JSON.parse(t) as Record<string, unknown>), Effect.orElseSucceed(() => ({} as Record<string, unknown>)))
      const real = yield* Effect.orElseSucceed(fs.realPath(path.dirname(file)), () => path.dirname(file))
      return Option.some({ dir: real, version: typeof json.version === "string" ? json.version : "unknown", json })
    }
    if (path.dirname(d) === d) return Option.none<{ dir: string; version: string; json: Record<string, unknown> }>()
  }
})
/** Whether `v` is in the range `^X.Y.Z` (the only form checked; any other range passes). */
const inCaret = (range: string, v: string): boolean => {
  const r = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range), x = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
  if (r === null || x === null) return true
  const [a, b] = [r.slice(1).map(Number), x.slice(1).map(Number)]
  return b[0] === a[0] && (b[1]! > a[1]! || (b[1] === a[1] && b[2]! >= a[2]!))
}
/** The providers whose packages pin effect (Golem's 4.0.0): a pin other than the effect resolved is two copies. */
const PROVIDERS = ["shem-golem", "shem-cloudflare", "shem-cluster"] as const
const versionsCheck = (from: string) => Effect.gen(function* () {
  const path = yield* Path.Path
  const here = path.dirname(fileURLToPath(import.meta.url))
  const ours = yield* packageFrom(here, "effect")
  const theirs = yield* packageFrom(from, "effect")
  const peer = ((createRequire(import.meta.url)("../../../../package.json") as { peerDependencies?: Record<string, string> }).peerDependencies ?? {}).effect
  const problems: Array<string> = []
  const effect = Option.getOrUndefined(theirs) ?? Option.getOrUndefined(ours)
  if (Option.isSome(ours) && Option.isSome(theirs) && ours.value.dir !== theirs.value.dir)
    problems.push(`two copies of effect: the application resolves effect ${theirs.value.version} (${theirs.value.dir}), and shem runs on effect ${ours.value.version} (${ours.value.dir}), whose Context tags are not the other's`)
  if (effect !== undefined && peer !== undefined && !inCaret(peer, effect.version)) problems.push(`effect ${effect.version} is not in shem's peer range ${peer}`)
  const providers: Array<string> = []
  for (const name of PROVIDERS) {
    const p = yield* packageFrom(from, name)
    if (Option.isNone(p)) continue
    const pin = ((p.value.json.dependencies ?? {}) as Record<string, string>).effect
    providers.push(`${name}${pin === undefined ? "" : ` (pins effect ${pin})`}`)
    if (pin !== undefined && effect !== undefined && /^\d+\.\d+\.\d+$/.test(pin) && pin !== effect.version)
      problems.push(`${name} pins effect ${pin}, and the application resolves effect ${effect.version}`)
  }
  const found = [`effect ${effect?.version ?? "not found"}`, `shem ${version}`, ...providers].join(", ")
  return problems.length === 0 ? check("versions", "ok", found)
    : check("versions", "fail", problems.join("; "), "install one copy of effect, the version each provider pins (npm ls effect shows each copy; npm dedupe merges them)")
})

// ---------------------------------------------------------------- the module

/** Why a module did not load, and a fix: a `.ts` module's `.js` specifiers, syntax Node does not strip, or the error. */
const loadFailure = (shown: string, file: string, e: unknown) => Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const cause = (e as { cause?: unknown }).cause ?? e
  const code = (cause as { code?: string }).code
  const said = `cannot load ${shown}: ${firstLine(cause).replace(/ imported from \S+$/, "")}`
  const ts = /\.[mc]?ts$/.test(file)
  const missing = /Cannot find module '([^']+)'/.exec(firstLine(cause))?.[1]
  if (ts && code === "ERR_MODULE_NOT_FOUND" && missing !== undefined && /\.[mc]?js$/.test(missing)
    && (yield* Effect.orElseSucceed(fs.exists(missing.replace(/js$/, "ts")), () => false)))
    return check("module.loads", "fail", said, `a .ts module loads under Node's type stripping only when its relative imports name .ts files (Node does not rewrite a .js specifier): import "${missing.replace(/^.*\//, "./").replace(/js$/, "ts")}" (tsconfig: allowImportingTsExtensions, or rewriteRelativeImportExtensions), or build it and give the .js`)
  if (ts && code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX")
    return check("module.loads", "fail", said, "Node strips only erasable TypeScript (no enum, namespace or parameter property): rewrite it so, or build it and give the .js")
  return check("module.loads", "fail", said, `run node ${JSON.stringify(file)} to see the whole error`)
})

// ---------------------------------------------------------------- in process

/** The Layer built (then closed, with the scope; one without its provider over memory), each definition looked up in
 *  it, and its provider: its own, or the one `run` chose (`chosen`, checked without starting it). */
const inProcess = (app: App, run: Run | undefined) => Effect.gen(function* () {
  const a = app[appKey]
  const form = yield* formOf(a.layer as unknown as Layer.Layer<never, unknown>)
  const built = form.built._tag === "Success" ? { ok: true as const, context: form.built.value } : { ok: false as const, cause: form.built.cause }
  if (!built.ok) return [
    check("layer", "fail", `the application did not start: ${prettyCause(built.cause)}`, "make its Layer build (run it alone to see the cause)"),
    check("definitions", "skip", "the Layer did not build"),
    check("provider", "skip", "the Layer did not build")
  ]
  const context = built.context as Context.Context<unknown>
  const checks = [check("layer", "ok", "built, and closed after these checks")]
  // ---- definitions: each listed actor type hosted and each function implemented, then Http.handler over them
  const missing = a.definitions.filter((d) => Option.isNone(Context.getOption(context, ((d as { kind: string }).kind === "actor" ? actorKey(d.name as string) : fnKey(d.name as string)) as never)))
  if (missing.length > 0) {
    checks.push(check("definitions", "fail", `not in the Layer: ${missing.map((d) => (d as { kind: string }).kind === "actor" ? `${d.name as string} (not hosted)` : `fn/${d.name as string} (not implemented)`).join(", ")}`,
      "add each to the Layer: ShemProvider.host(implementation) for an actor type, Fn.implement(F)(...) for a function"))
  } else {
    const handled = yield* (Effect.provideContext(Http.handler(...(a.definitions as ReadonlyArray<ActorDefinitionBase<any, any, any>>)) as Effect.Effect<Http.Handler, never, any>, context)).pipe(
      Effect.map(() => undefined), Effect.catchCause((cause) => Effect.succeed(prettyCause(cause))))
    checks.push(handled === undefined
      ? check("definitions", "ok", `Http.handler finds ${plural(actorsOf(app).length, "actor type")} and ${plural(functionsOf(app).length, "function")}`)
      : check("definitions", "fail", `Http.handler does not start: ${handled}`, "give the Layer the implementation of each listed definition, made from that definition"))
  }
  // ---- provider: which, and its store
  if (form.includesProvider === false) {
    checks.push(run === undefined ? check("provider", "skip", "no provider chosen") : yield* chosen(run))
    return checks
  }
  if (run !== undefined && (run.choice.kind === "flag" || run.choice.kind === "target")) {
    checks.push(check("provider", "fail", `this module's Layer includes its provider, and ${run.choice.from} chooses ${run.choice.shown}: a command refuses that (exit 2)`,
      "leave out the choice, or leave the provider out of the Layer: Cli.app(definitions, implementations)"))
    return checks
  }
  const provider = Context.getOrUndefined(context as Context.Context<ShemProvider>, ShemProvider) as { readonly platform?: string; readonly [SYSTEM]?: { readonly store?: { readonly file?: string } } } | undefined
  if (provider === undefined) {
    checks.push(check("provider", "fail", "the Layer provides no ShemProvider", "provide one: ShemProvider.memory, or ShemProvider.persistent over a store"))
    return checks
  }
  const local = provider.platform === "memory" && provider[SYSTEM] !== undefined
  const store = local ? provider[SYSTEM]!.store : undefined
  if (local && store === undefined) {
    checks.push(check("provider", "warn", "ShemProvider.memory: nothing create, submit or trigger leave outlives a command",
      "run it with shem serve and call it with --url, or keep it in a store: ShemProvider.persistent over ShemProvider.sqliteStore(file)"))
    return checks
  }
  if (store !== undefined && store.file !== undefined) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.resolve(store.file)
    const writable = yield* Effect.scoped(fs.open(file, { flag: "r+" })).pipe(
      Effect.andThen(fs.access(path.dirname(file), { writable: true })),
      Effect.map(() => undefined), Effect.catch((e) => Effect.succeed(readError(e))))
    checks.push(writable === undefined
      ? check("provider", "ok", `persistent, on SQLite: its store ${file} opens for writing`)
      : check("provider", "fail", `persistent, on SQLite: its store ${file} does not open for writing (${writable})`,
        "make the file and its folder writable (SQLite writes its journal beside the file), or give sqliteStore another file"))
    return checks
  }
  checks.push(check("provider", "ok", local ? "persistent, on a store that names no file" : provider.platform ?? "unknown"))
  return checks
})

/** The provider chosen for a module without its own, checked without starting it: memory warned of; sqlite's store,
 *  writable (or its folder, for the first command to make it) and not held by a `serve`; cloudflare-local and
 *  golem-local, their packages' launchers asked (`check`). */
const chosen = (run: Run) => Effect.gen(function* () {
  const { choice } = run
  const by = `${choice.shown} (${choice.from})`
  if (choice.name === "memory")
    return check("provider", "warn", `${by}: nothing create, submit or trigger leave outlives a command`,
      "choose --provider sqlite (or set $SHEM_PROVIDER, or \"shem\": {\"provider\": \"sqlite\"} in package.json), or run it with shem serve and call it with --url")
  if (choice.name === "sqlite") {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = choice.file!
    const held = servedBy(file)
    if (held !== undefined)
      return check("provider", "warn", `${by}: served${held.url === null ? "" : ` at ${held.url}`} (pid ${held.pid}), so a command in process is refused`,
        held.url === null ? "wait for that serve to start, then call it with --url" : `call it with --url ${held.url}`)
    let dir = path.dirname(file)
    while (!(yield* Effect.orElseSucceed(fs.exists(dir), () => false)) && path.dirname(dir) !== dir) dir = path.dirname(dir)
    const exists = yield* Effect.orElseSucceed(fs.exists(file), () => false)
    const writable = yield* (exists ? Effect.scoped(fs.open(file, { flag: "r+" })).pipe(Effect.andThen(fs.access(path.dirname(file), { writable: true }))) : fs.access(dir, { writable: true })).pipe(
      Effect.map(() => undefined), Effect.catch((e) => Effect.succeed(readError(e))))
    if (writable !== undefined)
      return check("provider", "fail", `${by}: ${exists ? `its store ${file} does not open for writing` : `${dir} is not writable, so the store ${file} cannot be made`} (${writable})`,
        "make the file and its folder writable (SQLite writes its journal beside the file), or choose another: --provider sqlite:<file>")
    return check("provider", "ok", `${by}: its store ${file} ${exists ? "opens for writing" : "is made by the first command"}`)
  }
  if (Option.isNone(run.module)) return check("provider", "fail", `${by} runs the application's module, and none was loaded`, "give --app <module>")
  const module = run.module.value
  const find = yield* Launchers
  const from = (yield* Path.Path).dirname(module)
  const found = yield* Effect.tryPromise({
    try: async () => {
      const launcher = await find(choice.name as "cloudflare-local" | "golem-local", from)
      return launcher.check === undefined ? "its launcher installed (not started)"
        : await launcher.check({ module, home: run.home, note: () => {}, ...(Option.isSome(run.golemServer) ? { golemServer: run.golemServer.value } : {}) })
    },
    catch: (e) => firstLine(e)
  }).pipe(Effect.map((m) => ({ ok: true as const, m })), Effect.catch((m) => Effect.succeed({ ok: false as const, m })))
  return found.ok ? check("provider", "ok", `${by}: ${found.m}`)
    : check("provider", "fail", `${by}: ${found.m}`, "install what it names, or choose another provider: --provider memory or sqlite")
})

// ---------------------------------------------------------------- over --url

const probe = (where: Where, method: "GET" | "POST", path: string, body?: string) => Effect.gen(function* () {
  const bytes = new TextEncoder().encode(body ?? "")
  const { base, headers } = yield* outgoing(where, bytes)
  if (body !== undefined) headers.set("content-type", "application/json")
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`${base}${path}`, { method, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]), ...(body === undefined ? {} : { body: bytes }) })
      return { status: response.status, text: await response.text() }
    },
    catch: (e) => e
  }).pipe(
    Effect.map((r) => ({ ok: true as const, base, ...r })),
    Effect.catch((e) => {
      const cause = (e as { cause?: { name?: string; cause?: unknown } }).cause
      const timedOut = cause?.name === "TimeoutError"
      return Effect.succeed({ ok: false as const, base, why: timedOut ? `no answer within ${PROBE_MS / 1000} s` : firstLine(cause?.cause ?? cause ?? e) })
    }))
})
const overUrl = (where: Where) => Effect.gen(function* () {
  const answered = yield* probe(where, "GET", "/")
  const sent = [...new Set([...where.headers.map(([h]) => h), ...Option.match(where.app, { onNone: () => [], onSome: (a) => a[appKey].headers === undefined ? [] : ["Cli.app's headers"] })])]
  if (!answered.ok) return [
    check("url", "fail", `cannot reach ${answered.base}: ${answered.why}`, "start the deployment (shem serve, wrangler dev, a Golem server), or correct the URL"),
    check("url.auth", "skip", "the url check failed"), check("url.definitions", "skip", "the url check failed")
  ]
  const { base, status, text } = answered
  if (!isJson(text)) return [
    check("url", "fail", `${base} answered ${status} with a body that is not JSON, so it is not a Shem application: ${text.replace(/\s+/g, " ").slice(0, 80)}`,
      "point the URL at the application's base, not a gateway, proxy page or another service"),
    check("url.auth", "skip", "the url check failed"), check("url.definitions", "skip", "the url check failed")
  ]
  const error = (JSON.parse(text) as { error?: unknown } | null)?.error
  if (status === 401 || status === 403) return [
    check("url", "ok", `${base} answered ${status}`),
    check("url.auth", "fail", `${base} refused the request (${status}${typeof error === "string" ? `: ${error}` : ""})${sent.length === 0 ? "; no credentials were sent" : `; sent: ${sent.join(", ")}`}`,
      "send its credentials: -H 'Authorization: Bearer ...', or Cli.app(definitions, layer, { headers }) (a signature: Http.signHmacSha256)"),
    check("url.definitions", "skip", "the url.auth check failed")
  ]
  if (status !== 405 || typeof error !== "string") return [
    check("url", "fail", `${base} answered a GET ${status} ${text.replace(/\s+/g, " ").slice(0, 120)}, not Shem's 405`,
      "point the URL at the application's base (a handler mounted under a prefix answers there)"),
    check("url.auth", "skip", "the url check failed"), check("url.definitions", "skip", "the url check failed")
  ]
  const checks = [
    check("url", "ok", `${base} answers as Shem (405 to a GET)`),
    check("url.auth", "ok", sent.length === 0 ? "accepted, with no credentials sent" : `accepted: ${sent.join(", ")}`)
  ]
  if (Option.isNone(where.app)) return [...checks, check("url.definitions", "skip", "no module: give --app to check the deployment serves each of its definitions")]
  // ---- each listed definition: a create (an actor type) or call (a function) whose body is not JSON
  const app = where.app.value
  const defs = app[appKey].definitions as ReadonlyArray<{ readonly kind?: string; readonly name: string }>
  const results = yield* Effect.forEach(defs, (d) => Effect.map(
    probe(where, "POST", (d as { kind: string }).kind === "actor" ? `/${encodeURIComponent(d.name)}` : `/fn/${encodeURIComponent(d.name)}`, "{"),
    (r) => ({ name: named(d), r })), { concurrency: 8 })
  const lacking = results.filter(({ r }) => r.ok && r.status === 404).map(({ name }) => name)
  const odd = results.filter(({ r }) => !r.ok || (r.status !== 400 && r.status !== 404)).map(({ name, r }) => `${name} (${r.ok ? `answered ${r.status}` : r.why})`)
  if (lacking.length === 0 && odd.length === 0)
    return [...checks, check("url.definitions", "ok", `serves ${plural(actorsOf(app).length, "actor type")} and ${plural(functionsOf(app).length, "function")}`)]
  return [...checks, check("url.definitions", "fail",
    [lacking.length > 0 ? `the deployment does not serve: ${lacking.join(", ")}` : "", odd.length > 0 ? `not answered as served or not: ${odd.join(", ")}` : ""].filter((s) => s !== "").join("; "),
    "deploy this module's definitions there, or point the URL at the deployment that serves them")]
})

// ---------------------------------------------------------------- the command

const jsonFlag = Flag.Boolean("json").pipe(Flag.withDescription("one JSON document: ok, and each check's id, status, message and fix"), Flag.withoutNegation, Flag.withDefault(false))

/** Every check, in order. Only a mistake in doctor's own command line (`-H`, `--url`) fails (exit 2). */
export const diagnose = Effect.gen(function* () {
  const shared = yield* root
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const given = yield* headersOf(shared.header)
  const flagUrl = Option.isSome(shared.url) ? urlProblem(shared.url.value, "--url") : undefined
  if (flagUrl !== undefined) return yield* mistake(flagUrl)
  const checks: Array<Check> = []

  // ---- node
  const node = process.versions.node
  checks.push(Number(node.split(".")[0]) >= 24 ? check("node", "ok", `v${node}`)
    : check("node", "fail", `v${node}: Shem needs Node 24 or later (a .ts module loads under its type stripping; SQLite is node:sqlite)`, "install Node 24 or later"))

  // ---- config: $SHEM_APP, $SHEM_URL, package.json's "shem", the target
  const env = (name: string) => Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const facts: Array<string> = [], problems: Array<{ readonly message: string; readonly fix: string }> = [], warnings: Array<string> = []
  const envApp = yield* env("SHEM_APP"), envUrl = yield* env("SHEM_URL"), envProvider = yield* env("SHEM_PROVIDER")
  if (Option.isSome(shared.provider) && Option.isSome(shared.url))
    problems.push({ message: "--provider chooses the provider the application runs on here, and --url calls a deployment, which runs on its own", fix: "give one of them" })
  if (Option.isSome(envProvider)) facts.push(`$SHEM_PROVIDER ${envProvider.value}`)
  if (Option.isSome(envApp)) {
    if (envApp.value.trim() === "") problems.push({ message: "$SHEM_APP is set, and empty", fix: "unset it, or set it to the module's path" })
    else facts.push(`$SHEM_APP ${envApp.value}`)
  }
  const envUrlProblem = Option.isSome(envUrl) ? urlProblem(envUrl.value, "$SHEM_URL") : undefined
  if (envUrlProblem !== undefined) problems.push({ message: envUrlProblem, fix: "set $SHEM_URL to the deployment's base, http://host:port or https://host" })
  else if (Option.isSome(envUrl)) facts.push(`$SHEM_URL ${envUrl.value}`)
  const pkg = yield* quietly(packageModule)
  if (!pkg.ok) problems.push({ message: pkg.said.join("; "), fix: "make package.json JSON, its \"shem\" {\"app\": \"./dist/app.js\"}" })
  else if (Option.isSome(pkg.value)) facts.push(`package.json "shem" is {"app": ...}`)
  const selected = yield* quietly(selectedTarget(shared.target))
  let target: NamedTarget | undefined
  let targetUrl: string | undefined, targetApp: string | undefined
  if (!selected.ok) problems.push({ message: selected.said.join("; "), fix: "name a target its file defines (shem targets lists them), or fix the file" })
  else if (Option.isSome(selected.value)) {
    target = selected.value.value
    facts.push(`target "${target.name}" (${target.file})`)
    // (a target without a url runs in process on its provider, as whereOf runs it; --provider with a url is refused)
    if (target.url === undefined) {
      if (Option.isSome(shared.url)) problems.push({ message: `target "${target.name}" runs in process (provider ${target.provider}), and --url calls a deployment`, fix: "give one of them" })
      else facts.push(`target "${target.name}" runs in process on ${target.provider}`)
    } else if (Option.isSome(shared.provider)) problems.push({ message: `target "${target.name}" is a deployment (its url), which runs on its own provider, and --provider chooses one`, fix: "leave out --provider" })
    else {
      const u = yield* quietly(expand(target, "url", target.url))
      if (!u.ok) problems.push({ message: u.said.join("; "), fix: "set the variable, or write the value in the target" })
      else {
        const bad = Option.isSome(shared.url) ? undefined : urlProblem(u.value, `target "${target.name}"'s url`)
        if (bad !== undefined) problems.push({ message: bad, fix: `give target "${target.name}" an http:// or https:// url` })
        else targetUrl = u.value
      }
    }
    if (target.app !== undefined && Option.isNone(shared.app)) {
      const a = yield* quietly(expand(target, "app", target.app))
      if (!a.ok) problems.push({ message: a.said.join("; "), fix: "set the variable, or write the value in the target" })
      else targetApp = path.resolve(target.dir, a.value)
    }
  }
  // (the target's headers, each -H replacing its name's, then the -H: as whereOf sends them)
  const headers: Array<readonly [string, string]> = []
  if (target !== undefined) {
    const replaced = new Set(given.map(([h]) => h.toLowerCase()))
    const kept = Object.keys(target.headers ?? {}).filter((h) => !replaced.has(h.toLowerCase()))
    for (const h of kept) {
      const v = yield* quietly(expand(target, `header ${h}`, target.headers![h]!))
      if (!v.ok) problems.push({ message: v.said.join("; "), fix: "set the variable, or write the value in the target" })
      else headers.push([h, v.value])
    }
    const warned = yield* quietly(warnLiterals(target, kept, Option.isNone(shared.url)))
    warnings.push(...warned.said)
  }
  headers.push(...given)
  checks.push(problems.length > 0 ? check("config", "fail", problems.map((p) => p.message).join("; "), problems.map((p) => p.fix).join("; "))
    : warnings.length > 0 ? check("config", "warn", warnings.join("; "), "name an environment variable in the target for each credential")
    : check("config", "ok", facts.length > 0 ? facts.join(", ") : "no $SHEM_APP, $SHEM_URL, target, or \"shem\" in package.json"))

  // ---- the deployment, as whereOf finds it: --url over the target's over $SHEM_URL
  const inProcessTarget = target !== undefined && target.url === undefined
  const envUrlUsed = Option.isSome(shared.provider) || inProcessTarget ? Option.none<string>() : envUrl
  const url = Option.isSome(shared.url) ? shared.url : targetUrl !== undefined ? Option.some(targetUrl) : envUrlProblem === undefined ? envUrlUsed : Option.none<string>()
  const urlNamed = Option.isSome(shared.url) || target?.url !== undefined || Option.isSome(envUrlUsed)
  if (given.length > 0 && !urlNamed) return yield* mistake("--header is sent only with --url (in process there is no HTTP request)")

  // ---- module.found, module.loads, module.app
  let app: Option.Option<App> = Option.none()
  let from = path.resolve(".")
  let located: { readonly path: Option.Option<string>; readonly home: Option.Option<string> } = { path: Option.none(), home: Option.none() }
  const configFailed = problems.length > 0
  const supplied = yield* Application
  if (Option.isSome(supplied)) {
    app = supplied
    checks.push(check("module.found", "ok", "the application given to Cli.run"), check("module.loads", "ok", ""))
  } else {
    const appGiven = Option.isSome(shared.app) ? shared.app : targetApp !== undefined ? Option.some(targetApp) : Option.none<string>()
    const found = yield* quietly(modulePath(appGiven))
    const rest = (why: string) => [check("module.loads", "skip", why), check("module.app", "skip", why)]
    if (!found.ok) checks.push(check("module.found", "skip", configFailed ? "the config check failed" : found.said.join("; ")), ...rest("no module"))
    else if (Option.isNone(found.value)) {
      if (Option.isSome(url)) checks.push(check("module.found", "skip", "none: a deployment needs no module (give --app to check url.definitions)"), ...rest("no module"))
      else checks.push(check("module.found", "fail", "no application module is named", `${THREE_WAYS} (or check a deployment with --url)`), ...rest("no module"))
    } else {
      const { path: file, shown, home } = found.value.value
      from = path.dirname(file)
      located = { path: Option.some(file), home }
      const rule = Option.isSome(shared.app) ? " (--app)" : targetApp !== undefined ? ` (target "${target!.name}")` : Option.isSome(envApp) && envApp.value.trim() !== "" ? " (from $SHEM_APP)" : ""
      if (!(yield* Effect.orElseSucceed(fs.exists(file), () => true)))
        checks.push(check("module.found", "fail", `${shown}${rule}: no such file`, `build it, or name the module that is there: ${THREE_WAYS}`), ...rest("no module"))
      else {
        checks.push(check("module.found", "ok", `${shown}${rule}`))
        const load = yield* Loader
        const loaded = yield* Effect.tryPromise(() => load(file)).pipe(
          Effect.map((m) => ({ ok: true as const, m })), Effect.catch((e) => Effect.succeed({ ok: false as const, e })))
        if (!loaded.ok) checks.push(yield* loadFailure(shown, file, loaded.e), check("module.app", "skip", "the module did not load"))
        else {
          checks.push(check("module.loads", "ok", ""))
          const exported = loaded.m.default
          if (isApp(exported)) app = Option.some(exported)
          else {
            const other = typeof exported === "object" && exported !== null && appKey in exported
            checks.push(check("module.app", "fail", exported === undefined ? "its default export is not Cli.app(definitions, layer): it has none"
              : `its default export is not Cli.app(definitions, layer)${other ? " (a Cli.app another copy of shem made: see versions)" : ""}`,
            "export default Cli.app([...definitions], layer), Cli from \"shem/cli\""))
          }
        }
      }
    }
  }
  if (Option.isSome(app)) checks.push(check("module.app", "ok", `${plural(actorsOf(app.value).length, "actor type")}, ${plural(functionsOf(app.value).length, "function")}`))

  // ---- versions
  checks.push(yield* versionsCheck(from))

  // ---- in process: layer, definitions, provider; over --url: url, url.auth, url.definitions
  if (Option.isSome(url)) {
    const remote = "with --url the Layer is not built (a deployment runs it)"
    checks.push(check("layer", "skip", remote), check("definitions", "skip", remote), check("provider", "skip", remote))
    checks.push(...yield* overUrl({ app, url, headers, run: Option.none() }))
  } else {
    if (Option.isSome(app)) {
      // (the provider as the next command would choose it; a choice that is a mistake fails the provider check)
      const chosenRun = yield* quietly(runOf(shared, { app: app.value, ...located }, target, "memory"))
      if (!chosenRun.ok) {
        const layered = yield* Effect.scoped(inProcess(app.value, undefined))
        checks.push(...layered.filter((c) => c.id !== "provider"), check("provider", "fail", chosenRun.said.join("; "), "choose memory, sqlite, sqlite:<file>, cloudflare-local or golem-local"))
      } else checks.push(...yield* Effect.scoped(inProcess(app.value, chosenRun.value)))
    }
    else checks.push(...["layer", "definitions", "provider"].map((id) => check(id, "skip", "no application")))
    checks.push(...["url", "url.auth", "url.definitions"].map((id) => check(id, "skip", "no --url")))
  }
  return checks
})

/** The report: one line per check (its status, id and what it found), a fix indented under a warning or failure. */
export const reportText = (checks: ReadonlyArray<Check>): string => checks.flatMap((c) => [
  `${c.status.padEnd(6)}${c.id.padEnd(16)}${c.message}`.trimEnd(),
  ...(c.fix === undefined ? [] : [`      fix: ${c.fix}`])
]).join("\n")

export const doctor = Command.make("doctor", { json: jsonFlag }, ({ json }) => Effect.gen(function* () {
  const checks = yield* diagnose
  const ok = !checks.some((c) => c.status === "fail")
  yield* json ? printJson({ ok, checks }) : Console.log(reportText(checks))
  if (!ok) return yield* new Done({ code: 1 })
})).pipe(Command.withDescription(
  "check the setup the next shem command would use (module, versions, Layer, provider and store, --url) and say what is wrong and how to fix it; changes nothing"),
  Command.withExamples([
    { command: "shem doctor", description: "the module found as any command finds it, its Layer built and closed" },
    { command: "shem doctor --url \"$PREVIEW_URL\" -H \"Authorization: Bearer $TOKEN\"", description: "a deployment: it answers as Shem, accepts the headers, serves each definition" },
    { command: "shem doctor --json", description: "one document: ok, and each check" }
  ]))
