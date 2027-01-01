---
id: 405
title: "Tests: checks sized by calibration, not by the clock"
state: closed
kind: test
area: [tests, core, provider-golem, provider-cluster, provider-cloudflare]
assignee: unassigned
created: 2026-12-30
updated: 2027-01-01
decisions: [1060]
resolution: fixed
closed_by: decision 1060
---

## Problem

A spin or wait sized by a timing calibration is a guess at how fast the
machine will be later. The check times a few rounds of a spin from the
caller, divides, and asks for the rounds that should take the target
time. Under load the guess fails both ways: rounds timed while the
machine was busy look slow, so the spin comes out short, and rounds
timed while it was idle look fast, so the spin comes out long.

It has failed twice:

- Golem's `turn-past-bound` (ticket 392's evidence run e383a): a turn
  sized for 168 s ended 121 s in.
- Cluster's SPB2 in `test/spin-past-bound.ts` (ticket 392's landing run
  s392b): a spin sized for 70 s ended 14.6 s in, under the 15 s bound it
  had to outlast, so the call answered and the check failed.

Both are now ended by the clock at an absolute deadline: Golem's
`longturn.spinTo` and Cluster's `sbrun.spinTo`, each exempted by name
in `scripts/handler-purity.mjs`'s `ALLOWED` (ticket 392). A search of
every package's checks for the same shape found six more, listed
below.

## The checks

1. Golem, `scripts/old-agents.mjs`: the busy agent's call is
   `BUSY_FOR` (150 s) of `work`, sized from a calibrating run of
   `CALIBRATION` (50) rounds. `old-agent-busy-moved-after-its-call`'s
   bound, `callEndBound`, is twice that calibrated time, so a short
   calibration shortens the bound as well as the call.
2. Golem, `scripts/mid-call.mjs`: MC-6's freeze (`FREEZE`) and the
   submit check's (`SUBMIT_FREEZE`), each `longturn.spin` rounds from a
   calibrating spin of `CALIBRATION` (16) rounds.
3. Golem, `scripts/attach-long-turn.mjs`: its long turn (`LONG_TURN`,
   200 ms) in rounds from a calibrating spin of 4 rounds, the attach
   issued during it.
4. Core, `test/receipt-retention.ts`: RR16's long turn (200 ms) in
   rounds from a calibrating spin of 50.
5. Cluster, `test/ticket32.ts`: the same long turn (200 ms, 50 rounds of
   calibration), the attach issued during it.
6. Cloudflare, `test/ticket32-retention.mjs`: the same again.

## Expected

Every turn or wait that a check needs to last a given time ends by the
clock at an absolute deadline: `spinTo`, with its handler exempted by
name in `ALLOWED`, as ticket 392's checks do. No check sizes a turn by
calibrated rounds.

## Plan

- For each check above: a `spinTo`-style handler in its test
  application (an absolute deadline, one clock read a round), exempted
  in `handler-purity.mjs` with its reason; the calibration removed.
- Where a bound was derived from the calibrated time (`old-agents.mjs`'s
  `callEndBound`), derive it from the deadline instead.
- A search, kept as a check, for a spin's rounds computed from a timing
  (`/ CALIBRATION` and the like) in test code: any found fails, by file.

## Done when

- None of the six sizes a turn by calibration; each passes.
- The search check is in the suite and fails on a calibrated spin.

## Log

- 2026-12-30: filed from ticket 392's landing run s392b, the second
  calibrated spin to fail under load; the coordinator made it a class
  and ranked it ahead of ticket 386.
