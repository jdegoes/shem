/** How a command ends other than done, and how an error is said in one line. */
import { Cause, Console, Context, Data, Effect, Logger } from "effect"

/** A command that ended with a code other than 0, its output written. */
export class Done extends Data.TaggedError("ShemCliDone")<{ readonly code: number; readonly cutOff?: boolean }> {}

/**
 * What one of Shem's own stderr lines is (ticket 79; `outputs.ts`'s `Message` documents each): `mistake` a usage
 * mistake (exit 2); `hint` what the application has, a did-you-mean; `note` a note or warning; `step` progress (serving,
 * building, reloaded); `cut-off` a call cut off, with the idempotency key to retry it; `unreachable` no answer from a
 * deployment; `not-started` an application or provider that did not start; `not-shem` an answer that is not Shem's;
 * `unsupported` not supported here (exit 5); `failed` the command's own work failed (exit 1, or 4 not signed in);
 * `unexpected` a defect of shem's; `warning` a warning of Node's own (`process.emitWarning`), with `--json` only, its
 * `name` and `code` beside the text (ticket 289: without it, Node printed it as no shape).
 */
export const KINDS = ["mistake", "hint", "note", "step", "cut-off", "unreachable", "not-started", "not-shem", "unsupported", "failed", "unexpected", "warning"] as const
export type Kind = typeof KINDS[number]
/** Whether Shem's own stderr lines are JSON (`--json` given): `run` sets it from the command line. */
export const JsonMessages = Context.Reference<boolean>("shem/cli/JsonMessages", { defaultValue: () => false })
/** One of Shem's own stderr lines, as written: `shem: <text>`, or with `--json` `{"shem":"<text>","kind":"<kind>"}`. */
export const lineOf = (json: boolean, kind: Kind, text: string): string => json ? JSON.stringify({ shem: text, kind }) : `shem: ${text}`
/** A warning of Node's own (`process.emitWarning`, or Node's), as one of Shem's own stderr lines with `--json`: a
 *  `Message` of kind `warning`, `<name>: <message>` its text, with its `name` and `code` (ticket 289). */
export const warningLine = (w: Error & { readonly code?: unknown }): string =>
  JSON.stringify({ shem: `${w.name}: ${w.message}`, kind: "warning", name: w.name, ...(typeof w.code === "string" ? { code: w.code } : {}) })
/**
 * With `--json`, every stderr line has a shape, so Node's own warnings do too (ticket 289): Node's printing of them
 * (its own `warning` listener, `(node:<pid>) <name>: <message>`, which no shape describes) is removed, and each is
 * written as `warningLine` says, with `console.error`, the writer `stderrLogger` writes with. Without `--json`, Node's
 * printing stays. Called by `main`, before any module of the application is read.
 */
export const warningsAsMessages = (): void => {
  process.removeAllListeners("warning")
  process.on("warning", (w) => { console.error(warningLine(w)) })
}
/** Shem's own line `text`, of `kind`, on stderr. */
export const say = (kind: Kind, text: string) => Effect.flatMap(JsonMessages, (json) => Console.error(lineOf(json, kind, text)))
/** The text of one of Shem's own lines in either form (`shem: <text>`, or JSON with `shem`), or undefined. */
export const shemTextOf = (line: string): string | undefined => {
  if (line.startsWith("shem: ")) return line.slice(6)
  if (!line.startsWith("{\"shem\":")) return undefined
  const o = (() => { try { return JSON.parse(line) as { shem?: unknown } } catch { return undefined } })()
  return typeof o?.shem === "string" ? o.shem : undefined
}
/** Whether a command line asks for JSON (`--json`, before any `--`). */
export const asksJson = (args: ReadonlyArray<string>): boolean => {
  const end = args.indexOf("--")
  return (end === -1 ? args : args.slice(0, end)).includes("--json")
}
/** A usage mistake: said on stderr, exit 2. */
export const mistake = (message: string) => Effect.andThen(say("mistake", message), Effect.fail(new Done({ code: 2 })))
export const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!
/** Why a file could not be read, plainly (a platform error's reason, not its call). */
export const readError = (e: unknown): string => {
  const reason = (e as { reason?: { _tag?: string } }).reason?._tag ?? (e as { _tag?: string })._tag
  return reason === "NotFound" ? "no such file" : reason === "PermissionDenied" ? "permission denied" : reason === "BadResource" ? "not a file" : firstLine(e)
}
/** The closest of `names` to `name`, if it is at most two edits away (a typo's suggestion). */
export const closest = (name: string, names: ReadonlyArray<string>): string | undefined => {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j)
    for (let i = 1; i <= a.length; i++) {
      const next = [i]
      for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)))
      row = next
    }
    return row[b.length]!
  }
  let best: string | undefined, bestD = 3
  for (const n of names) { const d = distance(name, n); if (d < bestD && n !== name) { best = n; bestD = d } }
  return best
}
/** A cause's first failure or defect, one line ("interrupted" if it has none). */
export const prettyCause = (cause: Cause.Cause<unknown>): string => {
  const failure = cause.reasons.find((r) => r._tag === "Fail" || r._tag === "Die") as { readonly error?: unknown; readonly defect?: unknown } | undefined
  return firstLine(failure === undefined ? "interrupted" : "error" in failure ? failure.error : failure.defect)
}
/**
 * What `shem` logs with in place of Effect's default logger, which writes to stdout: each log record (a provider's
 * defect or warning, the application's own `Effect.log`) one of Shem's own stderr lines, `note`, on the `console`
 * given (the command's): `shem: <level>: <message>`, its cause's first line after it, or with `--json` a `Message`.
 * stdout carries only results.
 */
export const stderrLogger = (json: boolean, console: Console.Console): Logger.Logger<unknown, void> =>
  Logger.make(({ logLevel, message, cause }) => {
    const parts = (Array.isArray(message) ? message : [message]).map(firstLine)
    if (cause.reasons.length > 0) parts.push(prettyCause(cause))
    console.error(lineOf(json, "note", `${logLevel.toLowerCase()}: ${parts.join(" ")}`))
  })
