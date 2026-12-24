/** `shem events [<actor> [<key>]]`: follows wires as they are delivered to actors (ticket 68), one JSON line each, until
 *  stopped (`--limit`, `--for`, a reader going away, Ctrl-C). From the inspection route `GET /?events` (decision 496):
 *  a deployment's behind its inspection gate, or in process on a store (SQLite: the store's resumed work). Cloudflare
 *  and Golem have no process-wide stream: `--wrangler <worker>` reads the objects' event log lines through `wrangler
 *  tail`; `--golem` follows one actor's agent's oplog through `golem agent oplog` (the wires its `deliver` invocations
 *  carried, and the ends and elements it sent its callers: no log line is written for them, decision 502). Read-only. */
import { spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { canonicalId, type ActorId } from "../internal/actor.js"
import { eventOfLog, inEventScope, isEventLine, EVENT_WIRES, type CallEnd, type EventLine, type EventScope, type HistoryWire } from "../internal/inspection.js"
import { historyOfOplog, oplogDocuments, type OplogDocument } from "../internal/history.js"
import { actorsOf } from "./app.js"
import { isJson, keyWord } from "./args.js"
import { closest, Done, firstLine, mistake, say } from "./errors.js"
import { exitOf } from "./exit.js"
import { locatedApplicationOf } from "./module.js"
import { root } from "./shared.js"
import { Nested } from "./check.js"
import { connect, whereOf, type Where } from "./transport.js"

/** A duration as `--for` takes it (`500ms`, `30s`, `5m`, `1h`), in milliseconds; undefined if it is none. */
export const durationOf = (text: string): number | undefined => {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(text.trim())
  if (m === null) return undefined
  const ms = Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2] as "ms" | "s" | "m" | "h"]
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

/** What a source of events gives next: a line, its end (the server or the platform's stream stopped), or why it was
 *  lost (exit 3 with a `shem:` line). */
type Next = { readonly line: EventLine } | { readonly ended: string } | { readonly lost: string; readonly code?: number }
interface Source { readonly next: () => Promise<Next>; readonly close: () => void }

/** A source of lines from a text stream, split as they come: each line through `take` (a line, a lost source, or
 *  nothing: a line to skip). */
const lineSource = (read: () => Promise<{ readonly text?: string; readonly done?: true; readonly lost?: string; readonly code?: number }>, take: (line: string) => Next | undefined, endedAs: string, close: () => void): Source => {
  let rest = ""
  const ready: Array<Next> = []
  let over: Next | undefined
  const next = async (): Promise<Next> => {
    for (;;) {
      if (ready.length > 0) return ready.shift()!
      if (over !== undefined) return over
      const got = await read()
      if (got.lost !== undefined) { over = { lost: got.lost, ...(got.code === undefined ? {} : { code: got.code }) }; continue }
      const lines = (rest + (got.text ?? "")).split("\n")
      rest = got.done ? "" : lines.pop() ?? ""
      for (const l of lines) if (l.trim() !== "") { const n = take(l); if (n !== undefined) ready.push(n) }
      if (got.done) over = { ended: endedAs }
    }
  }
  return { next, close }
}

/**
 * The event lines a platform's log stream carries (`wrangler tail --format json`'s JSON documents, one per invocation,
 * or a platform's text lines): each string anywhere in a JSON document, and each line outside one, read for
 * Shem's event log line (`eventOfLog`). Fed text as it comes; gives the lines found, in order.
 */
