/** How a command ends other than done, and how an error is said in one line. */
import { Cause, Console, Data, Effect } from "effect"

/** A command that ended with a code other than 0, its output written. */
export class Done extends Data.TaggedError("ShemCliDone")<{ readonly code: number; readonly cutOff?: boolean }> {}
/** A usage mistake: said on stderr, exit 2. */
export const mistake = (message: string) => Effect.andThen(Console.error(`shem: ${message}`), Effect.fail(new Done({ code: 2 })))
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
