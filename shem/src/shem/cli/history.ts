/** `shem history <actor> <key>`: one actor's turns, oldest first (ticket 69, decision 495): each turn's input wire, the
 *  wires it sent and its state after, where its provider keeps a log, from `GET /<actor>/<key>/history` behind the
 *  inspection gate (decision 496). Golem keeps one (each agent's oplog): its router reads it through Golem's host oplog
 *  API; `--golem` reads it from outside instead, through `golem agent oplog`, mapped alike (`internal/history.ts`).
 *  Memory, SQLite, Cluster and Cloudflare keep none: in process the command says so (exit 5), and their routers answer
 *  501. Read-only: it never runs a turn. */
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { canonicalId, type ActorId } from "../internal/actor.js"
import { historyOfOplog, oplogDocuments } from "../internal/history.js"
import { historyPageFrom, HISTORY_DEFAULT, HISTORY_MAX, type History, type HistoryTurn, type HistoryWire } from "../internal/inspection.js"
import { keySegment } from "../internal/path.js"
import { actorsOf } from "./app.js"
import { isJson, keyWord } from "./args.js"
import { Nested } from "./check.js"
import { closest, Done, firstLine, mistake, say } from "./errors.js"
import { golemAgentId } from "./events.js"
import { exitOf } from "./exit.js"
import { locatedApplicationOf } from "./module.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { connect, whereOf, type Where } from "./transport.js"

// ---------------------------------------------------------------- the text form

const compact = (v: unknown) => JSON.stringify(v) ?? "null"
/** A turn as text: `turn 1  <at>  invoke add {"by":2}`, then `  -> end {"result":2}` lines and `  state {...}`. */
export const turnText = (t: HistoryTurn): ReadonlyArray<string> => {
  const wireText = (w: HistoryWire) => w.unread !== undefined ? `(${w.unread})` : w.omitted !== undefined && w.wire === undefined ? `(omitted, ${w.omitted} bytes)`
    : [w.wire, w.method ?? w.name, w.argument !== undefined ? compact(w.argument) : w.value !== undefined ? compact(w.value) : w.end !== undefined ? (typeof w.end === "string" ? w.end : compact(w.end)) : undefined]
      .filter((x) => x !== undefined).join(" ")
  return [
    `turn ${t.turn}  ${t.at}  ${wireText(t.input)}`,
    ...t.sent.map((s) => `  -> ${s.to === "external" ? "" : `${s.to} `}${wireText(s)}`),
    ...(t.state === undefined ? [] : [`  state ${compact(t.state)}`])
  ]
}
const isHistory = (x: unknown): x is History => {
  const h = x as Partial<History>
  return typeof x === "object" && x !== null && typeof h.actor === "string" && typeof h.key === "string" && Array.isArray(h.turns) && (h.next === null || typeof h.next === "number")
}
const printHistory = (h: History, json: boolean) => Effect.gen(function* () {
  if (h.starts !== undefined && h.starts !== "creation") yield* say("note", `note: ${h.actor} ${h.key}'s log starts at ${h.starts}, not at its creation: earlier turns are not shown`)
  if (json) return yield* printJson(h)
  for (const t of h.turns) for (const l of turnText(t)) yield* Console.log(l)
  if (h.next !== null) yield* say("note", `more: shem history ${h.actor} '${h.key}' --after ${h.next}`)
})

// ---------------------------------------------------------------- the route's answer

/** The answer to `GET /<actor>/<key>/history`, written out: the history on stdout, anything else on stderr, exit as its
 *  status gives (501 and a Shem 405, from a router before the inspection routes, exit 5). */
const answered = (where: Where, response: Response, json: boolean, hint: () => string | undefined) => Effect.gen(function* () {
  const from = Option.getOrElse(where.url, () => "the application")
  const text = yield* Effect.tryPromise(() => response.text()).pipe(Effect.catch((e) =>
    Effect.andThen(say("unreachable", `the connection to ${from} was lost: ${firstLine((e as { cause?: unknown }).cause ?? e)}`), Effect.fail(new Done({ code: 3 })))))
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
    if (!isHistory(body)) {
      yield* say("not-shem", `${from} answered 200 with a body that is no history (is it a Shem application?): ${text.slice(0, 200)}`)
      return yield* new Done({ code: 3 })
    }
    return yield* printHistory(body, json)
  }
  yield* Console.error(JSON.stringify(body))
  if (response.status === 405 && shemBody && "error" in (body as object)) {
    yield* say("unsupported", `${from} has no inspection routes (it answered GET 405): the deployment may run an older Shem; redeploy it with this one`)
    return yield* new Done({ code: 5 })
  }
  if (response.status === 501) {
    const b = body as { readonly error?: unknown; readonly instead?: unknown }
    yield* say("unsupported", `${typeof b.error === "string" ? b.error : `${from} keeps no history of an actor's turns`}${typeof b.instead === "string" ? `; see ${b.instead}` : ""}`)
  }
  if (response.status === 403) yield* say("hint", `inspection is off on ${from}: give its router an inspection verifier (Http.handler's, Cluster's http, the Cloudflare or Golem host's inspection); shem serve turns it on bound to loopback`)
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: exitOf(response.status) })
})

