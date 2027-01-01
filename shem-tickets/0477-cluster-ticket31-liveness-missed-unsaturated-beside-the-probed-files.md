---
id: 477
title: "Cluster: ticket31's liveness missed unsaturated, a run in this process never stopped, beside the other probed files"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 455's measurement at width 9 (the nine files with a storage
probe together, under Cluster's lock, at 173dfb55f, load 18 to 23),
`test/ticket31.ts` missed its liveness gate with the store unsaturated
(ρ 0.33):

```text
not ok - ticket 31: a receiver's runner killed right after saving the
  interruption it heard (a later run), before the run's stop is sent,
  still hears one run or interruption, never two runs spliced:
  liveness or a control (gates: base + k × 837 ms + hops × 1142 ms;
  liveness: missed at ρ 0.33, h 26.3 ms, C 38.0 commits/s, Q 798 ms,
  E 837 ms a commit; the probe's own holds 2.4% of the lock's time,
  moving E 3.6% (its share 10%), its slots down to 30 ms)
  AssertionError: runs in this process neither ended nor stopped 33 s
  after every call ended: r0:df353f9b holding
  runs again in this process not stopped: r0:df353f9b holding
  33 s after every call ended, the store keeps 1 key(s) of function
  calls:
  ~fnrun/t27fwd/arg:{"k":"a6"}|d2597076-6c93-5230-dd3c-b7529ee0cdb8
```

(The output's lines are wrapped here; each is one line in the log.)

The log is `/Users/john/.tmp/agent-459/t455/w9.log`.

Run alone it passed six times in a row, three on main with ticket 465
(173dfb55f) and three without (3b884f0ee), each under Cluster's lock
(ρ 0.49 to 0.72), so it is not known to be ticket 465's. Unverified:
what beside it made the run hold on.

## Expected

A run in this process ends or stops within the liveness gate once every
call has ended, whatever runs beside it, or the check says why it could
not judge.

## Plan

- Reproduce beside the other probed files (width 9), with the run's own
  trace, and find what held `r0`'s run.

## Done when

- The cause is shown by a test that fails on main, and the fix makes it
  pass, with a mutant caught.

## Log

- 2026-12-31: filed from ticket 455's measurement (agent-459). Ranked
  after ticket 476.
