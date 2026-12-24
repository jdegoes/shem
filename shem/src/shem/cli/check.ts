/**
 * `shem check [--providers <list>] -- <command...>` (ticket 74): one `shem` command run on each of several providers,
 * each a fresh instance of the application (a new store, a new Miniflare), and a verdict on whether they agree: the
 * same stdout, stderr and exit code once the values that differ by nature are normalized.
 *
 * Each provider is started here (`open` in `provider.ts`, in a fresh folder of its own under the system's temporary
 * folder), so a provider that cannot start (its tool missing, a timeout) is told apart from the command's own exit 3.
 * Then the command runs in process as `shem` would run it with `--provider` (`Nested`, `root.ts`'s `run`), its stdout
 * and stderr captured and stdout not a terminal (compact JSON), over the instance started (`Preopened`); then the
 * instance is stopped and, without `--keep`, its folder removed. Providers run concurrently.
 */
import { Cause, Console, Context, Effect, Exit, Option, Random, Sink, Stdio, Stream } from "effect"
import { Argument, Command, Completions, Flag } from "effect/cli"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { App } from "./app.js"
import { appKey } from "./app.js"
import { Tree } from "./completion.js"
import { closest, Done, JsonMessages, mistake, say, shemTextOf } from "./errors.js"
import { DEFECT_REPORT } from "../internal/defect-report.js"
import { locatedApplicationOf, NO_MODULE } from "./module.js"
import { onTerminal } from "./output.js"
import { type Choice, formOf, Launchers, open, type Opened, Preopened, type ProviderName, type Run, shownPath } from "./provider.js"
import { root } from "./shared.js"
import { durationOf } from "./try.js"

/** What `check` needs of `root.ts`: the command line as given (to find `--`), and `run`, for the command. */
export class Nested extends Context.Service<Nested, {
  readonly args: ReadonlyArray<string>
  readonly run: (args: ReadonlyArray<string>, options?: { readonly app?: App }) => Effect.Effect<number, never, Command.Environment>
}>()("shem/cli/Nested") {}

const NAMES: ReadonlyArray<ProviderName> = ["memory", "sqlite", "cloudflare-local", "golem-local"]
/** The commands check refuses, and why. */
const READS_MODULE = new Set(["list", "describe", "schema"])
const NOT_ONE_CALL = new Set(["check", "serve", "dev", "deploy", "rollback", "restart", "mcp", "completion", "help", "init", "doctor", "targets", "__complete"])
/** The flags a command after `--` may not carry: check supplies the place (and the module). */
const PLACE_FLAGS = ["--url", "--target", "--provider", "--header", "--golem-server", "--app"]

// ---------------------------------------------------------------- normalization

/**
 * An output's values that differ by nature, replaced by numbered placeholders, consistently across one run's stdout
 * and stderr (stdout first): keys made by `create` (`create:#1`), receipt handles (`"handle":"handle:#1"`), timer ids
 * (`"timer":"timer:#1"`), the idempotency key a cut-off call prints (`--idempotency-key key:#1`), and the times a
 * timer reference prints (`"at"`, `"due"` on a line with a `"timer"`: `time:#1`). Nothing else.
 */
