/**
 * What a pool claim does next (decision 666, ticket 32): `claimInbox` and `claimWorker` ask each claim agent of their
 * pool in a round, backing off between rounds, until the call's first-call bound (`until`). A call ends `Exhausted`
 * only once every claim agent has been heard answering every slot held (`heardAll`); a claim cut by the bound before
 * that is the claim agent not answering in time, and the call ends `NotStarted`, as it would without a pool.
 *
 * window8's slot-exhausted: 17 full rounds heard every slot held; the next round began with about 50 ms of the bound
 * left, so its second claim was cut and the call answered `NotStarted` at 40,096 ms, where every inbox had been heard
 * held for 36 s. So:
 *   - a round that claimed nothing (every slot heard held): `exhausted` if a wait of `gap` and a round as long as the
 *     last one (`lastRound`, measured) would not end before `until`, so no round starts that cannot fit; else `sleep`;
 *   - a claim cut by the bound (`cut`): `exhausted` once every agent was heard held, else `cut` (`NotStarted`).
 *
 * Pure, with no imports: `src/shem-golem.ts` asks it; `scripts/claim-step-check.mjs` checks it over every class.
 */
export type ClaimStep = "sleep" | "exhausted" | "cut"
export type ClaimState = {
  /** now, ms */
  readonly now: number
  /** the backoff before the next round, ms */
  readonly gap: number
  /** how long the last full round took, ms (0 before any) */
  readonly lastRound: number
  /** the call's first-call bound, ms since the epoch */
  readonly until: number
  /** whether a full round has heard every claim agent answer every slot held */
  readonly heardAll: boolean
  /** whether the round was cut by the bound (a claim of it unanswered), rather than finished with nothing claimed */
  readonly cut: boolean
}
export const claimStep = (s: ClaimState): ClaimStep =>
  s.cut ? (s.heardAll ? "exhausted" : "cut")
    : s.now + s.gap + s.lastRound >= s.until ? "exhausted" : "sleep"
