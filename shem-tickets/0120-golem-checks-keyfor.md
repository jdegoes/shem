---
id: 120
title: Golem checks build run-scoped actor keys through one keyFor, checked statically per part
state: open
kind: test
area: [provider-golem]
assignee: unassigned
created: 2026-12-21
updated: 2026-12-21
decisions: []
resolution: null
closed_by: null
---

## Problem

The Golem suite's checks build their actors' keys by hand from the run
number (`arg:{"run":${run}}`, `run + 3`, `run * 100 + k`, and so on).
When two checks in one part, on one server, pick the same actor and key,
each one reads the other's history. That happened in ticket 32's
window8 on `ShemHangs(arg:{"run":run})` in the latency part:
watch-backoff counted interrupt-prompt's and router-deleted's looks and
failed (it failed in window7c too), and router-deleted took
interrupt-prompt's router for its own. Ticket 32 fixes those three with
hand-picked offsets (`run+11`, `run+12`) and start indexes. The next
check added can collide again.

## Fix

- One helper, `keyFor(run, checkName, i)`, in `scripts/`. Every check
  uses it for a run-scoped actor key. It is distinct per check name and
  index, and stable across reruns of one run number.
- All of the roughly 30 key sites in about 15 scripts are moved to it.
  That includes the CLI argument forms and the JSON-escaped ones
  (protocol-refusals.mjs).
- A setup-time static check, read from test.sh's part map: no two
  scripts in one part build a key for the same actor type without
  `keyFor`. A raw run-built key fails it, named by script, line and
  actor.
- A mutant that reuses a raw `run` key in a second script of the same
  part, which the static check must catch.

## Evidence

Ticket 32's shared-key sweep (2026-12-21), listed in its fix commit's
message: one collision group (the three checks above). Every other
run-scoped key is used by one check per server, or its reads are scoped
by its own call.

## Done when

- Every run-scoped actor key in the Golem suite comes from `keyFor`.
- The static check passes, and its mutant is caught by name.
- The full Golem suite passes with the moved keys.
