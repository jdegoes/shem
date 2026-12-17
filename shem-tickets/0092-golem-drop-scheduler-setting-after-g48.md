---
id: 92
title: "Golem: drop Shem's scheduler setting once effect-golem sets it (G48)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503]
resolution: null
closed_by: null
---

## Problem

A TODO for an effect-golem bug (decision 503). Effect's default scheduler
yields after 2048 operations through `setImmediate`, which Golem records;
the first use of a client in a turn after a snapshot load moves that yield,
so replay diverges and the snapshot fails to load (G48). Shem runs every
Golem agent's handlers with `PreventSchedulerYield` and a sync
`MixedScheduler`, checked by DR-13.

## Done when

- effect-golem sets this itself, DR-13 passes without Shem's setting, and
  the setting is removed.