/** In process, a provider that keeps no history: refused, exit 5, with the reason, nothing built or read. */
const keepsNone = (provider: string) => Effect.gen(function* () {
  const error = `${provider} keeps no history of an actor's turns, only its latest snapshot`
  yield* Console.error(JSON.stringify({ error, unsupported: "history", instead: "shem inspect" }))
  yield* say("unsupported", `${error}; see shem inspect`)
  return yield* new Done({ code: 5 })
})

// ---------------------------------------------------------------- Golem's oplog, read

/** Golem's command: the project's (`node_modules/.bin`), else the one on the PATH. */
const golemCommand = (): string => {
  const local = join(process.cwd(), "node_modules", ".bin", process.platform === "win32" ? "golem.cmd" : "golem")
  return existsSync(local) ? local : "golem"
}
/** `golem agent oplog <agent> --format json ...` run to its end: its stdout, its status, and its stderr (passed on to
 *  ours as it comes, and kept to read). */
const oplogRead = (args: ReadonlyArray<string>) => Effect.callback<{ readonly out: string; readonly err: string; readonly code: number | null; readonly missing?: true; readonly failed?: string }>((resume) => {
  const child = spawn(golemCommand(), [...args], { stdio: ["ignore", "pipe", "pipe"] })
  let out = "", err = ""
  child.stdout!.setEncoding("utf8")
  child.stdout!.on("data", (d: string) => { out += d })
  child.stderr!.on("data", (d: Buffer) => { err += d; process.stderr.write(d) })
  child.on("error", (e: NodeJS.ErrnoException) => resume(Effect.succeed(e.code === "ENOENT" ? { out, err, code: null, missing: true } : { out, err, code: null, failed: firstLine(e) })))
  child.on("close", (code) => resume(Effect.succeed({ out, err, code })))
  return Effect.sync(() => { child.kill() })
})

