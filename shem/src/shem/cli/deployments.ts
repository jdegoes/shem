/**
 * `shem deployments <platform>` (ticket 77): the deployments a platform keeps of the application, newest first, the
 * current one marked. `deployments cloudflare` reads `wrangler deployments list --json` through shem-cloudflare's
 * deployer (`deployments`), as `deploy cloudflare` deploys through it; `deployments golem` reads the environment's
 * deployments from Golem's REST API through shem-golem's deploy library (`deployments`), as `deploy golem` deploys
 * through it. Neither it nor `rollback` reads the module: the platform word and its config are enough.
 *
 * Shared with `rollback` (rollback.ts): the platform word's refusals, the shared flags refused, and the deployer's
 * history found.
 */
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { answers, type CloudflareDeployer, type CloudflareDeployment, Deployers, GENERATED_GOLEM, generatedComponents, GolemDeployers, golemCli, includedLocalServer, projectDir, step } from "./deploy.js"
import { closest, Done, firstLine, mistake, say } from "./errors.js"
import { environmentOf, type GolemDeployer, type GolemHistory, manifestOf } from "./golem-deploy.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"

// ---------------------------------------------------------------- shared with rollback

const PLATFORMS = ["cloudflare", "golem"] as const
/** The providers with no platform, so no deployments: `serve` runs them. */
const SERVED = ["memory", "sqlite", "cluster", "cloudflare-local", "golem-local"]

/**
 * The parent command's handler: `command` given no platform word, or a word that is none (memory, SQLite, Cluster
 * and the local providers have no deployments: `shem serve` runs them), a usage mistake naming the cause. `verb`:
 * what the command does with deployments ("list", "roll back").
 */
export const platformWord = (command: string, verb: string) => ({ platform }: { readonly platform: Option.Option<string> }) => Effect.gen(function* () {
  if (Option.isNone(platform)) return yield* mistake(`${command} needs a platform: shem ${command} cloudflare (or golem)`)
  const p = platform.value
  if (SERVED.includes(p) || p.startsWith("sqlite:"))
    return yield* mistake(`${p} has no deployments to ${verb}: it runs where you start it, with shem serve --provider ${p}`)
  const meant = closest(p, PLATFORMS)
  return yield* mistake(`${JSON.stringify(p)} is no platform with deployments: ${PLATFORMS.join(", ")}${meant ? `; did you mean ${meant}?` : ""}`)
})
export const platformArgument = (platforms: string) => Argument.String("platform").pipe(Argument.withDescription(platforms), Argument.optional)

/** The shared flags these commands refuse: they call no application and read no module; the platform is the word. */
export const refuseShared = (command: string, platform: "cloudflare" | "golem" = "cloudflare") => Effect.gen(function* () {
  const shared = yield* root
  if (Option.isSome(shared.url)) return yield* mistake(`${command} calls no application, so it takes no --url: it asks the platform`)
  if (shared.header.length > 0) return yield* mistake(`${command} calls no application, so it takes no --header`)
  if (Option.isSome(shared.provider)) return yield* mistake(`${command} asks the platform its word names, so it takes no --provider`)
  if (Option.isSome(shared.golemServer)) return yield* mistake(`${command} takes no --golem-server`)
  if (Option.isSome(shared.app)) return yield* mistake(platform === "golem" ? `${command} reads no module, so it takes no --app: golem.yaml names the application`
    : `${command} reads no module, so it takes no --app: the platform's config names the Worker (or give --name)`)
  if (Option.isSome(shared.target)) return yield* mistake(platform === "golem" ? `${command} takes no --target: give the environment (-L, -C or -E)` : `${command} takes no --target: give the Worker's --name`)
  return shared
})

/** shem-cloudflare's deployer, found from the project's folder, with its history (an older one has none). */
export const historyOf = Effect.gen(function* () {
  const project = yield* projectDir
  const find = yield* Deployers
  const deployer = yield* step(() => find(project))
  if (typeof deployer.deployments !== "function" || typeof deployer.rollback !== "function")
    return yield* mistake("the project's shem-cloudflare is older than this shem and keeps no deployments: update it (npm install shem-cloudflare)")
  return { project, deployer: deployer as Required<CloudflareDeployer> }
})

