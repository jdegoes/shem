---
id: 324
title: "Cluster: a gates liveness failure names the storage stall its run logged"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-29
updated: 2026-12-29
decisions: [879]
resolution: fixed
closed_by: agent
---

## Problem

Ticket 142's verdict s142p failed Cluster's audit4-end-kill alone outside
the known-fail list: its liveness check missed its gate ("not done within
its gate, 279212 ms") at ρ 0.31, while the run's own log said the shard
lock storage was unhealthy ("no heartbeat of localhost:32740 ended within
12000 ms"), a `LockTimeoutError`, and 78 s of silence. It was the third
Cluster storage-stall hang of the day (lease-lapse's LL1, ticket30's
saturated liveness). A storage that saturates is said in the failure
("storage saturated"), and that way is listed under ticket 105; a stall
was not said, so the only words to list were the liveness check's own
claim, which would hide a real liveness bug in the file.

## Expected

A liveness miss says the storage stall its run logged inside the check's
window, from the run's own log, never inferred; a miss with no stall
still fails as a plain miss.

## Resolution

- `test/gates.ts` notes every line this process writes to stdout or
  stderr that says the shard lock storage is unhealthy (or still
  unhealthy), or a `LockTimeoutError`, with when it was written
  (`noteStalls`; the Effect logger's lines pass there). `report`'s
  liveness failure, when it is a plain miss (not hung, sparse or
  saturated), adds `; storage stalled: <the first such line>, at <its
  time> (<ms> into the window)` for the first stall inside the probe's
  window (`stallIn`, `withStall`; the probe's `began`). A line quoting a
  clause already said is not a stall.
- The check, `test/gates-stall.ts` GS1, through `report` on a stand-in
  probe that missed its gate: a stall line written before the window
  adds nothing, one written inside it adds the clause with that line, and
  one logged through Effect's logger inside it does too. Its mutant,
  `clause-always` (`test/gates-stall-mutants.mjs`, in `npm test`), says
  the first stall ever seen, inside the window or not: GS1 fails, "a
  stall before the window".
- Cluster's known-fail list names `liveness or a control (gates: ...;
  liveness: missed at ...; storage stalled:` under ticket 105 for the
  files whose saturated form is listed (audit4-end-kill, t314-outbox-kill,
  ticket27, ticket28, ticket31); a miss without the clause still holds.

## Log

- 2026-12-29: filed from s142p (the coordinator: name the stall as
  saturation is named, its own small landing at priority). s142p's log,
  given the clause from its own first stall line (inside audit4-end-kill's
  window: its probe began before any of the file's output), judges every
  failure known; without the clause audit4-end-kill still holds.
- 2026-12-29: s324a held on gates-derive GD7, "TypeError: gauge.began
  is not a function": GD7's stand-in probe for `report` lacked the
  window's start that `report` now reads. Given it (`began`, now: no
  stall in its window), GD7 passes through the runner.
