---
id: 100
title: "Timers fire no earlier than their time; lateness is the provider scheduler's"
state: open
kind: task
area: [semantics, provider-golem, provider-cloudflare, provider-cluster]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [509]
resolution: null
closed_by: null
---

## Problem

Decision 509 relaxes timer precision: a timer fires no earlier than its
time, and how late is bounded by the provider's scheduler (about 2 s on
Golem), not by Shem. On Golem the actor's own `ShemWaker` exists only to beat
Golem's scheduler round, and doubles every wake-up's invocations
(research/shem-golem-helper-audit.md, ShemWaker).

## Expected

- The guide and the website state the relaxed guarantee once, for every
  provider.
- Golem schedules an actor's timer with Golem's own scheduled invocation;
  the actor's own `ShemWaker` is removed, with its checks and mutants.
- Each provider's timer tests check "never early, late within the provider's
  stated bound" and no tighter.
- The Golem package files the scheduler round as a G-number only if it is a
  genuine defect (decision 509's rule on requests).

- Ticket 13's DG9 (`dg9.mjs`, in deploys.mjs) finds its kept call's worker
  through `ShemWaker("fn:handle")`; if this ticket removes that waker too,
  DG9 gets another anchor in the same change.

## Done when

- No actor `ShemWaker` is created on Golem (a check counts agent types after
  a timer run).
- Every provider's suite and properties pass.

## Log

- 2026-12-17: ticket 32's A.3 removed the function waker,
  `ShemWaker("fn:<handle>")` and its `runAt`: a function's timed call is
  kept by a timed worker of its own, `ShemFunction("ft-<timer id>")`,
  its `run` scheduled by Golem (decision 504, coordinator's Q1). DG9's
  anchor in ticket 13's `dg9.mjs` becomes that worker, named by the
  timer id in the call's reference; ticket 32's own deploys.mjs DG9
  already finds it so.
