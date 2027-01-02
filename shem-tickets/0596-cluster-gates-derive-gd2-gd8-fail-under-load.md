---
id: 596
title: "Cluster: gates-derive's GD2 and GD8 fail under load, not from a starved probe"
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

`test/gates-derive.ts` failed in two Cluster suites under load, before
ticket 593's change, and passed alone each time. No ticket held it.

- Agent a7ea's ticket 505 suite
  (`/Users/john/.tmp/agent-459/t505/suite/cluster-test.log`; failure
  output `~/.shem-test-failures/test-2027-01-01T19-21-05-356Z-VvUYgb/`):
  "GD2 ... on a file held 0.657 of the time the probe measured ρ 0.50
  over 236 samples, -5.1 σ off".
- Tickets 478, 554 and 310's suite
  (`/Users/john/.tmp/t127/evidence-593/suite-cluster-test.log`; failure
  output `~/.shem-test-failures/test-2027-01-02T03-07-31-692Z-KGgtBB/`):
  GD2, "on a file held 0.681 of the time the probe measured ρ 0.52 over
  227 samples, -5.2 σ off", and GD8, "the other held the file 0.151 of
  the time, not about 0.8 (0 holds said, ρ 0.00, 2000 ms)".

## Not ticket 593's

Ticket 593 is a probe too sparse for a verdict: too few samples at
high ρ. Neither failure is that:

- GD2 had 227 to 236 samples, plenty for its σ. The probe read ρ about
  5 σ below the occupancy the holder reported. Under load the holder,
  meant to hold the file 40% of the time, held it 66 to 68%. So the
  estimate is biased low under load, or the reported holds are wrong.
  Which one has not been read (unverified).
- In GD8 the test's own holder process said 0 holds in 2000 ms and held
  the file 15% of the time, not 80%. Its setup was never met. That is
  GD8's own stand-in starved by load, not the probe. A setup not met
  should be said as such (a harness error, no verdict), not as GD8
  failing.

## To do

- GD2: find where ρ loses its holds under load (the samples left
  uncounted, the probe's timers, or the holder's account of its holds),
  and fix the estimate or the check. Fail-first it by forcing the order
  that loses them.
- GD8: judge its holder's setup before the probe, by the holds it says,
  and say an unmet setup as a harness error by name.

## Log

- 2027-01-01: filed by agent a823, as the coordinator directed, from
  the two suites' kept output, read while working ticket 593.
