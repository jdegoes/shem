---
id: 143
title: "Checks that fail under load: ADV79-1's short sleep, flue F4's silent exit, T71-CF1's listing, output-gate CU"
state: open
kind: bug
area: [core, provider-memory, provider-cloudflare, provider-cluster, provider-golem, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-27
decisions: [810]
resolution: null
closed_by: null
---

## Problem

Seen once in code/shem's `npm test` on branch `t125-134-33` (ticket
134's change only, which touches `Http.ts` and nothing ADV79-1 runs),
with the machine loaded:

`not ok - ADV79-1 memory: a sleep started after a long burst of short
deliveries lasts its length`, with "the 200 ms sleep lasted 157 ms,
after a 410 ms burst: it counted from the burst's start".

The test (test/adversarial79.ts) times the sleep from when its caller
hears the element `go` emits as it starts the sleep, to the call's end.

## Hypotheses (unverified)

1. The burst clock (internal/local.ts `run`, `burstNow`; `now` in the
   transport) is read again only after a delivery ends, once more than
   `SLOW_DELIVERY` (5 ms) has passed. A sleep set within a delivery that
   itself stalled (a GC pause, a loaded core) counts from before the
   stall, so it can end short by that delivery's length. That would be a
   product defect: on Cluster, Cloudflare and Golem a sleep counts from
   the input being processed.
2. The caller hears the element after the drain ends (`notify`), so a
   slow drain or event-loop delay after the sleep is set shortens what
   the test measures without the sleep being short. That would be the
   test's flaw: it should time the sleep from the provider's own start.

## Expected

Find which, from the timer's `at` against `Date.now()` when `begin`
sets it (a probe, not a widened bound). Fix the clock if (1); time the
sleep from its start if (2). Decision 261 and adversarial passes 78
and 79 own the burst clock.

**ADV79-1 moved to ticket 281, fixed (decision 836).** Hypothesis 2
holds: the check timed the sleep from when its caller heard the
element, which comes after the drain ends and the caller's fiber is
scheduled. Hypothesis 1 does not hold as a memory defect: the burst
clock is at most `SLOW_DELIVERY` behind when a turn reads it. ADV79-1
now times the sleep from the store's write of the worker's last turn.
The rest of this ticket stays open.

## Also: flue F4 exits silently under load

Seen once in the next `npm test` on the same branch (log kept in
`~/.shem-test-failures/test-2026-12-25T04-07-52-551Z-oLeqf6/flue.log`):
`flue: 4 passed, the manifest says 12`, the process ending 1.2 s in,
after F3, with no error. Alone it passes all 12.

F4 (test/flue.ts:128) forks `Stream.take(ShemProvider.events, 2)`,
sleeps 10 ms "to let the subscription start", then makes four calls.
Hypothesis (unverified): under load the subscription starts after the
calls, `take(2)` never completes, and with nothing else on the event
loop Node exits 0 with the join still pending. The fix is to wait for
the subscription itself (or subscribe in scope before calling), not a
longer sleep; and a pending test should fail by name, not exit 0.

## Also: T71-CF1 lists no timer under load

Seen in shem-cloudflare's `npm test` on the same branch, with ticket
33's change in core (which Cloudflare does not run) and the load
average at 18 (log `~/.tmp/agent-a823-logs/cf-test3.log`, line 8092);
it also failed in a run during ticket 125 that was invalid for other
reasons. `listed.calls` held no timed call where three were expected.

T71-CF1 (code/shem-cloudflare/test/ticket71-timers.mjs:124) sets three
timers due 2500 ms ahead, then makes three more requests and the
listing. Hypothesis (unverified): under load those steps take longer
than 2500 ms, the timers fire first, and the listing is rightly empty.
The fix is to set the time from a bound the steps cannot reach, or to
check from the Worker's timestamps that the listing came before the
time, not a longer lead alone.

Seen again on 2026-12-26 in ticket 165's landing verdict
(shem-cloudflare's `npm test` on `t165-nosentry`, load about 9; log
`/Users/john/.shem-test-failures/test-2026-12-26T16-15-43-723Z-XDLgzu/ticket71-timers.mjs.log`):
the same empty `listed.calls`.

**Fixed (decision 810).** The leads are set from the steps'
bounds by construction, on every provider's ticket 71 checks
(Cloudflare, Cluster, core's memory and serve, Golem). The listing and
cancel steps use timers an hour ahead. Timers that are cancelled and
then waited past are due two step bounds ahead, with their triggers
sent together and then their cancels, and the check asserts that the
cancels ended first. Firings wait with a derived deadline. Cloudflare's
firing steps moved from CF1, CF3 and CF4 into a new T71-CF6. The rest
of this ticket stays open.

The reworked checks still catch a cancel that does not cancel. Ticket 71
has one mutant, Golem's `timed-run-unchecked`
(`scripts/receipt-retention-mutants.mjs`, judged by
`golem-timers-fn`), which the landing verdict runs against the new
`timers.mjs`. The other providers have none, so each was broken by hand
in two ways, then put back, with these results (logs in
`/Users/john/.tmp/agent-a823-logs/t143/`):

- A cancel that answers `{"cancelled":true}` every time and drops
  nothing (`breaks.sh`). Memory fails TIMERS11 ("a cancelled timer
  leaves the listing"). Cloudflare fails all six T71-CF checks: CF1 with
  "cancelled before", and CF6 with "cancelled where it was made".
  Cluster fails T71-CL1 on its second cancel.
- A cancel that answers as one should (true, then false) but leaves the
  timer to fire (`breaks2.sh`), so only the steps that wait past the
  time can catch it.
  - Memory: the store is never told, and TIMERS3 fails with "the
    actor's call never ran", after `shem serve`'s restart.
  - Cloudflare: the actor object deletes nothing. T71-CF6 fails with
    "each left alone ran once; none of the cancelled", and so does
    T71-CF5.
  - Cluster: the entity marks nothing, and T71-CL1 fails with "a
    cancelled timer is not listed".

Unverified, for this ticket: the same fixed-lead shape is in checks
outside ticket 71, left as they are:

- Golem's `scripts/timers-pending.mjs` cancels a timer 15 s ahead
  (`timers-pending-cancelled`).
- Golem's `scripts/http-trigger-at.mjs` keeps calls 12 s ahead and
  gives runs a fixed 25 s.

## Also: output-gate CU ends past its fixed 10 s

shem-cluster's test/output-gate.ts, CU ("memory, SQLite and Cluster
alike: a turn the store keeps refusing …"), failed with "did not end
within 10000 millis" in 2 of 13 runs with ticket 33's change and 0 of
13 on base (1ca44637), alone and at load 6 to 14. Logs in
`~/.tmp/agent-a823-logs/`: `og-base.log` and `og-change.log` (the
suite alone, three runs each), `cu10-base.log` and `cu10-change.log`
(the check's child, ten runs each), and the suite's failure in
`cluster-test2.log`.

A timing probe of each step (a copy of the built test, removed after)
measured the body the same with and without the change: memory done at
1.42 s, SQLite at 2.84 to 3.06 s, Cluster at 7.03 to 7.26 s. That is
7.2 s of a fixed 10 s bound (`LIMIT_MS`, "a few hundred milliseconds
needed, ten seconds given"). The bound assumes a quiet machine: four
waits of up to `4 × WAIT + 2000` ms (`WAIT`, the `RefusedTurnWait`, is
300 ms) and Cluster's redelivery of the later message dominate it. It
should be derived from those waits, not fixed; a pass does not clear it.

## Also: RB-CF1 reconnects before its refusals end under load

shem-cloudflare's `test/reconnect-bounds.mjs`, in a full `npm test` on
ticket 126's merged branch beside core's `npm test` (2026-12-25), failed
RB-CF1: "it reconnected after 4164 ms, not past the minute": its caller
heard the call's end about 4 s in, though every reconnect was to be
refused for 75 s (`/Users/john/.tmp/t126-logs/m-cf-test-2.log`, kept in
`/Users/john/.shem-test-failures/test-2026-12-25T05-36-15-656Z-xt54Li`).
The file then passed alone on `origin/main` (0fb02c8b) and on the
branch, run at once (`base2-rb-1.log`, `m-rb-1.log`). The check drives a
function call, which ticket 126 does not dedupe. Unverified: whether the
eviction posted 300 ms in landed after the call had already ended (an
800 ms call, its object slow to start under load), so no reconnect was
needed; that would make the check's precondition a race.
