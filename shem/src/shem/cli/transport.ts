/** Reaching the application: built here (its Layer, then its `Http.handler`) or a deployment over `--url` (fetch),
 *  with the headers and idempotency key a request carries. */
import { Console, Context, Effect, Layer, Option, Scope, Stdio } from "effect"
import type { ActorDefinitionBase } from "../internal/actor.js"
import { ShemProvider, SYSTEM } from "../internal/launch.js"
import * as Http from "../Http.js"
import { fresh } from "../Idempotency.js"
import { type App, appKey, applicationOf, NO_MODULE } from "./app.js"
import { Done, firstLine, mistake, prettyCause } from "./errors.js"
import { version } from "./version.js"

/** Where a command's requests go: an application built here, or a deployment; and the module, if one loaded. */
export interface Where { readonly app: Option.Option<App>; readonly url: Option.Option<string>; readonly headers: ReadonlyArray<readonly [string, string]> }
/** The shared flags' values (`root` in `shared.ts`). */
export interface Shared { readonly app: Option.Option<string>; readonly url: Option.Option<string>; readonly header: ReadonlyArray<string> }

/** The application (loaded, or given to `Cli.run`), the deployment, and the headers: a mistake if neither is
 *  there (`needsModule`: the command, `list` or `describe`, which only a module can answer). */
export const whereOf = (shared: Shared, needsModule: false | "list" | "describe" = false) => Effect.gen(function* () {
  const app = yield* applicationOf(shared.app)
  if (needsModule !== false && Option.isNone(app)) return yield* mistake(`${needsModule} reads the application's definitions, so it needs its module: ${NO_MODULE.replace(/ \(or call.*$/, "")} (a deployment has no listing route)`)
  if (Option.isNone(app) && Option.isNone(shared.url)) return yield* mistake(NO_MODULE)
  if (shared.header.length > 0 && Option.isNone(shared.url)) return yield* mistake("--header is sent only with --url (in process there is no HTTP request)")
  if (Option.isSome(shared.url) && !/^https?:\/\/[^/]/i.test(shared.url.value))
    return yield* mistake(`--url ${JSON.stringify(shared.url.value)} is not an http:// or https:// URL (for example http://${shared.url.value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")})`)
  const headers: Array<readonly [string, string]> = []
  for (const h of shared.header) {
    const at = h.indexOf(":")
    const name = at < 0 ? "" : h.slice(0, at).trim()
    if (name === "" || /[\s:]/.test(name)) return yield* mistake(`--header ${JSON.stringify(h)} is not 'Name: value'`)
    headers.push([name, h.slice(at + 1).trim()])
  }
  return { app, url: shared.url, headers } satisfies Where
})
/** A call's idempotency key: `--idempotency-key`, or an `Idempotency-Key` header (`-H`), never both; else a fresh
 *  one. The header is taken out of the headers sent (the call sends its key itself). */
export const callKey = (where: Where, flag: Option.Option<string>) => Effect.gen(function* () {
  const given = where.headers.filter(([h]) => h.toLowerCase() === "idempotency-key")
  if (given.length > 1) return yield* mistake("an Idempotency-Key header is given twice")
  if (given.length === 1 && Option.isSome(flag)) return yield* mistake("the idempotency key is given twice: by --idempotency-key and by an Idempotency-Key header")
  const key = given.length === 1 ? given[0]![1] : Option.getOrElse(flag, fresh)
  if (key === "") return yield* mistake("the idempotency key is empty")
  return { key, where: { ...where, headers: where.headers.filter(([h]) => h.toLowerCase() !== "idempotency-key") } satisfies Where }
})

/** A request to the application, and its answer: built here (the application's Layer, then its `Http.handler`) or
 *  sent to `--url`. `use` reads the answer while the application runs. Not starting, or not reachable, is exit 3. */
export const exchange = <A>(where: Where, path: string, init: { readonly body?: string; readonly headers: Record<string, string>; readonly keeps?: string },
  use: (response: Response) => Effect.Effect<A, Done, Scope.Scope | Stdio.Stdio>) => Effect.scoped(Effect.gen(function* () {
  const bytes = new TextEncoder().encode(init.body ?? "")
  if (Option.isSome(where.url)) {
    const base = where.url.value.replace(/\/+$/, "")
    const own = Option.match(where.app, { onNone: () => undefined, onSome: (a) => a[appKey].headers })
    const signed = typeof own === "function" ? yield* Effect.promise(() => own(bytes)) : own ?? {}
    // (the module's headers, then each -H appended, as curl sends a header given twice; the call's own last)
    const headers = new Headers()
    for (const [h, v] of Object.entries(signed)) if (h.toLowerCase() !== "idempotency-key") headers.set(h, v)
    for (const [h, v] of where.headers) headers.append(h, v)
    if (!headers.has("user-agent")) headers.set("user-agent", `shem/${version}`)
    for (const [h, v] of Object.entries(init.headers)) headers.set(h, v)
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(`${base}${path}`, { method: "POST", headers, signal, ...(init.body === undefined ? {} : { body: bytes }) }),
      catch: (e) => e
    }).pipe(Effect.catch((e) => {
      // (nothing listening, or no such host: the request was never sent; anything else came after it was, so the call
      // may run: cut off)
      const cause = (e as { cause?: { code?: string } }).cause
      const unsent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"].includes(cause?.code ?? "")
      return Effect.andThen(Console.error(unsent ? `shem: cannot reach ${base}: ${firstLine(cause ?? e)}` : `shem: the connection to ${base} was lost: ${firstLine(cause ?? e)}`),
        Effect.fail(new Done({ code: 3, cutOff: !unsent })))
    }))
    return yield* use(response)
  }
  const a = (where.app as Option.Some<App>).value[appKey]
  const context = yield* Layer.build(a.layer as unknown as Layer.Layer<never, unknown>).pipe(
    Effect.catchCause((cause) => Effect.andThen(Console.error(`shem: the application did not start: ${prettyCause(cause)}`), Effect.fail(new Done({ code: 3 })))))
  // (a Layer that lacks an implementation it lists, unchecked in JavaScript, fails here: the application did not start)
  const handle = yield* Effect.provideContext(Http.handler(...(a.definitions as ReadonlyArray<ActorDefinitionBase<any, any, any>>)) as Effect.Effect<Http.Handler, never, any>, context).pipe(
    Effect.catchCause((cause) => Effect.andThen(Console.error(`shem: the application did not start: ${prettyCause(cause).replace(/^Service not found: shem\/fn\/(.*)$/, "its Layer does not implement fn/$1").replace(/^Service not found: shem\/actor\/(.*)$/, "its Layer does not host $1")}`), Effect.fail(new Done({ code: 3 })))))
  // (what create, submit and trigger leave behind lives in the provider, which, on memory, ends with this process)
  const provider = Context.getOrUndefined(context as Context.Context<ShemProvider>, ShemProvider) as { readonly platform?: string; readonly [SYSTEM]?: { readonly store?: unknown } } | undefined
  const memory = provider?.platform === "memory" && provider[SYSTEM] !== undefined && provider[SYSTEM].store === undefined
  const response = yield* Effect.tryPromise({
    try: (signal) => handle(new Request(`http://shem${path}`, { method: "POST", headers: init.headers, signal, ...(init.body === undefined ? {} : { body: bytes }) })),
    catch: (e) => e
  }).pipe(Effect.orDie)
  const done = yield* use(response)
  if (init.keeps !== undefined && memory)
    yield* Console.error(`shem: note: this application is on ShemProvider.memory, which keeps nothing past this process: ${init.keeps} ends with it`)
  return done
}))
