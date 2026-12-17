---
id: 70
title: "shem cancel interrupts a submitted call"
state: open
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

A submitted call cannot be stopped from outside: its caller can interrupt it
only by attaching and then going away. Every platform can cancel (`temporal
workflow cancel`, `restate invocations cancel`, `dbos workflow cancel`, `golem
agent cancel-invocation`; research/shem-cli-landscape.md, Patterns 5). Shem
already models interruption.

## Expected

`shem cancel <receipt>` (a JSON word, `@file` or `@-`) interrupts the
submitted call as its caller would, and prints how it ended
(`{"interrupted":true}`, or its end if it had one). A route, `POST
/<actor>/<key>/<method>/receipts/<handle>/cancel`, serves it on every router.

## Plan

- Semantics: unlike an attached caller going away (which ends only its
  own attachment), a cancel interrupts the invocation itself, which then
  ends interrupted for every attachment (README, Receipts). Write the
  law: after cancel, every attach answers interrupted unless the call
  had already ended.
- Each provider's attach machinery already ends attachments interrupted; add
  the interrupt by handle.

## Done when

- The provider property suite gains cancel at every point of a call's life,
  with the outcome the interpreter predicts; test/cli.ts checks the command;
  guides/http.md documents the route.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
