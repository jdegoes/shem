/**
 * `shem deploy <platform>`: the application deployed with the platform's own deploy command, its URL printed for
 * `--url`. `deploy cloudflare` (ticket 75) generates a Worker from the module and runs `wrangler deploy`; the work is
 * shem-cloudflare's (`shem-cloudflare/deploy`, found in the project's dependencies as `--provider cloudflare-local`'s
 * launcher is), so `shem` holds no Cloudflare code. `deploy golem` (ticket 76) deploys the components the project's
 * golem.yaml declares with shem-golem's deploy library (`shem-golem/deploy`, found in the project's dependencies and
 * called in process), which holds traffic until the new code has loaded and moves Shem's agents to it; this reports
 * its typed result (golem-deploy.ts). With a module (or `--entry`), the component is generated (shem-golem's
 * `shem-golem/generate`): the project's golem.yaml written once, and `.shem/deploy/golem/` on every deploy, the Golem
 * application deployed (its golem.yaml includes the project's and the permission cards).
 */
import { Console, Context, Effect, FileSystem, Layer, Option, Path, Stdio, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { appKey } from "./app.js"
import { environmentOf, type GolemDeployer, type GolemDeployResult, type GolemManifest, golemSays, golemVersionOf, manifestOf, readYaml, ROUTER, routerUrlOf, servesRouter, SUPPORTED_GOLEM, supportedGolem } from "./golem-deploy.js"
import { closest, Done, firstLine, JsonMessages, lineOf, mistake, say } from "./errors.js"
import { locatedApplicationOf, NO_MODULE } from "./module.js"
import { printJson } from "./output.js"
import { actorsOf, includesProviderOf } from "./provider.js"
import { root } from "./shared.js"
import { recordDeployment } from "./targets.js"

// ---------------------------------------------------------------- the deployer, shem-cloudflare's

/** What `deploy cloudflare` planned (shem-cloudflare's `prepare`): the Worker's name, the config and whether it is
 *  new, whether its `main` is the user's own entry, and the project files a deploy writes. */
export interface CloudflarePlan {
  readonly project: string
  readonly name: string
  readonly configFile: string
  readonly configNew: boolean
  readonly ownEntry: boolean
  readonly outdir: string | undefined
  readonly writes: ReadonlyArray<string>
}
/** What Wrangler reported of a deploy. */
export interface CloudflareDeployed { readonly url?: string; readonly version?: string; readonly claimUrl?: string; readonly expires?: string }
/** shem-cloudflare's deployer (`shem-cloudflare/deploy`'s `deployer`). A step that cannot go on rejects with an Error
 *  whose `exitCode` says how the command ends. */
export interface CloudflareDeployer {
  readonly prepare: (o: { project: string; name?: string; dryRun: boolean; outdir?: string; temporary: boolean; entry?: string }) => Promise<CloudflarePlan>
  readonly account: (plan: CloudflarePlan) => Promise<{ readonly loggedIn: boolean; readonly account?: string }>
  readonly build: (plan: CloudflarePlan, o: { module?: string; note: (line: string) => void }) => Promise<void>
  readonly deploy: (plan: CloudflarePlan, o: { output: (text: string) => void; interactive: boolean }) => Promise<CloudflareDeployed>
  /** The Worker's deployments, newest first (`shem deployments cloudflare`, ticket 77). */
  readonly deployments?: (o: { project: string; name?: string; what?: string }) => Promise<{ readonly name: string; readonly deployments: ReadonlyArray<CloudflareDeployment> }>
  /** `wrangler rollback <to>` (`shem rollback cloudflare`, ticket 77). */
  readonly rollback?: (o: { project: string; name?: string; to: string; message: string; output: (text: string) => void }) => Promise<void>
}
/** A deployment as `shem deployments` prints it: the version it serves (`id`), when, whether it is the current one, its
 *  message; a split deployment's versions. */
export interface CloudflareDeployment {
  readonly id: string
  readonly created: string
  readonly current: boolean
  readonly message: string | null
  readonly versions?: ReadonlyArray<{ readonly id: string; readonly percentage: number }>
}
/** How the deployer is found: shem-cloudflare resolved from the project's folder, as Node resolves its imports. A test
 *  provides its own. */
export const Deployers = Context.Reference<(from: string) => Promise<CloudflareDeployer>>("shem/cli/Deployers", {
  defaultValue: () => async (from) => {
    let resolved: string
    try { resolved = createRequire(join(from, "shem-cli.js")).resolve("shem-cloudflare/deploy") }
    catch { throw Object.assign(new Error("the shem-cloudflare package is not installed in the project: deploy cloudflare builds the Worker with it (npm install shem-cloudflare)"), { exitCode: 2 }) }
    const m = await import(pathToFileURL(resolved).href) as { deployer?: CloudflareDeployer }
    if (m.deployer === undefined || typeof m.deployer.prepare !== "function") throw new Error(`${resolved} exports no deployer`)
    return m.deployer
  }
})

/** A deployer's step, run: its rejection said on stderr (one `shem:` line), the command ended with its exit code
 *  (else 1). */
export const step = <A>(f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (e) => e }).pipe(
  Effect.catch((e) => Effect.andThen(say("failed", `${firstLine(e)}`),
    Effect.fail(new Done({ code: typeof (e as { exitCode?: unknown })?.exitCode === "number" ? (e as { exitCode: number }).exitCode : 1 })))))

