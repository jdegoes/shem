/**
 * `shem try`: one target called many times with arguments generated from its Schemas (`shapes.ts`: every shape class
 * first, then random values from the seed), one call at a time, and what came back reported by shape class and kind
 * of outcome. A defect, an interruption try did not ask for (a crash, decision 636), a refusal (400 to a generated
 * argument) and a timeout are findings (exit 1), each with the
 * `shem call` line that repeats it. An `Unavailable` (the provider's state, not the user's code: a 503, or a 500 or a
 * stream's end line carrying `unavailable`) is no finding, whether its call ran or not: each is listed apart, its
 * reason, ran and via, and a run whose every call was unavailable exercised nothing (exit 6). An actor's target is
 * `<actor> <method>` (a fresh actor per case, its constructor's argument generated too) or `<actor> <key> <method>`
 * (the one actor, every case in order).
 */
import { Console, Effect, Option, Random, Schema, Stdio, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import type { ActorDefinitionBase } from "../internal/actor.js"
import type { Definition, Signature } from "../internal/function.js"
import { methodOf } from "../internal/host.js"
import { fromJson } from "../internal/json.js"
import { UnavailableFields } from "../internal/unavailable.js"
import { keySegment } from "../internal/path.js"
import { takesNothingOf } from "../internal/tools.js"
import { fresh } from "../Idempotency.js"
import { actorsOf, type App, functionsOf, receives } from "./app.js"
import { isJson, keyOf, KEY_FORMS } from "./args.js"
import { Done, type Kind, mistake, say } from "./errors.js"
import { typeText } from "./list.js"
import { hintOf, printJson } from "./output.js"
import { Preopened } from "./provider.js"
import { type Case, noGenerator, type Part, plan } from "./shapes.js"
import { root } from "./shared.js"
import { type Connection, connect, type Shared, whereOf } from "./transport.js"

export const tryCommand = Command.make("try", {
  target: Argument.String("target").pipe(Argument.withDescription(
    "fn/<name>; <actor> <method> (a fresh actor per case); or <actor> <key> <method> (one actor)")),
  words: Argument.String("method").pipe(Argument.withDescription("for an actor: [<key>] <method>"), Argument.variadic()),
  count: Flag.Int("count").pipe(Flag.withMetavar("n"), Flag.withDescription("calls in all (default 100)"), Flag.withDefault(100)),
  seed: Flag.Int("seed").pipe(Flag.withMetavar("s"), Flag.withDescription("the generator's seed (default: a fresh one)"), Flag.optional),
  timeout: Flag.String("timeout").pipe(Flag.withMetavar("duration"), Flag.withDescription("per call (default 10s; 500ms, 10s, 2m)"), Flag.withDefault("10s")),
  maxElements: Flag.Int("max-elements").pipe(Flag.withMetavar("n"), Flag.withDescription("read from a stream, then stop it (default 100)"), Flag.withDefault(100)),
  yes: Flag.Boolean("yes").pipe(Flag.withDescription("call a store or deployment without asking"), Flag.withoutNegation, Flag.withDefault(false))
}, (o) => Effect.gen(function* () {
  const shared = yield* root
  if (!(o.count > 0)) return yield* mistake(`--count ${o.count} is not a positive integer: try makes at least one call (the Schemas it generates from are what shem describe shows)`)
  if (!(o.maxElements > 0)) return yield* mistake(`--max-elements ${o.maxElements} is not a positive integer`)
  const timeout = durationOf(o.timeout)
  if (timeout === undefined) return yield* mistake(`--timeout ${JSON.stringify(o.timeout)} is not a duration: a number and ms, s, m or h (500ms, 10s, 2m)`)
  const where = yield* whereOf(shared, "try")
  const a = (where.app as Option.Some<App>).value
  const t = yield* targetOf(a, where, o.target, o.words)
  const m = t.method
  if (receives(m)) return yield* mistake(`${t.shown} receives elements while it runs: try cannot call it (the command line does not send elements yet)`)
  // (what is generated: a fresh actor's key, and the argument)
  const parts: Array<Part> = []
  if (t._tag === "Fresh" && !takesNothingOf(t.actor.constructorSchema)) parts.push({ name: "key", label: "key", schema: t.actor.constructorSchema })
  if (!takesNothingOf(m.schemas.argument)) parts.push({ name: "argument", label: t._tag === "Fresh" && parts.length > 0 ? "argument" : "", schema: m.schemas.argument })
  for (const p of parts) {
    const why = noGenerator(p.schema)
    if (why !== undefined) return yield* mistake(`${t.shown}: its ${p.name === "key" ? "constructor's argument" : "argument"} has nothing to generate from (no generator for ${why}): give the Schema an arbitrary annotation, or call it with shem call`)
  }
  const seed = Option.isSome(o.seed) ? o.seed.value : yield* Random.nextIntBetween(0, 1_000_000)
  const p = yield* plan(parts, seed, o.count).pipe(Effect.catch((why) => mistake(`${t.shown}: ${why}`)))
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where)
    const place = Option.match(where.url, { onNone: () => "this application's store", onSome: (u) => u })
    // (under shem check the store is a fresh one of check's own, removed after the run: nothing to ask)
    const throwaway = (yield* Preopened) !== undefined
    if (!o.yes && !throwaway && (Option.isSome(where.url) || Option.isSome(shared.target) || !connection.memory)) yield* confirm(`try ${o.count} calls of ${t.shown} on ${place}?`, place)
    if (p.notReached.length > 0) {
      const made = p.notReached.filter((c) => !p.notMade.includes(c))
      if (made.length > 0) yield* say("note", `--count ${o.count} is fewer than the ${p.classes.length} shape classes; not reached: ${made.join(", ")}`)
      if (p.notMade.length > 0) yield* say("note", `no value of these shape classes could be generated: ${p.notMade.join(", ")}`)
    }
    if (p.skipped > 0) yield* say("note", `note: ${p.skipped} generated values did not encode to JSON and were skipped`)
    const results: Array<{ readonly c: Case; readonly end: End }> = []
    let stop: number | undefined, created = 0
    for (const c of p.cases) {
      const r = yield* runCase(connection, t, c, o.maxElements, where).pipe(Effect.scoped, Effect.timeoutOption(timeout.ms))
      const end: End = Option.isNone(r) ? { _tag: "TimedOut" } : r.value.end
      if (Option.isSome(r) && r.value.created) created++
      if (end._tag === "Stop") { stop = end.code; break }
      results.push({ c, end })
    }
    const report = reportOf(t, seed, results, p.classes, shared, o.timeout)
    if (shared.json) yield* printJson(report.json)
    else yield* Console.log(report.text.join("\n"))
    if (created > 0 && (Option.isSome(where.url) || !connection.memory))
      yield* say("note", `note: ${created} fresh ${t.actorName} actor${created === 1 ? " was" : "s were"} left on ${place}`)
    // (an Unavailable is no finding; a run whose every call was unavailable exercised nothing: exit NOTHING_EXERCISED)
    const code = stop ?? (report.findings > 0 ? 1 : results.length > 0 && report.unavailable === results.length ? NOTHING_EXERCISED : 0)
    if (code !== 0) return yield* new Done({ code })
  }))
})).pipe(Command.withDescription("call a target with arguments generated from its Schema, covering each shape; report outcomes by shape, and every defect"))

