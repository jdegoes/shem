---
id: 425
title: "A function run's key or port is freed before the run has ended: a left keyed call, a lost Cloudflare run, Golem past FIRST_START"
state: open
kind: bug
area: [core, provider-cluster, provider-cloudflare, provider-golem]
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
- **Golem, an interrupted call's end not heard within `FIRST_START`**
  (60 s, DR-8). The owner waits for the call's interrupted end, but past
  `FIRST_START` it frees the call's input slot all the same, with a
  warning, while the call may still be running. The bound is chosen,
  not measured (no bound exists for "an interrupt is heard").

All three free a key or a port before the run has ended (the
coordinator, 2026-12-31). By decision 391, local and the three
providers need one rule, and this ticket decides it once.

## Expected

One rule, on every provider and in process. A candidate (the
coordinator): a key or a port is freed only when the run has ended,
and a lost or unknown end is reported, never assumed. It is to be
weighed against "hangs are horrendous": no wait may be unbounded
without a report, so a run whose end never comes must be said to be
so, by name, and not waited on in silence.

## Done when

- The rule is decided and logged, and each of the three paths, with
  any other the search for it finds, follows it.
- Each fixed path has a deterministic check, with a latch-held
  uninterruptible part as in `test/ticket147.ts`, and a mutant that
  puts back the old order.

## Log

- 2026-12-31: filed from ticket 147's provider search (agent a823).
- 2026-12-31: Golem's release past `FIRST_START` added (the
  coordinator), and the ticket made the one rule for every provider.
  Next for agent a823, after ticket 147 lands and ticket 405's stage 2.
