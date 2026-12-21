---
id: 121
title: Golem scripts call test-app methods through one helper that encodes with the method's Schema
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

The Golem suite's scripts post JSON arguments to the test app's methods
by hand (`POST <actor>/<method>[/receipts]`). When a method's argument
Schema changes, a script that still sends the old shape fails only at
run time, as a 400 from the router, deep inside a long part. That
happened in ticket 32's window8: commit 6996b19b changed
`longturn.spin`'s argument from `{millis}` to `{rounds}` and updated
attach-long-turn.mjs, but attach-past-budget.mjs still posted
`{ millis: TURN }` and failed with "Missing key rounds".

## Fix

- One helper in `scripts/` that every script uses to call a test-app
  method. It takes the actor, the method and a value, encodes the value
  with that method's own argument Schema from the built app, and only
  then sends it. A mismatch fails at encode time, by name (script,
  method, the Schema's message), before anything is sent.
- Move every script's hand-built call to the helper.
- A mutant that puts `{millis}` back in a script's spin call, which must
  fail at encode time without contacting the server.

## Done when

- No script in `code/shem-golem/scripts` posts a test-app method's
  argument except through the helper.
- The mutant is caught at encode time, by name.
- The full Golem suite passes with every call moved.
