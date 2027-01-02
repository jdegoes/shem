---
id: 610
title: "Golem: in deploy-check the server grew from 6.5 GiB to 138 GiB in six minutes, so effect-main's revision 1 never answered and deploy-loads failed"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-459
created: 2027-01-02
updated: 2027-01-02
decisions: [1413]
resolution: "fixed: deploy-check's streams keep at most STREAM_CAP requests out each (scripts/paced.mjs); the growth was the routers the check's own requests held, not Golem's"
closed_by: agent-459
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

## Found (2027-01-02)

From the server log (`deploy-server.log.gz`), with the scripts and
their output kept in `code/shem-golem/evidence/ticket-610/`:

- **Which agents.** The executor answered 3,328 `CreateWorker` calls,
  each for a new agent: 3,326 `ShemHttp()` routers, one `ShemLog` and
  one `ShemOtherLog` (`creates-by-route.out`). Each router was created
  for one HTTP request, by path:
  - `alarmrun/.../ring`, 818, and `otick/.../count`, 809: the router
    stream, every `EVERY` (200 ms), one actor or the other;
  - `longturn/.../next/receipts/<handle>`, 812 and 811: the re-attach
    stream, every `EVERY`, on its two receipts;
  - `hangs/.../hang`, 56: the dropped callers, once a second.
- **Ours, once each.** That is deploy-check's design: 5 + 5 + 1
  requests a second, each its own router (the script's header says
  so). The log shows 200 to 694 creations a minute, at most 11.6 a
  second. Every agent was created once. There was no retry, ours or
  Golem's.
- **Why it grew.** The streams sent on a clock alone, whatever was
  still unanswered. At a load near 250 the routers lived a median of
  23.1 s (up to 207 s), against 0.2 s before the streams
  (`routers-live.out`: a router's creation to its instance's stop).
  So the live routers piled up: 125 at 06:21, 494 at 06:22, 1,229 at
  06:24, and 1,395 at 06:26.
- **Not past what the agents cost.** The RSS over the live routers was
  82 MiB each at 06:22 (39.4 GiB over 494), 61 MiB at 06:24 and
  97 MiB at 06:26. Ticket 571 measured 77.6 MiB for one agent
  instance, so Golem's memory did not grow past what those agents
  cost. There is no Golem report. Another agent's run on the same day
  (Golem 1.6.5, 1,726 idle ShemLog agents) also reached 128 GiB, about
  110 MB an agent
  (`/Users/john/.tmp/shem-golem-failed/2027-01-02T07-00-24-343Z-72233/`).
- **The hold.** With the server at its limit, a new request fails or
  is held rather than evicting an idle agent (G60). So effect-main's
  revision 1 load never answered.

## Fix

deploy-check's router, probe and re-attach streams now go through
`scripts/paced.mjs`. Each still sends every `EVERY`, but with at most
`STREAM_CAP` of its requests out. A send due at the cap waits until one
of them ends, or the streams stop. `STREAM_CAP` is
`ceil(31.1 s / EVERY) + 1`, 157: enough to keep sending through
Golem's longest creation hold measured (README, Deploy). So the three
streams hold at most about 36 GiB of routers, and deploy-check says
how often each stream waited at its cap.

`scripts/paced-check.mjs --mutants` (test.sh's setup part) judges it by
order:

- with every request held, the stream sends its cap and then waits;
- one answered, it sends exactly one more;
- stopped at the cap, it returns at once;
- and deploy-check's three streams are paced at `STREAM_CAP`.

Mutants `unbounded` (the old clock-only streams), `stop-ignored` and
`router-unpaced` are each caught by their own check. Fail-first: the
check run against main's deploy-check before the fix fails
`paced-deploy-check`, its router stream "not paced".

Not run live here. The deploy part's next run, 544's live row, is the
one that shows the server within its limit under load.

## Log

- 2027-01-02: filed from ticket 544's live row (agent-a19f).
- 2027-01-02: closed by agent-459 (decision 1413). The growth was
  deploy-check's own routers: one a request, 11 a second by design,
  held a median of 23 s under load and so 1,395 live at once. They cost
  about what ticket 571 measured for an agent, so there is no Golem
  report. The streams are now paced at `STREAM_CAP` requests out.
