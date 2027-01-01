---
id: 503
title: "Cluster: GD8 gives no verdict under densify-never before judging its densifying, and runBatch reads a no-verdict as a miss"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-459
---

## Problem

In CB1's Cluster suite (ticket 457, load 15 to 21), step 20,
`test/gates-derive-mutants.mjs`, failed:

```text
not ok - cluster gates-derive mutant densify-never: not caught by "never
went below its 1000 ms (", GD8 failed otherwise: ... no verdict: by the
deadline, 10021 ms, the probe had 9 effective samples of the 798 a
verdict needs at ρ 0.95, and its floors, its own cost over its share
(10%: median 30 ms, lowest 30 ms, highest 30 ms), let it take at most
263 (... its slots down to 1000 ms)
```

Kept in `/Users/john/.tmp/agent-459/gd8-nv/cluster-gates-derive-mutants-76492/`
(`densify-never.out`) and
`/Users/john/.tmp/agent-459/cb1-land/cluster-test.log` (line 144).

Two faults:

1. **GD8 judges in the wrong order.** Under the mutant the probe's
   floors were 30 ms, so it was free to densify, and its slots stayed
   at 1000 ms. That is `densify-never`, shown in its own words whatever
   the verdict. But GD8 throws its no-verdict (decision 1079) before it
   judges densifying. Its deadline (n0 × 1 s, about 10 s) was planned
   from the ρ read at the first look. ρ then rose to 0.95, needing 798
   samples, and the floors allowed 263 by the deadline. A probe that
   never densifies gives only about one sample a second, so a no-verdict
   is what the mutant itself produces whenever ρ rises.
2. **runBatch reads a no-verdict as a miss.** `test/mutant-run.mjs`
   (around line 429) has no branch for a check whose failure is a
   measured no-verdict. It reports "not caught ..., failed otherwise",
   which reads as a miss. The batch exits 1 either way, so nothing
   passed (decision 1170), but the words are wrong.

How often: since GD8's landing (871eed4f8, 03:48), the batch ran in 8
distinct suite or batch runs (04:01 to 08:32). It caught
`densify-never` in its words 7 times and gave this no-verdict once.
Not routine, but a suite step that can skip judging its mutant.

## Expected

- GD8 fails `densify-never` in its own words whenever its floors let
  it go below its slots and its slots never did, before any no-verdict.
  It gives a no-verdict only when the floors themselves kept it at its
  slots, or when the samples fell short with densifying shown.
- runBatch reports a target whose failure is a gates no-verdict
  ("no verdict:") as NO VERDICT, never as caught or missed, with a
  self-test in a batch.

## Plan

- GD8: judge densifying (floors below the slots, slots never below)
  before the no-verdict.
- runBatch: a `no verdict` branch, and a self-test mutant whose
  outcome is a no-verdict.
- Fail-first for each: the kept output's conditions (a planted rise in
  ρ after the first look) for GD8, and a target made to print a
  no-verdict for runBatch.

## Done when

- Both fixes landed, each with its fail-first and a mutant or
  self-test caught.

## Log

- 2027-01-01: filed by agent-459 from CB1's Cluster suite (ticket
  457), at the coordinator's request.
- 2027-01-01: both fixed.
  - GD8 (`test/gates-derive.ts`) judges densifying before the
    shortfall: a probe whose floors let it go below its slots and whose
    slots never did fails "never went below its 1000 ms (", whatever
    the samples. The floors' own no-verdict (they never fell below the
    slots) still comes first, and the shortfall's no-verdict after.
    Fail-first (`/Users/john/.tmp/agent-459/t503/ff.log`): GD8 under
    `densify-never` with its deadline cut to 3 s, so the samples fall
    short as in CB1's suite. The old order gave the shortfall's
    no-verdict 3 of 3, the new one the mutant's words 3 of 3. The
    unmutated probe under the same cut (`ff-control.log`) densified
    and gave the shortfall's no-verdict 3 of 3, as it should.
  - runBatch (`code/shem/test/mutant-run.mjs`) says a mutant whose
    check fails with a measured no-verdict ("no verdict:" or "no
    verdict,"), not in its expected words, `NO VERDICT, <check> gave
    none`, neither caught nor missed, and fails the batch. Self-test in
    `test/mutant-check.mjs`: a toy check that prints a no-verdict is
    said so, and the mutant `no-verdict-unsaid` (the branch gone),
    which says it "not caught", is caught.
  - Rows: core's mutant-check and group-run-check, gates-derive
    through the runner and its batch (all eight mutants exact), both
    static gates, the gen-try gate in core and Cluster.
