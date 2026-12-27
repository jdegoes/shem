---
id: 173
title: "A function's crash is reported in defectReport's wording in process, but as the bare Cause text over the wire"
state: open
kind: bug
area: [core, provider-cluster, provider-cloudflare, provider-golem]
assignee: aaa7914e7a311b36e (after ticket 118's F1, or with F2 if small)
created: 2026-12-26
updated: 2026-12-26
decisions: []
resolution: null
closed_by: null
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
