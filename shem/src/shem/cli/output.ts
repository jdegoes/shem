/** The answer written out: stdout only for results (indented on a terminal), everything else on stderr; a stream
 *  as NDJSON lines as they arrive; the hints a 404 adds; what a call cut off says. */
import { Console, Effect, Option, Stdio } from "effect"
import { actorsOf, functionsOf } from "./app.js"
import { isJson, shownTarget, type Target } from "./args.js"
import { closest, Done, firstLine, mistake } from "./errors.js"
import { exitOf } from "./exit.js"
import type { Where } from "./transport.js"

/** Whether stdout is a terminal (`Stdio`'s, so a test sets it): a single JSON answer is indented there. */
export const onTerminal = Effect.flatMap(Effect.service(Stdio.Stdio), (s) => s.stdoutIsTerminal)
const oneLine = (text: string): string => { try { return JSON.stringify(JSON.parse(text)) } catch { return text } }
/** A value as JSON on stdout: indented on a terminal, one line otherwise. */
export const printJson = (value: unknown) => Effect.flatMap(onTerminal, (tty) => Console.log(JSON.stringify(value, null, tty ? 2 : undefined)))
/**
 * An answer written out: a stream's lines as they arrive (elements and a `result` on stdout, any other end on
 * stderr); a JSON body on stdout (done) or stderr (anything else), with the exit code its status gives; a body that is
 * not JSON, exit 3. `hint`: a line for a 404 (what the application has), when its module is loaded.
 */
export const answer = (where: Where, response: Response, hint: () => string | undefined, triggered?: Target) => Effect.gen(function* () {
  const from = Option.getOrElse(where.url, () => "the application")
  const lost = (e: unknown) => Effect.andThen(Console.error(`shem: the connection to ${from} was lost: ${firstLine((e as { cause?: unknown }).cause ?? e)}`), Effect.fail(new Done({ code: 3, cutOff: true })))
  if (response.status === 200 && response.headers.get("content-type") === "application/x-ndjson" && response.body && triggered !== undefined) {
    // (a trigger of a streaming call, unknown here without the module: the deployment called it instead; stopped at
    // once, its request ended, as `trigger` refuses one it knows of)
    yield* Effect.promise(() => response.body!.cancel().catch(() => undefined))
    return yield* mistake(`${shownTarget(triggered)} streams, so it cannot be triggered (its elements need a caller): call it instead; the call sent was stopped`)
  }
  if (response.status === 200 && response.headers.get("content-type") === "application/x-ndjson" && response.body) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    yield* Effect.addFinalizer(() => Effect.promise(() => reader.cancel().catch(() => undefined)))
    let rest = "", last: string | undefined
    const line = (l: string) => Effect.gen(function* () {
      let o: unknown
      try { o = JSON.parse(l) } catch { o = undefined }
      if (o === null || typeof o !== "object") { yield* Console.error(`shem: ${from} answered a stream line that is not JSON: ${l.slice(0, 200)}`); return yield* new Done({ code: 3 }) }
      last = l
      if ("element" in o || "result" in o) yield* Console.log(l)
      else yield* Console.error(l)
    })
    for (;;) {
      const read = yield* Effect.tryPromise(() => reader.read()).pipe(Effect.catch(lost))
      if (read.done) break
      const lines = (rest + read.value).split("\n")
      rest = lines.pop() ?? ""
      for (const l of lines) if (l.trim() !== "") yield* line(l)
    }
    if (rest.trim() !== "") yield* line(rest)
    if (last === undefined || !("result" in JSON.parse(last))) {
      if (last === undefined || "element" in JSON.parse(last)) yield* Console.error(`shem: the stream ended without an end`)
      return yield* new Done({ code: 1 })
    }
    return
  }
  const text = yield* Effect.tryPromise(() => response.text()).pipe(Effect.catch(lost))
  if (!isJson(text)) {
    yield* Console.error(`shem: ${from} answered ${response.status} with a body that is not JSON (is it a Shem application?): ${text.slice(0, 200)}`)
    return yield* new Done({ code: 3 })
  }
  const code = exitOf(response.status)
  if (code === 0) {
    yield* Console.log((yield* onTerminal) ? JSON.stringify(JSON.parse(text), null, 2) : text.trim())
    return
  }
  // (a 404's `unavailable`, for `Http.provider` to rebuild its error, is no news on a command line: the error says it)
  const body = JSON.parse(text) as unknown
  const shown = response.status === 404 && body !== null && typeof body === "object" && "unavailable" in body && "error" in body
    ? JSON.stringify({ error: (body as { error: unknown }).error }) : oneLine(text)
  yield* Console.error(shown)
  const more = response.status === 404 ? hint() : undefined
  if (more !== undefined) yield* Console.error(`shem: ${more}`)
  return yield* new Done({ code })
})
/** What an application has, said when a 404 names something it has not. */
export const hintOf = (where: Where, target: Target | { readonly _tag: "Actor"; readonly actor: string }) => (): string | undefined => {
  if (Option.isNone(where.app)) return undefined
  const a = where.app.value
  const names = [...actorsOf(a).map((d) => d.name as string), ...functionsOf(a).map((f) => `fn/${f.name}`)]
  const meant = (name: string, among: ReadonlyArray<string>) => { const m = closest(name, among); return m === undefined ? "" : `; did you mean ${m}?` }
  const everything = (name: string) => `this application has: ${names.join(", ") || "nothing"}${meant(name, names)}`
  if (target._tag === "Function") return functionsOf(a).some((f) => f.name === target.name) ? undefined : everything(`fn/${target.name}`)
  const d = actorsOf(a).find((x) => x.name === target.actor)
  if (d === undefined) return everything(target.actor)
  if (target._tag === "Method" && !Object.hasOwn(d.methods, target.method)) return `${d.name} has: ${Object.keys(d.methods).join(", ")}${meant(target.method, Object.keys(d.methods))}`
  return undefined
}
/** A call cut off (Ctrl-C, a signal, a lost connection): its idempotency key on stderr, so a retry with it gets one
 *  result (only then: no key on every call). */
export const keyedRetry = <A, R>(key: string, e: Effect.Effect<A, Done, R>) => e.pipe(
  Effect.onInterrupt(() => Console.error(`shem: cut off; to retry it as the same call: --idempotency-key ${key}`)),
  Effect.tapError((d) => d.cutOff === true ? Console.error(`shem: to retry it as the same call: --idempotency-key ${key}`) : Effect.void))
