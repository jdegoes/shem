---
id: 143
title: "Checks that fail under load: ADV79-1's short sleep, flue F4's silent exit, T71-CF1's listing, output-gate CU"
state: closed
kind: bug
area: [core, provider-memory, provider-cloudflare, provider-cluster, provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-24
updated: 2026-12-28
decisions: [810, 869, 870, 871, 836]
resolution: fixed
closed_by: decision 871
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
It is on main as `dc3e2b5ae`. With it this ticket closes (see the
Log).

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

**Fixed (decision 870).** F4 subscribes first and waits on the
subscription's own signal, its first event: calls are made until it
has seen one, then the four counted calls, and F4 waits until one of
them is heard. No sleep. A run that runs out of work with a check
unfinished now fails by name (`beforeExit`): "the check after
\<the last passed\> never ended". The other core suites that can exit
0 unfinished are ticket 295.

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

The same fixed-lead shape in two Golem checks outside ticket 71
(`scripts/timers-pending.mjs`, `scripts/http-trigger-at.mjs`) is
ticket 294.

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

**Fixed (decision 871).** CU's bounds come from the code that runs
(`test/cu-bounds.ts`). Each retry's delay is read from core's
`retryBlocked` (memory, SQLite) and Effect Cluster's
`defaultRetryPolicy` (Cluster's entity restart). After the run, CU
checks from the recorded refusals, on the event loop's clock, that no
retry came before its delay. Steps with no wait in any source run
under one hang guard (4 min, Golem's `HANG_GUARD`), which judges only
silence and reports as `output-gate hang guard`. CU's child limit is
its derived waits plus the guard. Mutants:
`test/output-gate-mutants.mjs`. `retry-dropped` reaches no defined
end without a retry, so the guard's line, naming CU, is its expected
words, after 4 minutes.

## Also: RB-CF1

Moved to ticket 293 (its eviction may land after its call has ended).

## Log

- 2026-12-28 (agent-a823b6689371f217e, the coordinator's ruling):
  the rest of this ticket is split. It keeps flue F4 and output-gate
  CU, each its own commit. RB-CF1 is ticket 293 and Golem's fixed
  leads ticket 294, both unverified. ADV79-1 is settled by ticket 281,
  which found it the test's fault (hypothesis 2) and times the sleep
  from the store's write of the worker's last turn.
- 2026-12-28, flue F4 (decision 870), checked alone and by hand
  (logs in `/Users/john/.tmp/agent-a823-logs/t143/`): unbroken, 12 ok
  (`flue1.log`); with its subscription started 200 ms late, which the
  10 ms sleep did not cover, F4 still passes (`flue-late.log`); with F4
  waiting on an event that never comes, the run fails 1 with "the check
  after \"F3 a harness inside a function returns a typed result\"
  never ended", not exit 0 (`flue-break1.log`).
- 2026-12-28, output-gate CU (decision 871), checked alone (logs in
  `/Users/john/.tmp/agent-a823-logs/t143/`). Timed on
  `performance.now()`, a retry looked up to a loop turn early: a 300 ms
  gap was read as 299.x ms (`cu1.log`). Node starts a timer at the
  loop's cached time, so the refusals are read on that clock (a timer's
  `_idleStart`, Node's internal field, read on Node v26.0.0; a Node
  without it fails CU by name). Three runs outside the lock passed
  (`cu2-*.log`): a sequence, evidence only. A probe of the recorded gaps
  (`cu-gaps.txt`) tracks the derived delays on each provider: memory
  and SQLite 200, then 300 ms; Cluster 500, 750, 1125 and 1688 ms. The
  manifest's deadline for `output-gate` (a file's longest silence) is
  derived in `test/cu-bounds.ts`: the file prints each check when its
  child ends, so its longest silence is CU's child, killed at CU's limit
  (250.9 s) plus the parent's 2 s kill grace: 253 s, past the runner's
  204 s. The mutants' exact sets are recorded in the landing's own lock,
  then judged exactly on a rerun alone.
- 2026-12-28 (agent-a823b6689371f217e, the coordinator's ruling):
  ADV79-1 closes by reference to ticket 281, landed on main as
  `dc3e2b5ae` (decision 836). With flue F4 (decision 870) and
  output-gate CU (decision 871) fixed, T71-CF1 fixed by decision 810,
  and RB-CF1 and Golem's leads moved to tickets 293 and 294, nothing
  is left here: 143 is closed with this landing.
- 2026-12-28: the landing's run s143j held in its own lock. The
  control of `test/output-gate-mutants.mjs` saw no line from
  `output-gate hang guard`: the parent read a check's output until the
  child's `exit`, and the guard's line, printed last, could still be
  in the pipe. It now reads until `close`.
- 2026-12-28: that was not the cause. s143l, with the parent reading
  until `close`, held the same way. The guard's line was there: run
  alone, CU printed `ok - output-gate hang guard: CU was never silent
  for 4 min`. The shared runner (`code/shem/test/mutant-run.mjs`)
  named a check only by its first words followed by a space or
  nothing, and the guard's name is followed by a colon, so its line
  was never matched. The runner now also takes a colon, through one
  exported matcher (`namedLine`) with its own cases (a colon after a
  name matches; `CU` never matches `CU2`), checked at every batch's
  start and by `node test/mutant-run.mjs --self-check`. Reading until
  `close` stays, as ticket 303 makes it the rule.
- 2026-12-28: the new matcher judges no other batch differently. All
  30 manifests under code/ were read for their targets (105). Against
  8,034 distinct ok and not ok lines from 118 kept suite logs (core,
  Cluster, Cloudflare and Golem), 103 targets were seen, and each
  resolves to the same lines under both matchers. The two unseen are
  `TOY1`, group-run-check's toy (its line `ok - TOY1 the toy check
  passes`, a space), and the guard. In the targets' own sources only
  the guard prints its name followed by a colon. The 17 manifests with
  a `--check` mode each passed it.
- 2026-12-28: s143n held on the guard mutant itself, its control now
  passing: `retry-dropped` failed the guard as meant (`not ok -
  output-gate hang guard: CU (memory) heard no store operation for 4
  min, ...`), but its expected words began with the check's own name.
  The runner judges the words past the name, as every other batch's
  expectations are written, so they are now `CU (memory) heard no
  store operation for 4 min`.
- 2026-12-28: so that a mis-shaped expectation never reaches the lock
  again, `runBatch` checks each tap mutant's `expect` by its shape
  before it copies or runs anything: one that begins with its target
  check's name, or with a TAP mark ("ok - " or "not ok - ", which the
  judged part never holds), is a harness error naming the mutant.
  `--check` or `--check-expect` on a batch file that reaches
  `runBatch` runs only these checks. The self-check has 7 cases for
  it, among them the old guard expectation, refused. Run once offline
  over the 29 manifests (all but `group-run-check.mjs`, the runner's
  own toy test), `--check-expect` found no other mis-shaped
  expectation.
