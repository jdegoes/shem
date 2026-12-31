// The TUI's start budget (ticket 189, decision 1022): 1 500 ms, from spawn to the list's first frame, the median of
// five starts (first-slice-timing.frames.ts). A runner whose VM scatters past it with no regression gets an explicit
// override, `$SHEM_CONSOLE_START_BUDGET_MS`, set by the CI job (code/.github/workflows/console.yml sets 2 500 on
// macos-15-intel only, ticket 418); the test never sniffs the runner. Unset or empty means the default.

export const START_BUDGET_MS = 1500

/** The start budget for this run: the override when it is set, else START_BUDGET_MS. */
export const startBudgetOf = (env: Record<string, string | undefined>): number => {
  const raw = env.SHEM_CONSOLE_START_BUDGET_MS
  if (raw === undefined || raw === "") return START_BUDGET_MS
  const ms = Number(raw)
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`SHEM_CONSOLE_START_BUDGET_MS is not a positive whole number of ms: ${raw}`)
  return ms
}
