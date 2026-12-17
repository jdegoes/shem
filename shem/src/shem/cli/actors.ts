/** `shem actors <actor>`: an actor type's live actors, their keys in key order, a page at a time (ticket 65), from the
 *  inspection route `GET /<actor>` (decision 496): in process, or a deployment's behind its inspection gate. */
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { DEFAULT_LIMIT, MAX_LIMIT, isKey } from "../internal/inspection.js"
import { actorsOf } from "./app.js"
import { isJson } from "./args.js"
import { closest, Done, firstLine, mistake, say } from "./errors.js"
import { exitOf } from "./exit.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { connect, whereOf, type Where } from "./transport.js"

/** A word as a POSIX shell reads it back (single-quoted where it needs quoting): the cursor `more:` prints. */
const shellWord = (w: string): string => /^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`

/** The answer to `GET /<actor>`, written out: the keys (or `--json`'s document) on stdout, everything else on stderr,
 *  exit as its status gives (501 and a Shem 405 exit 5). */
const listedOut = (where: Where, response: Response, json: boolean, hint: () => string | undefined) => Effect.gen(function* () {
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
    const doc = body as { actor?: unknown; actors?: unknown; next?: unknown }
    if (!shemBody || !Array.isArray(doc.actors) || !(doc.next === null || typeof doc.next === "string")) {
      yield* say("not-shem", `${from} answered 200 with a body that is no listing of actors (is it a Shem application?): ${text.slice(0, 200)}`)
      return yield* new Done({ code: 3 })
    }
    if (json) return yield* printJson(doc)
    for (const a of doc.actors as ReadonlyArray<{ key?: unknown }>) if (typeof a?.key === "string") yield* Console.log(a.key)
    if (typeof doc.next === "string") yield* say("note", `more: --after ${shellWord(doc.next)}`)
    return
  }
  // (a router from before the inspection routes answers a GET 405, with its JSON: not supported there, exit 5)
  if (response.status === 405 && shemBody && "error" in (body as object)) {
    yield* Console.error(JSON.stringify(body))
    yield* say("unsupported", `${from} has no inspection routes (it answered GET 405): the deployment may run an older Shem; redeploy it with this one`)
    return yield* new Done({ code: 5 })
  }
  yield* Console.error(JSON.stringify(body))
  if (response.status === 501) yield* say("unsupported", `${from} cannot list its actors here${shemBody && typeof (body as { instead?: unknown }).instead === "string" ? `: use ${(body as { instead: string }).instead}` : ""}`)
  if (response.status === 403) yield* say("hint", `inspection is off on ${from}: give its router an inspection verifier (Http.handler's, Cluster's http, the Cloudflare or Golem host's inspection); shem serve turns it on bound to loopback`)
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: response.status === 405 ? 1 : exitOf(response.status) })
})

export const actors = Command.make("actors", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor type's name")),
  limit: Flag.Int("limit").pipe(Flag.withMetavar("n"), Flag.withDescription(`at most n actors (1 to ${MAX_LIMIT}, default ${DEFAULT_LIMIT})`), Flag.withDefault(DEFAULT_LIMIT)),
  after: Flag.String("after").pipe(Flag.withMetavar("cursor"), Flag.withDescription("the page after this one (the \"next\" a page printed)"), Flag.optional)
}, ({ actor, limit, after }) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  if (actor.startsWith("fn/")) return yield* mistake(`${actor} is a function, and functions have no instances: shem actors lists an actor type's actors`)
  if (limit < 1 || limit > MAX_LIMIT) return yield* mistake(`--limit ${limit} is out of range (1 to ${MAX_LIMIT})`)
  if (Option.isSome(after) && !isKey(after.value)) return yield* mistake(`--after ${JSON.stringify(after.value)} is not a cursor a page printed (a key: arg:... or create:...)`)
  const where = yield* whereOf(shared)
  // (with the module, an actor type it does not have is refused here, with what it has)
  const names = Option.match(where.app, { onNone: () => undefined, onSome: (a) => actorsOf(a).map((d) => d.name as string) })
  const hint = () => {
    if (names === undefined) return undefined
    const meant = closest(actor, names)
    return `the application has: ${names.join(", ") || "no actors"}${meant === undefined ? "" : `; did you mean ${meant}?`}`
  }
  if (names !== undefined && !names.includes(actor)) {
    yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(actor)}` }))
    yield* say("hint", hint()!)
    return yield* new Done({ code: 2 })
  }
  const query = new URLSearchParams({ limit: String(limit), ...(Option.isSome(after) ? { after: after.value } : {}) })
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where)
    const response = yield* connection.send(`/${encodeURIComponent(actor)}?${query}`, { method: "GET", headers: { accept: "application/json" } })
    yield* listedOut(where, response, json, hint)
    // (in process on memory, nothing outlives a command: there is nothing to list)
    if (connection.memory)
      yield* say("note", `note: this application is on ShemProvider.memory, which keeps nothing past this process, so this command's own run has no actors; to list a running application's, ${connection.includesProvider ? "" : "choose --provider sqlite, or "}run it with shem serve and add its --url`)
  }))
})).pipe(Command.withDescription("list the live actors of a type: their keys, in key order"),
  Command.withExamples([
    { command: "shem actors counter --url http://localhost:8787", description: "the counters a local server holds, one key per line" },
    { command: "shem actors counter --json --limit 1", description: "as JSON, a page at a time: keys, times where kept, and \"next\" (without --json, a more: line on stderr)" },
    { command: "shem actors counter --url https://app.example.com -H \"Authorization: Bearer $SHEM_INSPECT_TOKEN\"", description: "a deployment whose module sets inspection: Http.bearer(...)" }
  ]))
