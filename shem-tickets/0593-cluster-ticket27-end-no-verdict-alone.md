---
id: 593
title: "Cluster: ticket27-end gives no verdict (its probe too sparse), alone and in full runs"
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

Ticket 313 (closed, decision 867) made a too-sparse probe densify, and
said that a crash test still failing on "no verdict" is a new ticket.
`test/ticket27-end.ts` still fails on it:

- In Cluster's npm test on tickets 478, 554 and 310's branch
  (`ticket-554-310-478`, 2027-01-01 21:07): "liveness: no verdict, probe
  too sparse: 186 samples put the bound a commit between 1536 ms and
  3107 ms (ρ's 2σ band), not known to a factor of 2".
- Alone through the runner, right after it (22:20): "198 samples put the
  bound a commit between 191 ms and 392 ms (ρ's 2σ band), not known to a
  factor of 2 (ρ 0.88, h 16.8 ms, C 59.7 commits/s, Q 105 ms, E 245 ms a
  commit); the probe's own holds 0.7% of the lock's time, moving E 5.7%
  (its share 10%), its slots down to 30 ms".
- In agent a7ea's ticket 505 suite, with the same words (the
  coordinator's report).
- In ticket 478's npm test the same day ("169 samples ... between 1271
  ms and 3212 ms"). There it passed alone (2/2).

Alone, the probe reached its 30 ms slots and 198 samples, and still gave
no verdict. At ρ 0.88 the band is wider than a factor of 2.

## To do

- Find why the probe's samples do not place the bound at high ρ, alone,
  and make it give a verdict there (more samples, or a span long enough
  for them), without widening what it judges.
- Its safety verdict stands, as 313 kept it.

## Logs

- The branch's npm test:
  `/Users/john/.tmp/t127/evidence-593/suite-cluster-test.log`.
- Alone: `/Users/john/.tmp/t127/evidence-593/alone-ticket27-end.log`.
