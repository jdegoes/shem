---
id: 634
title: "Golem: live checks with a wall bound on Golem's own pace, below what the code allows (ticket 628's census)"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: [1426]
resolution: null
closed_by: null
---

## Problem

Ticket 628's census of timer sites (decision 1426) found wall bounds
that assume nothing about a timer. They bound Golem's own pace, such as
a start, a finish or a CLI spawn, and some sit below what the code
itself allows (for example FIRST_START, 60 s). Under load they can fail
right code. They are ticket 494's class, bounds net of creation, not
628's. From the census
(`code/shem-golem/evidence/ticket-628/census.txt`):

- `deletion-replay.mjs:278`: DR-1 races its answer against a fixed
  60 s from the release (the shape 566 fixed in DR-10).
- `rerun-once.mjs:157`: FINISH_WITHIN 5 s for the worker's invocation
  to finish.
- `leases.mjs:359`: FINISHED 15 s for `AgentInvocationFinished`.
- `old-agents.mjs:487`: 30 s for the busy agent to show Running.
- `router-checks.mjs:479`: a raw 10 s for the later call. Also `:511`:
  settle-or-throw at 10 s on a shared metric.
- `cancel.mjs:42`: about 10 s of looks for the hang to be served.
- `deploys.mjs:959` and `:1006`: 30 s for a call's start and a new
  agent, below FIRST_START.
- `http-receipts.mjs:166`: about 10 s for a function call to start.
- `pool-inbox-deleted.mjs:158`: 15 s for the ShemLog write.
- `deploy-check.mjs:368`: `ms <= 1500` over a `golem agent invoke`
  CLI spawn.
- `timers-pending.mjs:138-143`: `replay <= 750 ms` timed over two CLI
  spawns.
- `fn-cancel.mjs:239`: a 5 s wall cut over the worker's read, the run's
  end and the relay.

## Plan

By decision 1426's rule: fix each one when it first fails under load,
naming that failure, as a part of this ticket. Judge it by its own
agents' progress (`untilOwn`, `ownSignal`), or make it a hang guard
where the claim is not about speed. One seen failing before then gets
its part at once.

## No failure seen (2027-01-02)

None of the bounds listed above has failed in what was searched, so
none is fixed yet, by decision 1426. The ticket stays open as the list.

- **Where:** every folder of `~/.shem-test-failures`, every evidence
  folder in the repository (plain and gzipped), the open tickets, and
  the 3,509 logs written under `~/.tmp` on 2027-01-02.
- **What:** each site's own failure words, read at the census's commit
  (ea9aeafc2), and its check's `not ok` line. The patterns and hits
  are in `code/shem-golem/evidence/ticket-634/search.txt`.
- **Hits:** every hit was elsewhere. `not ok - DR-1` matched only DR-10
  and DR-12, in clock-405's planted-mutant runs. The one nearby live
  failure, `deploy-disconnect-prompt` (`evidence/final/`), is deploy-
  check's `PROMPT` bound (1,000 ms), not the `EXISTING` bound (1,500 ms)
  listed here. Open ticket 129 holds that bound's failures. The one in
  `evidence/final/` (2026-12-13, audit 6's round 2) was on the flat
  1,000 ms bound, before decision 681 made it the watch's gap in force
  plus `PROMPT` plus the lag. 628's census has no line for it: it is a
  bound on measured times, not a timer site. No
  `deploy-existing-unheld`, rerun-once "nor within", LS-6, old-agents,
  router-checks, cancel, DG7, DG10, http-receipts, pool-inbox-deleted,
  timers-pending or input-read-failed failure was found.

When one fails, it gets its part here, as the plan says, judged by its
agents' progress or as a bound net of creation (ticket 494).

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e from ticket 628's
  census.
- 2027-01-02: agent-459: searched for a failure of each listed bound;
  none found, so none fixed. The ticket stays open as the list.