export const normalize = (stdout: string, stderr: string): { readonly stdout: string; readonly stderr: string } => {
  const seen = new Map<string, Map<string, string>>()
  const placeholder = (kind: string, value: string) => {
    const m = seen.get(kind) ?? new Map<string, string>()
    seen.set(kind, m)
    let p = m.get(value)
    if (p === undefined) { p = `${kind}:#${m.size + 1}`; m.set(value, p) }
    return p
  }
  const line = (l: string) => {
    let s = l.replace(/create:[A-Za-z0-9_.~-]+/g, (k) => placeholder("create", k))
    // (a field's value, in JSON or in JSON quoted inside a string: \"handle\":\"...\")
    s = s.replace(/(\\*)"(handle|timer)\1":\1"((?:(?!\1")[^"])*)\1"/g, (_, esc: string, field: string, value: string) =>
      `${esc}"${field}${esc}":${esc}"${placeholder(field, value)}${esc}"`)
    if (/\\*"timer\\*"/.test(l))
      s = s.replace(/(\\*)"(at|due)\1":\1"(\d[^"\\]*)\1"/g, (_, esc: string, field: string, value: string) => `${esc}"${field}${esc}":${esc}"${placeholder("time", value)}${esc}"`)
    return s.replace(/--idempotency-key (\S+)/g, (_, k: string) => `--idempotency-key ${placeholder("key", k)}`)
  }
  const text = (t: string) => t.split("\n").map(line).join("\n")
  const out = text(stdout)
  return { stdout: out, stderr: text(stderr) }
}
/** A `shem: note:` line (or its JSON form, with --json): shown, not compared. */
const isNote = (l: string) => (shemTextOf(l) ?? "").startsWith("note:")
const withoutNotes = (stderr: string) => stderr.split("\n").filter((l) => !isNote(l)).join("\n")
/** A crash's report as `shem` logs it (`shem: error: <what crashed>: a defect; its call ends interrupted: ...`, or its
 *  JSON form; a function's or an actor's, one report, `internal/defect-report.ts`), decision 636: only a host in process
 *  prints it (memory, SQLite; Cloudflare's and Golem's logs are the runtime's, notes), so it is shown, not compared.
 *  Nothing else is dropped. */
const CRASH_LOG = new RegExp(`^error: .*?: ${DEFECT_REPORT}: `)
const isCrashLog = (l: string) => CRASH_LOG.test(shemTextOf(l) ?? "")
/** What of a run's stderr is compared: without its notes and its crash logs. */
export const comparedStderr = (stderr: string) => withoutNotes(stderr).split("\n").filter((l) => !isCrashLog(l)).join("\n")

// ---------------------------------------------------------------- a run

interface Ran {
  readonly provider: ProviderName
  readonly exit: number
  /** Normalized; stderr with its notes. */
  readonly stdout: string
  readonly stderr: string
  /** stderr as compared: without the notes. */
  readonly compared: string
  readonly ms: number
  readonly kept: string | undefined
}
interface Failed { readonly provider: ProviderName; readonly error: string; readonly notes: ReadonlyArray<string>; readonly kept: string | undefined }

/** A Console writing to two arrays (each write its own text, so a line written with newlines stays whole). */
const capturing = (out: Array<string>, err: Array<string>): Console.Console => {
  const write = (to: Array<string>) => (...args: ReadonlyArray<unknown>) => { to.push(args.map(String).join(" ")) }
  return { ...globalThis.console, log: write(out), info: write(out), error: write(err), warn: write(err) } as unknown as Console.Console
}
const joined = (lines: ReadonlyArray<string>) => lines.length === 0 ? "" : `${lines.join("\n")}\n`
const bytesSink = (to: Array<string>) => Sink.forEach((chunk: string | Uint8Array) => Effect.sync(() => {
  const s = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
  to.push(s.replace(/\n$/, ""))
}))

/** One provider: a fresh folder, the provider started in it, the command run over it, the instance stopped, and the
 *  folder removed (unless `keep`). */
