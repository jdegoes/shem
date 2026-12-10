---
id: 4
title: "Cloudflare: an aborted request interrupting its invocation is untested"
state: closed
kind: test
area: [provider-cloudflare, http]
assignee: agentC
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 395]
resolution: fixed
closed_by: 3791a7f
---

## Problem

A caller that cancels the body or aborts the request should interrupt
the invocation. It is implemented but unproven: Miniflare does not
deliver the abort, and a deployed Worker sees a disconnect only with
`enable_request_signal` (website `providers/cloudflare.md`).

## Expected

The behaviour is proven, as key forwarding is.

## Plan

Test against a deployed Worker with `enable_request_signal`, or a
Miniflare version that delivers aborts.

## Done when

A test shows an abort interrupting the invocation; the docs'
"implemented but unproven" is removed and the index table's "(only keys
tested)" corrected.

## Log

- 2026-12-10: Taken up (agent session agentC). With Miniflare 4.20260730.0
  (workerd 1.20260730.1), a client's disconnect never reaches the Worker
  locally: the local server lets the handler run on, flag or not. But under
  `enable_request_signal` an aborted Worker-to-object fetch, or a cancelled
  answer body, aborts the object's `request.signal`, and without the flag
  it never does. So the test wraps the real Worker and hands it a request
  whose signal the test aborts (the platform's part, which Cloudflare
  documents for the flag: on by default from compatibility date
  2026-11-17), and everything after runs as deployed. No deployment was
  needed or made.
- 2026-12-10: `code/shem-cloudflare/test/ticket4-abort.mjs` (ADV4-CF1 to
  CF7) shows an abort, or a cancelled body, interrupting the invocation on
  `POST /call` and on the `Http.handler` route, for a method that answers
  once and a streaming one. ADV4-CF0 shows the runtime does not deliver the
  abort without the flag. With the object's abort listener removed
  (`call`'s `signal?.addEventListener("abort", goneAway)`), CF1 to CF7 fail
  (the invocation runs on), so the checks bite. No code change was needed.
  Docs: "implemented but unproven" removed (website
  `providers/cloudflare.md`, `shem-cloudflare/README.md`), the index
  table's "(only keys tested)" now "reach the actor", the guide's "only
  keys are covered by its tests" replaced, and the bug's line removed from
  "What differs between providers"; the flag stays under platform limits.
