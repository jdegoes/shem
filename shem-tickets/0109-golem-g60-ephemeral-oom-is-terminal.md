---
id: 109
title: "Golem: an ephemeral invocation that can't get memory fails instead of waiting for eviction (G60)"
state: open
kind: bug
area: [provider-golem, http]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-19
decisions: [391, 503]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem limitation (decision 503): Shem builds no workaround, and
this ticket covers the difference until Golem changes it.

When a Golem server is at its memory budget, an invocation that can't get
memory is trapped "Out of memory". Golem then evicts idle agents and
restarts the invocation. A durable agent survives this by replaying. An
ephemeral one doesn't: Golem 1.6.4's `ephemeral_terminal_decision`
(golem-worker-executor/src/durable_host/invocation.rs) maps the memory retry
(ReacquirePermits) to no retry, so the invocation fails, even though idle
agents could be evicted. No user-facing Golem doc says so. This was
reproduced on 2026-12-19 on Golem 1.6.4 with effect-golem 2.0.4, on a 4 GiB
budget.

What users see: every Shem HTTP router on Golem is ephemeral. On a server
near its memory budget, an HTTP request, or a streamed response midway, can
fail with a 502 or a broken stream while idle agents are still in memory.
This is what failed HB-CH2 in ticket 32's run 4. No other provider fails a
request this way.

The report, with the repro (evidence/G60/, GrowProbe and EphemeralGrow in
the repro app) and the source reference, is G60 in the Golem bug-report
package John takes to the Golem team. It is filed as a feature request:
the behaviour is intended in Golem's code but not documented.

## Plan

No Shem workaround in ticket 32, and no redesign of the HTTP router to be
durable just to dodge this. The suite runs with a memory budget its
measured peak fits (decision 572 and ticket 32's run 5), so it doesn't
meet the limit. Whether Shem's router should be durable on its own merits
is a separate question for John.

## Done when

- Golem retries an ephemeral invocation after evicting idle agents, or
  documents that it doesn't (then the guide states the limit for Golem).
- An HTTP request on a server at its budget, with evictable idle agents,
  succeeds on Golem, as on every other provider.
