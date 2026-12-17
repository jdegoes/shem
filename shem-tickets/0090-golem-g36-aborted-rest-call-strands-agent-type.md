---
id: 90
title: "Golem: a REST call aborted while Golem first resolves an agent type strands that type (G36)"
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

A TODO for a Golem bug (decision 503). On Golem 1.6.4 a REST `invoke-agent` or
`create-agent` request whose client goes away during the agent type's first
resolution leaves Golem's cache entry pending for good, and every later
request for that type hangs until the server restarts.

What users see: Shem's own REST calls with deadlines can strand a type (the
deploy's `~tick` wake-ups, `update-agents`), as can any caller of Golem's REST
API; calls to that type then hang. Requests through Shem's routers (Golem's
custom HTTP API) are not exposed.

The report is G36 in the Golem bug-report package.

## Plan

No Shem workaround. Restarting the Golem server clears it.

## Done when

- Golem ships G36's fix.
- `scripts/type-cache-repro.mjs` passes on the fixed Golem.
- The guide, README and tests no longer mention this ticket.
