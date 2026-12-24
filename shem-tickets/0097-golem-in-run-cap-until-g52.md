---
id: 97
title: "Golem: drop awaitOwn's end-completion once Golem ends an invocation whose code has returned despite a pending await (G52)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503, 552]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decisions 503 and 552). Golem 1.6.4 does not finish an
invocation while a promise await it started is pending, even once its code has
returned (G52 in the Golem bug-report package): an await interrupted (Effect
drops only its JavaScript continuation) or left in another fiber leaves its
agent suspended, never resumed. So the Golem provider awaits its own promises
only through `awaitOwn` (`src/shem-golem.ts`), and each worker `run` ends by
completing, itself, every one still awaited (`releaseOwn`): a worker's await
of a call's end beside its polls, and a run's wait for its caller's room. A
function that awaits a Golem promise in its own code must complete it before
returning (the guide and the Golem page).

What users see: nothing, but one extra host call per promise a worker's run
leaves awaited at its end, and the documented completion for a function's own
await.

## Done when

- G52 is fixed in the target Golem and its repro passes
  (`evidence/G52/g52-repro.mjs`: every case answers).
- `releaseOwn` and the guide's rule are removed, with await-watch's user case
  changed to expect the worker to finish. The room and replayed cases, and
  LS-6, still pass without the completion.
- scripts-check's own-awaits rule is dropped, or kept for a stated reason.
