---
id: 603
title: "Cluster: the gates' probe commits on its samples, so ρ counts its own holds twice or not at all"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-a823
created: 2027-01-02
updated: 2027-01-02
decisions: [1410]
resolution: fixed
closed_by: agent-a823
---

## Problem

`test/gates.ts`'s probe makes its own commit at the sample that finds
the lock free, and on its flight's retries and its samples' asks. So
what the probe does depends on where a slot's sample fell. Ticket 596
showed what that costs, by order: with the probe's own commits held
60 ms and nothing counting them, ρ read 0.04 to 0.09 low (z −1.6 to
−4.3). The hold made after a sample, in the rest of its slot, is where
none of that slot's samples can fall.

Ticket 596 counts that hold as held (`r`). That over-corrects: by
order, +0.013 (GD11, z +0.8 to +1.9), and under disk load about +0.04
(GD2, z +1.5 to +2.5). Inferred, not proved by order: another writer
that wanted the lock during the probe's hold is moved, not removed.
It holds after the probe's commit, and a later slot's sample counts
it where it now is, while this slot's sample counted it where it
would have been. The probe cannot know the other's schedule, so no
count of its own holds is exact.

It also holds GD8's no verdict under CPU load, from ticket 596's
landing rows (gates-derive through the runner beside a website build,
2027-01-02). By its own rule (decision 1170), GD8 gave no verdict: its
floors, the probe's own hold over its share, stayed at 1000 ms, its
own holds about 100 ms even at `synchronous = off`, and it took 62
effective samples of the 725 a verdict needed. It passed on the rerun
at load 50, and twice before. The floor is set by the probe's own
commits, which this ticket takes off the samples. Log:
`code/shem-cluster/evidence/ticket-603/gd8-no-verdict-under-load.log.gz`.

## To do

- Make the samples pure asks: `begin immediate`, then at once a
  rollback, with no write and no fsync, so a sample changes nothing it
  measures.
- Put the probe's commits (its flights, which measure a commit's wait)
  on a schedule of their own, independent of the samples.
- Rework GD3, GD6 and GD10 to the new asking, not keeping the old
  shape.
- By order: GD11 (the probe's own commits held 60 ms) with its bias at
  0 within σ. If it is, remove `r`.
- Acceptance: GD8 gives a verdict under CPU load once the samples are
  pure asks. If this ticket does not cure it, GD8's no verdict gets a
  ticket of its own then.

## Fix

Decision 1410. `test/gates.ts`'s probe is two child processes.

- The sampler: one ask in each slot, at a time uniform over it, with
  no busy timeout, and a rollback at once if it took the lock. Nothing
  is written. Its shortest slot is its spin over its share.
- The committer: the probe's own commits, one at a time uniform in
  each of its slots, skipped while one is in flight, asked for every
  2 ms until taken, saying it waits beside the file (`Turn`). Its slot
  is at least the sampler's and `H / (PROBE_SHARE (1 − ρ))`, starting
  at `slot` until `H` is measured. Its commits go to `derive` at
  weight 0: their waits and holds, no sample of the lock's state.
- `r` is removed: GD11's bias is 0 within σ. By order, z −0.0, +0.4,
  −0.9, +0.4, +1.7 and −0.0 (mean +0.27), the probe's own holds 0.02
  to 0.07 of the window.
- GD3 judges the committer's commits by their own asks alone, and
  runs until 10 are judged, by progress, giving up once none has come
  for a committer slot and the lease: at about one commit a second,
  10 s gave 6 in one run. GD10's
  synthetic flights are a commit's asks, none a sample's. GD6 also
  checks the commits are not placed by the samples (1 to 2 of 111 to
  160 within 1 ms after a sample, 9 to 11 allowed). GD11's setup takes
  the held fraction as it is now, the other's 0.4 plus the probe's
  own, at least 0.02.
- Mutants: `own-hold-unsampled` goes with `r`. `sample-commits`
  makes a sample that finds the lock free commit and hold it 20 ms,
  caught by GD11. The probe's `ownHeld` counts its free asks' time
  too, so the held fraction GD2 and GD11 check against is every
  holder's.

Runs, with no added load: GD2 z −0.2, −0.9, −0.1, +0.7; GD6 z +0.7,
−0.8; GD3 and GD8 pass. Under disk load (8 fsync writers) GD2 z +0.8,
−0.1, +1.3, against +1.5 to +2.5 with `r`.

Acceptance, GD8 under CPU load (64 busy processes): main's probe gave
no verdict 3 of 3, its floors 476 to 643 ms. 603's gave a verdict 5 of
6 (in 6 to 48 s). The sixth gave no verdict with floors 125 to 316 ms,
the sampler's spin over its share under timers about 30 ms late, a
cause of its own: ticket 608. Logs in
`code/shem-cluster/evidence/ticket-603/`: `runs2.log.gz` and
`runs3.log.gz`.

## Log

- 2027-01-02: filed by agent a823 from ticket 596, as the coordinator
  directed, to be taken straight after 596 lands.
- 2027-01-02: GD8's no verdict under CPU load added as an acceptance
  case, with its log, as the coordinator directed.
- 2027-01-02: closed by agent a823: pure-ask samples and commits on
  their own schedule, `r` removed; GD8's remaining no verdict under
  CPU load filed as ticket 608.
