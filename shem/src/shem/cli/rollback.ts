/**
 * `shem rollback <platform> [<to>]` (ticket 77): an earlier deployment made current again, as the platform rolls
 * back; stdout the deployment now current, as one `shem deployments --json` entry. `rollback cloudflare` runs
 * `wrangler rollback <version> --message <m> --yes` through shem-cloudflare's deployer, after listing the deployments
 * to check `<to>` (or pick the one before the current). Code goes back, state does not: every actor keeps its state,
 * and one whose snapshot the earlier code cannot decode answers Unavailable; it says so on stderr. It changes what
 * serves traffic, so it asks on a terminal, `--yes` skips the question, and off a terminal without `--yes` it
 * refuses. `rollback golem` (moving Shem's agents back) waits on ticket 13: it becomes a second subcommand here.
 */
import { Console, Effect, Option, Stdio } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { confirm, type CloudflareDeployment, step } from "./deploy.js"
import { historyOf, platformArgument, platformWord, refuseShared, workerNameFlag } from "./deployments.js"
import { firstLine, mistake, say } from "./errors.js"
import { printJson } from "./output.js"

/** What every rollback says on stderr: code goes back, state does not. */
export const STATE_NOTE = "note: state is not rolled back: each actor keeps its state, and one whose state the earlier code cannot read answers Unavailable (moving back past a change of an actor's state Schema is not possible)"

const toArgument = Argument.String("to").pipe(Argument.withDescription("a deployment as shem deployments prints it, or the start of its id (default: the one before the current)"), Argument.optional)
const yesFlag = Flag.Boolean("yes").pipe(Flag.withDescription("do not ask before rolling back"), Flag.withoutNegation, Flag.withDefault(false))
const dryRunFlag = Flag.Boolean("dry-run").pipe(Flag.withDescription("print the deployment it would make current; change nothing"), Flag.withoutNegation, Flag.withDefault(false))

/** The deployment `to` names (its id, or the start of one, unique), else the latest before the current that serves
 *  one version whole (as `wrangler rollback` picks); a usage mistake when there is none, or it is the current one. */
const targetOf = (name: string, listed: ReadonlyArray<CloudflareDeployment>, to: Option.Option<string>) => Effect.gen(function* () {
  const current = listed[0]
  if (current === undefined) return yield* mistake(`${name} has no deployments to roll back to: shem deploy cloudflare deploys it`)
  if (Option.isNone(to)) {
    const earlier = listed.slice(1).find((d) => d.id !== current.id && d.versions === undefined)
    if (earlier === undefined) return yield* mistake(`${name} has no earlier deployment to roll back to (shem deployments cloudflare lists them)`)
    return earlier
  }
  const ids = [...new Set(listed.map((d) => d.id))]
  const matched = ids.includes(to.value) ? [to.value] : ids.filter((id) => to.value.length >= 4 && id.startsWith(to.value))
  if (matched.length > 1) return yield* mistake(`${JSON.stringify(to.value)} is the start of more than one deployment's id: ${matched.join(", ")}; give more of it`)
  if (matched.length === 0) return yield* mistake(`${JSON.stringify(to.value)} names no deployment of ${name}: shem deployments cloudflare lists them`)
  if (matched[0] === current.id) return yield* mistake(`${matched[0]} is the current deployment of ${name} already: nothing to roll back`)
  return listed.find((d) => d.id === matched[0])!
})

// ---------------------------------------------------------------- rollback cloudflare

const cloudflare = Command.make("cloudflare", {
  to: toArgument,
  name: workerNameFlag,
  message: Flag.String("message").pipe(Flag.withAlias("m"), Flag.withMetavar("text"), Flag.withDescription("the rollback's message (default: shem rollback)"), Flag.optional),
  skipAgentUpdates: Flag.Boolean("skip-agent-updates").pipe(Flag.withDescription("Golem only: Cloudflare has no agents to move"), Flag.withoutNegation, Flag.withDefault(false)),
  dryRun: dryRunFlag,
  yes: yesFlag
}, (o) => Effect.gen(function* () {
  yield* refuseShared("rollback cloudflare")
  if (o.skipAgentUpdates) return yield* mistake("rollback cloudflare has no agents to move, so it takes no --skip-agent-updates: each Durable Object adopts the rolled-back code when it next starts")
  const stdio = yield* Stdio.Stdio
  const terminal = yield* stdio.stdinIsTerminal
  if (!o.dryRun && !o.yes && !terminal) return yield* mistake("rollback cloudflare changes what serves traffic: give --yes to roll back (off a terminal there is no prompt)")
  const { project, deployer } = yield* historyOf
  const name = Option.isSome(o.name) ? { name: o.name.value } : {}
  const listed = yield* step(() => deployer.deployments({ project, ...name, what: "shem rollback cloudflare" }))
  const target = yield* targetOf(listed.name, listed.deployments, o.to)
  if (o.dryRun) {
    yield* say("step", `would make ${target.id} (${target.created}) the current deployment of ${listed.name}; nothing changed`)
    yield* say("note", STATE_NOTE)
    return yield* printJson({ ...target, dryRun: true })
  }
  if (!o.yes) yield* confirm(`roll ${listed.name} back to ${target.id} (${target.created}${target.message === null ? "" : `, ${target.message}`})?`, "not confirmed: nothing rolled back")
  yield* say("step", `running wrangler rollback ${target.id}`)
  const services = yield* Effect.context<never>()
  const message = Option.getOrElse(o.message, () => "shem rollback")
  // (Wrangler's own output, on stderr line by line as it comes: stdout is only the result)
  let pending = ""
  const output = (text: string) => {
    const lines = (pending + text).split("\n")
    pending = lines.pop()!
    for (const l of lines) Effect.runSyncWith(services)(Console.error(l))
  }
  yield* step(() => deployer.rollback({ project, ...name, to: target.id, message, output })).pipe(
    Effect.ensuring(Effect.suspend(() => pending === "" ? Effect.void : Console.error(pending))))
  yield* say("note", STATE_NOTE)
  // (the deployment now current, as the platform lists it; else, unlisted, the one rolled back to)
  const now = yield* Effect.tryPromise({ try: () => deployer.deployments({ project, ...name, what: "shem rollback cloudflare" }), catch: (e) => e }).pipe(
    Effect.map((after) => after.deployments[0]?.id === target.id ? after.deployments[0] : undefined),
    Effect.catch((e) => Effect.as(say("note", `note: rolled back, but the deployments could not be listed again: ${firstLine(e)}`), undefined)))
  return yield* printJson(now ?? { ...target, current: true })
})).pipe(
  Command.withDescription("make an earlier deployment of the Worker current (wrangler rollback); print it"),
  Command.withExamples([
    { command: "shem rollback cloudflare --yes", description: "back to the deployment before the current" },
    { command: "shem rollback cloudflare 0b7d44e1 --yes --message 'add broke reset'", description: "back to a deployment shem deployments cloudflare printed" },
    { command: "shem rollback cloudflare --dry-run", description: "the deployment it would make current, with \"dryRun\":true; nothing changed" }
  ]))

// ---------------------------------------------------------------- rollback

export const rollback = Command.make("rollback", { platform: platformArgument("cloudflare (golem: not yet)") }, platformWord("rollback", "roll back")).pipe(
  Command.withDescription("make an earlier deployment current on a platform: cloudflare (golem: not yet); print it"),
  Command.withSubcommands([cloudflare]))

