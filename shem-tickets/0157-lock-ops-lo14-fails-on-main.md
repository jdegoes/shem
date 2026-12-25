---
id: 157
title: "Cluster: lock-ops LO14 fails on main, a refresh that waited answered the shard gone"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: agent
created: 2026-12-25
updated: 2026-12-25
decisions: [439]
resolution: null
closed_by: null
---

## Problem

`code/shem-cluster/test/lock-ops.ts` LO14 states decision 439's law:
a refresh that waited for the file past the lease less the margin
keeps the shard it renewed, because it is confirmed from when its
transaction began. On main it fails now and then:

```text
not ok - LO14 a refresh that waited for the file past the lease ...
  AssertionError: a refresh that renewed the lock after waiting for the file left
  the shard answered , 6673 ms after the acquire
```

Ticket 113 found it while checking its law list: LO14 is the check it
counts for that law, so it must pass on main before 113 re-lands.

## Evidence

The failure folders under `/Users/john/.shem-test-failures` hold seven
LO14 failures, each answered empty, at these times after the acquire:

| Folder | Asked again |
| --- | --- |
| test-2026-12-16T21-07-01-903Z-AkEvje | 10,425 ms |
| test-2026-12-17T18-58-43-223Z-W2q2lf | 9,944 ms |
| test-2026-12-21T01-53-50-865Z-rhTyki | 6,049 ms |
| test-2026-12-21T02-03-39-435Z-KMtOsy | 6,310 ms |
| test-2026-12-25T06-16-00-836Z-UWMVUH | 6,545 ms |
| test-2026-12-25T09-30-50-218Z-0UTcwu | 12,845 ms |
| test-2026-12-25T10-29-41-168Z-sJfRWR | 6,673 ms |

The last one is main at 02c5f7b6 with ticket 113's new checks added
(LO23 and LO24, after LO14). It ran alone through the runner, at a
load average of about 6.

## Not yet known

Which of these is true: the check asks too late (it asks again past
the confirmation it means to test, its holders spawned slowly under
load), or the product answers a renewed shard gone. The check does not
print when the refresh that waited began, so the logs cannot tell
the two apart.

## Plan

1. Print the waiting refresh's begin time, from the lease keeping's
   trace hook, and the second ask's time against it.
2. If the check asks past its own window, judge against the measured
   begin time rather than the acquire. If the product is wrong, fix
   it, with a mutant that LO14 must catch.

## Note: the begin time, measured on ticket 113's parked branch

Ticket 113's branch `t113-B2` (decision 779) changed LO14 to print
when the refresh that waited began. It heard each refresh's `BEGIN` and
lock update through the `answered` hook. That version passed alone and
with two copies at once:

- began at 4,068 to 4,137 ms after the acquire;
- asked again 300 ms later (4,372 to 4,440 ms);
- the waiting refresh's window, its begin plus the lease less the
  margin, ended at 7,068 to 7,137 ms.

The waiting refresh begins once the 4 s holder lets go: about 4 s after
the acquire, plus the first holder's start. Four of the seven failures
above asked again at 9,944 ms or later. That is past any window a start
of under 3 s allows, so in those the check asks too late: main's LO14
spawns the second holder inside the window, and a process start takes
seconds under load. The three at 6,049 to 6,673 ms cannot be told apart
from their folders, since those hold no begin time (inference, not
measured on main's code).

The branch's change, not applied here: it starts the second holder
before the window opens (`holderOnCue`). It then judges the ask
against the measured begin, its controls failing if the ask falls
outside that window.

## Log

- 2026-12-25: filed from ticket 113's law list.
- 2026-12-25: note from ticket 113's parked branch: four of the seven
  re-asks at 9.9 s or later, the check asking too late. The fix waits.
