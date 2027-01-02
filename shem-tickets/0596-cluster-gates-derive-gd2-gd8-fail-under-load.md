---
id: 596
title: "Cluster: gates-derive's GD2 and GD8 fail under load, not from a starved probe"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-02
decisions: [1408]
resolution: fixed
closed_by: agent-a823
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

## Cause

GD2: the estimator's bias, not the holder's account. Each probe
sample's due time was traced against the holder's reported holds.
Under disk load (8 fsync writers) GD2 read low as in the suites (z
−1.2 to −3.1 over 10 runs), yet no sample read free inside a reported
hold and none read held outside one, and every slot was sampled. The
samples were right; where they fell was not independent of the holds.
The probe commits on the sample that finds the lock free, and its
commit holds the lock, under disk load 50 to 100 ms at `synchronous =
FULL`. The hold after the sample, in the rest of its slot, is where no
sample of that slot can fall. By order, with no load and the probe's
own commit held 60 ms: z −4.3, −1.6, −3.9 and −2.7, against −0.8 to
−0.5 at 0 ms. That gap, 0.04 to 0.09, matches the flights begun on a
free sample times half a slot each.

GD8: its holder had not started holding when the probe was judged (0
holds said at 2 s, under load). The file it judged was not the file
it set up.

## Fix

Decision 1408.

- ρ counts the probe's own holds, as any writer's: a runner's commit
  waits on them as on the others'. A commit's hold after the sample it
  answers, in that sample's slot, is counted as held, `r` (`derive`;
  the probe says it with each commit). By order (GD11: the probe's
  commits held 60 ms, 25 ms slots, 20 s): z +0.9, +0.9, +0.8 and +1.9,
  so r over-corrects by about +0.013. Under disk load GD2 reads z +1.5
  to +2.5, about +0.04. Inferred, not proved by order: a writer that
  wanted the lock during the probe's hold is moved, not removed, so a
  later slot's sample counts it where it now is, while this slot's
  sample counted it where it would have been. Ticket 603 removes the
  cause: samples that are pure asks, and commits on their own
  schedule.
- GD11 is that check by order, at 4σ. Its mutant, `own-hold-unsampled`
  (r left out), fails it.
- GD2's bound, E, is checked against the holder's account, E at the
  top of the held fraction's 4σ band, not a fixed 1 s. With r counted,
  E under disk load is 1.3 to 1.9 s, as the file's holds imply.
- GD8's holder proves its setup before the probe starts: 10 holds said,
  and a duty of 0.7 to 0.9 over them. A setup not met, then or at the
  end, is "HARNESS ERROR, no verdict: setup not met: …", by name.
  By order: a holder 3 s late passes; the same holder without the proof
  gives "setup not met: … 0 holds said, ρ 0.00, 2002 ms", the suite's
  failure; a holder that never holds gives "said 0 holds in 30 s".

## Log

- 2027-01-01: filed by agent a823, as the coordinator directed, from
  the two suites' kept output, read while working ticket 593.
- 2027-01-02: closed by agent a823. Ticket 603 filed for the exact
  cure.
