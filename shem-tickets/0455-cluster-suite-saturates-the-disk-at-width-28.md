---
id: 455
title: "Cluster: the suite at width 28 saturates the store's disk, so its gated checks give no verdict"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-459
created: 2026-12-31
updated: 2027-01-01
decisions: [430, 1072]
resolution: fixed
closed_by: agent-459
---

## Problem

In ticket 443's runs of Cluster's `npm test` at width 28 on
2026-12-31 (full443-f1 and full443-f2, load 16 to 18), the gates'
storage probe measured the disk saturated in the files that carry one:

- ticket27-end: ρ 0.99, C 4.9 commits/s, E 31.8 s a commit;
- ticket30: ρ 1.00, C 6.2 commits/s, E 54 s a commit.

With E above the lease (15 s), a runner's lease cannot be kept. By
decision 430 those runs give no verdict, and no verdict never passes.
The same files pass at width 4 on the same build. The logs are
`/Users/john/.tmp/t127/rows/full443-f1-test.log` and
`/Users/john/.tmp/t127/rows/full443-f2-test.log`.

It is not known whether the suite's own files cause the saturation, or
other packages' suites running beside it on the same disk (unverified
either way: nothing recorded what else ran).

## Expected

The Cluster suite, run as main's full run runs it, leaves the disk
below saturation, so its gated checks give verdicts.

## Plan

- Measure once, with Cluster's suite alone on the machine: the probe's
  ρ, C and E at widths 4, 8, 16 and 28.
- If the suite alone saturates the disk, the runner's Cluster width is
  the bug. Set it to the widest width the disk sustains in that
  measurement, recorded with the measurement, not tuned until the suite
  passes.
- If it saturates only beside other suites, the full run must run it
  alone: say so where the full run is defined.

## Done when

- The measurement is recorded here, and the width or the full run's
  order follows from it, with a decision.

## Log

- 2026-12-31: filed at ticket 443's close (the coordinator's ruling:
  decision 430 stands, and the saturation is its own bug). Ranked right
  after ticket 456 (the agent).
- 2026-12-31: measured and fixed (agent-459), decision 1072. All runs
  were on 173dfb55f under Cluster's locks, core built and Cluster
  reinstalled first, with Golem's suite (g405c) beside every run.
  - The nine files that carry a storage probe, alone together: at
    widths 2 and 4 the worst E was 0.5 and 0.9 s a commit, and at width
    9 it was 1.7 s.
  - The whole suite was still saturated at width 14 (ticket27-end
    34.0 s, ticket30 24.9 s, 13 failures) and at width 8 (ticket30
    16.1 s, 7 failures).
  - So the probed files don't saturate each other. The rest of the
    suite beside them does, and narrowing the whole suite doesn't fix
    it.
  - The runner now holds files the manifest marks
    `"phase": "liveness"` until every other file has ended, then runs
    them under a budget of 4 cores.
  - `code/shem/test/phase-check.mjs` checks this: PH-1 to PH-4, with
    and without a shared budget, and the mutants `phase-dropped` and
    `cap-ignored`. Cluster's `test/liveness-phase-check.mjs` checks
    that the marked files are exactly the probed ones.
- 2027-01-01: confirmed by Cluster's `npm test` on the landing branch,
  at the runner's default width 28 (load 17 to 24, Golem's suite
  beside). Every probed file ran unsaturated, with the worst E 1.3 s
  (ticket30). gates-hang freezes its storage on purpose.
  - Commit rates were 23 to 49 commits/s, where at widths 8 to 28 they
    had been 5 to 15.
  - ticket27-end gave "no verdict, probe too sparse" at ρ 0.89
    (decision 1170). Rerun alone under the lock, it passed at ρ 0.57,
    E 59 ms.
  - Core's `npm test`, under core's lock, ran its steps clean. Its
    suite failed cli-timers once ("spawned processes outlive their
    test"), which passed when rerun alone. Core's manifest marks no
    file for the phase, so the runner runs as before there.
  - A first confirmation gave no verdict: the runner died with EBADF,
    a race in its hang-report wait that is ticket 105's, fixed in its
    own commit.
  - The unprobed failures (adversarial66 and 67, shard-move, ticket425,
    held-bound-http, lock-ops) are 457's. close-frozen-mutants'
    refusal-skips-then is 393's.
