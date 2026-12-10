---
id: 9
title: "Cloudflare: function calls run in the calling actor's object"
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

Function calls run inside the calling actor's Durable Object, so a long
call cannot outlive it (website `providers/cloudflare.md`, Limits).
Elsewhere a function runs on its own.

## Expected

A function call runs independently of its caller's object.

## Plan

Run function calls in their own object or Worker invocation.

## Done when

A test shows a long function call completing after its caller's object
is evicted; the Limits bullet is removed.

## Log

- 2026-12-10: Taken up (agent session agentC). Root cause: `send`'s
  `function` case ran the call in the caller's own object (`this.calls`),
  so evicting the caller lost the run, and the restored actor re-ran it
  from the start.
- 2026-12-10: Fixed in `code/shem-cloudflare/src/shem-cloudflare.ts`: each
  actor's calls run in a function object of their own,
  `shem.fn/<SHA-256 of the actor's name>`, in the same namespace (so no new
  binding; the `functions` Layer is still built once per caller, as
  before). The actor's call, elements and interruption go there numbered
  through its outbox (`/fn`, in order, held behind a failed send). The
  function object stores each call and its elements (`fcall:`, `fel:`)
  until the end is delivered to the caller (`/deliver`, retried), keeps a
  watchdog alarm while it holds any, and re-runs lost calls fed their
  stored elements. A restored actor asks again for its pending calls
  (ignored while running). Gone: the caller's in-object runs, its watchdog
  for them, and its `fin:` element store.
  `code/shem-cloudflare/test/ticket9-functions.mjs` (ADV9-CF1) evicts the
  caller mid-call and sees the call complete, run once; before the fix it
  ran twice (`'200 2' !== '200 1'`). Limits bullets removed (website
  `providers/cloudflare.md`, `shem-cloudflare/README.md`), the mapping
  tables updated, and the bug's line removed from "What differs between
  providers".
