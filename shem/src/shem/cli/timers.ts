/**
 * `shem timers cancel <timer>` (ticket 71): a timed trigger (`trigger --at`, `Trigger-At`, `triggerAt`) dropped before
 * it fires, through the routes `POST /<actor>/<key>/<method>/timers/<id>/cancel` and `POST /fn/<name>/timers/<id>/cancel`
 * (in process, or a deployment's); `{"cancelled": true}` when it was pending and is dropped (the call never runs),
 * `{"cancelled": false}` when it is not (it fired, was cancelled before, or never existed), exit 0 either way (read
 * `cancelled`, or `| jq -e .cancelled`). On a terminal it asks first; elsewhere it needs `--yes`. `--dry-run` checks
 * the reference and prints the request, sending nothing. `shem timers` alone is a usage mistake; timers are listed by
 * `shem calls --kind timed`, each with its reference.
 */
import { Console, Effect, Option, Stdio, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { keySegment } from "../internal/path.js"
import { isTimerCancelled, isTimerRef, timerCancelPathFor, type TimerCancelled, type TimerRef } from "../internal/timers.js"
import { actorsOf, functionsOf } from "./app.js"
import { isJson, sourceOf, type Target, textOf } from "./args.js"
import { Done, firstLine, mistake, say } from "./errors.js"
import { exitOf } from "./exit.js"
import { hintOf, printJson } from "./output.js"
import { root } from "./shared.js"
import { connect, whereOf, type Where } from "./transport.js"

const yesFlag = Flag.Boolean("yes").pipe(Flag.withDescription("cancel without asking (needed when not on a terminal)"), Flag.withoutNegation, Flag.withDefault(false))
const dryRunFlag = Flag.Boolean("dry-run").pipe(Flag.withDescription("check the reference and print the request; send nothing"), Flag.withoutNegation, Flag.withDefault(false))

/** What stderr says when the timer was not pending (stdout still has the answer). */
export const NOT_PENDING = "the timer was not pending (it fired, was cancelled before, or never existed); nothing was cancelled"

/** A timer reference, read from its text; or why it is none. */
const referenceOf = (text: string): TimerRef | string => {
  let r: unknown
  try { r = JSON.parse(text) } catch { return `the timer reference is not JSON: ${text.slice(0, 200)}` }
  if (!isTimerRef(r)) return `not a timer reference ({"actor":{"actor":...,"key":...},"method":...,"timer":...} or {"function":...,"timer":...}): ${text.slice(0, 200)}`
  return "function" in r ? { function: r.function, timer: r.timer } : { actor: { actor: r.actor.actor, key: r.actor.key }, method: r.method, timer: r.timer }
}

/** Asked on a terminal (stdin and stderr both one): the question on stderr, the answer from stdin; else `--yes` is
 *  needed. */
const confirmed = (question: string) => Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  if (!(yield* stdio.stdinIsTerminal) || !(yield* stdio.stderrIsTerminal))
    return yield* mistake("timers cancel drops a timed call: give --yes to cancel it (off a terminal there is no prompt), or --dry-run to see the request")
  yield* Console.error(`${question} [y/N]`)
  const line = yield* Stream.runHead(Stream.splitLines(Stream.decodeText(stdio.stdin))).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (!/^\s*y(es)?\s*$/i.test(Option.getOrElse(line, () => ""))) return yield* mistake("not confirmed: nothing cancelled")
})

/** The route's answer written out: the cancel's answer on stdout (and, when it dropped nothing, the line saying so on
 *  stderr), exit 0; anything else on stderr, with the exit code its status gives. */
const cancelledOut = (where: Where, response: Response, hint: () => string | undefined) => Effect.gen(function* () {
  const from = Option.getOrElse(where.url, () => "the application")
  const text = yield* Effect.tryPromise(() => response.text()).pipe(Effect.catch((e) =>
    Effect.andThen(say("unreachable", `the connection to ${from} was lost: ${firstLine((e as { cause?: unknown }).cause ?? e)}`), Effect.fail(new Done({ code: 3 })))))
  if (!isJson(text)) {
    yield* say("not-shem", `${from} answered ${response.status} with a body that is not JSON (is it a Shem application?): ${text.slice(0, 200)}`)
    return yield* new Done({ code: 3 })
  }
  const body = JSON.parse(text) as unknown
  if (response.status === 200) {
    if (!isTimerCancelled(body)) {
      yield* say("not-shem", `${from} answered 200 with a body that is no timer cancel's answer (is it a Shem application?): ${text.slice(0, 200)}`)
      return yield* new Done({ code: 3 })
    }
    const c: TimerCancelled = { cancelled: body.cancelled, ...(body.fired === undefined ? {} : { fired: body.fired }) }
    yield* printJson(c)
    if (!c.cancelled) yield* say("note", NOT_PENDING)
    return
  }
  // (a 404's `unavailable`, for `Http.provider` to rebuild its error, is no news on a command line: the error says it)
  const shown = response.status === 404 && body !== null && typeof body === "object" && "unavailable" in body && "error" in body
    ? JSON.stringify({ error: (body as { error: unknown }).error }) : JSON.stringify(body)
  yield* Console.error(shown)
  if (response.status === 501) {
    const instead = body !== null && typeof body === "object" && typeof (body as { instead?: unknown }).instead === "string" ? `: ${(body as { instead: string }).instead}` : ""
    yield* say("unsupported", `${from} cannot cancel a timed trigger here${instead}`)
  }
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: exitOf(response.status) })
})

