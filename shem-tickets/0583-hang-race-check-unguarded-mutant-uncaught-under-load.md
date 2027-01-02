---
id: 583
title: "hang-race-check's `unguarded` mutant went uncaught once under load"
state: open
kind: bug
area: [shem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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

## Unverified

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
