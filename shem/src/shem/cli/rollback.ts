/**
 * `shem rollback <platform> [<to>]` (ticket 77): an earlier deployment made current again, as the platform rolls
 * back; stdout the deployment now current, as one `shem deployments --json` entry. `rollback cloudflare` runs
 * `wrangler rollback <version> --message <m> --yes` through shem-cloudflare's deployer, after listing the deployments
 * to check `<to>` (or pick the one before the current). Code goes back, state does not: every actor keeps its state,
 * and one whose snapshot the earlier code cannot decode answers Unavailable; it says so on stderr. It changes what
 * serves traffic, so it asks on a terminal, `--yes` skips the question, and off a terminal without `--yes` it
 * refuses. `rollback golem` switches Golem's environment to an earlier deployment through shem-golem's deploy library
 * (`rollback`), then moves Shem's agents to it with the deploy's own move (decision 513: no register); stdout the
 * deployment now current, as one `deployments golem --json` entry, with `agents`.
 */
import { Console, Effect, Option, Stdio } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { confirm, type CloudflareDeployment, step } from "./deploy.js"
import { golemEnvironmentFlags, golemHistory, golemListed, historyOf, platformArgument, platformWord, refuseShared, workerNameFlag } from "./deployments.js"
import { Done, firstLine, mistake, say } from "./errors.js"
import type { GolemDeployer, GolemHistory } from "./golem-deploy.js"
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

// ---------------------------------------------------------------- rollback golem

/** The Golem deployment `to` names (its revision), else the latest before the current; a usage mistake when there is
 *  none. The current one named is passed on: shem-golem finishes its move if a rollback to it died after its switch,
 *  and refuses it as a usage mistake otherwise (decision 674). */
const golemTargetOf = (history: GolemHistory, to: Option.Option<string>) => Effect.gen(function* () {
  const current = history.deployments.find((d) => d.revision === history.current)
  if (current === undefined) return yield* mistake("the environment has no current deployment to roll back from: shem deploy golem deploys it")
  if (Option.isNone(to)) {
    const earlier = history.deployments.find((d) => d.revision < current.revision)
    if (earlier === undefined) return yield* mistake(`the environment has no deployment before the current one (${current.revision}) to roll back to (shem deployments golem lists them)`)
    return earlier
  }
  const named = /^\d+$/.test(to.value) ? history.deployments.find((d) => d.revision === Number(to.value)) : undefined
  if (named === undefined) return yield* mistake(`${JSON.stringify(to.value)} names no deployment of the environment: it has ${history.deployments.map((d) => d.revision).join(", ")} (shem deployments golem lists them)`)
  return named
})

