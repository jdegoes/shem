---
id: 162
title: "How much memory each Shem agent costs on Golem, and whether Shem leaves agents alive it should let go"
state: open
kind: question
area: [provider-golem]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-26
decisions: []
resolution: null
closed_by: null
---

## Question

A user running Shem on Golem wants to know two things. First, how much
memory does each agent Shem makes cost (an actor's agent, a call's
inbox, a function's worker, a sender, a waker)? Second, does Shem let go
of every agent it no longer needs, or do some stay alive and hold memory
after their calls end?

## What the suite shows

The figures are the `golem server` process's RSS. `scripts/golem-server.mjs`
samples it every 10 s with `ps -o rss= -p <server pid>` (line 165).
The local server runs the worker executor in its own process, so the
figure is the agents' memory plus the server's own.

- Golem's shared part, on a fresh server, peaked at 75.4 GiB of the
  128 GiB usable for agents on 2026-12-25 (the DR-5 fix's landing run,
  fl7).
- Runs of the same size kept in `/private/tmp/shem-golem-failed`
  (165 to 216 samples each) peaked at:
  - about 60 GiB on 2026-12-23 at 03:07 and 03:55 UTC;
  - 68 to 70 GiB from 2026-12-23 09:38 to 2026-12-24;
  - 70 to 74 GiB on 2026-12-25;
  - 75.4 GiB in the fl7 run.

  That is about 25% in three days.
- Each part starts on a fresh server, so nothing is carried from one
  run to the next. The growth is per run, as the suite and the provider
  grow.
- In that run, the checks that added the most, from each one's start to
  its end, were:
  - `await-dropped`: 54 to 66 GiB in 148 s;
  - `creator-checks`: 26 to 37 GiB in 23 s;
  - `deletion-replay`: 42 to 48 GiB in 117 s;
  - `router-checks`: 20 to 25 GiB in 185 s.
- The latency part peaked at 20.8 GiB.

Inference, not verified: the size of `await-dropped`'s addition suggests
many agents per check, some of which may outlive their calls.

## Wanted

- Measure the memory of one agent of each kind Shem makes, idle and
  after a call, on Golem 1.6.5.
- Count, per check, the agents alive after the check ends, against the
  agents its calls should have left (`await-dropped` and
  `creator-checks` first).
- Say in the Golem provider's docs what an agent costs and when Shem
  lets each kind go. Open a ticket for any kind it fails to let go.
- Not worked yet: the DR-5 fix and MC-5 come first (the coordinator,
  2026-12-25).
