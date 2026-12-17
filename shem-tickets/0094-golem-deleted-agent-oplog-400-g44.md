---
id: 94
title: "Golem: treat a deleted agent's oplog answer as 404 only (G44)"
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

A TODO for a Golem bug (decision 503). Golem 1.6.4's oplog routes answer 400
"does not exist" for a deleted agent, where its other routes answer 404
(G44). Shem's `agentGone` accepts both.

## Done when

- The fixed Golem answers 404, and the 400 clause is removed.