// ---------------------------------------------------------------- flags

/** `--entry <file>`: an entry the user wrote, deployed instead of one generated from the module (shared with `deploy
 *  golem`, ticket 76). */
export const entryFlag = Flag.String("entry").pipe(Flag.withMetavar("file"),
  Flag.withDescription("a Worker entry you wrote, deployed instead of one generated from the module"), Flag.optional)
export const yesFlag = Flag.Boolean("yes").pipe(Flag.withDescription("do not ask before deploying"), Flag.withoutNegation, Flag.withDefault(false))

/** The shared flags a deploy refuses: it calls no application, and the platform supplies the provider. */
const refuseShared = (shared: { readonly url: Option.Option<string>; readonly header: ReadonlyArray<string>; readonly provider: Option.Option<string>; readonly golemServer: Option.Option<string> }, platform: string) => Effect.gen(function* () {
  if (Option.isSome(shared.url)) return yield* mistake("deploy calls no application, so it takes no --url: it prints the URL to use with --url")
  if (shared.header.length > 0) return yield* mistake("deploy calls no application, so it takes no --header")
  if (Option.isSome(shared.provider)) return yield* mistake(`deploy ${platform} runs the application on ${platform}'s own provider, so it takes no --provider`)
  if (Option.isSome(shared.golemServer)) return yield* mistake(`deploy ${platform} takes no --golem-server`)
})

/** Asked on a terminal (the question on stderr, the answer from stdin). */
export const confirm = (question: string, declined = "not confirmed: nothing deployed") => Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  yield* Console.error(`${question} [y/N]`)
  const line = yield* Stream.runHead(Stream.splitLines(Stream.decodeText(stdio.stdin))).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (!/^\s*y(es)?\s*$/i.test(Option.getOrElse(line, () => ""))) return yield* mistake(declined)
})

/** The project's folder: the nearest package.json's (walking up from the working folder), else the working folder. */
export const projectDir = Effect.gen(function* () {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  let dir = path.resolve(".")
  for (;;) {
    if (yield* Effect.orElseSucceed(fs.exists(path.join(dir, "package.json")), () => false)) return dir
    const up = path.dirname(dir)
    if (up === dir) return path.resolve(".")
    dir = up
  }
})

// ---------------------------------------------------------------- deploy cloudflare

