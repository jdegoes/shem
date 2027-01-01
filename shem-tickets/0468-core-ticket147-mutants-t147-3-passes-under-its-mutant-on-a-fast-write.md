---
id: 468
title: "Core: ticket147-mutants' exact set counts on T147-3, which a fast write passes under the mutant"
state: closed
kind: bug
area: [core, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-31
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823b6689371f217e
---

## Problem

Core's `npm test` step 22, `node test/ticket147-mutants.mjs`, failed on
ticket 392 and 405's rows (branch t405 at 04aa95e78, 2026-12-31 14:18,
beside a Cluster file batch). Core's `src/` is the same as main's there:

```text
not ok - ticket147 mutant port-forgotten: caught by T147-1, but not
failing exactly its set: missing T147-3 an edit through the Workspace
actor on WorkspaceLocal, interrupted mid-write; outside it none
```

The mutant forgets a cut call's port at once. T147-3 sees that only
when the edit's 20 MB write is still running once the system holds no
call. It then checks that the file does not change in the next 200 ms.
When the write finishes before the port check, the file is already as
after, and stays so, and T147-3 passes under the mutant. Whether it is
caught depends on how fast the disk is at that moment.

## Wanted

T147-3 fails under `port-forgotten` on every run. The fix: the test
holds the edit's write open on a gate it controls, and opens the gate
only after the check has seen that no call is held. Then the port is
always dropped while the write is known to be running, and the file
changing afterwards is what catches the mutant. A bigger file is not
the fix: it only moves the race. The batch's exact set stays T147-1, 2
and 3.

## Priority

Right after tickets 452 and 467 (the shared-server interruptions): a
check that can miss its mutant proves nothing on the runs where it
misses.

## Evidence

`/Users/john/.tmp/agent-a823-logs/t425/r405/core-test.log`, step 22.

## Log

- 2026-12-31: filed from tickets 392 and 405's landing rows (agent
  a823; the coordinator: name the miss and land, as 392 and 405 do not
  reach core's `src/`; the fix a gate the test holds, not a bigger
  file).
- 2027-01-01: fixed (agent a823). T147-3's edit is WorkspaceLocal's
  own, run inside an uninterruptible call that first waits on a gate
  the test holds. The test interrupts the edit, waits until the
  system's work for the interruption is done (nothing else held, as
  T147-1 waits), sees the file still as before, and only then opens
  the gate. It then waits until no function call is held, reads the
  file, and waits for the edit's run to end (a flag the call sets as
  it ends), not a fixed 200 ms, before it checks the file has not
  changed. Under `port-forgotten` no call is held before the gate
  opens, so the file is read as before and then changes: `'n1:new'
  !== 'OLD'`, on every run. The 20 MB content is gone; the check's
  name says "interrupted while its write is held", and the batch's
  exact set (still T147-1, 2 and 3) names it so.
  Checks: `node dist/test/ticket147.js` five times, all ok; `node
  test/ticket147-mutants.mjs` five times, each catching the mutant
  with its exact set and T147-3 failing on the file change.
