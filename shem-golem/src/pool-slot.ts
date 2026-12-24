/**
 * A pool inbox's slot rules (decision 591): which word reaches a slot's call, when the call frees its slot, and the
 * slot after a word. A call's address is (incarnation, slot, generation, handle). A word to another incarnation of the
 * pool inbox (one deleted by hand and made again, decision 592), or to a slot no longer at that generation and handle,
 * is refused, never delivered, and named once (ShemLog `inbox-stale`, decision 604). A slot is freed only by the later
 * of its reader's `close` and its writer's `letGo` (or `gone`), and freeing raises its generation in that invocation.
 *
 * Pure, no imports: src/shem-golem.ts's `viaSlot` and `closing` use it, and scripts/slot-model.mjs checks it by a
 * model of every interleaving of two calls through one slot, its mutants `gen-unchecked`, `release-no-bump`,
 * `free-on-first-word` and `stale-silent` each editing this file.
 */
export type SlotAt = { readonly inc: string; readonly gen: number; readonly handle: string }
export type Slot<C> = { readonly gen: number; readonly call?: C }
export type StaleReason = "incarnation" | "generation"
/** A word's fate: delivered to the slot's call (`held`: the slot, held by it), or refused (none); `named`, each
 *  refusal to name (one per refused word). */
export type Word<C> = { readonly held?: { readonly gen: number; readonly call: C }; readonly named: ReadonlyArray<StaleReason> }
/** A word addressed `at`, to a pool inbox of incarnation `inc` whose slot is `slot`. */
export const word = <C extends { readonly handle: string }>(inc: string, slot: Slot<C> | undefined, at: SlotAt): Word<C> => {
  const reason: StaleReason | undefined = at.inc !== inc ? "incarnation"
    : slot === undefined || slot.gen !== at.gen || slot.call === undefined || slot.call.handle !== at.handle ? "generation"
    : undefined
  return reason === undefined ? { held: { gen: slot!.gen, call: slot!.call! }, named: [] } : { named: [reason] }
}
/** What frees a call's slot: its writer's release and its reader's (its `close`, or its writer's word that it is gone);
 *  never a kept record. */
export type Holders = { readonly kept?: unknown; readonly writer?: string; readonly readerFreed?: boolean; readonly readerGone?: boolean }
/** Whether a call's slot is freed now: both its holders' last words in. */
export const mayFree = (c: Holders): boolean => !c.kept && c.writer === "released" && (c.readerFreed === true || c.readerGone === true)
/** The slot after a delivered word: freed, its generation risen; or held by the call as it is now. */
export const settled = <C>(slot: { readonly gen: number }, call: C, freed: boolean): Slot<C> => freed ? { gen: slot.gen + 1 } : { gen: slot.gen, call }
