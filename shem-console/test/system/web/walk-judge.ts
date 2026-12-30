// The web walks' per-step assertions (ticket 332), as pure functions over recorded page states, after the mock walk
// (console/mocks/web/walk.mjs): after each step, no page error, no dead control, no dialog parameter left in the URL
// once no dialog is open, Esc and `-` add no history entry, and a single-letter key never writes on its own.
// Node only and no browser: test/unit/walk-assertions.test.ts judges recorded states with them; walk.ts records them.

/** A page as the walk records it after a step. */
export interface PageState {
  readonly url: string
  /** `history.length`. */
  readonly history: number
  /** Every page error so far. */
  readonly errors: ReadonlyArray<string>
  /** The visible controls whose activation changed nothing (a probe's finding). */
  readonly dead: ReadonlyArray<string>
  /** Whether a dialog is open (`[role=dialog]`, `<dialog open>`). */
  readonly dialogOpen: boolean
  /** Every request so far that is not a read (`METHOD url`). */
  readonly writes: ReadonlyArray<string>
}

/** The URL parameters a dialog or a bulk selection carries while it is open. */
export const DIALOG_PARAMS = ["dialog", "confirm", "edit", "mark", "all", "write"] as const

/** What is wrong after pressing `key`, from the page `before` to `after`; empty when the step is clean. */
export const judge = (key: string, before: PageState, after: PageState): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const e of after.errors.slice(before.errors.length)) out.push(`${key}: a page error: ${e}`)
  if (after.dead.length > 0) out.push(`${key}: dead controls: ${after.dead.join("; ")}`)
  if (!after.dialogOpen) {
    const params = new URL(after.url).searchParams
    const left = DIALOG_PARAMS.filter((p) => params.has(p))
    if (left.length > 0) out.push(`${key}: no dialog is open, but the URL keeps ${left.join(", ")}`)
  }
  if ((key === "Escape" || key === "-") && after.history > before.history) out.push(`${key}: added a history entry (${before.history} to ${after.history})`)
  const wrote = after.writes.slice(before.writes.length)
  if (/^[A-Za-z0-9]$/.test(key) && wrote.length > 0) out.push(`${key}: a single-letter key wrote on its own: ${wrote.join(", ")}`)
  return out
}
