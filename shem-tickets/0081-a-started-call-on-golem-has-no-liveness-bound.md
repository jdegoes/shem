---
id: 81
title: A started call on Golem has no liveness bound
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [485]
resolution: null
closed_by: null
---

## Problem

A function call on Golem waited five minutes and more for a worker frozen
in a Golem host call that never returned (run r5 of ticket 13's
unmovable-agents work, 2026-12-16). No bound applies to a started call on
Golem: decision 485 gives Cluster and Cloudflare a mid-call bound and says
the case cannot arise on Golem, which the run disproves.

Evidence and analysis: `research/golem-started-call-liveness.md`.

## Expected

A caller whose started call's host stops making progress hears
`Unavailable` within a bound derived from measurement, as on Cluster and
Cloudflare, and decision 485 is amended to say so.

## Plan

A caller-side liveness bound, read from the worker's input poller, as
proposed in `research/golem-started-call-liveness.md`. It cannot answer
a creation-wide hold (Golem's G34), when the agents that would answer
cannot be created; there the client's own timeout ends the wait.

## Done when

- A check freezes a started call's host and requires `Unavailable`
  within the bound, with a mutant that removes the bound.
- Decision 485's amendment, `code/shem-golem/README.md` and the website's
  Golem page say what the bound covers and what it cannot.
