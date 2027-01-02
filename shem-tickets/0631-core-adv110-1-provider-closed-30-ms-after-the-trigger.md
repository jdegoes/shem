---
id: 631
title: "core: ADV110-1 stored none of a turn's two timers in main's full suite: the test closes its provider 30 ms after the trigger"
state: open
kind: bug
area: [core, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Main's full verdict for core (agent-459, at 11b40c7f4, under core's
lock from 03:46 EST on 2027-01-02, beside Cloudflare's verdict and
Cluster's suite). No open ticket held it.

`test/adversarial110.ts`'s ADV110-1 ("a turn's two timers are both
stored and both fire after a restart (a store that cannot list its
ids)") failed: "the store kept 0 of the turn's 2 timers". ADV110-2 to
ADV110-6 passed.

The check triggers `go` and then closes the provider after
`Effect.sleep(30)`, before it reads `~timers`. Inference, not shown:
under load the turn had not run, or its snapshot had not been saved,
within 30 ms, so no timer was stored yet. That is a fixed-time wait
where the check means an order: the turn's save, then the provider
going.

Kept in `code/shem/evidence/ticket-631/adversarial110.log.gz`.

## To do

- Wait for the turn's save (the store's write of the turn's snapshot),
  not 30 ms, with a fail-first under load and a mutant.

## Log

- 2027-01-02: filed by agent-459, from main's full core verdict.