const golem = Command.make("golem", {
  to: toArgument,
  ...golemEnvironmentFlags,
  skipAgentUpdates: Flag.Boolean("skip-agent-updates").pipe(Flag.withDescription("leave Shem's agents on their revisions, each serving its code until something moves it"), Flag.withoutNegation, Flag.withDefault(false)),
  drainBound: Flag.Int("drain-bound").pipe(Flag.withMetavar("s"), Flag.withDescription("across a change of Shem's protocol, how long the work in flight may take to end before the switch, its callers answered 503 Deploying meanwhile (default 120)"), Flag.optional),
  dryRun: dryRunFlag,
  yes: yesFlag
}, (o) => Effect.gen(function* () {
  yield* refuseShared("rollback golem", "golem")
  if (Option.isSome(o.drainBound) && !(o.drainBound.value > 0)) return yield* mistake(`--drain-bound takes a number of seconds, more than 0 (${o.drainBound.value} given)`)
  const stdio = yield* Stdio.Stdio
  const terminal = yield* stdio.stdinIsTerminal
  if (!o.dryRun && !o.yes && !terminal) return yield* mistake("rollback golem changes what serves traffic: give --yes to roll back (off a terminal there is no prompt)")
  const { env, where, cwd, deployer } = yield* golemHistory("rollback golem", o)
  if (typeof deployer.deployments !== "function" || typeof deployer.rollback !== "function")
    return yield* mistake("the project's shem-golem is older than this shem and cannot roll back: update it (npm install shem-golem)")
  const listing = deployer.deployments as NonNullable<GolemDeployer["deployments"]>
  const rolling = deployer.rollback as NonNullable<GolemDeployer["rollback"]>
  const read = yield* Effect.tryPromise({ try: () => listing({ args: where, cwd, env: process.env }), catch: (e) => e }).pipe(
    Effect.map((h) => ({ history: h as GolemHistory | undefined, kind: undefined as string | undefined, why: "" })),
    Effect.catch((e) => Effect.succeed({ history: undefined, kind: String((e as { kind?: unknown })?.kind ?? "failed"), why: firstLine(e) })))
  if (read.history === undefined) {
    if (read.kind === "none") return yield* mistake(`nothing is deployed in Golem's ${env.name} environment, so there is nothing to roll back (${read.why})`)
    if (read.kind === "unreachable") { yield* say("unreachable", `the Golem server was not reached: ${read.why}; start the local one with golem server run, or check the environment's server`); return yield* new Done({ code: 3 }) }
    if (read.kind === "unauthorized") { yield* say("failed", `Golem refused the credentials: ${read.why}; on the cloud set SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN to the environment's server and a token of yours`); return yield* new Done({ code: 4 }) }
    yield* say("failed", `Golem's deployments could not be read: ${read.why}`)
    return yield* new Done({ code: 1 })
  }
  const target = yield* golemTargetOf(read.history, o.to)
  const finishing = target.revision === read.history.current
  if (o.dryRun) {
    if (finishing) {
      yield* say("step", `deployment ${target.revision} is current: a rollback would finish its move if a rollback to it died after its switch, and refuse it otherwise; nothing changed`)
      return yield* printJson({ ...golemListed(target, read.history.current), dryRun: true })
    }
    yield* say("step", `would make deployment ${target.revision} current in Golem's ${env.name} environment${o.skipAgentUpdates ? "" : ", then move Shem's agents to it"}; nothing changed`)
    yield* say("note", STATE_NOTE)
    return yield* printJson({ ...golemListed(target, read.history.current), dryRun: true })
  }
  if (!o.yes) yield* confirm(`roll Golem's ${env.name} environment back to deployment ${target.revision}${target.version === null ? "" : ` (${target.version})`}${o.skipAgentUpdates ? ", leaving Shem's agents on their revisions" : ", moving Shem's agents to it"}?`, "not confirmed: nothing rolled back")
  yield* say("step", `making deployment ${target.revision} current (Golem's rollback: it loads nothing), then moving Shem's agents to it${o.skipAgentUpdates ? " (not: --skip-agent-updates)" : ""}`)
  const services = yield* Effect.context<never>()
  const line = (l: string) => Effect.runSyncWith(services)(Console.error(l))
  const report = yield* Effect.promise(() => rolling({ args: where, cwd, env: process.env, to: target.revision, skipAgentUpdates: o.skipAgentUpdates, ...(Option.isSome(o.drainBound) ? { drainBound: o.drainBound.value * 1000 } : {}), out: line, err: line }))
  yield* say("note", STATE_NOTE)
  if (report.deployment === null) {
    const why = report.failure?.message ?? "Golem did not switch the deployment"
    if (report.code === 2) return yield* mistake(why)
    yield* say(report.code === 3 ? "unreachable" : "failed", `not rolled back: ${why}`)
    return yield* new Done({ code: report.code === 0 ? 1 : report.code })
  }
  const failed = report.agents.failed
  const undecodable = report.agents.undecodable ?? []
  yield* printJson({ ...golemListed(report.deployment, report.deployment.revision), agents: { moved: report.agents.moved, skipped: report.agents.skipped, failed, undecodable } })
  if (report.code !== 0) {
    for (const f of failed) yield* say("failed", `left on its revision: ${f.component} ${f.agent}${f.reason === "" ? "" : `: ${f.reason}`}`)
    for (const u of undecodable) yield* say("failed", `not hosted: the rolled-back code cannot read ${u.actor} ${JSON.stringify(u.key)}'s state, so its calls answer Unavailable: ${u.reason}`)
    const what = [failed.length > 0 ? `${failed.length} Shem agent${failed.length === 1 ? " was" : "s were"} not moved to it` : "", undecodable.length > 0 ? `${undecodable.length} actor${undecodable.length === 1 ? "'s state does" : "s' states do"} not decode under it` : ""].filter((w) => w !== "").join(", and ")
    yield* say("failed", `deployment ${report.deployment.revision} is current, but ${what !== "" ? `${what} (above)` : report.failure?.message ?? "the rollback failed"}`)
    return yield* new Done({ code: report.code === 2 ? 1 : report.code })
  }
})).pipe(
  Command.withDescription("make an earlier deployment of the Golem environment current (Golem's rollback), moving Shem's agents to it; print it"),
  Command.withExamples([
    { command: "shem rollback golem -L --yes", description: "back to the deployment before the current, Shem's agents moved to it" },
    { command: "shem rollback golem 3 -L --yes", description: "back to deployment 3, as shem deployments golem printed it" },
    { command: "shem rollback golem -L --dry-run", description: "the deployment it would make current, with \"dryRun\":true; nothing changed" },
    { command: "shem rollback golem 3 -L --yes --drain-bound 300", description: "across a change of Shem's protocol, the work in flight given 300 s to end before the switch" }
  ]))

// ---------------------------------------------------------------- rollback

export const rollback = Command.make("rollback", { platform: platformArgument("cloudflare or golem") }, platformWord("rollback", "roll back")).pipe(
  Command.withDescription("make an earlier deployment current on a platform: cloudflare or golem; print it"),
  Command.withSubcommands([cloudflare, golem]))

