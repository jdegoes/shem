---
id: 544
title: "Golem: deploy-check's deploy fails when its agent listing's first page times out under load, so deploy-loads fails after every revision loaded"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: [1085]
resolution: null
closed_by: null
---

## Problem

Ticket 504's live row ran the deploy part on `/Users/john/.tmp/t504`
(e921e4fcf) under the suite lock, 12:46 to 13:13 on 2027-01-01.
`deploy-loads` failed after the deploy itself had done its work: both
components' revision 1 loaded before the deployment, the deployment was
current, both pools were there. Then:

```text
shem-golem deploy: shemgolem:effect-main: the listing of its agents
failed at page 1 (cursor none, the first, 0 agents listed before it),
so nothing is moved: The operation was aborted due to timeout
```

`deploy-check` exited 1 after 393 s. The server's RSS was 31 GiB by
then, and the same run's `cli-local-golem` hung (ticket 545). So this
is a fixed per-page timeout on the deploy's listing of agents to move,
failing under load, the same kind of bound decision 1085 replaced with
progress for the run's own listing (`scripts/run-agents.mjs`).
Inference, not shown: the page was slow, not lost.

Evidence: `/Users/john/.tmp/t126-logs/t504/live/deploy.out` (the
`deploy-loads` line) and its server log, `deploy-server.log.gz` there.

## Expected

The deploy's listing is judged by progress, as the run's is (decision
1085): a page answered in time or not is not the failure; a listing that
stops making progress is.

## Plan

- Find the listing's timeout in the deploy library
  (`scripts/deploy-lib.mjs` or `scripts/deploy.mjs`) and judge it by
  progress, with no fixed page bound, as `run-agents.mjs` does.
- Fail-first: a listing whose page answers late but answers must pass;
  one that never answers must fail in the listing's words.

## Done when

- The deploy's listing has no fixed page bound, with a check and its
  mutant.
- The deploy part passes `deploy-loads` in a live run.

## Log

- 2027-01-01: filed from ticket 504's live row, where it is not in
  504's reach (504 changed how a scratch copy is made, not the listing).
