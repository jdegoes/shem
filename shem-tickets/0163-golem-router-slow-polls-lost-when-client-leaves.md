---
id: 163
title: A router's slow-poll traces may be lost when its client leaves before the call ends
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 139 keeps a poller's slow polls in memory (`slowPolls`, traced
only) and writes them into the logs `poll-slow-<k>s` once its call is
over (`keepSlowPolls`). Ticket 145's run wp2 (2026-12-25) found that
a router whose client leaves before its call ends is cancelled by
Golem before it can write what it kept. 145 moved the failures a
router meets onto a hand-off at once (decision 814, protocol 10). The
slow-poll traces, a diagnostic, still keep and write later, so a pour
or other call whose client leaves first may lose them. Inference, not
checked live.

## Done when

The slow-poll traces of a call whose client leaves first reach their
log, or are shown to, checked live with a mutant.
