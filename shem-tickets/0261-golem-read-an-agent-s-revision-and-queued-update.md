---
id: 261
title: "Golem: read an agent's revision and queued update without an inspect"
state: open
kind: feature
area: [provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [514, 784]
resolution: null
closed_by: null
---

## Problem

On Golem an `inspect` applies a queued update first (decision 514), so S9 and
the detail's warning need the agent's component revision and any queued update
from Golem's metadata. The map marks this "to confirm".

Ticket 93 reads a component's current deployment revision from a host call
(G47); this builds on it.

## Expected

- Confirm Golem serves it; read it in the provider, or file the Golem bug for
  John (never sent by an agent).

## Plan

- Part of #187 (the umbrella).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Golem's answer confirmed in a granted slot, or the Golem bug packaged for
  John; the provider reads it without an inspect, tested.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
