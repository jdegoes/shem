/**
 * `shem deploy <platform>`: the application deployed with the platform's own deploy command, its URL printed for
 * `--url`. `deploy cloudflare` (ticket 75) generates a Worker from the module and runs `wrangler deploy`; the work is
 * shem-cloudflare's (`shem-cloudflare/deploy`, found in the project's dependencies as `--provider cloudflare-local`'s
 * launcher is), so `shem` holds no Cloudflare code. `deploy golem` is ticket 76's; `--entry` (an entry the user wrote,
 * deployed instead of a generated one) is shared with it.
 */
import { Console, Context, Effect, FileSystem, Option, Path, Stdio, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { appKey } from "./app.js"
import { closest, Done, firstLine, mistake } from "./errors.js"
import { locatedApplicationOf, NO_MODULE } from "./module.js"
import { printJson } from "./output.js"
import { includesProviderOf } from "./provider.js"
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
const step = <A>(f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (e) => e }).pipe(
  Effect.catch((e) => Effect.andThen(Console.error(`shem: ${firstLine(e)}`),
    Effect.fail(new Done({ code: typeof (e as { exitCode?: unknown })?.exitCode === "number" ? (e as { exitCode: number }).exitCode : 1 })))))

// ---------------------------------------------------------------- flags

/** `--entry <file>`: an entry the user wrote, deployed instead of one generated from the module (shared with `deploy
 *  golem`, ticket 76). */
export const entryFlag = Flag.String("entry").pipe(Flag.withMetavar("file"),
  Flag.withDescription("a Worker entry you wrote, deployed instead of one generated from the module"), Flag.optional)
export const yesFlag = Flag.Boolean("yes").pipe(Flag.withDescription("do not ask before deploying"), Flag.withoutNegation, Flag.withDefault(false))
export const jsonFlag = Flag.Boolean("json").pipe(Flag.withDescription("print the deployment as JSON"), Flag.withoutNegation, Flag.withDefault(false))

/** The shared flags a deploy refuses: it calls no application, and the platform supplies the provider. */
const refuseShared = (shared: { readonly url: Option.Option<string>; readonly header: ReadonlyArray<string>; readonly provider: Option.Option<string>; readonly golemServer: Option.Option<string> }, platform: string) => Effect.gen(function* () {
  if (Option.isSome(shared.url)) return yield* mistake("deploy calls no application, so it takes no --url: it prints the URL to use with --url")
  if (shared.header.length > 0) return yield* mistake("deploy calls no application, so it takes no --header")
  if (Option.isSome(shared.provider)) return yield* mistake(`deploy ${platform} runs the application on ${platform}'s own provider, so it takes no --provider`)
  if (Option.isSome(shared.golemServer)) return yield* mistake(`deploy ${platform} takes no --golem-server`)
})

/** Asked on a terminal (the question on stderr, the answer from stdin). */
const confirm = (question: string) => Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  yield* Console.error(`${question} [y/N]`)
  const line = yield* Stream.runHead(Stream.splitLines(Stream.decodeText(stdio.stdin))).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (!/^\s*y(es)?\s*$/i.test(Option.getOrElse(line, () => ""))) return yield* mistake("not confirmed: nothing deployed")
})