/** A deployment as one line: id, when, `current` on the current one, its message. */
export const deploymentLine = (d: CloudflareDeployment): string =>
  [d.id, d.created, d.current ? "current" : "       ", d.message ?? ""].join("  ").trimEnd()

// ---------------------------------------------------------------- deployments cloudflare

export const workerNameFlag = Flag.String("name").pipe(Flag.withMetavar("name"), Flag.withDescription("the Worker (default: wrangler.jsonc's, else package.json's name)"), Flag.optional)

const cloudflare = Command.make("cloudflare", { name: workerNameFlag }, (o) => Effect.gen(function* () {
  const shared = yield* refuseShared("deployments cloudflare")
  const { project, deployer } = yield* historyOf
  const listed = yield* step(() => deployer.deployments({ project, ...(Option.isSome(o.name) ? { name: o.name.value } : {}) }))
  if (shared.json) return yield* printJson(listed.deployments)
  for (const d of listed.deployments) yield* Console.log(deploymentLine(d))
})).pipe(
  Command.withDescription("list the Worker's deployments, newest first, the current one marked (wrangler deployments list)"),
  Command.withExamples([
    { command: "shem deployments cloudflare", description: "one line each: the version, when, current, the message" },
    { command: "shem deployments cloudflare --json", description: "as JSON: [{\"id\", \"created\", \"current\", \"message\"}, ...]" }
  ]))

// ---------------------------------------------------------------- deployments golem

/** A Golem deployment as `deployments golem` prints it: its revision as the id, when Golem says it, `current`, its
 *  version label as the message, and each component's revision in it. */
export interface GolemListed { readonly id: string; readonly created: string | null; readonly current: boolean; readonly message: string | null; readonly revisions: ReadonlyArray<{ readonly name: string; readonly revision: number }> }
/** A deployment of shem-golem's history as `deployments golem` prints it. */
export const golemListed = (d: GolemHistory["deployments"][number], current: number | undefined): GolemListed =>
  ({ id: String(d.revision), created: d.created, current: d.revision === current, message: d.version, revisions: d.components.map((c) => ({ name: c.name, revision: c.revision })) })
/** A Golem deployment as one line: its revision, when (or -), `current` on the current one, its version label. */
const golemLine = (d: GolemListed): string => [d.id.padStart(4), d.created ?? "-", d.current ? "current" : "       ", d.message ?? ""].join("  ").trimEnd()

/** The flags that pick Golem's environment, as `deploy golem`'s. */
export const golemEnvironmentFlags = {
  local: Flag.Boolean("local").pipe(Flag.withAlias("L"), Flag.withDescription("Golem's local environment"), Flag.withoutNegation, Flag.withDefault(false)),
  cloud: Flag.Boolean("cloud").pipe(Flag.withAlias("C"), Flag.withDescription("Golem's cloud environment"), Flag.withoutNegation, Flag.withDefault(false)),
  environment: Flag.String("environment").pipe(Flag.withAlias("E"), Flag.withMetavar("env"), Flag.withDescription("a named environment of golem.yaml"), Flag.optional)
}

/**
 * What `deployments golem` and `rollback golem` share: the environment picked from golem.yaml, the server checked to
 * answer when local, the application's root (a generated component's in .shem/deploy/golem) and shem-golem's deploy
 * library found. `command` names the command in its mistakes.
 */
