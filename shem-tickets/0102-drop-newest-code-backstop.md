---
id: 102
title: "An agent behind serves its old code until the deploy moves it; no request-path mover"
state: open
kind: task
area: [semantics, provider-golem, deploy]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [509]
resolution: null
closed_by: null
---

## Problem

Decision 509 supersedes decision 409's request-path backstop ("newest code
wins"). On Golem it costs `ShemMover` (one per stale actor a request reaches),
`ShemMoveLease`, the register read on every due user timer and REST reads in
a deploy's window (research/shem-golem-helper-audit.md, ShemMover). Ticket
32's branch also wedges Golem (G34's signature) in the old part, right after
old-agent-unmovable-503 creates 50 per-request movers, a regression against
main.

## Expected

- The guide, the website and the deploy docs: an agent behind serves on its
  old code until the deploy's move reaches it; the deploy still moves every
  agent, and decision 508 still holds (an agent left behind makes `shem
  deploy golem` exit 1).
- Golem: the mover, its lease and the request path's revision checks are
  removed, with their checks and mutants. What stays of `ShemDeployed` is
  only what the deploy itself needs, stated.
- The old part passes on Golem.

## Done when

- No `ShemMover` or `ShemMoveLease` agent exists after a deploy with work in
  flight (a check counts agent types).
- shem-golem's suite, old part included, passes.

## Log