const cloudflare = Command.make("cloudflare", {
  name: Flag.String("name").pipe(Flag.withMetavar("name"), Flag.withDescription("the Worker's name (default: wrangler.jsonc's, else package.json's name)"), Flag.optional),
  entry: entryFlag,
  dryRun: Flag.Boolean("dry-run").pipe(Flag.withDescription("build the entry, bundle and config; upload nothing"), Flag.withoutNegation, Flag.withDefault(false)),
  outdir: Flag.String("outdir").pipe(Flag.withMetavar("dir"), Flag.withDescription("where --dry-run writes (default: .shem/deploy/cloudflare/dry-run)"), Flag.optional),
  temporary: Flag.Boolean("temporary").pipe(Flag.withDescription("deploy to a temporary account, no sign-in needed; claim it within 60 minutes"), Flag.withoutNegation, Flag.withDefault(false)),
  yes: yesFlag
}, (o) => Effect.gen(function* () {
  const shared = yield* root
  yield* refuseShared(shared, "cloudflare")
  if (Option.isSome(o.outdir) && !o.dryRun) return yield* mistake("--outdir is where --dry-run writes: give --dry-run with it")
  if (o.dryRun && o.temporary) return yield* mistake("--dry-run uploads nothing, so --temporary has nothing to claim: give one of them")
  if (Option.isSome(o.entry) && Option.isSome(shared.app)) return yield* mistake("--entry and --app are two sources of the Worker: give one (--entry deploys your entry; --app generates one from the module)")
  const stdio = yield* Stdio.Stdio
  const terminal = yield* stdio.stdinIsTerminal
  if (!o.dryRun && !o.yes && !terminal) return yield* mistake("deploy cloudflare uploads to Cloudflare: give --yes to deploy (off a terminal there is no prompt)")
  const project = yield* projectDir
  const find = yield* Deployers
  const deployer = yield* step(() => find(project))
  const plan = yield* step(() => deployer.prepare({
    project, dryRun: o.dryRun, temporary: o.temporary,
    ...(Option.isSome(o.name) ? { name: o.name.value } : {}), ...(Option.isSome(o.outdir) ? { outdir: o.outdir.value } : {}),
    ...(Option.isSome(o.entry) ? { entry: o.entry.value } : {})
  }))
  // (the module, unless an entry is given: one that includes its provider is refused, the Worker supplying its own)
  let module: string | undefined
  if (Option.isNone(o.entry) && !plan.ownEntry) {
    const located = yield* locatedApplicationOf(shared.app)
    if (Option.isNone(located)) return yield* mistake(`deploy cloudflare generates the Worker from the application's module: ${NO_MODULE.replace(/^no application module: /, "").replace(/ \(or call a deployment with --url\)$/, "")}, or give --entry <file>`)
    if (Option.isNone(located.value.path)) return yield* mistake("deploy cloudflare bundles the application's module file: give --app <module>")
    module = located.value.path.value
    const own = yield* includesProviderOf(located.value.app[appKey].layer as never)
    if (own === true) return yield* mistake("this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), so the Worker supplies its own")
  }
  if (plan.ownEntry) yield* say("note", `note: ${plan.configFile}'s main is not the generated bundle, so it is taken as your own entry and deployed as it is`)
  let account: string | undefined
  if (!o.dryRun && !o.temporary) {
    const who = yield* step(() => deployer.account(plan))
    if (!who.loggedIn) {
      yield* say("failed", "Wrangler is not signed in: run wrangler login, or set CLOUDFLARE_API_TOKEN (or deploy to a temporary account with --temporary)")
      return yield* new Done({ code: 4 })
    }
    account = who.account
  }
  if (!o.dryRun && !o.yes)
    yield* confirm(`deploy ${plan.name} to ${o.temporary ? "a temporary Cloudflare account" : `Cloudflare (account ${account ?? "unknown"})`}${plan.configNew ? `, writing a new ${plan.configFile}` : ""}?`)
  const services = yield* Effect.context<never>()
  const json = yield* JsonMessages
  const sayNow = (line: string) => Effect.runSyncWith(services)(Console.error(line))
  if (!plan.ownEntry) {
    yield* say("step", `building the Worker from ${module ?? Option.getOrElse(o.entry, () => "")} in .shem/deploy/cloudflare/`)
    yield* step(() => deployer.build(plan, { ...(module === undefined ? {} : { module }), note: (line) => sayNow(lineOf(json, "note", `note: ${line}`)) }))
    if (plan.configNew) yield* say("step", `wrote ${plan.configFile}`)
  }
  if (Option.isNone(o.entry) && !plan.ownEntry)
    yield* say("note", "warning: the Worker serves the application's routes to anyone with its URL (the generated entry verifies no request)")
  yield* say("step", `running wrangler deploy${o.dryRun ? " --dry-run" : o.temporary ? " --temporary" : ""}`)
  // (Wrangler's own output, on stderr line by line as it comes: stdout is only the result)
  let pending = ""
  const output = (text: string) => {
    const lines = (pending + text).split("\n")
    pending = lines.pop()!
    for (const l of lines) sayNow(l)
  }
  const deployed = yield* step(() => deployer.deploy(plan, { output, interactive: terminal && !o.dryRun })).pipe(
    Effect.ensuring(Effect.suspend(() => pending === "" ? Effect.void : Console.error(pending))))
  if (o.dryRun) {
    const outdir = plan.outdir!
    return yield* (shared.json ? printJson({ provider: "cloudflare", dryRun: true, outdir, config: plan.configFile, writes: plan.writes }) : Console.log(outdir))
  }
  if (deployed.url === undefined) yield* say("note", "note: Wrangler reported no URL (is workers_dev off in the config?)")
  if (deployed.claimUrl !== undefined) yield* say("step", `claim the Worker at ${deployed.claimUrl}${deployed.expires === undefined ? " within 60 minutes" : ` before ${deployed.expires}`}`)
  if (Option.isSome(shared.target) && deployed.url !== undefined) {
    const file = yield* recordDeployment(shared.target.value, { url: deployed.url, provider: "cloudflare" })
    yield* say("step", `recorded in target "${shared.target.value}" (${file})`)
  }
  if (shared.json) return yield* printJson({ provider: "cloudflare", name: plan.name, url: deployed.url ?? null,
    ...(deployed.version === undefined ? {} : { version: deployed.version }), temporary: o.temporary,
    ...(deployed.claimUrl === undefined ? {} : { claimUrl: deployed.claimUrl }), ...(deployed.expires === undefined ? {} : { expires: deployed.expires }) })
  if (deployed.url !== undefined) yield* Console.log(deployed.url)
})).pipe(
  Command.withDescription("deploy the application to Cloudflare as a Worker (wrangler deploy); print its URL"),
  Command.withExamples([
    { command: "shem deploy cloudflare --yes", description: "deploy, then call it with --url <the printed URL>" },
    { command: "shem deploy cloudflare --yes --json", description: "as JSON, for a script: {\"provider\", \"name\", \"url\", \"version\", \"temporary\"}" },
    { command: "shem deploy cloudflare --dry-run", description: "build the entry, bundle and config; print where" },
    { command: "shem deploy cloudflare --temporary --yes", description: "deploy without an account; claim it within 60 minutes" }
  ]))

