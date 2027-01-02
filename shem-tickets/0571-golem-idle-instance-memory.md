---
id: 571
title: "Golem: whether an idle agent instance's memory is released, and when"
state: closed
kind: test
area: [provider-golem]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: measured
closed_by: agent-a823
---

## Problem

Ticket 328 measured about 95 MiB of the Golem server's RSS for each
durable agent instance a call makes: a new actor's agent, and its
waker (decision 1291). Each kind's peak was its settled end, 10 s on,
so the run did not show whether Golem keeps an idle instance's memory
for good or releases it, under its own limit or after a time. That
decides what a waker costs, and so whether decision 1291's "no change"
is cheap.

## To do

- On a fresh server, make N new actors (each with its waker), then
  read the RSS over time with nothing running, and after more new
  actors than Golem's instance limit allows live.
- Record what is released, when, and the setting that governs it, in
  ticket 328's numbers.

## Measured (2027-01-01)

The first run, under the suite lock at efbd21660, at a load of about 42, with
`/Users/john/.tmp/agent-a823-logs/t571/rss-idle.mjs` on fresh servers
(Golem 1.6.5). Each phase's server log is kept gzipped beside it
(`server-idle.log.gz`, `server-budget.log.gz`), with the run's output
(`live.out`, `idle.log`, `budget.log`). The split's outputs and both
scripts are kept in `code/shem-golem/evidence/ticket-571/`.

- **Idle, the default memory limit (160 GiB given, 128 GiB usable for
  agents).** 40 new counters, one after another (median 1018 ms a
  call), took the server's RSS from 5607 MiB to 14208 MiB: about
  215 MiB for each actor with its waker (step 2 of ticket 328 measured
  195 MiB). Read every 15 s for 300 s with nothing running, it stayed at
  14204 MiB. The server log has no evict or suspend line. Nothing was
  released.
- **The setting.** Golem keeps an idle agent resident for
  `active_agents.ttl`, 8 h by default, or until memory pressure
  (G02, in the Golem bug folder, measured the same on 1.6.4: about
  49 MB an agent, unchanged after 5 minutes idle).
- **Under a limit (`--memory=6GiB`, 4.80 GiB usable, 1.44 GiB used
  at the start by Golem's count; RSS 4878 MiB).** The first batch of 10
  new counters failed: a call answered 502, `Raw HTTP upstream failed`,
  and the server logged `Component trapped: Out of memory` for the HTTP
  invocation. golem-server-peak-rss said the server reached 4.7 of
  4.8 GiB. Idle agents were not evicted in time for it: the router that
  serves the request is ephemeral, and Golem fails an ephemeral
  invocation that must grow instead of waiting for eviction (G60, in the
  bug folder, a feature request). So the budget phase never reached its
  idle wait or its re-calls, and whether an evicted counter keeps its
  state was not measured here.
- **The split (a second run, 2027-01-02, at 7b38f0554, under the suite
  lock, with `rss-split.mjs`).** Each phase on a fresh server, RSS
  read after 40 new agents and again after 60 s idle, then the agents
  counted by type from the server's log (its admin listing missed ids
  with quotes inside them):
  - **An instance alone, the floor.** 40 new ShemLog agents, each made
    by one invocation: 77.6 MiB each, settled. This is what any agent
    instance of the component costs idle, whatever its type.
  - **An actor with its waker.** 40 new counters: 214.8 MiB each,
    settled. Each made a ShemCounter (the actor) and a ShemWaker, and
    the 40 shared 16 new pool inboxes: 96 instances, 89.5 MiB each.
  - **What is left for the actor and waker themselves.** 214.8 MiB is
    2.4 instances' floors (186 MiB) plus about 29 MiB. So the waker
    costs about one instance's floor, 78 MiB, and not the actor's own
    state. 215 MiB is not a floor per instance; it is the instances a
    counter makes.

## What it means

A waker is one more agent instance, about 78 MiB idle, and it costs
that for as long as Golem keeps it resident, 8 h idle by default, not
seconds. Near the server's limit a
new request fails (G60) rather than evicting idle agents. Decision 1291
weighed exactness, which these numbers don't change: it stands,
provisional, with this cost now measured for John's review. No new
Golem report: G02 and G60 cover both findings.

## Rank

Design, after the open fault tickets, as ticket 328.

## Log

- 2027-01-01: filed from ticket 328's step 3 (agent a823).
- 2027-01-02: measured and closed (agent a823): an instance's floor is
  77.6 MiB idle; an actor with its waker and its share of the pool's
  inboxes 214.8 MiB (2.4 instances); nothing released over 300 s idle;
  under a 6 GiB limit, new counters failed with G60's out-of-memory 502
  before any eviction. See "Measured".
