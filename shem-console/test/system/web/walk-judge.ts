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
  /** The controls the probe's second look could not judge, as the page changed by itself (ticket 589). */
  readonly unjudged?: ReadonlyArray<string>
  /** Ticket 589: elements the page changed by itself, outside every live region, while the second look watched. */
  readonly unmarked?: ReadonlyArray<string>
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
  if ((after.unjudged?.length ?? 0) > 0) out.push(`${key}: controls not judged, as the page changed by itself while the probe watched: ${after.unjudged!.join("; ")}`)
  if ((after.unmarked?.length ?? 0) > 0) out.push(`${key}: elements that change by themselves outside every live region (mark them): ${after.unmarked!.join(", ")}`)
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

/** Ticket 589: whether a failed read of a probe page means the page is leaving (its document going away under a
 *  navigation), and nothing else: Playwright's words for a read cut by a navigation. Any other failure is its own,
 *  and fails the step with its message (a catch-all read a blank page's failed read as leaving, and hung). */
export const isLeavingError = (message: string): boolean =>
  /Execution context was destroyed|because of a navigation|Frame was detached|Cannot find context with specified id/.test(message)
