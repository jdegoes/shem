---
id: 468
title: "Core: ticket147-mutants' exact set counts on T147-3, which a fast write passes under the mutant"
state: open
kind: bug
area: [core, tests]
assignee: null
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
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
