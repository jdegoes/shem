---
id: 625
title: "Golem: receipt-retention-mutants' --judge counts a mutant caught when its control failed"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-a19f
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Golem's live mutants (`code/shem-golem/scripts/receipt-retention-mutants.mjs`)
are judged by two separate commands. `--judge-control <mutant> <log>`
judges the unmutated run, and `--judge <mutant> <log>` judges the
mutant's run. `--judge` never reads a control. So when the control
fails, `--judge` still prints `ok - <mutant> caught` and exits 0, and
a batch that does not check `--judge-control`'s exit passes a mutant
that no check judged.

That happened in ticket 604's live batch (2027-01-02, at f8f621dd5,
log `agent-a19-logs/r604live/m-progress-unrenewed.log`):

```text
not ok - control for progress-unrenewed: HARNESS ERROR,
  LS-8 failed unmutated: ...
ok - progress-unrenewed caught by LS-8: "fenced while its router
  was at work" (recorded, not exact: no set was on record)
```

(Each line is wrapped here; the log has it on one.)

LS-8 failed unmutated with the same words the mutant is expected to
give, so the "caught" verdict says nothing.

The shared runner, `runBatch` in `code/shem/test/mutant-run.mjs`,
already makes a failing control a harness error for every mutant it
judges. This live batch judges outside it, and leaves the rule to each
caller's script.

## Expected

A mutant is judged only against a control that passed. `--judge`
takes the control's log and judges it first. If the control failed,
crashed, or has no line for the check, the mutant has no verdict
(exit 2, "HARNESS ERROR"), whatever its own run says.

## Plan

- `--judge <mutant> <log> --control <control-log>`: the control is
  required, and judged by `--judge-control`'s rule before the mutant.
  Without `--control`, the command refuses (usage, exit 2).
- Fail-first: 604's two logs above. Before the fix, `--judge` exits 0
  with "caught". After it, the judgement exits 2 with no verdict.
- A setup check with a passing and a failing control, each with a
  log that carries the mutant's words. It passes with the fix, and
  fails on a mutant that drops the control read.
- Update the callers and docs that name `--judge`.

## Done when

- No mutant is judged caught over a failing control, checked offline
  with the fail-first recorded.

## Log

- 2027-01-02: filed by agent-a19f from ticket 604's live batch, on the
  coordinator's word; taken ahead of 619.