const cancel = Command.make("cancel", {
  timer: Argument.String("timer").pipe(Argument.withDescription("the reference trigger --at printed: a JSON word, @file or @-")),
  yes: yesFlag, dryRun: dryRunFlag
}, ({ timer, yes, dryRun }) => Effect.gen(function* () {
  const shared = yield* root
  if (yes && dryRun) return yield* mistake("--dry-run sends nothing, and --yes confirms a cancel: give one of them")
  const source = sourceOf([timer])
  if (typeof source === "string" || source._tag === "Pairs" || source._tag === "None") return yield* mistake(`a timer reference is JSON, @file or @-: ${JSON.stringify(timer)}`)
  const r = referenceOf((yield* textOf(source, "the timer reference"))!)
  if (typeof r === "string") return yield* mistake(r)
  const t: Target = "function" in r ? { _tag: "Function", name: r.function } : { _tag: "Method", actor: r.actor.actor, key: r.actor.key, method: r.method }
  const route = timerCancelPathFor(r, keySegment)
  const where = yield* whereOf(shared)
  // (with the module, an actor type, method or function it does not have is refused here, with what it has: nothing is
  // sent)
  if (Option.isSome(where.app)) {
    const missing = "function" in r
      ? (functionsOf(where.app.value).some((f) => f.name === r.function) ? undefined : `no function ${JSON.stringify(r.function)}`)
      : (() => {
        const d = actorsOf(where.app.value).find((x) => x.name === r.actor.actor)
        return d === undefined ? `no actor ${JSON.stringify(r.actor.actor)}` : !Object.hasOwn(d.methods, r.method) ? `${d.name} has no method ${JSON.stringify(r.method)}` : undefined
      })()
    if (missing !== undefined) return yield* mistake(`${missing} in the application: ${hintOf(where, t)() ?? ""}`.replace(/: $/, ""))
  }
  if (dryRun) return yield* printJson({ dryRun: true, route: `POST ${route}` })
  if (!yes) yield* confirmed(`cancel the timer ${r.timer} of ${"function" in r ? `fn/${r.function}` : `${r.actor.actor} ${r.actor.key} ${r.method}`}?`)
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where)
    // (in process on memory, a timer set by an earlier command ended with that command's process)
    if (connection.memory)
      yield* say("note", `note: this application is on ShemProvider.memory, which keeps nothing past this process, so a timer set by an earlier command ended with it; to cancel a running application's timers, ${connection.includesProvider ? "" : "choose --provider sqlite, or "}run it with shem serve and add its --url`)
    const response = yield* connection.send(route, { headers: { "content-type": "application/json" } })
    yield* cancelledOut(where, response, hintOf(where, t))
  }))
})).pipe(Command.withDescription("drop a timed trigger (trigger --at) before it fires; print whether it was dropped"),
  Command.withExamples([
    { command: "shem trigger fn/remind to=ops --at 2026-12-24T09:00:00Z > t.json && shem timers cancel @t.json --yes", description: "schedule, then drop it: {\"cancelled\":true}" },
    { command: "shem timers cancel @t.json --yes", description: "after it fired, or a second time (exit 0): {\"cancelled\":false}; stderr: shem: the timer was not pending ..." },
    { command: "shem calls --kind timed --json | jq -c '.calls[0].timer' | shem timers cancel @- --yes", description: "a timer whose reference was lost, found by shem calls" }
  ]))

export const timers = Command.make("timers", {}, () => mistake("timers needs a subcommand: shem timers cancel <timer> (shem calls --kind timed lists the timers, each with its reference)")).pipe(
  Command.withDescription("timed triggers (trigger --at): cancel one before it fires (shem calls --kind timed lists them)"),
  Command.withSubcommands([cancel]))
