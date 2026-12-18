---
id: 104
title: "Golem: listing agents costs 12 to 17 ms per agent on the server, so a page can't be bounded (G54)"
state: open
kind: bug
area: [provider-golem, deploy, cli]
assignee: unassigned
created: 2026-12-18
updated: 2026-12-18
decisions: [391, 503]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decision 503): Shem builds no workaround, and this
ticket covers the difference until Golem fixes it.

On Golem 1.6.4, `workers/find` costs about 12 to 17 ms for every agent on
the server, whatever the page size, filter or `precise` flag. One page can
take as long as a full scan: 69 s at 4000 agents. `shem deploy golem` lists
each component's agents to move them, so its listing slows down as the
server grows. With a 30 s bound per page, ticket 32's deploy part failed
with 2400 agents (2026-12-18): the first page of a small component's
listing took 25 to 30 s.

What users see: on Golem, the deploy's agent walk takes seconds per page
on a busy server. Past the per-page bound, the deploy stops, names the page
and the cursor it reached, and exits 1 (decision 508). No other provider
has this limit.

The report, with timings at 1000 and 4000 agents and the deploy part's
sighting, is G54 in the Golem bug-report package John takes to the Golem
team.

## Plan

No Shem workaround such as a registry of agents kept on the side. The
deploy lists pages by cursor, prints its progress for each page, and bounds
each page with a wait sized from G54's measured cost (a full scan at 4000
agents with margin), named after this ticket in the code and in the deploy
docs. This isn't a bound raised to hide a race: it is a known server cost
with a stated limit.

## Done when

- Golem ships a fix that makes a page cost proportional to its size.
- The per-page wait goes back to an ordinary request bound, and the guide,
  the deploy docs and the code no longer mention this ticket.
