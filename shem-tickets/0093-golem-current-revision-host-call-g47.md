---
id: 93
title: "Golem: read a component's current deployment revision from a host call (G47)"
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

Golem 1.6.4 gives an agent no host call for its component's current
deployment revision (feature request G47). Until it does, an actor reads it
from a register that `npm run deploy` writes.

## Done when

- Golem offers the call, Shem uses it, and the register is removed.
- With a host call for the current revision, the register goes, and with it
  the rollback trap: a rollback through Golem's API alone leaves the register
  ahead and holds every actor on the earlier revision (ticket 32's finding;
  `code/shem-golem/README.md`, Deploy).