/** The project's folder: the nearest package.json's (walking up from the working folder), else the working folder. */
const projectDir = Effect.gen(function* () {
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
  yes: yesFlag,
  json: jsonFlag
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
  if (plan.ownEntry) yield* Console.error(`shem: note: ${plan.configFile}'s main is not the generated bundle, so it is taken as your own entry and deployed as it is`)
  let account: string | undefined
  if (!o.dryRun && !o.temporary) {
    const who = yield* step(() => deployer.account(plan))
    if (!who.loggedIn) {
      yield* Console.error("shem: Wrangler is not signed in: run wrangler login, or set CLOUDFLARE_API_TOKEN (or deploy to a temporary account with --temporary)")
      return yield* new Done({ code: 4 })
    }
    account = who.account
  }
  if (!o.dryRun && !o.yes)
    yield* confirm(`deploy ${plan.name} to ${o.temporary ? "a temporary Cloudflare account" : `Cloudflare (account ${account ?? "unknown"})`}${plan.configNew ? `, writing a new ${plan.configFile}` : ""}?`)
  const services = yield* Effect.context<never>()
  const say = (line: string) => Effect.runSyncWith(services)(Console.error(line))
  if (!plan.ownEntry) {
    yield* Console.error(`shem: building the Worker from ${module ?? Option.getOrElse(o.entry, () => "")} in .shem/deploy/cloudflare/`)
    yield* step(() => deployer.build(plan, { ...(module === undefined ? {} : { module }), note: (line) => say(`shem: note: ${line}`) }))
    if (plan.configNew) yield* Console.error(`shem: wrote ${plan.configFile}`)
  }
  if (Option.isNone(o.entry) && !plan.ownEntry)
    yield* Console.error("shem: warning: the Worker serves the application's routes to anyone with its URL (the generated entry verifies no request)")
  yield* Console.error(`shem: running wrangler deploy${o.dryRun ? " --dry-run" : o.temporary ? " --temporary" : ""}`)
  // (Wrangler's own output, on stderr line by line as it comes: stdout is only the result)
  let pending = ""
  const output = (text: string) => {
    const lines = (pending + text).split("\n")
    pending = lines.pop()!
    for (const l of lines) say(l)
  }
  const deployed = yield* step(() => deployer.deploy(plan, { output, interactive: terminal && !o.dryRun })).pipe(
    Effect.ensuring(Effect.suspend(() => pending === "" ? Effect.void : Console.error(pending))))
  if (o.dryRun) {
    const outdir = plan.outdir!
    return yield* (o.json ? printJson({ provider: "cloudflare", dryRun: true, outdir, config: plan.configFile, writes: plan.writes }) : Console.log(outdir))
  }
  if (deployed.url === undefined) yield* Console.error("shem: note: Wrangler reported no URL (is workers_dev off in the config?)")
  if (deployed.claimUrl !== undefined) yield* Console.error(`shem: claim the Worker at ${deployed.claimUrl}${deployed.expires === undefined ? " within 60 minutes" : ` before ${deployed.expires}`}`)
  if (Option.isSome(shared.target) && deployed.url !== undefined) {
    const file = yield* recordDeployment(shared.target.value, { url: deployed.url, provider: "cloudflare" })
    yield* Console.error(`shem: recorded in target "${shared.target.value}" (${file})`)
  }
  if (o.json) return yield* printJson({ provider: "cloudflare", name: plan.name, url: deployed.url ?? null,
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

// ---------------------------------------------------------------- deploy

const PLATFORMS = ["cloudflare", "golem"] as const
/** The providers with no platform to deploy to: `serve` runs them. */
const SERVED = ["memory", "sqlite", "cluster", "cloudflare-local", "golem-local"]

export const deploy = Command.make("deploy", {
  platform: Argument.String("platform").pipe(Argument.withDescription("cloudflare (golem: not yet)"), Argument.optional)
}, ({ platform }) => Effect.gen(function* () {
  if (Option.isNone(platform)) return yield* mistake(`deploy needs a platform: shem deploy cloudflare (or golem)`)
  const p = platform.value
  if (p === "golem") return yield* mistake("deploy golem is not available yet; shem deploy cloudflare is")
  if (p === "cluster")
    return yield* mistake("cluster has no platform to deploy to: start shem-cluster's runner processes where you run Node, as shem serve runs memory and sqlite, and call one with --url")
  if (SERVED.includes(p) || p.startsWith("sqlite:"))
    return yield* mistake(`${p} has no platform to deploy to: run it with shem serve --provider ${p}, and call it with --url`)
  const meant = closest(p, PLATFORMS)
  return yield* mistake(`${JSON.stringify(p)} is no platform to deploy to: ${PLATFORMS.join(", ")}${meant ? `; did you mean ${meant}?` : ""}`)
})).pipe(
  Command.withDescription("deploy the application to a platform: cloudflare (golem: not yet); print its URL"),
  Command.withSubcommands([cloudflare]))
