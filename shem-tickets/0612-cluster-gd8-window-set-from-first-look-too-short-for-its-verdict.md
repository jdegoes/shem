---
id: 612
title: "Cluster: GD8's window, set from its first look, was 7.3 s where the samples its verdict needed could not fit, so it gave no verdict"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-a823
created: 2027-01-02
updated: 2027-01-02
decisions: [1417]
resolution: fixed
closed_by: agent-a823
---

## Problem

GD8's control failed unmutated in ticket 584's Cluster `npm test`. The
run was at 8702747f5, under Cluster's lock, on 2027-01-02 at about
01:40 EST, with the machine's load near 250. That tree predates ticket
603's probe: e2d5e4a5a is not an ancestor of it. Here is the output:

```text
not ok - cluster gates-derive control: GD8 failed unmutated: ...
no verdict: by the deadline, 7274 ms, the probe had 177 effective
samples of the 228 a verdict needs at ρ 0.81, and its floors, its own
cost over its share (10%: median 44 ms, lowest 37 ms, highest 44 ms),
let it take at most 174 (the probe's own holds 1.8% of the lock's
time, moving E 6.8% (its share 10%), its slots down to 30 ms)
```

This is not ticket 608's cause. 608's floors are the sampler's spin,
125 to 316 ms, inside GD8's 55 s. Here the floors were 37 to 44 ms.
The window, though, was only 7.3 s, and at those floors it allowed at
most 174 samples of the 228 needed.

In `test/gates-derive.ts`, at that base and on main alike, the window
is `Math.min(n0 * slot, 55_000)`. Here `slot` is 1 s and `n0` is
`needed(rho0)`, with ρ read at the top of its 2σ band at the first
look, 2 s in. The claim is that the probe gives a verdict where its
1 s slots could not. So a 7274 ms window means the first look's ρ
asked for about 7 samples. ρ then read 0.81, which needs 228.

Inference, not shown: the first look read ρ low, or read it from too
few effective samples, and the window was fixed from that reading.

Evidence: `/Users/john/.tmp/agent-a19-logs/r584/l-cl-test.log` (the
GD8 lines), and the batch's logs under
`/Users/john/.tmp/cluster-gates-derive-mutants-*` from that run.

## Questions

- Where does the 7.3 s window come from when GD8's is 55 s? What did
  the first look read (ρ, its effective samples, `n0`)?
- May the probe's caller, a gate user, set a window too short for the
  samples that a verdict needs at the ρ then read? Should the window be
  judged again as ρ moves, or should such a window be refused by name
  rather than ending in "no verdict"?

## Done when

- The first look's reading behind a short window is shown from a run's
  own lines.
- Either GD8's window can no longer be set shorter than its verdict
  needs at the ρ it reads, or a window that is too short fails by name
  as the caller's mistake. In both cases there is a check and its
  mutant.

## Cause

The window was not 7.3 s. At 8702747f5, as on main, `samplesNeeded`
starts at 10 and the deadline is `Math.min(n0 * 1000, 55_000)`, so no
deadline is under 10 s. GD8's loop runs while `gauge.sparse()` and
the deadline has not passed, so a loop that ended at 7274 ms ended on
a verdict. GD8 then asked `gauge.sparse()` again for its judgement,
and that read found no verdict. The probe's verdict depends on time as
well as samples: `derive` reads the commits' rate from the log over
the time elapsed, and the commit in flight. At the band's edge (177
effective samples, the floors letting it take 174) a frame written or
a few ms of descheduling, at load 250, moves it. The message said "by
the deadline" of a loop that had not reached it.

The first look's reading is not on the run's lines, but the 10 s
minimum rules out the `n0` of about 7 that a 7.3 s window would need.
The frozen-window cause was an inference: this ticket's, marked as
such, and the coordinator's, from it. A low first look planted by
order (the holder letting the file go for the probe's first 2.5 s)
gave a verdict at 2 s, 3 of 3: at ρ near 0, 10 samples suffice, and
the band's top keeps the window long while the samples are few.
Evidence: `code/shem-cluster/evidence/ticket-612/low-first-look.log.gz`.

## Fix

GD8 reads the verdict once each time round its loop and judges that
reading, never asking the probe again (decision 1417). The no-verdict
message names the deadline and the time in.

By order, GD13: GD8's body with its gauge saying sparse again as soon
as it has given a verdict. Unfixed, it gave 612's failure 3 of 3 ("no
verdict: by the deadline, 6768 ms", 4436 ms), at load 52 to 76
(`evidence/ticket-612/fail-first.log.gz`). Its mutant
`verdict-reread` puts the second read back.

## Log

- 2027-01-02: filed from ticket 584's Cluster suite (agent-a19f).
- 2027-01-02: closed by agent a823 (decision 1417). The coordinator
  dropped the window that follows ρ with the cause it rested on; no
  ticket.
- 2027-01-02: the frozen-window cause was agent a19f's marked
  inference and the coordinator's, from it; the 10 s minimum deadline
  ruled it out. The first batch after the fix failed two mutants
  outside their sets, which 612 does not reach (tickets 621 and 622,
  filed before the rerun).