- 2026-12-31: not of this class, from ticket 407 (the coordinator,
  correcting a note of agent ae3e45): Cluster's first-call bound
  (`startBoundOf`) is the provider's runtime semantics, a lawful
  `Unavailable` (`NotStarted`) relative to its configuration, not a test
  check sized by the clock. 407's control is to allow that end if it is
  the cause (407's log).
- 2026-12-31: under way (agent a823, branch `t405`), with ticket 420's
  two checks joined to it (the coordinator). One shared mechanism,
  core's `test/by-the-clock.ts`, exported as `shem/test-clock`:
  `deadlineIn` (a turn's absolute deadline, for a `spinTo` handler
  exempted by name in `handler-purity.mjs`), `stall` (the planted slow
  machine, `SHEM_PLANT_STALL=<point>:<ms>`: this thread blocked, or a
  server's process group stopped), `calibration` (the old sizing, usable
  only as the mutant `calibrated`, `SHEM_CLOCK_MUTANT`),
  `againstReference` (a rate against one measured beside it) and
  `untilQuiet` (a wait cut by no progress, not by a total time). The
  search is `test/no-calibration-gate.mjs` (with `--mutants`) in core's
  npm test: a `CALIBRATION` or `perRound` name, or an elapsed time
  divided into a pace, in any package's checks fails, by file and line.
  It found a seventh calibrated check, Golem's
  `scripts/attach-past-budget.mjs` (its 300 s turn). RR16 converted:
  `rrdesk.spinTo`, and its turn checked to have lasted `LONG_TURN`.
  Through the runner (`node test/run.mjs test receipt-retention`): the
  check passes, also with `SHEM_PLANT_STALL=rr16:1000`; the mutant
  `calibrated` with that plant fails ("the long turn lasted 103 ms, not
  200 (calibrated: a round 40.5 ms)"), and passes without it.
- 2026-12-31: stage 2, proofs pending (agent a823, branch `t405`, its
  second commit). The rest of the checks are converted, each turn ended
  by the clock with its handler exempted by name in
  `handler-purity.mjs`'s `ALLOWED`:
  - Cluster's T32-17 (`ticket32.ts`);
  - Cloudflare's CF11 (`ticket32-retention.mjs`);
  - Golem's `attach-long-turn.mjs`, `mid-call.mjs` (MC-6's freeze and
    the submit check's) and `old-agents.mjs` (`AlarmRun.workTo`, and
    `old-agent-busy-moved-after-its-call`'s bound from the call's own
    deadline).

  Other changes:
  - The gate takes a waiver, `// no-calibration: <reason>`, on the line
    or the line above (`gates.ts`'s `perCommit`, a count per commit, not
    a pace). It has two more mutants, ten in all, and is clean over 1 032
    files.
  - `shem/test-clock` gains `stallEvery`, a server's process group
    stopped `ms` of every `period`.
  - Both `stall` and `stallEvery` now start a detached guard that
    continues the group once the stalling process has gone.
    tp-2xb-plant's server, killed mid-stop, was left stopped.
    `guard-test.sh` (outside the repository) kills the staller with
    SIGKILL mid-stop: the group is continued within 5 s, and a
    no-guard mutant leaves it stopped, in both modes.

  Proved so far, through the runner:
  - T32-17 and CF11: each check passes, also planted; the mutant
    `calibrated` planted fails ("lasted 103 ms, not 200"; "110 ms").
  - Golem's `attach-past-budget`/`turn-past-bound` part (lt-check):
    74 ok.

  The Golem proofs of the rest, planted and as the mutant, are queued
  as one probe under the suite lock (g405a). A change they call for is
  a later commit.
- 2026-12-31: a correction to the entry above. `attach-past-budget.mjs`
  was not a seventh calibrated check: ticket 392 had already ended its
  turn by the clock (`longturn.spinTo`) on the commit this branch
  starts from.
- 2026-12-31: landed on main with decision 1060 (agent a823), both
  stages, rebased past tickets 392, 146 and 289. Ticket 420's
  throughput is proved through the runner under the suite lock: it
  passes idle (1.001 and 0.212) and with the server stopped 50 ms of
  every 100 (0.938 and 0.265), and the mutant `stream-2x` fails idle
  (0.465 and 0.072) and with the server stopped 25 ms of every 100
  (0.483 and 0.117, probe g405a). The rows after the rebase follow
  decision 1070: core's and Golem's builds, Golem's static checks, core's
  npm test steps with the no-calibration gate, core's exit-output and
  conflict gates with `--mutants`, `mutant-check`, and Cluster's and
  Cloudflare's converted files. Still open: the Golem proofs of
  `old-agents`, `mid-call` and `spin-stop`, each planted and
  `old-agents` and `mid-call` also as the mutant `calibrated`, run as
  one evidence batch under the suite lock; the ticket closes on it.
- 2027-01-01: closed (agent a823). The Golem evidence batch ran under
  the suite lock, each server its own part's (g405b), extracts in
  `code/shem-golem/evidence/clock-405/`:
  - `mid-call`: passes with the server stopped 5 s at `mc` (MC-6
    answered Unavailable at the 68 s bound); as the mutant `calibrated`
    under the same plant, MC-6 and MC-8 fail, their frozen calls
    answered 200 (after 51.6 s) instead of taken as lost. BR-3 failed
    in the mutant's run too, outside the checks this ticket converted.
  - `spin-stop`: with the server stopped 150 s as the stop is sent,
    its wait is cut as "no progress in 102 s", not by a total time, and
    `spin-stop-lands` passes.
  - `old-agents`: the old part passes planted, but it also passed as
    the mutant `calibrated` planted: its calibrated call ended at
    116.8 s, before its 149.6 s deadline, and no check said so. The
    check now asserts, as RR16 does, that the busy call lasted its time:
    seen ended at or after its deadline, by the check's own clock,
    however it was sized. Fail-first: as the mutant, planted, it fails
    ("its call lasted 117815 ms, not 149766 ms: it ended before its
    deadline (calibrated: a round 474.6 ms, 317 rounds)"); planted, it
    passes (ended at 150.7 s, moved by 152.1 s). The mutant's run also
    saw `package-lock.json` rewritten under it (tree-unwritten), once,
    with the tree unchanged after.
  - The shared part's two runs (os-plant, os-mut, with `alt` planted)
    give no verdict: its checks timed out or hung on one shared server,
    as tickets 467 and G78 record (DR-8 to DR-12, end-parity,
    rerun-turn-cut-once, golem-calls-cli).
