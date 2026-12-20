---
id: 102
title: "An agent behind serves its old code until the deploy moves it; no request-path mover"
state: in-progress
kind: task
area: [semantics, provider-golem, deploy]
assignee: agent (ticket 76's, on the coordinator's word; main-18 approved)
created: 2026-12-17
updated: 2026-12-19
decisions: [509, 512, 513]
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

- 2026-12-19: built (decision 513). In src/shem-golem.ts:
  - The router no longer moves: `current` and `moved` became
    `inboxFor`, which only reads whether the agent's code answers a
    pool inbox.
  - `deployed` and `revisionOf` (the request path's reads of the
    current deployment) are gone, and so is the 503 `NotMoved`.
  - `ShemMover` is reduced to the deploy's loader: one method,
    `revision`; its move, retire, resume and oplog reading are gone.
    The deploy (deploy.mjs) recognises it by either description.
  - `MOVE_BUDGET` is now `REQUEST_BUDGET`. `RESUME_RESERVE`,
    `MOVER_TRIES` and `OPLOG_PAGES` are gone.

  There is no lease or register to remove on main: `ShemMoveLease` and
  `ShemDeployed` were only on ticket 32's branch.
  Checks:
  - `move-guard.mjs` is removed (test.sh's guard part keeps
    `handover-prompt`).
  - `old-agents.mjs` is rewritten:
    - `old-agent-served-on-old-code`, `old-router-call-ends`;
    - `no-movers`, the Done-when count;
    - `old-agents-moved-by-the-deploy`;
    - then the moved agents' `old-agent-caller-gone-then-end` and
      `old-receipt-reattach-interrupted`;
    - the settler checks are kept.
  - `deploys.mjs` DG13 now checks that an agent left behind is served
    on its old code, with no ShemMover made, until the deploy's move.
  - parallel-names.txt is updated.

  Docs:
  - the guide's and the website's Deploys say the guarantee on every
    provider (decision 512), and the core, Cloudflare and Cluster deploy
    tests' names no longer say "newest code wins";
  - the Golem page and shem-golem's README are updated.

  Setup part and the single core test run; the Golem parts (old,
  deploys) wait for a slot.
