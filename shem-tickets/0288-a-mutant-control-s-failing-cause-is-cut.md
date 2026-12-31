---
id: 288
title: "A mutant batch's control failure is printed cut at 400 characters, its line lost"
state: closed
kind: test
area: [harness, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-28
updated: 2026-12-28
decisions: [1040]
resolution: fixed
closed_by: null
---

## Problem

At ticket 173's fourth landing (2026-12-28, 05:02), Cloudflare's
`check-seed-mutants.mjs` control failed. CLI-CF10 failed unmutated on
`shem try stopper null calls --count 1 --timeout 500ms --json
--provider memory`, with "its output does not match shem output-schema:
| try: a stderr line matches no". The line that failed is not on record:

- `code/shem/test/mutant-run.mjs` printed a control's cause cut at 400
  characters (`c.cause.slice(0, 400)`), and the cut fell just before
  the line;
- the control's `.out` was in the batch's log folder, under the run's
  TMPDIR, which the runner removed. The batch left 4 files there
  (`t/check-seed-mutants-16253`, its `control-CF10.loaded`,
  `control-CF10.out` and `verdicts.txt`), which the runner flagged as a
  leak: ticket 290.

The only record kept is
`~/.shem-test-failures/test-2026-12-28T09-57-53-031Z-8lnvF3/`. The
failure itself is ticket 289.

## Expected

A control's failure is the one record of a harness error. It is printed
whole, so the kept test log holds it even when the batch's own logs go.

## Plan

Print a control's cause in full (it is already one line).

## Done when

- `mutant-run.mjs` prints a failed control's cause uncut.

## Log

- 2026-12-28: fixed (decision 1040), landed in ticket 173's next landing,
  ahead of 173's commit (the coordinator's ruling).
