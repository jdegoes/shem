---
id: 170
title: "Cluster: a function's run again is numbered as the run it replaced, so its receiver hears two runs spliced and the call never ends"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-26
updated: 2026-12-27
decisions: []
resolution: null
closed_by: null
---

## Problem

High priority: a correctness bug, ticket 27's guarantee broken.

A function call whose runner dies mid-run runs again elsewhere, and
each run is numbered by the call's own count (`~fnrun/<entity>`,
`shem-cluster/src/shem-cluster.ts`, `begin`, about line 1740). Its
receiver passes on the first run it hears, and hears a later run as
interruption, then stops it (ticket 27). Here a run again was numbered
the same as the run it replaced. The receiver took it for the run it
was already hearing, and passed on its elements after the first run's.
It never stopped it, and the call never ended.

Seen in Cluster's `ticket31`, at ticket 118's last-stage landing
verdict (2026-12-26, about 15:34), on a loaded machine. The stage's
change cannot reach this path on Cluster (it touched only actor-to-actor
invokes and a gate that is always open on Cluster). The saved state is
in `/Users/john/.tmp/t126-logs/k-ticket31-hang/` on John's machine:

- `t27.db`, the store;
- `runs.db`, the test's record of every run;
- `r1.log` and `r2.log`, the two child runners' logs.

What the state shows, for calls `a6`, `a17` and `a21` (the other 21
settled):

- Each calling actor's snapshot has heard one run, run 1, elements 1
  to 6: its `seen` ids are `…#r1#1` to `…#r1#6`.
- The last element in its outbox is the run again's, `r0:<run>:6`,
  from this process (`r0`). The original ran on a child: `runs.db`
  has `a6` and `a21` left `running` on `r1` (killed), and `a17` ended
  on `r1`.
- The calls' counts, `~fnrun/…`, are `1` for `a6` and `a21`, and `2`
  for `a17`. For `a6` and `a21` the run again would have written `2`
  had it read the original's count, so it read none.
- Each call keeps `~fnrun/` and `~read/` keys that never leave.

So the caller most likely heard the original's first elements, then
the run again's later ones: two runs spliced. What the caller heard
was not saved, since the test was killed before it printed.

The likely cause was found by reading the code (ticket 123's agent,
2026-12-26). No test shows it yet:

- In `begin()` (about line 1745) the run's count is written with
  `gate.issue(store.save(countKey, String(r)))`. That write can be
  refused, by `Fenced` or by the 15 s busy stall that `r1.log` shows
  (`stalled: the store's file stayed busy for 15000 ms`).
- The run's elements go out once `writesBefore()` finishes.
  `writesBefore()` waits for the writes in flight to complete, but
  ignores whether they were refused.
- So a run whose count write was refused still sends its elements,
  numbered `r`. When its runner dies, the next runner reads the old
  count and numbers its run again `r` too.

A second suspicion is ruled out: a count read from a cache left stale
by a shard move (`storeOf`, about line 761). No read cache survives a
takeover.

The gap may exist on other providers too. Wherever a function's run
count is written before its elements are sent, a refusal of that write
must stop the sends. The fix belongs on every provider with the gap.

### The test's own gate never ended it

`ticket31` wraps its body in `within(body, () => gauge.gate(180_000,
K_ALL))`, whose ceiling is about 750 s. It ran for 37 minutes and was
killed by hand. Its in-process runner was still writing turns at
16:08, so the body was most likely stuck in `Scope.close(scope, …)`
of that runner. A scope's close cannot be interrupted, so `within`'s
interrupt of the timed-out body never completes, and the test never
reaches its report or `process.exit`. This too is inferred.
`test/gates.ts`'s `within` (about line 483) forks the body as a child,
and a fiber waits for its children before it ends. The same holds
for every test that closes a runner's scope inside `within`.

Ticket 169 is why the test runner did not catch the hang either.

## Expected

