/** `shem inspect <actor> <key>`: one actor, read-only (ticket 66, decision 495): its state as its state Schema encodes
 *  it, its mode, open calls, served invocations, timers and outbox, and its turn, from the inspection route
 *  `GET /<actor>/<key>` (decision 496): in process, or a deployment's behind its inspection gate. */
import { Console, Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import type { Inspected, InspectedMode } from "../internal/inspect.js"
import { keySegment } from "../internal/path.js"
import { actorsOf } from "./app.js"
import { isJson, keyWord } from "./args.js"
import { closest, Done, firstLine, mistake, say } from "./errors.js"
import { exitOf } from "./exit.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { connect, whereOf, type Where } from "./transport.js"

/** The text form: the id and turn, then a line for each part (`none` for an empty one); a harness's spend last. */
export const textOf = (d: Inspected): ReadonlyArray<string> => {
  const compact = (v: unknown) => JSON.stringify(v) ?? "null"
  const modeText = (m: InspectedMode | null): string => m === null ? "none" : `${m.name}${m.state === null ? "" : ` ${compact(m.state)}`}${m.mode === null ? "" : ` > ${modeText(m.mode)}`}`
  const part = (label: string, lines: ReadonlyArray<string>) => (lines.length === 0 ? ["none"] : lines).map((l, i) => `${i === 0 ? label.padEnd(9) : " ".repeat(9)}${l}`)
  return [
    `${d.actor} ${d.key}  turn ${d.turn}`,
    ...(d.readable ? [] : part("unread", [`the running code cannot read it: ${d.reason ?? ""}`])),
    ...part("state", [compact(d.state)]),
    ...part("mode", [modeText(d.mode)]),
    ...part("calls", d.calls.map((c) => `${c.slot}${c.key === "" ? "" : ` ${c.key}`} -> ${c.target}  ${c.handle}`)),
    ...part("serving", d.serving.map((s) => `${s.method} from ${s.caller}  ${s.handle}`)),
    ...part("timers", d.timers.map((t) => `${t.at} ${t.method ?? t.wire}`)),
    ...part("outbox", d.outbox.map((o) => `${o.wire} -> ${o.to}`)),
    // (a loop harness's spend, ticket 513: each running prompt's steps of its limit)
    ...(d.spend === undefined ? [] : part("spend", d.spend.prompts.length === 0 ? [`no prompt running, ${d.spend.limit} ${d.spend.unit} each`]
      : d.spend.prompts.map((p) => `${p.steps} of ${d.spend!.limit} ${d.spend!.unit}  ${p.handle}`)))
  ]
}
const isInspected = (x: unknown): x is Inspected => {
  const d = x as Partial<Inspected>
  return typeof x === "object" && x !== null && !Array.isArray(x) && typeof d.actor === "string" && typeof d.key === "string" && typeof d.turn === "number"
    && typeof d.readable === "boolean" && Array.isArray(d.calls) && Array.isArray(d.serving) && Array.isArray(d.timers) && Array.isArray(d.outbox)
}

/** The answer to `GET /<actor>/<key>`, written out: the document (or its state, or the text) on stdout, everything else
 *  on stderr, exit as its status gives (a Shem 405, from a router before the inspection routes, exits 5). */
const inspectedOut = (where: Where, response: Response, show: "text" | "json" | "state", hint: () => string | undefined) => Effect.gen(function* () {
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
    if (!isInspected(body)) {
      yield* say("not-shem", `${from} answered 200 with a body that is no actor's (is it a Shem application?): ${text.slice(0, 200)}`)
      return yield* new Done({ code: 3 })
    }
    if (show === "json") return yield* printJson(body)
    if (show === "state") return yield* printJson(body.state)
    for (const line of textOf(body)) yield* Console.log(line)
    return
  }
  // (a router from before the inspection routes answers a GET 405, with its JSON: not supported there, exit 5)
  if (response.status === 405 && shemBody && "error" in (body as object)) {
    yield* Console.error(JSON.stringify(body))
    yield* say("unsupported", `${from} has no inspection routes (it answered GET 405): the deployment may run an older Shem; redeploy it with this one`)
    return yield* new Done({ code: 5 })
  }
  yield* Console.error(JSON.stringify(body))
  if (response.status === 501) yield* say("unsupported", `${from} cannot inspect its actors here${shemBody && typeof (body as { instead?: unknown }).instead === "string" ? `: use ${(body as { instead: string }).instead}` : ""}`)
  if (response.status === 403) yield* say("hint", `inspection is off on ${from}: give its router an inspection verifier (Http.handler's, Cluster's http, the Cloudflare or Golem host's inspection); shem serve turns it on bound to loopback`)
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: response.status === 405 ? 1 : exitOf(response.status) })
})

