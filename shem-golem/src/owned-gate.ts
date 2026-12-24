/**
 * The ordering between an owner's calls to a helper agent and its release of that helper (Invariant Q's closing
 * gates, decision 503): an owner (an actor, a worker, a router) counts its calls to each helper that are under way, from
 * any of its fibers, and sends its release only once none is. Every call it made is then already in the helper's queue
 * (an awaited call has returned; a trigger returns once Golem has queued it), and Golem runs one agent's invocations
 * in the order it queued them, so the helper sees the release after every call of that owner's: its closing gate
 * (the release with the worker's `close`, or the reader's `close` with the writer's `letGo`) never fires while an owned
 * call is still to come, and no owned call reaches a helper once it has closed.
 *
 * The count is kept in the owner's memory, not in its persisted state: a call under way lives in a fiber, and an
 * instance rebuilt from a snapshot has no fiber of the old one, so a persisted count left above 0 would hold the
 * release for good (a leaked helper), where the memory one is 0, as no call is under way. A replay remakes the same
 * calls and ends them, so it counts the same.
 *
 * Pure, no imports: src/shem-golem.ts keeps one `InFlight` per owner, and scripts/owned-gate-check.mjs checks the gate
 * by a model of the owner's fibers and the helper's queue, its mutant `release-in-flight` dropping the condition.
 */
export type InFlight = ReadonlyMap<string, number>
/** An owned call to `agent` begun. */
export const begun = (m: InFlight, agent: string): InFlight => new Map([...m, [agent, (m.get(agent) ?? 0) + 1]])
/** An owned call to `agent` ended (returned, failed or was interrupted: its result is recorded either way). */
export const ended = (m: InFlight, agent: string): InFlight => {
  const n = (m.get(agent) ?? 0) - 1
  const out = new Map(m)
  if (n > 0) out.set(agent, n)
  else out.delete(agent)
  return out
}
/** Whether the owner may release `agent` now: none of its calls to it under way. */
export const mayRelease = (m: InFlight, agent: string): boolean => (m.get(agent) ?? 0) === 0
