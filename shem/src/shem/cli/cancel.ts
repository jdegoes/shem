/**
 * `shem cancel <receipt>` (ticket 70): a submitted call interrupted from outside, as its caller going away would
 * interrupt it, through the route `POST /<actor>/<key>/<method>/receipts/<handle>/cancel` (in process, or a
 * deployment's); once it has ended, `{"cancelled": <bool>, "end": <end>}` on stdout, exit 0 whether this cancel ended it
 * or it had ended already (decision 496: read `cancelled`, or `| jq -e .cancelled`). On a terminal it asks first;
 * elsewhere it needs `--yes`. `--dry-run` checks the receipt and prints the request, sending nothing.
 */
import { Console, Effect, Option, Stdio, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { cancelPathFor, isCancelled, type Cancelled } from "../internal/cancel.js"
import { actorsOf } from "./app.js"
import { isJson, pathOf, sourceOf, type Target, textOf } from "./args.js"
import { Done, firstLine, mistake, say } from "./errors.js"
import { exitOf } from "./exit.js"
import { hintOf, printJson } from "./output.js"
import { root } from "./shared.js"
import { connect, whereOf, type Where } from "./transport.js"

const yesFlag = Flag.Boolean("yes").pipe(Flag.withDescription("cancel without asking (needed when not on a terminal)"), Flag.withoutNegation, Flag.withDefault(false))
const dryRunFlag = Flag.Boolean("dry-run").pipe(Flag.withDescription("check the receipt and print the request; send nothing"), Flag.withoutNegation, Flag.withDefault(false))

/** What stderr says when the call had ended before this cancel (stdout still has its end). */
export const ALREADY_ENDED = "the call had already ended; nothing was cancelled"

/** A receipt's fields, read from its text as `attach` reads it; or why it is none. */
const receiptOf = (text: string): { readonly actor: string; readonly key: string; readonly method: string; readonly handle: string } | string => {
  let r: { actor?: { actor?: unknown; key?: unknown }; method?: unknown; handle?: unknown } | null
  try { r = JSON.parse(text) } catch { return `the receipt is not JSON: ${text.slice(0, 200)}` }
  if (r === null || typeof r !== "object" || typeof r.actor?.actor !== "string" || typeof r.actor.key !== "string" || typeof r.method !== "string" || typeof r.handle !== "string")
    return `not a receipt ({"actor":{"actor":...,"key":...},"method":...,"handle":...}): ${text.slice(0, 200)}`
  return { actor: r.actor.actor, key: r.actor.key, method: r.method, handle: r.handle }
}

/** Asked on a terminal (stdin and stderr both one): the question on stderr, the answer from stdin; else `--yes` is
 *  needed. */
const confirmed = (question: string) => Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  if (!(yield* stdio.stdinIsTerminal) || !(yield* stdio.stderrIsTerminal))
    return yield* mistake("cancel interrupts a call: give --yes to cancel it (off a terminal there is no prompt), or --dry-run to see the request")
  yield* Console.error(`${question} [y/N]`)
  const line = yield* Stream.runHead(Stream.splitLines(Stream.decodeText(stdio.stdin))).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (!/^\s*y(es)?\s*$/i.test(Option.getOrElse(line, () => ""))) return yield* mistake("not confirmed: nothing cancelled")
})

/** The route's answer written out: the cancel's answer on stdout (and, when it cancelled nothing, the line saying so on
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
    if (!isCancelled(body)) {
      yield* say("not-shem", `${from} answered 200 with a body that is no cancel's answer (is it a Shem application?): ${text.slice(0, 200)}`)
      return yield* new Done({ code: 3 })
    }
    const c: Cancelled = { cancelled: body.cancelled, end: body.end }
    yield* printJson(c)
    if (!c.cancelled) yield* say("note", ALREADY_ENDED)
    return
  }
  // (a 404's `unavailable`, for `Http.provider` to rebuild its error, is no news on a command line: the error says it)
  const shown = response.status === 404 && body !== null && typeof body === "object" && "unavailable" in body && "error" in body
    ? JSON.stringify({ error: (body as { error: unknown }).error }) : JSON.stringify(body)
  yield* Console.error(shown)
  if (response.status === 501) {
    const instead = body !== null && typeof body === "object" && typeof (body as { instead?: unknown }).instead === "string" ? `: ${(body as { instead: string }).instead}` : ""
    yield* say("unsupported", `${from} cannot cancel a submitted call here${instead}`)
  }
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: exitOf(response.status) })
})

export const cancel = Command.make("cancel", {
  receipt: Argument.String("receipt").pipe(Argument.withDescription("the receipt submit printed: a JSON word, @file or @-")),
  yes: yesFlag, dryRun: dryRunFlag
}, ({ receipt, yes, dryRun }) => Effect.gen(function* () {
  const shared = yield* root
  if (receipt.startsWith("fn/")) return yield* mistake(`${receipt}: functions have no receipts, so a function's call cannot be cancelled (a caller interrupts it by going away)`)
  if (yes && dryRun) return yield* mistake("--dry-run sends nothing, and --yes confirms a cancel: give one of them")
  const source = sourceOf([receipt])
  if (typeof source === "string" || source._tag === "Pairs" || source._tag === "None") return yield* mistake(`a receipt is JSON, @file or @-: ${JSON.stringify(receipt)}`)
  const r = receiptOf((yield* textOf(source, "the receipt"))!)
  if (typeof r === "string") return yield* mistake(r)
  const t: Target = { _tag: "Method", actor: r.actor, key: r.key, method: r.method }
  const route = cancelPathFor(pathOf(t), r.handle)
  const where = yield* whereOf(shared)
  // (with the module, an actor type or method it does not have is refused here, with what it has: nothing is sent)
  if (Option.isSome(where.app)) {
    const d = actorsOf(where.app.value).find((x) => x.name === r.actor)
    const missing = d === undefined ? `no actor ${JSON.stringify(r.actor)}` : !Object.hasOwn(d.methods, r.method) ? `${d.name} has no method ${JSON.stringify(r.method)}` : undefined
    // (one line: what is missing, and what the application has)
    if (missing !== undefined) return yield* mistake(`${missing} in the application: ${hintOf(where, t)() ?? ""}`.replace(/: $/, ""))
  }
  if (dryRun) return yield* printJson({ dryRun: true, route: `POST ${route}` })
  if (!yes) yield* confirmed(`cancel ${r.actor} ${r.key} ${r.method} ${r.handle}?`)
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where)
    // (in process on memory, a call submitted by an earlier command ended with that command's process)
    if (connection.memory)
      yield* say("note", `note: this application is on ShemProvider.memory, which keeps nothing past this process, so a call submitted by an earlier command ended with it; to cancel a running application's calls, ${connection.includesProvider ? "" : "choose --provider sqlite, or "}run it with shem serve and add its --url`)
    const response = yield* connection.send(route, { headers: { "content-type": "application/json" } })
    yield* cancelledOut(where, response, hintOf(where, t))
  }))
})).pipe(Command.withDescription("interrupt a submitted call; print how it ended"),
  Command.withExamples([
    { command: "shem submit counter '{\"start\":0}' slow > r.json && shem cancel @r.json --yes", description: "submit, then cancel it: {\"cancelled\":true,\"end\":{\"interrupted\":true}}" },
    { command: "shem cancel @r.json --yes", description: "too late: it had ended (exit 0): {\"cancelled\":false,\"end\":{\"interrupted\":true}}; stderr: shem: the call had already ended; nothing was cancelled" },
    { command: "shem cancel @r.json --yes | jq -e .cancelled", description: "in a script: fail unless this cancel took" }
  ]))
