/**
 * One stream's elements put back in order at its receiver (decision 462): its producer numbers each element toward its
 * caller from 0 (a function call's, in its run), and its end carries how many came before it. Elements may arrive in
 * any order and more than once; the receiver hears each index once, in index order, and the end as the item after the
 * last: an element that arrives ahead of a gap waits, with what arrived ahead of it, until the gap is filled.
 */

/** What a receiver has of one stream: every index below `next` heard, and those arrived ahead of it, with their values
 *  (sorted by index), waiting for the gap below them. */
export interface InOrder<V = unknown> { readonly next: number; readonly ahead?: ReadonlyArray<readonly [number, V]> }

/** Element `i` (its value `v`) arrived: what is now heard, in order (none, if it waits behind a gap), and what is kept;
 *  undefined if it is one already heard or waiting (a re-send). */
export const arrive = <V>(s: InOrder<V> | undefined, i: number, v: V): { readonly state: InOrder<V>; readonly ready: ReadonlyArray<V> } | undefined => {
  let next = s?.next ?? 0
  const ahead = new Map(s?.ahead ?? [])
  if (i < next || ahead.has(i)) return undefined
  if (i > next) {
    ahead.set(i, v)
    return { state: { next, ahead: [...ahead].sort((a, b) => a[0] - b[0]) }, ready: [] }
  }
  const ready: Array<V> = [v]
  next++
  for (let w = ahead.get(next); ahead.has(next); w = ahead.get(next)) { ready.push(w as V); ahead.delete(next); next++ }
  return { state: ahead.size > 0 ? { next, ahead: [...ahead].sort((a, b) => a[0] - b[0]) } : { next }, ready }
}

/** Whether every element an end counts (`count`) has been heard: the end is then the next item. */
export const heardAll = (s: InOrder<unknown> | undefined, count: number): boolean => (s?.next ?? 0) >= count
