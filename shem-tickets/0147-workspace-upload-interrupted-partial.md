---
id: 147
title: "An upload through the Workspace actor, interrupted after its first step, left part of its files"
state: open
kind: bug
area: [core, harness, tests]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-30
decisions: [391]
resolution: null
closed_by: null
---

## Problem

Core's `npm run properties` (run on ticket 126's branch, worktree
`agent-aaa7914e7a311b36e`, on 2026-12-24, with the machine loaded) failed
one case of 420 in `test/properties/interrupts.ts`, section
`interrupts / workspaces`, shard 0 of 2, seed `shem` (the default;
`SHEM_PROPERTY_SEED` unset):

```text
WorkspaceLocal through the Workspace actor: upload interrupted after first
step, starting empty (41 files, texts of 200000)
    why: (b) the state is neither before nor after (interrupted): {
  'e.txt': 'OLD', 'u0/': '', 'u0/f0.txt': 'new0:yyyyyyy... (20005)',
  ... 16 of the upload's files, in u0/ to u3/ ...
}
    before { 'e.txt': 'OLD' }
```

The interrupted upload is not atomic: 16 of its files were written and kept,
where the property asks for the state before (nothing) or after (all).
Log: `/Users/john/.tmp/t126-logs/core-properties-1.log`, lines 739 to 790.

The interrupts suite then passed twice when run alone (all 4, then all 8:
`/Users/john/.tmp/t126-logs/core-interrupts-rerun.log` holds the second
rerun, which wrote over the first). Those passes do not clear the
failure: the case depends on where the interrupt lands relative to
the upload's steps, and load moves that.

Ticket 126 changed the actor host's call settle path (`callerLeft`,
`retryLeft`), but only for an invocation with a kept record (a key the
caller gives); an upload with no such key takes the old path. Whether the
failure also happens on `origin/main` at a similar load is not yet known
(unverified).

## Expected

An upload through the Workspace actor on `WorkspaceLocal`, interrupted at any
point, leaves the workspace as it was before or as it is after, never part.

## Plan

1. Run `interrupts.ts`'s workspaces section on `origin/main` and on ticket
   126's commit under similar load, many times, to see which fails.
2. Find where `WorkspaceLocal`'s upload commits its files (a staging folder
   renamed into place, or a file at a time) and where an interrupt after the
   first step can land between them; make the commit one step, or undo the
   part on interrupt.

## Done when

- The case's cause is named and fixed, with a deterministic test that
  interrupts the upload at the point that left part (not only the property
  under load).
- `npm run properties` in `code/shem` passes, run alone and under load.
- 2026-12-30: a second shape, at ticket 146's landing run f146l (core's
  `npm test`, `properties/interrupts:fast`, under the suite lock):
  "WorkspaceLocal through the Workspace actor: edit interrupted at last
  step, starting empty (texts of 2000000)", why (c): the state changed
  after the interruption was acknowledged and settled, `{ 'e.txt': 'OLD' }`
  then `{ 'e.txt': 'n1:xxxxxxxxx... (2000003)' }`. An edit kept running
  after its interruption. Log:
  `/Users/john/.tmp/t127/f146l-core-failures/properties_interrupts_fast.log`.
  146 changes nothing in core's workspaces.
- 2026-12-30: ranked next after ticket 384 (the coordinator): this shape
  is a real safety fault, state changed after an interrupt settled. Accepted
  at ticket 146's landing by its exact words ("edit interrupted at last
  step") while open (146's provisional decision), since 146 changes
  nothing in core's workspaces.
