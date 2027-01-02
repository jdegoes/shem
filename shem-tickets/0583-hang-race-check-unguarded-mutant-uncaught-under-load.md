---
id: 583
title: "hang-race-check's `unguarded` mutant went uncaught once under load"
state: closed
kind: bug
area: [shem, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823
---

## Problem

In core's `npm test`, step 13, `node test/hang-race-check.mjs
--mutants` failed once. The run was ticket 563's landing run, at
04f4dd7ef under core's suite lock, about 21:37 on 2027-01-01, with a
machine load average of about 17 to 24. The kept output, long lines
wrapped at `…`:

```text
ok - HR-1 a hung file that ends during its hang report's wait is …
  reported hung, the runner surviving, its output never read once closed
ok - HR-2 the hang report's wait ends with the file: no look after …
  it was finished
ok - mutant clear-dropped fails exactly HR-2
not ok - mutant unguarded fails exactly HR-1, HR-2: it failed none
# step 13/46: FAILED (exit 1) in 8.9 s: node …
  test/hang-race-check.mjs --mutants
```

The controls passed, and so did `clear-dropped`. `unguarded` should
fail both HR-1 and HR-2, because its wait runs on after finish and its
read reads a closed output. On that run it failed neither. So the race
the check means to force did not happen on the mutated runner: no look
came after finish. Ticket 563's change does not reach the runner or
this check. The same file passed when run alone, on that tree and on
main.

## Cause

The check relied on a race that load could lose. Its forced order held
the wait's looks until the toy was finished, but a look after finish
also needs the runner still running, and only the second file kept it
running, for a fixed 2 s. The runner stretches the hang deadline by
load (`silentMs` times the load over the cores), so under load the
toy was judged hung, and finished, after the second file had ended. The
runner then ended at once, before a mutated wait's next look: no look
after finish, no read of the closed output, and `unguarded` (and
`clear-dropped` too) failed none. The ticket's candidate below was
this.

## Fix

- The runner's hook (`SHEM_RUN_HOLD_WAIT_FOR_TESTING`) also says
  `finished <file>` when a file is finished.
- The second file ends only once that line for the toy is there, and
  then `WAIT_PERIOD + 1` ms later (101 ms, the wait's 100 ms period
  and one). A wait left running falls due before the runner's tick that
  can see the second file end, and Node runs due timers in the order
  they fall due, so the look comes first by order, whatever the load.
- The check refuses to judge mutants (exit 2) if the runner's wait no
  longer looks every `WAIT_PERIOD` ms.

Fail-first: the check as it was, with the deadline at 2500 ms (past
the second file's 2 s, as load stretches it), let both mutants through
("clear-dropped fails exactly HR-2: it failed none", "unguarded ...:
it failed none"). The fixed check catches both at 500 ms and at
2500 ms. Three rounds of 12 runs of `--mutants` side by side, at a
load of 45 to 48, failed none. `phase-check`, `keep-check` and
`compile-cache-gate`, which also run the runner, pass with their
mutants.

## Unverified (at filing)

- The check's header says the hook `SHEM_RUN_HOLD_WAIT_FOR_TESTING`
  forces the order. If so, a load-dependent outcome points to a
  timing path the hook does not hold. One candidate is the 2 s
  "other" file ending, or the 500 ms deadline not yet being passed,
  before the wait's look. This has not been read in the code.

## Evidence

- The whole step log:
  `/Users/john/.tmp/agent-a19-logs/evidence/583/core-test-563.log`,
  step 13.

## Log

- 2027-01-01: filed by agent-a19f, from 563's landing run, as the
  coordinator directed: a failure on main that no ticket tracked.
- 2027-01-01: fixed and closed (agent a823): the second file is
  latched on the runner's `finished toy` line, so a look after finish
  comes by timer order, not by load. See Cause and Fix.
