---
id: 122
title: A Golem pool inbox's claim answers without sweeping abandoned slots inline
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-21
updated: 2026-12-21
decisions: []
resolution: null
closed_by: null
---

## Problem

When a Golem pool inbox finds every slot held, its `claim` runs
`sweepUnwritten` inside the claim invocation before it answers
(`src/shem-golem.ts`, around lines 4194–4211 and 4583–4589 as of ticket
32's branch). The sweep walks every held slot. For each one claimed more
than FIRST_START ago with no word from a writer, it reads the holder's
metadata, one read after another. With 64 abandoned slots per inbox, one
claim costs up to 64 serial metadata reads, so a full pool with
abandoned claims can take tens of seconds to refuse instead of refusing
at once.

This was not the cause of ticket 32's window8 slot-exhausted failure:
those slots were claimed 3 s before the request, so the sweep skipped
them, and each claim answered in 12–20 ms. It is read from the code and
not yet measured.

## Fix

- The claim answers from the inbox's state at once: a free slot, or
  none. It makes no host call per held slot.
- The sweep of unwritten slots runs as its own invocation (a timer armed
  while the inbox is full), so it never holds a claim or a release. Each
  tick is bounded by a batch if Golem runs one agent's host calls one at
  a time; say which it does.
- The Exhausted answer's Retry-After is derived from the sweep's
  cadence, so a caller who retries after it sees reclaimed slots. State
  the derivation in the code and in the guide's Exhausted text.

## Checks

- A check that makes 64 abandoned claims per inbox, older than
  FIRST_START, and times a full pool's refusal against a bound derived
  from one claim round of 16 inboxes.
- Mutant `sweep-in-claim` (the inline sweep restored) must fail that
  bound.
- Mutant `sweep-never-runs` must fail a check that a slot whose reader
  ended is claimable again within the sweep's bound.

## Done when

- The check and both mutants behave as above.
- The full Golem suite passes.
