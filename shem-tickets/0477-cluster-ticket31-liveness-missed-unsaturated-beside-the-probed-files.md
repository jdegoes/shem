---
id: 477
title: "Cluster: ticket31's liveness missed unsaturated, a run in this process never stopped, beside the other probed files"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-459
created: 2026-12-31
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-459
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
- 2027-01-01: seen again in ticket 457's T425-C1 Cluster suite (load 17,
  `/Users/john/.shem-test-failures/test-2027-01-01T08-56-54-342Z-wYts0t/ticket31.log`):
  three runs again on r0 holding, and seven `~fnrun/` counts kept. Their
  calls (a1, a12, a14, a19) had heard the result of their run on r1,
  the runner killed.
- 2027-01-01: cause found and fixed (agent-459), a code fault. A runner
  that dies right after the commit that saves the end of a function
  call's run, before the call's `Run` is answered, leaves the `Run` to
  be delivered again: the call runs again on the runner that takes its
  shard. Its caller, an actor's request, has heard the end and closed,
  and the actor dropped the later run's elements as answers of a
  request it no longer waits on (`ActorHost.receive`, `if (!o)
  return`), so nothing stopped the run. In ticket 27's app a run again
  holds until it is stopped, so it held, with its count of runs, until
  its runner stopped. ticket31's kill timing reaches this window only
  now and then, which is why it missed beside other files and not
  alone.
  - The fix (`src/shem-cluster.ts`, the actor entity's `deliver`): an
    element of a function call's run for a request the actor no longer
    waits on stops that run, an `Input` end to the call as a caller
    record stops a later run, handed over before the turn is saved, so
    a runner ending between the two stops it again when the element
    comes again. A run already over ignores the end.
  - `test/run-after-end.ts` (RAE1), new: `r1` kills itself right after
    the commit that saves a run's end (`T27_KILL_AFTER_END=1`, new in
    `ticket27-runner.ts`). Every run again on the runners still alive
    must be stopped, and no count of runs kept, within the settle gate.
    On main it failed: five runs again on r0 holding 30 s on, five
    counts kept, each of a call that heard its result from r1
    (`/Users/john/.tmp/agent-459/t477/fail-first-main.log`). With the
    fix it passed 5 of 5 through the runner, and once more after one
    no-verdict run, which led to its sparse extension (ticket 313's
    `extendWhileSparse`).
  - `test/run-after-end-mutants.mjs`, in Cluster's steps: mutant
    `stray-run-unstopped` (the stop not made) is caught ("a run again
    after its caller heard the end was not stopped"), failing exactly
    RAE1's liveness.
  - ticket31 passed 6 of 6 alone with the fix.
  - Found on the way, not this ticket's: ticket27 sometimes fails "Fwd
    aN.relay, not on r1, ended interrupted" for a call whose run was on
    a runner still alive, on main as well (1 of 10 runs with the fix
    disabled, `/Users/john/.tmp/agent-459/t477/ticket27-main-interrupted.log`).
    A trace with the fix showed the call's function entity on another
    runner than its run while the run went on, the actor hearing a later
    run and ending the request interrupted before any stop of the fix's
    (`t477/ticket27-stop-trace.log`, run 2). Ticket 499. A caller record
    (`CallHead`) that has heard its end drops a later run's answers the
    same way, unverified whether a run again reaches one: ticket 500.