export const history = Command.make("history", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor type's name")),
  key: Argument.String("key").pipe(Argument.withDescription("its key: JSON, null, arg:... create:...")),
  rest: Argument.String("golem-flag").pipe(Argument.withDescription("with --golem, after --: flags passed to golem agent oplog (-E <environment>, ...)"), Argument.variadic()),
  limit: Flag.Int("limit").pipe(Flag.withMetavar("n"), Flag.withDescription(`at most n turns (1 to ${HISTORY_MAX}, default ${HISTORY_DEFAULT})`), Flag.optional),
  after: Flag.Int("after").pipe(Flag.withMetavar("turn"), Flag.withDescription("the turns after this one"), Flag.optional),
  raw: Flag.Boolean("raw").pipe(Flag.withDescription("with --golem: the oplog's own entries, unmapped, one JSON line each (--after an entry's index, --limit entries)"), Flag.withoutNegation, Flag.withDefault(false)),
  golem: Flag.Boolean("golem").pipe(Flag.withDescription("a Golem deployment: the actor's agent's oplog, through golem agent oplog"), Flag.withoutNegation, Flag.withDefault(false))
}, (o) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  // (the words after --, golem agent oplog's)
  const { args } = yield* Nested
  const dash = args.indexOf("--")
  const passed = dash < 0 ? [] : args.slice(dash + 1)
  const extra = o.rest.slice(0, o.rest.length - passed.length)
  if (extra.length > 0) return yield* mistake(`history takes an actor and its key; ${JSON.stringify(extra[0])} is more (golem agent oplog's flags go after --)`)
  if (passed.length > 0 && !o.golem) return yield* mistake("the words after -- are golem agent oplog's flags: give --golem with them")
  if (o.actor.startsWith("fn/")) return yield* mistake(`${o.actor} is a function: a function call has no actor's log; shem history shows one actor's turns (<actor> <key>)`)
  const limit = Option.getOrElse(o.limit, () => HISTORY_DEFAULT)
  if (limit < 1 || limit > HISTORY_MAX) return yield* mistake(`--limit ${limit} is out of range (1 to ${HISTORY_MAX})`)
  const after = Option.getOrElse(o.after, () => 0)
  if (after < 0) return yield* mistake(`--after ${after} is not a turn (0 or more)`)
  if (o.golem && Option.isSome(shared.url)) return yield* mistake("--golem reads the agent's oplog through golem agent oplog, and --url a deployment's history route: give one of them")
  if (o.raw && !o.golem) return yield* mistake("--raw prints the platform's own entries, which only --golem reads (golem agent oplog): give --golem with it")
  if (o.raw && json) return yield* mistake("--raw prints Golem's entries as they are (JSON already), --json the mapped history: give one of them")
  const keyGiven = yield* keyWord(o.key)
  // (the module, where one is found: an actor type it does not have is refused here, with what it has; the key spelled
  // as its definition spells it)
  const where: Where | undefined = o.golem ? undefined : yield* whereOf(shared)
  const app = where !== undefined ? where.app : Option.map(yield* locatedApplicationOf(shared.app), (l) => l.app)
  const definitions = Option.match(app, { onNone: () => undefined, onSome: (a) => actorsOf(a) })
  const names = definitions?.map((d) => d.name as string)
  const hint = () => {
    if (names === undefined || names.includes(o.actor)) return undefined
    const meant = closest(o.actor, names)
    return `the application has: ${names.join(", ") || "no actors"}${meant === undefined ? "" : `; did you mean ${meant}?`}`
  }
  if (names !== undefined && !names.includes(o.actor)) {
    yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(o.actor)}` }))
    yield* say("hint", hint()!)
    return yield* new Done({ code: 2 })
  }
  const d = definitions?.find((x) => x.name === o.actor)
  let key = keyGiven
  if (d !== undefined) {
    const spelled = yield* Effect.try(() => canonicalId(d, { actor: d.name, key: keyGiven } as ActorId<string>).key).pipe(Effect.option)
    if (Option.isNone(spelled)) return yield* mistake(`the key ${JSON.stringify(o.key)} does not match ${o.actor}'s constructor`)
    key = spelled.value
  }
  if (o.golem) {
    const agent = golemAgentId(o.actor, key)
    const read = yield* oplogRead(["agent", "oplog", agent, "--format", "json", ...passed])
    if (read.missing) { yield* say("unreachable", "golem is not installed: install Golem's CLI, golem, or put it on the PATH"); return yield* new Done({ code: 3 }) }
    if (read.failed !== undefined) { yield* say("unreachable", `golem could not be run: ${read.failed}`); return yield* new Done({ code: 3 }) }
    if (read.code !== 0) {
      // (an agent Golem does not have: no actor with that key, as the route's 404 says it)
      if (/not found|does not exist|no such agent/i.test(read.err)) {
        yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(o.actor)} with key ${JSON.stringify(key)}` }))
        return yield* new Done({ code: 2 })
      }
      yield* say("unreachable", `golem agent oplog ${agent} exited ${read.code}`)
      return yield* new Done({ code: 3 })
    }
    const docs = oplogDocuments(read.out)
    if (o.raw) {
      const shown = docs.filter((x) => x.index > after).slice(0, limit)
      for (const x of shown) yield* Console.log(JSON.stringify(x))
      return
    }
    const mapped = historyOfOplog(docs)
    const page = historyPageFrom(mapped.turns, { limit, after })
    return yield* printHistory({ actor: o.actor, key, turns: page.turns, next: page.next, ...(mapped.starts === undefined ? {} : { starts: mapped.starts }) }, json)
  }
  // (in process on memory or SQLite, chosen by --provider: refused before anything is built, so the store is untouched)
  const run = Option.getOrUndefined(where!.run)
  if (run !== undefined && run.choice.kind === "flag" && (run.choice.name === "memory" || run.choice.name === "sqlite"))
    return yield* keepsNone(run.choice.name === "memory" ? "ShemProvider.memory" : "ShemProvider.persistent")
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where!)
    // (memory, or a store: `resumed` is given on a store only, `Started.resumed`)
    if (connection.memory || connection.resumed !== undefined) return yield* keepsNone(connection.memory ? "ShemProvider.memory" : "ShemProvider.persistent")
    const query = new URLSearchParams([...(Option.isSome(o.limit) ? [["limit", String(limit)]] : []), ...(Option.isSome(o.after) ? [["after", String(after)]] : [])])
    const response = yield* connection.send(`/${encodeURIComponent(o.actor)}/${keySegment(key)}/history${query.size > 0 ? `?${query}` : ""}`, { method: "GET", headers: { accept: "application/json" } })
    yield* answered(where!, response, json, hint)
  }))
})).pipe(Command.withDescription("show an actor's turns (input, wires sent, state after) where its provider keeps a log: Golem's oplog (over --url, or --golem); elsewhere, say there is none (exit 5)"),
  Command.withExamples([
    { command: "shem history counter '{\"start\":0}' --url $GOLEM_URL", description: "a counter on Golem: its agent's oplog, read by the router" },
    { command: "shem history counter '{\"start\":0}' --golem -- -E local", description: "the same, through golem agent oplog" },
    { command: "shem history counter '{\"start\":0}' --golem --json --after 100", description: "the turns after the hundredth, as JSON" },
    { command: "shem history counter '{\"start\":0}' --golem --raw", description: "Golem's own oplog entries, unmapped" },
    { command: "shem history counter '{\"start\":0}'", description: "on SQLite or memory: none is kept (exit 5); see shem inspect" }
  ]))
