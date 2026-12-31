---
id: 147
title: "An upload through the Workspace actor, interrupted after its first step, left part of its files"
state: closed
kind: bug
area: [core, harness, tests]
assignee: agent
created: 2026-12-25
updated: 2026-12-31
decisions: [391, 1036]
resolution: fixed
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

## Log

- 2026-12-31 (agent a823): the cause, for both shapes. An invocation
  interrupted while it waits on a function call sends the call its end;
  the in-process system (`internal/local.ts`, its function ports) then
  interrupted the call's fiber without waiting for it, and forgot the
  call at once (`launch.ts`'s port: `Effect.runFork(Fiber.interrupt)`).
  WorkspaceLocal's writes are uninterruptible to their end (so a file is
  written whole, adversarial pass 106), so an upload or an edit went on
  after the system held nothing about it. The interrupts property waits
  for the system to hold nothing and the files to settle (three reads
  80 ms apart alike); under load it read an upload part-way (the first
  shape) and an edit before it landed (the second). Not a fault of
  WorkspaceLocal's writes, nor of ticket 126's settle path.
- The fix (decision 1036): a cut call is held until its run has ended.
  The executor's port takes `ended`, called once `Fiber.interrupt` has
  returned (it waits for the fiber, its uninterruptible part included);
  `cutCall` keeps the port until then, for a caller's end and for a call
  one per key whose last caller left alike. The bookkeeping property's
  own executor says so too (its cut call ends at once).
- The deterministic test, `test/ticket147.ts` (in `npm test`), fails on
  `origin/main` (677d06ff7) and passes with the fix: T147-1 an
  uninterruptible sandbox upload on a latch, interrupted: the system
  holds the call until the latch is released (it held nothing at once);
  T147-2 the first shape, an upload of 60 files of 20,000 characters
  through the Workspace actor on WorkspaceLocal, interrupted once its
  first file is in place: once nothing is held, all or none (it was 4 of
  200 before); T147-3 the second shape, an edit interrupted once its
  write began: once nothing is held, it does not change after. Mutant
  `port-forgotten` (`test/ticket147-mutants.mjs`, the old forget-at-once)
  fails exactly the three.
- Checked through the runner, unlocked one-offs: `ticket147`,
  `adversarial109`, `adversarial-drop307`, `rerun-one-run` and
  `properties/interrupts:fast` (21 ok), and `properties/interrupts`
  (both shards) and `properties/bookkeeping` in full. The suite's
  verdict, `npm run properties` included, is the landing's.
- The providers searched (the coordinator, before the landing): each
  one's path for a function call cut by its caller, read in the code.
  - Cluster: no fault. `Input` "end" saves the call's end and
    interrupts its fiber, but the `Run` message is answered only after
    `Fiber.await` of the run, so the entity holds the call until it has
    ended.
  - Golem: no fault. The owner's port waits for the call's interrupted
    end (`interrupted`, at most `FIRST_START`, 60 s, then it releases
    the input slot with a warning, DR-8) before `done`.
  - Cloudflare: the same fault. The function object deleted the run and
    forgot the call (`fnForget`) at once, and only asked its fiber to
    stop. Fixed in this ticket: the stop is kept first (`cstop:`), the
    call held (`ending`: not run again, `fnStart`, and not forgotten),
    and forgotten once the fiber has ended. `test/ticket147.mjs`
    (T147-CF1: the call's keys stay while a 1 500 ms uninterruptible
    part runs, and once they are gone it has ended) fails on the old
    order. Its mutant `forgotten-at-once`
    (`test/ticket147-mutants.mjs`) is caught. Through the runner, its
    function-call files pass (adversarial109, abort-during-begin,
    torn-stop, held-answer, stream-runs, room-waits,
    adversarial-drop307, evicted-mid-call, stream-bounds and
    input-bound: 39 ok).
  - Two more paths, filed as ticket 425 (scope frozen): a call one per
    key whose every caller left frees its key at once (in process and
    on Cluster alike), and Cloudflare's `lost()` runs a call again
    without waiting for its old fiber.
- 2026-12-31: follow-up after landing: Cloudflare's `ticket147-mutants`
  counted its edits itself (`.indexOf`), which core's `mutant-check`
  (ticket 315) refuses, so main's core suite failed. It now applies them
  through the core's `applied` and `privateCopy` and answers `--check`
  through `checkEdits`: mutant-check 34 ok, the batch's control and
  mutant ok.
