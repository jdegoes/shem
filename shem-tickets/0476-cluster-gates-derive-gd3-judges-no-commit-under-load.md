---
id: 476
title: "Cluster: gates-derive's GD3 judges no commit under load, and fails its control unsaturated"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-459
created: 2026-12-31
updated: 2026-12-31
decisions: [1073]
resolution: fixed
closed_by: agent-459
---

## Problem

`test/gates-derive.ts`'s GD3 checks that the storage probe takes the
lock in the first of a holder's gaps that its asks cannot miss: another
process holds the file's write lock 100 ms and lets it go 10 ms, in a
loop. It failed unsaturated, on its control, twice on main on
2026-12-31: in ticket 464's rerun, and in ticket 455's measurement at
width 4 (the nine probed files together under Cluster's lock, ρ 0.85,
load 21 to 30, at 173dfb55f):

```text
not ok - GD3 on a file another process holds 100 ms in every 110,
  the probe takes the lock in the next gap: each commit takes it in
  the first gap long enough for its asks, as late as its timers fired
  Cause([Die(AssertionError [ERR_ASSERTION]: the control: 0 commits
  asked through a gap their asks could not miss (storage probe: 47
  commits, median 51 ms, worst 150 ms; ρ 0.85, h 68.9 ms, C 14.5
  commits/s, Q 0 ms, E 472 ms a commit; I 0 ms a hop over 0 loop
  reads; 1 of 49 samples not counted, their state not known))])
```

(The output's lines are wrapped here; each `not ok` and its cause is
one line in the log.)

The log is `/Users/john/.tmp/agent-459/t455/w4.log`, and the kept
failure is in
`~/.shem-test-failures/test-2027-01-01T02-12-02-583Z-jE0nD4`.

The check judges a commit only against a gap at least
`ASK_EVERY + lateBy + refused + ask` long, measured from when the
commit began asking. Inference, unverified: the holder's gaps are
10 ms, so once the probe's timers run about 8 ms late under load, no
gap qualifies and the check judges no commit, failing its control
(`judged >= 10`). If so, the check cannot judge the probe on a loaded
machine: a check bug, not the probe's. Not ruled out: the probe itself
waits or asks too seldom under load (a src bug).

## Expected

GD3 judges the probe on a machine loaded as the suite loads it, or says
it cannot judge (no verdict), never fails a probe it did not judge.

## Plan

- Find which it is, with a test that fails first: from GD3's own
  records (each flight's `lateBy`, `refused` and the gaps), show why no
  commit was judged.
- A check bug: judge against gaps the asks can meet as they ran (the
  holder's gap long enough for the measured lateness), so the control
  holds under load, with a mutant that breaks the probe caught.
- A src bug: fix the probe, with its fail-first test.

## Done when

- The cause is shown by a test that fails on main, and the fix makes it
  pass, with a mutant caught.

## Log

- 2026-12-31: filed from ticket 455's measurement (agent-459), at the
  coordinator's ruling. Ranked at the top of the queue.
- 2026-12-31: fixed (agent-459), decision 1073. The bug is in the check,
  not the probe. GD3 added one ask time, the run's longest refused ask,
  to every commit's bound. Under load a single descheduled ask therefore
  left no 10 to 15 ms gap long enough for any commit. In the failing
  run the commits took the lock at a median of 51 ms, the first or
  second gap. Shown live by the batch's old-bound mutant at load 30:
  one ask refused in 61.7 ms, the bound widened by 61.7 ms, and
  0 commits judged. The fixed GD3 passed at load 14 and at load 33,
  judging 40 and 47 commits. A second flaw: a commit was judged by
  when its winning ask returned, so a descheduled winning ask read as
  a miss.
  - `judgeGaps` in `test/gates.ts` bounds each commit by its own
    timers' lateness and its own longest refused ask. It judges by
    when the winning ask began, which the probe now reports.
  - GD10, on given flights, fails on the old judgement in GD3's words
    ("0 of 40 commits judged").
  - The mutants are caught with exact sets: `bound-widened` and
    `judged-by-return` by GD10, and `asks-apart` (asks 50 ms apart, as
    SQLite's busy handler sleeps) by GD3. Each runs on its check alone,
    through `SHEM_GATES_DERIVE_ONLY`, because under load GD3 also
    failed the old-bound mutant.
  - When its control fails, GD3 now prints the gaps', lateness's,
    refusals' and waits' distributions.