// ---------------------------------------------------------------- deploy golem

/** How shem-golem's deploy library is found: `shem-golem/deploy`, resolved from the project's folder and imported. A
 *  test gives its own. Rejects with an Error whose `exitCode` is 2. */
export const GolemDeployers = Context.Reference<(from: string) => Promise<GolemDeployer>>("shem/cli/GolemDeployers", {
  defaultValue: () => async (from) => {
    const require = createRequire(join(from, "shem-cli.js"))
    let resolved: string
    try { resolved = require.resolve("shem-golem/deploy") }
    catch {
      let installed = true
      try { require.resolve("shem-golem/local") } catch { installed = false }
      throw Object.assign(new Error(installed ? "this shem-golem has no deploy library (shem-golem/deploy): install a shem-golem that has"
        : "the shem-golem package is not installed in the project: deploy golem runs its deploy (npm install shem-golem)"), { exitCode: 2 })
    }
    const m = await import(pathToFileURL(resolved).href) as Partial<GolemDeployer>
    if (typeof m.deploy !== "function") throw Object.assign(new Error(`${resolved} exports no deploy: install a shem-golem that has`), { exitCode: 2 })
    return m as GolemDeployer
  }
})
/** shem-golem's deploy, called in process: each line it says (Golem's own included) given to `line` as it comes.
 *  Interrupted, it is stopped as a SIGINT stops `npm run deploy` (it switches forward, deletes its throwaway agents and
 *  says which deployment is current), and the interruption waits for that. */
const deployWith = (deployer: GolemDeployer, options: { args: ReadonlyArray<string>; skipAgentUpdates: boolean; drainBound?: number | undefined; cwd: string }, line: (line: string) => void) =>
  Effect.callback<GolemDeployResult>((resume) => {
    const stop = new AbortController()
    // (golem.yaml gives the agents SHEM_GOLEM_AGENT_API_URL as their REST API's URL, the local server's by default)
    const env = { ...process.env, SHEM_GOLEM_AGENT_API_URL: process.env.SHEM_GOLEM_AGENT_API_URL ?? "http://localhost:9881" }
    const running = deployer.deploy({ ...options, env, out: line, err: line, golemOutput: line, signal: stop.signal })
      .then((r) => { resume(Effect.succeed(r)); return r }, (e: unknown) => { resume(Effect.die(e)); return undefined })
    return Effect.promise(() => { stop.abort("SIGINT"); return running })
  })

/** shem-golem's generator (`shem-golem/generate`): the project's golem.yaml, and `.shem/deploy/golem/` from the module
 *  or an `--entry`. A step that cannot go on rejects with an Error whose `exitCode` says how the command ends. */
