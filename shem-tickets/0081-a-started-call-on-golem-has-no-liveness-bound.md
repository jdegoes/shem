---
id: 81
title: A started call on Golem has no liveness bound
state: closed
kind: bug
area: [provider-golem]
assignee: agent (ticket 127 session)
created: 2026-12-16
updated: 2026-12-24
decisions: [485, 719]
resolution: fixed
closed_by: ab9e3674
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

## Resolution

Decision 719 amends decision 485. A started function call's inbox
notes its worker's last sign of life (`writerSeen`): the router's begin
fence, each lease read of the worker's run watch, and each element or
end it writes. A poll or take that finds none for `MID_CALL_BOUND`
(`FIRST_START` plus `IN_RUN_CAP`, 68 s) takes the worker for lost
(`writerLost` in `src/shem-golem.ts`). The caller then hears
interruption if it has had elements, or `Unavailable` (`Unconfirmed`,
`ran: true`) if it has had none.

The heartbeat is the run watch's lease read, not the input poller the
plan named. Every running call has a watch, while only a function that
receives has a poller. The ends are `Unconfirmed`, which the code has
used since decision 596, rather than decision 485's `NotStarted`.

It does not cover:

- kept calls;
- a worker's call before its watch's first lease read, about 3.5 s in;
- G34's creation-wide hold.

A run that keeps its worker busy in its own code for 68 s or more is
taken as lost.

Checks:

- `scripts/mid-call-check.mjs` runs in the setup part. Its four mutants
  are caught.
- `scripts/mid-call.mjs` runs in the latency part. It has MC-1 (a
  frozen worker, answered at the bound) and MC-2 (a live 80 s call, not
  cut). The live mutant `mid-call-unbounded` is caught.

The docs are the Golem provider's README ("The mid-call bound"), the
website's Golem, providers and Deploys pages, and the guide.

## Log

- 2026-12-24: built and closed under decision 719.
  - Run r1: MC-2 passed. MC-1 failed only because the router's trace
    did not name the slot, and its answer was right.
  - Run r2 failed: its two calls shared a pool inbox, which slowed
    until both were answered interrupted at 74 s. This is ticket 139.
  - Run r3 passed: lost 68,103 ms after the last sign of life, answered
    at 70.8 s.
  - The mutant run caught `mid-call-unbounded`.
  - Logs are in `/Users/john/.tmp/t127/`.
