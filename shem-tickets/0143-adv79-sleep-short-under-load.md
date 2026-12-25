---
id: 143
title: "Checks that fail under load: ADV79-1's short sleep, flue F4's silent exit, T71-CF1's listing, output-gate CU"
state: open
kind: bug
area: [core, provider-memory, provider-cloudflare, provider-cluster, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-25
decisions: []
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