export const inspect = Command.make("inspect", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor type's name")),
  key: Argument.String("key").pipe(Argument.withDescription("its key: JSON ('{\"start\":0}', '\"alice\"'), null, or arg:... create:... as Shem prints it")),
  state: Flag.Boolean("state").pipe(Flag.withDescription("print only the state's JSON (for jq and diffs)"), Flag.withoutNegation, Flag.withDefault(false))
}, ({ actor, key: word, state }) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  if (actor.startsWith("fn/")) return yield* mistake(`${actor} is a function, and functions have no instances: shem inspect shows one actor (<actor> <key>)`)
  if (state && json) return yield* mistake("--state prints only the state's JSON, --json the whole actor: give one of them")
  const key = yield* keyWord(word)
  const where = yield* whereOf(shared)
  // (with the module, an actor type it does not have is refused here, with what it has)
  const names = Option.match(where.app, { onNone: () => undefined, onSome: (a) => actorsOf(a).map((d) => d.name as string) })
  const hint = () => {
    if (names === undefined || names.includes(actor)) return undefined
    const meant = closest(actor, names)
    return `the application has: ${names.join(", ") || "no actors"}${meant === undefined ? "" : `; did you mean ${meant}?`}`
  }
  if (names !== undefined && !names.includes(actor)) {
    yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(actor)}` }))
    yield* say("hint", hint()!)
    return yield* new Done({ code: 2 })
  }
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where)
    // (in process on memory, nothing outlives a command: there is no actor to show)
    if (connection.memory)
      yield* say("note", `note: this application is on ShemProvider.memory, which keeps nothing past this process, so this command's own run has no actors; to inspect a running application's, ${connection.includesProvider ? "" : "choose --provider sqlite, or "}run it with shem serve and add its --url`)
    // (in process on a store, starting the provider took up what it held: due timers fire, kept requests run)
    const resumed = connection.resumed?.() ?? 0
    if (resumed > 0) yield* say("note", `note: starting the application on its store took up ${resumed} pending ${resumed === 1 ? "piece" : "pieces"} of work (due timers, kept calls), which may run before the actor is read; inspect itself changes nothing`)
    const response = yield* connection.send(`/${encodeURIComponent(actor)}/${keySegment(key)}`, { method: "GET", headers: { accept: "application/json" } })
    yield* inspectedOut(where, response, json ? "json" : state ? "state" : "text", hint)
  }))
})).pipe(Command.withDescription("show one actor, read-only: its state (as its state Schema encodes it), mode, open calls, served invocations, timers and outbox"),
  Command.withExamples([
    { command: "shem inspect counter '{\"start\":0}' --url http://localhost:8787", description: "a counter, as text: its turn, state, mode, calls, serving, timers, outbox" },
    { command: "shem inspect counter '{\"start\":0}' --state", description: "only the state's JSON, for jq and diffs" },
    { command: "shem inspect desk '\"d1\"' --json | jq -r .mode.name", description: "the whole actor as one JSON document" }
  ]))
