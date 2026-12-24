/**
 * Turn-scoped caches (ticket 32, fix 1 (ii)): a cache an agent reads before a host call is emptied at the start of each
 * of its invocations (`begin`, which the provider's `steady` wrapper calls before every handler, `init` included). Its
 * first use in an invocation then always makes the host call, so the host calls an invocation makes do not depend on
 * what an earlier invocation left in memory: the same in the original run and in a replay from a snapshot, whose
 * instance starts with nothing in memory. Golem runs one invocation of an agent at a time, and each instance is one
 * agent, so a registry at module level is the agent's own.
 *
 * Each miss (a use that found nothing and so made its host call) is counted by cache (`missed`), for the traced line
 * that says what turn-scoping costs (`misses`).
 *
 * Pure, no imports: scripts/turn-cache-check.mjs models agents on it, and its mutants.
 */
/** Anything a turn empties. */
export interface Clearable { clear(): void }
/** The caches registered, and this turn's misses by cache. */
export interface Turn { readonly caches: Array<{ readonly name: string; readonly cache: Clearable }>; readonly misses: Map<string, number> }
export const makeTurn = (): Turn => ({ caches: [], misses: new Map() })
/** `cache`, registered with `turn` under `name`: emptied at the start of every invocation. */
export const turnScoped = <C extends Clearable>(turn: Turn, name: string, cache: C): C => {
  turn.caches.push({ name, cache })
  return cache
}
/** An invocation begins: every registered cache emptied, and the miss counts with them. */
export const beginTurn = (turn: Turn): void => {
  for (const c of turn.caches) c.cache.clear()
  turn.misses.clear()
}
/** A use of the cache `name` that found nothing, so made its host call. */
export const missed = (turn: Turn, name: string): void => {
  turn.misses.set(name, (turn.misses.get(name) ?? 0) + 1)
}
/** This turn's misses: how many, and by cache (`made 2, checked 1`), "" for none. */
export const misses = (turn: Turn): { readonly n: number; readonly which: string } => {
  let n = 0
  const which: Array<string> = []
  for (const [name, k] of turn.misses) { n += k; which.push(`${name} ${k}`) }
  return { n, which: which.join(", ") }
}