// ---------------------------------------------------------------- the target

type Target =
  | { readonly _tag: "Function"; readonly shown: string; readonly name: string; readonly method: Definition<Signature>; readonly actorName?: undefined }
  | { readonly _tag: "Fresh"; readonly shown: string; readonly actor: ActorDefinitionBase<any, any, any>; readonly actorName: string; readonly method: Definition<Signature> }
  | { readonly _tag: "Keyed"; readonly shown: string; readonly actor: ActorDefinitionBase<any, any, any>; readonly actorName: string; readonly key: string; readonly keyWord: string; readonly method: Definition<Signature> }

const targetOf = (a: App, where: Parameters<typeof hintOf>[0], target: string, words: ReadonlyArray<string>) => Effect.gen(function* () {
  if (target.startsWith("fn/")) {
    const name = target.slice(3)
    if (name === "") return yield* mistake("try fn/<name>: the function's name is missing")
    if (words.length > 0) return yield* mistake(`try fn/${name} takes no more words: ${words.map((w) => JSON.stringify(w)).join(" ")} (its arguments are generated)`)
    const f = functionsOf(a).find((x) => x.name === name)
    if (f === undefined) {
      yield* Console.error(JSON.stringify({ error: `no function ${JSON.stringify(name)}` }))
      yield* say("hint", `${hintOf(where, { _tag: "Function", name })()}`)
      return yield* new Done({ code: 2 })
    }
    return { _tag: "Function", shown: `fn/${name}`, name, method: f } as Target
  }
  if (words.length === 0 || words.length > 2)
    return yield* mistake(`try ${target}: an actor's target is <actor> <method> (a fresh actor per case) or <actor> <key> <method> (one actor), a function's fn/<name>`)
  const d = actorsOf(a).find((x) => x.name === target)
  if (d === undefined) {
    yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(target)}` }))
    yield* say("hint", `${hintOf(where, { _tag: "Actor", actor: target })()}`)
    return yield* new Done({ code: 2 })
  }
  const name = words[words.length - 1]!
  if (!Object.hasOwn(d.methods, name)) {
    yield* Console.error(JSON.stringify({ error: `${target} has no method ${JSON.stringify(name)}` }))
    yield* say("hint", `${hintOf(where, { _tag: "Method", actor: target, key: "", method: name })()}`)
    return yield* new Done({ code: 2 })
  }
  const method = methodOf(d, name)
  if (words.length === 1) return { _tag: "Fresh", shown: `${target} ${name}`, actor: d, actorName: target, method } as Target
  const key = keyOf(words[0]!)
  if (key === undefined) return yield* mistake(`the key ${JSON.stringify(words[0])} is none of: ${KEY_FORMS}`)
  // (a key that is the constructor's argument, checked here: refused by every case, it would be no finding)
  if (key.startsWith("arg:") && !keyFits(d, key.slice(4)))
    return yield* mistake(`the key ${words[0]} does not match ${target}'s constructor (${takesNothingOf(d.constructorSchema) ? "null, a singleton" : typeText(d.constructorSchema)})`)
  return { _tag: "Keyed", shown: `${target} ${words[0]} ${name}`, actor: d, actorName: target, key, keyWord: words[0]!, method } as Target
})

