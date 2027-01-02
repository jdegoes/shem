---
id: 545
title: "Golem: cli-local-golem printed no line for 4 minutes in the deploy part and was stopped as hung"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-aaa7914e7a311b36e
---

## Problem

In ticket 504's live row (the deploy part on `/Users/john/.tmp/t504`,
e921e4fcf, 2027-01-01 12:46 to 13:13), `scripts/cli-local-golem.mjs`
printed nothing after it started:

```text
not ok - cli-local-golem: no progress for 4 min (no ok, not ok or #
line since 2027-01-01T18:07:06.814Z): stopped as hung
# cli-local-golem's last lines:
# | (none)
```

The server was still working (its last log lines are invocations
stored at 18:11:06), and its RSS went from 35.9 GiB to 38.2 GiB over
the check's 242 s. The same run's deploy-check also failed, on an agent
listing's timeout (ticket 544). Whether this check hangs, or was only
slow under load with no line to show progress, is not known: it printed
no line at all, so the run cannot tell.

Evidence: `/Users/john/.tmp/t126-logs/t504/live/deploy.out` (near line
9032) and `deploy-server.log.gz` there.

## Expected

The check says what it is waiting on as it goes, so a slow step shows
progress and a stuck one names itself, and it either passes or fails in
its own words.

## Plan

- Read the server log for what its commands were doing after 18:07.
- Give each of its steps a progress line, so the runner's hang guard
  judges it by progress.
- Reproduce it alone, and under load.

## Done when

- The cause is named, fixed or filed (Golem's, with a repro, if it is
  Golem's), and the deploy part passes `cli-local-golem` in a live run.

## Log

- 2027-01-01: filed from ticket 504's live row, where it is not in
  504's reach (cli-local-golem makes no scratch copy).
- 2027-01-01: fail-first (`t126-logs/t545/ff`): main's check was stopped
  as hung at 1 minute's silence; the new one said each command's start
  and end, no silence near a minute. Each golem-local command took 21
  to 26 s, nearly all of it a deploy of the unchanged app (21.9 s),
  filed as ticket 558. Its CLI-GLS1 failed there only because both
  checks shared one server and its fixed key (`counter {"start":1}`
  answered 5, main's copy having added 2 first). GLS1's counter keys
  are now unique to the run (the coordinator). Its live row is the new
  check alone on a fresh server (`t126-logs/t545/alone`).
- 2027-01-01: the live row passed, 22:27:55 to 22:33:20 under the suite
  lock: CLI-GLS1, GLS2 and GLS3 ok, each command's start and end said.
  Closed. The redeploy on every command stays with ticket 558.
