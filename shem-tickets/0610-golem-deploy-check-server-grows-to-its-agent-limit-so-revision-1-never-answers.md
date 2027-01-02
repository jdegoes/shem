---
id: 610
title: "Golem: in deploy-check the server grew from 6.5 GiB to 138 GiB in six minutes, so effect-main's revision 1 never answered and deploy-loads failed"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 544's live row ran the deploy part at 7669ba189 under the suite
lock, from 01:15 to 01:53 EST on 2027-01-02, at a machine load near
250. `deploy-loads` failed. The cause was not the listing that 544
changes, because the deploy never got that far:

```text
deploy-loads: the deploy failed: the new cards' views not checked:
The operation was aborted due to timeout; ... deployment 1 is current,
its new revisions loaded before it; shemgolem:effect-other: revision 1
answered in 15191 ms; shemgolem:effect-main: revision 1 not answered
yet, 585 s in (... ShemReaper()/revision (stopped at its bound,
584673 ms))
```

After that the server stopped answering (`golem-server-unanswering`).
The peak RSS was 141 GiB, against 128 GiB usable for agents
(`golem-server-peak-rss`).

Here is the server's RSS, sampled every 10 s (`rss.log`):

- 06:20 UTC, when deploy-check's streams start: 6.5 GiB.
- 06:22: 45.9 GiB.
- 06:24: 79.3 GiB.
- 06:26: 138.3 GiB.
- 06:26 to 06:36: flat at 140 to 150 GiB.

The server's calls in the same minutes, from its log:

- `CreateWorker` ran at 200 to 700 a minute from 06:20 to 06:26, 3330
  in the whole run.
- `InterruptWorker` and `CancelInvocation` rose from 06:23, to 1192 and
  606 a minute.
- `GetActiveRoutesForDomain` ran at about 1550 a minute, one per
  routed HTTP request.

No agent listing appears among the top calls. Step 5's listing, the
part 544 changes, runs after every revision has answered. It never ran
here.

Earlier deploy parts grew far less in deploy-check:

- About 6 to 10 GiB up to about 20 GiB, in about 360 s (ticket 303's
  and 327's runs).
- Twice, 8.4 GiB up to 128 GiB in 484 s (ticket 425's l392 run).

Inference, not shown: the agents created at this rate stay resident,
presumably the routers of deploy-check's requests that load interrupts
and cancels. Golem then reaches its limit for agents, where it fails
or holds invocations that must grow (G60). That would explain why
effect-main's reaper never answered its revision call.

Evidence:

- `/Users/john/.tmp/agent-a19-logs/r544/g-deploy.log`, the part's
  output.
- `/Users/john/.tmp/agent-a19-logs/r544/deploy-server.log.gz`, the
  server's log.
- `/Users/john/.tmp/shem-golem-failed/2027-01-02T06-51-27-130Z-99083/`,
  which holds `rss.log`, `load.log` and `progress.log`.

## Expected

deploy-check's traffic during a deploy keeps the server near the size
it has had there before, about 20 GiB. A deploy's loads are answered
under load, or the deploy fails naming what stopped. No invocation
should be held past the memory limit that the check's own traffic
pushed the server to.

## Plan

- From the server log, count the agents created in 06:20 to 06:26 by
  type (routers, pool slots, inboxes), and find which ones are still
  alive at 06:26.
- Compare that with a deploy part whose deploy-check stayed near
  20 GiB.
- If deploy-check's requests leave agents resident once they are
  interrupted or cancelled, fix whatever leaves them there. If the
  growth is Golem's own, package it for John (a repro with
  diagnostics). Do not emulate around it.

## Done when

- The cause of the growth is shown from the logs, not inferred.
- A deploy part's deploy-check stays within Golem's limit for agents
  under load, or the Golem bug is packaged for John with a TODO ticket.

## Log

- 2027-01-02: filed from ticket 544's live row (agent-a19f).
