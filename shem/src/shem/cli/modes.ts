/** `shem modes <actor>`: an actor type's modes, each with its kind (data, call or machine), what a call calls, where its
 *  end moves (its machine's `next`) and its own modes, from the inspection route `GET /<actor>?modes` (ticket 511,
 *  decision 496): in process, or a deployment's behind its inspection gate. The route answers from the implementation
 *  the router's provider hosts (a definition has no modes: its implementation does): no actor is woken. */
import { Console, Effect, Option } from "effect"
import { Argument, Command } from "effect/cli"
import { actorsOf } from "./app.js"
import { closest, Done, mistake, say } from "./errors.js"
import { typeRouteOut, type TypeRoute } from "./methods.js"
import { root } from "./shared.js"
import { connect, whereOf } from "./transport.js"

interface Mode { readonly name: string; readonly kind: string; readonly target?: { readonly kind: string; readonly name?: string; readonly actor?: string; readonly method?: string }; readonly next?: string | Readonly<Record<string, string>>; readonly modes: ReadonlyArray<Mode> }
const isMode = (m: unknown): m is Mode =>
  typeof m === "object" && m !== null && typeof (m as Mode).name === "string" && typeof (m as Mode).kind === "string" &&
  Array.isArray((m as Mode).modes) && (m as Mode).modes.every(isMode)
/** Whether a body is the mode route's (`{actor, modes: [{name, kind, modes, ...}]}`). */
const isModes = (b: unknown): b is { readonly actor: string; readonly modes: ReadonlyArray<Mode> } =>
  typeof b === "object" && b !== null && !Array.isArray(b) && typeof (b as { actor?: unknown }).actor === "string" &&
  Array.isArray((b as { modes?: unknown }).modes) && (b as { modes: ReadonlyArray<unknown> }).modes.every(isMode)
/** A mode's line: its name, its kind, what it calls, where its end moves; its own modes indented beneath it. */
export const modeLines = (modes: ReadonlyArray<Mode>, depth = 0): ReadonlyArray<string> => modes.flatMap((m) => {
  const target = m.target === undefined ? "" : m.target.kind === "function" ? ` fn/${m.target.name}` : ` ${m.target.actor}.${m.target.method}`
  const next = m.next === undefined ? "" : typeof m.next === "string" ? ` -> ${m.next}` : ` -> {${Object.entries(m.next).map(([t, to]) => `${t}: ${to}`).join(", ")}}`
  return [`${"  ".repeat(depth)}${m.name} ${m.kind}${target}${next}`, ...modeLines(m.modes, depth + 1)]
})
const modeList: TypeRoute<{ readonly actor: string; readonly modes: ReadonlyArray<Mode> }> = { query: "modes", what: "mode list", is: isModes, lines: (b) => modeLines(b.modes) }

export const modes = Command.make("modes", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor type's name"))
}, ({ actor }) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  if (actor.startsWith("fn/")) return yield* mistake(`${actor} is a function, and has no modes: shem modes lists an actor type's modes`)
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
  return yield* Effect.scoped(Effect.gen(function* () {
    const connection = yield* connect(where)
    const response = yield* connection.send(`/${encodeURIComponent(actor)}?modes`, { method: "GET", headers: { accept: "application/json" } })
    yield* typeRouteOut(modeList, where, response, json, hint, (b) => b.modes.length === 0 ? `${b.actor} has no modes` : undefined)
  }))
})).pipe(Command.withDescription("list an actor type's modes, each with its kind, what it calls, where its end moves and its own modes, as a running application's implementation has them"),
  Command.withExamples([
    { command: "shem modes order --url http://localhost:8787", description: "a local server's order modes, one per line: name, kind, what it calls, -> where its end moves; nested modes indented" },
    { command: "shem modes order --json --url http://localhost:8787", description: "as JSON: {actor, modes: [{name, kind, target?, next?, modes}]}" },
    { command: "shem modes order --url https://app.example.com -H \"Authorization: Bearer $SHEM_INSPECT_TOKEN\"", description: "a deployment whose module sets inspection: Http.bearer(...)" }
  ]))