- A run again is always numbered past every run of its call that may
  have sent anything, so its receiver hears one run, or interruption,
  never two spliced. Its later run is stopped.
- A test past its gate ends with its report, whatever its runner's
  close does.

## Plan

1. Reproduce:
   - ticket31 alone on main, and under load, with the store's
     occupancy near saturation (ρ about 0.9);
   - a focused test that refuses a run's count write (`Fenced`, or a
     store held busy past the stall), then kills its runner once an
     element is out.
2. Confirm the cause from that test, and check every provider for the
   same gap: memory, SQLite, Cloudflare and Golem.
3. Fix it, so that no element of a run goes out unless its count is
   written. Add mutants: a count write whose refusal is ignored, and a
   count written after the first element is sent.
4. Bound the test's close: close the runner's scope outside `within`'s
   child, with its own gate, or make the report independent of it.

## Done when

- `ticket31`, `ticket27` and `ticket27-end` pass alone and under load
  on Cluster, and leave Cluster's known-fail list, or stay on it only
  for liveness, never for this safety check.
- A test past its gate always prints its report and exits.
- The mutants are caught by their checks, in their own words.

## Log

- 2026-12-26: core's part found and fixed in ticket 118's F1 (decision
  811, branch `t118-f1`, landing with F1). `LocalSystem`'s numbered
  resend sent the call at once and saved the count of runs after it,
  only logging a refusal. The focused check FT8 (`test/function-table.ts`,
  memory-durable and SQLite) failed on F1's tree with "2 !== 1": the call
  ran again while the store refused the count. The resend now saves
  first and sends nothing on a refusal (mutant
  `resend-despite-refusal`). Cluster's count write in `begin()` is left
  to ticket 123's agent, after 123 lands.
- 2026-12-27: Cluster's part fixed (decision 821). In `begin()` a
  numbered run's sends now wait for its count write and are given up if
  it is refused, the run stopped and its `Run` left unanswered for the
  next runner. The focused check RC1 (`test/run-count.ts`) holds the
  count write pending, refuses it once the run's first send is parked
  for it (no clock decides), and requires no send, the run's end, and
  one run again heard whole; mutants `send-before-count` (a count
  written after the first element is sent) and `refusal-ignored` (a
  refusal ignored) are each caught in its words. Audited per decision 391: Cloudflare's
  `fnStart` awaits its count's put before the run starts, and Golem has
  no run again. Plan step 4 done too: `within` (`test/gates.ts`) runs
  its step detached, so a step that cannot be interrupted no longer
  holds the gate; reproduced first (a gate over an uninterruptible step
  never returned), now checked by GC1 (`test/gates-close.ts`, mutant
  `step-as-child`). Still open here: ticket31, ticket27 and
  ticket27-end passing under load, judged by the full runs.
- 2026-12-27: the exact sets of its two mutant batches (ticket 171's
  judge), recorded from a locked run of this commit rebased onto main
  26fd5c7e (59a3a6cf): run-count's `send-before-count` and
  `refusal-ignored` each fail exactly RC1, gates-close's `step-as-child`
  exactly GC1; pasted into `test/run-count-mutants.mjs` and
  `test/gates-close-mutants.mjs`.
- 2026-12-27: f170e (the landing verdict, on e71c43d9) held on
  fencing, its control ("c resumed before p applied b1"): c's 20 s
  stall, sized from a round timed at load, lasted 9.9 s. The tree's,
  not this ticket's (no fencing file changed here): ticket 186, and
  fencing listed among Cluster's known failures until it is fixed.
- 2026-12-27: f170f (on bf37098a) held on gates-hang, its control
  ("on a free file the gate was 2024 ms, not about its base"): ticket
  183's known fault, read from the probe before `within` runs. Ruled
  by the coordinator: in the suite run gates-hang is judged by the
  known-fail rule (under 183); after the suite, in the same locked
  verdict, it runs alone on the landing HEAD and must pass outright,
  since its checks after the control are the only hang test of
  `within`, which this ticket changes.
