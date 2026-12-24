/**
 * The pace of a writer's watch (Invariant Q; the coordinator's ruling, 2026-12-17, after ticket 32's full run on
 * 86703d00, where a call that never ended had its actor look at its live router every 0.6 s for good, 85k oplog
 * entries). A reader that ends normally tells its writer (`~closed`, sent by the reader with its `close`), so the watch
 * is only the fallback for a reader that ends without a word (an ephemeral router Golem interrupts and never resumes).
 * The watch backs off: its first look `first` after it begins, then each gap twice the last, up to `WATCH_CAP`. A
 * call watched for N ms is looked at O(log N + N / WATCH_CAP) times, not N / `first`. A new call watched starts the
 * gaps again (`first`). What is left, one look per `WATCH_CAP` for a call that never ends with a reader gone without a
 * word, is growth with time that Golem forces: it has no event when an agent ends (G51).
 *
 * Pure, no imports: src/shem-golem.ts's `armWatch` and `watchReaders`; scripts/watch-pace-check.mjs checks the count
 * bound (mutant `no-backoff`).
 */
// (8 s, the coordinator's ruling, 2026-12-17: Golem interrupts a router whose caller left, streamed or not, without
// running its finalizers (G53), so the watch's look is how every dropped call is cancelled, within the gap in force;
// 60 s was too far from the other providers' prompt cancel (decision 391), and 7.5 looks a minute for a call that
// never ends is the price Golem's missing event forces (G51). The same bound as `IN_RUN_CAP`: one watch pace.)
export const WATCH_CAP = 8_000
/** The gap after a look whose gap was `gap`, at most `cap` (`WATCH_CAP` by default). */
export const nextGap = (gap: number, cap: number = WATCH_CAP): number => Math.min(2 * gap, cap)
/**
 * The cap of a watch that sleeps in its agent's own run (a function's worker: its watch fiber, `releaseWhenRead`), not
 * from timers: `WATCH_CAP` (8 s), one bound for both watches, for how soon a dropped call is cancelled. Not for Golem's
 * `suspend.suspend_after` (10 s): a sleep beside a pending await ends on time, a longer one across its suspension (G52's
 * probe: three 12 s sleeps did). G52 is that Golem does not finish an invocation while a promise await it started is
 * pending; four workers left Suspended from 15:23:26 in run 44cf7103 (DG9) were that, and `awaitOwn` in
 * src/shem-golem.ts guards it. An actor's watch runs from its own timers (`~watch`), not a sleep.
 */
export const IN_RUN_CAP = WATCH_CAP
/** How many looks a call watched for `ms` gets, its first gap `first`. */
export const looksWithin = (ms: number, first: number): number => {
  let n = 0
  for (let t = first, gap = first; t <= ms; gap = nextGap(gap), t += gap) n++
  return n
}
/**
 * When a reader that leaves tells its writer (`~closed`): only once its call has lasted `tellAfter(first, pace)`, the
 * start of the watch's first gap longer than `pace`:
 *
 *   tellAfter = g_0 + g_1 + ... + g_(k-1), g_0 = first, g_(i+1) = nextGap(g_i), k the least i with g_i > pace
 *
 * (with `first` = `ROUTER_SWEEP` 500 and `pace` = `WATCH_PACE` 3000: 500 + 1000 + 2000 = 3500 ms). Before then the
 * watch's next look comes within `pace`, the pace a watch kept before it backed off, so the event, which costs an
 * invocation of the reader's sender (its oplog grows for good, G33) and a turn of the writer, would save less than
 * that; after it, the gap in force is longer, up to `WATCH_CAP`, and the event saves it. A change to `first`, `pace`
 * or `nextGap` moves it with them. A short call, nearly every call, costs its sender what it did without the event
 * (scripts/creator-checks.mjs's sender-invocations-per-call).
 */
export const tellAfter = (first: number, pace: number): number => {
  let t = 0
  for (let gap = first; gap <= pace; t += gap, gap = nextGap(gap)) {
    // (gaps that stop growing at or under `pace` never pass it: the watch stays quick, and no reader tells)
    if (nextGap(gap) <= gap) return Infinity
  }
  return t
}
/** The gap in force `elapsed` ms after the watch began: the longest a reader's end can wait for a look then. */
export const gapAt = (elapsed: number, first: number): number => {
  let gap = first
  for (let t = first; t <= elapsed; gap = nextGap(gap), t += gap) { /* the gaps so far */ }
  return gap
}
/**
 * Whether a watch is armed (decision 701): a timer with the watch's wire among the actor's timers, due or overdue, is
 * its armed look, so `armWatch` adds none beside it; one armed look per actor at a time. Not `watchAt` still ahead:
 * an armed look past its time whose wake-up has not come (later under load) is still armed, and a new call watched
 * then armed a second look that ran for good beside the first (head-latency-2's 34 looks, two 8 s chains). `now` and
 * `watchAt` play no part; they are taken so the check (scripts/watch-pace-check.mjs, mutant `watch-armed-overdue`, the
 * guard it replaced) can try the old rule on the same states.
 */
export const watchArmed = (s: { readonly timers?: ReadonlyArray<{ readonly wire: string }>; readonly watchAt?: number }, wire: string, _now: number): boolean =>
  (s.timers ?? []).some((t) => t.wire === wire)
