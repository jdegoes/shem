---
id: 421
title: "Golem: a run's poll and watch sleep in 250 ms steps, about 40 to 90 recorded calls per 5 s, where one timer-woken wait would do"
state: open
kind: feature
area: [provider-golem]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: [697]
resolution: null
closed_by: null
---

## Problem

Decision 697 makes a function run's own loops, its input poll and its
caller watch, sleep only through `stepped`: steps of `RUN_STEP`
(250 ms) at most, so that the run's end can join them at the next step
instead of interrupting a durable sleep (the G69 shape, a `Cancelled`
recorded twice). Its cost note says a long run writes more sleeps.

Ticket 146's beat cost runs measured it, per 5 s beat interval, as
Golem's API serves the oplog (bc12, on t146-13, after the clients were
made once per run). Of what the loops still write:

- the router's `fnvia` worker, whose caller touches every 1 s: about 44
  `wait-for` and 44 monotonic `now` host calls, each a Start and an End,
  per interval, out of 288.4 entries and 804 KB;
- its `fnsleep` worker, worker-called, with a watch: about 20 and 20,
  out of 118.3 entries and 376 KB.

Those are the `RUN_STEP` steps of the poll and the watch. The touch
(about 5.9 `invoke_and_await` an interval) and the starter look (about
5.8 `get_agent_metadata`) are the loops' own work, not their sleeps.

Ticket 146's beater does not step. Its sleep is one timer the run's end
wakes through the shared JS runtime, clearing it. Golem records that
as one `Cancelled { partial: None }` per run, the losing call of a
guest race, and replay drops it at the same point. The beat-replay
checks prove that replay handles it: BR-1 to BR-4, on Golem's simulated
crash and an interrupt, including a later invocation's resume past the
earlier `Cancelled` (br16, ticket 146's runs f146m and f146p). A double
clear of the same timer records no second `Cancelled` (G69's report,
2026-12-29).

## Expected

The poll and the watch each sleep once per gap, by the same timer-wake
as the beater. The run's end still never interrupts a loop's durable
call. It wakes the loop's one sleep, which ends without a second
record, and joins the loop. A loop writes one sleep per gap, not one
per 250 ms.

## Plan

- After ticket 146 lands (this builds on its beater's timer-wake):
  replace `stepped` in the poll and the watch with the beater's wake.
  The run's end wakes each loop's timer and joins it. This supersedes
  decision 697's steps, not its rule: no interrupt of a run's own
  loops.
- scripts-check.mjs's run-loops rule changes with it. It still refuses
  an interrupt of either loop and a raw sleep, and its mutants carry
  over. A new mutant drops the wake, so the end waits out the gap, and
  a check must catch it by the end's latency.
- Measure with the beat-cost runs (beat-cost.mjs): the figures above
  before, and the same intervals after.
- Replay: BR-1 to BR-4, plus a case with a run that ends during each
  loop's sleep, interrupted and resumed after.

## Done when

- The poll and the watch write one sleep per gap, measured.
- The run-loops rule and its mutants pass, with the new one.
- BR-1 to BR-4 and the new replay case pass on Golem's full suite.
- The guide and the Golem page state the loops' cost per interval.

## Log

- 2026-12-31: filed with bc12's figures (agent ae3e45). Ordered after
  ticket 321 and before ticket 305 (the coordinator, 2026-12-31).
