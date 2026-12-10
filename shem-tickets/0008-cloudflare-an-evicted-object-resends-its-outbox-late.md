---
id: 8
title: "Cloudflare: an evicted object resends its outbox late"
state: closed
kind: bug
area: [provider-cloudflare]
assignee: agentC
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 395]
resolution: fixed
closed_by: 3791a7f
---

## Problem

An evicted Durable Object sends its stored outbox again only when a wire
or its alarm next wakes it (website `providers/cloudflare.md`, Limits).

## Expected

A non-empty outbox is sent promptly after eviction.

## Plan

Set an alarm whenever the outbox is not empty.

## Done when

A Miniflare test evicts an object with a pending outbox and sees it sent
without another wire; the Limits bullet is removed.

## Log

- 2026-12-10: Taken up (agent session agentC). Root cause: `deliver`
  stores a wire's numbered sends (`out:` keys) with its snapshot and sends
  them after the lock; no alarm was set for them, so an object evicted in
  between kept them until a wire or an unrelated alarm next woke it.
- 2026-12-10: Fixed in `code/shem-cloudflare/src/shem-cloudflare.ts`: a
  wire that stores sends sets the alarm `OUTBOX_WATCH` (1 s) ahead, unless
  one is due sooner, before its commit (an alarm the storage refuses is
  tried again from memory, backing off, rather than refusing the turn:
  refusing it broke ADV110-CF1, a turn that sends while alarms are
  refused); an alarm's end sets it again while `out:` keys
  remain, and a woken object's alarm sends them (`alarmRun`, as before).
  `code/shem-cloudflare/test/ticket8-outbox.mjs` (ADV8-CF1) evicts the
  sender as it starts to send and sees the sink hear the tell with no
  other wire to the sender; before the fix it fails
  (`'[]' !== '["hello"]'`). Limits bullets removed (website
  `providers/cloudflare.md`, `shem-cloudflare/README.md`) and the bug's
  line removed from "What differs between providers".
