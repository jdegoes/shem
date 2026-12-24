/** `shem calls [<actor> [<key>] | fn/<name>]`: the calls a provider keeps for later (ticket 67): submitted calls (their
 *  receipts, running or ended), triggered calls not yet applied, calls at a time with their due time, and, for one
 *  actor, the invocations it serves now; from the inspection route `GET /?calls` (decision 496): in process, or a
 *  deployment's behind its inspection gate. Read-only. */
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { CALL_KINDS, CALL_STATES, DEFAULT_LIMIT, isCallCursor, MAX_LIMIT, type ListedCall } from "../internal/inspection.js"
import { actorsOf, functionsOf } from "./app.js"
import { isJson, keyWord } from "./args.js"
import { closest, Done, firstLine, mistake, say } from "./errors.js"
import { exitOf } from "./exit.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { connect, whereOf, type Where } from "./transport.js"

/** A word as a POSIX shell reads it back (single-quoted where it needs quoting): the cursor `more:` prints. */
const shellWord = (w: string): string => /^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`
/** One call as a line: its kind, its status (an ended one's end, a timed one's due time), its target, its handle, and a
 *  timed one's timer id (ticket 71: `--json` gives its whole reference, for `shem timers cancel`). */
export const callLine = (c: ListedCall): string => {
  const status = c.kind === "timed" && c.at !== undefined ? c.at : c.status === "ended" ? c.end ?? "ended" : c.status
  const target = "fn" in c.target ? `fn/${c.target.fn}` : "agent" in c.target ? c.target.agent : `${c.target.actor} ${c.target.key} ${c.target.method}`
  return `${c.kind.padEnd(10)} ${status.padEnd(9)} ${target}  ${c.handle}${c.timer === undefined ? "" : `  timer ${c.timer.timer}`}${c.unread === undefined ? "" : `  (${c.unread})`}`
}

/** The answer to `GET /?calls`, written out: a line per call (or `--json`'s document) on stdout, everything else on
 *  stderr, exit as its status gives (501 and a Shem 405 exit 5). */
const callsOut = (where: Where, response: Response, json: boolean, hint: () => string | undefined) => Effect.gen(function* () {
  const from = Option.getOrElse(where.url, () => "the application")
  const text = yield* Effect.tryPromise(() => response.text()).pipe(Effect.catch((e) =>
    Effect.andThen(say("unreachable", `the connection to ${from} was lost: ${firstLine((e as { cause?: unknown }).cause ?? e)}`), Effect.fail(new Done({ code: 3 })))))
  // (a 405 that is not Shem's, its body no JSON object: a failure, exit 1, not an older Shem)
  if (response.status === 405 && !(isJson(text) && "error" in Object(JSON.parse(text)))) {
    yield* say("failed", `${from} answered GET 405, not as a Shem router answers it: ${text.slice(0, 200)}`)
    return yield* new Done({ code: 1 })
  }
  if (!isJson(text)) {
    yield* say("not-shem", `${from} answered ${response.status} with a body that is not JSON (is it a Shem application?): ${text.slice(0, 200)}`)
    return yield* new Done({ code: 3 })
  }
  const body = JSON.parse(text) as unknown
  const shemBody = typeof body === "object" && body !== null && !Array.isArray(body)
  if (response.status === 200) {
    const doc = body as { calls?: unknown; next?: unknown }
    if (!shemBody || !Array.isArray(doc.calls) || !(doc.next === null || typeof doc.next === "string")) {
      yield* say("not-shem", `${from} answered 200 with a body that is no listing of calls (is it a Shem application?): ${text.slice(0, 200)}`)
      return yield* new Done({ code: 3 })
    }
    if (json) return yield* printJson(doc)
    for (const c of doc.calls as ReadonlyArray<ListedCall>) yield* Console.log(callLine(c))
    if (typeof doc.next === "string") yield* say("note", `more: --after ${shellWord(doc.next)}`)
    // (a listing wider than one actor: its actors' timed calls are not in it, and it says why, decision 391)
    if (typeof (doc as { actorTimers?: unknown }).actorTimers === "string") yield* say("note", `note: ${(doc as { actorTimers: string }).actorTimers}`)
    return
  }
  // (a router from before the inspection routes answers a GET 405, with its JSON: not supported there, exit 5)
  if (response.status === 405 && shemBody && "error" in (body as object)) {
    yield* Console.error(JSON.stringify(body))
    yield* say("unsupported", `${from} has no inspection routes (it answered GET 405): the deployment may run an older Shem; redeploy it with this one`)
    return yield* new Done({ code: 5 })
  }
  yield* Console.error(JSON.stringify(body))
  if (response.status === 501) yield* say("unsupported", `${from} cannot list the calls it keeps here${shemBody && typeof (body as { instead?: unknown }).instead === "string" ? `: use ${(body as { instead: string }).instead}` : ""}`)
  if (response.status === 403) yield* say("hint", `inspection is off on ${from}: give its router an inspection verifier (Http.handler's, Cluster's http, the Cloudflare or Golem host's inspection); shem serve turns it on bound to loopback`)
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: response.status === 405 ? 1 : exitOf(response.status) })
})

