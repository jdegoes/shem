---
id: 420
title: "Golem: throughput and spin-stop, bounded for an idle machine, failed under load from runs outside the suite lock"
state: closed
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-31
updated: 2027-01-01
decisions: [246, 1030, 1060]
resolution: fixed
closed_by: decision 1060
---

## Problem

Ticket 146's run f146p (main 500d28767) failed two Golem checks whose
bounds assume a machine running nothing else. During the run, the
console branches' builds and tests (tsc, esbuild, vitest and Chromium,
under `/private/tmp/claude-501/s/742072574082/scratchpad/console-*`)
ran outside the suite lock. The kept server logs and load samples are
in `/Users/john/.tmp/t127/f146p-evidence/`. The machine has 32 cores.

- `throughput` (its own part), from `scripts/throughput.mjs`:

  > not ok - throughput: large: 107031 characters a second, under 150000
  > (bounds for a server running nothing else)

  The load average during the part was 11 to 44. The check's own
  comment records 215,809 to 217,868 at load about 19 with four Golem
  servers, and 127,212 to 149,016 when it shared one server with nine
  other checks. f146m passed it. The check streams an actor's elements
  through the router, a path ticket 146 does not change.

- `spin-stop` (part shared), from test.sh's `check`, under
  `INVOKE_SECONDS`:

  > not ok - spin-stop: bounded: no answer in 102 s: golem agent invoke
  > -L ShemCall("1798695526-spin-stop") invoke spin
  > arg:{"cap":150000,"run":1798695526} stop

  The stop did land before the cap (`ok - spin-stop-lands`, decision
  246); its answer came after the 102 s. In the server log, the spin
  actor's invocations stop between 05:48:30 and 05:49:11. The load
  average was 108 to 119 from 05:47 to 05:49, with a peak of 150 at
  05:40. Unverified: no passing run's server log was kept to compare
  the spin's normal pace against.

Neither check involves a function call, so ticket 146's bound and
beats are not on their path. Both passed in f146m on the same 146 code.

## Expected

A check's verdict says something about the code. A rate floor, or a
bound on a call's answer that only holds on an idle machine, must
either run on a machine kept idle for it, or be judged against a
measure of the machine taken at the same time (the class of ticket
405).

## Plan

To be decided by the coordinator. Options:

- keep the suite lock's machine free of other heavy runs while a Golem
  suite runs; or
- judge these checks against a calibration taken beside them, as ticket
  405 does for spins.

Raising either bound is not an option.

## Done when

- The ruling is made and applied, and both checks pass, or fail only
  on a real regression, while other runs share the machine as they did
  in f146p.

## Log

- 2026-12-31: filed from ticket 146's run f146p (agent ae3e45). Not
  ranked yet: for the coordinator.
- 2026-12-31: ranked with ticket 405, ahead of ticket 386 (the
  coordinator). Direction: throughput is judged against a reference
  measured in the same run, and the CLI's wait is cut by "no progress
  for N s" from the actor, not by a total wall time. No raised bounds.
  While it is open, `parts-judge-ex.py` accepts throughput's words in
  its part, and spin-stop's words in part shared only when "ok -
  spin-stop-lands" passed there. Each is accepted only when the part's
  recorded mean load is above the machine's 32 cores (decision 1030,
  provisional). On f146p's log, spin-stop was accepted (mean load 52.4)
  and throughput was held (mean load 23.4).
- 2026-12-31: under way with ticket 405 (agent a823, branch `t405`,
  stage 2, proofs pending).
  - `throughput` is judged against a reference measured in the same
    run (`againstReference`), not against an idle machine's floor. The
    reference is `hbtap.whole`, the same characters in one answer,
    alternated with the stream runs.
  - Its bounds are the stream's median share of the reference at idle
    (large 0.989, small 0.252, from tp-measure2's runs), times the old
    floor's idle share. That gives large 0.672 and small 0.136, with no
    margin of their own, the derivation in the script's header (the
    coordinator accepted it).
  - Its mutant `stream-2x` has the actor emit twice the elements,
    counting only the shape's own characters, so the router and Golem
    do twice the work per character.
  - Results:
    - idle: passes (1.001 and 0.212);
    - with the server stopped 50 ms of every 100: passes (0.938 and
      0.265), its absolute rates under the old floors;
    - stream-2x: fails on both shapes (0.465 and 0.072).
    - stream-2x with the server stopped 25 ms of every 100: fails
      (0.483 and 0.117, probe g405a).
  - It prints a line per run, so a slow measure is not cut as silent.
  - `spin-stop` waits under `bounded.mjs --quiet`. Its wait is cut when
    the actor's oplog makes no progress for a time (`untilQuiet`), not
    by a total time. `bounded-quiet-check.mjs` checks the cut in
    test.sh's setup (3 of 3).
  - Its proof, the server stopped for 150 s (cut as "no progress"), is
    in ticket 405's evidence batch.
- 2027-01-01: closed with ticket 405 (agent a823): `throughput` passes
  idle and planted and fails as the mutant `stream-2x`, idle and
  planted; `spin-stop`, with the server stopped 150 s, is cut as no
  progress (ticket 405's log, `code/shem-golem/evidence/clock-405/`).
