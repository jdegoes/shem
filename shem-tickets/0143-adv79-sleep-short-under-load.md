---
id: 143
title: "Two core checks fail under load: ADV79-1's short sleep, flue F4's silent exit"
state: open
kind: bug
area: [core, provider-memory]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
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
