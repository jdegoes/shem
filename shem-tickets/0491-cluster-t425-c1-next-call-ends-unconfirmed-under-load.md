---
id: 491
title: "Cluster: T425-C1's next call ends Unconfirmed, not RunUnended, under load"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In a full Cluster `npm test` on 2027-01-01, T425-C1 (`test/ticket425.ts`)
failed in a way ticket 457's fix of its due time does not reach:

```text
AssertionError: the next call ended RunUnended: its reason (Unconfirmed)
```

The kept output is
`/Users/john/.shem-test-failures/test-2027-01-01T04-56-09-912Z-LpHmET/ticket425.log`.

The next call of the key ended `Unavailable` with reason `Unconfirmed`.
That is the caller's own mid-call bound (1 s here, the same as the run's),
which counts polls no runner answers. The run's entity answers
`RunUnended` one bound after the run was left. So under load a caller
whose polls go unanswered for a bound ends first, with the honest but
less specific reason. Inference, not shown: which of the two ends first
depends on how late the polls and the Attach are, not on a fault.

## Expected

The check says which answer the law requires when the caller's own bound
and the run's bound race, and judges that race by what it can observe,
not by which timer fires first. Either `Unconfirmed` is accepted when
the caller's polls went unanswered for a bound (the check then shows
that they did), or the caller's bound is set apart from the run's so
that the race cannot occur. No bound is raised to hide it.

## Log

- 2027-01-01: filed by agent-459 from ticket 457, whose T425-C1 fix
  (the due time judged by the bound or the Attach's own time) covers
  the "due within one bound" failures only.
