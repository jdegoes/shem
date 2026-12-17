---
id: 88
title: "Golem: new agents stop starting after a dropped environment-state load (G34)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [391, 503]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decision 503): Shem builds no workaround, and this
ticket covers the difference until Golem's fix is released.

On Golem 1.6.4 an executor can stop starting agents for good. A caller
dropped while it loads the environment's state (`Cache::get_or_insert_simple`
in the executor) leaves the cache entry pending, and every later agent start,
scheduler wake-up (durable sleeps, `triggerAt`) and agent-to-agent activation
waits on it with no bound. Agents already running carry on, and metadata reads
are answered.

What users see: on Golem, calls to an actor or function whose agent is not
running hang (new keys, agents waking from a durable sleep, Shem's per-ask
movers) until the Golem server restarts. On Golem's local server a few
concurrent agent starts are enough (six agents starting HTTP loops at once);
on servers that cache environment state it is rarer, not impossible. Shem's
`old-agent-creation-after-movers-gone` and `old-agent-unmovable-movers-gone`
checks fail because of it.

The report, with a minimal repro (shape r0 at n = 6), the mechanism with
source references, kept logs and a suggested fix, is G34 in the Golem
bug-report package John takes to the Golem team.

## Expected

New agents start and sleeping agents wake under any number of concurrent
starts, as on every other provider.

## Plan

No Shem workaround. Restarting the Golem server clears it. The affected checks
are skipped with this ticket named in the skip reason, never silently.

## Done when

- Golem ships the fix.
- G34's repro (`evidence/G34/lead.sh r0 6`) and the old-agents part pass on
  the fixed Golem, and the skipped checks run again.
- The guide, README and tests no longer mention this ticket.