export const platformLines = () => {
  let buffer = ""
  const found: Array<EventLine> = []
  const strings = (x: unknown): void => {
    if (typeof x === "string") { const l = eventOfLog(x); if (l !== undefined) found.push(l) }
    else if (Array.isArray(x)) x.forEach(strings)
    else if (typeof x === "object" && x !== null) Object.values(x).forEach(strings)
  }
  /** The text so far, consumed as far as it goes: whole lines outside a document, and whole documents. */
  const feed = (text: string): Array<EventLine> => {
    buffer += text
    for (;;) {
      const start = buffer.search(/\S/)
      if (start < 0) { buffer = ""; break }
      if (buffer[start] !== "{" && buffer[start] !== "[") {
        const nl = buffer.indexOf("\n", start)
        if (nl < 0) break
        const l = eventOfLog(buffer.slice(start, nl)); if (l !== undefined) found.push(l)
        buffer = buffer.slice(nl + 1)
        continue
      }
      // (a JSON document: to its matching bracket)
      let depth = 0, inString = false, escaped = false, end = -1
      for (let i = start; i < buffer.length && end < 0; i++) {
        const c = buffer[i]!
        if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue }
        if (c === '"') inString = true
        else if (c === "{" || c === "[") depth++
        else if ((c === "}" || c === "]") && --depth === 0) end = i + 1
      }
      if (end < 0) break
      const doc = buffer.slice(start, end)
      buffer = buffer.slice(end)
      try { strings(JSON.parse(doc)) } catch { const l = eventOfLog(doc); if (l !== undefined) found.push(l) }
    }
    return found.splice(0)
  }
  return { feed }
}