const runOn = (provider: ProviderName, command: ReadonlyArray<string>, app: App, module: Option.Option<string>, golemServer: Option.Option<string>,
  timeoutMs: number, keep: boolean, stdin: Uint8Array | undefined) => Effect.gen(function* () {
  const { run } = yield* Nested
  const dir = mkdtempSync(join(tmpdir(), `shem-check-${provider}-`))
  const file = provider === "sqlite" ? join(dir, "store.db") : undefined
  const choice: Choice = { name: provider, file, from: "--providers", kind: "flag", shown: file === undefined ? provider : `sqlite ${shownPath(file)}` }
  const where: Run = { choice, golemServer: provider === "golem-local" ? golemServer : Option.none(), module, home: dir }
  const out: Array<string> = [], err: Array<string> = []
  const console = capturing(out, err)
  let started = false, stored: string | null = null
  const nestedArgs = [command[0]!, "--provider", file === undefined ? provider : `sqlite:${file}`, ...command.slice(1)]
  const stdio = Stdio.make({
    args: Effect.succeed(nestedArgs),
    stdout: () => bytesSink(out), stderr: () => bytesSink(err),
    stdin: stdin === undefined ? Stream.empty : Stream.make(stdin),
    stdinIsTerminal: Effect.succeed(false), stdoutIsTerminal: Effect.succeed(false), stderrIsTerminal: Effect.succeed(false)
  })
  const body = Effect.scoped(Effect.gen(function* () {
    const opened: Opened = yield* open(app[appKey].layer as never, where).pipe(Effect.provideService(Console.Console, console))
    started = true
    stored = opened.store
    const t0 = Date.now()
    const code = yield* run(nestedArgs, { app }).pipe(
      Effect.provideService(Preopened, opened),
      Effect.provideService(Console.Console, console),
      Effect.provideService(Stdio.Stdio, stdio))
    return { code, ms: Date.now() - t0 }
  }))
  // (the provider's lines as text, whatever check's own --json: the nested command's own --json decides its lines)
  const exit = yield* Effect.exit(Effect.timeoutOption(body, timeoutMs).pipe(Effect.provideService(JsonMessages, false)))
  const kept = keep && provider !== "memory" ? (stored ?? (file ?? dir)) : undefined
  if (kept === undefined) yield* Effect.sync(() => rmSync(dir, { recursive: true, force: true }))
  const notes = err.filter(isNote)
  if (Exit.isFailure(exit) || Option.isNone(exit.value)) {
    const said = err.filter((l) => !isNote(l)).map((l) => (shemTextOf(l) ?? l).replace(`${provider} did not start: `, ""))
    const error = Exit.isSuccess(exit) ? `timed out after ${shownMs(timeoutMs)}${started ? " (started; the command did not end)" : " (starting)"}`
      : said[0] ?? `did not start: ${Cause.pretty(exit.cause).split("\n")[0]}`
    return { _tag: "Failed", run: { provider, error, notes, kept } satisfies Failed } as const
  }
  const n = normalize(joined(out), joined(err))
  return { _tag: "Ran", run: { provider, exit: exit.value.value.code, stdout: n.stdout, stderr: n.stderr, compared: comparedStderr(n.stderr), ms: exit.value.value.ms, kept } satisfies Ran } as const
})
const shownMs = (ms: number) => ms % 60_000 === 0 ? `${ms / 60_000}m` : ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`

// ---------------------------------------------------------------- the verdict

interface Group { readonly providers: ReadonlyArray<ProviderName>; readonly exit: number; readonly stdout: string; readonly stderr: string }
const groupsOf = (runs: ReadonlyArray<Ran>): ReadonlyArray<Group> => {
  const groups: Array<{ providers: Array<ProviderName>; exit: number; stdout: string; stderr: string }> = []
  for (const r of runs) {
    const g = groups.find((x) => x.exit === r.exit && x.stdout === r.stdout && x.stderr === r.compared)
    if (g !== undefined) g.providers.push(r.provider)
    else groups.push({ providers: [r.provider], exit: r.exit, stdout: r.stdout, stderr: r.compared })
  }
  return groups
}
/** A line diff of `b` against `a` (a longest common subsequence): ` ` kept, `-` only in a, `+` only in b. */
export const diff = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): ReadonlyArray<string> => {
  const n = a.length, m = b.length
  const lcs: Array<Array<number>> = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const lines: Array<string> = []
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { lines.push(` ${a[i]}`); i++; j++ }
    else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) { lines.push(`-${a[i]}`); i++ }
    else { lines.push(`+${b[j]}`); j++ }
  }
  return lines
}
const linesOf = (text: string) => text === "" ? [] : text.replace(/\n$/, "").split("\n")

/** The verdict as text: agreement and the common output, or the groups and a diff of each differing part. */
const textOf = (groups: ReadonlyArray<Group>, differ: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (groups.length === 0) return ["no provider ran the command"]
  const names = (g: Group) => g.providers.join(", ")
  if (groups.length === 1) {
    const g = groups[0]!
    return [`agree: ${names(g)} (exit ${g.exit})`, ...linesOf(g.stdout), ...(g.stderr === "" ? [] : ["stderr:", ...linesOf(g.stderr)])]
  }
  const width = Math.max(...groups.map((g) => names(g).length))
  const lines = [`differ: ${differ.join(", ")}`, ...groups.map((g) => `${names(g).padEnd(width)}  exit ${g.exit}`)]
  for (const part of ["stdout", "stderr"] as const) {
    if (!differ.includes(part)) continue
    const first = groups[0]!
    for (const g of groups.slice(1)) {
      if (g[part] === first[part]) continue
      lines.push(`--- ${part}: ${names(first)}`, `+++ ${part}: ${names(g)}`, ...diff(linesOf(first[part]), linesOf(g[part])))
    }
  }
  return lines
}

// ---------------------------------------------------------------- the command

/** The command after `--`, checked: a mistake (exit 2) for none, words before `--`, a command check refuses, or a
 *  flag that names a place. */
const commandOf = (words: ReadonlyArray<string>, args: ReadonlyArray<string>, tree: Command.Command.Any) => Effect.gen(function* () {
  const at = args.indexOf("--")
  const after = at < 0 ? [] : args.slice(at + 1)
  if (after.length === 0) return yield* mistake("check runs the command after --, and none is given: shem check [flags] -- <command...> (for example shem check -- call fn/greet name=Ada)")
  if (words.length > after.length) return yield* mistake(`check takes its command after --, not before it: ${words.slice(0, words.length - after.length).map((w) => JSON.stringify(w)).join(" ")}`)
  const name = after[0]!
  if (name === "--version" || name === "-v" || name === "--help" || name === "-h") return yield* mistake(`${name} does not run a call against an application: check compares a command that does (call, trigger, submit, create, try, ...)`)
  if (name.startsWith("-")) return yield* mistake(`the command after -- starts with its name (call, trigger, submit, ...), not ${JSON.stringify(name)}: give check's own flags, and --app, before --`)
  if (READS_MODULE.has(name)) return yield* mistake(`${name} reads the module, not the provider, so it is alike on every provider: check compares a command that reaches the application (call, trigger, submit, create, try, ...)`)
  if (NOT_ONE_CALL.has(name)) return yield* mistake(`${name} does not run a call against an application, so check cannot compare it: check compares call, trigger, submit, attach, create, try, ...`)
  const known = Completions.fromCommand(tree).subcommands.map((s) => s.name)
  if (!known.includes(name)) {
    const meant = closest(name, known)
    return yield* mistake(`${JSON.stringify(name)} is no shem command${meant === undefined ? "" : `; did you mean ${meant}?`}`)
  }
  for (const w of after) {
    const flag = PLACE_FLAGS.find((f) => w === f || w.startsWith(`${f}=`)) ?? (w.startsWith("-H") ? "-H" : undefined)
    if (flag === "--app") return yield* mistake("--app in the command: give it to check, before --")
    if (flag !== undefined) return yield* mistake(`${flag} in the command: check supplies the place (a fresh instance on each provider), so the command may not name one`)
  }
  return after
})

