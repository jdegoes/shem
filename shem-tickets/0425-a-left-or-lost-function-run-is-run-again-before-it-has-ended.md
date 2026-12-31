---
id: 425
title: "A function run every caller left, or whose object was lost, can be run again before its uninterruptible part has ended"
state: open
kind: bug
area: [core, provider-cluster, provider-cloudflare]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [391, 868]
resolution: null
closed_by: null
---

## Problem

Found by ticket 147's search of the providers (the coordinator asked
for it before 147's landing). Ticket 147 makes a call that its caller's
interruption stops stay held until its interrupted run has ended. On
the in-process system the port is held, and on Cloudflare the function
object's keys are kept. Cluster's `Run` was already answered only after
`Fiber.await`, and Golem's owner already waited for the call's
interrupted end (`FIRST_START`, DR-8).

Two paths still let a second run begin while the first is still in an
uninterruptible part, such as a WorkspaceLocal write. Both are read in
the code. No check has shown either yet:

- **A call one per key whose every caller left** (decision 868). On the
  in-process system, `fnCallerLeft` (`internal/local.ts`) takes the
  key's mark out of `fnRuns` at once. Only its port waits for the end
  (ticket 147). On Cluster, `leave()` (`ShemFn`) interrupts the fiber
  without waiting and tells the table `Ended` "left" at once. On both,
  the next call of the key claims the key and starts a run while the
  left run's uninterruptible part still runs. The two providers agree,
  so this is not a difference between providers. But "one run per key"
  holds only for interruptible runs.
- **Cloudflare, a run whose object was lost mid-answer** (`lost()`,
  ticket 17). The run is taken out and its fiber interrupted without
  waiting. The call starts again after 100 ms to 5 s, whether or not
  the old fiber has ended.

## Expected

The next run of a key, or the run again of a lost call, begins only
once the run before has ended. Its uninterruptible part included, as
ticket 147 has for a stopped call's forgetting.

## Done when

- Each path is fixed, or ruled not a bug.
- Each fixed path has a deterministic check, with a latch-held
  uninterruptible part as in `test/ticket147.ts`, and a mutant that
  puts back the old order.

## Log

- 2026-12-31: filed from ticket 147's provider search (agent a823).
