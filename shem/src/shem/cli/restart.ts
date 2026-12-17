/**
 * `shem restart [--crash] [<actor> <key>]`: the application behind a `shem serve` or `shem dev` stopped and started
 * again over what it kept, on demand, so recovery is tested when wanted (ticket 72). The whole application: a POST of
 * the restart route (`versions.ts`), which only `serve` and `dev` answer; with `--crash` the application's process is
 * killed (no finalizer, no last write). One actor: on a Golem environment (`-L`, `-C`, `-E <env>`), a pass-through to
 * the Golem CLI on the actor's agent (`golem agent interrupt` then `resume`, or `simulate-crash`); behind `serve` the
 * server says whether its provider offers it (SQLite does not: one provider holds every actor).
 */
import { Config, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { keyWord } from "./args.js"
import { Done, firstLine, mistake, say } from "./errors.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { expand, selectedTarget } from "./targets.js"
import { headersOf, sent, urlProblem, type Where } from "./transport.js"
import { RESTART_HEADER, RESTART_PATH } from "./versions.js"

const crashFlag = Flag.Boolean("crash").pipe(Flag.withDescription("stop as a killed process: no finalizers, no last writes"), Flag.withoutNegation, Flag.withDefault(false))
const localFlag = Flag.Boolean("local").pipe(Flag.withAlias("L"), Flag.withDescription("Golem: the local environment, for one actor"), Flag.withoutNegation, Flag.withDefault(false))
const cloudFlag = Flag.Boolean("cloud").pipe(Flag.withAlias("C"), Flag.withDescription("Golem: the cloud environment, for one actor"), Flag.withoutNegation, Flag.withDefault(false))
const environmentFlag = Flag.String("environment").pipe(Flag.withAlias("E"), Flag.withMetavar("env"), Flag.withDescription("Golem: the environment of golem.yaml, for one actor"), Flag.optional)
const yesFlag = Flag.Boolean("yes").pipe(Flag.withDescription("restart in a non-local Golem environment"), Flag.withoutNegation, Flag.withDefault(false))
const dryRunFlag = Flag.Boolean("dry-run").pipe(Flag.withDescription("say what would be restarted; restart nothing"), Flag.withoutNegation, Flag.withDefault(false))

// ---------------------------------------------------------------- Golem: an actor's agent (shem-golem's README)

/** An actor type's Golem agent type: `Shem` and its name in PascalCase (shem-golem's `agentName`). */
export const golemAgentName = (actor: string): string =>
  "Shem" + actor.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("")
/** An agent id as Golem renders it: `Type("param")`, U+007F to U+009F escaped as `\u00xx` (shem-golem's `agentIdText`). */
const idText = (type: string, param: string) =>
  `${type}(${JSON.stringify(param).replace(/[\u007f-\u009f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))})`
/** The most bytes Golem takes in an agent id (shem-golem's `MAX_AGENT_ID`). */
const MAX_AGENT_ID = 512
/** The agent id of an actor: its key, or `h:<sha256 of the key>` when the id would pass Golem's limit (shem-golem's
 *  `agentKey`). */
export const golemAgentId = (actor: string, key: string): string => {
  const type = golemAgentName(actor)
  const whole = idText(type, key)
  return new TextEncoder().encode(whole).length > MAX_AGENT_ID ? idText(type, `h:${createHash("sha256").update(key).digest("hex")}`) : whole
}
/** A word quoted for a shell, where it needs it. */
const quoted = (w: string) => /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`
/** A Golem command run, its output: done or not, and its text (stdout, then stderr). */
const golem = (args: ReadonlyArray<string>) => Effect.callback<{ readonly ok: boolean; readonly out: string; readonly text: string }>((resume) => {
  const child = execFile("golem", args, { encoding: "utf8", timeout: 120_000 }, (e, out, err) => {
    const missing = (e as NodeJS.ErrnoException | null)?.code === "ENOENT"
    resume(Effect.succeed({ ok: e === null, out, text: missing ? "the golem command is not on PATH" : `${out}${err}`.trim() }))
  })
  return Effect.sync(() => { child.kill("SIGTERM") })
})
/** An agent's status, from `golem agent get --format json` (unverified shape: the first `status` field found). */
const statusOf = (json: string): string | undefined => {
  let v: unknown
  try { v = JSON.parse(json.slice(json.indexOf("{"))) } catch { return undefined }
  const visit = (x: unknown): string | undefined => {
    if (x === null || typeof x !== "object") return undefined
    if (typeof (x as { status?: unknown }).status === "string") return (x as { status: string }).status
    for (const y of Object.values(x)) { const s = visit(y); if (s !== undefined) return s }
    return undefined
  }
  return visit(v)
}

/** One actor restarted on a Golem environment: `golem agent interrupt` then `resume` (or `simulate-crash`), after
 *  reading whether the agent is running (Golem ignores both for an idle agent: then `"cut": false`, and a note). */
const onGolem = (actor: string, key: string, crash: boolean, where: ReadonlyArray<string>, local: boolean, yes: boolean, dryRun: boolean) => Effect.gen(function* () {
  const id = golemAgentId(actor, key)
  const commands = crash ? [["agent", "simulate-crash", ...where, id]] : [["agent", "interrupt", ...where, id], ["agent", "resume", ...where, id]]
  const shown = commands.map((c) => ["golem", ...c].map(quoted).join(" "))
  if (dryRun) return yield* printJson({ restarted: false, actor, key, crash, run: shown })
  if (!local && !yes)
    return yield* mistake(`this restarts ${actor} ${key} (agent ${id}) in Golem environment ${where.join(" ")}, not a local one: add --yes (or --dry-run to see the commands: ${shown.join("; ")})`)
  const got = yield* golem(["agent", "get", ...where, id, "--format", "json"])
  if (!got.ok) { yield* say("failed", `golem agent get ${id} failed: ${firstLine(got.text)}`); return yield* new Done({ code: 1 }) }
  const status = statusOf(got.out)
  const running = status === "Running"
  for (const c of commands) {
    const r = yield* golem(c)
    // (a resume of an agent Golem already resumed, or never interrupted, as an idle one: nothing to resume)
    if (!r.ok && !(c[1] === "resume" && /is not suspended, interrupted, idle, or retrying/.test(r.text))) {
      yield* say("failed", `golem ${c.slice(0, 2).join(" ")} ${id} failed: ${firstLine(r.text)}`)
      return yield* new Done({ code: 1 })
    }
  }
  if (!running) yield* say("note", `note: the agent was ${status === undefined ? "not seen running" : (status.toLowerCase())}; Golem cut nothing (a cut lands only on an agent mid-turn)`)
  return yield* printJson({ restarted: true, actor, key, crash, cut: running })
})

export const restart = Command.make("restart", {
  words: Argument.String("actor key").pipe(Argument.withDescription("one actor to restart, where its provider can (golem); leave out for the whole application"), Argument.variadic()),
  crash: crashFlag, local: localFlag, cloud: cloudFlag, environment: environmentFlag, yes: yesFlag, dryRun: dryRunFlag
}, ({ words, crash, local, cloud, environment, yes, dryRun }) => Effect.gen(function* () {
  const shared = yield* root
  if (words.length !== 0 && words.length !== 2) return yield* mistake(`restart takes <actor> <key> for one actor, or nothing for the whole application, not ${words.length} word${words.length === 1 ? "" : "s"}`)
  const one = words.length === 2 ? { actor: words[0]!, key: yield* keyWord(words[1]!) } : undefined
  const golemWhere = [...(local ? ["-L"] : []), ...(cloud ? ["-C"] : []), ...Option.match(environment, { onNone: () => [], onSome: (e) => ["-E", e] })]
  if (golemWhere.filter((w) => w.startsWith("-")).length > 1) return yield* mistake("-L, -C and -E each name a Golem environment: give one")
  if (golemWhere.length > 0) {
    if (Option.isSome(shared.url)) return yield* mistake("-L, -C and -E restart an actor on a Golem environment, and --url the application behind a shem serve or dev: give one of them")
    if (one === undefined) return yield* mistake("on a Golem environment restart restarts one actor: give <actor> <key> (the whole application restarts behind shem serve or dev, with --url)")
    return yield* onGolem(one.actor, one.key, crash, golemWhere, local, yes, dryRun)
  }

  // the application behind a shem serve or dev: its URL (--url, a target's url, $SHEM_URL)
  const target = Option.getOrUndefined(yield* selectedTarget(shared.target))
  const env = yield* Config.option(Config.String("SHEM_URL")).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  const url = Option.isSome(shared.url) ? shared.url : target?.url !== undefined ? Option.some(yield* expand(target, "url", target.url)) : env
  if (Option.isNone(url)) return yield* mistake("restart restarts the application behind a running shem serve or dev: give its --url (or set $SHEM_URL)")
  const flagged = Option.isSome(shared.url) ? "--url" : target?.url !== undefined ? `target "${target.name}"'s url` : "$SHEM_URL"
  const bad = urlProblem(url.value, flagged)
  if (bad !== undefined) return yield* mistake(bad)
  const base = url.value.replace(/\/+$/, "")
  if (dryRun) return yield* printJson({ restarted: false, url: base, ...(one ?? {}), crash })
  const where: Where = { app: Option.none(), url, headers: yield* headersOf(shared.header), run: Option.none() }
  const response = yield* sent(where, RESTART_PATH, { body: JSON.stringify({ crash, ...(one ?? {}) }), headers: { "content-type": "application/json" } }).pipe(
    Effect.catch((u) => Effect.andThen(say("unreachable", u.unsent ? `cannot reach ${u.base}: ${u.message}` : `the connection to ${u.base} was lost: ${u.message}`), Effect.fail(new Done({ code: 3 })))))
  const text = yield* Effect.promise(() => response.text().catch(() => ""))
  if (response.headers.get(RESTART_HEADER) !== "1") return yield* mistake(`${base} is not a shem serve or dev (deployments have no restart route)`)
  let body: { error?: unknown } = {}
  try { body = JSON.parse(text) as typeof body } catch { /* said below */ }
  if (response.status === 200) return yield* printJson(body)
  const said = typeof body.error === "string" ? body.error : text.slice(0, 200)
  const code = response.status === 400 || response.status === 409 ? 2 : response.status === 503 ? 3 : 1
  yield* say(code === 2 ? "mistake" : code === 3 ? "not-started" : "failed", said)
  return yield* new Done({ code })
})).pipe(Command.withDescription("stop and start the application behind shem serve or dev (or one actor, where its provider can) over what it kept"),
  Command.withExamples([
    { command: "shem restart --crash --url http://127.0.0.1:8787", description: "kill the application behind serve and start it again: {\"restarted\":true,\"crash\":true,\"ms\":640}" },
    { command: "shem restart counter null --crash -L", description: "Golem: golem agent simulate-crash on the counter's agent (\"cut\": false when it was idle)" },
    { command: "shem restart counter null -E prod --dry-run", description: "the Golem commands it would run, run nothing" }
  ]))
