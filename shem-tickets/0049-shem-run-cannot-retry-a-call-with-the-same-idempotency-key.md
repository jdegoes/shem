---
id: 49
title: "shem run cannot retry a call with the same idempotency key"
state: open
kind: feature
area: [core, http, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: null
closed_by: null
---

## Problem

Each run is a new call with a new idempotency key. A run killed mid-call and
retried from the shell is a second call, though over HTTP the same
`Idempotency-Key` header would give one result (decision 469's durability
story).

## Expected

`--idempotency-key <k>` sends the key; when none is given, the generated key is
printed on stderr, so a retry can reuse it and get the first call's result.

## Plan

Set the header in `Cli.run`'s request (and over `--url`, ticket 41).

## Done when

- A test kills a run mid-call, retries with the printed key, and sees one
  result.
- The guide documents it.
