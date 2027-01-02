---
id: 612
title: "Cluster: GD8's window, set from its first look, was 7.3 s where the samples its verdict needed could not fit, so it gave no verdict"
state: open
kind: test
area: [provider-cluster, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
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

## Log

- 2027-01-02: filed from ticket 584's Cluster suite (agent-a19f).
