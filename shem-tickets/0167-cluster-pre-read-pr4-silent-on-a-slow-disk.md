---
id: 167
title: "Cluster: pre-read's PR4 is silent past its 3 s deadline when commits are slow, so the suite reports it hung"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-26
updated: 2027-01-01
decisions: [867, 1097]
resolution: fixed
closed_by: null
---

## Problem

Ticket 150 (closed, decision 765) moved pre-read's tables into memory.
It kept one file-backed case, PR4, and set pre-read's deadline to
3 s by the manifest's rule (`test/manifest.json`).

PR4 writes 21 states, each through a second connection to a WAL file
with synced commits, and prints nothing until it ends. Ticket 150
estimated it at some 60 syncs, about a second at 57 syncs a second.

The runner's silence deadline (`code/shem/test/run-file.mjs`, about
lines 224 to 241) is stretched only by CPU load, never by how slow
the disk's commits are. A suite on a contended disk therefore reports
PR4's silence as a hang.

Evidence, from 118's S3 landing verdict on 2026-12-26 at 02:36 to
02:38 EST: the log is
`/Users/john/.tmp/t126-logs/s3-message-shem-cluster-test.log`, kept in
`/Users/john/.shem-test-failures/test-2026-12-26T07-37-16-658Z-l4xZo6/pre-read.log`.

- PR1 to PR3 passed. Then the run says "HUNG: pre-read printed nothing
  for 7 s (deadline 3 s)", with no load stretch named, and the only
  open handle is the running loop (`Immediate x1`).
- In the same minutes, other files measured commits at a median of 214
  to 353 ms and 2.8 to 7 commits a second (gates-derive, ticket28,
  audit4-end-kill). At that rate PR4's syncs take about 9 to 21 s.

Inference, not measured: PR4 was still writing, not blocked. It is the
same shape as ticket 150, a deadline that assumes a fast disk, moved
from the whole file to its one file-backed case.

pre-read is one of the 21 files on the Cluster known-fail list
(`/Users/john/.tmp/t141-tools/cluster-known-fail.txt`), which are
otherwise owned by tickets 85, 105, 111, 113, 123 and 143. This is
the only one whose current cause no open ticket names, since ticket
105 records pre-read's part as ticket 150's.

## Expected

PR4 is judged on its answers, not on how fast the disk syncs. No
deadline is raised to hide it.

## Plan

Make the check's silence say a stall, not a slow disk. Two options:

- PR4 prints a line per state, or per few states. A silence then
  means one state's commits stalled, which the deadline can bound by
  a commit's cost.
- PR4 measures its own commits and says "inconclusive" with that
  measurement when they are outside the deadline's premise.

Keep its mutant `file-stale-state` caught in its own words.

## Done when

- PR4 passes, or names its measured commit cost, in a full Cluster
  `npm test` on a contended disk, with the commit rate recorded.
- pre-read leaves the known-fail list.

## Log

- 2026-12-28: listed on Cluster's known-fail list until this ticket is
  fixed, by their words only (decision 867): pre-read's hang. Any other
  failure of those files holds a verdict.
- 2027-01-01: the kept output of the agent's full runs (12-30 to 12-31,
  `t127/rows/l456` to `l488`) shows the same way each time: PR1 to PR3
  pass, then "HUNG: pre-read printed nothing for 6 s" (up to 9 s,
  deadline 3 s), its longest silence 9.8 to 12.0 s, in PR4. It is not
  blocked: with every statement on the provider's connection slowed
  20 ms from PR4 on (a test hook), main's PR4 passes after a silence of
  9.8 s, past the 3 s deadline, as in the suite.
- 2027-01-01: fixed (decision 1097), by the plan's first option. PR4
  says each step as it makes it: the file opened and migrated, the
  second connection opened, and for each of its 21 states its write,
  the plain read, Effect Cluster's read, its write again and the
  storage's read (`# PR4 state k of 21: ...`), each with its time, and
  at its end the median and longest step. Slowed 20 ms a statement, its
  longest silence is 768 ms (from 9.8 s). Alone, 107 steps, median 0 ms,
  longest 209 ms. The mutant `file-stale-state` is re-anchored on the
  new code and still caught in its own words, exactly PR4. The commit
  rate on a contended disk is now in every run's output (its steps'
  times); the full run on main records it. The known-fail list's
  pre-read entry (`/Users/john/.tmp/t141-tools/cluster-known-fail.txt`)
  is another agent's tool, left to its owner to drop.
