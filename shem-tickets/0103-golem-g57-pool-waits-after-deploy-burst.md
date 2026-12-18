---
id: 103
title: "Golem: SQLite pool waits and router timeouts after a deploy's burst (G57)"
state: open
kind: bug
area: [provider-golem, deploy]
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

On Golem 1.6.4's local server, at load about 5, a deploy's burst of traffic
(about 50 times idle) was followed by thousands of 2 to 6 s waits for a
SQLite connection, slow per-agent `kv_storage` and `index_storage`
statements, and router requests timing out at 60 s. These began about
28 s before the first pool wait. The deploy's last step gave up, so `shem
deploy golem` exited 1 where every other provider's deploy succeeds. The
server then wedged with G34's signature (ticket 88). Which pool waited, and
whether the waits caused the wedge, is not established.

The report, with a script that recounts everything from a server log and a
redacted excerpt, is G57 in the Golem bug-report package John takes to the
Golem team. It was seen in one run, the deploy part from main on
2026-12-18.

## Expected

A deploy's burst neither stalls Golem's storage nor times out routed
requests, as on every other provider.

## Plan

No Shem workaround and no throttling of the deploy to hide it. A deploy
check that fails this way names this ticket.

## Done when

- Golem ships a fix, or G57's analysis shows the cause is Shem's (then this
  ticket becomes a Shem bug with its own fix).
- The deploy part passes on the fixed Golem.
