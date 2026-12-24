/**
 * A router's poll of its call's inbox while the call is in flight (decisions 613, 614, 615, 709): never a failure but
 * an answer, so no poll reaches the router's 500.
 * - Bounded: one not answered within `bound` ms is abandoned, the router's own fiber timed out (it sends nothing more
 *   into the inbox: racing an awaited call against a timeout traps no agent on 1.6.4, G19's `run-timeout.sh`),
 *   `unconfirmed` "did not answer".
 * - A poll that fails is asked once more, within the same bound, never again: an answer that its slot's incarnation is
 *   gone (its pool inbox deleted under the call and made again, named then in ShemLog `inbox-stale`) stands for it.
 * - A re-ask refused too (decision 709) has the inbox's metadata read once, within the same bound: no agent there means
 *   its inbox was deleted, and the call ends naming the deletion (`staleReason` "incarnation"). Else, or if the read
 *   fails, `unconfirmed` with the first poll's own failure. The naming is best effort: Golem exposes no deleting
 *   state (its agent metadata reads as there until the deletion has finished, G72), so a poll that meets the inbox
 *   mid-deletion, both times, ends naming the failure instead. The law (`Unconfirmed`, `ran: true`) holds either way.
 *   The metadata read is never made for a poll that answered, nor for a re-ask that answered.
 * - `slot`: false for a record's look (a receipt's), which has no slot, so no second ask.
 * scripts/poll-within-check.mjs checks each branch with fake polls and reads, offline, with its mutants.
 */
import { Cause, Effect, Exit } from "effect"

export type StalePoll = { readonly stale?: boolean; readonly staleReason?: "incarnation" | "generation" }
/** A poll's answer, or why the router stopped waiting for one (`unconfirmed`, its call's end's detail). */
export type PollAnswer = StalePoll & { readonly unconfirmed?: string }
const UNANSWERED = Symbol("unanswered")

export const pollWithin = <R>(o: {
  /** The poll, as asked each time. */
  readonly poll: Effect.Effect<unknown, unknown, R>
  /** The first ask, if not `poll` (a test's injected failure). */
  readonly first?: Effect.Effect<unknown, unknown, R>
  /** Whether the inbox's agent is there, by its metadata. */
  readonly there: Effect.Effect<boolean, unknown, R>
  /** The inbox, as its end names it. */
  readonly who: string
  /** Whether the call holds a slot of a pool inbox (a second ask, and the metadata read, are only then). */
  readonly slot: boolean
  readonly bound: number
  /** Told how long an answered poll took. */
  readonly took?: (ms: number) => Effect.Effect<void, never, R>
}): Effect.Effect<PollAnswer, never, R> => Effect.gen(function* () {
  const asked = Date.now(), by = asked + o.bound
  const within = <A>(e: Effect.Effect<A, unknown, R>) => Effect.timeoutOrElse(e, { duration: Math.max(0, by - Date.now()), orElse: () => Effect.succeed(UNANSWERED) })
  const first = yield* Effect.exit(within(o.first ?? o.poll))
  if (Exit.isSuccess(first)) {
    if (first.value === UNANSWERED) return { unconfirmed: `its inbox, Shem's ${o.who}, did not answer a poll within ${o.bound} ms` }
    if (o.took !== undefined) yield* o.took(Date.now() - asked)
    return first.value as PollAnswer
  }
  if (Cause.hasInterruptsOnly(first.cause)) return yield* Effect.failCause(first.cause as Cause.Cause<never>)
  const failed = Cause.pretty(first.cause).split("\n")[0]!.slice(0, 300)
  const unconfirmed = { unconfirmed: `a poll of its inbox, Shem's ${o.who}, failed: ${failed}` }
  if (!o.slot) return unconfirmed
  const again = yield* Effect.exit(within(o.poll))
  if (Exit.isSuccess(again)) {
    if (again.value !== UNANSWERED && (again.value as StalePoll).stale === true && (again.value as StalePoll).staleReason === "incarnation") return again.value as PollAnswer
    return unconfirmed
  }
  if (Cause.hasInterruptsOnly(again.cause)) return yield* Effect.failCause(again.cause as Cause.Cause<never>)
  // (refused twice: one metadata read; absent, its inbox was deleted)
  const there = yield* Effect.exit(within(o.there))
  if (Exit.isFailure(there) && Cause.hasInterruptsOnly(there.cause)) return yield* Effect.failCause(there.cause as Cause.Cause<never>)
  if (Exit.isSuccess(there) && there.value === false) return { stale: true, staleReason: "incarnation" }
  return unconfirmed
}) as Effect.Effect<PollAnswer, never, R>