/** A `try` given no `--seed` picks a fresh one on each run, so its report (which says its seed, and whose calls come
 *  from it) could never agree across providers: check picks one and gives it to every provider, the command it runs
 *  (and its --json verdict's `command`) then carrying `--seed <n>`, and says it in a note. Any other command, or a try
 *  given its seed, is run as given. (`seed` is what `try` would pick: an integer from 0 to 999999.) */
export const withSharedSeed = (command: ReadonlyArray<string>, seed: number): { readonly command: ReadonlyArray<string>; readonly seed?: number } =>
  command[0] !== "try" || command.some((w) => w === "--seed" || w.startsWith("--seed=")) ? { command } : { command: [command[0], "--seed", String(seed), ...command.slice(1)], seed }

/** `--providers`: the names, in order, each once; `all` is memory, sqlite and each launcher installed beside the
 *  module whose check passes (the others left out with a note). */
const providersOf = (text: string, module: Option.Option<string>) => Effect.gen(function* () {
  const words = text.split(",").map((w) => w.trim())
  if (words.length === 1 && words[0] === "all") {
    const chosen: Array<ProviderName> = ["memory", "sqlite"]
    if (Option.isNone(module)) return chosen
    const find = yield* Launchers
    for (const name of ["cloudflare-local", "golem-local"] as const) {
      const why = yield* Effect.tryPromise({
        try: async () => { const l = await find(name, dirname(module.value)); if (l.check !== undefined) await l.check({ module: module.value, home: dirname(module.value), note: () => {} }) },
        catch: (e) => e instanceof Error ? e.message.split("\n")[0]! : String(e)
      }).pipe(Effect.flip, Effect.option)
      if (Option.isNone(why)) chosen.push(name)
      else yield* say("note", `note: --providers all leaves out ${name}: ${why.value}`)
    }
    return chosen
  }
  const chosen: Array<ProviderName> = []
  for (const w of words) {
    if (w === "") return yield* mistake(`--providers ${JSON.stringify(text)} has an empty name: give a comma-separated list (memory,sqlite)`)
    if (w === "all") return yield* mistake("--providers all stands alone: every provider installed")
    if (w.startsWith("sqlite:")) return yield* mistake(`--providers ${w}: check makes a fresh store for each run; give sqlite`)
    if (w === "cluster" || w === "cluster-local") return yield* mistake(`--providers ${w}: Cluster is not offered in process (it runs as runner processes)`)
    if (!(NAMES as ReadonlyArray<string>).includes(w)) {
      const meant = closest(w, [...NAMES, "all"])
      return yield* mistake(`--providers ${JSON.stringify(w)} is no provider: ${NAMES.join(", ")}, or all${meant === undefined ? "" : `; did you mean ${meant}?`}`)
    }
    if (chosen.includes(w as ProviderName)) return yield* mistake(`--providers names ${w} twice`)
    chosen.push(w as ProviderName)
  }
  return chosen
})