const keyFits = (d: ActorDefinitionBase<any, any, any>, json: string) => {
  const v = JSON.parse(json) as unknown
  if (takesNothingOf(d.constructorSchema)) return v === null
  try { fromJson(d.constructorSchema, v); return true } catch { return false }
}

// ---------------------------------------------------------------- a case

/** How a case ended: as the call did, or stopped (`Stop`: the run ends, with that exit code, its message said). */
type End =
  | { readonly _tag: "Result" } | { readonly _tag: "Error"; readonly error: unknown } | { readonly _tag: "Interrupted" }
  | { readonly _tag: "Defect"; readonly defect: string } | { readonly _tag: "Refused"; readonly error: unknown } | { readonly _tag: "TimedOut" }
  | { readonly _tag: "Stopped"; readonly elements: number } | { readonly _tag: "Stop"; readonly code: number }
  | { readonly _tag: "Unavailable"; readonly unavailable: UnavailableFields }

/** try's exit when every call it made was unavailable: nothing was exercised (not 0, a pass, and not 3, no answer). */
export const NOTHING_EXERCISED = 6
/** An end's `unavailable` (a 503's body, or a 500's or a stream end line's beside `defect`), as `UnavailableFields`
 *  reads it; undefined when there is none, or it is not one (then the end is what its status says). */
