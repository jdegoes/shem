---
id: 173
title: "A function's crash is reported in defectReport's wording in process, but as the bare Cause text over the wire"
state: closed
kind: bug
area: [core, provider-cluster, provider-cloudflare, provider-golem]
assignee: aaa7914e7a311b36e (after ticket 118's F1, or with F2 if small)
created: 2026-12-26
updated: 2026-12-27
decisions: [1041]
resolution: fixed
closed_by: agent
---

## Problem

A function implementation that crashes is reported in two wordings,
depending on the path its call took (decision 391 asks for one):

- In the caller's process (`Fn.implement`'s `direct`, through
  `asOverTheWire`), the report is
  `defectReport(name, defect)`:
  `<fn>: a defect; its call ends interrupted: <defect>`.
- Over the wire, `executeCall` (`internal/execute.ts`) runs the call.
  Every provider uses it for a call it receives: memory and SQLite for
  an actor's call, Cluster, Cloudflare and Golem. It hands its
  provider's `defect` sink the defect as `wireExitOf` gives it,
  `Cause.pretty(exit.cause)`, with no name and no `DEFECT_REPORT`. Its
  outer `catchCause` does the same.

`shem check` drops a crash's report from the stderr it compares by
`DEFECT_REPORT`'s words (`cli/check.ts`, `CRASH_LOG`). So a bare report
on one provider is a stderr difference that is not one on another.

Found in ticket 118's F1 (2026-12-26). Under F1, `shem try`'s keyed
calls ran through the table, so through `executeCall`, and TRY2's check
for `parse: a defect; its call ends interrupted: Error: lists are not
parsed` found only `Error: lists are not parsed`. F1 fixed it for the
table path alone, by running the implementation through `direct`
there. F1 also put `executeCall`'s encode failures in defectReport's
wording. Its other crash reports stay bare.

## Expected

On every provider and path, a function's crash is reported once, as
`defectReport(<fn>, <defect>)`, as an actor handler's crash is
(`ActorHost.crashed`).

## Plan

- In `executeCall`, report a crash through `defectReport(wire.name,
  ...)`: in `wireExitOf`'s defect callback and in the outer
  `catchCause`.
- Grep every package for tests and scripts that match the bare text
  before the first locked run: Cluster, Cloudflare (`CLI-CF10` compares
  memory's wording with the cloud's), Golem's scripts and `cli-check`.
- Check that no provider adds its own prefix as well, which would give
  a doubled name.

## Done when

- A check per provider (memory's actor call, Cluster, Cloudflare,
  Golem): a crashing function's report reads `<fn>: a defect; its call
  ends interrupted: ...`, once.
- A mutant that reports the bare text fails those checks in their own
  words.

## Log

- 2026-12-26: filed at the coordinator's request after F1's dev run.
- 2026-12-27: fixed (decision 1041). `executeCall` reports a crash
  through `defectReport(wire.name, ...)`, in its `wireExitOf` callback
  and its outer `catchCause`. No provider's sink adds a prefix: memory
  logs it, Cluster `Effect.logError`s it, Cloudflare `console.error`s
  it and Golem `Effect.logError`s it, each as given. No test or script
  matched the bare text. Checks: CR-1 (core, an actor's call on
  memory), CR-CL1 (Cluster, an actor's call on a runner), CF-EP2
  (Cloudflare's end-parity, a function object's log read once the
  runtime stopped) and end-parity-crash-report (Golem's end-parity, the
  pooled workers' oplog `Log` entries). Mutant `bare-crash-report`
  fails each in its own words. On Cloudflare the edited core runs
  inside workerd, so the mutant judge gained `markByLog`: the load mark
  is a logged line.
- 2026-12-31 (on main, past ticket 315's rule and decision 1052): core's
  `mutant-check.mjs` failed on two of this ticket's batches, which
  counted their edits themselves. Cluster's
  `test/crash-report-mutants.mjs` answers `--check` through the core's
  `checkEdits`, and its exact set is recorded (`"CR-CL1 Cluster"`).
  Golem's `scripts/crash-report-mutants.mjs` answers `--check` through
  `checkEdits` in core's package and applies its edit with `applied`.
