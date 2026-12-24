---
id: 134
title: "Http.provider dies on ECONNRESET of a stale pooled connection"
state: open
kind: bug
area: [core, http]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: []
resolution: null
closed_by: null
---

## Problem

Shem's Http provider turns a failed fetch into a defect.
code/shem/src/shem/Http.ts wraps its requests in `tryPromise` with
`Effect.orDie` (lines 884 and 979, `posted`). So an ECONNRESET of a stale
keep-alive connection kills the caller.

Found tracing T65-CL1 and T71-CL1 (code/shem-cluster/test/ticket65.ts:105,
ticket71.ts:197), whose ECONNRESETs came from the tests' own raw fetch. A
keep-alive race under event-loop stalls is suspected and unverified.
Ticket 123 tracks those Cluster failures.

Evidence: /Users/john/.tmp/coordinator/landing-32.md (the Http.provider
item), tickets 123 and 105.

## Expected

A reset connection is a typed failure, and the call is resent only where
that is lawful: attach and read are idempotent; submit only with its
idempotency key.

## Plan

Map a connection reset to a typed error, and resend once on a fresh
connection for the idempotent requests, keeping the others' failure typed.

## Done when

- A core test with a server that resets a pooled connection shows an
  attach resent and an unkeyed post failing typed, not as a defect.
- Mutants for each are caught, and the guide's HTTP section says it.
