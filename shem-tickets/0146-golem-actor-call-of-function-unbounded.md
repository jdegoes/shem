---
id: 146
title: "Golem: an actor's call of a function has no mid-call bound"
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

An actor's call of a function (reply-to kind `actor`, answered by wire
through `deliverText`) has no inbox, so decision 776's mid-call bound
never arms for it. A worker frozen in that call leaves the actor's
invocation waiting for ever. Found by ticket 144's agent from
`src/shem-golem.ts`; not checked live.