export const calls = Command.make("calls", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor type, or fn/<name>"), Argument.optional),
  key: Argument.String("key").pipe(Argument.withDescription("an actor's key: JSON, null, arg:... create:..."), Argument.optional),
  state: Flag.String("state").pipe(Flag.withMetavar("s"), Flag.withDescription("pending (default), ended or all"), Flag.withDefault("pending")),
  kind: Flag.String("kind").pipe(Flag.withMetavar("k"), Flag.withDescription("submitted, triggered, timed or open (repeatable)"), Flag.atLeast(0)),
  idempotencyKey: Flag.String("idempotency-key").pipe(Flag.withMetavar("key"), Flag.withDescription("only the calls made with this idempotency key"), Flag.optional),
  limit: Flag.Int("limit").pipe(Flag.withMetavar("n"), Flag.withDescription(`at most n calls (1 to ${MAX_LIMIT}, default ${DEFAULT_LIMIT})`), Flag.withDefault(DEFAULT_LIMIT)),
  after: Flag.String("after").pipe(Flag.withMetavar("cursor"), Flag.withDescription("the page after this one (the \"next\" a page printed)"), Flag.optional)
}, ({ actor: actorWord, key: keyWordGiven, state, kind, idempotencyKey, limit, after }) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  const named = Option.getOrUndefined(actorWord)
  const fn = named?.startsWith("fn/") ? named.slice(3) : undefined
  const actor = fn === undefined ? named : undefined
  if (fn !== undefined && Option.isSome(keyWordGiven)) return yield* mistake(`${named} is a function, and a function has no key: shem calls fn/<name> lists its kept calls`)
  if (fn === "") return yield* mistake("fn/ needs the function's name: fn/<name>")
  if (!(CALL_STATES as ReadonlyArray<string>).includes(state)) return yield* mistake(`--state ${JSON.stringify(state)} is not one of ${CALL_STATES.join(", ")}`)
  for (const k of kind) if (!(CALL_KINDS as ReadonlyArray<string>).includes(k)) return yield* mistake(`--kind ${JSON.stringify(k)} is not one of ${CALL_KINDS.join(", ")}`)
  const unended = kind.filter((k) => k !== "submitted")
  if (state === "ended" && unended.length > 0) return yield* mistake(`--state ended lists only receipts (submitted): a ${unended.join(" or ")} call leaves the listing once it has run, so none is ever ended`)
  if (kind.includes("open") && Option.isNone(keyWordGiven)) return yield* mistake("open invocations are listed for one actor: give <actor> <key>")
  if (limit < 1 || limit > MAX_LIMIT) return yield* mistake(`--limit ${limit} is out of range (1 to ${MAX_LIMIT})`)
  if (Option.isSome(after) && !isCallCursor(after.value)) return yield* mistake(`--after ${JSON.stringify(after.value)} is not a cursor a page of calls printed`)
  const key = Option.isSome(keyWordGiven) ? yield* keyWord(keyWordGiven.value) : undefined
  const where = yield* whereOf(shared)
  // (with the module, an actor type or function it does not have is refused here, with what it has)
  const names = Option.match(where.app, { onNone: () => undefined, onSome: (a) => fn !== undefined ? functionsOf(a).map((f) => f.name as string) : actorsOf(a).map((d) => d.name as string) })
  const asked = fn ?? actor
  const hint = () => {
    if (names === undefined || asked === undefined || names.includes(asked)) return undefined
    const meant = closest(asked, names)
    return `the application has: ${names.map((n) => fn !== undefined ? `fn/${n}` : n).join(", ") || (fn !== undefined ? "no functions" : "no actors")}${meant === undefined ? "" : `; did you mean ${fn !== undefined ? `fn/${meant}` : meant}?`}`
  }
  if (names !== undefined && asked !== undefined && !names.includes(asked)) {
    yield* Console.error(JSON.stringify({ error: `no ${fn !== undefined ? "function" : "actor"} ${JSON.stringify(asked)}` }))
    yield* say("hint", hint()!)
    return yield* new Done({ code: 2 })
  }
  const query = new URLSearchParams([["calls", ""],
    ...(actor === undefined ? [] : [["actor", actor]]), ...(key === undefined ? [] : [["key", key]]), ...(fn === undefined ? [] : [["fn", fn]]),
    ["state", state], ...kind.map((k) => ["kind", k]), ...(Option.isSome(idempotencyKey) ? [["idempotency-key", idempotencyKey.value]] : []),
    ["limit", String(limit)], ...(Option.isSome(after) ? [["after", after.value]] : [])])
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where)
    // (in process on a store, starting the provider took up what it held: due timers fire, kept requests run)
    const resumed = connection.resumed?.() ?? 0
    if (resumed > 0) yield* say("note", `note: starting the application on its store took up ${resumed} pending ${resumed === 1 ? "piece" : "pieces"} of work (due timers, kept calls), which may run, and leave the list, before it is read; listing itself changes nothing`)
    const response = yield* connection.send(`/?${query}`, { method: "GET", headers: { accept: "application/json" } })
    yield* callsOut(where, response, json, hint)
    // (in process on memory, nothing outlives a command: there is nothing kept to list)
    if (connection.memory)
      yield* say("note", `note: this application is on ShemProvider.memory, which keeps nothing past this process, so this command's own run keeps no calls; to list a running application's, ${connection.includesProvider ? "" : "choose --provider sqlite, or "}run it with shem serve and add its --url`)
  }))
})).pipe(Command.withDescription("list the calls a provider keeps: submitted (receipts), triggered and timed calls; for one actor, the invocations it is serving"),
  Command.withExamples([
    { command: "shem calls --url http://localhost:8787", description: "what is waiting on a local server: timed calls by due time, then the rest" },
    { command: "shem calls fn/remind --kind timed", description: "a function's calls at a time, when each is due, and its timer (shem timers cancel)" },
    { command: "shem calls counter --kind submitted --json | jq -c '.calls[0].receipt' | shem attach @-", description: "wait for the first running receipt of a counter" },
    { command: "shem calls --state ended --json", description: "the receipts whose calls have ended, each with its end's tag (result, error, interrupted, defect)" }
  ]))
