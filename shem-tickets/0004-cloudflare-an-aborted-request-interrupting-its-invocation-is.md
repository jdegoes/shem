---
id: 4
title: "Cloudflare: an aborted request interrupting its invocation is untested"
state: open
kind: test
area: [provider-cloudflare, http]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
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
