/**
 * A Shem scope's suffix in the names of its component's environment variables (ticket 32): the scope in capitals,
 * each character outside [A-Z0-9_] made `_`, since a Golem manifest allows only such names ("Only uppercase
 * environment variable names are allowed"). Before, the trace variable took the scope as written
 * (`SHEM_GOLEM_TRACE_Other`), a name no golem.yaml could set, so a scoped component's trace could not be turned on.
 * The trace's and the creation times' variables both take it (src/cards.ts's traceVariable and testTimesVariable).
 *
 * Pure, with no imports: scripts/scope-suffix-check.mjs checks it.
 */
export const scopeSuffix = (scope: string): string => scope.toUpperCase().replace(/[^A-Z0-9_]/g, "_")
/** Whether a name is one a Golem manifest accepts as an environment variable's. */
export const manifestAccepts = (name: string): boolean => /^[A-Z0-9_]+$/.test(name)
/** The scopes of an application's components, refused by name if two give the same suffix (their variables would be
 *  one variable, and each component would read the other's setting): their suffixes, by scope. Throws otherwise. */
export const scopeSuffixes = (scopes: ReadonlyArray<string>): ReadonlyMap<string, string> => {
  const out = new Map<string, string>(), by = new Map<string, string>()
  for (const s of scopes) {
    if (s === "") continue
    const x = scopeSuffix(s), other = by.get(x)
    if (other !== undefined && other !== s) throw new Error(`the scopes ${JSON.stringify(other)} and ${JSON.stringify(s)} both name their variables _${x}: give one another scope`)
    by.set(x, s); out.set(s, x)
  }
  return out
}
