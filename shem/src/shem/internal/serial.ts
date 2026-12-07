/** Effects keyed by a name, run one at a time per name (an adapter's edits
 *  to one workspace: read, change, write must not interleave). */
import type { Effect } from "effect"
import * as Semaphore from "effect/Semaphore"

export const serialized = () => {
  const locks = new Map<string, Semaphore.Semaphore>()
  return <A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    let lock = locks.get(key)
    if (!lock) { lock = Semaphore.makeUnsafe(1); locks.set(key, lock) }
    return Semaphore.withPermit(lock, effect)
  }
}
