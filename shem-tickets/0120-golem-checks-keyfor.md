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
number, often in two steps: a per-script base offset (`run = argv + 70`,
`argv + 90`) and then a per-call offset (`run + 3`, `run * 100 + k`).
When two checks in one part, on one server, end up with the same actor
and key, each one reads the other's history. That happened in ticket
32's window8 in the latency part: router-deleted and watch-backoff both
use base `argv + 90`, so both landed on `ShemHangs` key R+90.
watch-backoff counted router-deleted's looks and failed (it failed in
window7c too). The two-step offsets also hid the collision from a first
sweep, which matched keys without the base offsets. Ticket 32 fixes it
with a hand-picked key (`run + 12`) and start indexes. The next check
added can collide again.

## Fix

- One helper, `keyFor(run, checkName, i)`, in `scripts/`. Every check
  uses it for a run-scoped actor key. It is distinct per check name and
  index, and stable across reruns of one run number.
- Per-script base offsets are removed, and all of the roughly 30 key
  sites in about 15 scripts are moved to it.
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