export interface GolemGenerator {
  readonly appNameOf: (name: string | undefined) => string
  readonly componentOf: (app: string) => string
  readonly golemYaml: (app: string) => string
  readonly generate: (o: { project: string; module?: string; entry?: string; actors?: ReadonlyArray<unknown>; component: string }) => Promise<{ readonly dir: string; readonly manifest: string }>
}
/** How the generator is found: shem-golem resolved from the project's folder. A test gives its own. */
export const GolemGenerators = Context.Reference<(from: string) => Promise<GolemGenerator>>("shem/cli/GolemGenerators", {
  defaultValue: () => async (from) => {
    let resolved: string
    try { resolved = createRequire(join(from, "shem-cli.js")).resolve("shem-golem/generate") }
    catch { throw Object.assign(new Error("the shem-golem package is not installed in the project, or has no generator: deploy golem generates the component with it (npm install shem-golem)"), { exitCode: 2 }) }
    const m = await import(pathToFileURL(resolved).href) as Partial<GolemGenerator>
    if (typeof m.generate !== "function" || typeof m.golemYaml !== "function") throw new Error(`${resolved} exports no generator`)
    return m as GolemGenerator
  }
})
/** Where the generated component goes, in the project (shem-golem's `GENERATED`). */
export const GENERATED_GOLEM = ".shem/deploy/golem"
/** The components of a golem.yaml whose folder is the generated one (`dir: .shem/deploy/golem`). */
export const generatedComponents = (text: string, generated: string): Array<string> => {
  const y = readYaml(text) as { readonly components?: Readonly<Record<string, { readonly dir?: unknown }>> } | null
  const want = generated.split("\\").join("/").replace(/\/+$/, "")
  return Object.entries(y?.components ?? {}).filter(([, c]) => typeof c?.dir === "string" && c.dir.split("\\").join("/").replace(/^\.\//, "").replace(/\/+$/, "") === want).map(([name]) => name)
}

const GOLEM_INSTALL = "install it: https://learn.golem.cloud/quickstart"
/** The `golem` CLI's version, else a usage mistake: missing, or a version shem-golem does not support. */
export const golemCli = Effect.gen(function* () {
  const r = yield* Effect.sync(() => spawnSync("golem", ["--version"], { encoding: "utf8", timeout: 30_000 }))
  if (r.error !== undefined)
    return yield* mistake((r.error as { code?: string }).code === "ENOENT" ? `the golem CLI is not installed: deploy golem runs golem deploy (${GOLEM_INSTALL})` : `the golem CLI does not run: ${firstLine(r.error)}`)
  const version = golemVersionOf(`${r.stdout ?? ""} ${r.stderr ?? ""}`)
  if (version === undefined || !supportedGolem(version))
    return yield* mistake(`golem ${version ?? "of an unknown version"} is not supported: deploy golem needs Golem ${SUPPORTED_GOLEM} (${GOLEM_INSTALL})`)
  return version
})

/** Whether anything answers HTTP at `url` (any status): a server there. */
export const answers = (url: string) => Effect.tryPromise(() => fetch(url, { signal: AbortSignal.timeout(5_000) })).pipe(Effect.as(true), Effect.orElseSucceed(() => false))

/** A command run in `cwd`, each line of its stdout and stderr given to `out` and `err` as it comes: its exit code (130
 *  when stopped by SIGINT, 127 when it did not start). Interrupted, it is sent SIGINT. */
const runLines = (command: string, args: ReadonlyArray<string>, cwd: string, out: (line: string) => void, err: (line: string) => void) =>
  Effect.callback<number>((resume) => {
    // (golem.yaml gives the agents SHEM_GOLEM_AGENT_API_URL as their REST API's URL, the local server's by default, as
    // shem-golem's deploy sets it: `golem deploy --plan` reads the manifest too)
    const env = { ...process.env, SHEM_GOLEM_AGENT_API_URL: process.env.SHEM_GOLEM_AGENT_API_URL ?? "http://localhost:9881" }
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    const lines = (on: (line: string) => void) => {
      let pending = ""
      return {
        data: (b: Buffer) => { const all = (pending + b.toString("utf8")).split("\n"); pending = all.pop()!; for (const l of all) on(l) },
        end: () => { if (pending !== "") on(pending); pending = "" }
      }
    }
    const o = lines(out), e = lines(err)
    child.stdout.on("data", o.data)
    child.stderr.on("data", e.data)
    child.on("error", (x) => { e.end(); err(`${command} did not start: ${firstLine(x)}`); resume(Effect.succeed(127)) })
    child.on("close", (code, signal) => { o.end(); e.end(); resume(Effect.succeed(code ?? (signal === "SIGINT" ? 130 : 1))) })
    return Effect.sync(() => { child.kill("SIGINT") })
  })

/** `localServer` of golem.yaml's includes (a throwaway server's ports, as shem-golem's scripts/golem-server.mjs writes
 *  them), merged over the manifest's: patterns of one file name, `*` its only wildcard. */
export const includedLocalServer = (project: string, patterns: ReadonlyArray<string>): Record<string, unknown> => {
  const merged: Record<string, unknown> = {}
  for (const pattern of patterns) {
    const dir = join(project, dirname(pattern))
    const re = new RegExp(`^${pattern.split("/").pop()!.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`)
    let names: ReadonlyArray<string> = []
    try { names = readdirSync(dir).filter((n) => re.test(n)).sort() } catch { names = [] }
    for (const n of names) {
      const y = readYaml(readFileSync(join(dir, n), "utf8"))
      const local = y !== null && typeof y === "object" && !Array.isArray(y) ? (y as Record<string, unknown>).localServer : undefined
      if (local !== null && typeof local === "object") Object.assign(merged, local)
    }
  }
  return merged
}

/** What a failed Golem command or deploy said. */
interface Failed { readonly unreachable: boolean; readonly unauthorized: boolean; readonly didNotStart?: string | undefined; readonly forward?: string | undefined }
/** A Golem command that failed, ended: 3 a server not reached or an application that did not start, 4 credentials
 *  refused, else 1 (with the command that switches forward, when the earlier deployment is still current). */
const golemFailed = (report: Failed, code: number, what: string) => Effect.gen(function* () {
  if (report.didNotStart !== undefined) {
    yield* say("failed", `the application did not start on Golem: ${report.didNotStart.replace(/^the application did not start: /, "")}${report.forward === undefined ? "" : ` (the earlier deployment is still current; ${report.forward} switches to the new one)`}`)
    return yield* new Done({ code: 3 })
  }
  if (report.unreachable) {
    yield* say("unreachable", "the Golem server was not reached: start the local one with golem server run, or check the environment's server")
    return yield* new Done({ code: 3 })
  }
  if (report.unauthorized) {
    yield* say("failed", "Golem refused the credentials: sign in with the profile the environment uses (golem profile), or check its token")
    return yield* new Done({ code: 4 })
  }
  if (report.forward !== undefined) {
    yield* say("failed", `the earlier deployment is still current: switch to the new one with ${report.forward}`)
    return yield* new Done({ code: 1 })
  }
  yield* say("failed", `${what} failed (exit ${code}): its reason is above`)
  return yield* new Done({ code: 1 })
})

const golem = Command.make("golem", {
  local: Flag.Boolean("local").pipe(Flag.withAlias("L"), Flag.withDescription("Golem's local environment"), Flag.withoutNegation, Flag.withDefault(false)),
  cloud: Flag.Boolean("cloud").pipe(Flag.withAlias("C"), Flag.withDescription("Golem's cloud environment"), Flag.withoutNegation, Flag.withDefault(false)),
  environment: Flag.String("environment").pipe(Flag.withAlias("E"), Flag.withMetavar("env"), Flag.withDescription("a named environment of golem.yaml"), Flag.optional),
  plan: Flag.Boolean("plan").pipe(Flag.withDescription("say what would change (golem deploy --plan); change nothing"), Flag.withoutNegation, Flag.withDefault(false)),
  skipAgentUpdates: Flag.Boolean("skip-agent-updates").pipe(Flag.withDescription("leave Shem's agents on their revisions"), Flag.withoutNegation, Flag.withDefault(false)),
  drainBound: Flag.Int("drain-bound").pipe(Flag.withMetavar("s"), Flag.withDescription("across a change of Shem's protocol, how long the work in flight may take to end, its callers answered 503 Deploying meanwhile (default 120)"), Flag.optional),
  entry: Flag.String("entry").pipe(Flag.withMetavar("file"),
    Flag.withDescription("an agent entry you wrote, deployed instead of one generated from the module"), Flag.optional),
  yes: yesFlag
}, (o) => Effect.gen(function* () {
  const shared = yield* root
  yield* refuseShared(shared, "golem")
  const picked = [o.local ? "-L" : undefined, o.cloud ? "-C" : undefined, Option.isSome(o.environment) ? "-E" : undefined].filter((f) => f !== undefined)
  if (picked.length > 1) return yield* mistake(`-L, -C and -E each pick Golem's environment: give one (${picked.join(", ")} given)`)
  if (o.plan && o.skipAgentUpdates) return yield* mistake("--plan moves no agents, so --skip-agent-updates has nothing to skip: give one of them")
  if (o.plan && Option.isSome(o.drainBound)) return yield* mistake("--plan drains nothing, so --drain-bound has nothing to bound: give one of them")
  if (Option.isSome(o.drainBound) && !(o.drainBound.value > 0)) return yield* mistake(`--drain-bound takes a number of seconds, more than 0 (${o.drainBound.value} given)`)
  if (Option.isSome(o.entry) && Option.isSome(shared.app)) return yield* mistake("--entry and --app are two sources of the component: give one (--entry deploys your entry; --app generates one from the module)")
  const stdio = yield* Stdio.Stdio
  const terminal = yield* stdio.stdinIsTerminal
  if (!o.plan && !o.yes && !terminal) return yield* mistake("deploy golem deploys to Golem: give --yes to deploy (off a terminal there is no prompt)")
  const project = yield* projectDir
  const manifestFile = join(project, "golem.yaml")
  // (the module, unless an entry is given: one that includes its provider is refused, the component supplying its own)
  const located = Option.isSome(o.entry) ? Option.none() : yield* locatedApplicationOf(shared.app)
  if (Option.isSome(located) && (yield* includesProviderOf(located.value.app[appKey].layer as never)) === true)
    return yield* mistake("this module's Layer includes its provider; leave it out, Cli.app(definitions, implementations), so the Golem component supplies its own")
  const modulePath = Option.flatMap(located, (l) => l.path)
  const generators = yield* GolemGenerators
  if (!existsSync(manifestFile)) {
    if (Option.isNone(o.entry) && Option.isNone(modulePath))
      return yield* mistake(`deploy golem generates the component from the application's module, and none is found (${NO_MODULE.replace(/^no application module: /, "").replace(/ \(or call a deployment with --url\)$/, "")}): give --app <module> or --entry <file>, or write a golem.yaml whose components you deploy`)
    const gen = yield* step(() => generators(project))
    let name: string | undefined
    try { name = (JSON.parse(readFileSync(join(project, "package.json"), "utf8")) as { name?: string }).name } catch { name = undefined }
    yield* Effect.sync(() => writeFileSync(manifestFile, gen.golemYaml(gen.appNameOf(name))))
    yield* say("step", `wrote ${manifestFile} (once: it is yours from now on, and deploy golem only reads it)`)
  }
  const manifestText = readFileSync(manifestFile, "utf8")
  // (the component deployed: generated into .shem/deploy/golem/ when golem.yaml names that folder as a component's,
  // else the components golem.yaml declares, their entries the user's)
  const generated = generatedComponents(manifestText, GENERATED_GOLEM)
  if (generated.length > 1) return yield* mistake(`${manifestFile} names ${GENERATED_GOLEM} as the folder of more than one component (${generated.join(", ")}): deploy golem generates one component there`)
  const component = generated[0]
  if (component === undefined && Option.isSome(o.entry))
    return yield* mistake(`--entry deploys your entry as the component generated in ${GENERATED_GOLEM}, and ${manifestFile} names no component with that dir: add one (dir: ${GENERATED_GOLEM}, templates: effect), or leave out --entry to deploy the components golem.yaml declares`)
  if (component !== undefined && Option.isNone(o.entry) && Option.isNone(modulePath))
    return yield* mistake(`${manifestFile}'s component ${component} is generated from the application's module, and none is found (${NO_MODULE.replace(/^no application module: /, "").replace(/ \(or call a deployment with --url\)$/, "")}): give --app <module> or --entry <file>`)
  const manifest = manifestOf(manifestText)
  if (!servesRouter(manifest)) return yield* mistake(`${manifestFile} serves no Shem router: add the agent ${ROUTER} to an HTTP API deployment (httpApi.deployments.<env>, its agents)`)
  const env = environmentOf(manifest, o.local ? "local" : o.cloud ? "cloud" : Option.getOrUndefined(o.environment))
  if (typeof env === "string") return yield* mistake(env)
  const local = { ...manifest.localServer, ...includedLocalServer(project, manifest.includes) }
  const router = routerUrlOf({ ...manifest, localServer: local as GolemManifest["localServer"] }, env)
  if (!o.plan && "missing" in router) return yield* mistake(router.missing)
  yield* golemCli
  if (env.server === "local") {
    const api = (process.env.GOLEM_BUILTIN_LOCAL_URL ?? `http://localhost:${typeof local.routerPort === "number" ? local.routerPort : 9881}`).replace(/\/+$/, "")
    if (!(yield* answers(`${api}/healthcheck`))) {
      yield* say("unreachable", `no Golem server answers at ${api}: start the local one with golem server run`)
      return yield* new Done({ code: 3 })
    }
  }
  // (the generated component: .shem/deploy/golem/, the Golem application deployed, rooted there: `-A` its golem.yaml)
  let cwd = project
  const manifestFlag: Array<string> = []
  if (component !== undefined) {
    const gen = yield* step(() => generators(project))
    const actors = Option.isSome(located) ? yield* actorsOf(located.value.app[appKey].layer as never) : []
    yield* say("step", `generating the component ${component} from ${Option.isSome(o.entry) ? `--entry ${o.entry.value}` : Option.getOrElse(modulePath, () => "the module")} in ${GENERATED_GOLEM}/`)
    const made = yield* step(() => gen.generate({ project, component, actors,
      ...(Option.isSome(o.entry) ? { entry: o.entry.value } : { module: Option.getOrElse(modulePath, () => "") }) }))
    if (Option.isSome(o.entry)) yield* say("note", "note: with --entry no permission cards are generated: your entry's agents get Golem's default cards")
    cwd = made.dir
    manifestFlag.push("-A", made.manifest)
  }
  const where = [...manifestFlag, ...(o.local ? ["-L"] : o.cloud ? ["-C"] : Option.isSome(o.environment) ? ["-E", o.environment.value] : [])]
  const services = yield* Effect.context<never>()
  const sayNow = (line: string) => Effect.runSyncWith(services)(Console.error(line))
  // ---- --plan: Golem's plan, as Golem prints it (its JSON inside {"provider","plan"} with --json)
  if (o.plan) {
    const printed: Array<string> = []
    const said = { unreachable: false, unauthorized: false }
    yield* say("step", `running golem deploy --plan${where.length > 0 ? ` ${where.join(" ")}` : ""} (the ${env.name} environment): nothing is uploaded, switched or moved`)
    const code = yield* runLines("golem", [...(shared.json ? ["--format", "json"] : []), "deploy", "--plan", ...where], cwd,
      (line) => { if (shared.json) printed.push(line); else Effect.runSyncWith(services)(Console.log(line)) },
      (line) => { const s = golemSays(line); if (s !== undefined) said[s] = true; sayNow(line) })
    if (code !== 0) return yield* golemFailed(said, code, "golem deploy --plan")
    if (!shared.json) return
    const text = printed.join("\n").trim()
    let plan: unknown = text
    try { plan = JSON.parse(text.slice(Math.max(0, text.search(/[[{]/)))) } catch { plan = text }
    return yield* printJson({ provider: "golem", plan } as never)
  }
  // ---- the deploy: shem-golem's library
  const find = yield* GolemDeployers
  const deployer = yield* step(() => find(project))
  if (!o.yes) yield* confirm(`deploy ${manifest.app ?? "the application"} (${manifestFile}) to Golem's ${env.name} environment${o.skipAgentUpdates ? ", leaving Shem's agents on their revisions" : ""}?`)
  if (env.server !== "local" && (process.env.SHEM_GOLEM_API_URL === undefined || process.env.SHEM_GOLEM_API_TOKEN === undefined))
    yield* say("note", `note: SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN are not both set: the deploy holds traffic and moves agents through Golem's REST API, the local server's by default; set them to the ${env.name} environment's server and a token of yours (the components' helper-agent cleanup needs the same, in golem.yaml's env)`)
  yield* say("step", `deploying to the ${env.name} environment with shem-golem's deploy (golem deploy${where.length > 0 ? ` ${where.join(" ")}` : ""}): it holds traffic until each changed component's new revision has loaded, then moves Shem's agents to it${o.skipAgentUpdates ? " (not: --skip-agent-updates)" : ""}`)
  yield* say("note", "note: loading a new revision can take minutes on Golem 1.6 (on macOS): the deploy waits for it, its steps below")
  const report = yield* deployWith(deployer, { args: where, skipAgentUpdates: o.skipAgentUpdates, ...(Option.isSome(o.drainBound) ? { drainBound: o.drainBound.value * 1000 } : {}), cwd }, sayNow)
  const { code, failure } = report
  if (code === 130 || failure?.kind === "stopped") {
    yield* say("failed", "stopped: the deploy said above which deployment is current")
    return yield* new Done({ code: 130 })
  }
  // (ticket 108: the build left a Golem Effect SDK this Shem does not support; nothing deployed)
  if (failure?.kind === "unsupported-sdk") return yield* mistake(failure.message)
  // (decision 670: golem.yaml gives the environment no default for the deploy gate's secret; nothing deployed)
  if (failure?.kind === "gate-default-missing") return yield* mistake(failure.message)
  // (deployed: the deploy ended well, or its only failure was agents it could not move, the deployment current)
  const deployed = code === 0 || failure?.kind === "agents-left" || (report.agents.failed.length > 0 && report.components.length > 0)
  if (!deployed) return yield* golemFailed({ unreachable: failure?.kind === "unreachable", unauthorized: failure?.kind === "unauthorized",
    didNotStart: failure?.kind === "did-not-start" ? failure.message : undefined, forward: report.forward }, code, "shem-golem's deploy")
  const skipped = o.skipAgentUpdates || report.agents.skipped
  const url = "url" in router ? router.url : null
  if (Option.isSome(shared.target) && url !== null) {
    const file = yield* recordDeployment(shared.target.value, { url, provider: "golem" })
    yield* say("step", `recorded in target "${shared.target.value}" (${file})`)
  }
  const failed = report.agents.failed
  if (shared.json) yield* printJson({ provider: "golem", environment: env.name, url, deployment: report.deployment, components: report.components,
    agents: { moved: skipped ? 0 : report.agents.moved, skipped, failed }, held: report.held, ...(report.window === undefined ? {} : { window: report.window }) } as never)
  else if (url !== null) yield* Console.log(url)
  if (failed.length > 0) {
    for (const f of failed) yield* say("failed", `left on its old code: ${f.component} ${f.agent}${f.reason === "" ? "" : `: ${f.reason}`}`)
    yield* say("failed", `the deployment is current, but ${failed.length} Shem agent${failed.length === 1 ? " was" : "s were"} not moved to the new code (above)`)
    return yield* new Done({ code: 1 })
  }
})).pipe(
  Command.withDescription("deploy the application to Golem (the components golem.yaml declares), loading the new code before traffic reaches it and moving Shem's agents to it; print the router's URL"),
  Command.withExamples([
    { command: "shem deploy golem -L --yes", description: "deploy to the local server, then call it with --url <the printed URL>" },
    { command: "shem deploy golem -L --yes --json", description: "as JSON: {\"provider\", \"environment\", \"url\", \"deployment\", \"components\", \"agents\", \"held\"}" },
    { command: "shem deploy golem -L --plan", description: "what would change (golem deploy --plan); nothing changes" }
  ]))

// ---------------------------------------------------------------- deploy

const PLATFORMS = ["cloudflare", "golem"] as const
/** The providers with no platform to deploy to: `serve` runs them. */
const SERVED = ["memory", "sqlite", "cluster", "cloudflare-local", "golem-local"]

export const deploy = Command.make("deploy", {
  platform: Argument.String("platform").pipe(Argument.withDescription("cloudflare or golem"), Argument.optional)
}, ({ platform }) => Effect.gen(function* () {
  if (Option.isNone(platform)) return yield* mistake(`deploy needs a platform: shem deploy cloudflare (or golem)`)
  const p = platform.value
  if (p === "cluster")
    return yield* mistake("cluster has no platform to deploy to: start shem-cluster's runner processes where you run Node, as shem serve runs memory and sqlite, and call one with --url")
  if (SERVED.includes(p) || p.startsWith("sqlite:"))
    return yield* mistake(`${p} has no platform to deploy to: run it with shem serve --provider ${p}, and call it with --url`)
  const meant = closest(p, PLATFORMS)
  return yield* mistake(`${JSON.stringify(p)} is no platform to deploy to: ${PLATFORMS.join(", ")}${meant ? `; did you mean ${meant}?` : ""}`)
})).pipe(
  Command.withDescription("deploy the application to a platform: cloudflare or golem; print its URL"),
  Command.withSubcommands([cloudflare, golem]))
