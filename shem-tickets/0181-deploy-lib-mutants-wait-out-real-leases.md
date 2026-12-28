---
id: 181
title: "Golem: deploy-lib's mutants wait out real gate leases, unbounded, about 15 minutes of every verdict"
state: closed
kind: test
area: [provider-golem, tests]
assignee: a823b6689371f217e (after ticket 177)
created: 2026-12-27
updated: 2026-12-28
decisions: [670, 674, 835]
resolution: fixed
closed_by: decision 835
---

## Problem

`test.sh:252` runs `node scripts/deploy-lib.mjs --mutants` with no
bound. The setup steps beside it go through `checked <name> <minutes>`
(`scripts/progress.mjs`).

Each of its mutant runs spends about two minutes at 0% CPU in DL12 and
DL14. Those checks wait out the deploy gate's real lease (`lease
60 s`, decision 674) instead of ending on state. In ticket 111's
ib-all3 offline gates on 2026-12-27, the step took about 15 minutes.
Its mutant child held only its own fake server's socket, with stdin
`/dev/null` and no lock. It looked hung, and nothing would have
stopped it if it had been.

The agent's dev-run gate wrapper (`dev-gates.sh` over
`/Users/john/.tmp/t127/offline-gates2.sh`) bounds no gate either.

## Expected

- DL12 and DL14 end on state. The check sets the gate's lease through
  its own test hook, or opens a gate when the step it waits for has
  happened, so a mutant's run ends when its verdict is decided.
- `test.sh:252` runs under `checked` with a bound derived from the
  step's work, like its neighbours.
- Every offline gate a dev run runs first has its own silence bound.
  A gate fails when it prints no line for longer than its longest
  expected step, derived from that step, not guessed.

## Plan

1. Find each real-time wait in DL12 and DL14 and in their mutants'
   runs: the lease renewals and expiries they wait for, and what each
   waits on.
2. Give the deploy library's lease a test hook (traced only, as the
   provider's other test hooks), or gate the waits on the state they
   check. Keep the lease's production value and its law unchanged.
3. Route `test.sh:252` through `checked`, its bound derived from the
   mutants' count and a run's steps.
4. Write `dev-gates2.sh`: each gate under `progress.mjs`'s silence
   bound, derived per gate.
5. Check that each deploy-lib mutant is still caught, with its
   recorded exact set (ticket 171).

## Done when

- `deploy-lib.mjs --mutants` takes no real lease time, and its step
  in `test.sh` is bounded.
- `dev-gates2.sh` bounds every gate, and the next Golem dev run uses
  it.
- Every deploy-lib mutant is caught by its exact set.

## Log

- 2026-12-27: filed from ticket 111's ib-all3, at the coordinator's
  request.
- 2026-12-28: closed (decision 835). Timed, the step's time was not
  the gate's lease: DL10's included-default deploy drained the fake
  server's in-flight counter until the default 120 s drain bound, in
  the control and in each mutant's run. The stand-in golem now fails
  that deploy's build (`FAKE=build-fails`), and DL10 asserts it ended
  there, built and not deployed. A run of the script now takes about
  41 s (DL12 to DL14's own drain windows, which they test), the whole
  step about 200 s. Its deadline in `test.sh` is the hang guard
  (`HANG_GUARD`, 4 minutes) plus one run's timed waits, which
  `deploy-lib.mjs --waits` derives from their sources (25.05 s). A
  first version set it to three times a measured silence; the
  coordinator refused that, as a measured time times a factor. Each
  mutant has its exact set, recorded by a run and checked by the next.
  The dev-run wrapper is `dev-gates4.sh` (the name `dev-gates2.sh` was
  taken), over `offline-gates5.sh`: each gate under the hang guard,
  read from the tree's `test.sh`, said as "hang guard" when it fires;
  `setup-static3.sh` streams the setup section, under the guard plus
  deploy-lib's derived waits.
- 2026-12-28: follow-up, not in this ticket (the coordinator): the
  checks with their own 4-minute deadlines in `test.sh` (`mid-call`,
  `watch-events`, `deploy-check`, `cli-deploy`, `cli-local-golem`)
  do not read `HANG_GUARD`; making them do so is left to a ticket of
  its own.
