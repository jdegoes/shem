---
id: 405
title: "Tests: checks sized by calibration, not by the clock"
state: open
kind: test
area: [tests, core, provider-golem, provider-cluster, provider-cloudflare]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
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
