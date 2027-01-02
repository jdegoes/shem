---
id: 603
title: "Cluster: the gates' probe commits on its samples, so ρ counts its own holds twice or not at all"
state: open
kind: test
area: [provider-cluster, tests]
assignee: agent-a823
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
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

## Log

- 2027-01-02: filed by agent a823 from ticket 596, as the coordinator
  directed, to be taken straight after 596 lands.