/** A platform's command (`wrangler`, `golem`): the project's (`node_modules/.bin`), else the one on the PATH. */
const commandOf = (name: string): string => {
  const local = join(process.cwd(), "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name)
  return existsSync(local) ? local : name
}
/** A source of events from a platform's log stream: `command` run with `args`, its stdout read for event lines (in
 *  `scope`), its stderr passed through to ours. Its failing to start, or exiting other than when stopped, is lost. */
const platformSource = (name: string, args: ReadonlyArray<string>, scope: EventScope): Source => {
  const child: ChildProcess = spawn(commandOf(name), [...args], { stdio: ["ignore", "pipe", "pipe"] })
  let stopped = false
  const parse = platformLines()
  const queue: Array<{ readonly text?: string; readonly done?: true; readonly lost?: string; readonly code?: number }> = []
  let wake: (() => void) | undefined
  const push = (x: (typeof queue)[number]) => { queue.push(x); wake?.() }
  child.stdout!.setEncoding("utf8")
  child.stdout!.on("data", (d: string) => push({ text: d }))
  child.stderr!.on("data", (d: Buffer) => { process.stderr.write(d) })
  child.on("error", (e: NodeJS.ErrnoException) => push({ lost: e.code === "ENOENT" ? `${name} is not installed: install it (${name === "wrangler" ? "npm install -D wrangler" : "Golem's CLI, golem"}), or put it on the PATH` : `${name} could not be run: ${firstLine(e)}` }))
  child.on("close", (code, signal) => { if (!stopped) push(code === 0 ? { done: true } : { lost: `${name} ${args.slice(0, 2).join(" ")} exited ${code ?? signal}`, code: 3 }) })
  const read = () => queue.length > 0 ? Promise.resolve(queue.shift()!) : new Promise<(typeof queue)[number]>((resolve) => { wake = () => { wake = undefined; resolve(queue.shift()!) } })
  // (the text a chunk carries, as lines: each event line found, in the scope, as a line of its own)
  const take = (l: string): Next | undefined => { try { const e = JSON.parse(l) as EventLine; return inEventScope(e, scope) ? { line: e } : undefined } catch { return undefined } }
  const lines = lineSource(async () => {
    const got = await read()
    if (got.text === undefined) return got
    return { text: parse.feed(got.text).map((e) => JSON.stringify(e) + "\n").join("") }
  }, take, `${name} ${args.slice(0, 2).join(" ")} ended`, () => { stopped = true; child.kill() })
  return lines
}

// ---------------------------------------------------------------- --golem: an actor agent's oplog, followed

/** How often `--golem` reads the agent's oplog again, for the entries after the last it read. */
const OPLOG_POLL = 500
/** An end's tag from its outcome as a history shows it (`{"result"}`, `{"error"}`, `{"interrupted"}`, `{"defect"}`), or
 *  the tag itself. */
const endTag = (end: unknown): CallEnd | undefined => {
  if (typeof end === "string") return ["result", "error", "interrupted", "defect"].includes(end) ? end as CallEnd : undefined
  if (typeof end !== "object" || end === null) return undefined
  for (const t of ["result", "error", "interrupted", "defect"] as const) if (t in end) return t
  return undefined
}
/**
 * The events an actor agent's oplog records (`golem agent oplog --format json`'s documents), in order, as
 * `shem events` prints them: each wire a `deliver` invocation carried to it (`historyOfOplog`'s turns, by when the
 * invocation began), then each element and end it sent, in that turn, the caller of an invocation it serves that is no
 * actor (`external`). Only invocations the documents hold to their end: the rest are read again later.
 */
export const oplogEvents = (docs: ReadonlyArray<OplogDocument>, actor: string, key: string): Array<EventLine> => {
  let cut = -1
  docs.forEach((d, i) => { if (d.entry.type === "AgentInvocationFinished" || (d.entry.type === "Omitted" && d.entry.entryType === "AgentInvocationFinished")) cut = i })
  const out: Array<EventLine> = []
  const line = (at: string, w: HistoryWire): EventLine | undefined => {
    if (w.unread !== undefined) return { at, actor, key, wire: "unread", unread: w.unread }
    if (w.wire === undefined || !(EVENT_WIRES as ReadonlyArray<string>).includes(w.wire)) return undefined
    const end = w.wire === "end" ? endTag(w.end) : undefined
    return { at, actor, key, wire: w.wire as EventLine["wire"], ...(w.wire === "invoke" && w.method !== undefined ? { method: w.method } : {}),
      ...(w.handle === undefined ? {} : { handle: w.handle }), ...(end === undefined ? {} : { end }) }
  }
  for (const t of historyOfOplog(docs.slice(0, cut + 1)).turns) {
    const input = line(t.at, t.input)
    if (input !== undefined) out.push(input)
    for (const sent of t.sent) {
      // (each element and end to an outside caller; and each wire sent that is not read, whoever it went to)
      if (sent.unread === undefined && (sent.to !== "external" || (sent.wire !== "element" && sent.wire !== "end"))) continue
      const l = line(t.at, sent)
      if (l !== undefined) out.push(l)
    }
  }
  return out
}
/** `golem agent oplog <args>` run to its end: its stdout, its stderr and its status, or why it could not run. */
const golemOplog = (args: ReadonlyArray<string>, running: (c: ChildProcess) => void) => new Promise<{ readonly out: string; readonly err: string; readonly code: number | null; readonly missing?: true; readonly failed?: string }>((done) => {
  const child = spawn(commandOf("golem"), ["agent", "oplog", ...args], { stdio: ["ignore", "pipe", "pipe"] })
  running(child)
  let out = "", err = ""
  child.stdout!.setEncoding("utf8")
  child.stdout!.on("data", (d: string) => { out += d })
  child.stderr!.on("data", (d: Buffer) => { err += d })
  child.on("error", (e: NodeJS.ErrnoException) => done(e.code === "ENOENT" ? { out, err, code: null, missing: true } : { out, err, code: null, failed: firstLine(e) }))
  child.on("close", (code) => done({ out, err, code }))
})
const GOLEM_MISSING = "golem is not installed: install Golem's CLI, golem, or put it on the PATH"
/**
 * A source of one actor's events from its agent's oplog (`--golem`): `golem agent oplog <agent> --format json --from
 * <n>` (and the words after `--`) run every `OPLOG_POLL` ms for the entries after the last read (`from`, the oplog's
 * last index when the follow began: nothing from before), mapped by `oplogEvents`. Reads only (an admin path: the
 * oplog Golem keeps, nothing written for it, decision 502).
 */
const oplogSource = (agent: string, actor: string, key: string, passed: ReadonlyArray<string>, from: number): Source => {
  let last = from, stopped = false, child: ChildProcess | undefined, given = 0
  const docs: Array<OplogDocument> = []
  const ready: Array<Next> = []
  const next = async (): Promise<Next> => {
    for (;;) {
      if (ready.length > 0) return ready.shift()!
      if (stopped) return new Promise<Next>(() => {})
      const r = await golemOplog([agent, "--format", "json", "--from", String(last + 1), ...passed], (c) => { child = c })
      child = undefined
      if (stopped) continue
      if (r.missing) return { lost: GOLEM_MISSING }
      if (r.failed !== undefined) return { lost: `golem could not be run: ${r.failed}` }
      if (r.code !== 0) { process.stderr.write(r.err); return { lost: `golem agent oplog ${agent} exited ${r.code}`, code: 3 } }
      const got = oplogDocuments(r.out).filter((d) => d.index > last)
      if (got.length > 0) {
        last = got[got.length - 1]!.index
        docs.push(...got)
        const all = oplogEvents(docs, actor, key)
        for (const l of all.slice(given)) ready.push({ line: l })
        given = all.length
      }
      if (ready.length === 0) await new Promise((go) => setTimeout(go, OPLOG_POLL))
    }
  }
  return { next, close: () => { stopped = true; child?.kill() } }
}

/** The Golem agent id of an actor (as shem-golem names it: `agentName` and `agentKey` in shem-golem.ts): its type's
 *  agent, `Shem<PascalCase>`, keyed by the actor's key, or `h:` and its SHA-256 where the id would pass Golem's 512
 *  bytes. */
export const golemAgentId = (actor: string, key: string): string => {
  const type = "Shem" + actor.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("")
  const quoted = (k: string) => JSON.stringify(k).replace(/[\u007f-\u009f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
  const long = new TextEncoder().encode(`${type}(${quoted(key)})`).length > 512
  return `${type}(${quoted(long ? `h:${createHash("sha256").update(key).digest("hex")}` : key)})`
}

/** The answer to `GET /?events` when it is not 200: its body on stderr, a line saying why, and the exit its status
 *  gives (501 and a Shem 405 exit 5). */
const refused = (from: string, response: Response, hint: () => string | undefined) => Effect.gen(function* () {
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
  yield* Console.error(JSON.stringify(body))
  if (response.status === 405 && shemBody && "error" in (body as object)) {
    yield* say("unsupported", `${from} has no inspection routes (it answered GET 405): the deployment may run an older Shem; redeploy it with this one`)
    return yield* new Done({ code: 5 })
  }
  if (response.status === 501) yield* say("unsupported", `${from} cannot stream its events here${shemBody && typeof (body as { instead?: unknown }).instead === "string" ? `: use ${(body as { instead: string }).instead}` : ""}`)
  if (response.status === 403) yield* say("hint", `inspection is off on ${from}: give its router an inspection verifier (Http.handler's, Cluster's http, the Cloudflare or Golem host's inspection); shem serve turns it on bound to loopback`)
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: exitOf(response.status) })
})

/** A source of events from the route's NDJSON answer. */
const routeSource = (from: string, response: Response): Source => {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  return lineSource(async () => {
    try { const r = await reader.read(); return r.done ? { done: true } : { text: r.value } } catch (e) { return { lost: `the connection to ${from} was lost: ${firstLine((e as { cause?: unknown }).cause ?? e)}` } }
  }, (l) => {
    let o: unknown
    try { o = JSON.parse(l) } catch { o = undefined }
    return isEventLine(o) ? { line: o } : { lost: `${from} answered a line that is no event (is it a Shem application?): ${l.slice(0, 200)}`, code: 3 }
  }, `${from} stopped streaming its events (the server went away)`, () => { reader.cancel().catch(() => undefined) })
}

/** The lines a source gives, printed as they come, until `limit` lines, `until` (ms since the epoch), a reader of
 *  stdout going away (exit 0), or the source's end or loss (exit 3). */
const follow = (source: Source, limit: number | undefined, until: number | undefined) => Effect.gen(function* () {
  // (a reader that stops early, `| head`: the next line written fails, EPIPE, and the command stops, exit 0)
  let gone = false
  let wakeGone: (() => void) | undefined
  const onError = (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") { gone = true; wakeGone?.() } }
  process.stdout.on("error", onError)
  yield* Effect.addFinalizer(() => Effect.sync(() => { process.stdout.off("error", onError); source.close() }))
  let printed = 0
  for (;;) {
    if (gone || (limit !== undefined && printed >= limit)) return
    const left = until === undefined ? undefined : until - Date.now()
    if (left !== undefined && left <= 0) return
    const got = yield* Effect.promise(() => new Promise<Next | "stop">((resolve) => {
      const t = left === undefined ? undefined : setTimeout(() => resolve("stop"), left)
      wakeGone = () => resolve("stop")
      source.next().then((n) => { if (t !== undefined) clearTimeout(t); resolve(n) })
    }))
    if (got === "stop") return
    if ("line" in got) { yield* Console.log(JSON.stringify(got.line)); printed++; continue }
    if ("ended" in got) { yield* say("unreachable", got.ended); return yield* new Done({ code: 3 }) }
    yield* say("unreachable", got.lost)
    return yield* new Done({ code: got.code ?? 3 })
  }
})

export const events = Command.make("events", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor type (optional)"), Argument.optional),
  key: Argument.String("key").pipe(Argument.withDescription("an actor's key: JSON, null, arg:... create:..."), Argument.optional),
  rest: Argument.String("golem-flag").pipe(Argument.withDescription("with --golem, after --: flags passed to golem agent oplog (-E <environment>, ...)"), Argument.variadic()),
  limit: Flag.Int("limit").pipe(Flag.withMetavar("n"), Flag.withDescription("stop after n lines"), Flag.optional),
  for: Flag.String("for").pipe(Flag.withMetavar("duration"), Flag.withDescription("stop after this long (30s, 5m)"), Flag.optional),
  wrangler: Flag.String("wrangler").pipe(Flag.withMetavar("worker"), Flag.withDescription("a Cloudflare deployment, through wrangler tail"), Flag.optional),
  golem: Flag.Boolean("golem").pipe(Flag.withDescription("a Golem deployment: one actor's agent's oplog, through golem agent oplog (give its key)"), Flag.withoutNegation, Flag.withDefault(false))
}, (o) => Effect.gen(function* () {
  const shared = yield* root
  // (the words after --, golem agent oplog's; the rest are the actor and its key)
  const { args } = yield* Nested
  const dash = args.indexOf("--")
  const after = dash < 0 ? [] : args.slice(dash + 1)
  const words = [...Option.toArray(o.actor), ...Option.toArray(o.key), ...o.rest]
  const passed = words.slice(words.length - after.length)
  const named = words.slice(0, words.length - after.length)
  if (named.length > 2) return yield* mistake(`events takes at most an actor and its key; ${JSON.stringify(named[2])} is more (golem agent oplog's flags go after --)`)
  if (passed.length > 0 && !o.golem) return yield* mistake("the words after -- are golem agent oplog's flags: give --golem with them")
  const actor = named[0], keyGiven = named[1]
  if (actor?.startsWith("fn/")) return yield* mistake(`${actor} is a function: events are wires delivered to actors, and a function call shows only as the call wire to the actor that made it`)
  if (Option.isSome(o.wrangler) && o.golem) return yield* mistake("--wrangler and --golem each choose a platform's stream: give one of them")
  const platform = Option.isSome(o.wrangler) ? "--wrangler" : o.golem ? "--golem" : undefined
  if (platform !== undefined && Option.isSome(shared.url)) return yield* mistake(`${platform} reads the platform's log stream, and --url a deployment's events route: give one of them`)
  if (o.golem && keyGiven === undefined) return yield* mistake("--golem follows one actor's agent's oplog (golem agent oplog reads one agent): give <actor> <key>")
  if (Option.isSome(o.limit) && o.limit.value < 1) return yield* mistake(`--limit ${o.limit.value} is not a number of lines (1 or more)`)
  const forMs = Option.isSome(o.for) ? durationOf(o.for.value) : undefined
  if (Option.isSome(o.for) && forMs === undefined) return yield* mistake(`--for ${JSON.stringify(o.for.value)} is not a duration (500ms, 30s, 5m, 1h)`)
  const keyAsGiven = keyGiven === undefined ? undefined : yield* keyWord(keyGiven)
  const limit = Option.getOrUndefined(o.limit)
  const until = forMs === undefined ? undefined : Date.now() + forMs
  // (the module, where one is found: an actor type it does not have is refused here, with what it has; the key spelled
  // as its definition spells it)
  const where: Where | undefined = platform === undefined ? yield* whereOf(shared) : undefined
  const app = where !== undefined ? where.app : Option.map(yield* locatedApplicationOf(shared.app), (l) => l.app)
  const definitions = Option.match(app, { onNone: () => undefined, onSome: (a) => actorsOf(a) })
  const names = definitions?.map((d) => d.name as string)
  const hint = () => {
    if (names === undefined || actor === undefined || names.includes(actor)) return undefined
    const meant = closest(actor, names)
    return `the application has: ${names.join(", ") || "no actors"}${meant === undefined ? "" : `; did you mean ${meant}?`}`
  }
  if (names !== undefined && actor !== undefined && !names.includes(actor)) {
    yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(actor)}` }))
    yield* say("hint", hint()!)
    return yield* new Done({ code: 2 })
  }
  const d = definitions?.find((x) => x.name === actor)
  let key = keyAsGiven
  if (d !== undefined && key !== undefined) {
    const k = key
    const spelled = yield* Effect.try(() => canonicalId(d, { actor: d.name, key: k } as ActorId<string>).key).pipe(Effect.option)
    if (Option.isNone(spelled)) return yield* mistake(`the key ${JSON.stringify(keyGiven)} does not match ${actor}'s constructor`)
    key = spelled.value
  }
  const scope: EventScope = { ...(actor === undefined ? {} : { actor }), ...(key === undefined ? {} : { key }) }
  return yield* Effect.scoped(Effect.gen(function* () {
    if (Option.isSome(o.wrangler))
      return yield* follow(platformSource("wrangler", ["tail", o.wrangler.value, "--format", "json"], scope), limit, until)
    if (o.golem) {
      // (where the oplog ends now: the follow prints what comes after it)
      const agent = golemAgentId(actor!, key!)
      const first = yield* Effect.promise(() => golemOplog([agent, "--format", "json", ...passed], () => {}))
      if (first.missing) { yield* say("unreachable", GOLEM_MISSING); return yield* new Done({ code: 3 }) }
      if (first.failed !== undefined) { yield* say("unreachable", `golem could not be run: ${first.failed}`); return yield* new Done({ code: 3 }) }
      if (first.code !== 0) {
        yield* Effect.sync(() => process.stderr.write(first.err))
        // (an agent Golem does not have: no actor with that key, as the route's 404 says it)
        if (/not found|does not exist|no such agent/i.test(first.err)) {
          yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(actor)} with key ${JSON.stringify(key)}` }))
          return yield* new Done({ code: 2 })
        }
        yield* say("unreachable", `golem agent oplog ${agent} exited ${first.code}`)
        return yield* new Done({ code: 3 })
      }
      const ends = oplogDocuments(first.out)
      return yield* follow(oplogSource(agent, actor!, key!, passed, ends.length === 0 ? 0 : ends[ends.length - 1]!.index), limit, until)
    }
    const connection = yield* connect(where!)
    const from = Option.getOrElse(where!.url, () => "the application")
    // (in process on memory, no other command can reach the application: nothing would ever be printed)
    if (connection.memory) {
      yield* Console.error(JSON.stringify({ error: "an application on ShemProvider.memory in this process is reached by nothing else, so no wire would ever be delivered to follow", unsupported: "events", instead: `shem serve, then shem events --url${connection.includesProvider ? "" : "; or --provider sqlite, to run a store's pending work"}` }))
      yield* say("unsupported", `in process on memory there is nothing to follow: run the application with shem serve and follow it with shem events --url${connection.includesProvider ? "" : ", or choose --provider sqlite to run a store's pending work"}`)
      return yield* new Done({ code: 5 })
    }
    const query = new URLSearchParams([["events", ""], ...(actor === undefined ? [] : [["actor", actor]]), ...(key === undefined ? [] : [["key", key]])])
    const response = yield* connection.send(`/?${query}`, { method: "GET", headers: { accept: "application/x-ndjson" } })
    if (response.status !== 200 || response.body === null) return yield* refused(from, response, hint)
    return yield* follow(routeSource(from, response), limit, until)
  }))
})).pipe(Command.withDescription("follow wires as they are delivered to actors (init, invoke, call, element, end), one JSON line each, until stopped; in process on SQLite it runs the store's pending work meanwhile (due timers, kept calls)"),
  Command.withExamples([
    { command: "shem events counter '{\"start\":0}' --for 1m --url http://localhost:8787", description: "one counter, on a local server, for a minute" },
    { command: "shem events --url $URL --for 2m > events.ndjson", description: "record what a run delivers" },
    { command: "shem events --provider sqlite --for 1m", description: "run a store's due timers for a minute, and watch them fire" },
    { command: "shem events cart --wrangler shop-worker", description: "a Cloudflare deployment's carts, through wrangler tail" },
    { command: "shem events counter '\"c1\"' --golem -- -E local", description: "one actor on Golem, from its agent's oplog through golem agent oplog" }
  ]))
