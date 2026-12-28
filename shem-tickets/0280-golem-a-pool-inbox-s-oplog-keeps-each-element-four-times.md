---
id: 280
title: "Golem: a pool inbox's oplog keeps each element four times, for good, and grows with all its calls' traffic"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: []
resolution: null
closed_by: null
---

## Problem

A pool inbox (`ShemInbox("pool-3-<k>")`, decision 591) is shared by
every call whose slot hashes to it, and it is never retired. Pooled
workers are retired after 1000 runs; pool inboxes are not. Its oplog
holds the history of every call it has served. Each element that passes
through it is kept there several times over, and none of it is ever
trimmed.

Evidence: ticket 111's verdict on 2026-12-27, the shared part.
`pool-3-1`'s oplog was read from the live server while DR-6 waited
(`/Users/john/.tmp/agent-a823-logs/t111/dr6-live-pool31.json`). From
20:19:18 to 20:41:11 it held 15,145 entries and 84 MB. IB-G1's ten 1 MB
echoes, pushed through it at 20:26:52 to 20:27:20, account for about
60 MB of that. By entry type:

| entry | count | MB |
| --- | ---: | ---: |
| AgentInvocationStarted | 1,311 | 21.1 |
| PendingAgentInvocation | 1,311 | 19.9 |
| Snapshot | 1,170 | 18.4 |
| AgentInvocationFinished | 1,311 | 14.4 |
| End (host calls) | 4,394 | 7.4 |
| Start (host calls) | 4,394 | 2.8 |

So each 1 MB element is in the oplog about four times. Whose choice
each copy is, from the code (`src/shem-golem.ts`) and the Golem reports:

- **Started, Shem's choice of input.** The writer passes each element
  by value as the invocation's input (`pushAll`'s `values`). Golem
  records an invocation's input, as durability requires.
- **Pending, Golem's.** Golem records the same full input again as a
  `PendingAgentInvocation` before the invocation starts: two copies of
  one input. Unverified whether Golem needs both or could reference one.
- **Snapshot, Shem's policy.** The inbox snapshots after every
  invocation (`Snapshot.policy.everyN(1)`, its `InboxStateSchema`), and
  its state holds each element until the reader takes it. An element
  that waits across n invocations is in n snapshots.
- **Finished, Shem's choice of output.** The reader's `poll` returns
  the elements as its result, which Golem records.

Is any of it bounded?

- **The oplog, no.** Golem keeps every entry of a live agent and trims
  none behind its snapshots: G33,
  `~/Documents/golem-bug-reports-2026-12-16/G33-live-agent-storage-never-trimmed.md`,
  already with John. A pool inbox is never deleted in normal running
  (only `pool-inbox-deleted`'s test deletes one by hand), so its oplog
  grows with all its traffic, for good.
- **The snapshot, yes in size.** Each snapshot holds only the slots'
  current state, which the input bound bounds (ticket 111). The
  snapshots are stored for good like every other entry, though.

The cost found so far: anything that reads a pool inbox's oplog from
its start pays for its whole history. DR-6 did that, and timed out in
111's verdict (fixed in 111: it reads from where it found its slot).
Other readers are unverified: replay on recovery, and admin listings.

How slow such a read is depends on more than the size. In the DR-6 fix's
control session (dr6b, 2026-12-27), on a fresh server after IB-G1, the
only pool inbox in use (`pool-3-8`) had 649 entries and 15.3 MB. Read
whole, 100 entries a page, it took 154 ms. `pool-3-1` in the verdict was
read under load 12 to 13 and had 15,145 entries, past Golem's 1,024-entry
primary layer. Its server log shows that inbox's entries moved to the
compressed layer (`oplog_background_transfer`). Unverified: that a page
of older entries is read back through that layer, so each look of the
old DR-6 paid for decompressing the whole history.

## Expected

A pool inbox's lasting storage is bounded, by the traffic it holds now
rather than all the traffic it has carried, or the bound is documented
as Golem's (G33) with the cost per element written down.

## Plan

1. Measure what each Shem-side copy costs per element, from one
   inbox's oplog, without changing anything.
2. Decide Shem's part, each with a check:
   - elements passed by reference, not by value (a slot's storage the
     reader reads);
   - an inbox snapshot policy that doesn't snapshot every invocation, or
     a state that doesn't hold elements across invocations;
   - pool inboxes retired, like workers, after a bounded history.
3. Golem's part:
   - the duplicate Pending input: if Golem doesn't need it, write a
     repro for John in `~/Documents/golem-bug-reports-2026-12-16`;
   - no trimming at all: G33, already reported; add this case to it.
4. Check whether Golem's replay of a pool inbox after a restart reads
   its whole oplog, and if so, measure its time against the inbox's
   size.

## Done when

- Each copy is either removed by Shem with a check, or named as Golem's
  with a repro.
- A pool inbox's storage is bounded or its growth documented with its
  rate, in the Golem README.
