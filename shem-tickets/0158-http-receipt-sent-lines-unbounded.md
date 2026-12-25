---
id: 158
title: "Http.provider keeps every input line of a receipt call for re-attachment, unbounded"
state: open
kind: bug
area: [core]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: [794]
resolution: null
closed_by: null
---

## Problem

Found in ticket 111's first stage. `Http.provider`'s `invoke` keeps each
input line it sends on a call that has a receipt (`sent`), so that a
re-attachment can send them again. Nothing ever drops a line the
handler has applied, so a long receiving call holds all of its input in
the caller's memory, past the input bound of decision 794.

## Wanted

Keep only the lines the callee has not yet applied (at most the input
bound), dropping each once it is acknowledged, with a check and a
mutant.
