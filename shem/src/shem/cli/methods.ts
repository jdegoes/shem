/** `shem methods <actor>`: an actor type's methods, each with its argument's and result's JSON Schemas (and what it
 *  emits, receives and fails with, where declared), from the inspection route `GET /<actor>?methods` (ticket 459,
 *  decision 496): in process, or a deployment's behind its inspection gate. The route answers from the definitions the
 *  router serves, as `shem list <actor> --json` prints them from the module: no actor is woken. */
import { Console, Effect, Option } from "effect"
import { Argument, Command } from "effect/cli"
import { actorsOf } from "./app.js"
import { isJson } from "./args.js"
import { closest, Done, firstLine, mistake, say } from "./errors.js"
import { exitOf } from "./exit.js"
import { jsonSignatureText } from "./list.js"
import { printJson } from "./output.js"
import { root } from "./shared.js"
import { connect, whereOf, type Where } from "./transport.js"

/** Whether a body is the method list's (`{actor, methods: [{name, result, ...}]}`). */
const isMethodList = (b: unknown): b is { readonly actor: string; readonly methods: ReadonlyArray<{ readonly name: string; readonly result: unknown }> } =>
  typeof b === "object" && b !== null && !Array.isArray(b) && typeof (b as { actor?: unknown }).actor === "string" &&
  Array.isArray((b as { methods?: unknown }).methods) &&
  (b as { methods: ReadonlyArray<unknown> }).methods.every((m) => typeof m === "object" && m !== null && typeof (m as { name?: unknown }).name === "string" && "result" in m)

/** A route of an actor type's (`?methods`, `?modes`): its query parameter, what its 200 body is (`is`, and its name,
 *  `what`, for the refusal of one that is not), and the lines its body is written as without `--json`. */
export interface TypeRoute<B> { readonly query: string; readonly what: string; readonly is: (b: unknown) => b is B; readonly lines: (b: B) => ReadonlyArray<string> }
const methodList: TypeRoute<{ readonly actor: string; readonly methods: ReadonlyArray<{ readonly name: string; readonly result: unknown }> }> = {
  query: "methods", what: "method list", is: isMethodList, lines: (b) => b.methods.map((m) => `${m.name}${jsonSignatureText(m)}`)
}
/** The answer to `GET /<actor>?methods`, written out: a line per method (or `--json`'s document) on stdout, everything
 *  else on stderr, exit as its status gives (a Shem 405, from a router before the inspection routes, exits 5). */
const methodsOut = (where: Where, response: Response, json: boolean, hint: () => string | undefined) => typeRouteOut(methodList, where, response, json, hint)
/** The answer to an actor type's route (`route`), written out as `methodsOut` writes the method list's: its lines (or
 *  `--json`'s document) on stdout, everything else on stderr, exit as its status gives (a Shem 405, from a router
 *  before the inspection routes, exits 5; a 200 that is the listing's, from a router before the route, exits 5 too). */
export const typeRouteOut = <B>(route: TypeRoute<B>, where: Where, response: Response, json: boolean, hint: () => string | undefined, empty?: (b: B) => string | undefined) => Effect.gen(function* () {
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
    // (a router from before the route answers GET /<actor>?<query> as the listing: its 200 is not the route's)
    if (!route.is(body)) {
      if (shemBody && Array.isArray((body as { actors?: unknown }).actors)) {
        yield* say("unsupported", `${from} serves no ${route.what} (it answered GET /<actor>?${route.query} with the type's actors): the deployment may run an older Shem; redeploy it with this one`)
        return yield* new Done({ code: 5 })
      }
      yield* say("not-shem", `${from} answered 200 with a body that is no ${route.what} (is it a Shem application?): ${text.slice(0, 200)}`)
      return yield* new Done({ code: 3 })
    }
    if (json) return yield* printJson(body)
    for (const l of route.lines(body)) yield* Console.log(l)
    const note = empty?.(body)
    if (note !== undefined) yield* say("note", note)
    return
  }
  // (a router from before the inspection routes answers a GET 405, with its JSON: not supported there, exit 5)
  if (response.status === 405 && shemBody && "error" in (body as object)) {
    yield* Console.error(JSON.stringify(body))
    yield* say("unsupported", `${from} has no inspection routes (it answered GET 405): the deployment may run an older Shem; redeploy it with this one`)
    return yield* new Done({ code: 5 })
  }
  yield* Console.error(JSON.stringify(body))
  if (response.status === 403) yield* say("hint", `inspection is off on ${from}: give its router an inspection verifier (Http.handler's, Cluster's http, the Cloudflare or Golem host's inspection); shem serve turns it on bound to loopback`)
  if (response.status === 404) { const more = hint(); if (more !== undefined) yield* say("hint", more) }
  return yield* new Done({ code: response.status === 405 ? 1 : exitOf(response.status) })
})

export const methods = Command.make("methods", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor type's name"))
}, ({ actor }) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  if (actor.startsWith("fn/")) return yield* mistake(`${actor} is a function, and has no methods: shem methods lists an actor type's methods (a function's signature: shem list ${actor})`)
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
    const response = yield* connection.send(`/${encodeURIComponent(actor)}?methods`, { method: "GET", headers: { accept: "application/json" } })
    yield* methodsOut(where, response, json, hint)
  }))
})).pipe(Command.withDescription("list an actor type's methods, each with its argument's and result's JSON Schemas, as a running application serves them"),
  Command.withExamples([
    { command: "shem methods counter --url http://localhost:8787", description: "a local server's counter methods, one per line: name, argument -> result" },
    { command: "shem methods counter --json --url http://localhost:8787", description: "as JSON: {actor, methods: [{name, argument?, result, emits?, receives?, error?}]}, each a JSON Schema" },
    { command: "shem methods counter --url https://app.example.com -H \"Authorization: Bearer $SHEM_INSPECT_TOKEN\"", description: "a deployment whose module sets inspection: Http.bearer(...)" }
  ]))