export const golemHistory = (command: string, o: { readonly local: boolean; readonly cloud: boolean; readonly environment: Option.Option<string> }) => Effect.gen(function* () {
  const picked = [o.local ? "-L" : undefined, o.cloud ? "-C" : undefined, Option.isSome(o.environment) ? "-E" : undefined].filter((f) => f !== undefined)
  if (picked.length > 1) return yield* mistake(`-L, -C and -E each pick Golem's environment: give one (${picked.join(", ")} given)`)
  const project = yield* projectDir
  const manifestFile = join(project, "golem.yaml")
  if (!existsSync(manifestFile)) return yield* mistake(`${command} reads the environment from golem.yaml, and ${project} has none (shem deploy golem writes it)`)
  const text = readFileSync(manifestFile, "utf8")
  const manifest = manifestOf(text)
  const env = environmentOf(manifest, o.local ? "local" : o.cloud ? "cloud" : Option.getOrUndefined(o.environment))
  if (typeof env === "string") return yield* mistake(env)
  yield* golemCli
  if (env.server === "local") {
    const local = { ...manifest.localServer, ...includedLocalServer(project, manifest.includes) }
    const api = (process.env.GOLEM_BUILTIN_LOCAL_URL ?? `http://localhost:${typeof local.routerPort === "number" ? local.routerPort : 9881}`).replace(/\/+$/, "")
    if (!(yield* answers(`${api}/healthcheck`))) {
      yield* say("unreachable", `no Golem server answers at ${api}: start the local one with golem server run`)
      return yield* new Done({ code: 3 })
    }
  }
  // (a generated component: its Golem application is rooted in .shem/deploy/golem, as deploy golem deploys it)
  const generated = join(project, GENERATED_GOLEM, "golem.yaml")
  const rooted = generatedComponents(text, GENERATED_GOLEM).length > 0 && existsSync(generated)
  const where = [...(rooted ? ["-A", generated] : []), ...(o.local ? ["-L"] : o.cloud ? ["-C"] : Option.isSome(o.environment) ? ["-E", o.environment.value] : [])]
  const find = yield* GolemDeployers
  const deployer: GolemDeployer = yield* step(() => find(project))
  return { env, where, cwd: rooted ? join(project, GENERATED_GOLEM) : project, deployer }
})

const golem = Command.make("golem", golemEnvironmentFlags, (o) => Effect.gen(function* () {
  const shared = yield* refuseShared("deployments golem", "golem")
  const { env, where, cwd, deployer } = yield* golemHistory("deployments golem", o)
  if (typeof deployer.deployments !== "function")
    return yield* mistake("the project's shem-golem is older than this shem and lists no deployments: update it (npm install shem-golem)")
  const listing = deployer.deployments as NonNullable<GolemDeployer["deployments"]>
  const read = yield* Effect.tryPromise({ try: () => listing({ args: where, cwd, env: process.env }), catch: (e) => e })
    .pipe(Effect.map((h) => ({ history: h, kind: undefined as string | undefined, why: "" })),
      Effect.catch((e) => Effect.succeed({ history: undefined, kind: String((e as { kind?: unknown })?.kind ?? "failed"), why: firstLine(e) })))
  if (read.history === undefined) {
    if (read.kind === "none") {
      yield* say("note", `note: nothing is deployed in Golem's ${env.name} environment yet (${read.why})`)
      if (shared.json) yield* printJson([])
      return
    }
    if (read.kind === "unreachable") {
      yield* say("unreachable", `the Golem server was not reached: ${read.why}; start the local one with golem server run, or check the environment's server`)
      return yield* new Done({ code: 3 })
    }
    if (read.kind === "unauthorized") {
      yield* say("failed", `Golem refused the credentials: ${read.why}; on the cloud set SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN to the environment's server and a token of yours`)
      return yield* new Done({ code: 4 })
    }
    yield* say("failed", `Golem's deployments could not be read: ${read.why}`)
    return yield* new Done({ code: 1 })
  }
  const listed = read.history.deployments.map((d) => golemListed(d, read.history!.current))
  if (shared.json) return yield* printJson(listed)
  for (const d of listed) yield* Console.log(golemLine(d))
})).pipe(
  Command.withDescription("list the Golem environment's deployments, newest first, the current one marked (Golem's REST API)"),
  Command.withExamples([
    { command: "shem deployments golem -L", description: "one line each: the deployment revision, when, current, its version label" },
    { command: "shem deployments golem -L --json", description: "as JSON: [{\"id\", \"created\", \"current\", \"message\", \"revisions\"}, ...]" }
  ]))

// ---------------------------------------------------------------- deployments

export const deployments = Command.make("deployments", { platform: platformArgument("cloudflare or golem") }, platformWord("deployments", "list")).pipe(
  Command.withDescription("list a platform's deployments of the application, newest first: cloudflare or golem"),
  Command.withSubcommands([cloudflare, golem]))
