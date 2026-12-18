---
id: 105
title: "Cluster: the suite fails at its default width on a busy machine, and ADV66-1's absolute-form request gets no answer"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-18
updated: 2026-12-18
decisions: []
resolution: null
closed_by: null
---

## Problem

On 2026-12-18, `npm test` in code/shem-cluster, run alone at its default
width (28 on 32 cores), failed 17 to 24 files on main's code as well as on
ticket 32's branch. The A/B runs were done by ticket 32's lead, with base at
378ed35c's shem-cluster.ts. The load averages over 1 minute were 5.3 to
15.0, and the system's own sysmond, fseventsd and spotlightknowledged held
about 3.5 cores, with about 12k disk IOPS and no suite running. The
failures are timing controls and stalls, for example:

- LO12's control ("refreshes before the lapse answered"): a 1.5 s busy-wait,
  a 6 s holder process and 300 ms margins.
- ADV66-2: 40 cross-runner calls timed out at 90 s.
- The event loop stopped for 1906 ms, and SQ4 took 46 s.

Under the project's rule, a timing failure at load under 10 is a real
failure, so these checks are not sound as written.

At width 8 (2026-12-18, A/B over the 13 files that failed in a full
run, load 5.2 to 6.2), main's code failed ticket25, gates-derive (GD2),
store-busy (SB-4) and held-bound-http (HB-CH1). Ticket 32's branch failed
GD2 and SB-4. fseventsd was then at about 99% CPU with 52 GB resident.

held-bound-http failed in all 3 of 3 rounds on both main's code and
ticket 32's branch (width 8, load 4.55 to 8.61, 2026-12-18 21:15 to
21:28Z). A failure every time is not timing, so it is treated as a real
bug until shown otherwise.

ADV66-1 is a separate case: "absolute-form: no answer; bad host: no
answer", with 3 s per raw request. It has failed 9 times in
~/.shem-test-failures since 2026-12-16, always on the absolute-form request.
A failure that recurs in one case is more likely a real bug than timing.
That is an inference, not yet shown.

## Expected

- The suite passes alone at its default width on the development machine
  under ordinary background load.
- Each timing-dependent check measures what it claims without wall-clock
  margins that a busy machine breaks. No bound is raised and no sleep or
  retry is added to hide it: each check is redesigned, for example to use
  the runner's own clock or an ordering it can observe, or to state its
  load assumption and refuse to judge above it.
- ADV66-1's absolute-form case is explained: a Shem bug fixed with a check,
  or a test fault fixed.
- Why the machine shows 12k IOPS and about 3.5 cores of system daemons at
  rest is found. Candidate causes are kept failed-run directories under
  /private/tmp being indexed, or a runaway daemon.

## Done when

- `npm test` in code/shem-cluster passes alone at its default width three
  times in a row, with the load recorded.
- ADV66-1's and held-bound-http's causes are stated, with the fix commits.