export const check = Command.make("check", {
  command: Argument.String("command").pipe(Argument.withDescription("a shem command without \"shem\", after --"), Argument.variadic()),
  providers: Flag.String("providers").pipe(Flag.withMetavar("list"),
    Flag.withDescription("memory, sqlite, cloudflare-local, golem-local, or all (default memory,sqlite)"), Flag.withDefault("memory,sqlite")),
  timeout: Flag.String("timeout").pipe(Flag.withMetavar("duration"), Flag.withDescription("per provider (default 60s; golem-local 5m)"), Flag.optional),
  keep: Flag.Boolean("keep").pipe(Flag.withDescription("keep each provider's store or server"), Flag.withoutNegation, Flag.withDefault(false))
}, (o) => Effect.gen(function* () {
  const shared = yield* root
  const nested = yield* Nested
  const tree = yield* Effect.service(Tree)
  const given = yield* commandOf(o.command, nested.args, tree)
  if (Option.isSome(shared.url) || shared.header.length > 0) return yield* mistake(`${Option.isSome(shared.url) ? "--url" : "--header"}: check runs the application in process on each provider, a fresh instance each, not a deployment`)
  if (Option.isSome(shared.provider)) return yield* mistake("--provider: check runs on the providers --providers names (default memory,sqlite)")
  if (Option.isSome(shared.target)) return yield* mistake("--target (or $SHEM_TARGET): check runs the application in process on each provider, a fresh instance each; give the module with --app")
  const timeout = Option.map(o.timeout, (t) => durationOf(t))
  if (Option.isSome(timeout) && timeout.value === undefined)
    return yield* mistake(`--timeout ${JSON.stringify(Option.getOrElse(o.timeout, () => ""))} is not a duration: a number and ms, s, m or h (500ms, 60s, 5m)`)
  const located = yield* locatedApplicationOf(shared.app)
  if (Option.isNone(located)) return yield* mistake(NO_MODULE.replace(/ \(or call.*$/, ""))
  const { app, path: module } = located.value
  const providers = yield* providersOf(o.providers, module)
  if (Option.isSome(shared.golemServer) && !providers.includes("golem-local")) return yield* mistake("--golem-server is golem-local's, and --providers does not name golem-local")
  const needsModule = providers.find((p) => p === "cloudflare-local" || p === "golem-local")
  if (needsModule !== undefined && Option.isNone(module)) return yield* mistake(`${needsModule} runs the application's module, and none was loaded (give --app <module>)`)
  // (the module must leave its provider out: check chooses it)
  const form = yield* Effect.scoped(formOf(app[appKey].layer as never))
  if (form.includesProvider === true) return yield* mistake("this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), so check can run it on each provider")
  // (a try without --seed: one seed for every provider, said)
  const seeded = withSharedSeed(given, yield* Random.nextIntBetween(0, 1_000_000))
  const command = seeded.command
  if (seeded.seed !== undefined) yield* say("note", `note: try's seed ${seeded.seed}, the same on every provider (give --seed to choose it)`)
  // (stdin, read once for a command that reads it, @-: each run is given the same)
  const stdin = command.some((w) => w === "@-" || w.endsWith("=@-")) ? yield* Effect.flatMap(Effect.service(Stdio.Stdio), (s) =>
    Stream.runFold(s.stdin, () => new Uint8Array(0), (acc, b) => { const c = new Uint8Array(acc.length + b.length); c.set(acc); c.set(b, acc.length); return c })).pipe(
      Effect.orElseSucceed(() => new Uint8Array(0))) : undefined
  const results = yield* Effect.forEach(providers, (p) =>
    runOn(p, command, app, module, shared.golemServer, Option.match(timeout, { onNone: () => p === "golem-local" ? 300_000 : 60_000, onSome: (t) => t!.ms }), o.keep, stdin),
    { concurrency: "unbounded" })
  const runs = results.flatMap((r) => r._tag === "Ran" ? [r.run] : [])
  const failed = results.flatMap((r) => r._tag === "Failed" ? [r.run] : [])
  const groups = groupsOf(runs)
  const differ = groups.length < 2 ? [] : (["exit", "stdout", "stderr"] as const).filter((k) => new Set(groups.map((g) => g[k])).size > 1)
  // stderr: each run's notes, each provider that did not start, and what --keep kept
  for (const r of results) {
    const notes = r._tag === "Ran" ? linesOf(r.run.stderr).filter(isNote) : r.run.notes
    for (const n of notes) yield* say("note", `note: ${r.run.provider}: ${(shemTextOf(n) ?? n).slice("note: ".length)}`)
  }
  for (const f of failed) yield* say("not-started", `${f.provider} could not start: ${f.error}`)
  if (o.keep) for (const r of results) yield* (r.run.kept === undefined ? say("note", `note: ${r.run.provider} keeps nothing past its run`) : say("step", `kept ${r.run.provider}: ${r.run.kept}`))
  if (shared.json) {
    const value = {
      command, agree: groups.length === 1, differ,
      runs: runs.map((r) => ({ provider: r.provider, exit: r.exit, stdout: r.stdout, stderr: r.stderr, ms: r.ms, ...(r.kept === undefined ? {} : { kept: r.kept }) })),
      groups,
      failed: failed.map((f) => ({ provider: f.provider, error: f.error, ...(f.kept === undefined ? {} : { kept: f.kept }) }))
    }
    yield* Console.log(JSON.stringify(value, null, (yield* onTerminal) ? 2 : undefined))
  } else yield* Console.log(textOf(groups, differ).join("\n"))
  const code = failed.length > 0 ? 3 : groups.length > 1 ? 1 : 0
  if (code !== 0) return yield* new Done({ code })
})).pipe(Command.withDescription("run one shem command on several providers, each fresh, and compare stdout, stderr and exit codes"),
  Command.withExamples([
    { command: "shem check --providers memory,sqlite -- call fn/greet name=Ada", description: "agree: memory, sqlite (exit 0), then \"Hello, Ada!\"" },
    { command: "shem check --providers memory,cloudflare-local -- call fn/parse '\"x\"'", description: "differ: stderr, each group's exit, and a diff of its stderr (exit 1)" },
    { command: "shem check --json --providers all -- try fn/parse --seed 7 --json", description: "the same generated calls on every provider installed, the verdict as JSON" }
  ]))
