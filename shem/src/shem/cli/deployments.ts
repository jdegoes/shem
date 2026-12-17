/**
 * `shem deployments <platform>` (ticket 77): the deployments a platform keeps of the application, newest first, the
 * current one marked. `deployments cloudflare` reads `wrangler deployments list --json` through shem-cloudflare's
 * deployer (`deployments`), as `deploy cloudflare` deploys through it. Neither it nor `rollback` reads the module: the
 * platform word and its config are enough. `deployments golem` waits on ticket 13: it becomes a second subcommand here.
 *
 * Shared with `rollback` (rollback.ts): the platform word's refusals, the shared flags refused, and the deployer's
 * history found.
 */
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { type CloudflareDeployer, type CloudflareDeployment, Deployers, projectDir, step } from "./deploy.js"
import { closest, mistake } from "./errors.js"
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
  if (p === "golem") return yield* mistake(`${command} golem is not available yet; shem ${command} cloudflare is`)
  if (SERVED.includes(p) || p.startsWith("sqlite:"))
    return yield* mistake(`${p} has no deployments to ${verb}: it runs where you start it, with shem serve --provider ${p}`)
  const meant = closest(p, PLATFORMS)
  return yield* mistake(`${JSON.stringify(p)} is no platform with deployments: ${PLATFORMS.join(", ")}${meant ? `; did you mean ${meant}?` : ""}`)
})
export const platformArgument = Argument.String("platform").pipe(Argument.withDescription("cloudflare (golem: not yet)"), Argument.optional)

/** The shared flags these commands refuse: they call no application and read no module; the platform is the word. */
export const refuseShared = (command: string) => Effect.gen(function* () {
  const shared = yield* root
  if (Option.isSome(shared.url)) return yield* mistake(`${command} calls no application, so it takes no --url: it asks the platform`)
  if (shared.header.length > 0) return yield* mistake(`${command} calls no application, so it takes no --header`)
  if (Option.isSome(shared.provider)) return yield* mistake(`${command} asks the platform its word names, so it takes no --provider`)
  if (Option.isSome(shared.golemServer)) return yield* mistake(`${command} takes no --golem-server`)
  if (Option.isSome(shared.app)) return yield* mistake(`${command} reads no module, so it takes no --app: the platform's config names the Worker (or give --name)`)
  if (Option.isSome(shared.target)) return yield* mistake(`${command} takes no --target: give the Worker's --name`)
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

// ---------------------------------------------------------------- deployments

export const deployments = Command.make("deployments", { platform: platformArgument }, platformWord("deployments", "list")).pipe(
  Command.withDescription("list a platform's deployments of the application, newest first: cloudflare (golem: not yet)"),
  Command.withSubcommands([cloudflare]))