const unavailableOf = (o: unknown): UnavailableFields | undefined => {
  if (o === null || typeof o !== "object" || !("unavailable" in o)) return undefined
  return Option.getOrUndefined(Schema.decodeUnknownOption(UnavailableFields)((o as { unavailable: unknown }).unavailable))
}

/** The run stopped with `code`: each line said (a string a wire body, written as it is; a pair one of Shem's own). */
const stopWith = (code: number, ...lines: ReadonlyArray<string | readonly [Kind, string]>) =>
  Effect.as(Effect.forEach(lines, (l) => typeof l === "string" ? Console.error(l) : say(l[0], l[1])), { _tag: "Stop", code } as End)
/** An answer's end (a stream read to its end or to `max` elements, then stopped). */
const endOf = (r: Response, max: number, from: string, hint: () => string | undefined) => Effect.gen(function* () {
  if (r.status === 200 && r.headers.get("content-type") === "application/x-ndjson" && r.body) {
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    yield* Effect.addFinalizer(() => Effect.promise(() => reader.cancel().catch(() => undefined)))
    let rest = "", elements = 0
    for (;;) {
      const read = yield* Effect.tryPromise(() => reader.read()).pipe(Effect.option)
      if (Option.isNone(read)) return yield* stopWith(3, ["unreachable", `the connection to ${from} was lost`])
      if (read.value.done) break
      const lines = (rest + read.value.value).split("\n")
      rest = lines.pop() ?? ""
      for (const l of lines.filter((x) => x.trim() !== "")) {
        let o: Record<string, unknown>
        try { o = JSON.parse(l) } catch { return yield* stopWith(3, ["not-shem", `${from} answered a stream line that is not JSON: ${l.slice(0, 200)}`]) }
        if ("element" in o) { if (++elements >= max) return { _tag: "Stopped", elements } as End; continue }
        return lineEnd(o)
      }
    }
    if (rest.trim() !== "") { try { return lineEnd(JSON.parse(rest)) } catch { /* below */ } }
    return { _tag: "Defect", defect: "the stream ended without an end" } as End
  }
  const text = yield* Effect.tryPromise(() => r.text()).pipe(Effect.option)
  if (Option.isNone(text)) return yield* stopWith(3, ["unreachable", `the connection to ${from} was lost`])
  if (!isJson(text.value)) return yield* stopWith(3, ["not-shem", `${from} answered ${r.status} with a body that is not JSON (is it a Shem application?): ${text.value.slice(0, 200)}`])
  const body = JSON.parse(text.value) as Record<string, unknown> | null
  const field = (k: string) => body !== null && typeof body === "object" ? body[k] : undefined
  // (an Unavailable, by its body, whatever its status: 503 if its call did not run, 500 if it may have, decision 635)
  const gone = r.status === 500 || r.status === 503 ? unavailableOf(body) : undefined
  if (gone !== undefined) return { _tag: "Unavailable", unavailable: gone } as End
  switch (r.status) {
    case 200: case 202: return { _tag: "Result" } as End
    case 400: return { _tag: "Refused", error: field("error") ?? body } as End
    case 409: return { _tag: "Interrupted" } as End
    case 422: return { _tag: "Error", error: field("error") } as End
    case 500: return { _tag: "Defect", defect: String(field("defect") ?? JSON.stringify(body)) } as End
    case 401: case 403: return yield* stopWith(4, text.value.trim())
    case 404: { const h = hint(); return yield* stopWith(2, JSON.stringify({ error: field("error") ?? body }), ...(h === undefined ? [] : [["hint", h] as const])) }
    default: return yield* stopWith(3, ["not-shem", `${from} answered ${r.status}: ${text.value.trim().slice(0, 200)}`])
  }
})
const lineEnd = (o: Record<string, unknown>): End =>
  unavailableOf(o) !== undefined ? { _tag: "Unavailable", unavailable: unavailableOf(o)! }
    : "result" in o ? { _tag: "Result" } : "error" in o ? { _tag: "Error", error: o.error } : "interrupted" in o ? { _tag: "Interrupted" }
    : { _tag: "Defect", defect: String(o.defect ?? JSON.stringify(o)) }

