---
id: 556
title: "Cluster: group-crash's control finds over 5% of its timed workloads' runs not killed under load"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: [1092]
resolution: "fixed by ticket 310: group-crash's workloads are ordered, not timed, and each run not killed is judged by its own calls; the share bound is gone"
closed_by: agent-ae3e45c1ff0b4a32a
---

## Problem

Found by ticket 511's Cluster `npm run properties` (agent-a19f), run
under Cluster's lock on 2027-01-01. It ran beside core's suites and
another Golem run. `test/group-crash.ts` failed on its own control and
on nothing else:

```text
not ok - group crash: a process killed, or its disk failing, at each
  of its calls into node:sqlite, in each workload, leaves every
  answered write durable and every refused one absent
  the control: 22 of 412 runs of the timed workloads were not killed
```

(The check's name is one line in the output, wrapped here.)

Kept output:
`/Users/john/.shem-test-failures/properties-2027-01-01T22-44-26-991Z-eYOE6y/group-crash.log`.

The `timed` workloads (`held`, `interrupt`) make calls that depend on
the clock: tries while another process holds the lock, and interrupts
after a delay. So a run may make fewer calls than its kill point, and
then it is not killed. The control allows at most one run in 20
unkilled (`unkilled * 20 > timedRuns`). That is a count bound, and under
load it went over: 22 of 412, against the 20 allowed.

Ticket 511 added a read-only inspection route. It doesn't reach
node:sqlite's writes or group-crash's workloads.

## To do

- Judge each timed run by what it did, not by a share. A run not killed
  must have made fewer calls than its kill point, as the untimed
  workloads are already judged (`made < at`). It must also make the
  call being tested somewhere in the workload. Drop the 5% bound, and
  don't raise it.
- Fail-first: slow a timed workload's lock holder so that its runs make
  fewer calls. The old control must fail and the new one must pass,
  with every kill point reached at least once across the runs.

## Done when

- group-crash's control gives its verdict from each run's own calls,
  with no share bound, and passes beside a full suite.

## Log

- 2027-01-01: closed by ticket 310's landing (decision 1092), which was
  already on its branch when this was filed. group-crash no longer has
  timed workloads. Its holds and interrupts happen in order: the lock
  holder lets go after 1 or 2 refused tries, and each interrupt comes
  at a point the member reaches. The one-in-20 share bound is removed,
  not raised. Each run not killed is judged by its own calls: it must
  have made fewer calls than its kill point (`made < at`), as the
  untimed workloads were. Each hold and interrupt point must also be
  met in its workload's run with no fault (the coverage check), so
  every point is reached. The fail-first in ticket 310 stands: the
  ordered child with the old untold hooks fails the coverage, and the
  mutants `asked-untold` and `grouped-untold` are caught exactly.
  Slowing a holder can no longer lower a run's calls, since the calls
  no longer depend on the clock. Cluster's properties on 310's branch
  are that landing's verdict.
