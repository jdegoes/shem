/**
 * What a function call's input slot keeps of what it was sent (a slot of a pool inbox, decision 591, F2): only what its worker has not
 * read yet. The worker reads in order, each `read({ from })` asking for the elements from `from` on, so `from`
 * acknowledges every element before it: those are dropped, `base` counting them, as a call's inbox drops what its
 * reader has (its `base`). The kept elements are then at most what was sent and not yet read, however long the call
 * runs.
 *
 * Pure, no imports: scripts/input-trim-check.mjs checks the bound and the reads by a model of pushes and reads, its
 * mutant `keep-everything` dropping the trim.
 */
export type Kept = { readonly elements: ReadonlyArray<string>; readonly base?: number }
/** The elements from `from` on (absolute: the call's `from`th element first), and what is kept after it: every
 *  element before `from` dropped. A `from` behind `base` (never sent by a worker, which reads in order) gets what is
 *  kept, from `base`. */
export const readFrom = <S extends Kept>(s: S, from: number): { readonly kept: S; readonly elements: ReadonlyArray<string> } => {
  const base = s.base ?? 0
  const k = Math.min(Math.max(0, from - base), s.elements.length)
  const kept = k === 0 ? s : { ...s, elements: s.elements.slice(k), base: base + k }
  return { kept, elements: kept.elements }
}