/** One case: a fresh actor created (its key generated), then the call; its end, and whether an actor was made. */
const runCase = (connection: Connection, t: Target, c: Case, max: number, where: Parameters<typeof hintOf>[0]) => Effect.gen(function* () {
  const from = Option.getOrElse(where.url, () => "the application")
  const json = { "content-type": "application/json" }
  const body = (part: string) => c.values[part] === undefined ? undefined : JSON.stringify(c.values[part]!.json)
  const send = (path: string, b: string | undefined) => connection.send(path, { ...(b === undefined ? {} : { body: b }), headers: { ...json, "idempotency-key": fresh() } }).pipe(
    // (not reached, or cut off: said on stderr; the run stops, exit 3)
    Effect.map(Option.some), Effect.catch(() => Effect.succeed(Option.none<Response>())))
  let path: string
  let created = false
  if (t._tag === "Function") path = `/fn/${encodeURIComponent(t.name)}`
  else if (t._tag === "Keyed") path = `/${encodeURIComponent(t.actorName)}/${keySegment(t.key)}/${encodeURIComponent(t.method.name)}`
  else {
    const r = yield* send(`/${encodeURIComponent(t.actorName)}`, body("key"))
    if (Option.isNone(r)) return { end: { _tag: "Stop", code: 3 } as End, created }
    if (r.value.status !== 200) return { end: yield* endOf(r.value, max, from, hintOf(where, { _tag: "Actor", actor: t.actorName })), created }
    const text = yield* Effect.tryPromise(() => r.value.text()).pipe(Effect.option)
    const key = Option.isSome(text) && isJson(text.value) ? (JSON.parse(text.value) as { key?: unknown }).key : undefined
    if (typeof key !== "string") return { end: yield* stopWith(3, ["not-shem", `${from} answered a creation without a key: ${Option.getOrElse(text, () => "").slice(0, 200)}`]), created }
    created = true
    path = `/${encodeURIComponent(t.actorName)}/${keySegment(key)}/${encodeURIComponent(t.method.name)}`
  }
  const r = yield* send(path, body("argument"))
  if (Option.isNone(r)) return { end: { _tag: "Stop", code: 3 } as End, created }
  return { end: yield* endOf(r.value, max, from, hintOf(where, t._tag === "Function" ? { _tag: "Function", name: t.name } : { _tag: "Method", actor: t.actorName, key: "", method: t.method.name })), created }
})

// ---------------------------------------------------------------- confirmation

/** `try` makes real calls: on a store or deployment, asked on a terminal (y/N on stderr, the answer from stdin), else
 *  refused without `--yes`. */
const confirm = (question: string, place: string) => Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  if (!(yield* stdio.stdinIsTerminal)) return yield* mistake(`try makes real calls on ${place}: give --yes to make them (off a terminal there is no prompt)`)
  yield* Console.error(`${question} [y/N]`)
  const line = yield* Stream.runHead(Stream.splitLines(Stream.decodeText(stdio.stdin))).pipe(Effect.orElseSucceed(() => Option.none<string>()))
  if (!/^\s*y(es)?\s*$/i.test(Option.getOrElse(line, () => ""))) return yield* mistake("not confirmed: no calls made")
})

// ---------------------------------------------------------------- the report

