---
id: 169
title: "run-file's hang deadline is reset by any output, so a hung file that keeps logging is never caught"
state: open
kind: bug
area: [tests]
assignee: unassigned
created: 2026-12-26
updated: 2026-12-26
decisions: []
resolution: null
closed_by: null
---

## Problem

`shem/test/run-file.mjs` judges a file hung when it prints nothing
for longer than its deadline (the manifest's `deadline`, 204 s by
default, stretched by load). Stdout and stderr go to one file, and
`read()` resets the clock (`heard = now`) whenever anything new is in
it. So a file that has stopped making progress but keeps printing,
such as a Cluster runner logging a stalled store write every 15 s or
a "could not be renewed" line at each renewal, is never judged hung.
Its suite waits for it with no end.

Seen at ticket 118's last-stage landing verdict (2026-12-26): Cluster's
`ticket31` stopped settling at about 15:34. It printed runner errors on
stderr the whole time and was still running 37 minutes later, when it
was killed by hand. The file's own gate (`within(body, K_ALL)`, at
most about 12.5 minutes) did not end it either. That is a separate
question: ticket 170.

## Expected

A file is caught as hung when it stops making progress, whatever it
prints. Output that only repeats (errors, retries, renewals) is not
progress.

## Plan

To be decided. Possible ways:

- count only TAP lines (those starting `ok`, `not ok` or `#`, which
  a file prints as it goes) as progress, and give every file a
  deadline from the last of them;
- or give every file a wall-clock ceiling from its manifest's measured
  `wall` (several times it, stretched by load as now), on top of the
  silence deadline.

Either way, keep the hang report (SIGUSR2, the last lines) and the
kill of the file's process group.

## Done when

- A test of run-file: a file that logs a line to stderr every second
  and never prints TAP is reported `hung` within its deadline, and its
  group is killed. A file that prints TAP steadily is not.
- The rule is stated in run-file.mjs's header and in the guide's
  section on running the tests, where hangs are described.