/** A duration: a number and its unit (ms, s, m, h). */
export const durationOf = (text: string): { readonly ms: number } | undefined => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h)\s*$/.exec(text)
  if (m === null) return undefined
  const ms = Number(m[1]) * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const)[m[2] as "ms" | "s" | "m" | "h"]
  return ms > 0 ? { ms } : undefined
}
/** A word for a POSIX shell: as it is when it has nothing a shell reads, else single-quoted. */
const quoted = (w: string) => /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`
const OTHER = "other shapes"
/** An interruption's finding (decision 636's ruling on try): try interrupts none of its calls, so one it hears is a
 *  crash (a crashed implementation ends its call interrupted on every provider) or a provider stop. The same on every
 *  provider; in process (memory, SQLite) the crash is the host's log line on stderr, as `shem` logs it. */
const NOT_BY_TRY = "interrupted, not by try (a crash or a provider stop; see the host's log)"
interface Counts { shape: string; calls: number; results: number; errors: Record<string, number>; interrupted: number; defects: number; refused: number; timedOut: number; stopped: number; unavailable: number }
/** An unavailable call, listed apart from the findings: its case, shape and input, and what was unavailable. */
type Gone = { case: number; shape: string; key?: unknown; argument?: unknown } & UnavailableFields

const reportOf = (t: Target, seed: number, results: ReadonlyArray<{ readonly c: Case; readonly end: End }>, classes: ReadonlyArray<string>, shared: Shared, timeout: string) => {
  const rows = new Map<string, Counts>()
  const row = (shape: string) => {
    let r = rows.get(shape)
    if (r === undefined) { r = { shape, calls: 0, results: 0, errors: {}, interrupted: 0, defects: 0, refused: 0, timedOut: 0, stopped: 0, unavailable: 0 }; rows.set(shape, r) }
    return r
  }
  for (const c of classes) row(c)
  // (the flags that name where the calls went, so a repeat line goes there too)
  const flags = [
    ...Option.match(shared.app, { onNone: () => [], onSome: (v) => [`--app ${quoted(v)}`] }),
    ...Option.match(shared.url, { onNone: () => [], onSome: (v) => [`--url ${quoted(v)}`] }),
    ...Option.match(shared.target, { onNone: () => [], onSome: (v) => [`--target ${quoted(v)}`] })
  ].map((f) => ` ${f}`).join("")
  const findings: Array<{ case: number; shape: string; key?: unknown; argument?: unknown; end: Record<string, unknown>; repeat: string }> = []
  const unavailable: Array<Gone> = []
  const text: Array<string> = []
  results.forEach(({ c, end }, i) => {
    const shapes = c.classes.length > 0 ? c.classes : [OTHER]
    for (const s of shapes) {
      const r = row(s)
      r.calls++
      switch (end._tag) {
        case "Result": r.results++; break
        case "Error": { const k = JSON.stringify(end.error) ?? "null"; r.errors[k] = (r.errors[k] ?? 0) + 1; break }
        case "Interrupted": r.interrupted++; break
        case "Defect": r.defects++; break
        case "Refused": r.refused++; break
        case "TimedOut": r.timedOut++; break
        case "Stopped": r.stopped++; break
        case "Unavailable": r.unavailable++; break
      }
    }
    // (an Unavailable is the provider's state, not the user's code: listed apart, never a finding, ran or not)
    if (end._tag === "Unavailable") {
      const key = c.values.key, argument = c.values.argument
      unavailable.push({ case: i + 1, shape: shapes.join(", "), ...(key === undefined ? {} : { key: key.json }), ...(argument === undefined ? {} : { argument: argument.json }), ...end.unavailable })
      return
    }
    // (an interruption is a finding too: try interrupts no call it makes (a call past --timeout is timed out, a stream
    // past --max-elements stopped), so one it hears is a crash or a provider stop, decision 636's ruling on try)
    if (end._tag !== "Defect" && end._tag !== "Refused" && end._tag !== "TimedOut" && end._tag !== "Interrupted") return
    const key = c.values.key, argument = c.values.argument
    const keyWord = t._tag === "Keyed" ? quoted(t.keyWord) : t._tag === "Fresh" ? quoted(key === undefined ? "null" : JSON.stringify(key.json)) : ""
    const words = t._tag === "Function" ? `fn/${t.name}` : `${quoted(t.actorName)} ${keyWord} ${quoted(t.method.name)}`
    const repeat = `shem call ${words}${argument === undefined ? "" : ` ${quoted(JSON.stringify(argument.json))}`}${flags}`
    const ended = end._tag === "Defect" ? { defect: end.defect } : end._tag === "Refused" ? { refused: end.error }
      : end._tag === "Interrupted" ? { interrupted: NOT_BY_TRY } : { timedOut: timeout }
    findings.push({ case: i + 1, shape: shapes.join(", "), ...(key === undefined ? {} : { key: key.json }), ...(argument === undefined ? {} : { argument: argument.json }), end: ended, repeat })
  })
  const counted = [...rows.values()].filter((r) => r.shape !== OTHER || r.calls > 0)
  text.push(`${t.shown}, seed ${seed}, ${results.length} call${results.length === 1 ? "" : "s"}`)
  const any = (f: (r: Counts) => number) => counted.some((r) => f(r) > 0)
  const cols: Array<[string, (r: Counts) => number]> = [
    ["result", (r) => r.results], ["error", (r) => Object.values(r.errors).reduce((x, y) => x + y, 0)],
    ...(any((r) => r.interrupted) ? [["interrupted", (r: Counts) => r.interrupted] as [string, (r: Counts) => number]] : []),
    ["defect", (r) => r.defects],
    ...(any((r) => r.refused) ? [["refused", (r: Counts) => r.refused] as [string, (r: Counts) => number]] : []),
    ...(any((r) => r.timedOut) ? [["timed out", (r: Counts) => r.timedOut] as [string, (r: Counts) => number]] : []),
    ...(any((r) => r.stopped) ? [["stopped", (r: Counts) => r.stopped] as [string, (r: Counts) => number]] : []),
    ...(any((r) => r.unavailable) ? [["unavailable", (r: Counts) => r.unavailable] as [string, (r: Counts) => number]] : [])
  ]
  const width = Math.min(48, Math.max(...counted.map((r) => r.shape.length)))
  const callsWidth = Math.max(...counted.map((r) => String(r.calls).length))
  const widths = cols.map(([, f]) => Math.max(...counted.map((r) => String(f(r)).length)))
  for (const r of counted)
    text.push(`${r.shape.padEnd(width)}  ${String(r.calls).padStart(callsWidth)}  ${cols.map(([n, f], i) => `${n} ${String(f(r)).padEnd(widths[i]!)}`).join("  ")}`.trimEnd())
  for (const f of findings) {
    const e = f.end
    const what = "defect" in e ? `defect ${JSON.stringify(e.defect)}` : "refused" in e ? `refused ${JSON.stringify(e.refused)}`
      : "interrupted" in e ? NOT_BY_TRY : `timed out after ${timeout}`
    text.push(`finding: case ${f.case} (seed ${seed}), ${f.shape}: ${what}`, `  ${f.repeat}`)
  }
  if (unavailable.length > 0) text.push(`${unavailable.length} call${unavailable.length === 1 ? "" : "s"} unavailable (not exercised)`)
  for (const u of unavailable)
    text.push(`unavailable: case ${u.case} (seed ${seed}), ${u.shape}: ${u.kind === "function" ? "fn/" : ""}${u.name} ${u.reason._tag} (ran: ${u.ran}${u.via === undefined ? "" : `, via ${u.via}`})`)
  return {
    text, findings: findings.length, unavailable: unavailable.length,
    json: { target: t.shown, seed, count: results.length, classes: counted, findings, unavailable }
  }
}
